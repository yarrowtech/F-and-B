import Bill, { allocateBillNumber } from "../models/Bill.model.js";
import BillPrintJob from "../models/BillPrintJob.model.js";
import Inventory from "../models/Inventory.model.js";
import InventoryLog from "../models/InventoryLog.model.js";
import KotPrintJob from "../models/KotPrintJob.model.js";
import Menu from "../models/Menu.model.js";
import Order from "../models/Order.model.js";
import Employee from "../models/Employee.model.js";
import { planItemCancellations, cancellationReceipt } from "../utils/itemCancellation.js";
import PrintAgent from "../models/PrintAgent.model.js";
import Restaurant from "../models/Restaurant.model.js";
import Table from "../models/Table.model.js";
import { getOrderTableLabel } from "../utils/tableLabel.js";
import crypto from "crypto";
import mongoose from "mongoose";
import PDFDocument from "pdfkit";
import ExcelJS from "exceljs";
import { allocateDailyKotNumber, getKotDateKey } from "../utils/kotSerial.js";
import KotDailyCounter from "../models/KotDailyCounter.model.js";
import { isTestModeActive } from "../utils/testMode.js";
import { invalidateCacheNamespaces } from "../utils/cacheStore.js";
import logger from "../utils/pinoLogger.js";
import {
  buildWhatsAppChatUrl,
  isWhatsAppConfigured,
  isTwilioWhatsAppConfigured,
  sendTwilioWhatsAppMessage,
  sendWhatsAppTextMessage,
} from "../utils/whatsapp.service.js";
import { buildPublicFeedbackUrl } from "../utils/feedbackToken.js";
import { sendCustomerBillEmail, isMailerConfigured } from "../utils/mailer.js";

const sendSuccess = (res, data, status = 200) =>
  res.status(status).json({ success: true, data });

const sendError = (res, message, status = 400) =>
  res.status(status).json({ success: false, message });

const DEFAULT_PAYMENT_METHODS = ["CASH", "CARD", "UPI"];
const normalizePaymentMethod = (value) =>
  String(value || "")
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[^a-zA-Z0-9_]/g, "")
    .toUpperCase()
    .slice(0, 32);

const getEnabledPaymentMethods = async (restaurantId) => {
  const restaurant = await Restaurant.findById(restaurantId)
    .select("billingTemplate.paymentMethods")
    .lean();
  const methods = Array.isArray(restaurant?.billingTemplate?.paymentMethods)
    ? restaurant.billingTemplate.paymentMethods.map(normalizePaymentMethod).filter(Boolean)
    : [];

  return methods.length > 0 ? methods : DEFAULT_PAYMENT_METHODS;
};

const resolvePaymentMethod = async (restaurantId, value) => {
  const enabledMethods = await getEnabledPaymentMethods(restaurantId);
  const normalized = normalizePaymentMethod(value) || enabledMethods[0] || "CASH";

  if (!enabledMethods.includes(normalized)) {
    throw new Error("Selected payment method is not enabled for this restaurant");
  }

  return normalized;
};

