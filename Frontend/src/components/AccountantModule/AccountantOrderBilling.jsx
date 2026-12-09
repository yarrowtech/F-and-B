/* eslint-disable react-hooks/exhaustive-deps */
import React, { useEffect, useRef, useState } from "react";
import {
  FaCheck,
  FaExclamationTriangle,
  FaFileExcel,
  FaFilePdf,
  FaFilter,
  FaMinus,
  FaMoneyBillWave,
  FaPlus,
  FaPrint,
  FaReceipt,
  FaSearch,
  FaTimes,
} from "react-icons/fa";

import {
  customizeBill,
  downloadBillingHistoryExcel,
  downloadBillPdf,
  markBillPaid,
} from "../../services/billing.service";
import { isAgentReachable, printJobsOnThisDevice } from "../../services/localPrint.service";
import {
  createManualBill,
  getBillingHistory,
  getBillingInbox,
  getBillingSettings,
  settleManualBill,
  getMenu,
  getBillPrintBundle,
  voidBill,
} from "../../services/offlineBilling.service";
import { changeOrderTable } from "../../services/order.service";
import { getTables } from "../../services/table.service";
import AccountantTableBilling from "./AccountantTableBilling";

const formatCurrency = (value) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(Number(value || 0));

const defaultBillingTemplate = {
  headerTitle: "",
  subtitle: "",
  invoiceBadgeText: "",
  logoUrl: "",
  primaryColor: "#0f172a",
  accentColor: "#f8fafc",
  footerMessage: "Thank you for dining with us.",
  terms: "This invoice includes all selected taxes, service charges, and discounts.",
  showGstNo: true,
  showRestaurantCode: false,
  showCustomerContact: true,
  showTaxBreakup: true,
  showServiceCharge: true,
  cgstRate: 2.5,
  sgstRate: 2.5,
  paymentMethods: ["CASH", "CARD", "UPI"],
};

const getBillingTemplate = (restaurant) => ({
  ...defaultBillingTemplate,
  ...(restaurant?.billingTemplate || {}),
});

const getSafeColor = (value, fallback) =>
  /^#[0-9a-fA-F]{6}$/.test(String(value || "").trim())
    ? String(value).trim()
    : fallback;

const sanitizeNumber = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
};

const roundNetPayable = (value) => Math.round(Number(Number(value || 0).toFixed(2)));
const DEFAULT_PAYMENT_METHODS = ["CASH", "CARD", "UPI"];
const paymentMethodLabel = (method) =>
  String(method || "")
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
    .replace("Upi", "UPI")
    .replace("Phonepe", "PhonePe");

const getRestaurantPaymentMethods = (restaurant) => {
  const methods = restaurant?.billingTemplate?.paymentMethods;
  return Array.isArray(methods) && methods.length > 0
    ? methods
    : DEFAULT_PAYMENT_METHODS;
};

const getRestaurantTaxDefaults = (restaurant) => {
  const template = getBillingTemplate(restaurant);
  return {
    cgstRate: sanitizeNumber(template.cgstRate ?? 0),
    sgstRate: sanitizeNumber(template.sgstRate ?? 0),
  };
};

const getRestaurantType = (restaurant) =>
  String(restaurant?.restaurantType || "HYBRID").toUpperCase();

const DISCOUNT_TYPE_OPTIONS = [
  { value: "AMOUNT", label: "Amount" },
  { value: "PERCENT", label: "%" },
];

const getOrderItemId = (item) =>
  String(item?._id || item?.menuItem?._id || item?.menuItem || "");

const getOrderItemAmount = (item) => {
  const price = Number(item?.price ?? item?.menuItem?.price ?? 0);
  const quantity = Number(item?.quantity || 0);
  return Number((price * quantity).toFixed(2));
};

const getBillableOrderItems = (order) =>
  Array.isArray(order?.items)
    ? order.items.filter((item) => item?.status !== "CANCELLED")
    : [];

const getComplimentaryAmount = (orderItems = [], customValues) => {
  if (customValues.complimentaryType === "FULL_ORDER") {
    return orderItems.reduce((sum, item) => sum + getOrderItemAmount(item), 0);
  }

  if (customValues.complimentaryType === "ITEMS") {
    const selectedIds = new Set(customValues.complimentaryItems || []);
    return orderItems
      .filter((item) => selectedIds.has(getOrderItemId(item)))
      .reduce((sum, item) => sum + getOrderItemAmount(item), 0);
  }

  return 0;
};

// Amount of GST-free items (water, ice...) that still gets billed, i.e. not complimentary.
const getGstFreeAmount = (orderItems = [], customValues) => {
  const selectedIds = new Set(customValues.complimentaryItems || []);
  return orderItems
    .filter((item) => item.gstFree === true)
    .filter(
      (item) =>
        customValues.complimentaryType !== "FULL_ORDER" &&
        !(customValues.complimentaryType === "ITEMS" && selectedIds.has(getOrderItemId(item)))
    )
    .reduce((sum, item) => sum + getOrderItemAmount(item), 0);
};

const buildTotals = (itemsTotal, customValues, orderItems = []) => {
  const complimentaryAmount = getComplimentaryAmount(orderItems, customValues);
  const gstFreeAmount = getGstFreeAmount(orderItems, customValues);
  const safeItemsTotal = Math.max(
    sanitizeNumber(itemsTotal) - complimentaryAmount,
    0
  );
  const cgstRate = sanitizeNumber(customValues.cgstRate);
  const sgstRate = sanitizeNumber(customValues.sgstRate);
  const serviceCharge = sanitizeNumber(customValues.serviceCharge);
  const packagingCharge = sanitizeNumber(customValues.packagingCharge);
  const extraCharge = sanitizeNumber(customValues.extraCharge);
  const discount = sanitizeNumber(customValues.discount);
  const discountType =
    customValues.discountType === "PERCENT" ? "PERCENT" : "AMOUNT";

  const taxableItemsTotal = Math.max(safeItemsTotal - gstFreeAmount, 0);
  const cgst = Number((taxableItemsTotal * (cgstRate / 100)).toFixed(2));
  const sgst = Number((taxableItemsTotal * (sgstRate / 100)).toFixed(2));
  const grossAmount =
    safeItemsTotal + cgst + sgst + serviceCharge + packagingCharge + extraCharge;
  const computedDiscount =
    discountType === "PERCENT"
      ? Number((grossAmount * (Math.min(discount, 100) / 100)).toFixed(2))
      : discount;
  const finalDiscount = Math.min(computedDiscount, grossAmount);
  const totalAmount = roundNetPayable(grossAmount - finalDiscount);

  return {
    itemsTotal: safeItemsTotal,
    complimentaryAmount,
    cgstRate,
    sgstRate,
    cgst,
    sgst,
    serviceCharge,
    packagingCharge,
    extraCharge,
    extraChargeReason:
      extraCharge > 0 ? String(customValues.extraChargeReason || "").trim() : "",
    showServiceCharge: Boolean(customValues.showServiceCharge),
    showPackagingCharge: Boolean(customValues.showPackagingCharge),
    discount: finalDiscount,
    discountType,
    discountValue: discountType === "PERCENT" ? Math.min(discount, 100) : discount,
    totalAmount,
  };
};

const buildManualTotals = (manualBill) => {
  const items = Array.isArray(manualBill?.items) ? manualBill.items : [];
  const selectedIds = new Set(manualBill?.complimentaryItems || []);
  const complimentaryType =
    manualBill?.complimentaryType === "FULL_ORDER" ||
    manualBill?.complimentaryType === "ITEMS"
      ? manualBill.complimentaryType
      : "NONE";
  const cgstRate = sanitizeNumber(manualBill?.cgstRate);
  const sgstRate = sanitizeNumber(manualBill?.sgstRate);
  const serviceCharge = sanitizeNumber(manualBill?.serviceCharge);
  const packagingCharge = sanitizeNumber(manualBill?.packagingCharge);
  const extraCharge = sanitizeNumber(manualBill?.extraCharge);
  const discountInput = sanitizeNumber(manualBill?.discount);
  const discountType =
    manualBill?.discountType === "PERCENT" ? "PERCENT" : "AMOUNT";

  const isComplimentaryItem = (item) =>
    complimentaryType === "FULL_ORDER" ||
    (complimentaryType === "ITEMS" && selectedIds.has(item.menuItem));

  const chargeableItems = items.filter((item) => !isComplimentaryItem(item));
  const complimentaryAmount = items
    .filter((item) => isComplimentaryItem(item))
    .reduce((sum, item) => sum + getOrderItemAmount(item), 0);
  const itemsTotal = chargeableItems.reduce(
    (sum, item) => sum + getOrderItemAmount(item),
    0
  );
  const taxableAmount = chargeableItems.reduce(
    (sum, item) => item.gstFree === true ? sum : sum + getOrderItemAmount(item),
    0
  );
  const cgst = Math.round(taxableAmount * cgstRate + Number.EPSILON) / 100;
  const sgst = Math.round(taxableAmount * sgstRate + Number.EPSILON) / 100;
  const grossAmount =
    itemsTotal + cgst + sgst + serviceCharge + packagingCharge + extraCharge;
  const computedDiscount =
    discountType === "PERCENT"
      ? Number((grossAmount * (Math.min(discountInput, 100) / 100)).toFixed(2))
      : discountInput;
  const discount = Math.min(computedDiscount, grossAmount);

  return {
    itemsTotal,
    complimentaryAmount,
    cgstRate,
    sgstRate,
    cgst,
    sgst,
    serviceCharge,
    packagingCharge,
    extraCharge,
    extraChargeReason:
      extraCharge > 0 ? String(manualBill?.extraChargeReason || "").trim() : "",
    showServiceCharge: Boolean(manualBill?.showServiceCharge),
    showPackagingCharge: Boolean(manualBill?.showPackagingCharge),
    discount,
    discountType,
    discountValue:
      discountType === "PERCENT" ? Math.min(discountInput, 100) : discountInput,
    totalAmount: roundNetPayable(grossAmount - discount),
  };
};

const getDiscountLabel = (values) =>
  values?.discountType === "PERCENT" && Number(values?.discountValue ?? values?.discount ?? 0) > 0
    ? `Discount (${Number(values.discountValue ?? values.discount)}%)`
    : "Discount";

const BILL_TIMEZONE = "Asia/Kolkata";

