// Table billing without internet. Same inputs and outputs as the server calls.
import * as billingApi from "./billing.service";
import { scopedUser } from "./billingScope";
import {
  buildBillReceiptText,
  buildManualKotReceiptText,
  buildSettlementReceiptText,
  buildTableBillFields,
  cancellationReceipt,
  getBillingTemplate,
  getKotCopyCount,
  planItemCancellations,
  repeatBillReceiptText,
  repeatKotReceiptText,
} from "./offlineReceipts";
import * as store from "./offlineBilling.service";

const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (n) =>
    n.toString(16).padStart(2, "0")
  ).join("");

const printJob = (receiptText) => ({
  _id: `offline-${newId()}`,
  receiptText,
  printerName: "",
  status: "LOCAL",
});

const openKey = (tableId) => `open:${store.restaurantId()}:${tableId}`;
const rememberOpen = (tableId, bill) =>
  store.writeMeta(openKey(tableId), bill).catch(console.error);

const findSession = async (tableId) =>
  (await store.getPendingBills()).find(
    (record) =>
      record.kind === "table" &&
      record.tableId === tableId &&
      record.bill.paymentStatus === "PENDING"
  );

// Server when it is reachable and nothing is waiting to upload; this device otherwise.
const route = async (tableId, online, offline) => {
  if (navigator.onLine) await store.syncPendingBills();
  const waiting = (await store.getPendingBills()).some((record) => !record.error);
  if (navigator.onLine && !waiting && !(await findSession(tableId))) {
    try {
      return await online();
    } catch (error) {
      if (!store.noNetwork(error)) throw error;
    }
  }
  return offline();
};

/* ---------- reading ---------- */

export const cacheOpenTables = async (board) => {
  await Promise.all(
    board.map(async (table) => {
      const bill = table.openBill ? await billingApi.getTableOpenBill(table._id) : null;
      await rememberOpen(table._id, bill);
    })
  );
};

export const getTableBoard = async () => {
  const key = `board:${store.restaurantId()}`;
  let board;
  try {
    board = await billingApi.getTableBoard();
    await store.writeMeta(key, board);
    cacheOpenTables(board).catch(console.error);
  } catch (error) {
    board = store.noNetwork(error) ? await store.readMeta(key) : undefined;
    if (!board) throw error;
  }

  const sessions = (await store.getPendingBills()).filter((record) => record.kind === "table");
  return board.map((table) => {
    // The last session of a table is its current state.
    const last = sessions.filter((record) => record.tableId === table._id).pop();
    if (!last) return table;
    const { bill } = last;
    const open = bill.paymentStatus === "PENDING";
    return {
      ...table,
      status: open ? "occupied" : "available",
      openBill: open
        ? { _id: bill._id, billNo: bill.billNo, totalAmount: bill.totalAmount }
        : null,
    };
  });
};

const localOpenBill = async (tableId) => {
  const session = await findSession(tableId);
  if (session) return session.bill;
  // A session closed here but not yet uploaded: the cached server bill is stale.
  const closed = (await store.getPendingBills()).some(
    (record) => record.kind === "table" && record.tableId === tableId
  );
  if (closed) return null;
  const cached = await store.readMeta(openKey(tableId));
  if (cached !== undefined) return cached;
  const board = await store.readMeta(`board:${store.restaurantId()}`);
  if (board?.find((table) => table._id === tableId)?.openBill) {
    throw new Error("This table's order was not saved on this device before the internet dropped");
  }
  return null;
};

export const getTableOpenBill = async (tableId) => {
  if (!(await findSession(tableId))) {
    try {
      const bill = await billingApi.getTableOpenBill(tableId);
      await rememberOpen(tableId, bill);
      return bill;
    } catch (error) {
      if (!store.noNetwork(error)) throw error;
    }
  }
  return localOpenBill(tableId);
};

/* ---------- writing on this device ---------- */

// GST and totals are worked out the same way the server does it.
const retotal = (bill, charges) => {
  const order = {
    ...bill.order,
    items: bill.order.items.map((item) => ({
      ...item,
      menuItem: item.menuItem?._id || item.menuItem,
    })),
  };
  const template = getBillingTemplate(bill.restaurant);
  return {
    ...bill,
    ...buildTableBillFields({ order, body: charges, bill, template }),
  };
};

