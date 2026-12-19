'use strict';

const express = require('express');
const multer = require('multer');
const { authenticateToken, authorizeRole } = require('../middleware/authMiddleware');
const { listImports, importFromExcel } = require('../controllers/driverPayrollController');

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok = /\.(xlsx|xls)$/i.test(file.originalname || '');
    cb(ok ? null : new Error('فقط فایل اکسل'), ok);
  },
});

router.use(authenticateToken);
router.use(authorizeRole(['admin']));

router.get('/imports', listImports);
router.post('/import-excel', upload.single('file'), importFromExcel);

module.exports = router;