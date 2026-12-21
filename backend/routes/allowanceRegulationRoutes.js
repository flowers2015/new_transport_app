const express = require('express');
const router = express.Router();
const { authenticateToken, authorizeRole } = require('../middleware/authMiddleware');
const {
  getFoodRegulations,
  getHelperRegulations,
  getMileageRegulations,
  getExcessMissionRegulations,
  getMultiUnloadRegulations,
  getFuelConsumptionRegulations,
  getFixedAllowanceRegulations,
  getReturnCargoRegulations,
  saveFoodRegulation,
  saveHelperRegulation,
  saveMileageRegulation,
  saveExcessMissionRegulation,
  saveMultiUnloadRegulation,
  saveFuelConsumptionRegulation,
  saveFixedAllowanceRegulation,
  saveReturnCargoRegulation,
  deleteFoodRegulation,
  deleteHelperRegulation,
  deleteMileageRegulation,
  deleteExcessMissionRegulation,
  deleteMultiUnloadRegulation,
  deleteFuelConsumptionRegulation,
  deleteFixedAllowanceRegulation,
  deleteReturnCargoRegulation,
  calculateAllowance,
  uploadRegulationDocument,
} = require('../controllers/allowanceRegulationController');

const financeRoles = ['finance', 'central_finance', 'transport_finance', 'admin'];
// بایگانی دوره‌ها بدون نرخ‌های بخشنامه قابل نمایش نیست — فقط خواندن
const financeReadRoles = [
  ...financeRoles,
  'auditor',
  'حسابرس',
  'transport_user',
  'کاربر ترابری (شرکت)',
  'inspector',
  'بازرسی',
];

// Routes for Food Regulations
router.get(
  '/food',
  authenticateToken,
  authorizeRole(financeReadRoles),
  getFoodRegulations
);
router.post(
  '/food',
  authenticateToken,
  authorizeRole(financeRoles),
  saveFoodRegulation
);
router.delete(
  '/food/:id',
  authenticateToken,
  authorizeRole(financeRoles),
  deleteFoodRegulation
);

// Routes for Helper Allowance Regulations
router.get(
  '/helper',
  authenticateToken,
  authorizeRole(financeRoles),
  getHelperRegulations
);
router.post(
  '/helper',
  authenticateToken,
  authorizeRole(financeRoles),
  saveHelperRegulation
);
router.delete(
  '/helper/:id',
  authenticateToken,
  authorizeRole(financeRoles),
  deleteHelperRegulation
);

// Routes for Mileage Regulations
router.get(
  '/mileage',
  authenticateToken,
  authorizeRole(financeReadRoles),
  getMileageRegulations
);
router.post(
  '/mileage',
  authenticateToken,
  authorizeRole(financeRoles),
  saveMileageRegulation
);
router.delete(
  '/mileage/:id',
  authenticateToken,
  authorizeRole(financeRoles),
  deleteMileageRegulation
);

// Routes for Excess Mission Regulations
router.get(
  '/excess-mission',
  authenticateToken,
  authorizeRole(financeRoles),
  getExcessMissionRegulations
);
router.post(
  '/excess-mission',
  authenticateToken,
  authorizeRole(financeRoles),
  saveExcessMissionRegulation
);
router.delete(
  '/excess-mission/:id',
  authenticateToken,
  authorizeRole(financeRoles),
  deleteExcessMissionRegulation
);

// Routes for Multi Unload Regulations
router.get(
  '/multi-unload',
  authenticateToken,
  authorizeRole(financeRoles),
  getMultiUnloadRegulations
);
router.post(
  '/multi-unload',
  authenticateToken,
  authorizeRole(financeRoles),
  saveMultiUnloadRegulation
);
router.delete(
  '/multi-unload/:id',
  authenticateToken,
  authorizeRole(financeRoles),
  deleteMultiUnloadRegulation
);

// Routes for Fuel Consumption Regulations
router.get(
  '/fuel-consumption',
  authenticateToken,
  authorizeRole(financeRoles),
  getFuelConsumptionRegulations
);
router.post(
  '/fuel-consumption',
  authenticateToken,
  authorizeRole(financeRoles),
  saveFuelConsumptionRegulation
);
router.delete(
  '/fuel-consumption/:id',
  authenticateToken,
  authorizeRole(financeRoles),
  deleteFuelConsumptionRegulation
);

// Routes for Fixed Allowance Regulations
router.get(
  '/fixed-allowance',
  authenticateToken,
  authorizeRole(financeRoles),
  getFixedAllowanceRegulations
);
router.post(
  '/fixed-allowance',
  authenticateToken,
  authorizeRole(financeRoles),
  saveFixedAllowanceRegulation
);
router.delete(
  '/fixed-allowance/:id',
  authenticateToken,
  authorizeRole(financeRoles),
  deleteFixedAllowanceRegulation
);

// Routes for Return Cargo Regulations (اجرت بار برگشتی)
router.get(
  '/return-cargo',
  authenticateToken,
  authorizeRole(financeRoles),
  getReturnCargoRegulations
);

router.post(
  '/return-cargo',
  authenticateToken,
  authorizeRole(financeRoles),
  saveReturnCargoRegulation
);

router.delete(
  '/return-cargo/:id',
  authenticateToken,
  authorizeRole(financeRoles),
  deleteReturnCargoRegulation
);

// Route to calculate allowance
router.get(
  '/calculate',
  authenticateToken,
  authorizeRole(financeRoles),
  calculateAllowance
);

// Route to upload document
router.post(
  '/upload',
  authenticateToken,
  authorizeRole(financeRoles),
  uploadRegulationDocument
);

module.exports = router;
