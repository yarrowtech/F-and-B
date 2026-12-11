import React, { useEffect, useMemo, useState } from "react";
import { FaFileInvoiceDollar } from "react-icons/fa";
import { getRestaurants } from "../../services/restaurant.service";
import { setBillingScope } from "../../services/billingScope";
import AccountantOrderBilling from "../AccountantModule/AccountantOrderBilling";

const LAST_RESTAURANT_KEY = "adminBillingLastRestaurant";

const TYPE_INFO = {
  HYBRID: {
    label: "Manual + System Billing",
    hint: "Manual bills and table / system bills",
  },
  MANUAL_ONLY: {
    label: "Manual Billing Only",
    hint: "Paper-style manual bills, no table flow",
  },
  ACCOUNTANT_BILLING: {
    label: "Accountant Table Billing",
    hint: "Pick a table, add items, print KOT and bill, then settle",
  },
};

const typeOf = (restaurant) =>
  String(restaurant?.restaurantType || "HYBRID").toUpperCase();

/*
 * Admin billing. The admin picks one of their restaurants and gets the same
 * billing screen an accountant of that restaurant would use. The screen
 * itself follows the restaurant type (manual only, manual + system, or
 * accountant table billing).
 */
export default function AdminBilling() {
  const [restaurants, setRestaurants] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState("");
  // The restaurant the API/billing screens are currently scoped to. The bill
  // screen only mounts once this matches the selection, so it never fires a
  // request for the previous restaurant.
  const [appliedId, setAppliedId] = useState("");

  useEffect(() => {
    let alive = true;
    getRestaurants()
      .then((data) => {
        if (!alive) return;
        const list = (Array.isArray(data) ? data : []).filter(
          (restaurant) => restaurant?.isActive !== false
        );
        setRestaurants(list);
        const last = localStorage.getItem(LAST_RESTAURANT_KEY);
        const pick = list.find((r) => String(r._id) === last) || list[0];
        if (pick) setSelectedId(String(pick._id));
      })
      .catch((err) => {
        if (alive) {
          setError(err?.response?.data?.message || "Could not load restaurants");
        }
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    setBillingScope(selectedId);
    setAppliedId(selectedId);
    if (selectedId) localStorage.setItem(LAST_RESTAURANT_KEY, selectedId);
  }, [selectedId]);

  // Leaving the page drops the scope so other admin pages are unaffected.
  useEffect(() => () => setBillingScope(""), []);

  const selected = useMemo(
    () => restaurants.find((r) => String(r._id) === selectedId) || null,
    [restaurants, selectedId]
  );
  const info = TYPE_INFO[typeOf(selected)] || TYPE_INFO.HYBRID;

  return (
    <div className="mx-auto w-full max-w-[1600px]">
      <div className="mb-4 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-gray-100 dark:bg-gray-800 dark:ring-gray-700 sm:p-5">
        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-green-100 text-lg text-green-700 dark:bg-green-900/40 dark:text-green-300">
              <FaFileInvoiceDollar />
            </span>
            <div className="min-w-0">
              <h1 className="text-xl font-bold text-gray-900 dark:text-white">
                Billing
              </h1>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                Create and settle bills for any of your restaurants.
              </p>
            </div>
          </div>

          <div className="w-full md:w-80">
            <label
              htmlFor="admin-billing-restaurant"
              className="mb-1 block text-xs font-semibold uppercase tracking-wider text-gray-400"
            >
              Restaurant
            </label>
            <select
              id="admin-billing-restaurant"
              value={selectedId}
              onChange={(e) => setSelectedId(e.target.value)}
              disabled={loading || restaurants.length === 0}
              className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-green-500 disabled:opacity-60 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
            >
              {restaurants.length === 0 && (
                <option value="">
                  {loading ? "Loading restaurants..." : "No restaurants"}
                </option>
              )}
              {restaurants.map((restaurant) => (
                <option key={restaurant._id} value={restaurant._id}>
                  {restaurant.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {selected && (
          <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
            <span className="rounded-full bg-green-50 px-3 py-1 font-semibold text-green-700 ring-1 ring-green-200 dark:bg-green-900/30 dark:text-green-300 dark:ring-green-800">
              {info.label}
            </span>
            <span className="text-gray-500 dark:text-gray-400">{info.hint}</span>
          </div>
        )}
      </div>

      {error && (
        <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600">
          {error}
        </p>
      )}

      {!loading && !error && restaurants.length === 0 && (
        <p className="rounded-xl border border-dashed border-gray-300 px-4 py-10 text-center text-sm text-gray-500 dark:border-gray-600 dark:text-gray-400">
          Add a restaurant first to start billing.
        </p>
      )}

      {selectedId && appliedId === selectedId && (
        <AccountantOrderBilling key={selectedId} />
      )}
    </div>
  );
}
