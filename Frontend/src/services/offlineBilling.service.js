import * as billingApi from "./billing.service";
import { scopedUser } from "./billingScope";
import * as menuApi from "./menu.service";
import {
  buildBillReceiptText,
  buildManualKotReceiptText,
  buildSettlementReceiptText,
  calculateManualBillTotals,
  getBillingTemplate,
  getKotCopyCount,
  repeatBillReceiptText,
  repeatKotReceiptText,
} from "./offlineReceipts";
import { cacheOpenTables } from "./offlineTable.service";

export const OFFLINE_LIMIT_DAYS = 15;
export const OFFLINE_EVENT = "offline-bills-changed";

const DB_NAME = "offline-billing";

const openDb = () =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("bills", { keyPath: "offlineId" });
      request.result.createObjectStore("meta");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

// Runs one transaction; resolves with the result of the request `work` returns.
const run = async (stores, mode, work) => {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    const request = work(tx);
    tx.oncomplete = () => {
      db.close();
      resolve(request?.result);
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error);
    };
  });
};

const currentUser = () => {
  try {
    return scopedUser();
  } catch {
    return {};
  }
};
export const restaurantId = () => {
  const user = currentUser();
  return String(user?.restaurant?._id || user?.restaurant || user?.restaurantId || "");
};
const changed = () => window.dispatchEvent(new Event(OFFLINE_EVENT));

/* Menu and settings copy kept on this device. Call while online. */
export const refreshOfflineData = async () => {
  const id = restaurantId();
  if (!id) return;
  const [settings, menu] = await Promise.all([
    billingApi.getBillingSettings(),
    menuApi.getMenu(id),
  ]);
  await run("meta", "readwrite", (tx) =>
    tx.objectStore("meta").put(
      { restaurant: settings.restaurant, menu, savedAt: Date.now() },
      `data:${id}`
    )
  );
  // With nothing waiting to sync, the server's counter is the truth.
  if ((await getPendingBills()).length === 0 && settings.restaurant.nextBillNumber) {
    await writeMeta(`lastNo:${id}`, settings.restaurant.nextBillNumber - 1);
  }
  if (settings.restaurant.restaurantType === "ACCOUNTANT_BILLING") {
    const board = await billingApi.getTableBoard();
    await writeMeta(`board:${id}`, board);
    await cacheOpenTables(board);
  }
  await noteKot(settings.restaurant.lastKotNumber, settings.restaurant.kotDateKey);
  await writeMeta(`history:${id}`, await billingApi.getBillingHistory());
  // Ask the browser not to evict unsynced bills when disk space runs low.
  navigator.storage?.persist?.();
  changed();
};

export const getOfflineData = () =>
  run("meta", "readonly", (tx) => tx.objectStore("meta").get(`data:${restaurantId()}`));

export const getPendingBills = async () => {
  const all = await run("bills", "readonly", (tx) => tx.objectStore("bills").getAll());
  return all
    .filter((bill) => bill.restaurantId === restaurantId())
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
};

/* Numbers and stores the bill in one transaction, so two tabs cannot share a number. */
export const saveOfflineBill = async (build) => {
  let saved;
  await run(["bills", "meta"], "readwrite", (tx) => {
    const meta = tx.objectStore("meta");
    const key = `lastNo:${restaurantId()}`;
    const read = meta.get(key);
    read.onsuccess = () => {
      if (read.result === undefined) {
        tx.abort();
        return;
      }
      const next = read.result + 1;
      meta.put(next, key);
      const record = {
        billNo: String(next),
        createdAt: new Date().toISOString(),
        restaurantId: restaurantId(),
        cashierId: currentUser()?.id || currentUser()?._id || "",
      };
      saved = { ...record, ...build(record) };
      tx.objectStore("bills").add(saved);
    };
  });
  changed();
  return saved;
};

let syncing = null;

