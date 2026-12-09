// Copied from Backend/controllers/billing.Controller.js so offline bills total and
// print exactly like online ones. Change both together.

const clean = (value) => String(value ?? "").replace(/[\x00-\x1f\x7f]/g, " ").trim();

// Validate the entire request before changing any order lines.
const planItemCancellations = (items, changes) => {
  if (!Array.isArray(changes) || !changes.length) throw new Error("No changes to save");
  const seen = new Set();
  return changes.map((change) => {
    const id = String(change.itemId || "");
    if (seen.has(id)) throw new Error("An item can only be changed once per request");
    seen.add(id);
    const item = items.find((entry) => String(entry._id) === id);
    if (!item || item.status === "CANCELLED") throw new Error("Item not found on this table");
    const quantity = change.quantity;
    if (!Number.isInteger(quantity) || quantity < 0 || quantity >= item.quantity) {
      throw new Error("Enter a lower whole-number quantity. Use Add Item to add more.");
    }
    const reason = typeof change.reason === "string" ? clean(change.reason) : "";
    if (!reason || reason.length > 500) throw new Error("A cancellation reason of 1–500 characters is required");
    if (change.previousQuantity !== item.quantity) throw new Error("Item quantity changed. Refresh the table and try again.");
    return { item, quantity, cancelledQuantity: item.quantity - quantity, reason };
  });
};

const cancellationReceipt = ({ restaurantName, table, orderNo, event, isTest = false }) => {
  const wrap = (value) => clean(value).match(/.{1,32}/g) || [""];
  const time = new Date(event.cancelledAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
  return [
    ...(isTest ? ["*** TEST KOT ***"] : []),
    "*** CANCELLATION KOT ***", ...wrap(restaurantName),
    ...wrap(`Table: ${table} / Order: ${orderNo}`), ...wrap(`Cancellation: ${event._id}`),
    `Time: ${time} IST`, ...wrap(`By: ${event.cancelledByName}`),
    "--------------------------------", "CANCEL THESE QUANTITIES ONLY",
    ...event.items.flatMap((item) => [
      ...wrap(`${item.quantity} x ${item.name}`),
      ...wrap(`Reason: ${item.reason}`),
    ]), "--------------------------------", "DO NOT PREPARE CANCELLED ITEMS",
  ].join("\n") + "\n".repeat(9) + "\x1d\x56\x00";
};

const BILL_TIMEZONE = "Asia/Kolkata";

const asMoney = (value) => Number(value || 0).toFixed(2);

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

const ESC_POS_NORMAL_SIZE = "\x1D\x21\x00";

const ESC_POS_FULL_CUT = "\x1D\x56\x00";

const ESC_POS_FEED_AND_FULL_CUT = "\x1D\x56\x42\x00";

const ESC_POS_CUT_BUNDLE = `${ESC_POS_FEED_AND_FULL_CUT}${ESC_POS_FULL_CUT}`;

const appendThermalFeed = (text, extraLines = 9, options = {}) =>
  `${String(text || "").replace(/\s+$/, "")}${"\n".repeat(Math.max(extraLines, 5))}${options.cut ? ESC_POS_CUT_BUNDLE : ""}\f`;

const getKotCopyCount = (value, fallback = 1) => {
  const count = Math.floor(Number(value));
  return Number.isFinite(count) ? Math.min(Math.max(count, 1), 10) : fallback;
};

const kotCopyHeader = (copyNumber, copyCount, width = 32) =>
  `${receiptCenter(`COPY ${copyNumber} OF ${copyCount}`, width)}\n${receiptLine(width)}\n`;

const kotCopySeparator = (width = 32) =>
  `\n\n\n\n${ESC_POS_CUT_BUNDLE}\f`;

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

const repeatBillReceiptText = (receiptText, restaurant) => {
  const count = getKotCopyCount(getBillingTemplate(restaurant).billCopyCount);
  return count <= 1 ? receiptText : String(receiptText).repeat(count);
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

export {
  calculateManualBillTotals,
  buildBillReceiptText,
  buildManualKotReceiptText,
  buildSettlementReceiptText,
  repeatBillReceiptText,
  repeatKotReceiptText,
  getKotCopyCount,
  getBillingTemplate,
  buildTableBillFields,
  planItemCancellations,
  cancellationReceipt,
};
