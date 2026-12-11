// import axios from "axios";
import { getBillingScope } from "./billingScope";

// /* ===============================
//    BASE API CONFIG
// ================================ */
// const API_URL = import.meta.env.VITE_API_URL || "http://localhost:5000/api";

// const API = axios.create({
//   baseURL: API_URL,
// });

// /* ===============================
//    ATTACH JWT TOKEN
// ================================ */
// API.interceptors.request.use((req) => {
//   const token = localStorage.getItem("token");
//   if (token) {
//     req.headers.Authorization = `Bearer ${token}`;
//   }
//   return req;
// });

// /* ===============================
//    BILLING SERVICES
// ================================ */

// /**
//  * Send order to billing (from waiter)
//  * Backend: POST /api/billing/from-order
//  */
// export const sendOrderToBilling = async (orderId) => {
//   const res = await API.post("/billing/from-order", { orderId });
//   return res.data;
// };

// /**
//  * Get all billing records (Accountant/Admin)
//  * Backend: GET /api/billing
//  */
// export const getAllBills = async () => {
//   const res = await API.get("/billing");
//   return res.data;
// };

// /**
//  * Mark bill as paid
//  * Backend: POST /api/billing/:id/pay
//  */
// export const markBillPaid = async (billId, paymentMethod = "CASH") => {
//   const res = await API.post(`/billing/${billId}/pay`, {
//     paymentMethod,
//   });
//   return res.data;
// };








import axios from "axios";

/* ===============================
   BASE API CONFIG
================================ */
const API_URL =
  import.meta.env.VITE_API_URL || "/api";

const API = axios.create({
  baseURL: API_URL,
});

/* ===============================
   ATTACH JWT TOKEN
================================ */
API.interceptors.request.use((req) => {
  const token = localStorage.getItem("token");
  if (token) {
    req.headers.Authorization = `Bearer ${token}`;
    const billingScope = getBillingScope();
    if (billingScope) req.headers["x-restaurant-id"] = billingScope;
  }
  return req;
});

/* =====================================================
   BILLING SERVICES
===================================================== */

/**
 * 📥 Accountant Inbox (Unpaid Bills)
 * GET /api/billing/inbox
 */
export const getBillingInbox = async () => {
  const res = await API.get("/billing/inbox");
  return res.data.data;
};

export const getBillingSettings = async () => {
  const res = await API.get("/billing/settings");
  return res.data.data;
};

/**
 * 📜 Paid Bills History
 * GET /api/billing/history
 */
export const getBillingHistory = async () => {
  const res = await API.get("/billing/history");
  return res.data.data;
};

export const downloadBillingHistoryExcel = async (params = {}) => {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value) query.set(key, value);
  });

  const res = await API.get(
    `/billing/history/excel?${query.toString()}`,
    { responseType: "blob" }
  );

  const blob = new Blob([res.data], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement("a");
  const from = params.dateFrom || "all";
  const to = params.dateTo || "latest";
  link.href = url;
  link.download = `billing-history-${from}-to-${to}.xlsx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(url);
};

export const syncOfflineBill = async (payload) => {
  const res = await API.post("/billing/offline-sync", payload);
  return res.data.data;
};

export const syncOfflineTable = async (payload) => {
  const res = await API.post("/billing/offline-table-sync", payload);
  return res.data.data;
};

export const createManualBill = async (payload) => {
  const res = await API.post("/billing/manual", payload);
  return res.data.data;
};

/**
 * 💳 Mark Bill as Paid
 * POST /api/billing/:id/pay
 */
export const markBillPaid = async (
  billId,
  paymentMethod = "CASH"
) => {
  const res = await API.post(
    `/billing/${billId}/pay`,
    { paymentMethod }
  );

  return res.data.data;
};

export const settleManualBill = async (billId, payload) => {
  const res = await API.post(`/billing/${billId}/settle`, payload);
  return res.data.data;
};

/**
 * ❌ Request admin approval to void a paid bill
 * POST /api/billing/:id/void
 */
export const voidBill = async (billId, reason) => {
  const res = await API.post(`/billing/${billId}/void`, { reason });
  return res.data.data;
};

/**
 * 🧾 Download Bill PDF (Secure – Sends Token)
 * GET /api/billing/:id/pdf
 */
export const customizeBill = async (billId, payload) => {
  const res = await API.post(`/billing/${billId}/customize`, payload);
  return res.data.data;
};

export const getBillPrintBundle = async (billId) => {
  const res = await API.get(`/billing/${billId}/print-bundle`);
  return res.data.data;
};

export const downloadBillPdf = async (billId, targetWindow = null) => {
  try {
    const res = await API.get(
      `/billing/${billId}/pdf`,
      {
        responseType: "blob", // IMPORTANT
      }
    );

    const blob = new Blob([res.data], {
      type: "application/pdf",
    });

    const url = window.URL.createObjectURL(blob);

    if (targetWindow && !targetWindow.closed) {
      targetWindow.location.href = url;
    } else {
      window.open(url);
    }

    window.setTimeout(() => window.URL.revokeObjectURL(url), 60000);

    // OPTIONAL: If you want auto-download instead,
    // comment window.open(url) and use below:

    /*
    const link = document.createElement("a");
    link.href = url;
    link.setAttribute("download", `bill-${billId}.pdf`);
    document.body.appendChild(link);
    link.click();
    link.remove();
    */

  } catch (error) {
    console.error("PDF Download Error:", error);
    if (targetWindow && !targetWindow.closed) {
      targetWindow.close();
    }
    alert("Failed to download bill PDF");
  }
};

/* ===== Accountant table billing (restaurantType = ACCOUNTANT_BILLING) ===== */
export const getTableBoard = async () => {
  const res = await API.get("/billing/tables");
  return res.data.data;
};

export const getTableOpenBill = async (tableId) => {
  const res = await API.get(`/billing/table/${tableId}/order`);
  return res.data.data;
};

export const generateTableBill = async (tableId, payload) => {
  const res = await API.post(`/billing/table/${tableId}/generate`, payload);
  return res.data.data;
};

export const editTableOrderItems = async (tableId, changes) => {
  const res = await API.put(`/billing/table/${tableId}/items`, { changes });
  return res.data.data;
};

export const generateTableFinalBill = async (tableId, payload) => {
  const res = await API.post(`/billing/table/${tableId}/bill`, payload);
  return res.data.data;
};

export const settleTableBill = async (tableId, payload) => {
  const res = await API.post(`/billing/table/${tableId}/settle`, payload);
  return res.data.data;
};

export const getTableBillingHistory = async () => {
  const res = await API.get("/billing/history");
  return res.data.data;
};

export const voidTableBill = async (billId, reason) => {
  const res = await API.post(`/billing/${billId}/void`, { reason });
  return res.data.data;
};

export const getVoidRequests = async () => {
  const res = await API.get("/billing/void-requests");
  return res.data.data;
};

export const reviewVoidRequest = async (billId, requestId, decision) => {
  const res = await API.post(`/billing/${billId}/void-review`, { requestId, decision });
  return res.data.data;
};

export const getSalesReport = async (date, type) => {
  const res = await API.get("/billing/sales-report", { params: { date, type } });
  return res.data.data;
};

export const downloadSalesReportExcel = async (date, type) => {
  const res = await API.get("/billing/sales-report", {
    params: { date, type, format: "excel" }, responseType: "blob",
  });
  const url = URL.createObjectURL(res.data);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${type}-sales-${date}.xlsx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
