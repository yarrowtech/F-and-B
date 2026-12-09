import mongoose from "mongoose";
import Bill from "../models/Bill.model.js";
import Order from "../models/Order.model.js";
import Menu from "../models/Menu.model.js";
import Table from "../models/Table.model.js";
import Restaurant from "../models/Restaurant.model.js";
import logger from "../utils/pinoLogger.js";
import { invalidateCacheNamespaces } from "../utils/cacheStore.js";
import { isTestModeActive } from "../utils/testMode.js";
import { advanceKotCounter } from "../utils/kotSerial.js";
import {
  buildTableBillFields,
  deductInventoryForManualBill,
  getBillingTemplate,
  normalizePaymentMethod,
} from "./billing.Controller.js";

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const dateOr = (value, fallback) => {
  const date = new Date(value);
  return value && !Number.isNaN(date.getTime()) && date <= new Date() ? date : fallback;
};

/*
 * Applies the final state of a table that was worked on without internet.
 * Lines are matched by id, so sending the same state again changes nothing.
 */
export const syncOfflineTable = async (req, res) => {
  const { restaurant } = req.user;
  const {
    offlineId, serverBillId, tableId, billNo, createdAt, status,
    items = [], cancellations = [], charges = {},
    billPrintedAt, paidAt, paymentMethod, cardLast4 = "", kots = [],
  } = req.body;

  let session;
  try {
    if (typeof offlineId !== "string" || !offlineId) throw fail("Offline id is missing");
    if (!["PENDING", "PAID", "VOID"].includes(status)) throw fail("Invalid table status");
    if (!Array.isArray(items) || items.length === 0) throw fail("Table has no items");
    if (isTestModeActive()) throw fail("Turn test mode off to sync offline bills", 409);

    const settings = await Restaurant.findById(restaurant).select("billingTemplate").lean();
    let result;
    session = await mongoose.startSession();
    await session.withTransaction(async () => {
      const table = await Table.findOne({ _id: tableId, restaurant }).session(session);
      if (!table) throw fail("Table not found", 404);

      let bill = await Bill.findOne(
        serverBillId ? { _id: serverBillId, restaurant } : { restaurant, offlineId }
      ).session(session);
      if (serverBillId && !bill) throw fail("The original bill no longer exists", 404);
      if (bill && bill.paymentStatus !== "PENDING") {
        // A repeat of an upload that already succeeded.
        if (bill.paymentStatus === status) {
          result = bill;
          return;
        }
        throw fail(`Bill ${bill.billNo} was already closed on another device`, 409);
      }

      let order = bill ? await Order.findById(bill.order).session(session) : null;
      if (bill && !order) throw fail("The original order no longer exists", 404);
      const startedAt = dateOr(createdAt, new Date());
      if (!order) {
        const openElsewhere = await Order.exists({
          restaurant,
          table: table._id,
          orderType: "DINE_IN",
          status: { $nin: ["PAID", "CANCELLED"] },
        }).session(session);
        if (openElsewhere && status === "PENDING") {
          throw fail(`Table ${table.tableNumber} already has an order from another device`, 409);
        }
        order = new Order({
          restaurant,
          table: table._id,
          waiter: null,
          chef: null,
          orderType: "DINE_IN",
          items: [],
          status: "SERVED",
          acceptedAt: startedAt,
          preparingAt: startedAt,
          readyAt: startedAt,
          servedAt: startedAt,
        });
      }

      const added = [];
      for (const line of items) {
        const existing = order.items.id(line._id);
        if (existing) {
          existing.quantity = line.quantity;
          if (line.status === "CANCELLED" && existing.status !== "CANCELLED") {
            existing.status = "CANCELLED";
            existing.cancelledAt = dateOr(line.cancelledAt, new Date());
            existing.cancelledBy = req.user.id;
            existing.cancellationReason = line.cancellationReason;
            existing.cancellationStage = "AFTER_PREPARATION";
          }
          continue;
        }
        const entry = {
          _id: line._id,
          menuItem: line.menuItem,
          quantity: line.quantity,
          price: line.price,
          gstFree: line.gstFree === true,
          customization: line.customization || [],
          status: line.status === "CANCELLED" ? "CANCELLED" : "SERVED",
          cancellationReason: line.cancellationReason,
          cancelledAt: line.cancelledAt,
          isAdditional: line.isAdditional === true,
          addedAt: dateOr(line.addedAt, startedAt),
        };
        order.items.push(entry);
        added.push(entry);
      }

      const menus = await Menu.find({ _id: { $in: added.map((i) => i.menuItem) }, restaurant })
        .session(session);
      await deductInventoryForManualBill({
        menuById: new Map(menus.map((menu) => [String(menu._id), menu])),
        orderItems: added,
        restaurantId: restaurant,
        userId: req.user.id,
        userName: req.user.name,
        session,
        allowShortfall: true,
      });

      for (const event of cancellations) {
        if (!order.cancellations.id(event._id)) {
          order.cancellations.push({ ...event, cancelledBy: req.user.id });
        }
      }

      if (!bill) {
        let finalBillNo = String(billNo);
        for (let copy = 2; await Bill.exists({ restaurant, billNo: finalBillNo }).session(session); copy += 1) {
          finalBillNo = `${billNo}-${copy}`;
        }
        if (/^\d+$/.test(billNo)) {
          await Restaurant.updateOne(
            { _id: restaurant },
            [{ $set: { nextBillNumber: { $max: [{ $ifNull: ["$nextBillNumber", 1] }, Number(billNo) + 1] } } }],
            { session }
          );
        }
        bill = new Bill({
          restaurant,
          offlineId,
          billNo: finalBillNo,
          order: order._id,
          accountant: req.user.id,
          generatedBy: req.user.id,
          generatedAt: startedAt,
          paymentStatus: "PENDING",
          itemsTotal: 0,
          totalAmount: 0,
        });
      }

      const closedAt = dateOr(paidAt, new Date());
      if (status === "VOID") {
        order.status = "CANCELLED";
        bill.paymentStatus = "VOID";
        bill.voidedAt = closedAt;
        bill.voidedBy = req.user.id;
        bill.voidReason = "All items cancelled; see cancellation history for reasons";
      } else {
        bill.set(
          buildTableBillFields({ order, body: charges, bill, template: getBillingTemplate(settings) })
        );
        bill.billPrintedAt = billPrintedAt ? dateOr(billPrintedAt, new Date()) : null;
      }
      if (status === "PAID") {
        order.status = "PAID";
        order.paidAt = closedAt;
        bill.paymentStatus = "PAID";
        bill.paymentMethod = normalizePaymentMethod(paymentMethod) || "CASH";
        bill.cardLast4 = /^\d{4}$/.test(cardLast4) ? cardLast4 : "";
        bill.accountant = req.user.id;
        bill.paidAt = closedAt;
      }

      await advanceKotCounter({ restaurantId: restaurant, kots, session });
      await order.save({ session });
      await bill.save({ session });
      table.status = status === "PENDING" ? "occupied" : "available";
      await table.save({ session });
      result = bill;
    });

    invalidateCacheNamespaces(["dashboard", `menu-analytics:${restaurant}`]);
    return res.json({ success: true, data: { _id: result._id, billNo: result.billNo } });
  } catch (err) {
    logger.error(err);
    return res.status(err.status || 400).json({ success: false, message: err.message });
  } finally {
    await session?.endSession();
  }
};
