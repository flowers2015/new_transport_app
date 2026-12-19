const express = require('express');
const { authenticateToken, authorizeRole } = require('../middleware/authMiddleware');
const {
  authenticateTokenOrDashboardShare,
  authorizeRoleOrShare,
} = require('../middleware/dashboardShareAuth');
const { listTours, getTourById } = require('../controllers/gpsTourAnalyticsController');

const router = express.Router();

const READ_ROLES = [
  'admin',
  'ادمین',
  'transport',
  'transport_user',
  'کاربر ترابری (شرکت)',
  'transport_finance',
  'مالی ترابری',
  'TransportationFinance',
  'auditor',
  'حسابرس',
  'finance',
  'central_finance',
  'inspector',
  'بازرسی',
  'viewer',
  'بیننده',
];

const exploreRead = [
  authenticateTokenOrDashboardShare(['gpsTourExplore']),
  authorizeRoleOrShare(READ_ROLES),
];

router.get('/tours', ...exploreRead, listTours);
router.get('/tours/:id', ...exploreRead, getTourById);

module.exports = router;