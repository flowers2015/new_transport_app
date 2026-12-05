const express = require('express');
const { authenticateToken, authorizeRole } = require('../middleware/authMiddleware');
const {
  getStatus,
  searchDrivers,
  lookupVehicle,
  lookupDriver,
  getFleetSnapshot,
  getFmsUnclearedRepairs,
} = require('../controllers/gpsLiveController');
const { getOpenFreightTours } = require('../controllers/openFreightToursController');

const router = express.Router();

const LIVE_ROLES = [
  'admin',
  'ادمین',
  'transport_finance',
  'مالی ترابری',
  'TransportationFinance',
  'transportation_finance',
  'کاربر ترابری (شرکت)',
  'TransportationUser',
  'transportation_user',
  'transport_user',
  'کاربر ترابری (خودرو شخصی)',
  'کاربر ترابری (شخصی)',
  'Transportation_Personal_Vehicle_User',
  'transportation_personal',
  'personal_transport_user',
  'ترابری',
  'transport',
  'Transportation',
  'کارمند برنامه‌ریزی',
  'مدیر برنامه‌ریزی',
  'کارشناس فروش',
  'planner',
  'planner_manager',
  'sales_expert',
  'viewer',
  'inspector',
  'بازرسی',
  'auditor',
];

router.get('/status', authenticateToken, authorizeRole(LIVE_ROLES), getStatus);

router.get('/fleet-snapshot', authenticateToken, authorizeRole(LIVE_ROLES), getFleetSnapshot);

router.get(
  '/fms-uncleared-repairs',
  authenticateToken,
  authorizeRole(LIVE_ROLES),
  getFmsUnclearedRepairs
);

router.get('/open-freight-tours', authenticateToken, authorizeRole(LIVE_ROLES), getOpenFreightTours);

router.get(
  '/search-drivers',
  authenticateToken,
  authorizeRole(LIVE_ROLES),
  searchDrivers
);

router.post(
  '/lookup-vehicle',
  authenticateToken,
  authorizeRole(LIVE_ROLES),
  lookupVehicle
);

router.post(
  '/lookup-driver',
  authenticateToken,
  authorizeRole(LIVE_ROLES),
  lookupDriver
);

module.exports = router;