const BILL_TIMEZONE = "Asia/Kolkata";
const asMoney = (value) => Number(value || 0).toFixed(2);
const formatHistoryDate = (value) =>
  value
    ? new Date(value).toLocaleString("en-IN", {
        timeZone: BILL_TIMEZONE,
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "N/A";
const receiptText = (value) => String(value || "").trim();
const receiptLine = (length = 42, char = "-") => char.repeat(length);
const receiptCenter = (value, width = 42) => {
  const text = receiptText(value).slice(0, width);
  const padding = Math.max(width - text.length, 0);
  const left = Math.floor(padding / 2);
  return `${" ".repeat(left)}${text}`;
};
const receiptPair = (label, value, width = 42) => {
  const left = receiptText(label).slice(0, width);
  const right = receiptText(value).slice(0, width);
  const space = Math.max(width - left.length - right.length, 1);
  return `${left}${" ".repeat(space)}${right}`.slice(0, width);
};
const receiptWrap = (value, width = 42) => {
  const text = receiptText(value);
  if (!text) return [];

  const words = text.split(/\s+/).filter(Boolean);
  const lines = [];
  let current = "";

  words.forEach((word) => {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= width) {
      current = candidate;
      return;
    }
    if (current) lines.push(current);
    current = word.slice(0, width);
  });

  if (current) lines.push(current);
  return lines;
};
const receiptBillDate = (value) => {
  const date = value ? new Date(value) : new Date();
  const dateParts = new Intl.DateTimeFormat("en-GB", {
    timeZone: BILL_TIMEZONE,
    day: "numeric",
    month: "numeric",
    year: "numeric",
  }).formatToParts(date);
  const day = dateParts.find((part) => part.type === "day").value;
  const month = dateParts.find((part) => part.type === "month").value;
  const year = dateParts.find((part) => part.type === "year").value;
  const time = date.toLocaleTimeString("en-IN", {
    timeZone: BILL_TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
  return `${day}-${month}-${year} ${time}`;
};
const receiptItemRows = (name, qty, rate, amount, width = 42) => {
  const compact = width <= 32;
  const itemWidth = compact ? 12 : 18;
  const qtyWidth = compact ? 4 : 5;
  const rateWidth = compact ? 7 : 8;
  const amtWidth = compact ? 8 : 9;
  const wrappedName = receiptWrap(name, itemWidth);
  const firstName = receiptText(wrappedName[0] || "")
    .slice(0, itemWidth)
    .padEnd(itemWidth, " ");
  const qtyText = String(qty).padStart(qtyWidth, " ");
  const rateText = asMoney(rate).padStart(rateWidth, " ");
  const amountText = asMoney(amount).padStart(amtWidth, " ");
  const rows = [`${firstName}${qtyText}${rateText}${amountText}`.slice(0, width)];

  wrappedName.slice(1).forEach((line) => {
    rows.push(receiptText(line).slice(0, itemWidth).padEnd(itemWidth, " "));
  });

  return rows;
};

const ESC_POS_INIT = "\x1B\x40";
const ESC_POS_ALIGN_LEFT = "\x1B\x61\x00";
const ESC_POS_ALIGN_CENTER = "\x1B\x61\x01";
const ESC_POS_BOLD_ON = "\x1B\x45\x01";
const ESC_POS_BOLD_OFF = "\x1B\x45\x00";
const ESC_POS_DOUBLE_SIZE = "\x1D\x21\x11";
const ESC_POS_DOUBLE_HEIGHT = "\x1D\x21\x01";
const ESC_POS_TALL_HEIGHT = "\x1D\x21\x02";
const ESC_POS_NORMAL_SIZE = "\x1D\x21\x00";
const ESC_POS_FULL_CUT = "\x1D\x56\x00";
const ESC_POS_FEED_AND_FULL_CUT = "\x1D\x56\x42\x00";
// Standard ESC/POS only: feed to the cutter and cut (GS V 66 0), then plain
// GS V 0 for printers that only know the older cut form. The legacy ESC i /
// ESC m and the non-standard FS } codes were removed: this printer printed
// them as stray "m"/"a" characters instead of cutting.
const ESC_POS_CUT_BUNDLE = `${ESC_POS_FEED_AND_FULL_CUT}${ESC_POS_FULL_CUT}`;
const appendThermalFeed = (text, extraLines = 9, options = {}) =>
  `${String(text || "").replace(/\s+$/, "")}${"\n".repeat(Math.max(extraLines, 5))}${options.cut ? ESC_POS_CUT_BUNDLE : ""}\f`;

const getKotCopyCount = (value, fallback = 1) => {
  const count = Math.floor(Number(value));
  return Number.isFinite(count) ? Math.min(Math.max(count, 1), 10) : fallback;
};

const buildEscPosHeading = (lines = []) =>
  `${ESC_POS_INIT}${ESC_POS_ALIGN_CENTER}${ESC_POS_BOLD_ON}${ESC_POS_DOUBLE_SIZE}${lines
    .map((line) => receiptText(line).toUpperCase())
    .filter(Boolean)
    .join("\n")}${ESC_POS_NORMAL_SIZE}${ESC_POS_BOLD_OFF}${ESC_POS_ALIGN_LEFT}\n`;

const buildEscPosLargeKotBody = (text) =>
  `${ESC_POS_BOLD_ON}${ESC_POS_TALL_HEIGHT}${String(text || "").replace(/\s+$/, "")}${ESC_POS_NORMAL_SIZE}${ESC_POS_BOLD_OFF}`;

const kotCopyHeader = (copyNumber, copyCount, width = 32) =>
  `${receiptCenter(`COPY ${copyNumber} OF ${copyCount}`, width)}\n${receiptLine(width)}\n`;

const kotCopySeparator = (width = 32) =>
  `\n\n\n\n${ESC_POS_CUT_BUNDLE}\f`;

// receiptText already ends with its own cut+feed (appendThermalFeed was
// called with {cut:true}); strip that off before repeating so each copy
// gets exactly one cut instead of two back-to-back cut commands with
// nothing printed in between.
const stripTrailingCutBundle = (text) => {
  const value = String(text || "");
  const suffix = `${ESC_POS_CUT_BUNDLE}\f`;
  return value.endsWith(suffix) ? value.slice(0, -suffix.length) : value;
};

const repeatKotReceiptText = (receiptText, copyCount = 1) => {
  const count = getKotCopyCount(copyCount);
  if (count === 1) return receiptText;

  const baseText = stripTrailingCutBundle(receiptText);

  return Array.from({ length: count }, (_, index) => {
    const copyNumber = index + 1;
    return `${kotCopyHeader(copyNumber, count)}${baseText}${kotCopySeparator()}`;
  }).join("");
};

const defaultBillingTemplate = {
  headerTitle: "",
  subtitle: "",
  invoiceBadgeText: "",
  logoUrl: "",
  primaryColor: "#183153",
  accentColor: "#f5f8f2",
  footerMessage: "Thank you for dining with us.",
  terms: "This invoice includes all selected taxes, service charges, and discounts.",
  showGstNo: true,
  showRestaurantCode: false,
  showCustomerContact: true,
  showTaxBreakup: true,
  showServiceCharge: true,
  cgstRate: 2.5,
  sgstRate: 2.5,
  kotCopyCount: 1,
  billCopyCount: 1,
  printSettlementSlip: true,
};

const getBillingTemplate = (restaurant) => ({
  ...defaultBillingTemplate,
  ...(restaurant?.billingTemplate?.toObject?.() || restaurant?.billingTemplate || {}),
});

// Each printed bill is already cut at the end, so extra copies are just repeats.
const repeatBillReceiptText = (receiptText, restaurant) => {
  const count = getKotCopyCount(getBillingTemplate(restaurant).billCopyCount);
  return count <= 1 ? receiptText : String(receiptText).repeat(count);
};

const normalizePdfColor = (value, fallback) =>
  /^#[0-9a-fA-F]{6}$/.test(String(value || "").trim())
    ? String(value).trim()
    : fallback;

// Remote logos were re-downloaded for every PDF; keep them for a while instead.
const LOGO_CACHE_TTL_MS = 10 * 60 * 1000;
const logoCache = new Map();

const loadLogoBuffer = async (logoUrl) => {
  const source = sanitizeText(logoUrl);
  if (!source) return null;

  // Embedded images decode instantly; only remote URLs are worth caching.
  if (!/^https?:\/\//i.test(source)) return fetchLogoBuffer(source);

  const cached = logoCache.get(source);
  if (cached && cached.expiresAt > Date.now()) return cached.buffer;

  const buffer = await fetchLogoBuffer(source);
  logoCache.set(source, {
    buffer,
    // Retry a failed download sooner than a successful one.
    expiresAt: Date.now() + (buffer ? LOGO_CACHE_TTL_MS : 60 * 1000),
  });
  return buffer;
};

const fetchLogoBuffer = async (source) => {
  try {
    const dataUrlMatch = source.match(/^data:image\/(png|jpe?g);base64,(.+)$/i);
    if (dataUrlMatch) return Buffer.from(dataUrlMatch[2], "base64");

    if (!/^https?:\/\//i.test(source) || typeof fetch !== "function") {
      return null;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);
    const response = await fetch(source, { signal: controller.signal });
    clearTimeout(timeout);

    if (!response.ok) return null;
    const contentType = response.headers.get("content-type") || "";
    if (!contentType.startsWith("image/")) return null;

    const arrayBuffer = await response.arrayBuffer();
    if (arrayBuffer.byteLength > 2 * 1024 * 1024) return null;

    return Buffer.from(arrayBuffer);
  } catch {
    return null;
  }
};

const sanitizeAmount = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
};

const roundNetPayable = (value) => Math.round(Number(Number(value || 0).toFixed(2)));

const sanitizeRate = (value, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

const sanitizeText = (value) => String(value || "").trim();

const normalizeIdList = (value) =>
  Array.isArray(value)
    ? value.map((item) => sanitizeText(item)).filter(Boolean)
    : [];

const getOrderItemAmount = (item) => {
  const price = Number(item?.price ?? item?.menuItem?.price ?? 0);
  const quantity = Number(item?.quantity || 0);
  return Number((price * quantity).toFixed(2));
};

const getBillableOrderItems = (order) =>
  Array.isArray(order?.items)
    ? order.items.filter((item) => item?.status !== "CANCELLED")
    : [];

const resolveComplimentaryDetails = ({
  order,
  complimentaryType = "NONE",
  complimentaryItems = [],
}) => {
  const orderItems = getBillableOrderItems(order);
  const normalizedType =
    complimentaryType === "FULL_ORDER" || complimentaryType === "ITEMS"
      ? complimentaryType
      : "NONE";

  if (normalizedType === "FULL_ORDER") {
    return {
      complimentaryType: "FULL_ORDER",
      complimentaryItems: orderItems.map((item) => String(item._id)),
      complimentaryAmount: orderItems.reduce(
        (sum, item) => sum + getOrderItemAmount(item),
        0
      ),
    };
  }

  if (normalizedType === "ITEMS") {
    const selectedIds = new Set(normalizeIdList(complimentaryItems));
    const validItems = orderItems.filter((item) =>
      selectedIds.has(String(item._id))
    );

    if (validItems.length === 0) {
      return {
        complimentaryType: "NONE",
        complimentaryItems: [],
        complimentaryAmount: 0,
      };
    }

    return {
      complimentaryType: "ITEMS",
      complimentaryItems: validItems.map((item) => String(item._id)),
      complimentaryAmount: validItems.reduce(
        (sum, item) => sum + getOrderItemAmount(item),
        0
      ),
    };
  }

  return {
    complimentaryType: "NONE",
    complimentaryItems: [],
    complimentaryAmount: 0,
  };
};

const isValidEmail = (email) =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sanitizeText(email).toLowerCase());

const isValidPhone = (phone) =>
  /^[0-9+\-\s()]{7,20}$/.test(sanitizeText(phone));

const getOrderKotSerialMeta = async ({ order, restaurantId, printedAt }) => {
  const existingSerial = Number(order?.kot?.dailySerial || 0);
  const existingDateKey = sanitizeText(order?.kot?.dailyKey);

  if (existingSerial > 0 && existingDateKey) {
    return {
      dailySerial: existingSerial,
      dateKey: existingDateKey,
    };
  }

  const allocated = await allocateDailyKotNumber({
    restaurantId,
    printedAt: order?.kot?.printedAt || printedAt || new Date(),
  });

  const kotState = {
    ...(order?.kot?.toObject?.() || order?.kot || {}),
    mode: true,
    printed: true,
    printedAt: order?.kot?.printedAt || printedAt || new Date(),
    directBilling: false,
    dailySerial: allocated.dailySerial,
    dailyKey: allocated.dateKey,
  };

  order.kot = kotState;

  await Order.findByIdAndUpdate(order._id, {
    $set: {
      kot: kotState,
    },
  });

  return allocated;
};

const getRequestOrigin = (req) => {
  const origin = req?.get?.("origin");
  if (origin) return origin;

  const referer = req?.get?.("referer") || req?.get?.("referrer");
  if (referer) {
    try {
      return new URL(referer).origin;
    } catch {
      return "";
    }
  }

  return "";
};

const buildWhatsAppBillMessage = (bill, req) => {
  const restaurantName = bill.restaurant?.name || "Restaurant";
  const tableLabel = bill.order?.table?.tableNumber
    ? `Table ${getOrderTableLabel(bill.order)}`
    : bill.order?.orderType || "Order";

  const feedbackUrl = buildPublicFeedbackUrl(bill._id, getRequestOrigin(req));

  const lines = [
    `${restaurantName}`,
    `Bill: ${bill.billNo || bill._id}`,
    `Order: ${bill.order?.orderNo || "N/A"} (${tableLabel})`,
    `Total Amount: Rs. ${asMoney(bill.totalAmount)}`,
    "Thank you for dining with us.",
  ];

  if (feedbackUrl) {
    lines.push("", `We'd love your feedback: ${feedbackUrl}`);
  }

  return lines.join("\n");
};

const getPublicBillSecret = () =>
  process.env.BILL_PDF_PUBLIC_SECRET || process.env.JWT_SECRET || "";

const getPublicApiUrl = () =>
  String(process.env.PUBLIC_API_URL || process.env.APP_PUBLIC_URL || "")
    .trim()
    .replace(/\/$/, "");

const createPublicBillPdfToken = (billId) => {
  const secret = getPublicBillSecret();
  if (!secret) return "";

  return crypto
    .createHmac("sha256", secret)
    .update(String(billId))
    .digest("hex");
};

const verifyPublicBillPdfToken = (billId, token) => {
  const expected = createPublicBillPdfToken(billId);
  const received = sanitizeText(token);

  if (!expected || !received || expected.length !== received.length) {
    return false;
  }

  return crypto.timingSafeEqual(
    Buffer.from(expected),
    Buffer.from(received)
  );
};

const buildPublicBillPdfUrl = (billId) => {
  const baseUrl = getPublicApiUrl();
  const token = createPublicBillPdfToken(billId);

  if (!baseUrl || !token) return "";

  return `${baseUrl}/api/billing/public/${billId}/pdf?token=${token}`;
};

const calculateBillTotals = ({
  itemsTotal,
  gstFreeAmount = 0,
  complimentaryAmount = 0,
  cgstRate = 2.5,
  sgstRate = 2.5,
  serviceCharge = 0,
  packagingCharge = 0,
  extraCharge = 0,
  discount = 0,
  discountType = "AMOUNT",
}) => {
  const normalizedItemsTotal = Math.max(
    sanitizeAmount(itemsTotal) - sanitizeAmount(complimentaryAmount),
    0
  );
  const normalizedCgstRate = sanitizeRate(cgstRate, 2.5);
  const normalizedSgstRate = sanitizeRate(sgstRate, 2.5);
  const normalizedServiceCharge = sanitizeAmount(serviceCharge);
  const normalizedPackagingCharge = sanitizeAmount(packagingCharge);
  const normalizedExtraCharge = sanitizeAmount(extraCharge);
  const normalizedDiscountType =
    discountType === "PERCENT" ? "PERCENT" : "AMOUNT";
  const normalizedDiscountValue = sanitizeAmount(discount);

  const taxableAmount = Math.max(
    normalizedItemsTotal - sanitizeAmount(gstFreeAmount),
    0
  );
  const cgst = Number(
    (taxableAmount * (normalizedCgstRate / 100)).toFixed(2)
  );
  const sgst = Number(
    (taxableAmount * (normalizedSgstRate / 100)).toFixed(2)
  );
  const subtotalBeforeDiscount =
    normalizedItemsTotal +
    cgst +
    sgst +
    normalizedServiceCharge +
    normalizedPackagingCharge +
    normalizedExtraCharge;
  const rawDiscount =
    normalizedDiscountType === "PERCENT"
      ? Number(
          (
            subtotalBeforeDiscount *
            (Math.min(normalizedDiscountValue, 100) / 100)
          ).toFixed(2)
        )
      : normalizedDiscountValue;
  const appliedDiscount = Math.min(
    rawDiscount,
    subtotalBeforeDiscount
  );
  const totalAmount = roundNetPayable(
    subtotalBeforeDiscount - appliedDiscount
  );

  return {
    itemsTotal: normalizedItemsTotal,
    taxableAmount,
    cgstRate: normalizedCgstRate,
    sgstRate: normalizedSgstRate,
    cgst,
    sgst,
    serviceCharge: normalizedServiceCharge,
    packagingCharge: normalizedPackagingCharge,
    extraCharge: normalizedExtraCharge,
    discount: appliedDiscount,
    discountType: normalizedDiscountType,
    discountValue:
      normalizedDiscountType === "PERCENT"
        ? Math.min(normalizedDiscountValue, 100)
        : normalizedDiscountValue,
    totalAmount,
  };
};

const calculateManualBillTotals = ({
  orderItems = [],
  complimentaryType = "NONE",
  complimentaryItems = [],
  cgstRate = 2.5,
  sgstRate = 2.5,
  serviceCharge = 0,
  packagingCharge = 0,
  extraCharge = 0,
  discount = 0,
  discountType = "AMOUNT",
}) => {
  const normalizedCgstRate = sanitizeRate(cgstRate, 2.5);
  const normalizedSgstRate = sanitizeRate(sgstRate, 2.5);
  const normalizedServiceCharge = sanitizeAmount(serviceCharge);
  const normalizedPackagingCharge = sanitizeAmount(packagingCharge);
  const normalizedExtraCharge = sanitizeAmount(extraCharge);
  const normalizedDiscountType =
    discountType === "PERCENT" ? "PERCENT" : "AMOUNT";
  const normalizedDiscountValue = sanitizeAmount(discount);
  const selectedIds = new Set(normalizeIdList(complimentaryItems));
  const normalizedComplimentaryType =
    complimentaryType === "FULL_ORDER" || complimentaryType === "ITEMS"
      ? complimentaryType
      : "NONE";

  const complimentaryOrderItems =
    normalizedComplimentaryType === "FULL_ORDER"
      ? orderItems
      : normalizedComplimentaryType === "ITEMS"
        ? orderItems.filter((item) => selectedIds.has(String(item.menuItem)))
        : [];
  const complimentaryOrderItemIds = new Set(
    complimentaryOrderItems.map((item) => String(item._id || item.menuItem))
  );
  const chargeableOrderItems = orderItems.filter(
    (item) => !complimentaryOrderItemIds.has(String(item._id || item.menuItem))
  );

  const baseItemsTotal = chargeableOrderItems.reduce(
    (sum, item) => sum + getOrderItemAmount(item),
    0
  );

  // Calculate GST on the taxable subtotal; round only the final payable amount.
  const taxableAmount = chargeableOrderItems.reduce(
    (sum, item) => item.gstFree === true ? sum : sum + getOrderItemAmount(item),
    0
  );
  const cgst = Math.round(taxableAmount * normalizedCgstRate + Number.EPSILON) / 100;
  const sgst = Math.round(taxableAmount * normalizedSgstRate + Number.EPSILON) / 100;

  const subtotalBeforeDiscount =
    baseItemsTotal + cgst + sgst +
    normalizedServiceCharge +
    normalizedPackagingCharge +
    normalizedExtraCharge;
  const rawDiscount =
    normalizedDiscountType === "PERCENT"
      ? Number(
          (
            subtotalBeforeDiscount *
            (Math.min(normalizedDiscountValue, 100) / 100)
          ).toFixed(2)
        )
      : normalizedDiscountValue;
  const appliedDiscount = Math.min(rawDiscount, subtotalBeforeDiscount);

  return {
    itemsTotal: Number(baseItemsTotal.toFixed(2)),
    taxableAmount: Number(taxableAmount.toFixed(2)),
    complimentaryAmount: complimentaryOrderItems.reduce(
      (sum, item) => sum + getOrderItemAmount(item),
      0
    ),
    cgstRate: normalizedCgstRate,
    sgstRate: normalizedSgstRate,
    cgst,
    sgst,
    serviceCharge: normalizedServiceCharge,
    packagingCharge: normalizedPackagingCharge,
    extraCharge: normalizedExtraCharge,
    discount: Number(appliedDiscount.toFixed(2)),
    discountType: normalizedDiscountType,
    discountValue:
      normalizedDiscountType === "PERCENT"
        ? Math.min(normalizedDiscountValue, 100)
        : normalizedDiscountValue,
    totalAmount: roundNetPayable(subtotalBeforeDiscount - appliedDiscount),
  };
};

const getDiscountLabel = (bill) =>
  bill?.discountType === "PERCENT" && Number(bill?.discountValue || 0) > 0
    ? `Discount (${Number(bill.discountValue)}%)`
    : "Discount";

const deductInventoryForManualBill = async ({
  menuById,
  orderItems,
  restaurantId,
  userId,
  userName,
  session,
  // Offline bills are already sold: take what stock there is instead of failing.
  allowShortfall = false,
}) => {
  // Test orders must not touch real stock.
  if (isTestModeActive()) return;

  for (const orderItem of orderItems) {
    const menu = menuById.get(String(orderItem.menuItem));
    const ingredients = Array.isArray(menu?.ingredients)
      ? menu.ingredients
      : [];

    for (const ingredient of ingredients) {
      let requiredQty =
        Number(ingredient.quantity || 0) * Number(orderItem.quantity || 0);

      if (!requiredQty) continue;

      const inventoryId = ingredient.item?._id || ingredient.item;
      const inventory = await Inventory.findOne({
        _id: inventoryId,
        restaurant: restaurantId,
        isActive: true,
      }).session(session);

      if (!inventory) {
        if (allowShortfall) continue;
        throw new Error("Inventory item not found for selected menu item");
      }

      if (allowShortfall) {
        requiredQty = Math.min(requiredQty, Number(inventory.quantity || 0));
        if (!requiredQty) continue;
      }

      if (inventory.quantity < requiredQty) {
        throw new Error(`Insufficient stock for ${inventory.name}`);
      }

      const previousQuantity = Number(inventory.quantity || 0);
      const unitCost = Number(inventory.averageCost || inventory.unitCost || 0);
      inventory.quantity -= requiredQty;
      inventory.lastUpdatedBy = userId;
      await inventory.save({ session });

      await InventoryLog.create(
        [
          {
            item: inventory._id,
            restaurant: restaurantId,
            quantityAdded: -requiredQty,
            previousQuantity,
            newQuantity: Number(inventory.quantity || 0),
            unit: inventory.unit,
            action: "CONSUME",
            unitCost,
            totalCost: Math.round((requiredQty * unitCost + Number.EPSILON) * 100) / 100,
            previousAverageCost: unitCost,
            newAverageCost: unitCost,
            reason: "Billing inventory deduction",
            addedBy: userId,
            addedByName: userName || "",
          },
        ],
        { session }
      );
    }
  }
};

const findBillWithOrder = (query) =>
  Bill.findOne(query)
    .populate("restaurant")
    .populate({
      path: "order",
      populate: [
        { path: "table", select: "tableNumber status" },
        { path: "joinedTables", select: "tableNumber" },
        { path: "waiter", select: "name" },
        { path: "items.menuItem", select: "name price" },
        { path: "tableChangeHistory.fromTable", select: "tableNumber" },
        { path: "tableChangeHistory.toTable", select: "tableNumber" },
        { path: "tableChangeHistory.changedBy", select: "name" },
      ],
    });

const buildBillReceiptText = (bill) => {
  const width = 32;
  const restaurant = bill.restaurant || {};
  const template = getBillingTemplate(restaurant);
  const order = bill.order || {};
  const items = getBillableOrderItems(order);
  const title = template.headerTitle || restaurant.name || "Restaurant";
  const invoiceBadgeText = sanitizeText(template.invoiceBadgeText);
  const taxableBase = Number(bill.itemsTotal || 0);
  const rawTotal =
    taxableBase +
    Number(bill.cgst || 0) +
    Number(bill.sgst || 0) +
    Number(bill.serviceCharge || 0) +
    Number(bill.packagingCharge || 0) +
    Number(bill.extraCharge || 0) -
    Number(bill.discount || 0);
  const roundOff = Number(asMoney(Number(bill.totalAmount || 0) - rawTotal));
  const lines = [
    ...(bill.paymentStatus === "VOID"
      ? [receiptCenter("*** VOID BILL ***", width), receiptCenter("NOT VALID FOR PAYMENT", width)]
      : []),
    ...(bill.isTest
      ? [receiptCenter("*** TEST BILL ***", width), receiptCenter("NOT VALID", width)]
      : []),
    ...(invoiceBadgeText ? [receiptCenter(invoiceBadgeText.toUpperCase(), width)] : []),
    receiptCenter(String(title).toUpperCase(), width),
  ];

  receiptWrap(template.subtitle, width).forEach((line) =>
    lines.push(receiptCenter(String(line).toUpperCase(), width))
  );
  if (restaurant.phone) lines.push(receiptPair("PH", restaurant.phone, width));
  if (restaurant.gstNo) {
    lines.push(receiptPair("GST NO", restaurant.gstNo, width));
  }
  lines.push("");
  lines.push(
    receiptPair("BILL NO", bill.billNo || bill._id || "N/A", width),
    receiptPair("DATE", receiptBillDate(bill.generatedAt || bill.createdAt), width),
    receiptLine(width),
    "ITEM          QTY   RATE     AMT",
    receiptLine(width)
  );

  items.forEach((item) => {
    const name = item.menuItem?.name || item.name || "Menu Item";
    const qty = Number(item.quantity || 0);
    const rate = Number(item.price ?? item.menuItem?.price ?? 0);
    const amount = rate * qty;

    lines.push(...receiptItemRows(name, qty, rate, amount, width));
  });

  lines.push(receiptLine(width));

  if (Number(bill.complimentaryAmount || 0) > 0) {
    lines.push(receiptPair("Complimentary:", `-${asMoney(bill.complimentaryAmount)}`, width));
  }
  if (Number(bill.serviceCharge || 0) > 0) {
    lines.push(receiptPair("Service Charge", asMoney(bill.serviceCharge), width));
  }
  if (
    Number(bill.packagingCharge || 0) > 0 &&
    bill.showPackagingCharge !== false
  ) {
    lines.push(receiptPair("Packaging Charge", asMoney(bill.packagingCharge), width));
  }
  if (Number(bill.extraCharge || 0) > 0) {
    lines.push(receiptPair("Extra Charge", asMoney(bill.extraCharge), width));
    if (bill.extraChargeReason) {
      receiptWrap(`Reason: ${bill.extraChargeReason}`, width).forEach((line) =>
        lines.push(line)
      );
    }
  }
  if (template.showTaxBreakup) {
    lines.push(
      receiptPair(
        `CGST ${Number(bill.cgstRate || 0)}% On ${asMoney(bill.taxableAmount ?? taxableBase)}`,
        asMoney(bill.cgst),
        width
      ),
      receiptPair(
        `SGST ${Number(bill.sgstRate || 0)}% On ${asMoney(bill.taxableAmount ?? taxableBase)}`,
        asMoney(bill.sgst),
        width
      )
    );
  }
  if (Number(bill.discount || 0) > 0) {
    lines.push(
      receiptPair(getDiscountLabel(bill), `-${asMoney(bill.discount)}`, width)
    );
  }

  lines.push(
    receiptPair("Round Off", asMoney(roundOff), width),
    receiptLine(width),
    receiptPair("Total", asMoney(bill.totalAmount), width),
    receiptCenter("E. & O. E.", width),
    ""
  );
  receiptWrap(restaurant.address, width).forEach((line) =>
    lines.push(receiptCenter(line, width))
  );
  lines.push(
    ""
  );
  receiptWrap(template.footerMessage || "Thank you for dining with us.", width).forEach((line) =>
    lines.push(receiptCenter(line, width))
  );
  lines.push(receiptCenter("PLEASE VISIT AGAIN", width));

  return appendThermalFeed(lines.join("\n"), 9, { cut: true });
};

const buildManualKotReceiptText = ({ order, restaurant, dailyKotNumber }) => {
  const width = 32;
  const title = restaurant?.name || "Restaurant";
  const metaLines = [
    ...(order.isTest ? [receiptCenter("*** TEST KOT - NOT VALID ***", width)] : []),
    receiptLine(width),
    receiptPair("KOT NO", dailyKotNumber || "-", width),
    receiptPair("TYPE", order.orderType || "MANUAL", width),
    receiptPair("TIME", receiptBillDate(order.createdAt || new Date()), width),
    receiptLine(width),
    "QTY  ITEM",
    receiptLine(width),
  ];

  // Item rows print in double size so the kitchen can read them at a glance;
  // everything else stays normal bold.
  let itemsBlock = "";
  getBillableOrderItems(order).forEach((item) => {
    const quantity = String(Number(item.quantity || 0));
    const itemName = item.menuItem?.name || item.name || "Menu Item";
    const wrappedName = receiptWrap(String(itemName).toUpperCase(), 29);
    const rows = [`${quantity.padEnd(2, " ")} ${wrappedName[0] || "MENU ITEM"}`];
    wrappedName.slice(1).forEach((line) => rows.push(`   ${line}`));
    itemsBlock += `${ESC_POS_DOUBLE_HEIGHT}${rows.join("\n")}${ESC_POS_NORMAL_SIZE}\n`;

    if (Array.isArray(item.customization) && item.customization.length > 0) {
      receiptWrap(`NOTE: ${item.customization.join(", ")}`.toUpperCase(), width - 3).forEach((line) => {
        itemsBlock += `   ${line}\n`;
      });
    }
    itemsBlock += "\n";
  });

  const footer = [receiptLine(width), "", ""].join("\n");
  const heading = `${ESC_POS_INIT}${ESC_POS_ALIGN_CENTER}${ESC_POS_BOLD_ON}${ESC_POS_DOUBLE_SIZE}KOT${ESC_POS_NORMAL_SIZE}\n${receiptText(title).toUpperCase()}${ESC_POS_BOLD_OFF}${ESC_POS_ALIGN_LEFT}\n`;
  return appendThermalFeed(
    `${heading}${ESC_POS_BOLD_ON}${metaLines.join("\n")}\n${itemsBlock}${footer}${ESC_POS_BOLD_OFF}`,
    9,
    { cut: true }
  );
};

const buildManualKotPrintJob = async (bill, requestedBy = null) => {
  if (!bill?.order) return null;

  const template = getBillingTemplate(bill.restaurant);
  const kotCopyCount = getKotCopyCount(template.kotCopyCount);
  const printedAt =
    bill.order?.kot?.printedAt || bill.generatedAt || bill.createdAt || new Date();
  const { dailySerial, dateKey } = await getOrderKotSerialMeta({
    order: bill.order,
    restaurantId: bill.restaurant?._id || bill.restaurant,
    printedAt,
  });
  const receiptText = buildManualKotReceiptText({
    order: bill.order,
    restaurant: bill.restaurant,
    dailyKotNumber: dailySerial,
  });

  const agent = await PrintAgent.findOne({
    restaurant: bill.restaurant?._id || bill.restaurant,
    isActive: true,
  }).sort({ updatedAt: -1 });

  return {
    _id: `manual-kot-${bill._id}`,
    restaurant: bill.restaurant?._id || bill.restaurant,
    bill: bill._id,
    requestedBy,
    printerName:
      String(process.env.KOT_DEFAULT_PRINTER || "").trim() ||
      agent?.billPrinterName ||
      "",
    receiptText: repeatKotReceiptText(receiptText, kotCopyCount),
    payload: {
      kotNo: String(dailySerial),
      dailyKotNumber: dailySerial,
      kotDateKey: dateKey,
      copyCount: kotCopyCount,
    },
    cuisine: "",
    copyCount: kotCopyCount,
    status: "LOCAL",
  };
};

const queueBillPrintJob = async (billId, requestedBy = null) => {
  const bill = await findBillWithOrder({ _id: billId });
  if (!bill) return null;

  const receiptText = repeatBillReceiptText(buildBillReceiptText(bill), bill.restaurant);

  const agent = await PrintAgent.findOne({
    restaurant: bill.restaurant?._id || bill.restaurant,
    isActive: true,
  }).sort({ updatedAt: -1 });

  if (!agent) {
    return {
      _id: `local-${bill._id}`,
      restaurant: bill.restaurant?._id || bill.restaurant,
      bill: bill._id,
      requestedBy,
      printerName: "",
      receiptText,
      status: "LOCAL",
    };
  }

  return BillPrintJob.create({
    restaurant: bill.restaurant?._id || bill.restaurant,
    bill: bill._id,
    requestedBy,
    printerName: agent.billPrinterName,
    receiptText,
    status: "PENDING",
  });
};

// Manual/walk-in "New Bill" flow always pairs this with buildManualKotPrintJob,
// which is printed immediately from the accountant's own browser via the local
// print agent. Routing the bill through the DB-queued background PrintAgent
// path instead (as queueBillPrintJob does when one is registered) decouples
// the bill's print timing from the KOT's and sends them through two different
// pipelines, which breaks the expected cut-between-bill-and-KOT ordering. Keep
// both jobs on the same immediate local channel here.
const buildManualBillPrintJob = async (billId, requestedBy = null) => {
  const bill = await findBillWithOrder({ _id: billId });
  if (!bill) return null;

  const agent = await PrintAgent.findOne({
    restaurant: bill.restaurant?._id || bill.restaurant,
    isActive: true,
  }).sort({ updatedAt: -1 });

  return {
    _id: `local-bill-${bill._id}`,
    restaurant: bill.restaurant?._id || bill.restaurant,
    bill: bill._id,
    requestedBy,
    printerName: agent?.billPrinterName || "",
    receiptText: repeatBillReceiptText(buildBillReceiptText(bill), bill.restaurant),
    status: "LOCAL",
  };
};

const getBillPrintBundle = async (req, res) => {
  try {
    const bill = await findBillWithOrder({
      _id: req.params.id,
      restaurant: req.user.restaurant,
    });

    if (!bill) return sendError(res, "Bill not found", 404);

    const agent = await PrintAgent.findOne({
      restaurant: bill.restaurant?._id || bill.restaurant,
      isActive: true,
    }).sort({ updatedAt: -1 });

    const billPrintJob = {
      _id: `local-bill-${bill._id}`,
      restaurant: bill.restaurant?._id || bill.restaurant,
      bill: bill._id,
      requestedBy: req.user.id,
      printerName: agent?.billPrinterName || "",
      receiptText: buildBillReceiptText(bill),
      status: "LOCAL",
    };

    const kotPrintJobs = bill.order?._id
      ? await KotPrintJob.find({
          restaurant: req.user.restaurant,
          order: bill.order._id,
        })
          .sort({ createdAt: 1, cuisine: 1 })
          .lean()
      : [];

    return sendSuccess(res, {
      bill,
      billPrintJob,
      printJobs: [billPrintJob, ...kotPrintJobs],
    });
  } catch (err) {
    logger.error(err);
    return sendError(res, err.message);
  }
};

const getAuthorizedRestaurantIds = async (req) => {
  if (req.user.role === "admin") {
    if (req.scopedRestaurantId) return [req.scopedRestaurantId];
    return Restaurant.find({ admin: req.user.id }).distinct("_id");
  }

  return req.user.restaurant ? [req.user.restaurant] : [];
};

const buildBillingHistoryQuery = async (req) => {
  const restaurantIds = await getAuthorizedRestaurantIds(req);
  const query = {
    restaurant: { $in: restaurantIds },
    paymentStatus: "PAID",
  };

  if (req.query.paymentMethod) {
    query.paymentMethod = sanitizeText(req.query.paymentMethod).toUpperCase();
  }

  if (req.query.orderType) {
    query._requestedOrderType = sanitizeText(req.query.orderType).toUpperCase();
  }

  return { restaurantIds, query };
};

const filterBillingHistoryRecords = (bills, req) => {
  const requestedOrderType = sanitizeText(req.query.orderType).toUpperCase();
  const dateFrom = sanitizeText(req.query.dateFrom);
  const dateTo = sanitizeText(req.query.dateTo);

  return bills.filter((bill) => {
    if (requestedOrderType) {
      if (requestedOrderType === "TABLE") {
        if (!bill.order?.table?.tableNumber) return false;
      } else {
        if (bill.order?.table?.tableNumber) return false;
        if (String(bill.order?.orderType || "").toUpperCase() !== requestedOrderType) {
          return false;
        }
      }
    }

    const billDate = new Date(bill.updatedAt || bill.createdAt);
    if (dateFrom) {
      const from = new Date(dateFrom);
      from.setHours(0, 0, 0, 0);
      if (billDate < from) return false;
    }
    if (dateTo) {
      const to = new Date(dateTo);
      to.setHours(23, 59, 59, 999);
      if (billDate > to) return false;
    }

    return true;
  });
};

const findBillForUserWithOrder = async (req, query) => {
  const restaurantIds = await getAuthorizedRestaurantIds(req);
  if (restaurantIds.length === 0) return null;

  return findBillWithOrder({
    ...query,
    restaurant: { $in: restaurantIds },
  });
};

const drawAmountLine = (doc, label, value, options = {}) => {
  const {
    bold = false,
    y = doc.y,
    labelX = 340,
    valueX = 440,
    labelWidth = 110,
    valueWidth = 100,
  } = options;

  doc.font(bold ? "Helvetica-Bold" : "Helvetica");
  doc.text(label, labelX, y, { width: labelWidth, align: "left" });
  doc.text(`Rs. ${asMoney(value)}`, valueX, y, {
    width: valueWidth,
    align: "right",
  });
};

const ensurePageSpace = (doc, requiredHeight = 80) => {
  if (doc.y + requiredHeight > doc.page.height - doc.page.margins.bottom) {
    doc.addPage();
  }
};

const getInbox = async (req, res) => {
  try {
    const bills = await Bill.find({
      restaurant: req.user.restaurant,
      paymentStatus: "PENDING",
    })
      .populate("restaurant")
      .populate({
        path: "order",
        populate: [
          { path: "table", select: "tableNumber status" },
        { path: "joinedTables", select: "tableNumber" },
          { path: "items.menuItem", select: "name price" },
        ],
      })
      .sort({ createdAt: -1 });

    return sendSuccess(res, bills);
  } catch (err) {
    logger.error(err);
    return sendError(res, err.message);
  }
};

const getBillingSettings = async (req, res) => {
  try {
    const restaurant = await Restaurant.findById(req.user.restaurant)
      .select("name restaurantType billingTemplate testMode address phone gstNo billingStartNumber nextBillNumber")
      .lean();

    if (!restaurant) {
      return sendError(res, "Restaurant not found", 404);
    }

    const kotDateKey = getKotDateKey();
    const kotCounter = await KotDailyCounter.findOne({
      restaurant: req.user.restaurant,
      dateKey: kotDateKey,
    }).lean();

    return sendSuccess(res, {
      restaurant: {
        kotDateKey,
        lastKotNumber: Number(kotCounter?.lastSerial || 0),
        _id: restaurant._id,
        name: restaurant.name,
        address: restaurant.address || "",
        phone: restaurant.phone || "",
        gstNo: restaurant.gstNo || "",
        nextBillNumber: Math.max(
          Number(restaurant.billingStartNumber) || 1,
          Number(restaurant.nextBillNumber) || 1
        ),
        restaurantType: restaurant.restaurantType || "HYBRID",
        testMode: restaurant.testMode === true,
        billingTemplate: getBillingTemplate(restaurant),
      },
    });
  } catch (err) {
    logger.error(err);
    return sendError(res, err.message);
  }
};

const createManualBill = async (req, res) => {
  let session;

  try {
    const {
      items = [],
      orderType = "TAKEAWAY",
      customerPhone = "",
      customerEmail = "",
      paymentMethod = "",
      cgstRate,
      sgstRate,
      serviceCharge = 0,
      packagingCharge = 0,
      showPackagingCharge,
        extraCharge = 0,
        extraChargeReason = "",
        showServiceCharge,
        discount = 0,
        discountType = "AMOUNT",
        complimentaryType = "NONE",
      complimentaryItems = [],
      complimentaryNote = "",
      offlineId,
    } = req.body;

    if (!Array.isArray(items) || items.length === 0) {
      return sendError(res, "Select at least one menu item");
    }

    const normalizedCustomerEmail = sanitizeText(customerEmail).toLowerCase();
    const normalizedCustomerPhone = sanitizeText(customerPhone);

    if (normalizedCustomerEmail && !isValidEmail(normalizedCustomerEmail)) {
      return sendError(res, "Enter a valid customer email");
    }

    if (normalizedCustomerPhone && !isValidPhone(normalizedCustomerPhone)) {
      return sendError(res, "Enter a valid customer phone number");
    }

    const normalizedType = [
      "TAKEAWAY",
      "ONLINE",
      "PACKAGING",
      "OTHER",
    ].includes(orderType)
      ? orderType
      : "TAKEAWAY";
    const normalizedPaymentMethod = await resolvePaymentMethod(
      req.user.restaurant,
      paymentMethod
    );
    const restaurantSettings = await Restaurant.findById(req.user.restaurant)
      .select("billingTemplate")
      .lean();
    const restaurantBillingTemplate = getBillingTemplate(restaurantSettings);

    session = await mongoose.startSession();
    session.startTransaction();

    const itemIds = items.map((item) => sanitizeText(item.menuItem)).filter(Boolean);
    const menuItems = await Menu.find({
      _id: { $in: itemIds },
      restaurant: req.user.restaurant,
      isAvailable: true,
    })
      .populate({
        path: "ingredients.item",
        select: "name unit quantity isActive",
      })
      .session(session);
    const menuById = new Map(menuItems.map((item) => [String(item._id), item]));

    const orderItems = items.map((item) => {
      const menu = menuById.get(sanitizeText(item.menuItem));
      const quantity = Math.floor(sanitizeAmount(item.quantity));

      if (!menu) {
        throw new Error("One or more selected menu items are not available");
      }

      if (quantity < 1) {
        throw new Error("Quantity must be at least 1");
      }

      return {
        menuItem: menu._id,
        quantity,
        customization: Array.isArray(item.customization)
          ? item.customization.map(sanitizeText).filter(Boolean)
          : [],
        status: "SERVED",
        price: menu.price,
        gstFree: Boolean(menu.gstFree),
      };
    });

    const now = new Date();
    await deductInventoryForManualBill({
      menuById,
      orderItems,
      restaurantId: req.user.restaurant,
      userId: req.user.id,
      userName: req.user.name,
      session,
    });

    const [order] = await Order.create(
      [
        {
          restaurant: req.user.restaurant,
          table: null,
          waiter: null,
          chef: null,
          orderType: normalizedType,
          items: orderItems,
          customerPhone: normalizedCustomerPhone || null,
          status: "SERVED",
          acceptedAt: now,
          preparingAt: now,
          readyAt: now,
          servedAt: now,
        },
      ],
      { session }
    );

    const billableOrderItems = getBillableOrderItems(order);
    const totals = calculateManualBillTotals({
      orderItems: billableOrderItems,
      complimentaryType,
      complimentaryItems,
      cgstRate: cgstRate ?? restaurantBillingTemplate.cgstRate,
      sgstRate: sgstRate ?? restaurantBillingTemplate.sgstRate,
      serviceCharge,
      packagingCharge,
      extraCharge,
      discount,
      discountType,
    });
    const normalizedComplimentaryType =
      complimentaryType === "FULL_ORDER" || complimentaryType === "ITEMS"
        ? complimentaryType
        : "NONE";
    const selectedComplimentaryMenuIds = new Set(
      normalizeIdList(complimentaryItems).map(String)
    );
    const complimentaryOrderItems =
      normalizedComplimentaryType === "FULL_ORDER"
        ? billableOrderItems
        : normalizedComplimentaryType === "ITEMS"
          ? billableOrderItems.filter((item) =>
              selectedComplimentaryMenuIds.has(String(item.menuItem))
            )
          : [];
    const finalComplimentaryType =
      complimentaryOrderItems.length > 0 ? normalizedComplimentaryType : "NONE";

    const [bill] = await Bill.create(
      [
        {
          restaurant: req.user.restaurant,
          billNo: await allocateBillNumber(req.user.restaurant, session),
          order: order._id,
          offlineId: typeof offlineId === "string" ? offlineId.slice(0, 64) : undefined,
          accountant: req.user.id,
          generatedBy: req.user.id,
          generatedAt: now,
          itemsTotal: totals.itemsTotal,
          taxableAmount: totals.taxableAmount,
          cgstRate: totals.cgstRate,
          sgstRate: totals.sgstRate,
          cgst: totals.cgst,
          sgst: totals.sgst,
          serviceCharge: totals.serviceCharge,
          showServiceCharge:
            typeof showServiceCharge === "boolean" ? showServiceCharge : undefined,
          packagingCharge: totals.packagingCharge,
          showPackagingCharge:
            typeof showPackagingCharge === "boolean"
              ? showPackagingCharge
              : undefined,
          extraCharge: totals.extraCharge,
          extraChargeReason:
            totals.extraCharge > 0 ? sanitizeText(extraChargeReason) : "",
          discount: totals.discount,
          discountType: totals.discountType,
          discountValue: totals.discountValue,
          complimentaryType: finalComplimentaryType,
          complimentaryItems: complimentaryOrderItems.map((item) => item._id),
          complimentaryAmount: totals.complimentaryAmount,
          complimentaryNote:
            finalComplimentaryType === "NONE" ? "" : sanitizeText(complimentaryNote),
          customerEmail: normalizedCustomerEmail,
          customerPhone: normalizedCustomerPhone,
          totalAmount: totals.totalAmount,
          paymentStatus: "PAID",
          paymentMethod: normalizedPaymentMethod,
          paidAt: now,
        },
      ],
      { session }
    );

    await Order.findByIdAndUpdate(
      order._id,
      {
        status: "PAID",
        paidAt: now,
      },
      { session }
    );

    await session.commitTransaction();
    session.endSession();
    session = null;

    invalidateCacheNamespaces([
      "dashboard",
      `menu-analytics:${req.user.restaurant}`,
    ]);

    const populatedBill = await findBillWithOrder({
      _id: bill._id,
      restaurant: req.user.restaurant,
    });
    const printJob = await buildManualBillPrintJob(bill._id, req.user.id);
    const kotPrintJob = await buildManualKotPrintJob(populatedBill, req.user.id);

    return sendSuccess(
      res,
      { ...populatedBill.toObject(), printJob, kotPrintJob },
      201
    );
  } catch (err) {
    if (session) {
      await session.abortTransaction();
      session.endSession();
    }

    logger.error(err);
    return sendError(res, err.message);
  }
};

/* ===============================
   ACCOUNTANT TABLE BILLING
   (waiter takes the order on paper, accountant enters it per table)
=============================== */
const buildTableBillFields = ({ order, body = {}, bill = null, template = {} }) => {
  const orderItems = getBillableOrderItems(order);
  const has = (key) => body[key] !== undefined && body[key] !== null;

  let complimentaryType = has("complimentaryType")
    ? body.complimentaryType
    : bill?.complimentaryType || "NONE";
  let complimentaryMenuIds = has("complimentaryItems")
    ? normalizeIdList(body.complimentaryItems).map(String)
    : orderItems
        .filter((item) =>
          (bill?.complimentaryItems || []).some((id) => String(id) === String(item._id))
        )
        .map((item) => String(item.menuItem));

  const totals = calculateManualBillTotals({
    orderItems,
    complimentaryType,
    complimentaryItems: complimentaryMenuIds,
    cgstRate: body.cgstRate ?? bill?.cgstRate ?? template.cgstRate,
    sgstRate: body.sgstRate ?? bill?.sgstRate ?? template.sgstRate,
    serviceCharge: body.serviceCharge ?? bill?.serviceCharge ?? 0,
    packagingCharge: body.packagingCharge ?? bill?.packagingCharge ?? 0,
    extraCharge: body.extraCharge ?? bill?.extraCharge ?? 0,
    discount: body.discount ?? bill?.discountValue ?? 0,
    discountType: body.discountType ?? bill?.discountType ?? "AMOUNT",
  });

  const selected = new Set(complimentaryMenuIds);
  const complimentaryOrderItems =
    complimentaryType === "FULL_ORDER"
      ? orderItems
      : complimentaryType === "ITEMS"
        ? orderItems.filter((item) => selected.has(String(item.menuItem)))
        : [];
  const finalComplimentaryType =
    complimentaryOrderItems.length > 0 ? complimentaryType : "NONE";

  const fields = {
    itemsTotal: totals.itemsTotal,
    taxableAmount: totals.taxableAmount,
    cgstRate: totals.cgstRate,
    sgstRate: totals.sgstRate,
    cgst: totals.cgst,
    sgst: totals.sgst,
    serviceCharge: totals.serviceCharge,
    packagingCharge: totals.packagingCharge,
    extraCharge: totals.extraCharge,
    extraChargeReason:
      totals.extraCharge > 0
        ? sanitizeText(has("extraChargeReason") ? body.extraChargeReason : bill?.extraChargeReason)
        : "",
    discount: totals.discount,
    discountType: totals.discountType,
    discountValue: totals.discountValue,
    complimentaryType: finalComplimentaryType,
    complimentaryItems: complimentaryOrderItems.map((item) => item._id),
    complimentaryAmount: totals.complimentaryAmount,
    complimentaryNote:
      finalComplimentaryType === "NONE"
        ? ""
        : sanitizeText(has("complimentaryNote") ? body.complimentaryNote : bill?.complimentaryNote),
    totalAmount: totals.totalAmount,
  };
  if (has("customerPhone")) fields.customerPhone = sanitizeText(body.customerPhone);
  if (has("customerEmail")) fields.customerEmail = sanitizeText(body.customerEmail).toLowerCase();
  if (typeof body.showServiceCharge === "boolean") fields.showServiceCharge = body.showServiceCharge;
  if (typeof body.showPackagingCharge === "boolean") fields.showPackagingCharge = body.showPackagingCharge;
  return fields;
};

const assertAccountantBillingRestaurant = async (restaurantId) => {
  const restaurant = await Restaurant.findById(restaurantId)
    .select("name restaurantType billingTemplate")
    .lean();
  if (!restaurant) {
    throw Object.assign(new Error("Restaurant not found"), { status: 404 });
  }
  if (restaurant.restaurantType !== "ACCOUNTANT_BILLING") {
    throw Object.assign(
      new Error("Table billing is not enabled for this restaurant"),
      { status: 403 }
    );
  }
  return restaurant;
};

const findOpenTableBill = async (restaurantId, tableId) => {
  const orders = await Order.find({
    restaurant: restaurantId,
    table: tableId,
    orderType: "DINE_IN",
    status: { $nin: ["PAID", "CANCELLED"] },
  })
    .select("_id")
    .lean();
  if (orders.length === 0) return null;
  return Bill.findOne({
    restaurant: restaurantId,
    order: { $in: orders.map((o) => o._id) },
    paymentStatus: "PENDING",
  }).sort({ createdAt: -1 });
};

const getTableBoard = async (req, res) => {
  try {
    await assertAccountantBillingRestaurant(req.user.restaurant);
    const tables = await Table.find({ restaurant: req.user.restaurant })
      .sort({ tableNumber: 1 })
      .select("tableNumber capacity status")
      .lean();
    const openOrders = await Order.find({
      restaurant: req.user.restaurant,
      table: { $in: tables.map((t) => t._id) },
      orderType: "DINE_IN",
      status: { $nin: ["PAID", "CANCELLED"] },
    })
      .select("_id table")
      .lean();
    const bills = await Bill.find({
      restaurant: req.user.restaurant,
      order: { $in: openOrders.map((o) => o._id) },
      paymentStatus: "PENDING",
    })
      .select("order billNo totalAmount")
      .lean();
    const billByOrder = new Map(bills.map((b) => [String(b.order), b]));
    const billByTable = new Map();
    openOrders.forEach((o) => {
      const bill = billByOrder.get(String(o._id));
      if (bill) billByTable.set(String(o.table), bill);
    });

    return sendSuccess(
      res,
      tables.map((t) => {
        const bill = billByTable.get(String(t._id));
        return {
          ...t,
          openBill: bill
            ? { _id: bill._id, billNo: bill.billNo, totalAmount: bill.totalAmount }
            : null,
        };
      })
    );
  } catch (err) {
    logger.error(err);
    return sendError(res, err.message, err.status || 400);
  }
};

const getTableOrder = async (req, res) => {
  try {
    await assertAccountantBillingRestaurant(req.user.restaurant);
    const open = await findOpenTableBill(req.user.restaurant, req.params.tableId);
    if (!open) return sendSuccess(res, null);
    return sendSuccess(res, await findBillWithOrder({ _id: open._id }));
  } catch (err) {
    logger.error(err);
    return sendError(res, err.message, err.status || 400);
  }
};

const generateTableBill = async (req, res) => {
  let session;
  try {
    const restaurantSettings = await assertAccountantBillingRestaurant(
      req.user.restaurant
    );
    const { items = [] } = req.body;
    if (!Array.isArray(items) || items.length === 0) {
      return sendError(res, "Select at least one menu item");
    }

    const table = await Table.findOne({
      _id: req.params.tableId,
      restaurant: req.user.restaurant,
    });
    if (!table) return sendError(res, "Table not found", 404);

    const template = getBillingTemplate(restaurantSettings);
    session = await mongoose.startSession();
    session.startTransaction();

    const menuItems = await Menu.find({
      _id: { $in: items.map((i) => sanitizeText(i.menuItem)).filter(Boolean) },
      restaurant: req.user.restaurant,
      isAvailable: true,
    })
      .populate({ path: "ingredients.item", select: "name unit quantity isActive" })
      .session(session);
    const menuById = new Map(menuItems.map((m) => [String(m._id), m]));

    const now = new Date();
    const existingBill = await findOpenTableBill(req.user.restaurant, table._id);
    const existingOrder = existingBill
      ? await Order.findById(existingBill.order).session(session)
      : null;

    const newItems = items.map((item) => {
      const menu = menuById.get(sanitizeText(item.menuItem));
      const quantity = Math.floor(sanitizeAmount(item.quantity));
      if (!menu) throw new Error("One or more selected menu items are not available");
      if (quantity < 1) throw new Error("Quantity must be at least 1");
      return {
        menuItem: menu._id,
        quantity,
        customization: Array.isArray(item.customization)
          ? item.customization.map(sanitizeText).filter(Boolean)
          : [],
        status: "SERVED",
        price: menu.price,
        gstFree: Boolean(menu.gstFree),
        isAdditional: Boolean(existingOrder),
        addedAt: now,
      };
    });

    await deductInventoryForManualBill({
      menuById,
      orderItems: newItems,
      restaurantId: req.user.restaurant,
      userId: req.user.id,
      userName: req.user.name,
      session,
    });

    let order = existingOrder;
    if (order) {
      order.items.push(...newItems);
      await order.save({ session });
    } else {
      [order] = await Order.create(
        [
          {
            restaurant: req.user.restaurant,
            table: table._id,
            waiter: null,
            chef: null,
            orderType: "DINE_IN",
            items: newItems,
            status: "SERVED",
            acceptedAt: now,
            preparingAt: now,
            readyAt: now,
            servedAt: now,
          },
        ],
        { session }
      );
    }

    const totalFields = buildTableBillFields({
      order,
      body: req.body,
      bill: existingBill,
      template,
    });
    // New items were added, so any bill printed earlier is out of date and
    // must be generated again before settling.
    totalFields.billPrintedAt = null;

    let billId;
    if (existingBill) {
      existingBill.set(totalFields);
      await existingBill.save({ session });
      billId = existingBill._id;
    } else {
      const [bill] = await Bill.create(
        [
          {
            restaurant: req.user.restaurant,
            billNo: await allocateBillNumber(req.user.restaurant, session),
            order: order._id,
            accountant: req.user.id,
            generatedBy: req.user.id,
            generatedAt: now,
            paymentStatus: "PENDING",
            ...totalFields,
          },
        ],
        { session }
      );
      billId = bill._id;
    }

    table.status = "occupied";
    await table.save({ session });

    // Each round gets its own KOT number and prints only the new items.
    const { dailySerial, dateKey } = await allocateDailyKotNumber({
      restaurantId: req.user.restaurant,
      printedAt: now,
      session,
    });

    await session.commitTransaction();
    session.endSession();
    session = null;

    invalidateCacheNamespaces(["dashboard", `menu-analytics:${req.user.restaurant}`]);

    const populatedBill = await findBillWithOrder({
      _id: billId,
      restaurant: req.user.restaurant,
    });

    const kotCopyCount = getKotCopyCount(template.kotCopyCount);
    const kotText = buildManualKotReceiptText({
      order: {
        orderType: `DINE-IN T${table.tableNumber}`,
        createdAt: now,
        items: newItems.map((i) => ({
          ...i,
          name: menuById.get(String(i.menuItem))?.name,
        })),
      },
      restaurant: populatedBill.restaurant,
      dailyKotNumber: dailySerial,
    });
    const agent = await PrintAgent.findOne({
      restaurant: req.user.restaurant,
      isActive: true,
    }).sort({ updatedAt: -1 });
    const kotPrintJob = {
      _id: `table-kot-${billId}-${dailySerial}`,
      restaurant: req.user.restaurant,
      bill: billId,
      requestedBy: req.user.id,
      printerName:
        String(process.env.KOT_DEFAULT_PRINTER || "").trim() ||
        agent?.billPrinterName ||
        "",
      receiptText: repeatKotReceiptText(kotText, kotCopyCount),
      payload: {
        kotNo: String(dailySerial),
        dailyKotNumber: dailySerial,
        kotDateKey: dateKey,
        copyCount: kotCopyCount,
      },
      copyCount: kotCopyCount,
      status: "LOCAL",
    };

    return sendSuccess(
      res,
      { ...populatedBill.toObject(), kotPrintJob },
      201
    );
  } catch (err) {
    if (session) {
      await session.abortTransaction();
      session.endSession();
    }
    logger.error(err);
    return sendError(res, err.message, err.status || 400);
  }
};

// Before the final bill the accountant can correct what was already sent:
// reduce a quantity or remove an item. (To add more, send a new KOT.)
const editTableOrderItems = async (req, res) => {
  let session;
  try {
    const restaurantSettings = await assertAccountantBillingRestaurant(req.user.restaurant);
    const openBill = await findOpenTableBill(req.user.restaurant, req.params.tableId);
    if (!openBill) return sendError(res, "No running order for this table", 404);
    const [employee, table, agent] = await Promise.all([
      Employee.findById(req.user.id).select("name").lean(),
      Table.findOne({ _id: req.params.tableId, restaurant: req.user.restaurant }).lean(),
      PrintAgent.findOne({ restaurant: req.user.restaurant, isActive: true }).sort({ updatedAt: -1 }),
    ]);
    if (!table) return sendError(res, "Table not found", 404);
    const now = new Date();
    const eventId = new mongoose.Types.ObjectId();
    let closed = false;
    let cancellationKotPrintJob;
    session = await mongoose.startSession();
    await session.withTransaction(async () => {
      const bill = await Bill.findOne({ _id: openBill._id, restaurant: req.user.restaurant, paymentStatus: "PENDING" }).session(session);
      if (!bill) throw new Error("This bill is no longer open");
      const order = await Order.findOne({ _id: bill.order, restaurant: req.user.restaurant, status: { $nin: ["PAID", "CANCELLED"] } }).session(session);
      if (!order) throw new Error("This order is no longer open");
      const planned = planItemCancellations(order.items, req.body?.changes);
      const menu = await Menu.find({ _id: { $in: planned.map(({ item }) => item.menuItem) } }).select("name").session(session).lean();
      const names = new Map(menu.map((item) => [String(item._id), item.name]));
      const event = {
        _id: eventId, tableNumber: String(table.tableNumber),
        printerName: String(process.env.KOT_DEFAULT_PRINTER || "").trim() || agent?.billPrinterName || "",
        cancelledBy: req.user.id, cancelledByName: employee?.name || String(req.user.id), cancelledAt: now,
        items: planned.map(({ item, cancelledQuantity, reason }) => ({
          itemId: item._id, menuItem: item.menuItem,
          name: names.get(String(item.menuItem)) || "Unavailable item",
          quantity: cancelledQuantity, price: item.price, reason,
        })),
      };
      event.receiptText = cancellationReceipt({ restaurantName: restaurantSettings.name, table: table.tableNumber, orderNo: order.orderNo, event, isTest: order.isTest });
      order.cancellations.push(event);
      for (const { item, quantity, reason } of planned) {
        if (quantity === 0) {
          item.cancellationStage = item.status === "PENDING" ? "BEFORE_PREPARATION" : "AFTER_PREPARATION";
          item.status = "CANCELLED";
          item.cancelledAt = now;
          item.cancelledBy = req.user.id;
          item.cancellationReason = reason;
        } else item.quantity = quantity;
      }
      closed = getBillableOrderItems(order).length === 0;
      if (closed) {
        order.status = "CANCELLED";
        bill.paymentStatus = "VOID";
        bill.voidedAt = now;
        bill.voidedBy = req.user.id;
        bill.voidReason = "All items cancelled; see cancellation history for reasons";
        await Table.findByIdAndUpdate(table._id, { status: "available" }, { session });
      } else {
        bill.set(buildTableBillFields({ order, body: {}, bill, template: getBillingTemplate(restaurantSettings) }));
      }
      bill.billPrintedAt = null;
      await order.save({ session });
      await bill.save({ session });
      cancellationKotPrintJob = {
        _id: String(eventId), restaurant: req.user.restaurant, bill: bill._id,
        requestedBy: req.user.id,
        printerName: event.printerName,
        receiptText: event.receiptText, status: "LOCAL",
      };
    });
    invalidateCacheNamespaces(["dashboard", `menu-analytics:${req.user.restaurant}`]);
    if (closed) return sendSuccess(res, { closed: true, cancellationKotPrintJob });
    const populatedBill = await findBillWithOrder({ _id: openBill._id, restaurant: req.user.restaurant });
    return sendSuccess(res, { ...populatedBill.toObject(), cancellationKotPrintJob });
  } catch (err) {
    logger.error(err);
    return sendError(res, err.message, err.status || 400);
  } finally {
    if (session) await session.endSession();
  }
};

// Step 2 of table billing: print the final bill for everything sent so far.
const generateTableFinalBill = async (req, res) => {
  try {
    const restaurantSettings = await assertAccountantBillingRestaurant(
      req.user.restaurant
    );

    const bill = await findOpenTableBill(req.user.restaurant, req.params.tableId);
    if (!bill) {
      return sendError(res, "No running order for this table. Send a KOT first.", 404);
    }

    const order = await Order.findById(bill.order);
    if (!order || getBillableOrderItems(order).length === 0) {
      return sendError(res, "There are no items to bill on this table");
    }

    bill.set(
      buildTableBillFields({
        order,
        body: req.body,
        bill,
        template: getBillingTemplate(restaurantSettings),
      })
    );
    bill.billPrintedAt = new Date();
    await bill.save();

    const printJob = await buildManualBillPrintJob(bill._id, req.user.id);
    const populatedBill = await findBillWithOrder({
      _id: bill._id,
      restaurant: req.user.restaurant,
    });

    return sendSuccess(res, { ...populatedBill.toObject(), printJob });
  } catch (err) {
    logger.error(err);
    return sendError(res, err.message, err.status || 400);
  }
};

const settleTableBill = async (req, res) => {
  try {
    await assertAccountantBillingRestaurant(req.user.restaurant);
    const { paymentMethod, cashReceived = 0, cardLast4 = "" } = req.body;
    const last4 = String(cardLast4 || "").trim();
    if (last4 && !/^\d{4}$/.test(last4)) {
      return sendError(res, "Card last 4 digits must be exactly 4 numbers");
    }

    const bill = await findOpenTableBill(req.user.restaurant, req.params.tableId);
    if (!bill) return sendError(res, "No open bill for this table", 404);
    if (!bill.billPrintedAt) {
      return sendError(res, "Generate the bill before settling", 409);
    }

    // Charges / discount / complimentary may be adjusted at settlement time.
    {
      const order = await Order.findById(bill.order);
      bill.set(
        buildTableBillFields({
          order,
          body: req.body,
          bill,
          template: getBillingTemplate(await Restaurant.findById(bill.restaurant).select("billingTemplate").lean()),
        })
      );
    }

    const now = new Date();
    bill.paymentStatus = "PAID";
    bill.paymentMethod = await resolvePaymentMethod(bill.restaurant, paymentMethod);
    bill.cardLast4 = bill.paymentMethod === "CARD" ? last4 : "";
    bill.accountant = req.user.id;
    bill.paidAt = now;
    await bill.save();

    await Order.findByIdAndUpdate(bill.order, { status: "PAID", paidAt: now });
    await Table.findByIdAndUpdate(req.params.tableId, { status: "available" });

    const populatedBill = await findBillWithOrder({
      _id: bill._id,
      restaurant: req.user.restaurant,
    });
    const agent = await PrintAgent.findOne({
      restaurant: bill.restaurant,
      isActive: true,
    }).sort({ updatedAt: -1 });

    const settlementPrintJob = {
      _id: `local-settlement-${bill._id}`,
      restaurant: bill.restaurant,
      bill: bill._id,
      requestedBy: req.user.id,
      printerName: agent?.billPrinterName || "",
      receiptText: buildSettlementReceiptText(populatedBill, {
        cashReceived: sanitizeAmount(cashReceived),
      }),
      status: "LOCAL",
    };

    invalidateCacheNamespaces(["dashboard"]);
    // Restaurant setting: "Print settlement slip" = No -> nothing is printed.
    const printSlip =
      getBillingTemplate(populatedBill.restaurant).printSettlementSlip !== false;
    return sendSuccess(res, {
      ...populatedBill.toObject(),
      settlementPrintJob: printSlip ? settlementPrintJob : null,
    });
  } catch (err) {
    logger.error(err);
    return sendError(res, err.message, err.status || 400);
  }
};

const getHistory = async (req, res) => {
  try {
    const { query } = await buildBillingHistoryQuery(req);
    delete query._requestedOrderType;
    // On-screen history also lists voided bills (marked VOID); Excel stays PAID-only.
    query.paymentStatus = { $in: ["PAID", "VOID"] };

    const bills = await Bill.find(query)
      .populate("restaurant")
      .populate({
        path: "order",
        populate: [
          { path: "table", select: "tableNumber status" },
          { path: "joinedTables", select: "tableNumber" },
        ],
      })
      .sort({ updatedAt: -1 });

    return sendSuccess(res, filterBillingHistoryRecords(bills, req));
  } catch (err) {
    logger.error(err);
    return sendError(res, err.message);
  }
};

const exportBillingHistoryExcel = async (req, res) => {
  try {
    const { query } = await buildBillingHistoryQuery(req);
    delete query._requestedOrderType;

    const bills = await Bill.find(query)
      .populate({
        path: "order",
        populate: [
          { path: "table", select: "tableNumber status" },
          { path: "joinedTables", select: "tableNumber" },
        ],
      })
      .sort({ updatedAt: -1 });

    const filteredBills = filterBillingHistoryRecords(bills, req);
    const totalAmount = filteredBills.reduce(
      (sum, bill) => sum + Number(bill.totalAmount || 0),
      0
    );

    const workbook = new ExcelJS.Workbook();
    workbook.creator = "F&B ERP";
    workbook.created = new Date();

    const worksheet = workbook.addWorksheet("Billing History");
    worksheet.columns = [
      { header: "Bill No", key: "billNo", width: 24 },
      { header: "Date", key: "date", width: 24 },
      { header: "Billing Amount", key: "billingAmount", width: 18 },
    ];

    worksheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    worksheet.getRow(1).fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF047857" },
    };

    filteredBills.forEach((bill) => {
      worksheet.addRow({
        billNo: bill.billNo || bill._id?.toString() || "N/A",
        date: formatHistoryDate(bill.updatedAt || bill.createdAt),
        billingAmount: Number(bill.totalAmount || 0),
      });
    });

    const totalRow = worksheet.addRow({
      billNo: "Total Amount",
      date: "",
      billingAmount: totalAmount,
    });
    totalRow.font = { bold: true };

    worksheet.getColumn("billingAmount").numFmt = "0.00";
    worksheet.eachRow((row) => {
      row.eachCell((cell) => {
        cell.border = {
          top: { style: "thin" },
          left: { style: "thin" },
          bottom: { style: "thin" },
          right: { style: "thin" },
        };
      });
    });

    const fileFrom = sanitizeText(req.query.dateFrom) || "all";
    const fileTo = sanitizeText(req.query.dateTo) || "latest";
    const filename = `billing-history-${fileFrom}-to-${fileTo}.xlsx`;

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);

    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    logger.error(err);
    return sendError(res, err.message, 500);
  }
};

const customizeBill = async (req, res) => {
  try {
    const { id } = req.params;

    const bill = await findBillWithOrder({
      _id: id,
      restaurant: req.user.restaurant,
      paymentStatus: "PENDING",
    });

    if (!bill) return sendError(res, "Pending bill not found", 404);

    const complimentary = resolveComplimentaryDetails({
      order: bill.order,
      complimentaryType:
        req.body.complimentaryType ?? bill.complimentaryType ?? "NONE",
      complimentaryItems:
        req.body.complimentaryItems ?? bill.complimentaryItems ?? [],
    });

    const originalItemsTotal = Array.isArray(bill.order?.items)
      ? getBillableOrderItems(bill.order).reduce(
          (sum, item) => sum + getOrderItemAmount(item),
          0
        )
      : bill.itemsTotal + sanitizeAmount(bill.complimentaryAmount);

    const freeItemIds = new Set((complimentary.complimentaryItems || []).map(String));
    const gstFreeAmount = Array.isArray(bill.order?.items)
      ? getBillableOrderItems(bill.order)
          .filter((item) => item.gstFree === true && !freeItemIds.has(String(item._id)))
          .reduce((sum, item) => sum + getOrderItemAmount(item), 0)
      : 0;

    const totals = calculateBillTotals({
      itemsTotal: originalItemsTotal,
      gstFreeAmount,
      complimentaryAmount: complimentary.complimentaryAmount,
      cgstRate: req.body.cgstRate ?? bill.cgstRate ?? 2.5,
      sgstRate: req.body.sgstRate ?? bill.sgstRate ?? 2.5,
      serviceCharge: req.body.serviceCharge ?? bill.serviceCharge ?? 0,
      packagingCharge: req.body.packagingCharge ?? bill.packagingCharge ?? 0,
      extraCharge: req.body.extraCharge ?? bill.extraCharge ?? 0,
      discount: req.body.discount ?? bill.discountValue ?? bill.discount ?? 0,
      discountType: req.body.discountType ?? bill.discountType ?? "AMOUNT",
    });

    bill.itemsTotal = totals.itemsTotal;
    bill.taxableAmount = totals.taxableAmount;
    bill.complimentaryType = complimentary.complimentaryType;
    bill.complimentaryItems = complimentary.complimentaryItems;
    bill.complimentaryAmount = complimentary.complimentaryAmount;
    bill.complimentaryNote =
      complimentary.complimentaryType === "NONE"
        ? ""
        : sanitizeText(req.body.complimentaryNote ?? bill.complimentaryNote);
    bill.cgstRate = totals.cgstRate;
    bill.sgstRate = totals.sgstRate;
    bill.cgst = totals.cgst;
    bill.sgst = totals.sgst;
    bill.serviceCharge = totals.serviceCharge;
    if (typeof req.body.showServiceCharge === "boolean") {
      bill.showServiceCharge = req.body.showServiceCharge;
    }
    bill.packagingCharge = totals.packagingCharge;
    if (typeof req.body.showPackagingCharge === "boolean") {
      bill.showPackagingCharge = req.body.showPackagingCharge;
    }
    bill.extraCharge = totals.extraCharge;
    bill.extraChargeReason =
      totals.extraCharge > 0
        ? sanitizeText(req.body.extraChargeReason ?? bill.extraChargeReason)
        : "";
    bill.discount = totals.discount;
    bill.discountType = totals.discountType;
    bill.discountValue = totals.discountValue;
    bill.totalAmount = totals.totalAmount;
    bill.customerEmail = sanitizeText(req.body.customerEmail).toLowerCase();
    bill.customerPhone = sanitizeText(req.body.customerPhone);
    bill.generatedBy = req.user.id;
    bill.generatedAt = new Date();

    if (bill.customerEmail && !isValidEmail(bill.customerEmail)) {
      return sendError(res, "Enter a valid customer email");
    }

    if (bill.customerPhone && !isValidPhone(bill.customerPhone)) {
      return sendError(res, "Enter a valid customer phone number");
    }

    await bill.save();
    const printJob = await queueBillPrintJob(bill._id, req.user.id);
    const kotPrintJobs = bill.order?._id
      ? await KotPrintJob.find({
          restaurant: req.user.restaurant,
          order: bill.order._id,
        })
          .sort({ createdAt: 1, cuisine: 1 })
          .lean()
      : [];

    const sendToEmail = Boolean(req.body.sendToEmail);
    const sendToPhone = Boolean(req.body.sendToPhone);

    let deliveryMessage = "";
    const delivery = {
      email: {
        requested: sendToEmail,
        sent: false,
        message: "",
      },
      whatsapp: {
        requested: sendToPhone,
        sent: false,
        message: "",
        url: "",
      },
    };

    if (sendToEmail && bill.customerEmail) {
      if (!isMailerConfigured()) {
        delivery.email.message =
          "Email delivery is not configured yet. Customer email was saved.";
      } else {
        // SMTP can take seconds; do not make the cashier wait for it.
        sendCustomerBillEmail({
          to: bill.customerEmail,
          bill,
          feedbackUrl: buildPublicFeedbackUrl(bill._id, getRequestOrigin(req)),
        }).catch((err) => {
          logger.error({ err }, "Failed to send customer bill email");
        });
        delivery.email.sent = true;
        delivery.email.message = "Bill is being emailed to the customer.";
      }
    }

    if (sendToPhone) {
      if (!bill.customerPhone) {
        delivery.whatsapp.message = "Customer phone number is required for WhatsApp.";
      } else if (isTwilioWhatsAppConfigured()) {
        const mediaUrl = buildPublicBillPdfUrl(bill._id);
        const twilioResult = await sendTwilioWhatsAppMessage({
          to: bill.customerPhone,
          message: buildWhatsAppBillMessage(bill, req),
          mediaUrl,
        });

        delivery.whatsapp.sent = twilioResult.sent;
        delivery.whatsapp.message = twilioResult.sent
          ? mediaUrl
            ? "Bill PDF sent to customer WhatsApp."
            : "Bill details sent to customer WhatsApp. Add PUBLIC_API_URL to attach the PDF."
          : twilioResult.reason || "Twilio WhatsApp delivery failed.";
        delivery.whatsapp.mediaUrl = mediaUrl;
      } else if (!isWhatsAppConfigured()) {
        delivery.whatsapp.url = buildWhatsAppChatUrl({
          to: bill.customerPhone,
          message: buildWhatsAppBillMessage(bill, req),
        });
        delivery.whatsapp.message =
          delivery.whatsapp.url
            ? "WhatsApp chat is ready. Please review and tap send."
            : "Customer WhatsApp phone number is invalid.";
      } else {
        const whatsappResult = await sendWhatsAppTextMessage({
          to: bill.customerPhone,
          message: buildWhatsAppBillMessage(bill, req),
        });

        delivery.whatsapp.sent = whatsappResult.sent;
        delivery.whatsapp.url = whatsappResult.sent
          ? ""
          : buildWhatsAppChatUrl({
              to: bill.customerPhone,
              message: buildWhatsAppBillMessage(bill, req),
            });
        delivery.whatsapp.message = whatsappResult.sent
          ? "Bill details sent to customer WhatsApp."
          : delivery.whatsapp.url
            ? "WhatsApp API failed, so manual WhatsApp chat is ready. Please review and tap send."
            : whatsappResult.reason || "WhatsApp delivery failed.";
      }
    }

    const deliveryMessages = [
      delivery.email.message,
      delivery.whatsapp.message,
    ].filter(Boolean);

    if (deliveryMessages.length > 0) {
      deliveryMessage = deliveryMessages.join(" ");
    }

    return sendSuccess(res, {
      bill,
      printJob,
      kotPrintJobs,
      deliveryMessage,
      delivery,
    });
  } catch (err) {
    logger.error(err);
    return sendError(res, err.message);
  }
};

const buildSettlementReceiptText = (bill, { cashReceived = 0 } = {}) => {
  const width = 32;
  const restaurant = bill.restaurant || {};
  const template = getBillingTemplate(restaurant);
  const title = template.headerTitle || restaurant.name || "Restaurant";
  const total = Number(bill.totalAmount || 0);
  const received = Number(cashReceived || 0);
  const method = String(bill.paymentMethod || "").replace(/_/g, " ");
  const lines = [
    ...(bill.isTest
      ? [receiptCenter("*** TEST - NOT VALID ***", width)]
      : []),
    receiptCenter(String(title).toUpperCase(), width),
    receiptCenter("PAYMENT SETTLEMENT", width),
    receiptLine(width),
    receiptPair("BILL NO", bill.billNo || bill._id || "N/A", width),
    receiptPair("DATE", receiptBillDate(bill.paidAt || new Date()), width),
    receiptLine(width),
    receiptPair("TOTAL", asMoney(total), width),
    receiptPair("PAID BY", method, width),
  ];

  if (bill.paymentMethod === "CARD" && /^\d{4}$/.test(bill.cardLast4 || "")) {
    lines.push(receiptPair("CARD", `XXXX ${bill.cardLast4}`, width));
  }

  if (bill.paymentMethod === "CASH" && received > 0) {
    lines.push(
      receiptPair("RECEIVED", asMoney(received), width),
      receiptPair("CHANGE", asMoney(Math.max(received - total, 0)), width)
    );
  }

  lines.push(receiptLine(width), receiptCenter("PAID - THANK YOU", width));
  return appendThermalFeed(lines.join("\n"), 9, { cut: true });
};

// Manual (walk-in) bills are created first, then settled here once the
// accountant picks how the customer paid.
const settleManualBill = async (req, res) => {
  try {
    const { paymentMethod, cashReceived = 0, cardLast4 = "" } = req.body;
    const normalizedCardLast4 = String(cardLast4 || "").trim();
    if (normalizedCardLast4 && !/^\d{4}$/.test(normalizedCardLast4)) {
      return sendError(res, "Card last 4 digits must be exactly 4 numbers");
    }

    const bill = await Bill.findOne({
      _id: req.params.id,
      restaurant: req.user.restaurant,
    });

    if (!bill) return sendError(res, "Bill not found", 404);
    if (bill.paymentStatus !== "PAID") {
      return sendError(res, "Only paid bills can be settled", 409);
    }

    bill.paymentMethod = await resolvePaymentMethod(bill.restaurant, paymentMethod);
    bill.cardLast4 = bill.paymentMethod === "CARD" ? normalizedCardLast4 : "";
    await bill.save();

    const populatedBill = await findBillWithOrder({
      _id: bill._id,
      restaurant: req.user.restaurant,
    });
    const agent = await PrintAgent.findOne({
      restaurant: bill.restaurant,
      isActive: true,
    }).sort({ updatedAt: -1 });

    const settlementPrintJob = {
      _id: `local-settlement-${bill._id}`,
      restaurant: bill.restaurant,
      bill: bill._id,
      requestedBy: req.user.id,
      printerName: agent?.billPrinterName || "",
      receiptText: buildSettlementReceiptText(populatedBill, {
        cashReceived: sanitizeAmount(cashReceived),
      }),
      status: "LOCAL",
    };

    invalidateCacheNamespaces(["dashboard"]);

    // Restaurant setting: "Print settlement slip" = No -> nothing is printed.
    const printSlip =
      getBillingTemplate(populatedBill.restaurant).printSettlementSlip !== false;
    return sendSuccess(res, {
      ...populatedBill.toObject(),
      settlementPrintJob: printSlip ? settlementPrintJob : null,
    });
  } catch (err) {
    logger.error(err);
    return sendError(res, err.message);
  }
};

const markPaid = async (req, res) => {
  try {
    const { id } = req.params;
    const { paymentMethod = "CASH" } = req.body;

    const bill = await Bill.findOne({
      _id: id,
      restaurant: req.user.restaurant,
    }).populate({
      path: "order",
      populate: [{ path: "table" }, { path: "joinedTables", select: "tableNumber" }],
    });

    if (!bill) return sendError(res, "Bill not found", 404);

    if (bill.paymentStatus !== "PENDING") {
      return sendError(res, `Bill is already ${bill.paymentStatus.toLowerCase()}`, 409);
    }

    bill.paymentStatus = "PAID";
    bill.paymentMethod = await resolvePaymentMethod(bill.restaurant, paymentMethod);
    bill.accountant = req.user.id;
    bill.paidAt = new Date();

    await bill.save();

    if (bill.order?._id) {
      await Order.findByIdAndUpdate(bill.order._id, {
        status: "PAID",
        paidAt: bill.paidAt,
      });
    }

    if (bill.order?.table) {
      const orderTableIds = [bill.order.table, ...(bill.order.joinedTables || [])].map(
        (table) => table?._id || table
      );
      await Table.updateMany({ _id: { $in: orderTableIds } }, { status: "available" });
    }

    return sendSuccess(res, bill);
  } catch (err) {
    logger.error(err);
    return sendError(res, err.message);
  }
};

// A request never changes the payment status or reopens a settled order.
const voidBill = async (req, res) => {
  try {
    if (req.user.role !== "accountant") return sendError(res, "Accountant access required", 403);
    const reason = sanitizeText(req.body.reason);
    if (reason.length < 5 || reason.length > 300) {
      return sendError(res, "Enter a reason between 5 and 300 characters", 400);
    }
    const bill = await Bill.findOneAndUpdate(
      {
        _id: req.params.id,
        restaurant: req.user.restaurant,
        paymentStatus: "PAID",
        "voidRequest.status": { $ne: "PENDING" },
      },
      { $set: { voidRequest: {
        status: "PENDING",
        requestId: new mongoose.Types.ObjectId(),
        reason,
        requestedBy: req.user.id,
        requestedAt: new Date(),
      } } },
      { new: true, runValidators: true }
    );
    if (!bill) return sendError(res, "Paid bill unavailable or a void request is already pending", 409);
    return sendSuccess(res, bill);
  } catch (err) {
    logger.error(err);
    return sendError(res, err.message);
  }
};

const getVoidRequests = async (req, res) => {
  try {
    if (req.user.role !== "admin") return sendError(res, "Admin access required", 403);
    const restaurantIds = await getAuthorizedRestaurantIds(req);
    const bills = await Bill.find({
      restaurant: { $in: restaurantIds },
      paymentStatus: "PAID",
      "voidRequest.status": "PENDING",
    })
      .populate("restaurant", "name")
      .populate("voidRequest.requestedBy", "name")
      .populate({ path: "order", select: "table orderType", populate: { path: "table", select: "tableNumber" } })
      .sort({ "voidRequest.requestedAt": 1 });
    return sendSuccess(res, bills);
  } catch (err) {
    logger.error(err);
    return sendError(res, err.message);
  }
};

const reviewVoidRequest = async (req, res) => {
  try {
    if (req.user.role !== "admin") return sendError(res, "Admin access required", 403);
    const { decision, requestId } = req.body;
    if (!["APPROVED", "REJECTED"].includes(decision) || !mongoose.isValidObjectId(requestId)) {
      return sendError(res, "A valid request and approval or rejection decision are required", 400);
    }
    const restaurantIds = await getAuthorizedRestaurantIds(req);
    const now = new Date();
    const changes = {
      "voidRequest.status": decision,
      "voidRequest.reviewedBy": req.user.id,
      "voidRequest.reviewedAt": now,
    };
    const query = {
      _id: req.params.id,
      restaurant: { $in: restaurantIds },
      paymentStatus: "PAID",
      "voidRequest.status": "PENDING",
      "voidRequest.requestId": requestId,
    };
    const target = await Bill.findOne(query).lean();
    if (!target) return sendError(res, "Pending void request not found or already reviewed", 409);
    if (decision === "APPROVED") {
      Object.assign(changes, {
        paymentStatus: "VOID",
        voidedAt: now,
        voidedBy: req.user.id,
        voidReason: target.voidRequest.reason,
      });
    }
    const bill = await Bill.findOneAndUpdate(query, { $set: changes }, { new: true, runValidators: true });
    if (!bill) return sendError(res, "This void request was already reviewed", 409);
    // Paid orders have already released their tables. Leave that closed session
    // intact: no copied bill, shared editable order, or reset of a newer session.
    invalidateCacheNamespaces(["dashboard", `menu-analytics:${bill.restaurant}`]);
    logger.info({ billId: bill._id, by: req.user.id, decision }, "Bill void request reviewed");
    return sendSuccess(res, bill);
  } catch (err) {
    logger.error(err);
    return sendError(res, err.message);
  }
};

const streamBillPDF = async (bill, res, req) => {
  try {
    const billDate =
      bill.paymentStatus === "PAID" && bill.paidAt ? bill.paidAt : bill.updatedAt || bill.createdAt;
    const template = getBillingTemplate(bill.restaurant);
    const primaryColor = normalizePdfColor(
      template.primaryColor,
      defaultBillingTemplate.primaryColor
    );
    const accentColor = normalizePdfColor(
      template.accentColor,
      defaultBillingTemplate.accentColor
    );
    const invoiceTitle = sanitizeText(template.headerTitle) || bill.restaurant?.name || "Restaurant";
    const invoiceSubtitle = sanitizeText(template.subtitle);
    const invoiceBadgeText = sanitizeText(template.invoiceBadgeText);
    const restaurantAddress =
      sanitizeText(bill.restaurant?.address) || "Address not available";
    const footerMessage =
      sanitizeText(template.footerMessage) || defaultBillingTemplate.footerMessage;
    const feedbackUrl = buildPublicFeedbackUrl(bill._id, getRequestOrigin(req));
    const terms = sanitizeText(template.terms) || defaultBillingTemplate.terms;
    const showServiceCharge =
      typeof bill.showServiceCharge === "boolean"
        ? bill.showServiceCharge
        : template.showServiceCharge;
    const logoBuffer = await loadLogoBuffer(template.logoUrl);
    const headerTextX = logoBuffer ? 115 : 55;
    const headerTextWidth = logoBuffer ? 260 : 320;
    const headerTop = 40;
    const headerHeight = 124;
    const detailsTop = headerTop + headerHeight + 16;
    const detailsTextTop = detailsTop + 15;

    const doc = new PDFDocument({ size: "A4", margin: 40 });

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `inline; filename=bill-${bill.billNo}.pdf`
    );

    doc.pipe(res);

    doc.rect(40, headerTop, 515, headerHeight).fill(accentColor);
    if (logoBuffer) {
      try {
        doc.image(logoBuffer, 55, 56, { fit: [48, 48] });
      } catch {
        // Ignore unsupported image formats and continue with the text header.
      }
    }
    doc.fillColor(primaryColor).font("Helvetica-Bold").fontSize(22).text(
      invoiceTitle,
      headerTextX,
      58,
      { width: headerTextWidth }
    );
    doc.font("Helvetica").fontSize(10).fillColor("#4b5563");
    let headerInfoY = 84;
    if (invoiceSubtitle) {
      doc.text(invoiceSubtitle, headerTextX, headerInfoY, {
        width: headerTextWidth,
      });
      headerInfoY += Math.max(
        14,
        doc.heightOfString(invoiceSubtitle, { width: headerTextWidth }) + 2
      );
    }
    doc.text(restaurantAddress, headerTextX, headerInfoY, {
      width: headerTextWidth,
    });
    headerInfoY += Math.max(
      14,
      doc.heightOfString(restaurantAddress, { width: headerTextWidth }) + 2
    );
    doc.text(`Phone: ${bill.restaurant?.phone || "N/A"}`, headerTextX, headerInfoY, {
      width: 220,
    });
    headerInfoY += 14;
    if (bill.restaurant?.gstNo) {
      doc.text(`GST: ${bill.restaurant.gstNo}`, headerTextX, headerInfoY, {
        width: 220,
      });
    }
    if (template.showRestaurantCode && bill.restaurant?.restaurantCode) {
      doc.text(`Code: ${bill.restaurant.restaurantCode}`, 245, headerInfoY, {
        width: 130,
      });
    }

    if (invoiceBadgeText) {
      doc
        .fillColor("#0f172a")
        .roundedRect(400, 56, 140, 46, 8)
        .fill(primaryColor);
      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(12).text(
        invoiceBadgeText,
        400,
        70,
        { width: 140, align: "center" }
      );
    }

    doc.fillColor("#111827");
    doc.roundedRect(40, detailsTop, 250, 88, 10).stroke("#d1d5db");
    doc.roundedRect(305, detailsTop, 250, 88, 10).stroke("#d1d5db");

    doc.font("Helvetica-Bold").fontSize(11).text("Bill Details", 55, detailsTextTop);
    doc.font("Helvetica").fontSize(10);
    doc.text(`Bill No: ${bill.billNo}`, 55, detailsTextTop + 20);
    doc.text(`Order No: ${bill.order?.orderNo || "N/A"}`, 55, detailsTextTop + 36);
    doc.text(
      `Bill Date: ${new Date(billDate).toLocaleString("en-IN", { timeZone: BILL_TIMEZONE })}`,
      55,
      detailsTextTop + 52
    );

    doc.font("Helvetica-Bold").fontSize(11).text("Order Info", 320, detailsTextTop);
    doc.font("Helvetica").fontSize(10);
    doc.text(
      `Table: ${getOrderTableLabel(bill.order) || bill.order?.orderType || "N/A"}`,
      320,
      detailsTextTop + 20
    );
    doc.text(
      `Status: ${bill.paymentStatus === "VOID" ? "Void" : bill.paymentStatus === "PAID" ? "Paid" : "Pending"}`,
      320,
      detailsTextTop + 36
    );
    doc.text(
      `Payment: ${bill.paymentMethod || "Not paid yet"}`,
      320,
      detailsTextTop + 52
    );

    const showCustomerContact =
      template.showCustomerContact && (bill.customerEmail || bill.customerPhone);

    if (showCustomerContact) {
      doc.font("Helvetica-Bold").fontSize(11).text("Customer Contact", 55, detailsTop + 94);
      doc.font("Helvetica").fontSize(10);
      if (bill.customerEmail) {
        doc.text(`Email: ${bill.customerEmail}`, 55, detailsTop + 110, {
          width: 250,
        });
      }
      if (bill.customerPhone) {
        doc.text(`Phone: ${bill.customerPhone}`, 320, detailsTop + 110, {
          width: 180,
        });
      }
    }

    const complimentaryNote = sanitizeText(bill.complimentaryNote);
    if (complimentaryNote) {
      const noteTop = showCustomerContact ? detailsTop + 136 : detailsTop + 94;
      doc.font("Helvetica-Bold").fontSize(11).text("Complimentary Reason", 55, noteTop);
      doc.font("Helvetica").fontSize(10).text(complimentaryNote, 55, noteTop + 16, {
        width: 470,
      });
    }

    let tableTop = detailsTop + 116;
    if (showCustomerContact) tableTop = detailsTop + 148;
    if (complimentaryNote) tableTop += 48;
    const columnX = {
      item: 50,
      qty: 315,
      rate: 385,
      amount: 465,
    };

    doc.roundedRect(40, tableTop, 515, 28, 6).fill(primaryColor);
    doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(10);
    doc.text("Item", columnX.item, tableTop + 9, { width: 230 });
    doc.text("Qty", columnX.qty, tableTop + 9, {
      width: 40,
      align: "right",
    });
    doc.text("Rate", columnX.rate, tableTop + 9, {
      width: 55,
      align: "right",
    });
    doc.text("Amount", columnX.amount, tableTop + 9, {
      width: 70,
      align: "right",
    });

    const complimentaryItemIds = new Set(
      normalizeIdList(bill.complimentaryItems).map(String)
    );
    const isFullOrderComplimentary = bill.complimentaryType === "FULL_ORDER";

    let rowY = tableTop + 34;
    getBillableOrderItems(bill.order).forEach((item, index) => {
      ensurePageSpace(doc, 32);

      const rowHeight = 24;
      if (index % 2 === 0) {
        doc.rect(40, rowY - 4, 515, rowHeight).fill("#f9fafb");
      }

      const itemName = item.menuItem?.name || "Menu Item";
      const itemRate = Number(item.price ?? item.menuItem?.price ?? 0);
      const quantity = Number(item.quantity || 0);
      const lineTotal = Number((itemRate * quantity).toFixed(2));
      const isComplimentary =
        isFullOrderComplimentary || complimentaryItemIds.has(String(item._id));

      doc.fillColor("#111827").font("Helvetica").fontSize(10);
      doc.text(
        isComplimentary ? `${itemName} (Complimentary)` : itemName,
        columnX.item,
        rowY,
        { width: 230 }
      );
      doc.text(String(quantity), columnX.qty, rowY, {
        width: 40,
        align: "right",
      });
      doc.text(asMoney(itemRate), columnX.rate, rowY, {
        width: 55,
        align: "right",
      });
      doc.text(isComplimentary ? "0.00" : asMoney(lineTotal), columnX.amount, rowY, {
        width: 70,
        align: "right",
      });

      rowY += 24;
    });

    doc.moveTo(40, rowY + 4).lineTo(555, rowY + 4).stroke("#d1d5db");

    const summaryTop = rowY + 22;
    drawAmountLine(doc, "Items Total", bill.itemsTotal, { y: summaryTop });
    drawAmountLine(doc, "Complimentary", bill.complimentaryAmount || 0, {
      y: summaryTop + 18,
    });
    let summaryY = summaryTop + 36;
    if (template.showTaxBreakup) {
      drawAmountLine(
        doc,
        `CGST (${sanitizeRate(bill.cgstRate, 2.5)}%)`,
        bill.cgst,
        { y: summaryY }
      );
      summaryY += 18;
      drawAmountLine(
        doc,
        `SGST (${sanitizeRate(bill.sgstRate, 2.5)}%)`,
        bill.sgst,
        { y: summaryY }
      );
      summaryY += 18;
    }
    if (showServiceCharge) {
      drawAmountLine(doc, "Service Charge", bill.serviceCharge, {
        y: summaryY,
      });
      summaryY += 18;
    }
    if (
      Number(bill.packagingCharge || 0) > 0 &&
      bill.showPackagingCharge !== false
    ) {
      drawAmountLine(doc, "Packaging Charge", bill.packagingCharge, {
        y: summaryY,
      });
      summaryY += 18;
    }
    if (Number(bill.extraCharge || 0) > 0) {
      drawAmountLine(doc, "Extra Charge", bill.extraCharge, {
        y: summaryY,
      });
      summaryY += 18;
      if (bill.extraChargeReason) {
        doc
          .font("Helvetica")
          .fontSize(9)
          .fillColor("#6B7280")
          .text(`Reason: ${bill.extraChargeReason}`, 340, summaryY, {
            width: 200,
            align: "left",
          });
        summaryY += 24;
      }
    }
    drawAmountLine(doc, getDiscountLabel(bill), bill.discount || 0, {
      y: summaryY,
    });

    doc.moveTo(340, summaryY + 24).lineTo(540, summaryY + 24).stroke("#111827");
    drawAmountLine(doc, "Grand Total", bill.totalAmount, {
      y: summaryY + 32,
      bold: true,
    });

    const footerTop = summaryY + 83;
    ensurePageSpace(doc, 80);
    doc
      .roundedRect(40, footerTop, 515, 56, 10)
      .fill(accentColor);
    doc.fillColor("#1f2937").font("Helvetica-Bold").fontSize(11).text(
      footerMessage,
      55,
      footerTop + 14,
      { width: 220 }
    );
    doc.font("Helvetica").fontSize(10).text(
      terms,
      55,
      footerTop + 30,
      { width: 410 }
    );

    if (feedbackUrl) {
      const feedbackTop = footerTop + 66;
      ensurePageSpace(doc, 40);
      doc
        .roundedRect(40, feedbackTop, 515, 34, 8)
        .fill("#ecfdf3");
      doc
        .fillColor("#166534")
        .font("Helvetica-Bold")
        .fontSize(10)
        .text("We'd love your feedback:", 55, feedbackTop + 11, { continued: true })
        .fillColor("#15803d")
        .text(` ${feedbackUrl}`, { link: feedbackUrl, underline: true });
    }

    doc.end();
  } catch (err) {
    logger.error("PDF ERROR:", err);
    return sendError(res, "Failed to generate bill PDF", 500);
  }
};

