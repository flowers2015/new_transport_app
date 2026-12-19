'use strict';

const fs = require('fs');
const path = require('path');
const pool = require('../db');
const { parsePayrollWorkbook } = require('../services/driverPayroll/payrollExcelImport');
const { decodeMultipartFilename } = require('../utils/uploadFilename');

const UPLOAD_DIR = path.join(__dirname, '..', 'uploads', 'driver-payroll');
function ensureDir() {
  if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

async function listImports(req, res) {
  try {
    const { rows } = await pool.query(`
      SELECT i.*, fp.period_name AS period_name_latest
      FROM driver_payroll_imports i
      LEFT JOIN financial_periods fp ON fp.id = i.financial_period_id
      ORDER BY i.uploaded_at DESC
      LIMIT 120
    `);
    res.json({
      imports: rows.map((r) => ({
        ...r,
        source_filename: decodeMultipartFilename(r.source_filename),
      })),
    });
  } catch (e) {
    console.error('[driver-payroll] listImports', e);
    res.status(500).json({ message: 'خطا در خواندن فهرست حقوق' });
  }
}

async function importFromExcel(req, res) {
  const client = await pool.connect();
  let began = false;
  try {
    const financialPeriodId = String(req.body.financialPeriodId || req.body.periodId || '').trim();
    if (!financialPeriodId) {
      return res.status(400).json({ message: 'دوره مالی (پرداختی کدام دوره) را انتخاب کنید.' });
    }
    if (!req.file?.buffer?.length) {
      return res.status(400).json({ message: 'فایل اکسل ارسال نشده است.' });
    }

    const { rows: periodRows } = await client.query(
      `SELECT id, period_name FROM financial_periods WHERE id = $1`,
      [financialPeriodId]
    );
    if (!periodRows.length) {
      return res.status(400).json({ message: 'دوره مالی یافت نشد.' });
    }
    const periodName = periodRows[0].period_name;

    const parsed = parsePayrollWorkbook(req.file.buffer);
    const uploadedBy = req.user?.username || req.user?.id || null;
    const sourceFilename = decodeMultipartFilename(
      req.body.originalFileName || req.body.sourceFilename || req.file.originalname
    );

    ensureDir();
    const archiveName = `payroll-${financialPeriodId}-${Date.now()}${path.extname(sourceFilename) || '.xlsx'}`;
    fs.writeFileSync(path.join(UPLOAD_DIR, archiveName), req.file.buffer);

    await client.query('BEGIN');
    began = true;
    await client.query(`DELETE FROM driver_payroll_rows WHERE financial_period_id = $1`, [financialPeriodId]);
    await client.query(`DELETE FROM driver_payroll_imports WHERE financial_period_id = $1`, [financialPeriodId]);

    const imp = await client.query(
      `
      INSERT INTO driver_payroll_imports (
        financial_period_id, period_name, source_filename, uploaded_by, row_count
      ) VALUES ($1, $2, $3, $4, $5)
      RETURNING id
      `,
      [financialPeriodId, periodName, sourceFilename, uploadedBy, parsed.rows.length]
    );
    const importId = imp.rows[0].id;

    const insertSql = `
      INSERT INTO driver_payroll_rows (
        financial_period_id, import_id, personnel_code_raw, personnel_code_norm, driver_name,
        gross_salary_benefits, insurance_employee_7, total_deductions, net_pay,
        insurance_employer_23, company_gross_pay
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
    `;
    for (const r of parsed.rows) {
      await client.query(insertSql, [
        financialPeriodId,
        importId,
        r.personnel_code_raw,
        r.personnel_code_norm,
        r.driver_name,
        r.gross_salary_benefits,
        r.insurance_employee_7,
        r.total_deductions,
        r.net_pay,
        r.insurance_employer_23,
        r.company_gross_pay,
      ]);
    }
    await client.query('COMMIT');

    return res.json({
      message: `حقوق دوره «${periodName}» ذخیره شد.`,
      financialPeriodId,
      periodName,
      rowCount: parsed.rows.length,
      archivedAs: archiveName,
    });
  } catch (err) {
    if (began) await client.query('ROLLBACK');
    console.error('[driver-payroll] import', err);
    const msg = err.message || 'خطا در بارگذاری حقوق';
    return res.status(err.message?.includes('ستون') ? 400 : 500).json({ message: msg });
  } finally {
    client.release();
  }
}

module.exports = {
  listImports,
  importFromExcel,
};