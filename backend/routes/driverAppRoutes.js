const express = require('express');
const path = require('path');
const { authenticateToken, authorizeRole } = require('../middleware/authMiddleware');
const {
  authenticateTokenOrDashboardShare,
  authorizeRoleOrShare,
} = require('../middleware/dashboardShareAuth');
const ctrl = require('../controllers/driverAppController');

const router = express.Router();

const DASH_ROLES = [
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

const dashRead = [
  authenticateTokenOrDashboardShare(['openTours']),
  authorizeRoleOrShare(DASH_ROLES),
];
const dashWrite = [authenticateToken, authorizeRole(DASH_ROLES)];

router.get('/download', (req, res) => {
  const apk = path.join(__dirname, '..', 'public', 'driver-app', 'CargoConfirm.apk');
  res.download(apk, 'CargoConfirm.apk');
});
router.post('/login', ctrl.login);
router.post('/install', ctrl.install);
router.get('/me', ctrl.requireDriverTrip, ctrl.me);
router.post('/confirm', ctrl.requireDriverTrip, ctrl.confirm);
router.post('/mismatch', ctrl.requireDriverTrip, ctrl.mismatch);
router.post('/location', ctrl.requireDriverTrip, ctrl.location);
router.post('/heartbeat', ctrl.requireDriverTrip, ctrl.heartbeat);
router.get('/history', ctrl.requireDriverTrip, ctrl.history);
router.post('/end', ctrl.requireDriverTrip, ctrl.end);

router.get('/install-stats', ...dashRead, ctrl.installStats);
router.get('/tracks', ...dashRead, ctrl.tracks);
router.get('/trips', ...dashRead, ctrl.listTrips);
router.get('/trips/:id', ...dashRead, ctrl.getTrip);
router.post('/trips/:id/refresh', ...dashWrite, ctrl.refreshTrip);
router.get('/trips/:id/refresh-status', ...dashRead, ctrl.refreshStatus);

module.exports = router;
