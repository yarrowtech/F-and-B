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
import adminRestaurantScope from "../middlewares/adminRestaurantScope.middleware.js";
import { syncOfflineBill } from "../controllers/offlineBilling.controller.js";
import { syncOfflineTable } from "../controllers/offlineTable.controller.js";

const router = express.Router();

router.post("/offline-sync", auth, allowRoles("accountant", "admin"), adminRestaurantScope(), syncOfflineBill);
router.post("/offline-table-sync", auth, allowRoles("accountant", "admin"), adminRestaurantScope(), syncOfflineTable);

router.get(
  "/public/:id/pdf",
  billingController.generatePublicBillPDF
);

router.get("/sales-report", auth, allowRoles("accountant"), getAccountantSalesReport);

router.get(
  "/settings",
  auth,
  allowRoles("accountant", "admin"), adminRestaurantScope(),
  billingController.getBillingSettings
);

router.get(
  "/inbox",
  auth,
  allowRoles("accountant", "admin"), adminRestaurantScope(),
  billingController.getInbox
);

router.get(
  "/history",
  auth,
  allowRoles("accountant", "admin"),
  adminRestaurantScope(false),
  billingController.getHistory
);

router.get(
  "/history/excel",
  auth,
  allowRoles("accountant", "admin"),
  adminRestaurantScope(false),
  billingController.exportBillingHistoryExcel
);

router.post(
  "/manual",
  auth,
  allowRoles("accountant", "admin"), adminRestaurantScope(),
  billingController.createManualBill
);

router.get(
  "/tables",
  auth,
  allowRoles("accountant", "admin"), adminRestaurantScope(),
  billingController.getTableBoard
);

router.get(
  "/table/:tableId/order",
  auth,
  allowRoles("accountant", "admin"), adminRestaurantScope(),
  billingController.getTableOrder
);

router.post(
  "/table/:tableId/generate",
  auth,
  allowRoles("accountant", "admin"), adminRestaurantScope(),
  billingController.generateTableBill
);

router.put(
  "/table/:tableId/items",
  auth,
  allowRoles("accountant", "admin"), adminRestaurantScope(),
  billingController.editTableOrderItems
);

router.post(
  "/table/:tableId/bill",
  auth,
  allowRoles("accountant", "admin"), adminRestaurantScope(),
  billingController.generateTableFinalBill
);

router.post(
  "/table/:tableId/settle",
  auth,
  allowRoles("accountant", "admin"), adminRestaurantScope(),
  billingController.settleTableBill
);

router.post(
  "/:id/customize",
  auth,
  allowRoles("accountant", "admin"), adminRestaurantScope(),
  billingController.customizeBill
);

router.get(
  "/:id/print-bundle",
  auth,
  allowRoles("accountant", "admin"), adminRestaurantScope(),
  billingController.getBillPrintBundle
);

router.post(
  "/:id/pay",
  auth,
  allowRoles("accountant", "admin"), adminRestaurantScope(),
  billingController.markPaid
);

router.post(
  "/:id/settle",
  auth,
  allowRoles("accountant", "admin"), adminRestaurantScope(),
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
