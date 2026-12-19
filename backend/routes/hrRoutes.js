'use strict';

const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { authenticateToken, authorizeRole } = require('../middleware/authMiddleware');
const {
  authenticateTokenOrDashboardShare,
  authorizeRoleOrShare,
} = require('../middleware/dashboardShareAuth');
const {
  HR_VIEW_ROLES,
  importHrFromExcel,
  getMeta,
  getDashboardStats,
  getMonthEvents,
  getMonthEventsBoth,
  getActiveFacet,
  getRangeEvents,
} = require('../controllers/hrController');
const { HR_UPLOAD_DIR } = require('../services/hr/hrExcelImport');

const router = express.Router();

if (!fs.existsSync(HR_UPLOAD_DIR)) {
  fs.mkdirSync(HR_UPLOAD_DIR, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, HR_UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || '.xlsx';
    cb(null, `upload-temp-${Date.now()}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (['.xlsx', '.xls'].includes(ext)) cb(null, true);
    else cb(new Error('فقط اکسل مجاز است'), false);
  },
});

const hrRead = [
  authenticateTokenOrDashboardShare(['hrResources']),
  authorizeRoleOrShare(HR_VIEW_ROLES),
];

router.get('/meta', ...hrRead, getMeta);
router.get('/dashboard/stats', ...hrRead, getDashboardStats);
router.get('/dashboard/month-events', ...hrRead, getMonthEvents);
router.get('/dashboard/month-events-both', ...hrRead, getMonthEventsBoth);
router.get('/dashboard/active-facet', ...hrRead, getActiveFacet);
router.get('/dashboard/range-events', ...hrRead, getRangeEvents);
router.post(
  '/import-excel',
  authenticateToken,
  authorizeRole(['admin']),
  upload.single('file'),
  importHrFromExcel
);

module.exports = router;