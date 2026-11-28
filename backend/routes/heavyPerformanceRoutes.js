const express = require('express');
const router = express.Router();
const {
  getMeta,
  getDriverProfile,
  getDriverPeriodTours,
  getCompare,
  getFleet,
  postRebuild,
  postSyncFms,
} = require('../controllers/heavyPerformanceController');
const { authenticateToken, authorizeRole } = require('../middleware/authMiddleware');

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

router.get('/meta', authenticateToken, authorizeRole(readRoles), getMeta);
router.get('/fleet', authenticateToken, authorizeRole(readRoles), getFleet);
router.get('/compare', authenticateToken, authorizeRole(readRoles), getCompare);
router.get('/drivers/:employeeId/periods/:periodId/tours', authenticateToken, authorizeRole(readRoles), getDriverPeriodTours);
router.get('/drivers/:employeeId', authenticateToken, authorizeRole(readRoles), getDriverProfile);
router.post('/rebuild', authenticateToken, authorizeRole(adminRoles), postRebuild);
router.post('/sync-fms', authenticateToken, authorizeRole(readRoles), postSyncFms);

module.exports = router;