const requireOffline = async () => {
  const data = await store.getOfflineData();
  if (!data) throw new Error("No internet, and the menu is not saved on this device yet");
  if (data.restaurant.testMode) throw new Error("Offline billing is not available in test mode");
  if (Date.now() - data.savedAt > store.OFFLINE_LIMIT_DAYS * 24 * 60 * 60 * 1000) {
    throw new Error(`Offline for more than ${store.OFFLINE_LIMIT_DAYS} days. Connect to the internet.`);
  }
  return data;
};

// Existing local session, or a new one that continues a server bill.
const sessionFor = async (tableId) => {
  const session = await findSession(tableId);
  if (session) return session;
  const bill = await localOpenBill(tableId);
  if (!bill) return null;
  return {
    offlineId: crypto.randomUUID(),
    kind: "table",
    tableId,
    serverBillId: bill._id,
    billNo: bill.billNo,
    createdAt: new Date().toISOString(),
    restaurantId: store.restaurantId(),
    cancellations: [],
    charges: {},
    bill: { ...bill, offline: true },
  };
};

const sendKot = async (tableId, { items, ...charges }) => {
  const { restaurant, menu } = await requireOffline();
  const board = await store.readMeta(`board:${store.restaurantId()}`);
  const table = board?.find((entry) => entry._id === tableId);
  if (!table) throw new Error("This table is not saved on this device");

  const now = new Date().toISOString();
  let session = await sessionFor(tableId);
  const kot = await store.nextKot();
  const lines = items.map(({ menuItem, quantity, customization }) => {
    const found = menu.find((entry) => entry._id === menuItem);
    if (!found) throw new Error("A selected item is not in the saved menu");
    return {
      _id: newId(),
      menuItem: { _id: menuItem, name: found.name, price: found.price },
      name: found.name,
      quantity,
      customization,
      price: Number(found.price || 0),
      gstFree: found.gstFree === true,
      status: "SERVED",
      isAdditional: Boolean(session),
      addedAt: now,
    };
  });

  const apply = (record) => {
    const order = { ...record.bill.order, items: [...record.bill.order.items, ...lines] };
    return {
      ...record,
      charges,
      error: undefined,
      kots: [...(record.kots || []), kot],
      bill: { ...retotal({ ...record.bill, order }, charges), billPrintedAt: null },
    };
  };

  if (session) {
    session = apply(session);
    await store.putRecord(session);
  } else {
    session = await store.saveOfflineBill(({ billNo, createdAt }) => {
      const id = crypto.randomUUID();
      return apply({
        offlineId: id,
        kind: "table",
        tableId,
        serverBillId: null,
        cancellations: [],
        bill: {
          _id: id,
          offline: true,
          billNo,
          restaurant,
          createdAt,
          generatedAt: createdAt,
          paymentStatus: "PENDING",
          order: {
            _id: id,
            orderType: "DINE_IN",
            createdAt,
            table: { _id: tableId, tableNumber: table.tableNumber },
            items: [],
          },
        },
      });
    });
  }

  const text = buildManualKotReceiptText({
    order: { orderType: `DINE-IN T${table.tableNumber}`, createdAt: now, items: lines },
    restaurant,
    dailyKotNumber: kot.number,
  });
  const copies = getKotCopyCount(getBillingTemplate(restaurant).kotCopyCount);
  return { ...session.bill, kotPrintJob: printJob(repeatKotReceiptText(text, copies)) };
};

