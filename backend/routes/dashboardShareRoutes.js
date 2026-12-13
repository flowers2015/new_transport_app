const express = require('express');
const { authenticateToken, authorizeRole } = require('../middleware/authMiddleware');
const {
  getShareSession,
  adminGetShare,
  adminRotateShare,
  adminUpdateTabs,
  adminRevokeShare,
} = require('../controllers/dashboardShareController');

const router = express.Router();
const adminRoles = ['admin', 'ادمین'];

router.get('/session', getShareSession);

router.get('/', authenticateToken, authorizeRole(adminRoles), adminGetShare);
router.post('/rotate', authenticateToken, authorizeRole(adminRoles), adminRotateShare);
router.put('/tabs', authenticateToken, authorizeRole(adminRoles), adminUpdateTabs);
router.delete('/', authenticateToken, authorizeRole(adminRoles), adminRevokeShare);

module.exports = router;