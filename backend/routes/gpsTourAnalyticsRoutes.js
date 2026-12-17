const express = require('express');
const { authenticateToken, authorizeRole } = require('../middleware/authMiddleware');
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
];

router.get('/tours', authenticateToken, authorizeRole(READ_ROLES), listTours);
router.get('/tours/:id', authenticateToken, authorizeRole(READ_ROLES), getTourById);

module.exports = router;