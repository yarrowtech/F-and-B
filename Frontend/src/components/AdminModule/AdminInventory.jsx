import { useEffect, useState } from "react";
import {
  getInventory,
  getItemLogs,
  createInventoryItem,
  updateInventoryItem,
  deleteInventoryItem,
  addStock,
  getInventoryCategories,
  addInventoryCategory,
  getStockApprovalRequests,
  approveStockApprovalRequest,
  rejectStockApprovalRequest,
} from "../../services/inventory.service";
import { getRestaurants } from "../../services/restaurant.service";
import { getKitchenSections } from "../../services/kitchenSection.service";
import { getStockByLocation, transferStock, getStockTransferHistory } from "../../services/inventoryStock.service";
import StockApprovalNotice from "../common/StockApprovalNotice";

/* ─────────────────────────────────────
   CONSTANTS
───────────────────────────────────── */
const UNIT_PRESETS = ["kg", "g", "L", "ml", "pcs", "dozen", "box", "bag", "bottle"];

const PRESET_CATEGORIES = [
  "Vegetables", "Fruits", "Meat & Poultry", "Seafood", "Dairy",
  "Grains & Cereals", "Spices & Herbs", "Beverages", "Condiments & Sauces",
  "Frozen Foods", "Bakery", "Cleaning Supplies", "Packaging",
];

const emptyForm = {
  name: "",
  category: "",
  unit: "",
  unitCustom: "",
  quantity: "",
  lowStockThreshold: "",
  unitCost: "",
  reason: "",
};

const emptyTransferForm = {
  item: "",
  section: "",
  quantity: "",
  direction: "ISSUE",
  reason: "",
};

const inputCls = "w-full px-4 py-2.5 text-sm border border-gray-200 dark:border-gray-600 rounded-xl bg-white dark:bg-gray-700/60 dark:text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-green-500 focus:border-transparent transition";
const formatQuantity = (value) => Number(value || 0).toFixed(3);
const formatCurrency = (value) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(Number(value || 0));
const getTodayInputDate = () => {
  const date = new Date();
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 10);
};
const isLateStockLog = (log) => {
  if (!log.effectiveDate || !log.createdAt) return false;
  const effective = new Date(log.effectiveDate);
  const entry = new Date(log.createdAt);
  effective.setHours(0, 0, 0, 0);
  entry.setHours(0, 0, 0, 0);
  return entry > effective;
};

/* ─────────────────────────────────────
   FIELD HELPER
───────────────────────────────────── */
function Field({ label, children }) {
  return (
    <div>
      <label className="block text-sm font-semibold text-gray-600 dark:text-gray-400 mb-1.5">{label}</label>
      {children}
    </div>
  );
}

/* ─────────────────────────────────────
   CATEGORY SELECT
───────────────────────────────────── */
function CategorySelect({ value, customValue, allCategories, onChange, onCustomChange, onAddCustom, adding }) {
  const isNew = value === "__new__";
  const customNames = allCategories.map((c) => c.name).filter((n) => !PRESET_CATEGORIES.includes(n));
  const allOptions = [...PRESET_CATEGORIES, ...customNames];
  return (
    <Field label="Category">
      <select value={value} onChange={(e) => onChange(e.target.value)} className={inputCls}>
        <option value="">— Select Category —</option>
        {allOptions.map((c) => <option key={c} value={c}>{c}</option>)}
        <option value="__new__">＋ Add custom category…</option>
      </select>
      {isNew && (
        <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_auto]">
          <input type="text" placeholder="e.g. Frozen Desserts" value={customValue}
            onChange={(e) => onCustomChange(e.target.value)} className={`flex-1 ${inputCls}`} />
          <button type="button" onClick={onAddCustom} disabled={!customValue.trim() || adding}
            className="rounded-xl bg-green-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-green-700 disabled:opacity-50 sm:shrink-0">
            {adding ? "…" : "Add"}
          </button>
        </div>
      )}
    </Field>
  );
}

/* ─────────────────────────────────────
   UNIT SELECT
───────────────────────────────────── */
function UnitSelect({ value, customValue, onChange, onCustomChange, required }) {
  const isCustom = value === "__custom__";
  return (
    <Field label="Unit">
      <select value={value} onChange={(e) => onChange(e.target.value)}
        required={required && !isCustom} className={inputCls}>
        <option value="">— Select Unit —</option>
        {UNIT_PRESETS.map((u) => <option key={u} value={u}>{u}</option>)}
        <option value="__custom__">Other (custom)…</option>
      </select>
      {isCustom && (
        <input type="text" placeholder="Enter custom unit" value={customValue}
          onChange={(e) => onCustomChange(e.target.value)} required={required}
          className={`mt-2 ${inputCls}`} />
      )}
    </Field>
  );
}

/* ─────────────────────────────────────
   MODAL WRAPPER
───────────────────────────────────── */
function Modal({ title, accent = "bg-green-600", wide = false, onClose, children }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 pb-[88px] sm:items-center sm:p-4">
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={onClose} />
      <div className={`relative z-10 flex max-h-[calc(100vh-5.5rem)] w-full flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl dark:bg-gray-900 sm:max-h-[92vh] ${wide ? "sm:max-w-4xl" : "sm:max-w-lg"} sm:rounded-2xl`}>
        <div className={`${accent} px-6 py-4 flex items-center justify-between shrink-0`}>
          <h2 className="text-base font-bold text-white">{title}</h2>
          <button onClick={onClose}
            className="w-7 h-7 rounded-full bg-white/20 hover:bg-white/30 flex items-center justify-center text-white text-lg leading-none transition-colors">×</button>
        </div>
        <div className="flex-1 overflow-y-auto p-5 sm:p-6">{children}</div>
      </div>
    </div>
  );
}

/* ─────────────────────────────────────
   SKELETON ROW
───────────────────────────────────── */
function SkeletonRow() {
  return (
    <tr className="border-t border-gray-100 dark:border-gray-700/60">
      {[40, 110, 90, 60, 70, 70, 80, 160].map((w, i) => (
        <td key={i} className="px-4 py-4">
          <div className="h-3.5 bg-gray-200 dark:bg-gray-700 rounded animate-pulse" style={{ width: w }} />
        </td>
      ))}
    </tr>
  );
}

function SummaryCard({ label, value, hint, tone = "slate" }) {
  const toneMap = {
    slate: "border-slate-200 bg-slate-50 text-slate-700",
    emerald: "border-emerald-200 bg-emerald-50 text-emerald-700",
    rose: "border-rose-200 bg-rose-50 text-rose-700",
  };

  return (
    <div className={`min-w-0 rounded-xl border px-4 py-3 ${toneMap[tone] || toneMap.slate}`}>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
        <p className="min-w-0 text-[11px] font-semibold uppercase tracking-[0.14em] leading-5 break-words">
          {label}
        </p>
        <p className="shrink-0 text-right text-lg font-bold leading-tight sm:text-xl">
          {value}
        </p>
      </div>
      {hint ? <p className="mt-1 text-xs leading-6 opacity-80 break-words">{hint}</p> : null}
    </div>
  );
}

