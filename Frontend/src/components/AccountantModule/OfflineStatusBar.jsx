import { useCallback, useEffect, useState } from "react";
import {
  OFFLINE_EVENT,
  getPendingBills,
  refreshOfflineData,
  syncPendingBills,
} from "../../services/offlineBilling.service";

/* Keeps the local copy fresh, syncs waiting bills and warns when offline. */
export default function OfflineStatusBar() {
  const [online, setOnline] = useState(navigator.onLine);
  const [bills, setBills] = useState([]);
  const pending = bills.length;
  const failed = bills.find((bill) => bill.error);

  const count = useCallback(() => {
    getPendingBills().then(setBills).catch(console.error);
  }, []);

  useEffect(() => {
    const connect = () => {
      setOnline(navigator.onLine);
      if (!navigator.onLine) return;
      syncPendingBills().then(refreshOfflineData).catch(console.error);
    };
    const retry = window.setInterval(() => {
      if (!navigator.onLine) return;
      syncPendingBills().then(refreshOfflineData).catch(console.error);
    }, 60000);

    count();
    connect();
    window.addEventListener("online", connect);
    window.addEventListener("offline", connect);
    window.addEventListener(OFFLINE_EVENT, count);
    return () => {
      window.clearInterval(retry);
      window.removeEventListener("online", connect);
      window.removeEventListener("offline", connect);
      window.removeEventListener(OFFLINE_EVENT, count);
    };
  }, [count]);

  if (online && pending === 0) return null;

  // A copy of unsynced bills in case this computer fails.
  const backup = () => {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(bills, null, 2)], { type: "application/json" })
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `offline-bills-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-100 px-4 py-2 text-sm font-semibold text-amber-800 dark:bg-amber-900/40 dark:text-amber-200"
    >
      <span>
        {online ? "Online" : "No internet"}
        {pending > 0 && ` · ${pending} bill${pending === 1 ? "" : "s"} waiting to sync`}
      </span>
      {failed && <span className="text-red-700">{failed.billNo}: {failed.error}</span>}
      {pending > 0 && (
        <button type="button" onClick={backup} className="underline">
          Download backup
        </button>
      )}
    </div>
  );
}