/* Uploads waiting bills one by one. A bill is removed only after the server has it. */
export const syncPendingBills = () => {
  if (syncing) return syncing;
  syncing = (async () => {
    for (const bill of await getPendingBills()) {
      try {
        if (bill.kind === "void") {
          await uploadVoid(bill);
          continue;
        }
        if (bill.kind === "table") {
          await uploadTable(bill);
          continue;
        }
        const { offlineId, billNo, createdAt, cashierId, payload } = bill;
        const result = await billingApi.syncOfflineBill({
          ...payload, offlineId, billNo, createdAt, cashierId,
        });
        // The cashier may have settled this bill while it was uploading.
        const latest = await getRecord(offlineId);
        if (latest && latest.payload.paymentMethod !== payload.paymentMethod) {
          await billingApi.settleManualBill(result._id, {
            paymentMethod: latest.payload.paymentMethod,
            cardLast4: latest.payload.cardLast4,
          });
        }
        await run(["bills", "meta"], "readwrite", (tx) => {
          tx.objectStore("meta").put(result._id, `synced:${offlineId}`);
          tx.objectStore("bills").delete(offlineId);
        });
      } catch (error) {
        // No response: stop and retry later.
        if (!error.response) break;
        if (error.response.status === 401) {
          await run("bills", "readwrite", (tx) =>
            tx.objectStore("bills").put({ ...bill, error: "Log out and log in again to sync" })
          );
          break;
        }
        await run("bills", "readwrite", (tx) =>
          tx.objectStore("bills").put({
            ...bill,
            error: error.response.data?.message || "Server rejected this bill",
          })
        );
      }
    }
    changed();
  })().finally(() => {
    syncing = null;
  });
  return syncing;
};

/* =========================================================
   Calls used by the billing screen. Same inputs and outputs as the
   server ones; they fall back to this device when there is no internet.
========================================================= */
export const noNetwork = (error) => !navigator.onLine || !error.response;
const getRecord = (id) =>
  run("bills", "readonly", (tx) => tx.objectStore("bills").get(id));
export const readMeta = (key) => run("meta", "readonly", (tx) => tx.objectStore("meta").get(key));
export const writeMeta = (key, value) =>
  run("meta", "readwrite", (tx) => tx.objectStore("meta").put(value, key));

// Server first; keep the answer, and return it when the server cannot be reached.
const cached = async (name, load) => {
  const key = `${name}:${restaurantId()}`;
  try {
    const result = await load();
    await writeMeta(key, result).catch(console.error);
    return result;
  } catch (error) {
    const saved = noNetwork(error) ? await readMeta(key) : undefined;
    if (saved === undefined) throw error;
    return saved;
  }
};

export const getBillingSettings = () => cached("settings", billingApi.getBillingSettings);
export const getMenu = (id) => cached("menu", () => menuApi.getMenu(id));
export const getBillingInbox = () => cached("inbox", billingApi.getBillingInbox);

export const getBillingHistory = async () => {
  const records = await getPendingBills();
  const waiting = records
    .map((record) => record.bill)
    .filter((bill) => bill?.paymentStatus === "PAID")
    .reverse();
  const voids = new Set(records.filter((r) => r.kind === "void").map((r) => r.billId));
  // Void requests not uploaded yet show as awaiting admin.
  const mark = (bills) =>
    bills.map((bill) =>
      voids.has(bill._id) ? { ...bill, voidRequest: { status: "PENDING" } } : bill
    );
  try {
    return mark([...waiting, ...(await cached("history", billingApi.getBillingHistory))]);
  } catch (error) {
    if (waiting.length) return mark(waiting);
    throw error;
  }
};

/* Reprint: from the server when possible, otherwise built from the saved bill. */
export const getBillPrintBundle = async (billId) => {
  const record = await getRecord(billId);
  if (!record) {
    try {
      const serverId = (await readMeta(`synced:${billId}`)) || billId;
      return await billingApi.getBillPrintBundle(serverId);
    } catch (error) {
      if (!noNetwork(error)) throw error;
    }
  }

  const saved =
    record?.bill ||
    (await readMeta(`history:${restaurantId()}`))?.find((bill) => bill._id === billId);
  if (!saved) throw new Error("This bill is not saved on this device");

  const data = await getOfflineData();
  const names = new Map((data?.menu || []).map((item) => [item._id, item.name]));
  const bill = {
    ...saved,
    restaurant: saved.restaurant?.name ? saved.restaurant : data?.restaurant,
    order: {
      ...saved.order,
      items: (saved.order?.items || []).map((item) => ({
        ...item,
        name: item.menuItem?.name || item.name || names.get(item.menuItem),
      })),
    },
  };
  const billPrintJob = printJob(`reprint-${billId}`, buildBillReceiptText(bill));
  return { bill, billPrintJob, printJobs: [billPrintJob] };
};