const generateBillPDF = async (req, res) => {
  try {
    const bill = await findBillForUserWithOrder(req, {
      _id: req.params.id,
    });

    if (!bill) return sendError(res, "Bill not found", 404);

    return streamBillPDF(bill, res);
  } catch (err) {
    logger.error("PDF ERROR:", err);
    return sendError(res, "Failed to generate bill PDF", 500);
  }
};

const generatePublicBillPDF = async (req, res) => {
  try {
    const { id } = req.params;
    const { token = "" } = req.query;

    if (!verifyPublicBillPdfToken(id, token)) {
      return sendError(res, "Invalid bill PDF link", 403);
    }

    const bill = await findBillWithOrder({
      _id: id,
    });

    if (!bill) return sendError(res, "Bill not found", 404);

    return streamBillPDF(bill, res);
  } catch (err) {
    logger.error("PUBLIC PDF ERROR:", err);
    return sendError(res, "Failed to generate bill PDF", 500);
  }
};

export {
  buildTableBillFields,
  calculateManualBillTotals,
  deductInventoryForManualBill,
  getBillingTemplate,
  normalizePaymentMethod,
};

export default {
  voidBill,
  getVoidRequests,
  reviewVoidRequest,
  getBillingSettings,
  getInbox,
  getHistory,
  exportBillingHistoryExcel,
  createManualBill,
  getTableBoard,
  getTableOrder,
  generateTableBill,
  generateTableFinalBill,
  editTableOrderItems,
  settleTableBill,
  customizeBill,
  getBillPrintBundle,
  markPaid,
  settleManualBill,
  generateBillPDF,
  generatePublicBillPDF,
};
