import mongoose from "mongoose";
import Bill from "../models/Bill.model.js";
import Order from "../models/Order.model.js";
import Menu from "../models/Menu.model.js";
import Employee from "../models/Employee.model.js";
import Restaurant from "../models/Restaurant.model.js";
import logger from "../utils/pinoLogger.js";
import { invalidateCacheNamespaces } from "../utils/cacheStore.js";
import { isTestModeActive } from "../utils/testMode.js";
import { advanceKotCounter } from "../utils/kotSerial.js";
import {
  calculateManualBillTotals,
  deductInventoryForManualBill,
  normalizePaymentMethod,
} from "./billing.Controller.js";

// The device continues the restaurant's own numbers (104, 105...).
// The second form covers bills saved before that change.
const BILL_NO = /^(\d{1,12}|[A-Z0-9]{4}-\d{4,11})$/;
const ORDER_TYPES = ["TAKEAWAY", "ONLINE", "PACKAGING", "OTHER"];

const fail = (res, message, status = 400) =>
  res.status(status).json({ success: false, message });
const done = (res, bill, status = 200) =>
  res.status(status).json({ success: true, data: { _id: bill._id, billNo: bill.billNo } });

export const syncOfflineBill = async (req, res) => {
  const { restaurant } = req.user;
  const {
    offlineId, billNo, createdAt, cashierId, orderType, items = [],
    paymentMethod, cgstRate, sgstRate, packagingCharge = 0,
    discount = 0, discountType = "AMOUNT",
    serviceCharge = 0, extraCharge = 0, extraChargeReason = "",
    showServiceCharge, showPackagingCharge,
    complimentaryType = "NONE", complimentaryItems = [], complimentaryNote = "",
    customerPhone = "", customerEmail = "", cardLast4 = "", kot,
  } = req.body;

  if (typeof offlineId !== "string" || !offlineId || offlineId.length > 64) {
    return fail(res, "Offline bill id is missing");
  }
  if (!BILL_NO.test(String(billNo))) return fail(res, "Invalid offline bill number");
  if (!Array.isArray(items) || items.length === 0) return fail(res, "Bill has no items");
  if (isTestModeActive()) return fail(res, "Turn test mode off to sync offline bills", 409);

  let session;
  try {
    const existing = await Bill.findOne({ restaurant, offlineId });
    if (existing) return done(res, existing);

    const soldAt = new Date(createdAt);
    const now = new Date();
    const paidAt = Number.isNaN(soldAt.getTime()) || soldAt > now ? now : soldAt;
    const cashier =
      mongoose.isValidObjectId(cashierId) && (await Employee.exists({ _id: cashierId, restaurant }))
        ? cashierId
        : req.user.id;

    session = await mongoose.startSession();
    session.startTransaction();

    // Items sold offline stay billable even if marked unavailable since.
    const menus = await Menu.find({ _id: { $in: items.map((i) => i.menuItem) }, restaurant })
      .session(session);
    const menuById = new Map(menus.map((menu) => [String(menu._id), menu]));

    // Price and GST flag are the ones printed on the customer's receipt.
    const orderItems = items.map((item) => {
      const quantity = Math.floor(Number(item.quantity));
      const price = Number(item.price);
      if (!menuById.has(String(item.menuItem))) throw new Error("A billed menu item no longer exists");
      if (!(quantity >= 1) || !(price >= 0)) throw new Error("Invalid item quantity or price");
      return {
        menuItem: item.menuItem,
        quantity,
        price,
        gstFree: item.gstFree === true,
        status: "SERVED",
      };
    });

    await deductInventoryForManualBill({
      menuById,
      orderItems,
      restaurantId: restaurant,
      userId: cashier,
      userName: req.user.name,
      session,
      allowShortfall: true,
    });

    const [order] = await Order.create(
      [{
        restaurant,
        table: null,
        waiter: null,
        chef: null,
        orderType: ORDER_TYPES.includes(orderType) ? orderType : "TAKEAWAY",
        items: orderItems,
        status: "PAID",
        customerPhone: String(customerPhone).trim() || null,
        acceptedAt: paidAt,
        preparingAt: paidAt,
        readyAt: paidAt,
        servedAt: paidAt,
        paidAt,
        kot: kot?.number
          ? {
              mode: true,
              printed: true,
              printedAt: paidAt,
              dailySerial: Number(kot.number),
              dailyKey: String(kot.dateKey),
            }
          : undefined,
      }],
      { session }
    );
    await advanceKotCounter({ restaurantId: restaurant, kots: [kot], session });

    const totals = calculateManualBillTotals({
      orderItems: order.items,
      cgstRate,
      sgstRate,
      serviceCharge,
      packagingCharge,
      extraCharge,
      discount,
      discountType,
      complimentaryType,
      complimentaryItems,
    });
    const freeIds = new Set((complimentaryItems || []).map(String));
    const freeItems = order.items.filter(
      (item) =>
        complimentaryType === "FULL_ORDER" ||
        (complimentaryType === "ITEMS" && freeIds.has(String(item.menuItem)))
    );

    // Another device may have used this number meanwhile. Keep the sale and mark
    // it (104-2) rather than losing it.
    let finalBillNo = String(billNo);
    for (let copy = 2; await Bill.exists({ restaurant, billNo: finalBillNo }).session(session); copy += 1) {
      finalBillNo = `${billNo}-${copy}`;
    }

    // Online billing carries on after the highest offline number.
    if (/^\d+$/.test(billNo)) {
      await Restaurant.updateOne(
        { _id: restaurant },
        [{ $set: { nextBillNumber: { $max: [{ $ifNull: ["$nextBillNumber", 1] }, Number(billNo) + 1] } } }],
        { session }
      );
    }

    const [bill] = await Bill.create(
      [{
        ...totals,
        complimentaryType: freeItems.length ? complimentaryType : "NONE",
        complimentaryItems: freeItems.map((item) => item._id),
        complimentaryNote: freeItems.length ? String(complimentaryNote).trim() : "",
        extraChargeReason: totals.extraCharge > 0 ? String(extraChargeReason).trim() : "",
        showServiceCharge,
        showPackagingCharge,
        customerPhone: String(customerPhone).trim(),
        customerEmail: String(customerEmail).trim(),
        cardLast4: /^\d{4}$/.test(cardLast4) ? cardLast4 : "",
        restaurant,
        offlineId,
        billNo: finalBillNo,
        order: order._id,
        accountant: cashier,
        generatedBy: cashier,
        generatedAt: paidAt,
        paidAt,
        paymentStatus: "PAID",
        // The money is already taken, so a since-disabled method is still recorded.
        paymentMethod: normalizePaymentMethod(paymentMethod) || "CASH",
      }],
      { session }
    );

    await session.commitTransaction();
    invalidateCacheNamespaces(["dashboard", `menu-analytics:${restaurant}`]);
    return done(res, bill, 201);
  } catch (err) {
    if (session?.inTransaction()) await session.abortTransaction();
    logger.error(err);
    return fail(res, err.message);
  } finally {
    session?.endSession();
  }
};