/* A void still needs admin approval; offline the request waits on this device. */
export const voidBill = async (billId, reason) => {
  const record = await getRecord(billId);
  const serverId = (await readMeta(`synced:${billId}`)) || billId;
  if (!record && navigator.onLine) {
    try {
      return await billingApi.voidBill(serverId, reason);
    } catch (error) {
      if (!noNetwork(error)) throw error;
    }
  }
  await putRecord({
    offlineId: `void-${billId}`,
    kind: "void",
    billId,
    reason,
    billNo: record?.billNo || "",
    createdAt: new Date().toISOString(),
    restaurantId: restaurantId(),
  });
  return { _id: billId, voidRequest: { status: "PENDING", reason } };
};

const uploadVoid = async (record) => {
  const serverId = (await readMeta(`synced:${record.billId}`)) || record.billId;
  try {
    await billingApi.voidBill(serverId, record.reason);
  } catch (error) {
    // 409: a request is already waiting for the admin.
    if (error.response?.status !== 409) throw error;
  }
  await run("bills", "readwrite", (tx) => tx.objectStore("bills").delete(record.offlineId));
};

/* Daily KOT numbers continue offline, using the same day as the server (IST). */
const today = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

export const noteKot = async (number, dateKey) => {
  if (!dateKey) return;
  const key = `kot:${restaurantId()}:${dateKey}`;
  const last = (await readMeta(key)) || 0;
  await writeMeta(key, Math.max(last, Number(number) || 0)).catch(console.error);
};

export const nextKot = async () => {
  const dateKey = today();
  const number = ((await readMeta(`kot:${restaurantId()}:${dateKey}`)) || 0) + 1;
  await noteKot(number, dateKey);
  return { number, dateKey };
};

const printJob = (id, receiptText) => ({ _id: id, receiptText, printerName: "", status: "LOCAL" });

const createOnDevice = async (input, offlineId) => {
  const data = await getOfflineData();
  if (!data) throw new Error("No internet, and the menu is not saved on this device yet");
  const { restaurant, menu, savedAt } = data;
  if (restaurant.testMode) throw new Error("Offline billing is not available in test mode");
  if (Date.now() - savedAt > OFFLINE_LIMIT_DAYS * 24 * 60 * 60 * 1000) {
    throw new Error(`Offline for more than ${OFFLINE_LIMIT_DAYS} days. Connect to the internet.`);
  }

  const template = getBillingTemplate(restaurant);
  const items = input.items.map(({ menuItem, quantity }) => {
    const found = menu.find((entry) => entry._id === menuItem);
    if (!found) throw new Error("A selected item is not in the saved menu");
    return {
      menuItem,
      quantity,
      name: found.name,
      price: Number(found.price || 0),
      gstFree: found.gstFree === true,
    };
  });
  const payload = {
    ...input,
    items,
    paymentMethod: template.paymentMethods?.[0] || "CASH",
  };

  if ((await readMeta(`lastNo:${restaurantId()}`)) === undefined) {
    throw new Error("Connect to the internet once so this device learns the next bill number");
  }

  payload.kot = await nextKot();

  const record = await saveOfflineBill(({ billNo, createdAt }) => {
    const orderItems = items.map((item) => ({
      ...item,
      _id: item.menuItem,
      menuItem: { _id: item.menuItem, name: item.name, price: item.price },
      status: "SERVED",
    }));
    const totals = calculateManualBillTotals({
      ...payload,
      orderItems: orderItems.map((item) => ({ ...item, menuItem: item._id })),
    });
    const order = { _id: offlineId, orderType: input.orderType, createdAt, items: orderItems };
    return {
      offlineId,
      payload,
      bill: {
        ...input,
        ...totals,
        _id: offlineId,
        offline: true,
        billNo,
        restaurant,
        order,
        paymentStatus: "PAID",
        paymentMethod: payload.paymentMethod,
        createdAt,
        generatedAt: createdAt,
        paidAt: createdAt,
      },
    };
  });

  const { bill } = record;
  return {
    ...bill,
    printJob: printJob(
      `offline-bill-${offlineId}`,
      repeatBillReceiptText(buildBillReceiptText(bill), restaurant)
    ),
    kotPrintJob: printJob(
      `offline-kot-${offlineId}`,
      repeatKotReceiptText(
        buildManualKotReceiptText({
          order: bill.order,
          restaurant,
          dailyKotNumber: payload.kot.number,
        }),
        getKotCopyCount(template.kotCopyCount)
      )
    ),
  };
};