/* ═════════════════════════════════════
   MAIN COMPONENT
═════════════════════════════════════ */
const AdminInventory = ({
  onPendingApprovalCountChange,
  fixedRestaurantId = "",
  fixedRestaurantName = "",
}) => {
  const currentUser = (() => {
    try {
      return JSON.parse(localStorage.getItem("user") || "null");
    } catch {
      return null;
    }
  })();
  const canManageStockApprovals =
    String(currentUser?.role || "").trim().toLowerCase() === "admin";

  const [restaurants, setRestaurants]         = useState([]);
  const [selectedRestaurant, setSelectedRestaurant] = useState(fixedRestaurantId || "");

  const [inventory, setInventory]         = useState([]);
  const [categories, setCategories]       = useState([]);
  const [catCustom, setCatCustom]         = useState("");
  const [addingCat, setAddingCat]         = useState(false);
  const [search, setSearch]               = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [statusFilter, setStatusFilter]   = useState("all");
  const [loading, setLoading]             = useState(false);
  const [submitting, setSubmitting]       = useState(false);

  const [logs, setLogs]                     = useState([]);
  const [logsItemName, setLogsItemName]     = useState("");
  const [logsItemId, setLogsItemId]         = useState(null);
  const [showLogsModal, setShowLogsModal]   = useState(false);

  const [showAddModal, setShowAddModal]           = useState(false);
  const [showEditModal, setShowEditModal]         = useState(false);
  const [showAddStockModal, setShowAddStockModal] = useState(false);
  const [deleteTarget, setDeleteTarget]           = useState(null);
  const [editingId, setEditingId]                 = useState(null);
  const [stockTarget, setStockTarget]             = useState(null);
  const [stockMode, setStockMode]                 = useState("set");
  const [stockQty, setStockQty]                   = useState("");
  const [stockDate, setStockDate]                 = useState(getTodayInputDate);
  const [stockUnitCost, setStockUnitCost]         = useState("");
  const [stockReason, setStockReason]             = useState("");
  const [stockApprovals, setStockApprovals]       = useState([]);
  const [approvalLoading, setApprovalLoading]     = useState(false);
  const [approvalNotice, setApprovalNotice]       = useState("");
  const [showApprovalModal, setShowApprovalModal] = useState(false);
  const [form, setForm]                           = useState(emptyForm);

  const [kitchenSections, setKitchenSections]     = useState([]);
  const [locationStock, setLocationStock]         = useState([]);
  const [locationStockLoading, setLocationStockLoading] = useState(false);
  const [locationFilter, setLocationFilter]       = useState("");
  const [sectionSearch, setSectionSearch]         = useState("");
  const [sectionCategoryFilter, setSectionCategoryFilter] = useState("all");
  const [showSectionInventoryPage, setShowSectionInventoryPage] = useState(false);
  const [showTransferModal, setShowTransferModal] = useState(false);
  const [transferForm, setTransferForm]           = useState(emptyTransferForm);
  const [transferItemSearch, setTransferItemSearch] = useState("");
  const [transferSubmitting, setTransferSubmitting] = useState(false);
  const [transferError, setTransferError]         = useState("");
  const [showHistoryModal, setShowHistoryModal]   = useState(false);
  const [historyRows, setHistoryRows]             = useState([]);
  const [historyLoading, setHistoryLoading]       = useState(false);
  const [historyError, setHistoryError]           = useState("");
  const [historySection, setHistorySection]       = useState("all");
  const [historyDirection, setHistoryDirection]   = useState("ISSUE");

  const resolveUnit = (f) => f.unit === "__custom__" ? f.unitCustom.trim() : f.unit;

  /* load restaurants on mount */
  useEffect(() => {
    if (fixedRestaurantId) {
      setSelectedRestaurant(fixedRestaurantId);
      return;
    }

    (async () => {
      try {
        const data = await getRestaurants();
        const list = Array.isArray(data) ? data : [];
        setRestaurants(list);
        if (list.length > 0) setSelectedRestaurant(list[0]._id);
      } catch { alert("Failed to load restaurants"); }
    })();
  }, [fixedRestaurantId]);

  useEffect(() => {
    if (fixedRestaurantId) {
      setSelectedRestaurant(fixedRestaurantId);
    }
  }, [fixedRestaurantId]);

  /* reload inventory + categories when restaurant changes */
  useEffect(() => {
    if (selectedRestaurant) {
      loadInventory(selectedRestaurant);
      loadCategories(selectedRestaurant);
      if (canManageStockApprovals) {
        loadStockApprovals(selectedRestaurant);
      } else {
        setStockApprovals([]);
        setShowApprovalModal(false);
      }
      loadKitchenSections(selectedRestaurant);
      loadLocationStock(selectedRestaurant);
      setLogs([]); setLogsItemName(""); setSearch(""); setCategoryFilter("all");
      setLocationFilter("");
      setSectionSearch("");
      setSectionCategoryFilter("all");
      setShowSectionInventoryPage(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRestaurant, canManageStockApprovals]);

  const loadInventory = async (rId) => {
    try {
      setLoading(true);
      const data = await getInventory(rId);
      setInventory(Array.isArray(data) ? data : []);
    } catch { alert("Failed to load inventory"); }
    finally   { setLoading(false); }
  };

  const loadCategories = async (rId) => {
    try {
      const data = await getInventoryCategories(rId);
      setCategories(Array.isArray(data) ? data : []);
    } catch { /* silent */ }
  };

  const loadKitchenSections = async (rId) => {
    try {
      const data = await getKitchenSections(rId);
      const sections = Array.isArray(data) ? data : [];
      setKitchenSections(sections);
      setLocationFilter((current) =>
        sections.some((section) => section._id === current)
          ? current
          : sections[0]?._id || ""
      );
    } catch { /* silent */ }
  };

  const loadLocationStock = async (rId = selectedRestaurant) => {
    if (!rId) return;
    try {
      setLocationStockLoading(true);
      const data = await getStockByLocation(rId);
      setLocationStock(Array.isArray(data) ? data : []);
    } catch {
      alert("Failed to load stock by location");
    } finally {
      setLocationStockLoading(false);
    }
  };

  const visibleHistoryRows = historyRows.filter(
    (row) => historyDirection === "ALL" || row.direction === historyDirection
  );

  const loadTransferHistory = async (sectionId = "all") => {
    if (!selectedRestaurant) return;
    try {
      setHistoryLoading(true);
      setHistoryError("");
      const rows = await getStockTransferHistory(
        selectedRestaurant,
        sectionId !== "all" ? { section: sectionId } : {}
      );
      setHistoryRows(rows);
    } catch (err) {
      setHistoryRows([]);
      setHistoryError(err?.response?.data?.message || "Failed to load transfer history");
    } finally {
      setHistoryLoading(false);
    }
  };

  const openHistoryModal = (sectionId = "all") => {
    setHistorySection(sectionId);
    setHistoryDirection("ISSUE");
    setHistoryRows([]);
    setShowHistoryModal(true);
    loadTransferHistory(sectionId);
  };

  const openTransferModal = () => {
    setTransferForm(emptyTransferForm);
    setTransferItemSearch("");
    setTransferError("");
    setShowTransferModal(true);
  };

  const handleTransferItemInputChange = (value) => {
    setTransferItemSearch(value);
    const normalized = value.trim().toLowerCase();
    const matchedItem = inventory.find(
      (item) => String(item?.name || "").trim().toLowerCase() === normalized
    );

    setTransferForm((current) => ({
      ...current,
      item: matchedItem?._id || "",
    }));
  };

  const handleTransferStock = async (e) => {
    e.preventDefault();
    if (!transferForm.item || !transferForm.section) {
      setTransferError("Select an item and a kitchen section");
      return;
    }
    if (!transferForm.quantity || Number(transferForm.quantity) <= 0) {
      setTransferError("Enter a quantity greater than 0");
      return;
    }
    try {
      setTransferSubmitting(true);
      setTransferError("");
      await transferStock(selectedRestaurant, {
        item: transferForm.item,
        section: transferForm.section,
        quantity: Number(transferForm.quantity),
        direction: transferForm.direction,
        reason: transferForm.reason.trim(),
      });
      setShowTransferModal(false);
      await loadLocationStock(selectedRestaurant);
    } catch (err) {
      setTransferError(err?.response?.data?.message || "Transfer failed");
    } finally {
      setTransferSubmitting(false);
    }
  };

  const handleAddCategory = async () => {
    const name = catCustom.trim();
    if (!name) return;
    try {
      setAddingCat(true);
      const saved = await addInventoryCategory(name, selectedRestaurant);
      if (saved) { setCategories((p) => [...p, saved]); setForm((f) => ({ ...f, category: name })); setCatCustom(""); }
    } catch (err) { alert(err?.response?.data?.message || "Failed to add category"); }
    finally       { setAddingCat(false); }
  };

  const viewLogs = async (item) => {
    try {
      const data = await getItemLogs(item._id, selectedRestaurant);
      setLogs(data || []); setLogsItemName(item.name); setLogsItemId(item._id); setShowLogsModal(true);
    } catch { alert("Failed to load logs"); }
  };

  const refreshLogsIfOpen = async (itemId) => {
    if (showLogsModal && logsItemId === itemId) {
      const data = await getItemLogs(itemId, selectedRestaurant);
      setLogs(data || []);
    }
  };

  const openAddModal = () => { setForm(emptyForm); setCatCustom(""); setShowAddModal(true); };
  const handleAdd = async (e) => {
    e.preventDefault();
    const unit = resolveUnit(form);
    if (!unit) return alert("Select or enter a unit");
    try {
      setSubmitting(true);
      const created = await createInventoryItem(selectedRestaurant, {
        name: form.name.trim(),
        category: form.category === "__new__" ? "" : form.category,
        unit,
        quantity: Number(form.quantity),
        lowStockThreshold: Number(form.lowStockThreshold),
        unitCost: Number(form.unitCost || 0),
        reason: form.reason.trim(),
      });
      if (created) { setInventory((p) => [created, ...p]); await refreshLogsIfOpen(created._id); }
      setShowAddModal(false);
    } catch (err) { alert(err?.response?.data?.message || "Save failed"); }
    finally       { setSubmitting(false); }
  };

  const openEditModal = (item) => {
    const preset = UNIT_PRESETS.includes(item.unit);
    setForm({
      name: item.name,
      category: item.category || "",
      unit: preset ? item.unit : "__custom__",
      unitCustom: preset ? "" : item.unit,
      quantity: item.quantity,
      lowStockThreshold: item.lowStockThreshold,
      unitCost: item.averageCost ?? item.unitCost ?? 0,
      reason: "",
    });
    setCatCustom(""); setEditingId(item._id); setShowEditModal(true);
  };
  const handleEdit = async (e) => {
    e.preventDefault();
    const unit = resolveUnit(form);
    if (!unit) return alert("Select or enter a unit");
    try {
      setSubmitting(true);
      const updated = await updateInventoryItem(selectedRestaurant, editingId, {
        name: form.name.trim(),
        category: form.category === "__new__" ? "" : form.category,
        unit,
        quantity: Number(form.quantity),
        lowStockThreshold: Number(form.lowStockThreshold),
        unitCost: Number(form.unitCost || 0),
        reason: form.reason.trim(),
      });
      if (updated) { setInventory((p) => p.map((i) => i._id === editingId ? updated : i)); await refreshLogsIfOpen(editingId); }
      setShowEditModal(false); setEditingId(null);
    } catch (err) { alert(err?.response?.data?.message || "Update failed"); }
    finally       { setSubmitting(false); }
  };

  const handleDelete = async () => {
    try {
      await deleteInventoryItem(selectedRestaurant, deleteTarget._id);
      setInventory((p) => p.filter((i) => i._id !== deleteTarget._id));
      if (logsItemName === deleteTarget.name) { setLogs([]); setLogsItemName(""); }
      setDeleteTarget(null);
    } catch (err) { alert(err?.response?.data?.message || "Delete failed"); }
  };

  const openAddStockModal = (item) => {
    setStockTarget(item);
    setStockMode("set");
    setStockQty(String(Number(item.quantity || 0)));
    setStockDate(getTodayInputDate());
    setStockUnitCost(String(Number(item.averageCost ?? item.unitCost ?? 0)));
    setStockReason("");
    setShowAddStockModal(true);
  };

  const loadStockApprovals = async (rId = selectedRestaurant) => {
    if (!rId) return;
    try {
      setApprovalLoading(true);
      const data = await getStockApprovalRequests({ restaurantId: rId });
      const approvals = Array.isArray(data) ? data : [];
      setStockApprovals(approvals);
      onPendingApprovalCountChange?.(approvals.length);
    } catch {
      alert("Failed to load stock approvals");
    } finally {
      setApprovalLoading(false);
    }
  };

  const handleApproveStockApproval = async (approvalId) => {
    try {
      setSubmitting(true);
      const result = await approveStockApprovalRequest(approvalId, selectedRestaurant);
      if (result?.item) {
        setInventory((p) => p.map((i) => i._id === result.item._id ? result.item : i));
      }
      await loadStockApprovals();
      await loadInventory(selectedRestaurant);
    } catch (err) {
      alert(err?.response?.data?.message || "Failed to approve stock request");
    } finally {
      setSubmitting(false);
    }
  };

  const handleRejectStockApproval = async (approvalId) => {
    try {
      setSubmitting(true);
      await rejectStockApprovalRequest(approvalId, "", selectedRestaurant);
      setStockApprovals((p) => {
        const next = p.filter((approval) => approval._id !== approvalId);
        onPendingApprovalCountChange?.(next.length);
        return next;
      });
    } catch (err) {
      alert(err?.response?.data?.message || "Failed to reject stock request");
    } finally {
      setSubmitting(false);
    }
  };
  const handleAddStock = async (e) => {
    e.preventDefault();
    if (stockQty === "" || Number.isNaN(Number(stockQty))) {
      return alert("Enter a valid quantity");
    }
    if (stockMode === "add" && Number(stockQty) <= 0) {
      return alert("Enter a quantity greater than 0");
    }
    if (stockMode === "set" && Number(stockQty) < 0) {
      return alert("Stock quantity cannot be negative");
    }
    if (!stockDate) {
      return alert("Select an effective date");
    }
    if (stockDate > getTodayInputDate()) {
      return alert("Future stock dates are not allowed");
    }
    if (stockMode === "add" && stockUnitCost === "") {
      return alert("Enter unit cost for added stock");
    }
    try {
      setSubmitting(true);
      const updated =
        stockMode === "add"
          ? await addStock(
              selectedRestaurant,
              stockTarget._id,
              Number(stockQty),
              stockDate,
              stockUnitCost === "" ? "" : Number(stockUnitCost),
              stockReason
            )
          : await updateInventoryItem(selectedRestaurant, stockTarget._id, {
              quantity: Number(stockQty),
              effectiveDate: stockDate,
              ...(stockUnitCost === "" ? {} : { unitCost: Number(stockUnitCost) }),
              reason: stockReason,
            });
      if (updated?.pendingApproval) {
        setApprovalNotice("Backdated stock change sent for admin approval");
        setShowAddStockModal(false); setStockTarget(null);
        return;
      }
      if (updated) { setInventory((p) => p.map((i) => i._id === stockTarget._id ? updated : i)); await refreshLogsIfOpen(stockTarget._id); }
      setShowAddStockModal(false); setStockTarget(null);
    } catch (err) { alert(err?.response?.data?.message || "Stock update failed"); }
    finally       { setSubmitting(false); }
  };

  const filtered = inventory.filter((item) => {
    const matchSearch = item.name.toLowerCase().includes(search.toLowerCase()) ||
      (item.category || "").toLowerCase().includes(search.toLowerCase());
    const isLow = item.quantity <= item.lowStockThreshold;
    const matchStatus = statusFilter === "all" || (statusFilter === "low" ? isLow : !isLow);
    const itemCategory = item.category || "Uncategorized";
    const matchCategory = categoryFilter === "all" || itemCategory === categoryFilter;
    return matchSearch && matchStatus && matchCategory;
  });
  const filteredTransferItems = inventory.filter((item) =>
    String(item?.name || "")
      .toLowerCase()
      .includes(transferItemSearch.trim().toLowerCase())
  );

  const totalItems = inventory.length;
  const lowCount   = inventory.filter((i) => i.quantity <= i.lowStockThreshold).length;
  const okCount    = totalItems - lowCount;
  const totalInventoryValue = inventory.reduce(
    (sum, item) => sum + Number(item.stockValue || Number(item.quantity || 0) * Number(item.averageCost || item.unitCost || 0)),
    0
  );
  const catProps = {
    allCategories: categories, customValue: catCustom,
    onChange: (v) => { setForm((f) => ({ ...f, category: v })); if (v !== "__new__") setCatCustom(""); },
    onCustomChange: setCatCustom, onAddCustom: handleAddCategory, adding: addingCat,
  };
  const categoryOptions = ["all", ...new Set(inventory.map((item) => item.category || "Uncategorized"))];
  const sectionCategoryOptions = ["all", ...new Set(locationStock.map((row) => row.item.category || "Uncategorized"))];

  const locationRows = locationStock.map((row) => {
    const qty =
      row.sections.find((s) => String(s.section?._id) === locationFilter)?.quantity || 0;
    return { ...row.item, locationQty: qty };
  });
  const sectionItems = locationRows.filter((item) => Number(item.locationQty || 0) > 0);
  const sectionTotalItems = sectionItems.length;
  const sectionLowCount = sectionItems.filter(
    (item) => Number(item.locationQty || 0) <= Number(item.lowStockThreshold || 0)
  ).length;
  const sectionOkCount = sectionTotalItems - sectionLowCount;
  const sectionInventoryValue = sectionItems.reduce(
    (sum, item) =>
      sum +
      Number(item.locationQty || 0) *
        Number(item.averageCost || item.unitCost || 0),
    0
  );
  const filteredLocationRows = locationRows.filter((item) => {
    const matchSearch = item.name.toLowerCase().includes(sectionSearch.toLowerCase()) ||
      (item.category || "").toLowerCase().includes(sectionSearch.toLowerCase());
    const itemCategory = item.category || "Uncategorized";
    const matchCategory = sectionCategoryFilter === "all" || itemCategory === sectionCategoryFilter;
    return matchSearch && matchCategory;
  });

  const selectedRestaurantName =
    fixedRestaurantName ||
    restaurants.find((restaurant) => restaurant._id === selectedRestaurant)?.name ||
    "Assigned Restaurant";

  return (
    <div className="min-h-screen bg-gray-50 p-2 pb-28 dark:bg-gray-900 sm:p-4 sm:pb-32 2xl:p-5">
      <div className="max-w-7xl mx-auto space-y-3">

        {/* HEADER */}
        <div className="rounded-xl bg-white p-3 shadow-sm ring-1 ring-gray-100 dark:bg-gray-800 dark:ring-gray-700 sm:p-4">
          <div className="grid gap-2 sm:grid-cols-[minmax(180px,1fr)_repeat(4,auto)] sm:items-center">
            {fixedRestaurantId ? (
              <div className="flex min-h-10 w-full items-center rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm font-semibold text-gray-800 dark:border-gray-600 dark:bg-gray-800 dark:text-white">
                {selectedRestaurantName}
              </div>
            ) : (
              <select value={selectedRestaurant} onChange={(e) => setSelectedRestaurant(e.target.value)}
                className="min-h-10 w-full rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm transition focus:outline-none focus:ring-2 focus:ring-green-500 dark:border-gray-600 dark:bg-gray-800 dark:text-white">
              <option value="">— Select Restaurant —</option>
              {restaurants.map((r) => <option key={r._id} value={r._id}>{r.name}</option>)}
              </select>
            )}
            {selectedRestaurant && (
              <>
                <button onClick={openAddModal}
                  className="flex min-h-10 items-center justify-center gap-2 rounded-lg bg-green-600 px-5 py-2 text-sm font-semibold text-white shadow-md shadow-green-200 transition-all hover:bg-green-700 dark:shadow-green-900/30">
                  <span className="text-lg leading-none">+</span> Add Item
                </button>
              </>
            )}
          </div>
        </div>

        {selectedRestaurant && !showSectionInventoryPage && (
          <div className="space-y-2">
            <div className="grid gap-2 sm:grid-cols-3">
              <SummaryCard label="In Stock" value={okCount} hint={`${totalItems} total items`} tone="emerald" />
              <SummaryCard label="Low Stock" value={lowCount} hint="Needs restock attention" tone="rose" />
              <SummaryCard label="Inventory Value" value={formatCurrency(totalInventoryValue)} hint="Current stock cost value" tone="slate" />
            </div>

            {canManageStockApprovals ? (
              <div className="flex items-start justify-start">
                <button
                  type="button"
                  onClick={() => setShowApprovalModal(true)}
                  className="inline-flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-700 transition hover:bg-amber-100 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-300 dark:hover:bg-amber-950/40"
                >
                  <span>Stock Approvals</span>
                  <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-bold text-amber-700 dark:bg-gray-800 dark:text-amber-300">
                    {approvalLoading ? "..." : stockApprovals.length}
                  </span>
                </button>
              </div>
            ) : null}
          </div>
        )}

        {selectedRestaurant && showSectionInventoryPage && (
          <div className="space-y-2">
            <div className="grid gap-2 sm:grid-cols-3">
              <SummaryCard
                label="In Stock"
                value={sectionOkCount}
                hint={`${sectionTotalItems} issued items`}
                tone="emerald"
              />
              <SummaryCard
                label="Low Stock"
                value={sectionLowCount}
                hint="Needs section restock attention"
                tone="rose"
              />
              <SummaryCard
                label="Inventory Value"
                value={formatCurrency(sectionInventoryValue)}
                hint="Current section stock cost value"
                tone="slate"
              />
            </div>

            {canManageStockApprovals ? (
              <div className="flex items-start justify-start">
                <button
                  type="button"
                  onClick={() => setShowApprovalModal(true)}
                  className="inline-flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-700 transition hover:bg-amber-100 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-300 dark:hover:bg-amber-950/40"
                >
                  <span>Stock Approvals</span>
                  <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-bold text-amber-700 dark:bg-gray-800 dark:text-amber-300">
                    {approvalLoading ? "..." : stockApprovals.length}
                  </span>
                </button>
              </div>
            ) : null}
          </div>
        )}

        {!showSectionInventoryPage && selectedRestaurant && (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowSectionInventoryPage(true)}
              disabled={kitchenSections.length === 0}
              className="min-h-9 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-900/40 dark:bg-emerald-900/20 dark:text-emerald-300 dark:hover:bg-emerald-900/30"
            >
              Section Inventory
            </button>
            <button
              type="button"
              onClick={() => openHistoryModal("all")}
              className="min-h-9 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 transition hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
            >
              Transfer History
            </button>
            <button
              type="button"
              onClick={openTransferModal}
              disabled={kitchenSections.length === 0}
              className="min-h-9 rounded-lg bg-green-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-green-700 disabled:opacity-50"
            >
              Transfer Stock
            </button>
          </div>
        )}

        {/* STOCK BY LOCATION */}
        {selectedRestaurant && showSectionInventoryPage && (
          <div className="rounded-xl bg-white p-3 shadow-sm ring-1 ring-gray-100 dark:bg-gray-800 dark:ring-gray-700 sm:p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <button
                  type="button"
                  onClick={() => setShowSectionInventoryPage(false)}
                  className="mb-3 inline-flex items-center rounded-full border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-600 transition hover:bg-gray-50 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-700"
                >
                  Back to Inventory
                </button>
                <div className="flex items-center gap-2">
                  <span className="rounded-full bg-emerald-600 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.16em] text-white">
                    Section Inventory
                  </span>
                </div>
                <p className="mt-2 text-xs text-gray-400 dark:text-gray-500">
                  View stock already issued to each kitchen section. Use transfer stock to move items from warehouse into a section.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <select
                  value={locationFilter}
                  onChange={(e) => setLocationFilter(e.target.value)}
                  className="min-h-9 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 focus:outline-none focus:ring-2 focus:ring-green-500 dark:border-gray-600 dark:bg-gray-800 dark:text-white"
                  disabled={kitchenSections.length === 0}
                >
                  {kitchenSections.map((s) => <option key={s._id} value={s._id}>{s.name}</option>)}
                </select>
                <button
                  type="button"
                  onClick={() => openHistoryModal(locationFilter || "all")}
                  className="min-h-9 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 transition hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
                >
                  Transfer History
                </button>
                <button
                  type="button"
                  onClick={openTransferModal}
                  disabled={kitchenSections.length === 0}
                  className="min-h-9 rounded-lg bg-green-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-green-700 disabled:opacity-50"
                >
                  Transfer Stock
                </button>
              </div>
            </div>

            <div className="mt-4 grid gap-2 md:grid-cols-[minmax(220px,360px)_220px_1fr] md:items-center">
              <div className="relative w-full min-w-0">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 select-none">🔍</span>
                <input
                  type="text"
                  placeholder="Search by item or category..."
                  value={sectionSearch}
                  onChange={(e) => setSectionSearch(e.target.value)}
                  className="w-full rounded-lg border border-gray-200 bg-gray-50 py-2 pl-9 pr-9 text-sm text-gray-800 transition focus:border-transparent focus:outline-none focus:ring-2 focus:ring-green-500 dark:border-gray-600 dark:bg-gray-700/60 dark:text-white"
                />
                {sectionSearch && (
                  <button
                    type="button"
                    onClick={() => setSectionSearch("")}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                  >
                    ×
                  </button>
                )}
              </div>
              <select
                value={sectionCategoryFilter}
                onChange={(e) => setSectionCategoryFilter(e.target.value)}
                className="w-full rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm [&>option]:text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-green-500 dark:border-gray-600 dark:bg-gray-800 dark:text-white"
              >
                {sectionCategoryOptions.map((category) => (
                  <option key={category} value={category}>
                    {category === "all" ? "All Categories" : category}
                  </option>
                ))}
              </select>
              <span className="text-sm font-medium text-gray-400 dark:text-gray-500 md:ml-auto">
                {locationStockLoading ? "…" : `${filteredLocationRows.length} of ${locationRows.length} item${locationRows.length !== 1 ? "s" : ""}`}
              </span>
            </div>

            {kitchenSections.length === 0 ? (
              <p className="mt-3 text-sm text-gray-400 dark:text-gray-500">
                No kitchen sections yet — create one from Menu Management to start issuing stock to a department.
              </p>
            ) : locationStockLoading ? (
              <p className="mt-3 text-sm text-gray-400 dark:text-gray-500">Loading...</p>
            ) : filteredLocationRows.length === 0 ? (
              <p className="mt-3 text-sm text-gray-400 dark:text-gray-500">No inventory items yet.</p>
            ) : (
              <div className="mt-3 max-h-56 overflow-y-auto rounded-lg border border-gray-100 dark:border-gray-700">
                <table className="min-w-full divide-y divide-gray-100 dark:divide-gray-700">
                  <thead className="bg-gray-50 dark:bg-gray-900/40">
                    <tr className="text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                      <th className="px-3 py-2">Item</th>
                      <th className="px-3 py-2">Category</th>
                      <th className="px-3 py-2 text-right">
                        Qty at {kitchenSections.find((s) => s._id === locationFilter)?.name || "section"}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50 dark:divide-gray-800">
                    {filteredLocationRows.map((row) => (
                      <tr key={row._id}>
                        <td className="px-3 py-2 text-sm text-gray-700 dark:text-gray-200">{row.name}</td>
                        <td className="px-3 py-2 text-sm text-gray-500 dark:text-gray-400">{row.category || "Uncategorized"}</td>
                        <td className="px-3 py-2 text-right text-sm font-semibold text-gray-800 dark:text-white">
                          {formatQuantity(row.locationQty)} {row.unit}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* STATUS PILLS */}
        {selectedRestaurant && !loading && !showSectionInventoryPage && (
          <div className="grid grid-cols-3 gap-2">
            {[
              { key: "all", label: `All · ${totalItems}`, active: "bg-gray-800 dark:bg-white text-white dark:text-gray-900 border-transparent shadow", inactive: "bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700" },
              { key: "ok", label: `Stock · ${okCount}`, active: "bg-emerald-600 text-white border-transparent shadow", inactive: "bg-white dark:bg-gray-800 text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-900/50" },
              { key: "low", label: `Low · ${lowCount}`, active: "bg-rose-600 text-white border-transparent shadow", inactive: "bg-white dark:bg-gray-800 text-rose-600 dark:text-rose-400 border-rose-200 dark:border-rose-900/50" },
            ].map(({ key, label, active, inactive }) => (
              <button key={key} onClick={() => setStatusFilter(key)}
                className={`min-h-10 rounded-lg border px-2 py-2 text-xs font-semibold transition-all sm:text-sm ${statusFilter === key ? active : inactive}`}>
                {label}
              </button>
            ))}
          </div>
        )}

        {/* NO RESTAURANT SELECTED */}
        {!selectedRestaurant && (
          <div className="flex flex-col items-center justify-center h-52 bg-white dark:bg-gray-800 rounded-2xl border border-dashed border-gray-300 dark:border-gray-600">
            <span className="text-4xl mb-3">🏪</span>
            <p className="text-gray-400 dark:text-gray-500 font-medium">
              {fixedRestaurantId
                ? "No restaurant is assigned to this manager."
                : "Select a restaurant to view its inventory"}
            </p>
          </div>
        )}

        {selectedRestaurant && !showSectionInventoryPage && (
          <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-100 dark:border-gray-700 overflow-hidden">
            {/* search bar */}
            <div className="grid gap-2 border-b border-gray-100 px-3 py-3 dark:border-gray-700 md:grid-cols-[minmax(220px,420px)_220px_1fr] md:items-center sm:px-4">
              <div className="relative w-full flex-1 min-w-0">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 select-none">🔍</span>
                <input type="text" placeholder="Search by name or category…" value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full pl-9 pr-9 py-2 text-sm border border-gray-200 dark:border-gray-600 rounded-lg bg-gray-50 dark:bg-gray-700/60 dark:text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-green-500 focus:border-transparent transition" />
                {search && (
                  <button onClick={() => setSearch("")}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-lg leading-none">×</button>
                )}
              </div>
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="w-full px-4 py-2 text-sm [&>option]:text-sm border border-gray-200 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-green-500 transition"
              >
                {categoryOptions.map((category) => (
                  <option key={category} value={category}>
                    {category === "all" ? "All Categories" : category}
                  </option>
                ))}
              </select>
              <span className="text-sm font-medium text-gray-400 dark:text-gray-500 md:ml-auto">
                {loading ? "…" : `${filtered.length} of ${totalItems} item${totalItems !== 1 ? "s" : ""}`}
              </span>
            </div>

            {loading ? (
              <div className="overflow-x-auto">
                <table className="min-w-[760px] w-full">
                  <thead className="bg-gray-50 dark:bg-gray-700/60 text-gray-500 dark:text-gray-400 text-xs uppercase tracking-wider">
                    <tr>{["#","Item","Category","Unit","Qty","Low Stock","Status","Actions"].map((h) => (
                      <th key={h} className={`px-3 py-2.5 font-semibold ${h === "Actions" ? "text-right" : "text-left"}`}>{h}</th>
                    ))}</tr>
                  </thead>
                  <tbody>{[...Array(5)].map((_, i) => <SkeletonRow key={i} />)}</tbody>
                </table>
              </div>
            ) : filtered.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 text-center">
                <span className="text-5xl mb-3">{search ? "🔍" : "📦"}</span>
                <p className="text-gray-500 dark:text-gray-400 font-semibold">
                  {search ? `No items matching "${search}"` : "No inventory items yet"}
                </p>
                {!search && <p className="text-gray-400 dark:text-gray-500 text-sm mt-1">Click <span className="font-semibold text-green-600">+ Add Item</span> to get started</p>}
              </div>
            ) : (
              <>
              <div className="grid gap-2 p-3 md:hidden">
                {filtered.map((item) => {
                  const isLow = item.quantity <= item.lowStockThreshold;
                  return (
                    <article
                      key={item._id}
                      className="rounded-xl border border-gray-200 bg-white p-3 shadow-sm dark:border-gray-700 dark:bg-gray-800"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h2 className="truncate text-base font-semibold text-gray-900 dark:text-white">
                            {item.name}
                          </h2>
                          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                            {item.category || "Uncategorized"}
                          </p>
                        </div>
                        {isLow
                          ? <span className="shrink-0 rounded-full bg-rose-100 px-2.5 py-1 text-xs font-bold text-rose-600 dark:bg-rose-900/30 dark:text-rose-400">Low</span>
                          : <span className="shrink-0 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-bold text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400">OK</span>}
                      </div>

                      <div className="mt-3 grid grid-cols-5 gap-2 rounded-lg bg-gray-50 p-2.5 text-center dark:bg-gray-900/40">
                        <div>
                          <p className="text-xs text-gray-400">Qty</p>
                          <p className={`mt-1 text-sm font-bold ${isLow ? "text-rose-600 dark:text-rose-400" : "text-gray-900 dark:text-white"}`}>
                            {formatQuantity(item.quantity)}
                          </p>
                        </div>
                        <div>
                          <p className="text-xs text-gray-400">Unit</p>
                          <p className="mt-1 text-sm font-bold text-gray-900 dark:text-white">{item.unit}</p>
                        </div>
                        <div>
                          <p className="text-xs text-gray-400">Alert</p>
                          <p className="mt-1 text-sm font-bold text-gray-900 dark:text-white">{formatQuantity(item.lowStockThreshold)}</p>
                        </div>
                        <div>
                          <p className="text-xs text-gray-400">Cost</p>
                          <p className="mt-1 text-sm font-bold text-gray-900 dark:text-white">{formatCurrency(item.averageCost || item.unitCost)}</p>
                        </div>
                        <div>
                          <p className="text-xs text-gray-400">Value</p>
                          <p className="mt-1 text-sm font-bold text-gray-900 dark:text-white">{formatCurrency(item.stockValue)}</p>
                        </div>
                      </div>

                      <div className="mt-3 grid grid-cols-4 gap-1.5 min-[420px]:gap-2">
                        <button onClick={() => openAddStockModal(item)} className="min-h-9 rounded-lg bg-emerald-50 px-1.5 py-2 text-xs font-semibold text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-400">Stock</button>
                        <button onClick={() => viewLogs(item)} className="min-h-9 rounded-lg bg-blue-50 px-1.5 py-2 text-xs font-semibold text-blue-700 dark:bg-blue-900/20 dark:text-blue-400">Logs</button>
                        <button onClick={() => openEditModal(item)} className="min-h-9 rounded-lg bg-amber-50 px-1.5 py-2 text-xs font-semibold text-amber-700 dark:bg-amber-900/20 dark:text-amber-400">Edit</button>
                        <button onClick={() => setDeleteTarget(item)} className="min-h-9 rounded-lg bg-rose-50 px-1.5 py-2 text-xs font-semibold text-rose-600 dark:bg-rose-900/20 dark:text-rose-400">Delete</button>
                      </div>
                    </article>
                  );
                })}
              </div>

              <div className="hidden overflow-x-auto md:block">
                <table className="min-w-[760px] w-full">
                  <thead className="bg-gray-50 dark:bg-gray-700/60 text-gray-500 dark:text-gray-400 text-xs uppercase tracking-wider">
                    <tr>{["#","Item","Category","Unit","Qty","Unit Cost","Value","Low Stock","Status","Actions"].map((h) => (
                      <th key={h} className={`px-3 py-2.5 font-semibold ${h === "Actions" ? "text-right" : "text-left"}`}>{h}</th>
                    ))}</tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-gray-700/60">
                    {filtered.map((item, idx) => {
                      const isLow = item.quantity <= item.lowStockThreshold;
                      return (
                        <tr key={item._id} className="hover:bg-gray-50 dark:hover:bg-gray-700/30 transition-colors">
                          <td className="px-3 py-2.5 text-xs text-gray-400 dark:text-gray-500 font-mono">{idx + 1}</td>
                          <td className="px-3 py-2.5 font-semibold text-gray-800 dark:text-gray-100 text-sm">{item.name}</td>
                          <td className="px-3 py-2.5">
                            {item.category
                              ? <span className="inline-flex px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400 border border-blue-100 dark:border-blue-900/40">{item.category}</span>
                              : <span className="text-xs text-gray-300 dark:text-gray-600">—</span>}
                          </td>
                          <td className="px-3 py-2.5 text-sm text-gray-500 dark:text-gray-400">{item.unit}</td>
                          <td className="px-3 py-2.5">
                            <span className={`text-sm font-bold ${isLow ? "text-rose-600 dark:text-rose-400" : "text-gray-800 dark:text-gray-100"}`}>{formatQuantity(item.quantity)}</span>
                          </td>
                          <td className="px-3 py-2.5 text-sm text-gray-500 dark:text-gray-400">{formatCurrency(item.averageCost || item.unitCost)}</td>
                          <td className="px-3 py-2.5 text-sm font-bold text-gray-800 dark:text-gray-100">{formatCurrency(item.stockValue)}</td>
                          <td className="px-3 py-2.5 text-sm text-gray-500 dark:text-gray-400">{formatQuantity(item.lowStockThreshold)}</td>
                          <td className="px-3 py-2.5">
                            {isLow
                              ? <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-rose-100 text-rose-600 dark:bg-rose-900/30 dark:text-rose-400">⚠ Low</span>
                              : <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400">✓ OK</span>}
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              {[
                                { label: "Stock", fn: () => openAddStockModal(item), cls: "bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-900/20 dark:hover:bg-emerald-900/40 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-900/40" },
                                { label: "Logs",    fn: () => viewLogs(item),          cls: "bg-blue-50 hover:bg-blue-100 dark:bg-blue-900/20 dark:hover:bg-blue-900/40 text-blue-700 dark:text-blue-400 border-blue-200 dark:border-blue-900/40" },
                                { label: "Edit",    fn: () => openEditModal(item),     cls: "bg-amber-50 hover:bg-amber-100 dark:bg-amber-900/20 dark:hover:bg-amber-900/40 text-amber-700 dark:text-amber-400 border-amber-200 dark:border-amber-900/40" },
                                { label: "Delete",  fn: () => setDeleteTarget(item),   cls: "bg-rose-50 hover:bg-rose-100 dark:bg-rose-900/20 dark:hover:bg-rose-900/40 text-rose-600 dark:text-rose-400 border-rose-200 dark:border-rose-900/40" },
                              ].map(({ label, fn, cls }) => (
                                <button key={label} onClick={fn}
                                  className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${cls}`}>{label}</button>
                              ))}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* TRANSFER HISTORY MODAL */}
      {showHistoryModal && (
        <Modal title="Transfer History" accent="bg-emerald-600" wide onClose={() => setShowHistoryModal(false)}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <select
              value={historySection}
              onChange={(e) => {
                setHistorySection(e.target.value);
                loadTransferHistory(e.target.value);
              }}
              className="min-h-9 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 focus:outline-none focus:ring-2 focus:ring-green-500 dark:border-gray-600 dark:bg-gray-800 dark:text-white"
            >
              <option value="all">All sections</option>
              {kitchenSections.map((section) => (
                <option key={section._id} value={section._id}>{section.name}</option>
              ))}
            </select>
            <select
              value={historyDirection}
              onChange={(e) => setHistoryDirection(e.target.value)}
              className="min-h-9 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 focus:outline-none focus:ring-2 focus:ring-green-500 dark:border-gray-600 dark:bg-gray-800 dark:text-white"
            >
              <option value="ISSUE">Warehouse to section</option>
              <option value="RETURN">Section back to warehouse</option>
              <option value="ALL">All transfers</option>
            </select>
            <p className="ml-auto text-xs text-gray-400 dark:text-gray-500">
              {historyLoading ? "Loading..." : `${visibleHistoryRows.length} transfer${visibleHistoryRows.length === 1 ? "" : "s"}`}
            </p>
          </div>

          {historyError ? (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-sm font-semibold text-red-600 dark:bg-red-900/20 dark:text-red-300">{historyError}</p>
          ) : !historyLoading && visibleHistoryRows.length === 0 ? (
            <div className="flex flex-col items-center py-10">
              <span className="mb-2 text-4xl">📭</span>
              <p className="font-medium text-gray-400 dark:text-gray-500">No transfers found.</p>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl ring-1 ring-gray-100 dark:ring-gray-700">
              <table className="w-full min-w-[640px] text-sm">
                <thead className="bg-gray-50 text-xs uppercase tracking-wide text-gray-500 dark:bg-gray-800 dark:text-gray-400">
                  <tr>
                    {["Date", "Item", "Transfer", "Quantity", "By", "Reason"].map((head) => (
                      <th key={head} className="px-3 py-2 text-left font-semibold">{head}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                  {visibleHistoryRows.map((row) => (
                    <tr key={row._id} className="hover:bg-gray-50/70 dark:hover:bg-gray-800/60">
                      <td className="whitespace-nowrap px-3 py-2 text-gray-600 dark:text-gray-300">
                        {new Date(row.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
                      </td>
                      <td className="px-3 py-2 font-semibold text-gray-800 dark:text-gray-100">{row.item?.name || "Deleted item"}</td>
                      <td className="whitespace-nowrap px-3 py-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-gray-700 dark:text-gray-200">
                          <span className="rounded bg-gray-100 px-1.5 py-0.5 dark:bg-gray-700">
                            {row.direction === "RETURN" ? row.section?.name || "Section" : "Warehouse"}
                          </span>
                          <span className={row.direction === "RETURN" ? "text-amber-600" : "text-emerald-600"}>&rarr;</span>
                          <span className="rounded bg-gray-100 px-1.5 py-0.5 dark:bg-gray-700">
                            {row.direction === "RETURN" ? "Warehouse" : row.section?.name || "Section"}
                          </span>
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 font-semibold text-gray-800 dark:text-gray-100">
                        {formatQuantity(row.quantity)} {row.item?.unit || ""}
                      </td>
                      <td className="px-3 py-2 text-gray-600 dark:text-gray-300">{row.transferredByName || "-"}</td>
                      <td className="px-3 py-2 text-gray-500 dark:text-gray-400">{row.reason || "-"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Modal>
      )}

      {/* LOGS MODAL */}
      {showLogsModal && (
        <Modal title={`Logs — ${logsItemName}`} accent="bg-gradient-to-r from-blue-600 to-blue-500"
          onClose={() => { setShowLogsModal(false); setLogs([]); setLogsItemName(""); }}>
          {logs.length === 0 ? (
            <div className="flex flex-col items-center py-10"><span className="text-4xl mb-2">📭</span><p className="text-gray-400 dark:text-gray-500 font-medium">No logs found.</p></div>
          ) : (
            <div className="space-y-2 max-h-[55vh] overflow-y-auto pr-1">
              {logs.map((log) => {
                const meta = log.action === "ADD" ? { bg: "bg-emerald-100 dark:bg-emerald-900/30", text: "text-emerald-700 dark:text-emerald-400", label: "ADD" } :
                  log.action === "UPDATE" ? { bg: "bg-amber-100 dark:bg-amber-900/30", text: "text-amber-700 dark:text-amber-400", label: "EDIT" } :
                    { bg: "bg-rose-100 dark:bg-rose-900/30", text: "text-rose-700 dark:text-rose-400", label: "DELETE" };
                const late = isLateStockLog(log);
                return (
                  <div key={log._id} className="flex items-center justify-between gap-3 bg-gray-50 dark:bg-gray-800 rounded-xl px-4 py-3">
                    <div className="flex items-center gap-3">
                      <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${meta.bg} ${meta.text}`}>{meta.label}</span>
                      {late && <span className="rounded-full bg-orange-100 px-2 py-0.5 text-[11px] font-bold text-orange-700 dark:bg-orange-900/30 dark:text-orange-300">Late entry</span>}
                      <div>
                        <span className="text-sm font-bold text-gray-800 dark:text-gray-100">{log.quantityAdded > 0 ? "+" : ""}{formatQuantity(log.quantityAdded)} {log.unit}</span>
                        <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                          {formatCurrency(log.unitCost)} each • {formatCurrency(log.totalCost)}
                        </p>
                        {log.reason ? <p className="text-xs text-gray-400 dark:text-gray-500">{log.reason}</p> : null}
                      </div>
                    </div>
                    <div className="text-right text-xs text-gray-400 dark:text-gray-500 shrink-0">
                      <p className="font-semibold text-gray-600 dark:text-gray-300">{log.addedByName || log.addedBy?.name || "Unknown"}</p>
                      <p>For {new Date(log.effectiveDate || log.createdAt).toLocaleDateString()}</p>
                      <p>Entry {new Date(log.createdAt).toLocaleString()}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Modal>
      )}

      {canManageStockApprovals && showApprovalModal && (
        <Modal
          title="Pending Stock Approvals"
          accent="bg-gradient-to-r from-amber-500 to-orange-500"
          onClose={() => setShowApprovalModal(false)}
        >
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-gray-800 dark:text-white">
                  Backdated stock changes waiting for review
                </p>
                <p className="text-xs text-gray-400 dark:text-gray-500">
                  Review, approve, or reject requests from this restaurant.
                </p>
              </div>
              <button
                type="button"
                onClick={() => loadStockApprovals()}
                className="rounded-lg border border-gray-200 px-3 py-2 text-xs font-semibold text-gray-600 transition hover:bg-gray-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-700"
              >
                Refresh
              </button>
            </div>

            {approvalLoading ? (
              <p className="text-sm text-gray-400 dark:text-gray-500">Loading approvals...</p>
            ) : stockApprovals.length === 0 ? (
              <p className="text-sm text-gray-400 dark:text-gray-500">No pending stock approvals.</p>
            ) : (
              <div className="grid max-h-[58vh] gap-2 overflow-y-auto pr-1">
                {stockApprovals.map((approval) => (
                  <div
                    key={approval._id}
                    className="grid gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 dark:border-amber-900/50 dark:bg-amber-950/30 md:grid-cols-[1fr_auto]"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-gray-900 dark:text-white">
                          {approval.item?.name || approval.itemName || "Inventory item"}
                        </span>
                        <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-bold text-amber-700 dark:bg-gray-800 dark:text-amber-300">
                          {approval.mode === "ADD" ? "Add Stock" : "Set Current Stock"}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-gray-600 dark:text-gray-300">
                        {approval.requestedQuantity} {approval.unit || approval.item?.unit || ""} for {new Date(approval.effectiveDate).toLocaleDateString()}
                      </p>
                      <p className="mt-1 text-xs text-gray-400 dark:text-gray-500">
                        Requested by {approval.requestedByName || approval.requestedBy?.name || "Staff"} on {new Date(approval.createdAt).toLocaleString()}
                      </p>
                    </div>
                    <div className="grid grid-cols-2 gap-2 md:flex md:items-center">
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => handleApproveStockApproval(approval._id)}
                        className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-60"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => handleRejectStockApproval(approval._id)}
                        className="rounded-lg border border-rose-200 bg-white px-3 py-2 text-xs font-semibold text-rose-600 transition hover:bg-rose-50 disabled:opacity-60 dark:border-rose-900/50 dark:bg-gray-800 dark:text-rose-300 dark:hover:bg-rose-950/30"
                      >
                        Reject
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Modal>
      )}

      {/* ADD MODAL */}
      {showAddModal && (
        <Modal title="Add Inventory Item" accent="bg-gradient-to-r from-green-600 to-emerald-500" onClose={() => setShowAddModal(false)}>
          <form onSubmit={handleAdd} className="space-y-4">
            <Field label="Item Name"><input type="text" placeholder="e.g. Tomato" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required className={inputCls} /></Field>
            <CategorySelect value={form.category} {...catProps} />
            <UnitSelect value={form.unit} customValue={form.unitCustom} onChange={(v) => setForm({ ...form, unit: v, unitCustom: "" })} onCustomChange={(v) => setForm({ ...form, unitCustom: v })} required />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Initial Quantity"><input type="number" min="0" step="any" placeholder="e.g. 50" value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} required className={inputCls} /></Field>
              <Field label="Low Stock Alert"><input type="number" min="0" step="any" placeholder="e.g. 10" value={form.lowStockThreshold} onChange={(e) => setForm({ ...form, lowStockThreshold: e.target.value })} required className={inputCls} /></Field>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Unit Cost"><input type="number" min="0" step="0.01" placeholder="e.g. 48.50" value={form.unitCost} onChange={(e) => setForm({ ...form, unitCost: e.target.value })} className={inputCls} /></Field>
              <Field label="Opening Value"><input type="text" readOnly value={formatCurrency(Number(form.quantity || 0) * Number(form.unitCost || 0))} className={`${inputCls} bg-gray-50 dark:bg-gray-900`} /></Field>
            </div>
            <Field label="Reason / Notes"><input type="text" placeholder="Initial purchase or stock note" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} className={inputCls} /></Field>
            <div className="grid grid-cols-2 gap-3 pt-2">
              <button type="button" onClick={() => setShowAddModal(false)} className="flex-1 py-2.5 border border-gray-200 dark:border-gray-600 rounded-xl text-sm font-semibold text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors">Cancel</button>
              <button type="submit" disabled={submitting} className="flex-1 bg-green-600 hover:bg-green-700 text-white py-2.5 rounded-xl text-sm font-semibold disabled:opacity-60 transition-colors">{submitting ? "Saving…" : "Save Item"}</button>
            </div>
          </form>
        </Modal>
      )}

      {/* EDIT MODAL */}
      {showEditModal && (
        <Modal title="Edit Inventory Item" accent="bg-gradient-to-r from-amber-500 to-orange-500" onClose={() => { setShowEditModal(false); setEditingId(null); }}>
          <form onSubmit={handleEdit} className="space-y-4">
            <Field label="Item Name"><input type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required className={inputCls} /></Field>
            <CategorySelect value={form.category} {...catProps} />
            <UnitSelect value={form.unit} customValue={form.unitCustom} onChange={(v) => setForm({ ...form, unit: v, unitCustom: "" })} onCustomChange={(v) => setForm({ ...form, unitCustom: v })} required />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Quantity"><input type="number" min="0" step="any" value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} required className={inputCls} /></Field>
              <Field label="Low Stock Alert"><input type="number" min="0" step="any" value={form.lowStockThreshold} onChange={(e) => setForm({ ...form, lowStockThreshold: e.target.value })} required className={inputCls} /></Field>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Unit Cost"><input type="number" min="0" step="0.01" value={form.unitCost} onChange={(e) => setForm({ ...form, unitCost: e.target.value })} className={inputCls} /></Field>
              <Field label="Stock Value"><input type="text" readOnly value={formatCurrency(Number(form.quantity || 0) * Number(form.unitCost || 0))} className={`${inputCls} bg-gray-50 dark:bg-gray-900`} /></Field>
            </div>
            <Field label="Reason / Notes"><input type="text" placeholder="Why are you changing this item?" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} className={inputCls} /></Field>
            <div className="grid grid-cols-2 gap-3 pt-2">
              <button type="button" onClick={() => { setShowEditModal(false); setEditingId(null); }} className="flex-1 py-2.5 border border-gray-200 dark:border-gray-600 rounded-xl text-sm font-semibold text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors">Cancel</button>
              <button type="submit" disabled={submitting} className="flex-1 bg-amber-500 hover:bg-amber-600 text-white py-2.5 rounded-xl text-sm font-semibold disabled:opacity-60 transition-colors">{submitting ? "Saving…" : "Update Item"}</button>
            </div>
          </form>
        </Modal>
      )}

      {/* STOCK MODAL */}
      {showAddStockModal && stockTarget && (
        <Modal title="Update Stock" accent="bg-gradient-to-r from-emerald-600 to-green-500" onClose={() => { setShowAddStockModal(false); setStockTarget(null); }}>
          <form onSubmit={handleAddStock} className="space-y-4">
            <div className="bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-100 dark:border-emerald-900/40 rounded-xl p-4">
              <p className="font-bold text-gray-800 dark:text-gray-100 text-sm">{stockTarget.name}</p>
              {stockTarget.category && <span className="inline-flex mt-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400">{stockTarget.category}</span>}
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">Current stock: <span className="font-semibold text-emerald-700 dark:text-emerald-400">{formatQuantity(stockTarget.quantity)} {stockTarget.unit}</span></p>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setStockMode("add");
                  setStockQty("");
                  setStockUnitCost(String(Number(stockTarget.averageCost ?? stockTarget.unitCost ?? 0)));
                }}
                className={`rounded-xl px-3 py-2 text-sm font-semibold transition-colors ${
                  stockMode === "add"
                    ? "bg-emerald-600 text-white"
                    : "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300"
                }`}
              >
                Add Quantity
              </button>
              <button
                type="button"
                onClick={() => {
                  setStockMode("set");
                  setStockQty(String(Number(stockTarget.quantity || 0)));
                  setStockUnitCost(String(Number(stockTarget.averageCost ?? stockTarget.unitCost ?? 0)));
                }}
                className={`rounded-xl px-3 py-2 text-sm font-semibold transition-colors ${
                  stockMode === "set"
                    ? "bg-emerald-600 text-white"
                    : "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300"
                }`}
              >
                Set Current Stock
              </button>
            </div>
            <Field label={stockMode === "add" ? `Quantity to Add (${stockTarget.unit})` : `Current Stock Quantity (${stockTarget.unit})`}><input type="number" min="0" step="any" placeholder={stockMode === "add" ? "e.g. 20" : "e.g. 85"} value={stockQty} onChange={(e) => setStockQty(e.target.value)} required autoFocus className={inputCls} /></Field>
            <Field label="Effective Date"><input type="date" value={stockDate} max={getTodayInputDate()} onChange={(e) => setStockDate(e.target.value)} required className={inputCls} /></Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={stockMode === "add" ? "Purchase Unit Cost" : "Unit Cost (Optional)"}><input type="number" min="0" step="0.01" placeholder={stockMode === "add" ? "Required for new stock" : "Keep blank to use current avg cost"} value={stockUnitCost} onChange={(e) => setStockUnitCost(e.target.value)} className={inputCls} /></Field>
              <Field label={stockMode === "add" ? "Added Cost" : "Stock Value"}><input type="text" readOnly value={formatCurrency(Number(stockQty || 0) * Number((stockUnitCost === "" ? stockTarget.averageCost ?? stockTarget.unitCost ?? 0 : stockUnitCost) || 0))} className={`${inputCls} bg-gray-50 dark:bg-gray-900`} /></Field>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {stockMode === "add"
                ? "Use Add Quantity when new stock is purchased. Unit cost is required here."
                : "Use Set Current Stock for physical count correction. Unit cost is optional and will keep the current average cost if unchanged."}
            </p>
            <Field label="Reason / Notes"><input type="text" placeholder="Purchase, correction, wastage adjustment..." value={stockReason} onChange={(e) => setStockReason(e.target.value)} className={inputCls} /></Field>
            {stockMode === "set" && (
              <p className="rounded-xl bg-slate-50 px-3 py-2 text-xs font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                This will manually set the total stock to the entered quantity.
              </p>
            )}
            <div className="-mx-5 sticky bottom-[72px] grid grid-cols-2 gap-3 border-t border-gray-100 bg-white px-5 pb-3 pt-3 dark:border-gray-700 dark:bg-gray-900 sm:-mx-6 sm:bottom-0 sm:px-6">
              <button type="button" onClick={() => { setShowAddStockModal(false); setStockTarget(null); }} className="flex-1 py-2.5 border border-gray-200 dark:border-gray-600 rounded-xl text-sm font-semibold text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors">Cancel</button>
              <button type="submit" disabled={submitting} className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white py-2.5 rounded-xl text-sm font-semibold disabled:opacity-60 transition-colors">{submitting ? "Saving..." : stockMode === "add" ? "Add Stock" : "Save Stock"}</button>
            </div>
          </form>
        </Modal>
      )}

      {/* DELETE MODAL */}
      {deleteTarget && (
        <Modal title="Confirm Delete" accent="bg-gradient-to-r from-rose-600 to-red-500" onClose={() => setDeleteTarget(null)}>
          <div className="space-y-4">
            <div className="bg-rose-50 dark:bg-rose-900/20 border border-rose-100 dark:border-rose-900/40 rounded-xl p-4 text-center">
              <p className="text-sm text-gray-600 dark:text-gray-300">You are about to delete</p>
              <p className="text-lg font-bold text-rose-600 dark:text-rose-400 mt-1">{deleteTarget.name}</p>
              {deleteTarget.category && <span className="inline-flex mt-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400">{deleteTarget.category}</span>}
            </div>
            <div className="bg-gray-50 dark:bg-gray-800 rounded-xl p-4 space-y-2 text-sm">
              <div className="flex justify-between text-gray-600 dark:text-gray-300"><span>Unit</span><span className="font-semibold">{deleteTarget.unit}</span></div>
              <div className="flex justify-between text-gray-600 dark:text-gray-300"><span>Quantity</span><span className="font-semibold">{formatQuantity(deleteTarget.quantity)}</span></div>
              <div className="flex justify-between text-gray-600 dark:text-gray-300"><span>Low Stock Threshold</span><span className="font-semibold">{formatQuantity(deleteTarget.lowStockThreshold)}</span></div>
            </div>
            <p className="text-center text-xs text-gray-400 dark:text-gray-500">This action cannot be undone.</p>
            <div className="grid grid-cols-2 gap-3">
              <button onClick={() => setDeleteTarget(null)} className="flex-1 py-2.5 border border-gray-200 dark:border-gray-600 rounded-xl text-sm font-semibold text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors">Cancel</button>
              <button onClick={handleDelete} className="flex-1 py-2.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-sm font-semibold transition-colors">Delete</button>
            </div>
          </div>
        </Modal>
      )}

      {/* TRANSFER STOCK MODAL */}
      {showTransferModal && (
        <Modal title="Transfer Stock" accent="bg-emerald-600" onClose={() => { setTransferError(""); setTransferItemSearch(""); setShowTransferModal(false); }}>
          <form onSubmit={handleTransferStock} className="space-y-4">
            {transferError ? (
              <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700 dark:border-rose-900/40 dark:bg-rose-950/30 dark:text-rose-200">
                {transferError}
              </div>
            ) : null}
            <Field label="Direction">
              <div className="grid grid-cols-2 gap-2">
                {[
                  { key: "ISSUE", label: "Issue (Warehouse → Section)" },
                  { key: "RETURN", label: "Return (Section → Warehouse)" },
                ].map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setTransferForm((f) => ({ ...f, direction: opt.key }))}
                    className={`rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                      transferForm.direction === opt.key
                        ? "border-emerald-500 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
                        : "border-gray-200 text-gray-600 dark:border-gray-600 dark:text-gray-300"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </Field>
            <Field label="Item">
              <input
                type="text"
                value={transferItemSearch}
                onChange={(e) => handleTransferItemInputChange(e.target.value)}
                placeholder="Select item"
                list="transfer-item-options"
                className={inputCls}
                required
              />
              <datalist id="transfer-item-options">
                {filteredTransferItems.map((item) => (
                  <option key={item._id} value={item.name} />
                ))}
              </datalist>
            </Field>
            <Field label="Kitchen Section">
              <select
                value={transferForm.section}
                onChange={(e) => setTransferForm((f) => ({ ...f, section: e.target.value }))}
                className={inputCls}
                required
              >
                <option value="">Select section</option>
                {kitchenSections.map((s) => <option key={s._id} value={s._id}>{s.name}</option>)}
              </select>
            </Field>
            <Field label="Quantity">
              <input
                type="number"
                min="0.001"
                step="any"
                value={transferForm.quantity}
                onChange={(e) => setTransferForm((f) => ({ ...f, quantity: e.target.value }))}
                className={inputCls}
                required
              />
            </Field>
            <Field label="Reason / Notes">
              <input
                type="text"
                placeholder="Daily issue, wastage return..."
                value={transferForm.reason}
                onChange={(e) => setTransferForm((f) => ({ ...f, reason: e.target.value }))}
                className={inputCls}
              />
            </Field>
            <div className="grid grid-cols-2 gap-3 pt-2">
              <button type="button" onClick={() => { setTransferError(""); setTransferItemSearch(""); setShowTransferModal(false); }} className="flex-1 py-2.5 border border-gray-200 dark:border-gray-600 rounded-xl text-sm font-semibold text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors">Cancel</button>
              <button type="submit" disabled={transferSubmitting} className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white py-2.5 rounded-xl text-sm font-semibold disabled:opacity-60 transition-colors">{transferSubmitting ? "Transferring..." : "Transfer"}</button>
            </div>
          </form>
        </Modal>
      )}

      <StockApprovalNotice
        message={approvalNotice}
        onClose={() => setApprovalNotice("")}
      />
    </div>
  );
};

export default AdminInventory;
