// import express from "express";
// import billingController from "../controllers/billing.Controller.js";
// import protect from "../middlewares/auth.middleware.js";
// import allowRoles from "../middlewares/role.middleware.js";

// const router = express.Router();

// /* ===============================
//    BILLING ROUTES
// =============================== */

// // 🔐 Accountant inbox (UNPAID bills)
// router.get(
//   "/inbox",
//   protect,
//   allowRoles("accountant"),
//   billingController.getInbox
// );

// // 🔐 Paid bills history (Accountant + Admin)
// router.get(
//   "/history",
//   protect,
//   allowRoles("accountant", "admin"),
//   billingController.getHistory
// );

// // 🔐 Pay bill (Accountant only)
// router.post(
//   "/:id/pay",
//   protect,
//   allowRoles("accountant"),
//   billingController.markPaid
// );

// // ✅ Bill PDF (READ-ONLY, PUBLIC – REQUIRED for window.open)
// router.get(
//   "/:id/pdf",
//   billingController.generateBillPDF
// );

// export default router;






import express from "express";
import billingController from "../controllers/billing.Controller.js";
import auth from "../middlewares/auth.middleware.js";
import { getAccountantSalesReport } from "../controllers/accountantSales.controller.js";
import allowRoles from "../middlewares/role.middleware.js";
import { syncOfflineBill } from "../controllers/offlineBilling.controller.js";
import { syncOfflineTable } from "../controllers/offlineTable.controller.js";

const router = express.Router();

router.post("/offline-sync", auth, allowRoles("accountant"), syncOfflineBill);
router.post("/offline-table-sync", auth, allowRoles("accountant"), syncOfflineTable);

router.get(
  "/public/:id/pdf",
  billingController.generatePublicBillPDF
);

router.get("/sales-report", auth, allowRoles("accountant"), getAccountantSalesReport);

router.get(
  "/settings",
  auth,
  allowRoles("accountant"),
  billingController.getBillingSettings
);

router.get(
  "/inbox",
  auth,
  allowRoles("accountant"),
  billingController.getInbox
);

router.get(
  "/history",
  auth,
  allowRoles("accountant", "admin"),
  billingController.getHistory
);

router.get(
  "/history/excel",
  auth,
  allowRoles("accountant", "admin"),
  billingController.exportBillingHistoryExcel
);

router.post(
  "/manual",
  auth,
  allowRoles("accountant"),
  billingController.createManualBill
);

router.get(
  "/tables",
  auth,
  allowRoles("accountant"),
  billingController.getTableBoard
);

router.get(
  "/table/:tableId/order",
  auth,
  allowRoles("accountant"),
  billingController.getTableOrder
);

router.post(
  "/table/:tableId/generate",
  auth,
  allowRoles("accountant"),
  billingController.generateTableBill
);

router.put(
  "/table/:tableId/items",
  auth,
  allowRoles("accountant"),
  billingController.editTableOrderItems
);

router.post(
  "/table/:tableId/bill",
  auth,
  allowRoles("accountant"),
  billingController.generateTableFinalBill
);

router.post(
  "/table/:tableId/settle",
  auth,
  allowRoles("accountant"),
  billingController.settleTableBill
);

router.post(
  "/:id/customize",
  auth,
  allowRoles("accountant"),
  billingController.customizeBill
);

router.get(
  "/:id/print-bundle",
  auth,
  allowRoles("accountant"),
  billingController.getBillPrintBundle
);

router.post(
  "/:id/pay",
  auth,
  allowRoles("accountant"),
  billingController.markPaid
);

router.post(
  "/:id/settle",
  auth,
  allowRoles("accountant"),
  billingController.settleManualBill
);

router.get("/void-requests", auth, allowRoles("admin"), billingController.getVoidRequests);
router.post("/:id/void-review", auth, allowRoles("admin"), billingController.reviewVoidRequest);

router.post(
  "/:id/void",
  auth,
  allowRoles("accountant"),
  billingController.voidBill
);

router.get(
  "/:id/pdf",
  auth,
  allowRoles("accountant", "admin"),
  billingController.generateBillPDF
);

export default router;