export const createManualBill = async (input) => {
  const offlineId = crypto.randomUUID();
  // Waiting bills go up first, or the server would hand out their numbers again.
  if (navigator.onLine) await syncPendingBills();
  const waiting = (await getPendingBills()).some((record) => !record.error);
  if (navigator.onLine && !waiting) {
    try {
      const created = await billingApi.createManualBill({ ...input, offlineId });
      await noteBillNumber((created?.bill || created)?.billNo);
      const kot = created?.kotPrintJob?.payload;
      await noteKot(kot?.dailyKotNumber, kot?.kotDateKey);
      refreshOfflineData().catch(console.error);
      return created;
    } catch (error) {
      if (!noNetwork(error)) throw error;
    }
  }
  return createOnDevice(input, offlineId);
};

export const settleManualBill = async (billId, choice) => {
  const record = await getRecord(billId);
  if (!record) {
    const serverId = (await readMeta(`synced:${billId}`)) || billId;
    return billingApi.settleManualBill(serverId, choice);
  }

  const { paymentMethod, cardLast4 = "", cashReceived = 0 } = choice;
  record.payload = { ...record.payload, paymentMethod, cardLast4 };
  record.bill = { ...record.bill, paymentMethod, cardLast4 };
  await run("bills", "readwrite", (tx) => tx.objectStore("bills").put(record));
  changed();

  const printSlip = getBillingTemplate(record.bill.restaurant).printSettlementSlip !== false;
  return {
    ...record.bill,
    settlementPrintJob: printSlip
      ? printJob(
          `offline-settlement-${billId}`,
          buildSettlementReceiptText(record.bill, { cashReceived })
        )
      : null,
  };
};

export const putRecord = async (record) => {
  const version = (record.version || 0) + 1;
  await run("bills", "readwrite", (tx) => tx.objectStore("bills").put({ ...record, version }));
  changed();
};

export const noteBillNumber = async (billNo) => {
  const number = Number(billNo);
  if (!Number.isInteger(number)) return;
  const key = `lastNo:${restaurantId()}`;
  const last = (await readMeta(key)) || 0;
  await writeMeta(key, Math.max(last, number)).catch(console.error);
};

const uploadTable = async (record) => {
  const { offlineId, serverBillId, tableId, billNo, createdAt, charges, cancellations, kots, bill } = record;
  const result = await billingApi.syncOfflineTable({
    offlineId,
    serverBillId,
    tableId,
    billNo,
    createdAt,
    charges,
    cancellations,
    kots,
    status: bill.paymentStatus,
    billPrintedAt: bill.billPrintedAt,
    paidAt: bill.paidAt,
    paymentMethod: bill.paymentMethod,
    cardLast4: bill.cardLast4,
    items: bill.order.items.map((item) => ({
      ...item,
      menuItem: item.menuItem?._id || item.menuItem,
    })),
  });
  // Keep the record if the table changed during the upload; it goes up next time.
  const latest = await getRecord(offlineId);
  if (latest?.version !== record.version) {
    await putRecord({ ...latest, serverBillId: result._id });
    return;
  }
  await run(["bills", "meta"], "readwrite", (tx) => {
    tx.objectStore("meta").put(result._id, `synced:${bill._id}`);
    tx.objectStore("bills").delete(offlineId);
  });
};
