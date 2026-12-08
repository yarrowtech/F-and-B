import * as billingApi from "./billing.service";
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
    return JSON.parse(localStorage.getItem("user") || "{}");
  } catch {
    return {};
  }
};
const restaurantId = () => {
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
const saveOfflineBill = async (build) => {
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
const noNetwork = (error) => !navigator.onLine || !error.response;
const getRecord = (id) =>
  run("bills", "readonly", (tx) => tx.objectStore("bills").get(id));
const readMeta = (key) => run("meta", "readonly", (tx) => tx.objectStore("meta").get(key));
const writeMeta = (key, value) =>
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
  const waiting = (await getPendingBills()).map((record) => record.bill);
  try {
    return [...waiting, ...(await cached("history", billingApi.getBillingHistory))];
  } catch (error) {
    if (waiting.length) return waiting;
    throw error;
  }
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
          dailyKotNumber: bill.billNo,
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
      const number = Number((created?.bill || created)?.billNo);
      if (Number.isInteger(number)) {
        await writeMeta(`lastNo:${restaurantId()}`, number).catch(console.error);
      }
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