const cancelItems = async (tableId, changes) => {
  const { restaurant } = await requireOffline();
  const session = await sessionFor(tableId);
  if (!session) throw new Error("No running order for this table");
  const order = structuredClone(session.bill.order);
  const planned = planItemCancellations(order.items, changes);
  const now = new Date().toISOString();
  const user = scopedUser();
  const tableNumber = String(order.table?.tableNumber || "");
  const event = {
    _id: newId(),
    tableNumber,
    cancelledBy: user.id || user._id,
    cancelledByName: user.name || "Accountant",
    cancelledAt: now,
    items: planned.map(({ item, cancelledQuantity, reason }) => ({
      itemId: item._id,
      menuItem: item.menuItem?._id || item.menuItem,
      name: item.menuItem?.name || item.name || "Item",
      quantity: cancelledQuantity,
      price: item.price,
      reason,
    })),
  };
  event.receiptText = cancellationReceipt({
    restaurantName: restaurant.name,
    table: tableNumber,
    orderNo: order.orderNo || session.billNo,
    event,
  });
  for (const { item, quantity, reason } of planned) {
    if (quantity === 0) {
      item.status = "CANCELLED";
      item.cancelledAt = now;
      item.cancellationReason = reason;
    } else item.quantity = quantity;
  }

  const closed = order.items.every((item) => item.status === "CANCELLED");
  let bill = { ...session.bill, order, billPrintedAt: null };
  bill = closed ? { ...bill, paymentStatus: "VOID" } : retotal(bill, {});
  await store.putRecord({
    ...session,
    error: undefined,
    cancellations: [...session.cancellations, event],
    bill,
  });
  const cancellationKotPrintJob = printJob(event.receiptText);
  return closed ? { closed: true, cancellationKotPrintJob } : { ...bill, cancellationKotPrintJob };
};

const finalBill = async (tableId, charges) => {
  await requireOffline();
  const session = await sessionFor(tableId);
  if (!session) throw new Error("No running order for this table. Send a KOT first.");
  const bill = { ...retotal(session.bill, charges), billPrintedAt: new Date().toISOString() };
  await store.putRecord({ ...session, charges, error: undefined, bill });
  return {
    ...bill,
    printJob: printJob(repeatBillReceiptText(buildBillReceiptText(bill), bill.restaurant)),
  };
};

const settle = async (tableId, { paymentMethod, cashReceived = 0, cardLast4 = "", ...charges }) => {
  await requireOffline();
  const session = await sessionFor(tableId);
  if (!session) throw new Error("No open bill for this table");
  if (!session.bill.billPrintedAt) throw new Error("Generate the bill before settling");
  const bill = {
    ...retotal(session.bill, charges),
    paymentStatus: "PAID",
    paymentMethod,
    cardLast4: paymentMethod === "CARD" ? cardLast4 : "",
    paidAt: new Date().toISOString(),
  };
  await store.putRecord({ ...session, charges, error: undefined, bill });
  const printSlip = getBillingTemplate(bill.restaurant).printSettlementSlip !== false;
  return {
    ...bill,
    settlementPrintJob: printSlip
      ? printJob(buildSettlementReceiptText(bill, { cashReceived }))
      : null,
  };
};

/* ---------- calls used by the table screen ---------- */

export const generateTableBill = (tableId, payload) =>
  route(
    tableId,
    async () => {
      const result = await billingApi.generateTableBill(tableId, payload);
      const { kotPrintJob, ...bill } = result;
      await rememberOpen(tableId, bill);
      await store.noteBillNumber(bill.billNo);
      await store.noteKot(kotPrintJob?.payload?.dailyKotNumber, kotPrintJob?.payload?.kotDateKey);
      return result;
    },
    () => sendKot(tableId, payload)
  );

export const editTableOrderItems = (tableId, changes) =>
  route(
    tableId,
    async () => {
      const result = await billingApi.editTableOrderItems(tableId, changes);
      const { cancellationKotPrintJob: _job, ...bill } = result;
      await rememberOpen(tableId, bill.closed ? null : bill);
      return result;
    },
    () => cancelItems(tableId, changes)
  );

export const generateTableFinalBill = (tableId, payload) =>
  route(
    tableId,
    async () => {
      const result = await billingApi.generateTableFinalBill(tableId, payload);
      const { printJob: _job, ...bill } = result;
      await rememberOpen(tableId, bill);
      return result;
    },
    () => finalBill(tableId, payload)
  );

export const settleTableBill = (tableId, payload) =>
  route(
    tableId,
    async () => {
      const result = await billingApi.settleTableBill(tableId, payload);
      await rememberOpen(tableId, null);
      store.refreshOfflineData().catch(console.error);
      return result;
    },
    () => settle(tableId, payload)
  );
