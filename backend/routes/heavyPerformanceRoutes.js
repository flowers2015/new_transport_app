const express = require('express');
const router = express.Router();
const {
  getMeta,
  getPeriodDrivers,
  getDriverProfile,
  getDriverPeriodTours,
  getDriverPeriodBolDetails,
  getCompare,
  getFleet,
  postRebuild,
  postSyncFms,
} = require('../controllers/heavyPerformanceController');
const { authenticateToken, authorizeRole } = require('../middleware/authMiddleware');
const {
  authenticateTokenOrDashboardShare,
  authorizeRoleOrShare,
} = require('../middleware/dashboardShareAuth');

const readRoles = [
  'admin',
  'ادمین',
  'transport',
  'transport_user',
  'کاربر ترابری (شرکت)',
  'transport_finance',
  'مالی ترابری',
  'auditor',
  'حسابرس',
  'finance',
  'central_finance',
];
const adminRoles = ['admin', 'ادمین'];

const hpShare = [
  authenticateTokenOrDashboardShare(['heavyFleet']),
  authorizeRoleOrShare(readRoles),
];

router.get('/meta', ...hpShare, getMeta);
router.get('/roster', ...hpShare, getPeriodDrivers);
router.get('/periods/:periodId/drivers', ...hpShare, getPeriodDrivers);
router.get('/fleet', ...hpShare, getFleet);
router.get('/compare', ...hpShare, getCompare);
router.get('/drivers/:employeeId/periods/:periodId/bol-details', ...hpShare, getDriverPeriodBolDetails);
router.get('/drivers/:employeeId/periods/:periodId/tours', ...hpShare, getDriverPeriodTours);
router.get('/drivers/:employeeId', ...hpShare, getDriverProfile);
router.post('/rebuild', authenticateToken, authorizeRole(adminRoles), postRebuild);
router.post('/sync-fms', authenticateToken, authorizeRole(readRoles), postSyncFms);

module.exports = router;
