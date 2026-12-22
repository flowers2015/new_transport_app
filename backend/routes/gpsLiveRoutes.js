const express = require('express');
const { authenticateToken, authorizeRole } = require('../middleware/authMiddleware');
const {
  authenticateTokenOrDashboardShare,
  authorizeRoleOrShare,
} = require('../middleware/dashboardShareAuth');
const {
  getStatus,
  searchDrivers,
  lookupVehicle,
  lookupDriver,
  getFleetSnapshot,
  getFmsUnclearedRepairs,
} = require('../controllers/gpsLiveController');
const {
  getOpenFreightTours,
  getOpenTourDelayCatalogs,
  getOpenTourDelayNotes,
  postOpenTourDelayNote,
} = require('../controllers/openFreightToursController');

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

const liveAuth = (tabs) => [
  authenticateTokenOrDashboardShare(tabs),
  authorizeRoleOrShare(LIVE_ROLES),
];

router.get('/status', ...liveAuth(['gpsLive', 'openTours']), getStatus);

router.get('/fleet-snapshot', ...liveAuth(['gpsLive']), getFleetSnapshot);

router.get(
  '/fms-uncleared-repairs',
  ...liveAuth(['gpsLive']),
  getFmsUnclearedRepairs
);

router.get('/open-freight-tours', ...liveAuth(['openTours']), getOpenFreightTours);
router.get(
  '/open-freight-tours/delay-catalogs',
  ...liveAuth(['openTours']),
  getOpenTourDelayCatalogs
);
router.get(
  '/open-freight-tours/delay-notes',
  ...liveAuth(['openTours']),
  getOpenTourDelayNotes
);
router.post(
  '/open-freight-tours/delay-notes',
  ...liveAuth(['openTours']),
  postOpenTourDelayNote
);

router.get(
  '/search-drivers',
  ...liveAuth(['gpsLive']),
  searchDrivers
);

router.post(
  '/lookup-vehicle',
  ...liveAuth(['gpsLive']),
  lookupVehicle
);

router.post(
  '/lookup-driver',
  ...liveAuth(['gpsLive']),
  lookupDriver
);

module.exports = router;