const formatDate = (value) => {
  if (!value) return "N/A";
  return new Date(value).toLocaleString("en-IN", {
    timeZone: BILL_TIMEZONE,
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
};

const escapeHtml = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");

const receiptAmount = (value) => Number(value || 0).toFixed(2);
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
  const firstName = receiptText(wrappedName[0] || "").slice(0, itemWidth).padEnd(itemWidth, " ");
  const qtyText = String(qty).padStart(qtyWidth, " ");
  const rateText = receiptAmount(rate).padStart(rateWidth, " ");
  const amountText = receiptAmount(amount).padStart(amtWidth, " ");
  const rows = [`${firstName}${qtyText}${rateText}${amountText}`.slice(0, width)];

  wrappedName.slice(1).forEach((line) => {
    rows.push(receiptText(line).slice(0, itemWidth).padEnd(itemWidth, " "));
  });

  return rows;
};

const buildThermalReceiptHtml = (bill, options = {}) => {
  const width = 32;
  const restaurant = bill?.restaurant || {};
  const template = getBillingTemplate(restaurant);
  const order = bill?.order || {};
  const items = getBillableOrderItems(order);
  const title = template.headerTitle || restaurant.name || "Restaurant";
  const totals = options.totals || bill || {};
  const paymentMethod = options.paymentMethod || bill.paymentMethod || "PENDING";
  const cashReceived = Number(options.cashReceived || 0);
  const changeDue = Math.max(cashReceived - Number(totals.totalAmount || 0), 0);
  const complimentaryIds = new Set(
    (bill.complimentaryItems || []).map((item) => String(item))
  );
  const fullComplimentary = bill.complimentaryType === "FULL_ORDER";
  const taxableBase = Number(totals.itemsTotal || 0);
  const rawTotal =
    taxableBase +
    Number(totals.cgst || 0) +
    Number(totals.sgst || 0) +
    Number(totals.serviceCharge || 0) +
    Number(totals.packagingCharge || 0) +
    Number(totals.extraCharge || 0) -
    Number(totals.discount || 0);
  const roundOff = Number(receiptAmount(Number(totals.totalAmount || 0) - rawTotal));
  const invoiceBadgeText = String(template.invoiceBadgeText || "").trim();
  const lines = [
    ...(invoiceBadgeText
      ? [receiptCenter(invoiceBadgeText.toUpperCase(), width)]
      : []),
    receiptCenter(String(title).toUpperCase(), width),
  ];

  receiptWrap(template.subtitle, width).forEach((line) =>
    lines.push(receiptCenter(String(line).toUpperCase(), width))
  );
  if (restaurant.phone) lines.push(receiptPair("PH", restaurant.phone, width));
  if (restaurant.gstNo) {
    lines.push(receiptPair("GST NO", restaurant.gstNo, width));
  }

  lines.push(
    "",
    receiptPair("BILL NO", bill.billNo || bill._id || "N/A", width),
    receiptPair("DATE", receiptBillDate(bill.updatedAt || bill.createdAt), width),
    receiptLine(width),
    "ITEM          QTY   RATE     AMT",
    receiptLine(width)
  );

  items.forEach((item) => {
    const name = item.menuItem?.name || item.name || "Menu Item";
    const qty = Number(item.quantity || 0);
    const rate = Number(item.price ?? item.menuItem?.price ?? 0);
    const isComplimentary =
      fullComplimentary || complimentaryIds.has(String(item._id));
    const amount = isComplimentary ? 0 : rate * qty;
    lines.push(...receiptItemRows(name, qty, rate, amount, width));
    if (isComplimentary) {
      lines.push("Complimentary".slice(0, width));
    }
  });

  lines.push(receiptLine(width));

  if (Number(totals.complimentaryAmount || 0) > 0) {
    lines.push(receiptPair("Complimentary:", `- ${receiptAmount(totals.complimentaryAmount)}`, width));
  }
  if (
    Number(totals.serviceCharge || 0) > 0 &&
    totals.showServiceCharge !== false
  ) {
    lines.push(receiptPair("Service Charge", receiptAmount(totals.serviceCharge), width));
  }
  if (
    Number(totals.packagingCharge || 0) > 0 &&
    totals.showPackagingCharge !== false
  ) {
    lines.push(receiptPair("Packaging Charge", receiptAmount(totals.packagingCharge), width));
  }
  if (Number(totals.extraCharge || 0) > 0) {
    lines.push(receiptPair("Extra Charge", receiptAmount(totals.extraCharge), width));
    if (totals.extraChargeReason) {
      receiptWrap(`Reason: ${receiptText(totals.extraChargeReason)}`, width).forEach((line) =>
        lines.push(line)
      );
    }
  }
  lines.push(
    receiptPair(
      `CGST ${Number(totals.cgstRate || 0)}% On ${receiptAmount(taxableBase)}`,
      receiptAmount(totals.cgst),
      width
    ),
    receiptPair(
      `SGST ${Number(totals.sgstRate || 0)}% On ${receiptAmount(taxableBase)}`,
      receiptAmount(totals.sgst),
      width
    )
  );
  if (Number(totals.discount || 0) > 0) {
    lines.push(
      receiptPair(getDiscountLabel(totals), `- ${receiptAmount(totals.discount)}`, width)
    );
  }

  lines.push(
    receiptPair("Round Off", receiptAmount(roundOff), width),
    receiptLine(width),
    receiptPair("Total", receiptAmount(totals.totalAmount), width),
    receiptCenter("E. & O. E.", width)
  );

  if (cashReceived > 0) {
    lines.push(
      "",
      receiptPair("Payment", paymentMethod, width),
      receiptPair("Customer Paid", receiptAmount(cashReceived), width),
      receiptPair("Change Return", receiptAmount(changeDue), width)
    );
  }

  lines.push("");
  receiptWrap(restaurant.address, width).forEach((line) =>
    lines.push(receiptCenter(line, width))
  );
  lines.push("");
  receiptWrap(template.footerMessage || "Thank you for dining with us.", width).forEach((line) =>
    lines.push(receiptCenter(line, width))
  );
  lines.push(receiptCenter("PLEASE VISIT AGAIN", width));
  lines.push("", "", "", "", "", "", "", "", "", "", "", "");

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Print Bill</title>
  <style>
    @page { size: 80mm 500mm; margin: 0; }
    * { box-sizing: border-box; }
    html,
    body {
      width: 80mm;
      min-height: 500mm;
      margin: 0;
      background: #fff;
      color: #000;
    }
    .receipt {
      width: 80mm;
      min-height: 500mm;
      margin: 0;
      padding: 4mm 3mm 0;
    }
    pre {
      margin: 0;
      white-space: pre;
      font-family: "Courier New", monospace;
      font-size: 13px;
      font-weight: 900;
      line-height: 1.25;
      overflow: visible;
    }
    .paper-feed {
      display: block;
      height: 70mm;
      width: 100%;
    }
    @media screen {
      body { background: #e5e7eb; padding: 20px; }
      .receipt { background: #fff; border-radius: 8px; box-shadow: 0 12px 32px rgba(15, 23, 42, 0.2); }
    }
  </style>
</head>
<body>
  <div class="receipt">
    <pre>${escapeHtml(lines.join("\n"))}</pre>
    <div class="paper-feed"></div>
  </div>
  <script>
    window.addEventListener("load", function () {
      setTimeout(function () {
        window.print();
      }, 250);
    });
  </script>
</body>
</html>`;
};

function BillCard({
  bill,
  tab,
  paymentMethod = {},
  setPaymentMethod,
  cashReceived = {},
  setCashReceived,
  openBillModal,
  payBill,
  printBill,
  onVoidBill,
  cashInputProps,
}) {
  const billPaymentMethods = getRestaurantPaymentMethods(bill.restaurant);
  const selectedPaymentMethod = paymentMethod[bill._id] || billPaymentMethods[0] || "CASH";
  const receivedAmount = Number(cashReceived[bill._id] || 0);
  const changeDue = Math.max(receivedAmount - Number(bill.totalAmount || 0), 0);

  return (
    <article className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">Bill No</p>
          <h3 className="mt-1 truncate text-lg font-black text-slate-900 dark:text-white">
            {bill.billNo || bill._id.slice(-6)}
          </h3>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {formatDate(bill.updatedAt || bill.createdAt)}
          </p>
        </div>

        <span className={`inline-flex min-h-8 shrink-0 items-center rounded-full px-3 text-xs font-bold ${
          bill.paymentStatus === "VOID"
            ? "bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-200"
            : tab === "INBOX"
              ? "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-200"
              : "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-200"
        }`}>
          {bill.paymentStatus === "VOID"
            ? "VOID"
            : tab === "INBOX"
              ? "Pending"
              : bill.paymentMethod || "Paid"}
        </span>
      </div>
      {bill.paymentStatus === "VOID" && (
        <p className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:bg-rose-950/30 dark:text-rose-200">
          Voided: {bill.voidReason || "No reason"}
        </p>
      )}

      <div className="mt-4 grid grid-cols-2 gap-2">
        <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800">
          <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">Order</p>
          <p className="mt-1 truncate text-sm font-bold text-slate-800 dark:text-slate-100">
            {bill.order?.orderNo || "N/A"}
          </p>
        </div>
        <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800">
          <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">Table / Type</p>
          <p className="mt-1 text-sm font-bold text-slate-800 dark:text-slate-100">
            {bill.order?.table?.tableNumber
              ? `Table ${bill.order.table.tableNumber}`
              : bill.order?.orderType || "No Table"}
          </p>
        </div>
        <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800">
          <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">Items</p>
          <p className="mt-1 text-sm font-bold text-slate-800 dark:text-slate-100">
            {formatCurrency(bill.itemsTotal)}
          </p>
        </div>
        <div className="rounded-xl bg-emerald-50 p-3 dark:bg-emerald-900/30">
          <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-200">Grand Total</p>
          <p className="mt-1 text-sm font-black text-emerald-800 dark:text-emerald-100">
            {formatCurrency(bill.totalAmount)}
          </p>
        </div>
      </div>

      {tab === "INBOX" && (
        <div className="mt-3 space-y-3">
          <select
            value={selectedPaymentMethod}
            onChange={(e) =>
              setPaymentMethod((prev) => ({
                ...prev,
                [bill._id]: e.target.value,
              }))
            }
            className="min-h-12 w-full rounded-xl border border-slate-200 bg-white px-4 text-base font-bold text-slate-700 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          >
            {billPaymentMethods.map((method) => (
              <option key={method} value={method}>
                {paymentMethodLabel(method)}
              </option>
            ))}
          </select>

          {selectedPaymentMethod === "CASH" && (
            <CashChangeCalculator
              totalAmount={bill.totalAmount}
              received={cashReceived[bill._id] || ""}
              onReceivedChange={(value) =>
                setCashReceived((prev) => ({ ...prev, [bill._id]: value }))
              }
              changeDue={changeDue}
              compact
              inputProps={cashInputProps}
            />
          )}
        </div>
      )}

      <div className="mt-3 grid gap-2">
        {tab === "INBOX" && (
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => openBillModal(bill)}
              className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-slate-900 px-3 py-3 text-sm font-bold text-white transition hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
            >
              <FaReceipt />
              Generate
            </button>

            <button
              type="button"
              onClick={() => payBill(bill)}
              className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-3 py-3 text-sm font-bold text-white transition hover:bg-emerald-700"
            >
              <FaCheck />
              Pay
            </button>

            <button
              type="button"
              onClick={() =>
                printBill(bill, {
                  paymentMethod: selectedPaymentMethod,
                  cashReceived: receivedAmount,
                })
              }
              className="col-span-2 inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm font-bold text-slate-700 transition hover:bg-slate-100 dark:hover:bg-slate-700/60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <FaPrint />
              Print Bill
            </button>
          </div>
        )}
        {tab === "HISTORY" && bill.paymentStatus !== "VOID" && (
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => downloadBillPdf(bill._id)}
              className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-3 text-sm font-bold text-rose-700 transition hover:bg-rose-100 dark:hover:bg-rose-900/40 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200"
            >
              <FaFilePdf />
              PDF
            </button>
            <button
              type="button"
              disabled={bill.voidRequest?.status === "PENDING"}
              onClick={() => onVoidBill(bill)}
              className="col-span-2 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-3 text-sm font-bold text-amber-800 transition hover:bg-amber-100 dark:hover:bg-amber-900/40 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"
            >
              {bill.voidRequest?.status === "PENDING" ? "Awaiting admin" : bill.voidRequest?.status === "REJECTED" ? "Rejected - request again" : "Request Void"}
            </button>
            <button
              type="button"
              onClick={() => printBill(bill)}
              className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm font-bold text-slate-700 transition hover:bg-slate-100 dark:hover:bg-slate-700/60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <FaPrint />
              Print
            </button>
          </div>
        )}
      </div>
    </article>
  );
}

function CashChangeCalculator({
  totalAmount,
  received,
  onReceivedChange,
  changeDue,
  compact = false,
  inputProps = {},
}) {
  const total = Number(totalAmount || 0);
  const receivedAmount = Number(received || 0);
  const balanceDue = Math.max(total - receivedAmount, 0);

  return (
    <div className={`rounded-xl border border-emerald-100 bg-emerald-50/70 dark:border-emerald-900/50 dark:bg-emerald-950/20 ${compact ? "p-3" : "p-3 min-w-[260px]"}`}>
      <div className="mb-2 flex items-center justify-between gap-3">
        <p className="text-xs font-bold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">
          Cash Calculator
        </p>
        <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
          Bill {formatCurrency(total)}
        </p>
      </div>
      <input
        type="number"
        min="0"
        step="0.01"
        value={received}
        onChange={(e) => onReceivedChange(e.target.value)}
        placeholder="Cash received"
        className="min-h-11 w-full rounded-xl border border-emerald-200 bg-white px-3 text-sm font-semibold text-slate-800 outline-none focus:border-emerald-500 dark:border-emerald-900/60 dark:bg-slate-950 dark:text-slate-100"
        {...inputProps}
      />
      <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
        <div className="rounded-lg bg-white/80 p-2 dark:bg-slate-900/50">
          <p className="text-slate-400">Balance</p>
          <p className="mt-0.5 font-bold text-rose-600 dark:text-rose-300">
            {formatCurrency(balanceDue)}
          </p>
        </div>
        <div className="rounded-lg bg-white/80 p-2 dark:bg-slate-900/50">
          <p className="text-slate-400">Change</p>
          <p className="mt-0.5 font-bold text-emerald-700 dark:text-emerald-300">
            {formatCurrency(changeDue)}
          </p>
        </div>
      </div>
    </div>
  );
}

function ClassicAccountantOrderBilling() {
  const [bills, setBills] = useState([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState("INBOX");
  const [paymentMethod, setPaymentMethod] = useState({});
  const [cashReceived, setCashReceived] = useState({});
  const [selectedBill, setSelectedBill] = useState(null);
  const [menuItems, setMenuItems] = useState([]);
  const [showMenuPicker, setShowMenuPicker] = useState(false);
  const [successBill, setSuccessBill] = useState(null);
  const [voidTarget, setVoidTarget] = useState(null);
  const [voidReason, setVoidReason] = useState("");
  const [voidError, setVoidError] = useState("");
  const [voiding, setVoiding] = useState(false);
  const [settleTarget, setSettleTarget] = useState(null);
  const [settleMethod, setSettleMethod] = useState("");
  const [settleCash, setSettleCash] = useState("");
  const [settleCardLast4, setSettleCardLast4] = useState("");
  const [settling, setSettling] = useState(false);
  const [settleError, setSettleError] = useState("");
  const [manualSearch, setManualSearch] = useState("");
  const [manualCodeInput, setManualCodeInput] = useState("");
  const [quickNameSearch, setQuickNameSearch] = useState("");
  const [quickNameSearchOpen, setQuickNameSearchOpen] = useState(false);
  const [creatingManualBill, setCreatingManualBill] = useState(false);
  const [showManualAdvanced, setShowManualAdvanced] = useState(false);
  const [showManualComplimentary, setShowManualComplimentary] = useState(false);
  const complimentaryItemRefs = useRef({});
  const [manualBill, setManualBill] = useState({
    orderType: "TAKEAWAY",
    paymentMethod: "CASH",
    customerPhone: "",
    customerEmail: "",
    cgstRate: 0,
    sgstRate: 0,
    serviceCharge: 0,
    showServiceCharge: true,
    packagingCharge: 0,
    showPackagingCharge: true,
    extraCharge: 0,
    extraChargeReason: "",
    discount: 0,
    discountType: "AMOUNT",
    complimentaryType: "NONE",
    complimentaryItems: [],
    complimentaryNote: "",
    items: [],
  });
  const [customValues, setCustomValues] = useState({
    cgstRate: 0,
    sgstRate: 0,
    serviceCharge: 0,
    showServiceCharge: true,
    packagingCharge: 0,
    showPackagingCharge: true,
    extraCharge: 0,
    extraChargeReason: "",
    discount: 0,
    discountType: "AMOUNT",
    complimentaryType: "NONE",
    complimentaryItems: [],
    complimentaryNote: "",
    customerEmail: "",
    customerPhone: "",
    sendToEmail: false,
    sendToPhone: false,
  });
  const [savingBill, setSavingBill] = useState(false);
  const [notice, setNotice] = useState(null);

  const showNotice = (message, type = "success", title = "") => {
    setNotice({ id: Date.now(), message, type, title });
  };

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [notice]);
  const [billTables, setBillTables] = useState([]);
  const [billTableId, setBillTableId] = useState("");
  const manualCodeInputRef = useRef(null);
  const manualNameRef = useRef(null);
  const [showManualFinalize, setShowManualFinalize] = useState(false);
  const [manualListFocus, setManualListFocus] = useState(false);
  const [manualSel, setManualSel] = useState("");
  const [historyFilter, setHistoryFilter] = useState({
    paymentMethod: "",
    orderType: "",
    dateFrom: "",
    dateTo: "",
  });
  const [billingSettingsRestaurant, setBillingSettingsRestaurant] = useState(null);
  const selectedTemplate = selectedBill
    ? getBillingTemplate(selectedBill.restaurant)
    : defaultBillingTemplate;
  const storedUser = JSON.parse(localStorage.getItem("user") || "{}");
  const userRestaurant =
    typeof storedUser?.restaurant === "object" ? storedUser.restaurant : null;
  const loadedRestaurant =
    bills.find((bill) => typeof bill?.restaurant === "object")?.restaurant || null;
  const activeRestaurant =
    selectedBill?.restaurant ||
    loadedRestaurant ||
    billingSettingsRestaurant ||
    userRestaurant ||
    null;
  const isManualOnlyRestaurant = getRestaurantType(activeRestaurant) === "MANUAL_ONLY";
  const manualPaymentMethods = getRestaurantPaymentMethods(
    activeRestaurant
  );
  const manualTaxDefaults = getRestaurantTaxDefaults(
    activeRestaurant
  );
  const previewPrimaryColor = getSafeColor(
    selectedTemplate.primaryColor,
    defaultBillingTemplate.primaryColor
  );
  const previewAccentColor = getSafeColor(
    selectedTemplate.accentColor,
    defaultBillingTemplate.accentColor
  );

  useEffect(() => {
    const loadBillingSettings = async () => {
      try {
        const data = await getBillingSettings();
        setBillingSettingsRestaurant(data?.restaurant || null);
      } catch (err) {
        console.error("FETCH BILLING SETTINGS ERROR:", err);
        setBillingSettingsRestaurant(null);
      }
    };

    loadBillingSettings();
  }, []);

  useEffect(() => {
    if (manualPaymentMethods.includes(manualBill.paymentMethod)) return;
    updateManualBill("paymentMethod", manualPaymentMethods[0] || "CASH");
  }, [manualPaymentMethods, manualBill.paymentMethod]);

  useEffect(() => {
    if (!activeRestaurant) return;
    setManualBill((current) => {
      const nextCgstRate =
        current.items.length === 0 ? manualTaxDefaults.cgstRate : current.cgstRate;
      const nextSgstRate =
        current.items.length === 0 ? manualTaxDefaults.sgstRate : current.sgstRate;

      if (nextCgstRate === current.cgstRate && nextSgstRate === current.sgstRate) {
        return current;
      }

      return {
        ...current,
        cgstRate: nextCgstRate,
        sgstRate: nextSgstRate,
      };
    });
  }, [activeRestaurant, manualTaxDefaults.cgstRate, manualTaxDefaults.sgstRate]);

  useEffect(() => {
    if (isManualOnlyRestaurant && tab === "INBOX") {
      setTab("NEW");
    }
  }, [isManualOnlyRestaurant, tab]);

  useEffect(() => {
    if (
      !showManualComplimentary ||
      manualBill.complimentaryType !== "ITEMS" ||
      manualBill.items.length === 0
    ) {
      return;
    }

    const firstItem = manualBill.items[0];
    const timer = window.setTimeout(() => {
      complimentaryItemRefs.current[firstItem?.menuItem]?.focus?.();
    }, 0);

    return () => window.clearTimeout(timer);
  }, [
    showManualComplimentary,
    manualBill.complimentaryType,
    manualBill.items,
  ]);
  const previewTitle =
    selectedTemplate.headerTitle ||
    selectedBill?.restaurant?.name ||
    "Bill Preview";
  const previewSubtitle = selectedTemplate.subtitle || "";
  const previewAddress = selectedBill?.restaurant?.address || "";

  const getTouchInputProps = () => ({});

  const fetchBills = async () => {
    try {
      setLoading(true);

      if (tab === "NEW") {
        setBills([]);
        return;
      }

      const data =
        tab === "INBOX"
          ? await getBillingInbox()
          : await getBillingHistory();

      setBills(Array.isArray(data) ? data : []);
    } catch (err) {
      console.error("FETCH BILLS ERROR:", err);
      setBills([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchBills();
  }, [tab]);

  useEffect(() => {
    const loadMenu = async () => {
      try {
        const user = JSON.parse(localStorage.getItem("user") || "{}");
        const restaurantId =
          user?.restaurant?._id || user?.restaurant || user?.restaurantId;

        if (!restaurantId) return;

        const data = await getMenu(restaurantId);
        setMenuItems(Array.isArray(data) ? data : []);
      } catch (err) {
        console.error("FETCH MENU ERROR:", err);
        setMenuItems([]);
      }
    };

    loadMenu();
  }, []);

  const openBillModal = async (bill) => {
    const billTemplate = getBillingTemplate(bill.restaurant);
    setSelectedBill(bill);
    setBillTableId(bill.order?.table?._id || "");
    setBillTables([]);
    setCustomValues({
      cgstRate: Number(bill.cgstRate ?? billTemplate.cgstRate ?? 0),
      sgstRate: Number(bill.sgstRate ?? billTemplate.sgstRate ?? 0),
      serviceCharge: Number(bill.serviceCharge ?? 0),
      showServiceCharge:
        typeof bill.showServiceCharge === "boolean"
          ? bill.showServiceCharge
          : billTemplate.showServiceCharge,
      packagingCharge: Number(bill.packagingCharge ?? 0),
      showPackagingCharge:
        typeof bill.showPackagingCharge === "boolean"
          ? bill.showPackagingCharge
          : true,
      extraCharge: Number(bill.extraCharge ?? 0),
      extraChargeReason: bill.extraChargeReason || "",
      discount: Number(bill.discountValue ?? bill.discount ?? 0),
      discountType: bill.discountType === "PERCENT" ? "PERCENT" : "AMOUNT",
      complimentaryType: bill.complimentaryType || "NONE",
      complimentaryItems: Array.isArray(bill.complimentaryItems)
        ? bill.complimentaryItems.map(String)
        : [],
      complimentaryNote: bill.complimentaryNote || "",
      customerEmail: bill.customerEmail || "",
      customerPhone: bill.customerPhone || "",
      sendToEmail: false,
      sendToPhone: false,
    });

    const restaurantId =
      typeof bill.restaurant === "object" ? bill.restaurant?._id : bill.restaurant;

    if (restaurantId) {
      try {
        const data = await getTables(restaurantId);
        setBillTables(Array.isArray(data) ? data : []);
      } catch (err) {
        console.error("FETCH BILL TABLES ERROR:", err);
        setBillTables([]);
      }
    }
  };

  const closeBillModal = () => {
    setSelectedBill(null);
    setSavingBill(false);
    setBillTables([]);
    setBillTableId("");
  };

  const handleCustomValueChange = (field, value) => {
    setCustomValues((prev) => ({
      ...prev,
      [field]: value,
    }));
  };

  const handleComplimentaryTypeChange = (value) => {
    setCustomValues((prev) => ({
      ...prev,
      complimentaryType: value,
      complimentaryItems: value === "ITEMS" ? prev.complimentaryItems : [],
      complimentaryNote: value === "NONE" ? "" : prev.complimentaryNote,
    }));
  };

  const handleComplimentaryItemToggle = (itemId) => {
    setCustomValues((prev) => {
      const selected = new Set(prev.complimentaryItems || []);

      if (selected.has(itemId)) {
        selected.delete(itemId);
      } else {
        selected.add(itemId);
      }

      return {
        ...prev,
        complimentaryType: selected.size > 0 ? "ITEMS" : "NONE",
        complimentaryItems: Array.from(selected),
        complimentaryNote: selected.size > 0 ? prev.complimentaryNote : "",
      };
    });
  };

  const handleGenerateBill = async () => {
    if (!selectedBill?._id) return;

    const shouldOpenWhatsApp =
      Boolean(customValues.sendToPhone) ||
      Boolean(String(customValues.customerPhone || "").trim());
    const pdfWindow = window.open("", "_blank");
    const whatsappWindow = shouldOpenWhatsApp
      ? window.open("", "_blank")
      : null;
    if (pdfWindow) {
      pdfWindow.document.write("<p style=\"font-family:Arial,sans-serif;padding:24px;\">Generating bill PDF...</p>");
    }
    if (whatsappWindow) {
      whatsappWindow.document.write("<p style=\"font-family:Arial,sans-serif;padding:24px;\">Preparing WhatsApp message...</p>");
    }

    try {
      setSavingBill(true);

      let billForPdf = selectedBill;

      if (
        selectedBill.order?._id &&
        billTableId &&
        billTableId !== selectedBill.order?.table?._id
      ) {
        const updatedOrder = await changeOrderTable(selectedBill.order._id, billTableId);
        billForPdf = {
          ...selectedBill,
          order: {
            ...selectedBill.order,
            ...updatedOrder,
          },
        };
        setSelectedBill(billForPdf);
      }

      const response = await customizeBill(selectedBill._id, {
        cgstRate: sanitizeNumber(customValues.cgstRate),
        sgstRate: sanitizeNumber(customValues.sgstRate),
        serviceCharge: sanitizeNumber(customValues.serviceCharge),
        showServiceCharge: Boolean(customValues.showServiceCharge),
        packagingCharge: sanitizeNumber(customValues.packagingCharge),
        showPackagingCharge: Boolean(customValues.showPackagingCharge),
        extraCharge: sanitizeNumber(customValues.extraCharge),
        extraChargeReason: customValues.extraChargeReason,
        discount: sanitizeNumber(customValues.discount),
        discountType: customValues.discountType,
        complimentaryType: customValues.complimentaryType,
        complimentaryItems: customValues.complimentaryItems,
        complimentaryNote: customValues.complimentaryNote,
        customerEmail: customValues.customerEmail,
        customerPhone: customValues.customerPhone,
        sendToEmail: customValues.sendToEmail,
        sendToPhone: shouldOpenWhatsApp,
      });

      const updatedBill = response?.bill || response;
      const finalBill = {
        ...updatedBill,
        order: billForPdf.order || updatedBill.order,
      };

      setBills((prev) =>
        prev.map((bill) =>
          bill._id === finalBill._id ? finalBill : bill
        )
      );

      setSelectedBill(finalBill);
      // Printing and PDF generation are independent; run them together.
      const printPromise = response?.printJob
        ? printJobsOnThisDevice([response.printJob]).catch((err) => {
            console.error("BILL PRINT ERROR:", err);
          })
        : Promise.resolve();
      await downloadBillPdf(finalBill._id, pdfWindow);
      await printPromise;

      const whatsappUrl = response?.delivery?.whatsapp?.url;
      if (whatsappUrl && whatsappWindow && !whatsappWindow.closed) {
        whatsappWindow.location.href = whatsappUrl;
      } else if (whatsappWindow && !whatsappWindow.closed) {
        whatsappWindow.close();
      } else if (whatsappUrl) {
        window.open(whatsappUrl, "_blank", "noopener,noreferrer");
      }

      const whatsappMessage = response?.delivery?.whatsapp?.message || "";
      const onlyManualWhatsApp =
        whatsappUrl &&
        response?.deliveryMessage &&
        response.deliveryMessage === whatsappMessage;

      if (response?.deliveryMessage && !onlyManualWhatsApp) {
        const isProblem = /fail|required|not configured|invalid|could not/i.test(
          response.deliveryMessage
        );
        showNotice(
          response.deliveryMessage,
          isProblem ? "warning" : "success",
          isProblem ? "Bill saved, but..." : "Bill ready"
        );
      }
    } catch (err) {
      console.error("GENERATE BILL ERROR:", err);
      if (pdfWindow && !pdfWindow.closed) {
        pdfWindow.close();
      }
      if (whatsappWindow && !whatsappWindow.closed) {
        whatsappWindow.close();
      }
      showNotice("Please try again. If it keeps happening, check your connection.", "error", "Could not generate bill");
    } finally {
      setSavingBill(false);
    }
  };

  const printBillInBrowser = (bill, options = {}, targetWindow = null) => {
    if (!bill?._id) return;

    const printWindow =
      targetWindow || window.open("", "_blank", "width=420,height=720");
    if (!printWindow) {
      showNotice("Allow popup windows in your browser to print the bill.", "warning", "Popup blocked");
      return;
    }

    printWindow.document.open();
    printWindow.document.write(buildThermalReceiptHtml(bill, options));
    printWindow.document.close();
  };

  const printBill = async (bill, options = {}) => {
    if (!bill?._id) return;

    try {
      const bundle = await getBillPrintBundle(bill._id);
      const printJobs = Array.isArray(bundle?.printJobs)
        ? bundle.printJobs
        : [];

      if (printJobs.length === 0) {
        printBillInBrowser(bill, options);
        return;
      }

      await printJobsOnThisDevice(printJobs, {
        combineBrowserFallback: true,
        combineLocalJobs: false,
        ensureCutAfterEach: true,
      });
    } catch (err) {
      console.error("PRINT BILL AND KOT ERROR:", err);
      showNotice(err.response?.data?.message || err.message || "Please try again.", "error", "Failed to print bill and KOT");
    }
  };

  const handlePrintSelectedBill = async () => {
    if (!selectedBill?._id) return;

    try {
      setSavingBill(true);

      let billForPrint = selectedBill;

      if (
        selectedBill.order?._id &&
        billTableId &&
        billTableId !== selectedBill.order?.table?._id
      ) {
        const updatedOrder = await changeOrderTable(selectedBill.order._id, billTableId);
        billForPrint = {
          ...selectedBill,
          order: {
            ...selectedBill.order,
            ...updatedOrder,
          },
        };
      }

      const response = await customizeBill(selectedBill._id, {
        cgstRate: sanitizeNumber(customValues.cgstRate),
        sgstRate: sanitizeNumber(customValues.sgstRate),
        serviceCharge: sanitizeNumber(customValues.serviceCharge),
        showServiceCharge: Boolean(customValues.showServiceCharge),
        packagingCharge: sanitizeNumber(customValues.packagingCharge),
        showPackagingCharge: Boolean(customValues.showPackagingCharge),
        extraCharge: sanitizeNumber(customValues.extraCharge),
        extraChargeReason: customValues.extraChargeReason,
        discount: sanitizeNumber(customValues.discount),
        discountType: customValues.discountType,
        complimentaryType: customValues.complimentaryType,
        complimentaryItems: customValues.complimentaryItems,
        complimentaryNote: customValues.complimentaryNote,
        customerEmail: customValues.customerEmail,
        customerPhone: customValues.customerPhone,
        sendToEmail: false,
        sendToPhone: false,
      });

      const updatedBill = response?.bill || response;
      const finalBill = {
        ...updatedBill,
        order: billForPrint.order || updatedBill.order,
      };

      setBills((prev) =>
        prev.map((bill) =>
          bill._id === finalBill._id ? finalBill : bill
        )
      );
      setSelectedBill(finalBill);
      const printJobs = [
        response?.printJob,
        ...(Array.isArray(response?.kotPrintJobs) ? response.kotPrintJobs : []),
      ].filter(Boolean);
      if (printJobs.length > 0) {
        await printJobsOnThisDevice(printJobs, {
          combineBrowserFallback: true,
          combineLocalJobs: false,
          ensureCutAfterEach: true,
        });
      } else {
        printBillInBrowser(finalBill, { totals: selectedTotals || finalBill });
      }
    } catch (err) {
      console.error("PRINT BILL ERROR:", err);
      showNotice("Please try again.", "error", "Failed to print bill");
    } finally {
      setSavingBill(false);
    }
  };

  const payBill = async (bill) => {
    try {
      const method =
        paymentMethod[bill._id] ||
        getRestaurantPaymentMethods(bill.restaurant)[0] ||
        "CASH";

      await markBillPaid(bill._id, method);
      setCashReceived((prev) => {
        const next = { ...prev };
        delete next[bill._id];
        return next;
      });
      await fetchBills();
    } catch (err) {
      console.error("PAY BILL ERROR:", err);
      showNotice("Please try again.", "error", "Payment failed");
    }
  };

  const handleVoidBill = (bill) => {
    setVoidTarget(bill);
    setVoidReason("");
    setVoidError("");
  };

  const closeVoidModal = () => {
    if (voiding) return;
    setVoidTarget(null);
    setVoidReason("");
    setVoidError("");
  };

  const confirmVoidBill = async () => {
    const reason = voidReason.trim();
    if (reason.length < 5) {
      setVoidError("Please enter a reason (at least 5 characters).");
      return;
    }

    try {
      setVoiding(true);
      setVoidError("");
      await voidBill(voidTarget._id, reason);
      setVoidTarget(null);
      setVoidReason("");
      await fetchBills();
      setTab("HISTORY");
    } catch (err) {
      console.error("VOID BILL ERROR:", err);
      setVoidError(err?.response?.data?.message || "Failed to void bill");
    } finally {
      setVoiding(false);
    }
  };

  const updateManualBill = (field, value) => {
    setManualBill((prev) => ({ ...prev, [field]: value }));
  };

  const addManualItem = (menuItem) => {
    const menuId = menuItem?._id || menuItem?.id;
    if (!menuId) return;

    setManualBill((prev) => {
      const existing = prev.items.find((item) => item.menuItem === menuId);

      if (existing) {
        return {
          ...prev,
          items: prev.items.map((item) =>
            item.menuItem === menuId
              ? { ...item, quantity: item.quantity + 1 }
              : item
          ),
        };
      }

      return {
        ...prev,
        items: [
          ...prev.items,
          {
            menuItem: menuId,
            name: menuItem.name,
            price: Number(menuItem.price || 0),
            gstFree: menuItem.gstFree === true,
            quantity: 1,
          },
        ],
      };
    });
  };

  const changeManualItemQuantity = (menuItem, delta) => {
    setManualBill((prev) => ({
      ...prev,
      items: prev.items
        .map((item) =>
          item.menuItem === menuItem
            ? { ...item, quantity: Math.max(0, item.quantity + delta) }
            : item
        )
        .filter((item) => item.quantity > 0),
    }));
  };

  const handleManualComplimentaryTypeChange = (value) => {
    setManualBill((prev) => ({
      ...prev,
      complimentaryType: value,
      complimentaryItems: value === "ITEMS" ? prev.complimentaryItems : [],
      complimentaryNote: value === "NONE" ? "" : prev.complimentaryNote,
    }));
  };

  const toggleManualComplimentaryItem = (itemId) => {
    setManualBill((prev) => {
      const selected = new Set(prev.complimentaryItems || []);

      if (selected.has(itemId)) {
        selected.delete(itemId);
      } else {
        selected.add(itemId);
      }

      return {
        ...prev,
        complimentaryType: selected.size > 0 ? "ITEMS" : "NONE",
        complimentaryItems: Array.from(selected),
        complimentaryNote: selected.size > 0 ? prev.complimentaryNote : "",
      };
    });
  };

  const handleManualComplimentaryItemKeyDown = (event, itemId, index) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      toggleManualComplimentaryItem(itemId);
      return;
    }

    const itemCount = manualBill.items.length;
    if (itemCount === 0) return;

    if (event.key === "ArrowDown") {
      event.preventDefault();
      const nextIndex = (index + 1) % itemCount;
      const nextItem = manualBill.items[nextIndex];
      complimentaryItemRefs.current[nextItem?.menuItem]?.focus?.();
      return;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      const nextIndex = (index - 1 + itemCount) % itemCount;
      const nextItem = manualBill.items[nextIndex];
      complimentaryItemRefs.current[nextItem?.menuItem]?.focus?.();
    }
  };

  const submitManualBill = async () => {
    if (manualBill.items.length === 0) {
      showNotice("Add at least one menu item before finalizing.", "warning", "No items added");
      return;
    }

    try {
      setCreatingManualBill(true);

      const bill = await createManualBill({
        orderType: manualBill.orderType,
        customerPhone: manualBill.customerPhone,
        customerEmail: manualBill.customerEmail,
        cgstRate: sanitizeNumber(manualBill.cgstRate),
        sgstRate: sanitizeNumber(manualBill.sgstRate),
        serviceCharge: sanitizeNumber(manualBill.serviceCharge),
        showServiceCharge: Boolean(manualBill.showServiceCharge),
        packagingCharge: sanitizeNumber(manualBill.packagingCharge),
        showPackagingCharge: Boolean(manualBill.showPackagingCharge),
        extraCharge: sanitizeNumber(manualBill.extraCharge),
        extraChargeReason: manualBill.extraChargeReason,
        discount: sanitizeNumber(manualBill.discount),
        discountType: manualBill.discountType,
        complimentaryType: manualBill.complimentaryType,
        complimentaryItems: manualBill.complimentaryItems,
        complimentaryNote: manualBill.complimentaryNote,
        items: manualBill.items.map((item) => ({
          menuItem: item.menuItem,
          quantity: item.quantity,
        })),
      });

      const createdBill = bill?.bill || bill;
      setShowManualFinalize(false);
        const manualPrintJobs = [bill?.printJob, bill?.kotPrintJob].filter(Boolean);
        if (manualPrintJobs.length > 0) {
          // Print in the background: the printer needs several seconds per slip
          // (feed + cut), and the cashier should not wait for it.
          const printPromise = printJobsOnThisDevice(manualPrintJobs).catch((printErr) => {
            console.error("MANUAL BILL PRINT ERROR:", printErr);
            showNotice(
              "The bill was saved but did not print. Check the print agent and printer.",
              "warning",
              "Printing failed"
            );
          });
          // Browser printing: show the print dialog first and open the Settle
          // popup only after it closes. With the agent, keep it in the background.
          if (!(await isAgentReachable())) await printPromise;
        }

      setBills((prev) => [createdBill, ...prev]);
      setSettleTarget(createdBill);
      setSettleMethod(manualPaymentMethods[0] || "CASH");
      setSettleCash("");
      setSettleCardLast4("");
      setSettleError("");
      setManualBill({
        orderType: "TAKEAWAY",
        paymentMethod: manualPaymentMethods[0] || "CASH",
        customerPhone: "",
        customerEmail: "",
        cgstRate: manualTaxDefaults.cgstRate,
        sgstRate: manualTaxDefaults.sgstRate,
        serviceCharge: 0,
        showServiceCharge: true,
        packagingCharge: 0,
        showPackagingCharge: true,
        extraCharge: 0,
        extraChargeReason: "",
        discount: 0,
        discountType: "AMOUNT",
        complimentaryType: "NONE",
        complimentaryItems: [],
        complimentaryNote: "",
        items: [],
      });
      setManualCodeInput("");
    } catch (err) {
      console.error("CREATE MANUAL BILL ERROR:", err);
      showNotice(err.response?.data?.message || err.message || "Please try again.", "error", "Failed to create bill");
    } finally {
      setCreatingManualBill(false);
    }
  };

  // Finalize Order opens the Finalize Billing pop-up (customer, complimentary, charges).
  const submitManualBillRef = useRef(submitManualBill);
  submitManualBillRef.current = submitManualBill;
  const openManualFinalize = (focusId) => {
    if (manualBill.items.length === 0) {
      showNotice("Add at least one menu item before finalizing.", "warning", "No items added");
      return;
    }
    setShowManualFinalize(true);
    const id = typeof focusId === "string" ? focusId : "mfin-phone";
    window.setTimeout(() => document.getElementById(id)?.focus(), 60);
  };
  const manualKeysRef = useRef({});
  manualKeysRef.current = { openManualFinalize, changeManualItemQuantity };

  /* Keyboard-only billing: F1 code | F2 search | F3 item list (Up/Down, + / -)
     F5 finalize | F7 reserved (split bill) | F8 complimentary | F9 packaging */
  useEffect(() => {
    if (tab !== "NEW") return undefined;
    const onKeyDown = (event) => {
      const k = event.key;
      const isFKey = /^F(1|2|3|5|8|9)$/.test(k);
      const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(event.target?.tagName);
      if (k === "F5") event.preventDefault();
      if (
        creatingManualBill ||
        settleTarget ||
        showManualAdvanced ||
        showManualComplimentary ||
        showManualFinalize ||
        showMenuPicker
      ) {
        return;
      }
      const fx = manualKeysRef.current;
      const items = manualBill.items;
      const idx = items.findIndex((i) => i.menuItem === manualSel);
      const sel = idx >= 0 ? items[idx] : null;

      if (isFKey) event.preventDefault();
      if (k === "F1") {
        setManualListFocus(false);
        manualCodeInputRef.current?.focus();
      } else if (k === "F2") {
        setManualListFocus(false);
        manualNameRef.current?.focus();
      } else if (k === "F3") {
        document.activeElement?.blur?.();
        setManualListFocus(true);
        if (!sel && items[0]) setManualSel(items[0].menuItem);
      } else if (k === "F5") {
        if (!event.repeat) fx.openManualFinalize();
      } else if (k === "F8") {
        if (!event.repeat) fx.openManualFinalize("mfin-comp");
      } else if (k === "F9") {
        if (!event.repeat) fx.openManualFinalize("mfin-pack");
      } else if (!typing && manualListFocus) {
        if (k === "Escape") {
          event.preventDefault();
          setManualListFocus(false);
          manualCodeInputRef.current?.focus();
        } else if (k === "ArrowDown" || k === "ArrowUp") {
          event.preventDefault();
          if (items.length === 0) return;
          const next = k === "ArrowDown" ? Math.min(idx + 1, items.length - 1) : Math.max(idx - 1, 0);
          setManualSel(items[Math.max(next, 0)].menuItem);
        } else if ((k === "+" || k === "=") && sel) {
          event.preventDefault();
          fx.changeManualItemQuantity(sel.menuItem, 1);
        } else if (k === "-" && sel) {
          event.preventDefault();
          if (sel.quantity <= 1) setManualSel((items[idx + 1] || items[idx - 1])?.menuItem || "");
          fx.changeManualItemQuantity(sel.menuItem, -1);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  // Finalize pop-up: Enter finalizes & prints, Esc closes.
  useEffect(() => {
    if (!showManualFinalize) return undefined;
    const onKeyDown = (event) => {
      const tag = event.target?.tagName;
      if (event.key === "Escape") {
        event.preventDefault();
        setShowManualFinalize(false);
      } else if (event.key === "Enter" && tag !== "BUTTON" && tag !== "TEXTAREA" && tag !== "SELECT") {
        event.preventDefault();
        if (!event.repeat) submitManualBillRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showManualFinalize]);

  const closeSettleModal = () => {
    if (settling) return;
    setSettleTarget(null);
    setSettleCash("");
    setSettleError("");
  };

  const confirmSettlement = async () => {
    if (!settleTarget?._id || !settleMethod) return;

    try {
      setSettling(true);
      setSettleError("");

      const settled = await settleManualBill(settleTarget._id, {
        paymentMethod: settleMethod,
        cashReceived: settleMethod === "CASH" ? Number(settleCash || 0) : 0,
        cardLast4: settleMethod === "CARD" ? settleCardLast4 : "",
      });

      const { settlementPrintJob, ...updatedBill } = settled;
      setBills((prev) =>
        prev.map((bill) =>
          bill._id === updatedBill._id ? { ...bill, ...updatedBill } : bill
        )
      );

      if (settlementPrintJob) {
        await printJobsOnThisDevice([settlementPrintJob], {
          combineBrowserFallback: true,
          combineLocalJobs: false,
          ensureCutAfterEach: true,
        });
      }

      setSettleTarget(null);
      setSettleCash("");
    } catch (err) {
      console.error("SETTLE BILL ERROR:", err);
      setSettleError(err.response?.data?.message || err.message || "Failed to settle bill");
    } finally {
      setSettling(false);
    }
  };

  // Settle popup keyboard control: arrows or 1-9 pick the payment type,
  // Enter settles & prints, Esc skips.
  const confirmSettlementRef = useRef(confirmSettlement);
  confirmSettlementRef.current = confirmSettlement;
  useEffect(() => {
    if (!settleTarget) return undefined;
    const onKeyDown = (event) => {
      const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(event.target?.tagName);
      const count = manualPaymentMethods.length;
      const current = manualPaymentMethods.indexOf(settleMethod);

      if (event.key === "Escape") {
        event.preventDefault();
        closeSettleModal();
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        if (!event.repeat) confirmSettlementRef.current();
        return;
      }
      if (typing || count === 0) return;
      if (/^[1-9]$/.test(event.key) && manualPaymentMethods[Number(event.key) - 1]) {
        event.preventDefault();
        setSettleMethod(manualPaymentMethods[Number(event.key) - 1]);
      } else if (["ArrowRight", "ArrowDown"].includes(event.key)) {
        event.preventDefault();
        setSettleMethod(manualPaymentMethods[(current + 1) % count]);
      } else if (["ArrowLeft", "ArrowUp"].includes(event.key)) {
        event.preventDefault();
        setSettleMethod(manualPaymentMethods[(current - 1 + count) % count]);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [settleTarget, settleMethod, manualPaymentMethods, settling]);

  const filteredBills = Array.isArray(bills)
    ? bills.filter((bill) => {
        const matchesSearch = `${bill.billNo || ""} ${bill.order?.orderNo || ""} ${bill.order?.orderType || ""} ${
          bill.order?.table?.tableNumber || ""
        }`
          .toLowerCase()
          .includes(search.toLowerCase());

        if (!matchesSearch) return false;

        if (tab === "HISTORY") {
          if (historyFilter.paymentMethod && bill.paymentMethod !== historyFilter.paymentMethod) return false;

          if (historyFilter.orderType) {
            if (historyFilter.orderType === "TABLE") {
              if (!bill.order?.table?.tableNumber) return false;
            } else {
              if (bill.order?.table?.tableNumber) return false;
              if (bill.order?.orderType !== historyFilter.orderType) return false;
            }
          }

          const billDate = new Date(bill.updatedAt || bill.createdAt);
          if (historyFilter.dateFrom) {
            const from = new Date(historyFilter.dateFrom);
            from.setHours(0, 0, 0, 0);
            if (billDate < from) return false;
          }
          if (historyFilter.dateTo) {
            const to = new Date(historyFilter.dateTo);
            to.setHours(23, 59, 59, 999);
            if (billDate > to) return false;
          }
        }

        return true;
      })
    : [];
  const filteredBillsTotalAmount = filteredBills.reduce(
    (sum, bill) =>
      bill.paymentStatus === "VOID" ? sum : sum + Number(bill.totalAmount || 0),
    0
  );

  const handleDownloadHistoryExcel = async () => {
    try {
      await downloadBillingHistoryExcel({
        paymentMethod: historyFilter.paymentMethod,
        orderType: historyFilter.orderType,
        dateFrom: historyFilter.dateFrom,
        dateTo: historyFilter.dateTo,
      });
    } catch (err) {
      console.error("DOWNLOAD BILLING HISTORY EXCEL ERROR:", err);
      showNotice("Please try again.", "error", "Excel download failed");
    }
  };

  const filteredMenuItems = menuItems.filter((item) =>
    `${item.name || ""} ${item.menuCode || ""} ${item.cuisine?.name || ""} ${item.courseType || ""}`
      .toLowerCase()
      .includes(manualSearch.toLowerCase())
  );

  const quickNameSearchResults = quickNameSearch.trim()
    ? menuItems
        .filter(
          (item) =>
            item.isAvailable !== false &&
            String(item.name || "")
              .toLowerCase()
              .includes(quickNameSearch.trim().toLowerCase())
        )
        .slice(0, 8)
    : [];

  const handleAddMenuByCode = () => {
    const normalizedCode = String(manualCodeInput || "").trim().toUpperCase();
    if (!/^[A-Z0-9]{1,20}$/.test(normalizedCode)) {
      showNotice("Enter a valid menu code using letters and numbers.", "warning", "Invalid menu code");
      return;
    }

    const matchedItem = menuItems.find(
      (item) =>
        item.isAvailable !== false &&
        String(item.menuCode || "").trim().toUpperCase() === normalizedCode
    );

    if (!matchedItem) {
      showNotice("No available menu item matches this code.", "warning", "Menu item not found");
      return;
    }

    addManualItem(matchedItem);
    setManualCodeInput("");
    window.setTimeout(() => manualCodeInputRef.current?.focus(), 0);
  };

  const manualItemsTotal = manualBill.items.reduce(
    (sum, item) => sum + Number(item.price || 0) * Number(item.quantity || 0),
    0
  );
  const manualTotals = buildManualTotals(manualBill);
  const justAddedItem = null;

  const menuGroups = filteredMenuItems.reduce((groups, item) => {
    const cuisine = item.cuisine?.name || "Other Cuisine";
    const course = item.courseType || "General";
    const groupKey = `${cuisine}__${course}`;

    if (!groups[groupKey]) {
      groups[groupKey] = {
        title: cuisine,
        subtitle: course,
        items: [],
      };
    }

    groups[groupKey].items.push(item);
    return groups;
  }, {});

  const selectedBillableItems = selectedBill
    ? getBillableOrderItems(selectedBill.order)
    : [];
  const selectedTotals = selectedBill
    ? buildTotals(
        selectedBillableItems.length > 0
          ? selectedBillableItems.reduce((sum, item) => sum + getOrderItemAmount(item), 0)
          : selectedBill.itemsTotal,
        customValues,
        selectedBillableItems
      )
    : null;
  const movableBillTables = selectedBill
    ? billTables.filter(
        (table) =>
          !table.activeOrder ||
          table._id === selectedBill.order?.table?._id ||
          table.activeOrder?._id === selectedBill.order?._id
      )
    : [];

  return (
    <div className="min-h-screen bg-[#f3f7fc] p-3 dark:bg-neutral-800 sm:p-4 lg:p-6">
      {notice && (
        <div className="fixed inset-x-3 top-3 z-[120] sm:inset-x-auto sm:right-4 sm:top-4 sm:w-96" role="status" aria-live="polite">
          <div
            key={notice.id}
            className={`flex items-start gap-3 rounded-xl border-l-4 bg-white p-3 shadow-2xl ring-1 ring-slate-200 dark:bg-slate-800 dark:ring-slate-700 ${
              notice.type === "success"
                ? "border-emerald-500"
                : notice.type === "warning"
                  ? "border-amber-500"
                  : "border-rose-500"
            }`}
          >
            <span
              className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm ${
                notice.type === "success"
                  ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-200"
                  : notice.type === "warning"
                    ? "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-200"
                    : "bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-200"
              }`}
            >
              {notice.type === "success" ? <FaCheck /> : <FaExclamationTriangle />}
            </span>
            <div className="min-w-0 flex-1">
              {notice.title && (
                <p className="text-sm font-bold text-slate-900 dark:text-white">{notice.title}</p>
              )}
              <p className="text-sm text-slate-600 dark:text-slate-300">{notice.message}</p>
            </div>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Dismiss"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-700 dark:hover:text-slate-100"
            >
              <FaTimes />
            </button>
          </div>
        </div>
      )}
      <div className="mx-auto max-w-7xl space-y-2 sm:space-y-3">
        <div className="rounded-2xl bg-[#eef4fb] px-2 py-1.5 shadow-sm ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-700">
          <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
            <div className={`grid gap-1 rounded-xl bg-white/70 p-1 dark:bg-slate-800 sm:flex sm:w-fit ${
              isManualOnlyRestaurant ? "grid-cols-2" : "grid-cols-3"
            }`}>
              {!isManualOnlyRestaurant && (
                <button
                  type="button"
                  onClick={() => setTab("INBOX")}
                  className={`min-h-9 rounded-lg px-3 py-1.5 text-sm font-bold transition ${
                    tab === "INBOX"
                      ? "bg-emerald-600 text-white shadow"
                      : "text-slate-600 hover:bg-white dark:text-slate-300 dark:hover:bg-slate-900"
                  }`}
                >
                  Pending Bills
                </button>
              )}

              <button
                type="button"
                onClick={() => setTab("NEW")}
                className={`min-h-9 rounded-lg px-3 py-1.5 text-sm font-bold transition ${
                  tab === "NEW"
                    ? "bg-emerald-600 text-white shadow"
                    : "text-slate-600 hover:bg-white dark:text-slate-300 dark:hover:bg-slate-900"
                }`}
              >
                New Bill
              </button>

              <button
                type="button"
                onClick={() => setTab("HISTORY")}
                className={`min-h-9 rounded-lg px-3 py-1.5 text-sm font-bold transition ${
                  tab === "HISTORY"
                    ? "bg-slate-900 text-white shadow"
                    : "text-slate-600 hover:bg-white dark:text-slate-300 dark:hover:bg-slate-900"
                }`}
              >
                Payment History
              </button>
            </div>

            {tab !== "NEW" && (
              <div className="flex min-h-9 w-full items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 dark:border-slate-700 dark:bg-slate-950 lg:max-w-md">
                <FaSearch className="text-slate-400" />
                <input
                  type="text"
                  placeholder="Search bill no, order no or table..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="h-9 w-full bg-transparent text-sm text-slate-700 outline-none placeholder:text-slate-400 dark:text-slate-100 dark:placeholder:text-slate-500"
                  {...getTouchInputProps("text")}
                />
              </div>
            )}
          </div>
        </div>

        {tab === "NEW" && (
          <div className="rounded-[28px] bg-[#f8fbff] p-2.5 shadow-sm ring-1 ring-[#dce7f3] dark:bg-slate-900 dark:ring-slate-700 min-[1024px]:p-3 xl:rounded-[30px]">
            <div className="grid gap-2.5 min-[1024px]:grid-cols-[220px_minmax(0,1fr)_195px] min-[1024px]:gap-3 xl:gap-4 xl:grid-cols-[360px_minmax(0,1fr)_300px]">
              <div className="min-[1024px]:sticky min-[1024px]:top-4 min-[1024px]:self-start">
                <div className="rounded-[20px] border border-[#d7e3ef] bg-white p-3 shadow-sm dark:border-slate-700 dark:bg-slate-950 xl:rounded-[22px] xl:p-4">
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <h3 className="text-sm font-black uppercase tracking-[0.16em] text-slate-900 dark:text-white">
                      Order Items
                    </h3>
                    <div className="flex items-center gap-1.5 text-xs font-black">
                      <span className="rounded-lg bg-slate-100 px-2 py-1 text-slate-700 dark:bg-slate-900 dark:text-slate-200">
                        {manualBill.items.length} items
                      </span>
                      <span className="rounded-lg bg-[#e8f8ef] px-2 py-1 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-200">
                        {formatCurrency(manualTotals.totalAmount)}
                      </span>
                    </div>
                  </div>

                  {manualBill.items.length === 0 ? (
                    <p className="rounded-xl bg-slate-50 px-3 py-6 text-center text-xs font-semibold text-slate-500 dark:bg-slate-900">
                      No items yet. Add items to start the bill.
                    </p>
                  ) : (
                    <div className="max-h-[60vh] divide-y divide-slate-100 overflow-y-auto rounded-2xl border border-slate-200 dark:divide-slate-800 dark:border-slate-700">
                      {manualBill.items.map((item) => (
                        <div
                          key={`order-item-${item.menuItem}`}
                          className={`flex items-center justify-between gap-2 px-3 py-2 text-sm${
                            manualListFocus && manualSel === item.menuItem
                              ? " bg-emerald-50 ring-2 ring-inset ring-emerald-500 dark:bg-emerald-950/30"
                              : ""
                          }`}
                        >
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-slate-800 dark:text-slate-100">{item.name}</p>
                            <p className="truncate text-[11px] font-bold text-slate-500">
                              Code {menuItems.find((menu) => menu._id === item.menuItem)?.menuCode || "----"}
                              {" · "}
                              {formatCurrency(Number(item.price || 0) * Number(item.quantity || 0))}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => changeManualItemQuantity(item.menuItem, -1)}
                              className="flex h-10 w-10 items-center justify-center rounded-md border border-slate-200 text-[10px] text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-700/60"
                            >
                              <FaMinus />
                            </button>
                            <span className="w-5 text-center text-xs font-black text-slate-900 dark:text-white">
                              {item.quantity}
                            </span>
                            <button
                              type="button"
                              onClick={() => changeManualItemQuantity(item.menuItem, 1)}
                              className="flex h-10 w-10 items-center justify-center rounded-md bg-emerald-600 text-[10px] text-white hover:bg-emerald-700"
                            >
                              <FaPlus />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                changeManualItemQuantity(item.menuItem, -item.quantity);
                                manualCodeInputRef.current?.focus();
                              }}
                              className="ml-0.5 min-h-10 rounded-md bg-rose-50 px-2 text-[10px] font-black text-rose-600 hover:bg-rose-100 dark:bg-rose-950/30 dark:text-rose-300 dark:hover:bg-rose-900/40"
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>


              <div className="rounded-[24px] border border-[#d7e3ef] bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-950 xl:rounded-[26px] xl:p-5">
                <div className="mb-4 flex items-center justify-between gap-3">
                  <div>
                    <h3 className="text-[1.05rem] font-black text-slate-900 dark:text-white">
                      Selected Items
                    </h3>
                    <p className="text-sm font-semibold text-slate-500 dark:text-slate-400">
                      {manualBill.items.length} item{manualBill.items.length === 1 ? "" : "s"} in this bill
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="hidden rounded-xl bg-[#eaf9ef] px-3 py-2.5 text-right sm:block dark:bg-emerald-950/30 xl:rounded-2xl xl:px-4 xl:py-3">
                      <p className="text-[11px] font-bold uppercase tracking-wide text-emerald-600 dark:text-emerald-300">
                        Current Total
                      </p>
                      <p className="text-sm font-black text-emerald-700 dark:text-emerald-200">
                        {formatCurrency(manualTotals.totalAmount)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowMenuPicker(true)}
                      className="inline-flex min-h-12 items-center gap-2 rounded-2xl bg-emerald-600 px-4 py-2.5 text-sm font-black text-white transition hover:bg-emerald-700 xl:min-h-14 xl:rounded-[18px] xl:px-5 xl:py-3 xl:text-base"
                    >
                      <FaPlus />
                      Add Item
                    </button>
                  </div>
                </div>

                <div className="relative mb-4 rounded-[22px] border border-emerald-200 bg-[#f2fcf7] p-4 dark:border-emerald-900/40 dark:bg-emerald-950/20 xl:rounded-[24px] xl:p-5">
                  {justAddedItem && (
                    <div className="mb-3 rounded-xl border border-emerald-300 bg-white p-3 shadow-sm dark:border-emerald-800 dark:bg-slate-900">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-xs font-black uppercase tracking-wide text-emerald-600">
                            Added successfully
                          </p>
                          <p className="mt-1 truncate text-sm font-black text-slate-900 dark:text-white">
                            {justAddedItem.name}
                          </p>
                          <p className="mt-1 text-xs font-semibold text-slate-500">
                            Code{" "}
                            {menuItems.find(
                              (menu) => menu._id === justAddedItem.menuItem
                            )?.menuCode || "----"}
                            {" · "}Cart total {formatCurrency(manualTotals.totalAmount)}
                          </p>
                        </div>
                      </div>

                      <div className="mt-3 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              changeManualItemQuantity(justAddedItem.menuItem, -1)
                            }
                            className="flex h-11 w-11 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-700/60 dark:border-slate-700 dark:text-slate-200"
                          >
                            <FaMinus />
                          </button>
                          <span className="w-8 text-center text-sm font-black text-slate-900 dark:text-white">
                            {justAddedItem.quantity}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              changeManualItemQuantity(justAddedItem.menuItem, 1)
                            }
                            className="flex h-11 w-11 items-center justify-center rounded-lg bg-emerald-600 text-white hover:bg-emerald-700"
                          >
                            <FaPlus />
                          </button>
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            changeManualItemQuantity(
                              justAddedItem.menuItem,
                              -justAddedItem.quantity
                            );
                            manualCodeInputRef.current?.focus();
                          }}
                          className="min-h-11 rounded-lg bg-rose-50 px-3 text-xs font-black text-rose-600 hover:bg-rose-100 dark:hover:bg-rose-900/40 dark:bg-rose-950/30 dark:text-rose-300"
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-black uppercase tracking-[0.16em] text-emerald-700 dark:text-emerald-300 xl:text-sm xl:tracking-[0.18em]">
                        Fast Add By Code
                      </p>
                      <p className="mt-1.5 text-xs font-medium text-emerald-700/80 dark:text-emerald-200/80 xl:mt-2 xl:text-sm">
                        Type the menu code and press Enter.
                      </p>
                    </div>
                  </div>
                  <div className="mt-3 flex gap-2">
                    <input
                      ref={manualCodeInputRef}
                      type="text"
                      inputMode="text"
                      autoCapitalize="characters"
                      autoComplete="off"
                      maxLength={20}
                      value={manualCodeInput}
                      onChange={(e) =>
                        setManualCodeInput(
                          e.target.value
                            .replace(/[^a-zA-Z0-9]/g, "")
                            .toUpperCase()
                        )
                      }
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddMenuByCode();
                        }
                      }}
                      placeholder="Enter code, e.g. A1 or TEA10"
                      className="min-h-12 w-full rounded-xl border border-emerald-200 bg-white px-4 text-sm font-semibold text-slate-800 outline-none focus:border-emerald-500 dark:border-emerald-900/50 dark:bg-slate-900 dark:text-slate-100 xl:min-h-14 xl:rounded-2xl xl:px-5 xl:text-base"
                      {...getTouchInputProps("text")}
                    />
                    <button
                      type="button"
                      onClick={handleAddMenuByCode}
                      className="inline-flex min-h-12 shrink-0 items-center justify-center rounded-xl bg-emerald-600 px-5 text-sm font-black text-white transition hover:bg-emerald-700 xl:min-h-14 xl:rounded-2xl xl:px-6 xl:text-base"
                    >
                      Add
                    </button>
                  </div>

                  <div
                    className="relative mt-3"
                    onBlur={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget)) {
                        setQuickNameSearchOpen(false);
                      }
                    }}
                  >
                    <p className="text-xs font-black uppercase tracking-[0.16em] text-emerald-700 dark:text-emerald-300 xl:text-sm xl:tracking-[0.18em]">
                      Search Item By Name
                    </p>
                    <p className="mt-1.5 text-xs font-medium text-emerald-700/80 dark:text-emerald-200/80 xl:mt-2 xl:text-sm">
                      Type the item name and tap a result to add it.
                    </p>
                    <input
                      type="text"
                      autoComplete="off"
                      ref={manualNameRef}
                      value={quickNameSearch}
                      onChange={(e) => {
                        setQuickNameSearch(e.target.value);
                        setQuickNameSearchOpen(true);
                      }}
                      onFocus={() => setQuickNameSearchOpen(true)}
                      placeholder="Search item name, e.g. Paneer Tikka"
                      className="mt-3 min-h-12 w-full rounded-xl border border-emerald-200 bg-white px-4 text-sm font-semibold text-slate-800 outline-none focus:border-emerald-500 dark:border-emerald-900/50 dark:bg-slate-900 dark:text-slate-100 xl:min-h-14 xl:rounded-2xl xl:px-5 xl:text-base"
                      {...getTouchInputProps("text")}
                    />

                    {quickNameSearchOpen && quickNameSearch.trim() && (
                      <div className="absolute left-0 right-0 top-full z-30 mt-2 max-h-72 overflow-y-auto rounded-2xl border border-emerald-200 bg-white shadow-xl dark:border-emerald-900/50 dark:bg-slate-900">
                        {quickNameSearchResults.length === 0 ? (
                          <p className="px-4 py-3 text-sm font-semibold text-slate-500">
                            No matching items
                          </p>
                        ) : (
                          quickNameSearchResults.map((item) => (
                            <button
                              key={item._id || item.id}
                              type="button"
                              onClick={() => {
                                addManualItem(item);
                                setQuickNameSearch("");
                                setQuickNameSearchOpen(false);
                              }}
                              className="flex min-h-12 w-full items-center justify-between gap-3 border-b border-slate-100 px-4 py-2.5 text-left last:border-b-0 hover:bg-emerald-50 dark:border-slate-800 dark:hover:bg-emerald-950/20"
                            >
                              <span className="min-w-0">
                                <span className="block truncate text-sm font-bold text-slate-800 dark:text-slate-100">
                                  {item.name}
                                </span>
                                <span className="text-xs font-semibold text-slate-500">
                                  Code {item.menuCode || "----"}
                                </span>
                              </span>
                              <span className="shrink-0 text-sm font-black text-emerald-700">
                                {formatCurrency(item.price)}
                              </span>
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                </div>

                <div className="max-h-[430px] space-y-3 overflow-y-auto pr-1">
                  {manualBill.items.map((item) => (
                    <div
                      key={item.menuItem}
                      className="grid grid-cols-[minmax(0,1fr)_auto] gap-4 rounded-2xl border border-slate-200 bg-gradient-to-r from-slate-50 to-white p-4 shadow-sm dark:border-slate-700 dark:from-slate-900 dark:to-slate-950"
                    >
                      <div className="min-w-0">
                        <div className="flex min-w-0 items-center justify-between gap-3">
                          <p className="break-words pr-2 text-sm font-bold leading-snug text-slate-800 dark:text-slate-100">
                            {item.name}
                          </p>
                          <div className="flex items-center gap-2">
                            {(manualBill.complimentaryType === "FULL_ORDER" ||
                              manualBill.complimentaryItems.includes(item.menuItem)) && (
                              <span className="shrink-0 rounded-full bg-emerald-100 px-2 py-1 text-[10px] font-bold uppercase text-emerald-700">
                                Free
                              </span>
                            )}
                            <span className="shrink-0 rounded-full bg-white px-2.5 py-1 text-xs font-black text-emerald-700 ring-1 ring-emerald-200 dark:bg-slate-900 dark:ring-emerald-900/60">
                              {formatCurrency(getOrderItemAmount(item))}
                            </span>
                          </div>
                        </div>
                        <div className="mt-1 flex flex-wrap gap-2 text-xs font-semibold text-slate-500">
                          <span>Code {menuItems.find((menu) => menu._id === item.menuItem)?.menuCode || "----"}</span>
                          <span className="text-slate-300">|</span>
                          <span>{formatCurrency(Number(item.price || 0))} x {item.quantity}</span>
                          <span className="text-slate-300">|</span>
                          <span className="text-slate-700 dark:text-slate-200">{item.gstFree ? "GST free item" : "GST added to subtotal"}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 rounded-xl bg-white px-2 py-2 ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-700">
                        <button
                          type="button"
                          onClick={() => changeManualItemQuantity(item.menuItem, -1)}
                          className="flex h-11 w-11 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-700/60 dark:border-slate-700 dark:text-slate-200"
                        >
                          <FaMinus />
                        </button>
                        <span className="w-8 text-center text-sm font-black text-slate-800 dark:text-slate-100">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          onClick={() => changeManualItemQuantity(item.menuItem, 1)}
                          className="flex h-11 w-11 items-center justify-center rounded-lg bg-emerald-600 text-white hover:bg-emerald-700"
                        >
                          <FaPlus />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="mt-4 space-y-2 rounded-xl bg-white p-3 text-sm dark:bg-slate-900 min-[1024px]:hidden">
                  <div className="flex justify-between text-slate-600 dark:text-slate-300">
                    <span>Items</span>
                    <span>{formatCurrency(manualItemsTotal)}</span>
                  </div>
                  <div className="flex justify-between text-slate-600 dark:text-slate-300">
                    <span>Complimentary</span>
                    <span>-{formatCurrency(manualTotals.complimentaryAmount)}</span>
                  </div>
                  <div className="flex justify-between text-slate-600 dark:text-slate-300">
                    <span>Tax</span>
                    <span>{formatCurrency(manualTotals.cgst + manualTotals.sgst)}</span>
                  </div>
                  {manualBill.showServiceCharge && (
                    <div className="flex justify-between text-slate-600 dark:text-slate-300">
                      <span>Service</span>
                      <span>{formatCurrency(manualTotals.serviceCharge)}</span>
                    </div>
                  )}
                  {manualBill.showPackagingCharge && (
                    <div className="flex justify-between text-slate-600 dark:text-slate-300">
                      <span>Packaging</span>
                      <span>{formatCurrency(manualTotals.packagingCharge)}</span>
                    </div>
                  )}
                  {manualTotals.extraCharge > 0 && (
                    <div className="space-y-1 rounded-lg bg-slate-50 px-3 py-2 text-slate-600 dark:bg-slate-950 dark:text-slate-300">
                      <div className="flex justify-between">
                        <span>Extra Charge</span>
                        <span>{formatCurrency(manualTotals.extraCharge)}</span>
                      </div>
                      {manualTotals.extraChargeReason && (
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          Reason: {manualTotals.extraChargeReason}
                        </p>
                      )}
                    </div>
                  )}
                  <div className="flex justify-between text-slate-600 dark:text-slate-300">
                    <span>{getDiscountLabel(manualTotals)}</span>
                    <span>-{formatCurrency(manualTotals.discount)}</span>
                  </div>
                  <div className="border-t border-dashed border-slate-200 pt-2 font-black text-slate-900 dark:border-slate-700 dark:text-white">
                    <div className="flex justify-between">
                      <span>Total</span>
                      <span>{formatCurrency(manualTotals.totalAmount)}</span>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => openManualFinalize()}
                  disabled={creatingManualBill || manualBill.items.length === 0}
                  className="mt-4 hidden min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-sm font-bold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <FaReceipt />
                  {creatingManualBill ? "Generating..." : "Generate Bill"}
                </button>
              </div>

              <div className="hidden min-[1024px]:block min-[1024px]:sticky min-[1024px]:top-4 min-[1024px]:self-start">
                <div className="rounded-[24px] border border-[#d7e3ef] bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-950 xl:rounded-[26px] xl:p-5">
                  <div className="mb-4">
                    <h3 className="text-[1.05rem] font-black text-slate-900 dark:text-white">
                      Billing Summary
                    </h3>
                  </div>

                  <div className="space-y-3 text-sm">
                    <div className="flex justify-between gap-3 text-slate-600 dark:text-slate-300">
                      <span>Items Subtotal</span>
                      <span>{formatCurrency(manualItemsTotal)}</span>
                    </div>
                    <div className="flex justify-between gap-3 text-slate-600 dark:text-slate-300">
                      <span>Complimentary</span>
                      <span>-{formatCurrency(manualTotals.complimentaryAmount)}</span>
                    </div>
                    <div className="flex justify-between gap-3 text-slate-600 dark:text-slate-300">
                      <span>Taxes (GST)</span>
                      <span>{formatCurrency(manualTotals.cgst + manualTotals.sgst)}</span>
                    </div>
                    {manualBill.showServiceCharge && (
                      <div className="flex justify-between gap-3 text-slate-600 dark:text-slate-300">
                        <span>Service Charge</span>
                        <span>{formatCurrency(manualTotals.serviceCharge)}</span>
                      </div>
                    )}
                    {manualBill.showPackagingCharge && (
                      <div className="flex justify-between gap-3 text-slate-600 dark:text-slate-300">
                        <span>Packaging</span>
                        <span>{formatCurrency(manualTotals.packagingCharge)}</span>
                      </div>
                    )}
                    {manualTotals.extraCharge > 0 && (
                      <div className="flex justify-between gap-3 text-slate-600 dark:text-slate-300">
                        <span>Extra Charge</span>
                        <span>{formatCurrency(manualTotals.extraCharge)}</span>
                      </div>
                    )}
                    <div className="flex justify-between gap-3 text-emerald-700 dark:text-emerald-300">
                      <span>{getDiscountLabel(manualTotals)}</span>
                      <span>-{formatCurrency(manualTotals.discount)}</span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowManualAdvanced((value) => !value)}
                    className="mt-5 inline-flex min-h-10 w-full items-center justify-center rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-bold text-slate-700 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    {showManualAdvanced ? "Hide Taxes & Fees" : "Edit Taxes & Fees"}
                  </button>

                  <div className="mt-6 border-t border-dashed border-slate-200 pt-5 dark:border-slate-700">
                    <div className="flex items-end justify-between gap-3">
                      <span className="text-base font-black text-slate-900 dark:text-white">
                        Total Amount
                      </span>
                      <span className="text-3xl font-black text-slate-900 dark:text-white">
                        {formatCurrency(manualTotals.totalAmount)}
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => openManualFinalize()}
                    disabled={creatingManualBill || manualBill.items.length === 0}
                    className="mt-5 inline-flex min-h-14 w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-base font-black text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <FaCheck />
                    {creatingManualBill ? "Generating..." : "Finalize Order"}
                    {!creatingManualBill && (
                      <kbd className="ml-1 rounded bg-white/25 px-1.5 py-0.5 text-[10px] font-bold">F5</kbd>
                    )}
                  </button>
                </div>
              </div>
            </div>

            <div className="sticky bottom-20 z-30 mt-4 rounded-2xl border border-emerald-200 bg-white/95 p-3 shadow-2xl shadow-slate-900/10 backdrop-blur dark:border-emerald-900/60 dark:bg-slate-950/95 min-[1024px]:hidden 2xl:bottom-0">
              <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-center">
                <div className="grid grid-cols-2 gap-2 text-center sm:max-w-lg">
                  <div className="rounded-xl bg-slate-50 px-3 py-2 dark:bg-slate-900">
                    <p className="text-[10px] font-black uppercase tracking-wide text-slate-400">Items</p>
                    <p className="mt-1 text-sm font-black text-slate-900 dark:text-white">{manualBill.items.length}</p>
                  </div>
                  <div className="rounded-xl bg-emerald-50 px-3 py-2 dark:bg-emerald-950/30">
                    <p className="text-[10px] font-black uppercase tracking-wide text-emerald-600 dark:text-emerald-300">Total</p>
                    <p className="mt-1 text-sm font-black text-emerald-700 dark:text-emerald-200">{formatCurrency(manualTotals.totalAmount)}</p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => openManualFinalize()}
                  disabled={creatingManualBill || manualBill.items.length === 0}
                  className="inline-flex min-h-14 w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-6 py-3 text-base font-black text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
                >
                  <FaReceipt />
                  {creatingManualBill ? "Generating..." : "Generate Bill"}
                </button>
              </div>
            </div>
          </div>
        )}

        {tab !== "NEW" && (
        <div className="rounded-2xl bg-white p-3 shadow-sm ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-700 sm:p-4">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-black text-slate-900 dark:text-white">
                {tab === "INBOX" ? "Pending Bills" : "Payment History"}
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                {filteredBills.length} bill{filteredBills.length === 1 ? "" : "s"} visible
              </p>
            </div>
            <span className="rounded-xl bg-slate-100 px-3 py-2 text-xs font-bold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              {loading ? "Loading" : tab}
            </span>
          </div>

          {tab === "HISTORY" && (
            <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-slate-100 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-950">
              <span className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-widest text-slate-500 dark:text-slate-400">
                <FaFilter className="text-[10px]" />
                Filter
              </span>

              <div className="flex flex-wrap items-center gap-1">
                {["", ...manualPaymentMethods].map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setHistoryFilter((f) => ({ ...f, paymentMethod: m }))}
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                      historyFilter.paymentMethod === m
                        ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
                        : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700/60 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700"
                    }`}
                  >
                    {m ? paymentMethodLabel(m) : "All Methods"}
                  </button>
                ))}
              </div>

              <div className="h-4 w-px bg-slate-200 dark:bg-slate-700" />

              <div className="flex flex-wrap items-center gap-1">
                {["", "TABLE", "TAKEAWAY", "ONLINE", "PACKAGING"].map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setHistoryFilter((f) => ({ ...f, orderType: t }))}
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                      historyFilter.orderType === t
                        ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
                        : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700/60 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700"
                    }`}
                  >
                    {t || "All Types"}
                  </button>
                ))}
              </div>

              <div className="h-4 w-px bg-slate-200 dark:bg-slate-700" />

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="date"
                  value={historyFilter.dateFrom}
                  onChange={(e) => setHistoryFilter((f) => ({ ...f, dateFrom: e.target.value }))}
                  className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700 outline-none focus:border-slate-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  {...getTouchInputProps("text")}
                />
                <span className="text-xs text-slate-400">to</span>
                <input
                  type="date"
                  value={historyFilter.dateTo}
                  onChange={(e) => setHistoryFilter((f) => ({ ...f, dateTo: e.target.value }))}
                  className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700 outline-none focus:border-slate-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  {...getTouchInputProps("text")}
                />
              </div>

              {(historyFilter.paymentMethod || historyFilter.orderType || historyFilter.dateFrom || historyFilter.dateTo) && (
                <button
                  type="button"
                  onClick={() => setHistoryFilter({ paymentMethod: "", orderType: "", dateFrom: "", dateTo: "" })}
                  className="flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold text-rose-600 ring-1 ring-rose-200 hover:bg-rose-50 dark:ring-rose-900 dark:hover:bg-rose-950/30"
                >
                  <FaTimes />
                  Clear
                </button>
              )}

              <div className="ml-auto flex flex-wrap items-center gap-2">
                <span className="rounded-lg bg-white px-3 py-2 text-xs font-bold text-slate-700 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700">
                  Total: {formatCurrency(filteredBillsTotalAmount)}
                </span>
                <button
                  type="button"
                  onClick={handleDownloadHistoryExcel}
                  className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white transition hover:bg-emerald-700"
                >
                  <FaFileExcel />
                  Excel
                </button>
              </div>
            </div>
          )}

          <div className="space-y-3 lg:hidden">
            {loading && (
              <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm font-semibold text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">
                Loading bills...
              </div>
            )}

            {!loading && filteredBills.length === 0 && (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm font-semibold text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">
                No bills found for this view.
              </div>
            )}

            {!loading &&
              filteredBills.map((bill) => (
                <BillCard
                  key={bill._id}
                  bill={bill}
                  tab={tab}
                  paymentMethod={paymentMethod}
                  setPaymentMethod={setPaymentMethod}
                  cashReceived={cashReceived}
                  setCashReceived={setCashReceived}
                  openBillModal={openBillModal}
                  payBill={payBill}
                  printBill={printBill}
                  onVoidBill={handleVoidBill}
                  cashInputProps={getTouchInputProps("number")}
                />
              ))}
          </div>

          <div className="hidden overflow-x-auto lg:block">
            <table className="min-w-[980px] w-full text-sm">
              <thead className="bg-slate-900 text-left text-xs uppercase tracking-[0.16em] text-slate-200">
                <tr>
                  <th className="px-5 py-4">Bill</th>
                  <th className="px-5 py-4">Order</th>
                  <th className="px-5 py-4">Table / Type</th>
                  <th className="px-5 py-4">Items Total</th>
                  <th className="px-5 py-4">Grand Total</th>
                  <th className="px-5 py-4">
                    {tab === "INBOX" ? "Payment" : "Status"}
                  </th>
                  <th className="px-5 py-4">Action</th>
                </tr>
              </thead>

              <tbody>
                {loading && (
                  <tr>
                    <td colSpan="7" className="px-5 py-10 text-center text-slate-500">
                      Loading bills...
                    </td>
                  </tr>
                )}

                {!loading && filteredBills.length === 0 && (
                  <tr>
                    <td colSpan="7" className="px-5 py-10 text-center text-slate-500">
                      No bills found for this view.
                    </td>
                  </tr>
                )}

                {!loading &&
                  filteredBills.map((bill) => (
                    <tr key={bill._id} className="border-t border-slate-100 dark:border-slate-700">
                      <td className="px-5 py-4">
                        <div className="font-semibold text-slate-800 dark:text-slate-100">
                          {bill.billNo || bill._id.slice(-6)}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          {formatDate(bill.updatedAt || bill.createdAt)}
                        </div>
                      </td>

                      <td className="px-5 py-4 font-medium text-slate-700 dark:text-slate-200">
                        {bill.order?.orderNo || "N/A"}
                      </td>

                      <td className="px-5 py-4 text-slate-700 dark:text-slate-200">
                        {bill.order?.table?.tableNumber
                          ? `Table ${bill.order.table.tableNumber}`
                          : bill.order?.orderType || "No Table"}
                      </td>

                      <td className="px-5 py-4 font-semibold text-slate-700 dark:text-slate-200">
                        {formatCurrency(bill.itemsTotal)}
                      </td>

                      <td className="px-5 py-4 font-bold text-emerald-700">
                        {formatCurrency(bill.totalAmount)}
                      </td>

                      <td className="px-5 py-4">
                        {tab === "INBOX" ? (
                          <div className="space-y-2">
                            <select
                              value={
                                paymentMethod[bill._id] ||
                                getRestaurantPaymentMethods(bill.restaurant)[0] ||
                                "CASH"
                              }
                              onChange={(e) =>
                                setPaymentMethod((prev) => ({
                                  ...prev,
                                  [bill._id]: e.target.value,
                                }))
                              }
                              className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                            >
                              {getRestaurantPaymentMethods(bill.restaurant).map((method) => (
                                <option key={method} value={method}>
                                  {paymentMethodLabel(method)}
                                </option>
                              ))}
                            </select>
                            {(paymentMethod[bill._id] ||
                              getRestaurantPaymentMethods(bill.restaurant)[0] ||
                              "CASH") === "CASH" && (
                              <CashChangeCalculator
                                totalAmount={bill.totalAmount}
                                received={cashReceived[bill._id] || ""}
                                onReceivedChange={(value) =>
                                  setCashReceived((prev) => ({ ...prev, [bill._id]: value }))
                                }
                                changeDue={Math.max(Number(cashReceived[bill._id] || 0) - Number(bill.totalAmount || 0), 0)}
                                inputProps={getTouchInputProps("number")}
                              />
                            )}
                          </div>
                        ) : (
                          <div className="inline-flex rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-emerald-700">
                            {bill.paymentMethod || "Paid"}
                          </div>
                        )}
                      </td>

                      <td className="px-5 py-4">
                        <div className="flex flex-wrap gap-2">
                          {tab === "INBOX" && (
                            <>
                              <button
                                onClick={() => openBillModal(bill)}
                              className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white transition hover:bg-slate-800"
                              >
                                <FaReceipt />
                                Generate Bill
                              </button>

                              <button
                                onClick={() => payBill(bill)}
                              className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-emerald-700"
                              >
                                <FaCheck />
                                Pay
                              </button>

                              <button
                                type="button"
                                onClick={() =>
                                  printBill(bill, {
                                    paymentMethod:
                                      paymentMethod[bill._id] ||
                                      getRestaurantPaymentMethods(bill.restaurant)[0] ||
                                      "CASH",
                                    cashReceived: Number(cashReceived[bill._id] || 0),
                                  })
                                }
                                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 dark:hover:bg-slate-700/60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                              >
                                <FaPrint />
                                Print Bill
                              </button>
                            </>
                          )}
                          {tab === "HISTORY" && bill.paymentStatus === "VOID" && (
                            <span
                              title={bill.voidReason || ""}
                              className="inline-flex min-h-11 items-center rounded-xl bg-rose-100 px-3 py-2 text-xs font-bold text-rose-700 dark:bg-rose-900/40 dark:text-rose-200"
                            >
                              VOID{bill.voidReason ? ` – ${bill.voidReason}` : ""}
                            </span>
                          )}
                          {tab === "HISTORY" && bill.paymentStatus !== "VOID" && (
                            <>
                              <button
                                type="button"
                                onClick={() => downloadBillPdf(bill._id)}
                                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 transition hover:bg-rose-100 dark:hover:bg-rose-900/40 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200"
                              >
                                <FaFilePdf />
                                PDF
                              </button>

                              <button
                                type="button"
                                disabled={bill.voidRequest?.status === "PENDING"}
                                onClick={() => handleVoidBill(bill)}
                                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 transition hover:bg-amber-100 dark:hover:bg-amber-900/40 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"
                              >
                                {bill.voidRequest?.status === "PENDING" ? "Awaiting admin" : bill.voidRequest?.status === "REJECTED" ? "Rejected - request again" : "Request Void"}
                              </button>

                              <button
                                type="button"
                                onClick={() => printBill(bill)}
                                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 dark:hover:bg-slate-700/60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                              >
                                <FaPrint />
                                Print Bill
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
        )}
      </div>

      {showMenuPicker && (
        <div className="fixed inset-0 z-[75] flex items-end justify-center bg-slate-950/55 sm:items-center sm:p-4">
          <div className="flex h-[92svh] w-full max-w-5xl flex-col overflow-hidden bg-white shadow-2xl dark:bg-slate-900 sm:rounded-2xl">
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 bg-slate-900 px-4 py-4 text-white sm:px-6">
              <div>
                <p className="text-xs uppercase tracking-[0.2em] text-slate-300">
                  Select Menu
                </p>
                <h2 className="mt-2 text-xl font-black">Menu List</h2>
              </div>
              <button
                type="button"
                onClick={() => setShowMenuPicker(false)}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/10 text-white transition hover:bg-white/20"
              >
                <FaTimes />
              </button>
            </div>

            <div className="shrink-0 border-b border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
              <div className="flex min-h-12 items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 dark:border-slate-700 dark:bg-slate-950">
                <FaSearch className="text-slate-400" />
                <input
                  type="text"
                  placeholder="Search by menu, cuisine or category..."
                  value={manualSearch}
                  onChange={(e) => setManualSearch(e.target.value)}
                  className="h-12 w-full bg-transparent text-base text-slate-700 outline-none placeholder:text-slate-400 dark:text-slate-100"
                  {...getTouchInputProps("text")}
                />
              </div>
            </div>

            <div className="grid min-h-0 flex-1 gap-0 overflow-hidden min-[1024px]:grid-cols-[1fr_300px]">
              <div className="min-h-0 overflow-y-auto p-4 sm:p-6">
              {Object.keys(menuGroups).length === 0 && (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-8 text-center text-sm font-semibold text-slate-500 dark:border-slate-700 dark:bg-slate-950">
                  No menu items found.
                </div>
              )}

              <div className="space-y-5">
                {Object.entries(menuGroups).map(([groupKey, group]) => (
                  <section key={groupKey}>
                    <div className="mb-2 flex items-end justify-between gap-3">
                      <div>
                        <h3 className="text-base font-black text-slate-900 dark:text-white">
                          {group.title}
                        </h3>
                        <p className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-600">
                          {group.subtitle}
                        </p>
                      </div>
                      <span className="rounded-lg bg-slate-100 px-3 py-1 text-xs font-bold text-slate-500 dark:bg-slate-800">
                        {group.items.length} items
                      </span>
                    </div>

                    <div className="grid gap-2 sm:grid-cols-2 min-[1024px]:grid-cols-3">
                      {group.items.map((item) => {
                        const selectedItem = manualBill.items.find(
                          (selected) => selected.menuItem === (item._id || item.id)
                        );

                        return (
                        <button
                          key={item._id}
                          type="button"
                          onClick={() => addManualItem(item)}
                          className={`flex min-h-16 items-center justify-between gap-3 rounded-xl border px-3 py-2 text-left transition hover:border-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/20 ${
                            selectedItem
                              ? "border-emerald-300 bg-emerald-50 dark:border-emerald-900/60 dark:bg-emerald-950/20"
                              : "border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-950"
                          }`}
                        >
                          <span className="min-w-0">
                            <span className="block break-words text-sm font-bold leading-snug text-slate-800 dark:text-slate-100">
                              {item.name}
                            </span>
                            <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                              <span className="inline-flex rounded-full bg-slate-100 px-2 py-0.5 font-bold tracking-wide text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                                Code {item.menuCode || "----"}
                              </span>
                              <span>{item.courseType || "General"}</span>
                            </span>
                          </span>
                          <span className="shrink-0 text-right">
                            <span className="block text-sm font-black text-emerald-700">
                              {formatCurrency(item.price)}
                            </span>
                            {selectedItem && (
                              <span className="mt-1 inline-flex rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-black uppercase text-white">
                                Qty {selectedItem.quantity}
                              </span>
                            )}
                          </span>
                        </button>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
              </div>

              <aside className="min-h-0 border-t border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-950 min-[1024px]:border-l min-[1024px]:border-t-0">
                <div className="flex h-full min-h-0 flex-col">
                  <div className="mb-2 flex shrink-0 items-center justify-between gap-3">
                    <div>
                      <h3 className="text-base font-black text-slate-900 dark:text-white">
                        Selected Items
                      </h3>
                      <p className="text-xs font-semibold text-slate-500">
                        {manualBill.items.length} item{manualBill.items.length === 1 ? "" : "s"} selected
                      </p>
                    </div>
                    <p className="text-lg font-black text-emerald-700">
                      {formatCurrency(manualTotals.totalAmount)}
                    </p>
                  </div>

                  <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1">
                    {manualBill.items.length === 0 && (
                      <div className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-sm font-semibold text-slate-500 dark:border-slate-700 dark:bg-slate-900">
                        Selected dishes will appear here.
                      </div>
                    )}

                    {manualBill.items.map((item) => (
                      <div
                        key={`${item.menuItem}-picker-selected`}
                        className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 rounded-lg bg-white px-2.5 py-2 shadow-sm dark:bg-slate-900"
                      >
                        <div className="contents">
                          <div className="contents">
                            <p title={item.name} className="col-start-1 row-start-1 truncate text-sm font-bold leading-snug text-slate-800 dark:text-slate-100">
                              {item.name}
                            </p>
                            <p className="col-start-1 row-start-2 text-xs font-semibold text-slate-500">
                              {formatCurrency(item.price)} x {item.quantity}
                            </p>
                          </div>
                          <p className="col-start-2 row-start-1 text-right text-sm font-black text-slate-900 dark:text-white">
                            {formatCurrency(item.price * item.quantity)}
                          </p>
                        </div>
                        <div className="col-start-2 row-start-2 flex items-center justify-end gap-1">
                          <button
                            type="button"
                            aria-label={`Decrease quantity of ${item.name}`} onClick={() => changeManualItemQuantity(item.menuItem, -1)}
                            className="flex h-8 w-8 items-center justify-center rounded-md text-xs border border-slate-200 text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-700/60 dark:border-slate-700 dark:text-slate-200"
                          >
                            <FaMinus />
                          </button>
                          <span className="min-w-6 px-0.5 text-center text-sm font-black text-slate-800 dark:text-slate-100">
                            {item.quantity}
                          </span>
                          <button
                            type="button"
                            aria-label={`Increase quantity of ${item.name}`} onClick={() => changeManualItemQuantity(item.menuItem, 1)}
                            className="flex h-8 w-8 items-center justify-center rounded-md text-xs bg-emerald-600 text-white hover:bg-emerald-700"
                          >
                            <FaPlus />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </aside>
            </div>

            <div className="shrink-0 border-t border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900 sm:p-4">
              <button
                type="button"
                onClick={() => setShowMenuPicker(false)}
                className="inline-flex min-h-12 w-full items-center justify-center rounded-xl bg-emerald-600 px-4 py-3 text-sm font-bold text-white transition hover:bg-emerald-700"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {selectedBill && (
        <div className="fixed inset-0 z-[80] flex items-end justify-center bg-slate-950/55 sm:items-center sm:p-4">
          <div className="flex h-[100svh] max-h-[100dvh] w-full max-w-5xl flex-col overflow-hidden bg-white shadow-2xl dark:bg-slate-900 sm:h-auto sm:max-h-[92vh] sm:rounded-2xl">
            <div
              className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 px-4 py-4 sm:px-6 sm:py-5"
              style={{ backgroundColor: previewAccentColor }}
            >
              <div className="flex min-w-0 items-center gap-3">
                {selectedTemplate.logoUrl && (
                  <img
                    src={selectedTemplate.logoUrl}
                    alt="Restaurant logo"
                    className="h-14 w-14 shrink-0 rounded-xl bg-white/80 object-contain p-1 shadow-sm"
                  />
                )}
                <div className="min-w-0">
                  <p
                    className="text-xs font-semibold uppercase tracking-[0.2em]"
                    style={{ color: previewPrimaryColor }}
                  >
                    Bill Preview
                  </p>
                  <h2
                    className="mt-2 truncate text-xl font-black sm:text-2xl"
                    style={{ color: previewPrimaryColor }}
                  >
                    {previewTitle}
                  </h2>
                  {previewSubtitle && (
                    <p className="mt-1 text-sm text-slate-600">
                      {previewSubtitle}
                    </p>
                  )}
                  {previewAddress && (
                    <p className="mt-1 max-w-2xl break-words text-sm text-slate-600">
                      {previewAddress}
                    </p>
                  )}
                  <p className="mt-1 text-sm text-slate-600">
                    {selectedBill.billNo || selectedBill._id.slice(-6)} | Order{" "}
                    {selectedBill.order?.orderNo || "N/A"} |{" "}
                    {selectedBill.order?.table?.tableNumber
                      ? `Table ${selectedBill.order.table.tableNumber}`
                      : selectedBill.order?.orderType || "No Table"}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={closeBillModal}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/80 text-slate-700 shadow-sm transition hover:bg-white dark:hover:bg-gray-700"
              >
                <FaTimes />
              </button>
            </div>

            <div className="grid min-h-0 flex-1 gap-0 overflow-y-auto pb-3 lg:grid-cols-[1.15fr_0.85fr] lg:overflow-hidden lg:pb-0">
              <div className="border-b border-slate-200 p-4 dark:border-slate-700 lg:overflow-y-auto lg:border-b-0 lg:border-r lg:p-6">
                <div className="mb-4 flex items-center gap-2 text-slate-800 dark:text-slate-100 lg:mb-5">
                  <FaReceipt className="text-emerald-600" />
                  <h3 className="text-lg font-semibold">Bill Items</h3>
                </div>

                <div className="space-y-2 lg:hidden">
                  {selectedBillableItems.map((item, index) => {
                    const price = Number(
                      item.price ?? item.menuItem?.price ?? 0
                    );
                    const quantity = Number(item.quantity || 0);
                    const itemId = getOrderItemId(item);
                    const isComplimentary =
                      customValues.complimentaryType === "FULL_ORDER" ||
                      (customValues.complimentaryType === "ITEMS" &&
                        customValues.complimentaryItems.includes(itemId));
                    return (
                      <div
                        key={`${item.menuItem?._id || index}-${index}`}
                        className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-800"
                      >
                        <div className="min-w-0">
                          <div className="flex min-w-0 items-center gap-2">
                            <p className="break-words pr-2 text-sm font-bold leading-snug text-slate-800 dark:text-slate-100">
                              {item.menuItem?.name || "Menu Item"}
                            </p>
                            {isComplimentary && (
                              <span className="shrink-0 rounded-full bg-emerald-100 px-2 py-1 text-[10px] font-bold uppercase text-emerald-700">
                                Free
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                            Qty {quantity} x {formatCurrency(price)}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="text-sm font-black text-slate-900 dark:text-white">
                            {formatCurrency(isComplimentary ? 0 : price * quantity)}
                          </p>
                          {isComplimentary && (
                            <p className="text-xs font-semibold text-slate-400 line-through">
                              {formatCurrency(price * quantity)}
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="hidden overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-700 lg:block">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-100 text-slate-600">
                      <tr>
                        <th className="px-4 py-3 text-left">Item</th>
                        <th className="px-4 py-3 text-right">Qty</th>
                        <th className="px-4 py-3 text-right">Rate</th>
                        <th className="px-4 py-3 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedBillableItems.map((item, index) => {
                        const price = Number(
                          item.price ?? item.menuItem?.price ?? 0
                        );
                        const quantity = Number(item.quantity || 0);
                        const itemId = getOrderItemId(item);
                        const isComplimentary =
                          customValues.complimentaryType === "FULL_ORDER" ||
                          (customValues.complimentaryType === "ITEMS" &&
                            customValues.complimentaryItems.includes(itemId));
                        return (
                          <tr
                            key={`${item.menuItem?._id || index}-${index}`}
                            className="border-t border-slate-100"
                          >
                            <td className="px-4 py-3 font-medium text-slate-700 dark:text-slate-100">
                              <div className="flex items-start gap-2">
                                <span className="break-words leading-snug">{item.menuItem?.name || "Menu Item"}</span>
                                {isComplimentary && (
                                  <span className="rounded-full bg-emerald-100 px-2 py-1 text-[10px] font-bold uppercase text-emerald-700">
                                    Complimentary
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-4 py-3 text-right text-slate-600">
                              {quantity}
                            </td>
                            <td className="px-4 py-3 text-right text-slate-600">
                              {formatCurrency(price)}
                            </td>
                            <td className="px-4 py-3 text-right font-semibold text-slate-800">
                              <span>{formatCurrency(isComplimentary ? 0 : price * quantity)}</span>
                              {isComplimentary && (
                                <span className="ml-2 text-xs text-slate-400 line-through">
                                  {formatCurrency(price * quantity)}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:mt-5 lg:gap-4">
                  <div className="rounded-2xl bg-emerald-50 p-4 dark:bg-emerald-900/30">
                    <p className="text-xs font-semibold uppercase tracking-[0.25em] text-emerald-700">
                      Table / Type
                    </p>
                    <p className="mt-2 text-lg font-bold text-slate-800 dark:text-slate-100">
                      {selectedBill.order?.table?.tableNumber
                        ? `Table ${selectedBill.order.table.tableNumber}`
                        : selectedBill.order?.orderType || "No Table"}
                    </p>
                    {selectedBill.order?.table && (
                      <div className="mt-3">
                        <label className="mb-1 block text-xs font-bold uppercase tracking-[0.16em] text-emerald-700">
                          Change Table
                        </label>
                        <select
                          value={billTableId}
                          onChange={(e) => setBillTableId(e.target.value)}
                          className="min-h-11 w-full rounded-xl border border-emerald-200 bg-white px-3 text-sm font-semibold text-slate-800 outline-none focus:border-emerald-500 dark:border-emerald-900/60 dark:bg-slate-950 dark:text-slate-100"
                        >
                          {movableBillTables.map((table) => (
                            <option key={table._id} value={table._id}>
                              Table {table.tableNumber}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>

                  <div className="rounded-2xl bg-slate-100 p-4 dark:bg-slate-800">
                    <p className="text-xs font-semibold uppercase tracking-[0.25em] text-slate-500">
                      Billable Items
                    </p>
                    <p className="mt-2 text-lg font-bold text-slate-800 dark:text-slate-100">
                      {formatCurrency(selectedTotals?.itemsTotal ?? selectedBill.itemsTotal)}
                    </p>
                  </div>
                </div>
              </div>

              <div className="bg-slate-50 p-4 dark:bg-slate-950 lg:overflow-y-auto lg:p-6">
                <div className="mb-4 flex items-center gap-2 text-slate-800 dark:text-slate-100 lg:mb-5">
                  <FaMoneyBillWave className="text-emerald-600" />
                  <h3 className="text-lg font-semibold">Charges & Totals</h3>
                </div>

                <div className="space-y-3 lg:space-y-4">
                  <div className="rounded-2xl border border-emerald-100 bg-white p-4 dark:border-emerald-900/50 dark:bg-slate-900">
                    <div className="mb-3">
                      <p className="text-sm font-bold text-slate-800 dark:text-slate-100">
                        Complimentary
                      </p>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                        Mark selected dishes or the full order as complimentary.
                      </p>
                    </div>

                    <div className="grid gap-2 sm:grid-cols-3">
                      {[
                        ["NONE", "None"],
                        ["ITEMS", "Dish"],
                        ["FULL_ORDER", "Full Order"],
                      ].map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          onClick={() => handleComplimentaryTypeChange(value)}
                          className={`min-h-11 rounded-xl border px-3 py-2 text-sm font-bold transition ${
                            customValues.complimentaryType === value
                              ? "border-emerald-500 bg-emerald-600 text-white"
                              : "border-slate-200 bg-slate-50 text-slate-700 hover:border-emerald-300 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    {customValues.complimentaryType === "ITEMS" && (
                      <div className="mt-3 space-y-2">
                        {selectedBillableItems.map((item, index) => {
                          const itemId = getOrderItemId(item);
                          const amount = getOrderItemAmount(item);
                          const isSelected =
                            customValues.complimentaryItems.includes(itemId);

                          return (
                            <label
                              key={`${itemId || index}-complimentary`}
                              className="flex min-h-12 items-center justify-between gap-3 rounded-xl bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-700 dark:bg-slate-950 dark:text-slate-200"
                            >
                              <span className="min-w-0">
                                <span className="block break-words leading-snug">
                                  {item.menuItem?.name || "Menu Item"}
                                </span>
                                <span className="text-xs font-medium text-slate-400">
                                  Qty {item.quantity || 0} | {formatCurrency(amount)}
                                </span>
                              </span>
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() =>
                                  handleComplimentaryItemToggle(itemId)
                                }
                                className="h-5 w-5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                              />
                            </label>
                          );
                        })}
                      </div>
                    )}

                    {customValues.complimentaryType !== "NONE" &&
                      selectedTotals && (
                        <div className="mt-3 space-y-3">
                          <p className="rounded-xl bg-emerald-50 px-3 py-2 text-sm font-bold text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-200">
                            Complimentary amount:{" "}
                            {formatCurrency(selectedTotals.complimentaryAmount)}
                          </p>

                          <div>
                            <label className="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-200">
                              Complimentary Reason
                            </label>
                            <textarea
                              rows="3"
                              maxLength="300"
                              value={customValues.complimentaryNote}
                              onChange={(e) =>
                                handleCustomValueChange(
                                  "complimentaryNote",
                                  e.target.value
                                )
                              }
                              placeholder="Example: Birthday guest, New Year offer, owner friend, service recovery..."
                              className="w-full resize-none rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                              {...getTouchInputProps("text")}
                            />
                          </div>
                        </div>
                      )}
                  </div>

                  <div>
                    <label className="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-200">
                      CGST (%)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={customValues.cgstRate}
                      onChange={(e) =>
                        handleCustomValueChange("cgstRate", e.target.value)
                      }
                      className="min-h-12 w-full rounded-xl border border-slate-200 bg-white px-4 text-base text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 sm:text-sm"
                      {...getTouchInputProps("number")}
                    />
                  </div>

                  <div>
                    <label className="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-200">
                      SGST (%)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={customValues.sgstRate}
                      onChange={(e) =>
                        handleCustomValueChange("sgstRate", e.target.value)
                      }
                      className="min-h-12 w-full rounded-xl border border-slate-200 bg-white px-4 text-base text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 sm:text-sm"
                      {...getTouchInputProps("number")}
                    />
                  </div>

                  <div>
                    <label className="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-200">
                      Other Service Charge
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={customValues.serviceCharge}
                      onChange={(e) =>
                        handleCustomValueChange(
                          "serviceCharge",
                          e.target.value
                        )
                      }
                      className="min-h-12 w-full rounded-xl border border-slate-200 bg-white px-4 text-base text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 sm:text-sm"
                      {...getTouchInputProps("number")}
                    />
                    <label className="mt-2 flex min-h-11 items-center justify-between gap-3 rounded-xl bg-slate-100 px-3 text-sm font-bold text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                      <span>Show service charge on bill</span>
                      <input
                        type="checkbox"
                        checked={Boolean(customValues.showServiceCharge)}
                        onChange={(e) =>
                          handleCustomValueChange(
                            "showServiceCharge",
                            e.target.checked
                          )
                        }
                        className="h-5 w-5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                      />
                    </label>
                  </div>

                  <div>
                    <label className="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-200">
                      Packaging Charge
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={customValues.packagingCharge}
                      onChange={(e) =>
                        handleCustomValueChange(
                          "packagingCharge",
                          e.target.value
                        )
                      }
                      className="min-h-12 w-full rounded-xl border border-slate-200 bg-white px-4 text-base text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 sm:text-sm"
                      {...getTouchInputProps("number")}
                    />
                    <label className="mt-2 flex min-h-11 items-center justify-between gap-3 rounded-xl bg-slate-100 px-3 text-sm font-bold text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                      <span>Show packaging charge on bill</span>
                      <input
                        type="checkbox"
                        checked={Boolean(customValues.showPackagingCharge)}
                        onChange={(e) =>
                          handleCustomValueChange(
                            "showPackagingCharge",
                            e.target.checked
                          )
                        }
                        className="h-5 w-5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                      />
                    </label>
                  </div>

                  <div>
                    <label className="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-200">
                      Extra Charge
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={customValues.extraCharge}
                      onChange={(e) =>
                        handleCustomValueChange("extraCharge", e.target.value)
                      }
                      className="min-h-12 w-full rounded-xl border border-slate-200 bg-white px-4 text-base text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 sm:text-sm"
                      {...getTouchInputProps("number")}
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-200">
                      Extra Charge Reason
                    </label>
                    <textarea
                      rows="3"
                      value={customValues.extraChargeReason}
                      onChange={(e) =>
                        handleCustomValueChange(
                          "extraChargeReason",
                          e.target.value
                        )
                      }
                      placeholder="Example: urgent packing, delivery handling, custom service..."
                      className="w-full resize-none rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                      {...getTouchInputProps("text")}
                    />
                  </div>

                  <div>
                    <label className="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-200">
                      Discount
                    </label>
                    <div className="mb-2 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
                      {DISCOUNT_TYPE_OPTIONS.map((option) => (
                        <button
                          key={`selected-${option.value}`}
                          type="button"
                          onClick={() =>
                            handleCustomValueChange("discountType", option.value)
                          }
                          className={`min-h-10 rounded-lg px-3 text-sm font-bold transition ${
                            customValues.discountType === option.value
                              ? "bg-emerald-600 text-white"
                              : "text-slate-600 dark:text-slate-300"
                          }`}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={customValues.discount}
                      onChange={(e) =>
                        handleCustomValueChange("discount", e.target.value)
                      }
                      className="min-h-12 w-full rounded-xl border border-slate-200 bg-white px-4 text-base text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 sm:text-sm"
                      placeholder={
                        customValues.discountType === "PERCENT"
                          ? "Enter % discount"
                          : "Enter amount discount"
                      }
                      {...getTouchInputProps("number")}
                    />
                  </div>

                  <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
                    <p className="mb-4 text-sm font-semibold text-slate-800 dark:text-slate-100">
                      Customer Contact Details
                    </p>

                    <div className="space-y-4">
                      <div>
                        <label className="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-200">
                          Email
                        </label>
                        <input
                          type="email"
                          placeholder="customer@example.com"
                          value={customValues.customerEmail}
                          onChange={(e) =>
                            handleCustomValueChange(
                              "customerEmail",
                              e.target.value
                            )
                          }
                          className="min-h-12 w-full rounded-xl border border-slate-200 bg-white px-4 text-base text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 sm:text-sm"
                          {...getTouchInputProps("email")}
                        />
                      </div>

                      <div>
                        <label className="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-200">
                          Phone Number
                        </label>
                        <input
                          type="text"
                          placeholder="+91 9876543210"
                          value={customValues.customerPhone}
                          onChange={(e) =>
                            handleCustomValueChange(
                              "customerPhone",
                              e.target.value
                            )
                          }
                          className="min-h-12 w-full rounded-xl border border-slate-200 bg-white px-4 text-base text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 sm:text-sm"
                          {...getTouchInputProps("number")}
                        />
                      </div>

                      <label className="flex min-h-12 items-center gap-3 rounded-xl bg-slate-50 px-4 py-3 text-sm font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={customValues.sendToEmail}
                          onChange={(e) =>
                            handleCustomValueChange(
                              "sendToEmail",
                              e.target.checked
                            )
                          }
                          className="h-5 w-5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                        />
                        Send bill to this email
                      </label>

                      <label className="flex min-h-12 items-center gap-3 rounded-xl bg-slate-50 px-4 py-3 text-sm font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={customValues.sendToPhone}
                          onChange={(e) =>
                            handleCustomValueChange(
                              "sendToPhone",
                              e.target.checked
                            )
                          }
                          className="h-5 w-5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                        />
                        Send bill to this phone
                      </label>

                      {(customValues.sendToEmail || customValues.sendToPhone) && (
                        <p className="rounded-2xl bg-amber-50 px-4 py-3 text-xs text-amber-700">
                          Contact sending is optional and the details are saved now.
                          Automatic delivery will work once email or SMS gateway
                          settings are added on the server.
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                {selectedTotals && (
                  <div className="mt-6 rounded-3xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
                    <p className="text-xs font-semibold uppercase tracking-[0.25em] text-slate-500">
                      Bill Summary
                    </p>

                    <div className="mt-4 space-y-3 text-sm">
                      <div className="flex items-center justify-between text-slate-600">
                        <span>Items Total</span>
                        <span className="font-semibold text-slate-800">
                          {formatCurrency(selectedTotals.itemsTotal)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-slate-600">
                        <span>Complimentary</span>
                        <span className="font-semibold text-emerald-700">
                          - {formatCurrency(selectedTotals.complimentaryAmount)}
                        </span>
                      </div>
                      {customValues.complimentaryNote && (
                        <div className="rounded-xl bg-slate-50 px-3 py-2 text-slate-600">
                          <span className="block text-xs font-semibold uppercase tracking-wide text-slate-400">
                            Reason
                          </span>
                          <span className="mt-1 block text-sm font-medium">
                            {customValues.complimentaryNote}
                          </span>
                        </div>
                      )}
                      <div className="flex items-center justify-between text-slate-600">
                        <span>CGST ({selectedTotals.cgstRate}%)</span>
                        <span className="font-semibold text-slate-800">
                          {formatCurrency(selectedTotals.cgst)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-slate-600">
                        <span>SGST ({selectedTotals.sgstRate}%)</span>
                        <span className="font-semibold text-slate-800">
                          {formatCurrency(selectedTotals.sgst)}
                        </span>
                      </div>
                      {customValues.showServiceCharge && (
                        <div className="flex items-center justify-between text-slate-600">
                          <span>Service Charge</span>
                          <span className="font-semibold text-slate-800">
                            {formatCurrency(selectedTotals.serviceCharge)}
                          </span>
                        </div>
                      )}
                      {customValues.showPackagingCharge && (
                        <div className="flex items-center justify-between text-slate-600">
                          <span>Packaging Charge</span>
                          <span className="font-semibold text-slate-800">
                            {formatCurrency(selectedTotals.packagingCharge)}
                          </span>
                        </div>
                      )}
                      {selectedTotals.extraCharge > 0 && (
                        <div className="rounded-xl bg-slate-50 px-3 py-2 text-slate-600">
                          <div className="flex items-center justify-between">
                            <span>Extra Charge</span>
                            <span className="font-semibold text-slate-800">
                              {formatCurrency(selectedTotals.extraCharge)}
                            </span>
                          </div>
                          {selectedTotals.extraChargeReason && (
                            <span className="mt-1 block text-xs font-medium text-slate-500">
                              Reason: {selectedTotals.extraChargeReason}
                            </span>
                          )}
                        </div>
                      )}
                      <div className="flex items-center justify-between text-slate-600">
                        <span>{getDiscountLabel(selectedTotals)}</span>
                        <span className="font-semibold text-rose-600">
                          - {formatCurrency(selectedTotals.discount)}
                        </span>
                      </div>
                      <div className="border-t border-dashed border-slate-200 pt-3">
                        <div className="flex items-center justify-between text-base font-bold text-slate-900">
                          <span>Grand Total</span>
                          <span>{formatCurrency(selectedTotals.totalAmount)}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

              </div>
            </div>

            <div className="shrink-0 border-t border-slate-200 bg-white p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] dark:border-slate-700 dark:bg-slate-900 sm:p-4">
              <div className="flex flex-col gap-2 sm:grid sm:grid-cols-3">
                <button
                  type="button"
                  onClick={handleGenerateBill}
                  disabled={savingBill}
                  className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-sm font-bold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <FaReceipt />
                  <span>{savingBill ? "Generating..." : "Generate Bill"}</span>
                </button>

                <button
                  type="button"
                  onClick={handlePrintSelectedBill}
                  disabled={savingBill}
                  className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-bold text-slate-700 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:hover:bg-slate-800"
                >
                  <FaPrint />
                  <span>{savingBill ? "Preparing..." : "Print Bill"}</span>
                </button>

                <button
                  type="button"
                  onClick={closeBillModal}
                  className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-bold text-slate-700 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:hover:bg-slate-800"
                >
                  <FaTimes />
                  <span>Close</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {settleTarget && (
        <div
          className="fixed inset-0 z-[90] flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-sm sm:items-center sm:p-4"
          onClick={closeSettleModal}
        >
          <div
            className="w-full max-w-md rounded-t-2xl bg-white p-5 shadow-2xl dark:bg-slate-900 sm:rounded-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-lg text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-200">
                <FaCheck />
              </div>
              <div className="min-w-0">
                <h2 className="text-lg font-black text-slate-900 dark:text-white">
                  Settle Bill #{settleTarget.billNo}
                </h2>
                <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                  Bill generated. Choose how the customer paid.
                </p>
              </div>
            </div>

            <div className="mt-4 rounded-xl bg-emerald-50 px-4 py-3 text-center dark:bg-emerald-950/30">
              <p className="text-[10px] font-black uppercase tracking-wide text-emerald-600 dark:text-emerald-300">
                Amount to collect
              </p>
              <p className="mt-1 text-2xl font-black text-emerald-700 dark:text-emerald-200">
                {formatCurrency(settleTarget.totalAmount)}
              </p>
            </div>

            <p className="mt-4 text-xs font-bold uppercase tracking-widest text-slate-500 dark:text-slate-400">
              Payment type
            </p>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
              {manualPaymentMethods.map((method) => (
                <button
                  key={method}
                  type="button"
                  onClick={() => {
                    setSettleMethod(method);
                    setSettleError("");
                  }}
                  className={`min-h-11 rounded-xl border px-3 py-2 text-sm font-bold transition ${
                    settleMethod === method
                      ? "border-emerald-500 bg-emerald-600 text-white"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700/60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                  }`}
                >
                  <span className="mr-1 text-[10px] opacity-60">
                    {manualPaymentMethods.indexOf(method) + 1}
                  </span>
                  {paymentMethodLabel(method)}
                </button>
              ))}
            </div>
            <p className="mt-2 text-[11px] text-slate-400">
              Arrows / 1-9 to choose &middot; Enter to settle &amp; print &middot; Esc to skip
            </p>

            {settleMethod === "CASH" && (
              <div className="mt-3">
                <CashChangeCalculator
                  compact
                  totalAmount={settleTarget.totalAmount}
                  received={settleCash}
                  onReceivedChange={setSettleCash}
                  changeDue={Math.max(
                    Number(settleCash || 0) - Number(settleTarget.totalAmount || 0),
                    0
                  )}
                  inputProps={getTouchInputProps("number")}
                />
              </div>
            )}

            {settleMethod === "CARD" && (
              <label className="mt-3 block text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Card last 4 digits <span className="font-semibold normal-case">(optional)</span>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={4}
                  autoFocus
                  value={settleCardLast4}
                  onChange={(e) => setSettleCardLast4(e.target.value.replace(/\D/g, "").slice(0, 4))}
                  placeholder="e.g. 4242"
                  className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold tracking-[0.3em] text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </label>
            )}

            {settleError && (
              <p role="alert" className="mt-3 text-sm font-semibold text-rose-600 dark:text-rose-300">
                {settleError}
              </p>
            )}

            <div className="mt-5 flex gap-2">
              <button
                type="button"
                onClick={closeSettleModal}
                disabled={settling}
                className="min-h-11 flex-1 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-100 dark:hover:bg-slate-700/60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
              >
                Skip
              </button>
              <button
                type="button"
                onClick={confirmSettlement}
                disabled={settling || !settleMethod}
                className="inline-flex min-h-11 flex-[2] items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-black text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <FaPrint />
                {settling ? "Settling..." : "Settle & Print"}
              </button>
            </div>
          </div>
        </div>
      )}

      {voidTarget && (
        <div
          className="fixed inset-0 z-[90] flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-sm sm:items-center sm:p-4"
          onClick={closeVoidModal}
        >
          <div
            className="w-full max-w-md rounded-t-2xl bg-white p-5 shadow-2xl dark:bg-slate-900 sm:rounded-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-amber-100 text-lg text-amber-700 dark:bg-amber-900/40 dark:text-amber-200">
                <FaTimes />
              </div>
              <div className="min-w-0">
                <h2 className="text-lg font-black text-slate-900 dark:text-white">
                  Request Void for Bill #{voidTarget.billNo}
                </h2>
                <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                  Amount Rs. {Number(voidTarget.totalAmount || 0).toFixed(2)}. This request will be
                  sent to admin for approval. Once approved, it stays void and cannot be edited. Create a fresh bill separately.
                </p>
              </div>
            </div>

            <label className="mt-4 block text-xs font-bold uppercase tracking-widest text-slate-500 dark:text-slate-400">
              Reason <span className="text-rose-600">*</span>
            </label>

            <div className="mt-2 flex flex-wrap gap-2">
              {[
                "Wrong item count",
                "Wrong amount",
                "Wrong payment method",
                "Customer changed order",
              ].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    setVoidReason(preset);
                    setVoidError("");
                  }}
                  className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                    voidReason === preset
                      ? "border-amber-400 bg-amber-100 text-amber-800 dark:border-amber-700 dark:bg-amber-900/40 dark:text-amber-200"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-700/60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300"
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>

            <textarea
              rows={3}
              maxLength={300}
              autoFocus
              value={voidReason}
              onChange={(e) => {
                setVoidReason(e.target.value);
                setVoidError("");
              }}
              placeholder="Why is this bill being voided?"
              className="mt-3 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-200 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
            />

            {voidError && (
              <p className="mt-2 text-xs font-semibold text-rose-600">{voidError}</p>
            )}

            <div className="mt-5 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={closeVoidModal}
                disabled={voiding}
                className="inline-flex min-h-12 items-center justify-center rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-bold text-slate-700 transition hover:bg-slate-100 dark:hover:bg-slate-700/60 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmVoidBill}
                disabled={voiding}
                className="inline-flex min-h-12 items-center justify-center rounded-xl bg-amber-600 px-4 py-3 text-sm font-bold text-white transition hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {voiding ? "Sending..." : "Send Request"}
              </button>
            </div>
          </div>
        </div>
      )}

      {successBill && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/55 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 text-center shadow-2xl dark:bg-slate-900">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-100 text-2xl text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-200">
              <FaCheck />
            </div>
            <h2 className="mt-4 text-xl font-black text-slate-900 dark:text-white">
              Bill Generated Successfully
            </h2>
            <p className="mt-2 text-sm font-semibold text-slate-500 dark:text-slate-400">
              {successBill.billNo || "New bill"} has been added to Payment History.
            </p>
            <button
              type="button"
              onClick={() => {
                setSuccessBill(null);
                setTab("HISTORY");
              }}
              className="mt-5 inline-flex min-h-12 w-full items-center justify-center rounded-xl bg-emerald-600 px-4 py-3 text-sm font-bold text-white transition hover:bg-emerald-700"
            >
              Go to History
            </button>
          </div>
        </div>
      )}

      {showManualFinalize && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-sm">
          <div className="absolute inset-0" onClick={() => setShowManualFinalize(false)} />
          <div className="relative z-10 max-h-[96vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white p-4 shadow-2xl dark:bg-slate-950">
            <div className="mb-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <h3 className="text-base font-black text-slate-900 dark:text-white">Finalize Billing</h3>
                <span className="rounded-lg bg-slate-100 px-2 py-1 text-xs font-bold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  {manualBill.items.length} items
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="rounded-lg bg-emerald-50 px-3 py-1 text-base font-black text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300">
                  {formatCurrency(manualTotals.totalAmount)}
                </span>
                <button
                  type="button"
                  onClick={() => setShowManualFinalize(false)}
                  className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                  aria-label="Close"
                >
                  <FaTimes />
                </button>
              </div>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <p className="mb-1.5 text-[11px] font-black uppercase tracking-[0.14em] text-slate-500">Customer</p>
                <div className="grid gap-2">
                  <select
                    value={manualBill.orderType}
                    onChange={(e) => updateManualBill("orderType", e.target.value)}
                    className="min-h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  >
                    <option value="TAKEAWAY">Takeaway</option>
                    <option value="ONLINE">Online</option>
                    <option value="PACKAGING">Packaging</option>
                    <option value="OTHER">Other</option>
                  </select>
                  <input
                    id="mfin-phone"
                    type="text"
                    placeholder="Customer phone"
                    value={manualBill.customerPhone}
                    onChange={(e) => updateManualBill("customerPhone", e.target.value)}
                    className="min-h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    {...getTouchInputProps("number")}
                  />
                  <input
                    type="email"
                    placeholder="Customer email"
                    value={manualBill.customerEmail}
                    onChange={(e) => updateManualBill("customerEmail", e.target.value)}
                    className="min-h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    {...getTouchInputProps("email")}
                  />
                </div>

                <p className="mb-1.5 text-[11px] font-black uppercase tracking-[0.14em] text-slate-500 mt-4">Complimentary</p>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                  {[
                    ["NONE", "None"],
                    ["FULL_ORDER", "Full order free"],
                    ["ITEMS", "Selected items free"],
                  ].map(([value, label]) => (
                    <label key={value} className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
                      <input
                        id={value === "NONE" ? "mfin-comp" : undefined}
                        type="radio"
                        checked={manualBill.complimentaryType === value}
                        onChange={() => handleManualComplimentaryTypeChange(value)}
                      />
                      {label}
                    </label>
                  ))}
                </div>
                {manualBill.complimentaryType === "ITEMS" && (
                  <div className="mt-2 max-h-28 space-y-1 overflow-y-auto rounded-lg bg-slate-50 p-2 dark:bg-slate-900">
                    {manualBill.items.map((item) => (
                      <label key={`mfin-${item.menuItem}`} className="flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={manualBill.complimentaryItems.includes(item.menuItem)}
                          onChange={() => toggleManualComplimentaryItem(item.menuItem)}
                        />
                        {item.name}
                      </label>
                    ))}
                  </div>
                )}
                {manualBill.complimentaryType !== "NONE" && (
                  <input
                    value={manualBill.complimentaryNote}
                    maxLength={300}
                    onChange={(e) => updateManualBill("complimentaryNote", e.target.value)}
                    placeholder="Reason / note"
                    className="mt-2 min-h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                )}
              </div>

              <div>
                <p className="mb-1.5 text-[11px] font-black uppercase tracking-[0.14em] text-slate-500">Advanced Bill Options</p>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    ["cgstRate", "CGST %"],
                    ["sgstRate", "SGST %"],
                  ].map(([field, label]) => (
                    <label key={field} className="text-[11px] font-bold text-slate-500">
                      {label}
                      <input type="number" min="0" step="0.01" value={manualBill[field]}
                        onChange={(e) => updateManualBill(field, e.target.value)}
                        className="mt-0.5 min-h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100" {...getTouchInputProps("number")} />
                    </label>
                  ))}
                  <label className="col-span-2 text-[11px] font-bold text-slate-500">
                    Discount
                    <div className="mt-0.5 flex gap-2">
                      <input type="number" min="0" step="0.01" value={manualBill.discount}
                        onChange={(e) => updateManualBill("discount", e.target.value)}
                        className="min-h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                        {...getTouchInputProps("number")} />
                      <select value={manualBill.discountType} onChange={(e) => updateManualBill("discountType", e.target.value)}
                        className="min-h-9 w-20 rounded-lg border border-slate-200 bg-white px-2 text-sm font-semibold text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
                        <option value="AMOUNT">₹</option>
                        <option value="PERCENT">%</option>
                      </select>
                    </div>
                  </label>
                  <label className="text-[11px] font-bold text-slate-500">
                    Service charge
                    <input type="number" min="0" step="0.01" value={manualBill.serviceCharge}
                      onChange={(e) => updateManualBill("serviceCharge", e.target.value)}
                      className="mt-0.5 min-h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100" {...getTouchInputProps("number")} />
                  </label>
                  <label className="text-[11px] font-bold text-slate-500">
                    Packaging
                    <input id="mfin-pack" type="number" min="0" step="0.01" value={manualBill.packagingCharge}
                      onChange={(e) => updateManualBill("packagingCharge", e.target.value)}
                      className="mt-0.5 min-h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100" {...getTouchInputProps("number")} />
                  </label>
                  <label className="col-span-2 text-[11px] font-bold text-slate-500">
                    Extra charge
                    <input type="number" min="0" step="0.01" value={manualBill.extraCharge}
                      onChange={(e) => updateManualBill("extraCharge", e.target.value)}
                      className="mt-0.5 min-h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100" {...getTouchInputProps("number")} />
                  </label>
                  {sanitizeNumber(manualBill.extraCharge) > 0 && (
                    <input
                      value={manualBill.extraChargeReason}
                      onChange={(e) => updateManualBill("extraChargeReason", e.target.value)}
                      placeholder="Extra charge reason"
                      className="col-span-2 min-h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    />
                  )}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={submitManualBill}
              disabled={creatingManualBill}
              className="mt-4 min-h-11 w-full rounded-xl bg-emerald-600 text-sm font-black text-white hover:bg-emerald-700 disabled:opacity-60"
            >
              {creatingManualBill ? "Working..." : "Finalize Billing & Print"}
            </button>
          </div>
        </div>
      )}

      {showManualAdvanced && (
        <div className="fixed inset-0 z-[85] flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <div className="absolute inset-0" onClick={() => setShowManualAdvanced(false)} />
          <div className="relative z-10 w-full max-w-lg rounded-t-3xl bg-white shadow-2xl dark:bg-slate-950 sm:rounded-3xl">
            <div className="flex items-start justify-between gap-3 border-b border-emerald-100 px-4 py-4 dark:border-emerald-900/50 sm:px-6">
              <div>
                <h3 className="text-lg font-black text-slate-900 dark:text-white">Advanced Bill Options</h3>
                <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                  GST, discount, service, packaging, and extra charge.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowManualAdvanced(false)}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-600 transition hover:bg-slate-200 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <FaTimes />
              </button>
            </div>
            <div className="max-h-[75vh] overflow-y-auto px-4 py-4 sm:px-6 sm:py-5">
                      <div className="grid grid-cols-2 gap-2">
                        {[
                          ["cgstRate", "CGST %"],
                          ["sgstRate", "SGST %"],
                          ["serviceCharge", "Service"],
                          ["packagingCharge", "Packaging"],
                          ["extraCharge", "Extra Charge"],
                        ].map(([field, label]) => (
                          <label key={field} className="text-xs font-bold text-slate-500">
                            {label}
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              value={manualBill[field]}
                              onChange={(e) => updateManualBill(field, e.target.value)}
                              className="mt-1 min-h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                              {...getTouchInputProps("number")}
                            />
                          </label>
                        ))}
                      </div>
                      <div className="mt-3 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-950">
                        <div className="flex items-center justify-between gap-3">
                          <label className="text-xs font-bold text-slate-500">
                            Discount
                          </label>
                          <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-900">
                            {DISCOUNT_TYPE_OPTIONS.map((option) => (
                              <button
                                key={`manual-${option.value}`}
                                type="button"
                                onClick={() => updateManualBill("discountType", option.value)}
                                className={`min-h-8 rounded-md px-3 text-xs font-bold ${
                                  manualBill.discountType === option.value
                                    ? "bg-emerald-600 text-white"
                                    : "text-slate-600 dark:text-slate-300"
                                }`}
                              >
                                {option.label}
                              </button>
                            ))}
                          </div>
                        </div>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={manualBill.discount}
                          onChange={(e) => updateManualBill("discount", e.target.value)}
                          className="mt-2 min-h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                          placeholder={manualBill.discountType === "PERCENT" ? "Enter % discount" : "Enter amount discount"}
                          {...getTouchInputProps("number")}
                        />
                      </div>
                      <label className="mt-3 flex min-h-11 items-center justify-between gap-3 rounded-xl bg-white px-3 text-sm font-bold text-slate-700 dark:bg-slate-950 dark:text-slate-200">
                        <span>Show service charge on bill</span>
                        <input
                          type="checkbox"
                          checked={Boolean(manualBill.showServiceCharge)}
                          onChange={(e) =>
                            updateManualBill("showServiceCharge", e.target.checked)
                          }
                          className="h-5 w-5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                        />
                      </label>
                      <label className="mt-3 flex min-h-11 items-center justify-between gap-3 rounded-xl bg-white px-3 text-sm font-bold text-slate-700 dark:bg-slate-950 dark:text-slate-200">
                        <span>Show packaging charge on bill</span>
                        <input
                          type="checkbox"
                          checked={Boolean(manualBill.showPackagingCharge)}
                          onChange={(e) =>
                            updateManualBill("showPackagingCharge", e.target.checked)
                          }
                          className="h-5 w-5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                        />
                      </label>
                      <label className="mt-3 block text-xs font-bold text-slate-500">
                        Extra Charge Reason
                        <textarea
                          rows="2"
                          value={manualBill.extraChargeReason}
                          onChange={(e) =>
                            updateManualBill("extraChargeReason", e.target.value)
                          }
                          placeholder="Example: late-night packing, rush delivery, special handling..."
                          className="mt-1 w-full resize-none rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                          {...getTouchInputProps("text")}
                        />
                      </label>
            </div>
            <div className="border-t border-slate-100 px-4 py-3 dark:border-slate-800 sm:px-6">
              <button
                type="button"
                onClick={() => setShowManualAdvanced(false)}
                className="min-h-11 w-full rounded-xl bg-emerald-600 px-4 text-sm font-black text-white transition hover:bg-emerald-700"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {showManualComplimentary && (
        <div className="fixed inset-0 z-[85] flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <div
            className="absolute inset-0"
            onClick={() => setShowManualComplimentary(false)}
          />
          <div className="relative z-10 w-full max-w-2xl rounded-t-3xl bg-white shadow-2xl dark:bg-slate-950 sm:rounded-3xl">
            <div className="flex items-start justify-between gap-3 border-b border-emerald-100 px-4 py-4 dark:border-emerald-900/50 sm:px-6">
              <div>
                <h3 className="text-lg font-black text-slate-900 dark:text-white">
                  Complimentary
                </h3>
                <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                  Apply free dishes or make the full bill complimentary before generating.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowManualComplimentary(false)}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-600 transition hover:bg-slate-200 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <FaTimes />
              </button>
            </div>

            <div className="max-h-[80vh] overflow-y-auto px-4 py-4 sm:px-6 sm:py-5">
              <div className="grid gap-2 sm:grid-cols-3">
                {[
                  ["NONE", "None"],
                  ["ITEMS", "Dish"],
                  ["FULL_ORDER", "Full Order"],
                ].map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => handleManualComplimentaryTypeChange(value)}
                    className={`min-h-11 rounded-xl border px-3 py-2 text-sm font-bold transition ${
                      manualBill.complimentaryType === value
                        ? "border-emerald-500 bg-emerald-600 text-white"
                        : "border-slate-200 bg-slate-50 text-slate-700 hover:border-emerald-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {manualBill.complimentaryType === "ITEMS" && (
                <div className="mt-4 space-y-2">
                  {manualBill.items.length === 0 && (
                    <p className="rounded-xl bg-slate-50 px-3 py-3 text-sm font-semibold text-slate-500 dark:bg-slate-900">
                      Select menu items first.
                    </p>
                  )}

                  {manualBill.items.map((item, index) => {
                    const isSelected = manualBill.complimentaryItems.includes(item.menuItem);

                    return (
                      <button
                        key={`${item.menuItem}-manual-complimentary`}
                        type="button"
                        ref={(node) => {
                          complimentaryItemRefs.current[item.menuItem] = node;
                        }}
                        onClick={() => toggleManualComplimentaryItem(item.menuItem)}
                        onKeyDown={(event) =>
                          handleManualComplimentaryItemKeyDown(
                            event,
                            item.menuItem,
                            index
                          )
                        }
                        role="checkbox"
                        aria-checked={isSelected}
                        className={`flex min-h-12 w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm font-semibold transition ${
                          isSelected
                            ? "bg-emerald-50 text-emerald-900 ring-1 ring-emerald-300 dark:bg-emerald-950/30 dark:text-emerald-100 dark:ring-emerald-800"
                            : "bg-slate-50 text-slate-700 hover:bg-emerald-50 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-emerald-950/20"
                        }`}
                      >
                        <span className="min-w-0">
                          <span className="block break-words leading-snug">{item.name}</span>
                          <span className="text-xs font-medium text-slate-400">
                            Qty {item.quantity} | {formatCurrency(getOrderItemAmount(item))}
                          </span>
                        </span>
                        <span
                          className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border text-[11px] font-black ${
                            isSelected
                              ? "border-emerald-600 bg-emerald-600 text-white"
                              : "border-slate-300 bg-white text-transparent dark:border-slate-600 dark:bg-slate-950"
                          }`}
                        >
                          <FaCheck />
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {manualBill.complimentaryType !== "NONE" && (
                <div className="mt-4 space-y-3">
                  <p className="rounded-xl bg-emerald-50 px-3 py-2 text-sm font-bold text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-200">
                    Complimentary amount: {formatCurrency(manualTotals.complimentaryAmount)}
                  </p>
                  <textarea
                    rows="3"
                    maxLength="300"
                    value={manualBill.complimentaryNote}
                    onChange={(e) => updateManualBill("complimentaryNote", e.target.value)}
                    placeholder="Complimentary reason"
                    className="w-full resize-none rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    {...getTouchInputProps("text")}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* Picks the table-billing screen for ACCOUNTANT_BILLING restaurants. */
export default function AccountantOrderBilling() {
  const [restaurantType, setRestaurantType] = useState(() => {
    try {
      const user = JSON.parse(localStorage.getItem("user") || "{}");
      return String(
        user?.restaurant?.restaurantType || user?.restaurantType || ""
      ).toUpperCase();
    } catch {
      return "";
    }
  });
  const [checked, setChecked] = useState(false);
  const [testMode, setTestMode] = useState(false);

  useEffect(() => {
    getBillingSettings()
      .then((s) => {
        if (s?.restaurant?.restaurantType) {
          setRestaurantType(String(s.restaurant.restaurantType).toUpperCase());
        }
        setTestMode(s?.restaurant?.testMode === true);
      })
      .catch(() => {})
      .finally(() => setChecked(true));
  }, []);

  if (!checked && !restaurantType) return null;
  return (
    <>
      {testMode && (
        <div className="sticky top-0 z-30 bg-red-600 px-4 py-2 text-center text-sm font-bold tracking-wide text-white">
          TEST MODE ON — bills and KOTs are practice only and are not counted
        </div>
      )}
      {restaurantType === "ACCOUNTANT_BILLING" ? (
        <AccountantTableBilling />
      ) : (
        <ClassicAccountantOrderBilling />
      )}
    </>
  );
}
