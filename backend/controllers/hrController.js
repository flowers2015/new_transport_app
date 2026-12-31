'use strict';

const fs = require('fs');
const path = require('path');
const pool = require('../db');
const {
  parseHrWorkbookFile,
  recoveredLeftDate,
  HR_UPLOAD_DIR,
  HR_CURRENT_FILENAME,
} = require('../services/hr/hrExcelImport');
const {
  computeDashboardStats,
  listMonthEvents,
  listMonthEventsBoth,
  listActiveFacet,
  listRangeEvents,
} = require('../services/hr/hrDashboardStats');

const HR_VIEW_ROLES = ['admin', 'transport_user', 'personal_transport_user'];

function ensureUploadDir() {
  if (!fs.existsSync(HR_UPLOAD_DIR)) {
    fs.mkdirSync(HR_UPLOAD_DIR, { recursive: true });
  }
}

async function importHrFromExcel(req, res) {
  const client = await pool.connect();
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'فایلی ارسال نشده است' });
    }

    const parsed = parseHrWorkbookFile(req.file.path);
    if (!parsed.employees.length) {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({ message: 'هیچ ردیف معتبری در فایل نیست', errors: parsed.errors });
    }

    await client.query('BEGIN');
    await client.query('DELETE FROM hr_employees');

    const insertSql = `
      INSERT INTO hr_employees (
        employee_code, employee_id, first_name, last_name, full_name, father_name,
        national_id, mobile, tel, address, gender,
        department_title, organization_name, post_title, work_location_title,
        education_degree, education_field, is_active, is_active_title, is_married_title,
        birth_date_shamsi, hire_date, left_date, personnel_kind, driver_fleet, raw_row
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26
      )
    `;

    for (const e of parsed.employees) {
      await client.query(insertSql, [
        e.employee_code,
        e.employee_id,
        e.first_name,
        e.last_name,
        e.full_name,
        e.father_name,
        e.national_id,
        e.mobile,
        e.tel,
        e.address,
        e.gender,
        e.department_title,
        e.organization_name,
        e.post_title,
        e.work_location_title,
        e.education_degree,
        e.education_field,
        e.is_active,
        e.is_active_title,
        e.is_married_title,
        e.birth_date_shamsi,
        e.hire_date,
        e.left_date,
        e.personnel_kind,
        e.driver_fleet,
        JSON.stringify(e.raw_row),
      ]);
    }

    await client.query(
      `UPDATE hr_import_meta SET
         imported_at = NOW(),
         imported_by_user_id = $1,
         source_filename = $2,
         row_count = $3
       WHERE id = 1`,
      [req.user?.id || null, req.file.originalname || HR_CURRENT_FILENAME, parsed.employees.length]
    );

    await client.query('COMMIT');

    fs.unlinkSync(req.file.path);
    ensureUploadDir();
    const dest = path.join(HR_UPLOAD_DIR, HR_CURRENT_FILENAME);
    /* نسخهٔ ذخیره‌شده در importHrFromExcelWithStore از قبل در hr-current.xlsx است */

    return res.json({
      message: 'بارگذاری منابع انسانی انجام شد',
      inserted: parsed.employees.length,
      skippedErrors: parsed.errors.length,
      errors: parsed.errors.slice(0, 20),
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[HR import]', err);
    if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    return res.status(500).json({ message: 'خطا در بارگذاری اکسل HR' });
  } finally {
    client.release();
  }
}

/** ذخیرهٔ کپی فایل قبل از unlink در import */
async function importHrFromExcelWithStore(req, res) {
  ensureUploadDir();
  const dest = path.join(HR_UPLOAD_DIR, HR_CURRENT_FILENAME);
  if (req.file?.path && fs.existsSync(req.file.path)) {
    if (fs.existsSync(dest)) fs.unlinkSync(dest);
    fs.copyFileSync(req.file.path, dest);
    req.storedHrPath = dest;
  }
  return importHrFromExcel(req, res);
}

async function fetchAllEmployees() {
  const { rows } = await pool.query(`
    SELECT
      employee_code, employee_id, first_name, last_name, full_name,
      department_title, post_title, education_degree, is_active, is_married_title,
      birth_date_shamsi, hire_date::text AS hire_date, left_date::text AS left_date,
      personnel_kind, driver_fleet, raw_row
    FROM hr_employees
  `);
  return rows.map((r) => {
    const hireDate = r.hire_date ? r.hire_date.slice(0, 10) : null;
    const storedLeft = r.left_date ? r.left_date.slice(0, 10) : null;
    return {
      ...r,
      hire_date: hireDate,
      left_date: recoveredLeftDate(storedLeft, r.is_active, r.raw_row),
      raw_row: undefined,
    };
  });
}

async function getMeta(req, res) {
  try {
    const { rows } = await pool.query('SELECT * FROM hr_import_meta WHERE id = 1');
    const meta = rows[0] || null;
    const count = await pool.query('SELECT COUNT(*)::int AS c FROM hr_employees');
    return res.json({
      meta,
      employeeCount: count.rows[0]?.c || 0,
    });
  } catch (err) {
    console.error('[HR meta]', err);
    return res.status(500).json({ message: 'خطا در خواندن وضعیت HR' });
  }
}

async function getDashboardStats(req, res) {
  try {
    const segment = req.query.segment === 'administrative' ? 'administrative' : 'driver';
    const dg = String(req.query.driverGroup || 'main').trim();
    const driverGroup = dg === 'light' ? 'light' : 'main';
    const rangeStart = req.query.rangeStart ? String(req.query.rangeStart) : null;
    const rangeEnd = req.query.rangeEnd ? String(req.query.rangeEnd) : null;

    const rows = await fetchAllEmployees();
    if (!rows.length) {
      return res.json({
        empty: true,
        message: 'داده‌ای بارگذاری نشده است',
        stats: null,
      });
    }

    const stats = computeDashboardStats(rows, {
      segment,
      driverGroup,
      rangeStart,
      rangeEnd,
    });

    return res.json({ empty: false, stats });
  } catch (err) {
    console.error('[HR stats]', err);
    return res.status(500).json({ message: 'خطا در محاسبه آمار HR' });
  }
}

function parseSegmentDriverGroup(req) {
  const segment = req.query.segment === 'administrative' ? 'administrative' : 'driver';
  const dg = String(req.query.driverGroup || 'main').trim();
  const driverGroup = dg === 'light' ? 'light' : 'main';
  return { segment, driverGroup };
}

async function getRangeEvents(req, res) {
  try {
    const { segment, driverGroup } = parseSegmentDriverGroup(req);
    const kind = String(req.query.kind || '').trim();
    const allowed = ['hires', 'exits', 'active', 'inactive'];
    if (!allowed.includes(kind)) {
      return res.status(400).json({ message: 'kind نامعتبر' });
    }
    const rangeStart = req.query.rangeStart ? String(req.query.rangeStart) : null;
    const rangeEnd = req.query.rangeEnd ? String(req.query.rangeEnd) : null;
    if ((kind === 'hires' || kind === 'exits' || kind === 'inactive') && (!rangeStart || !rangeEnd)) {
      return res.status(400).json({ message: 'بازه تاریخ لازم است' });
    }
    const rows = await fetchAllEmployees();
    const people = listRangeEvents(rows, {
      segment,
      driverGroup,
      rangeStart,
      rangeEnd,
      kind,
    });
    return res.json({ kind, rangeStart, rangeEnd, people });
  } catch (err) {
    console.error('[HR range events]', err);
    return res.status(500).json({ message: 'خطا در جزئیات بازه' });
  }
}

async function getActiveFacet(req, res) {
  try {
    const { segment, driverGroup } = parseSegmentDriverGroup(req);
    const facet = String(req.query.facet || '').trim();
    const value = req.query.value != null ? String(req.query.value) : '';
    const allowed = ['marriage', 'age', 'education'];
    if (!allowed.includes(facet) || !value) {
      return res.status(400).json({ message: 'facet یا value نامعتبر' });
    }
    const rows = await fetchAllEmployees();
    const people = listActiveFacet(rows, { segment, driverGroup, facet, value });
    return res.json({ facet, value, people });
  } catch (err) {
    console.error('[HR active facet]', err);
    return res.status(500).json({ message: 'خطا در جزئیات فیلتر' });
  }
}

async function getMonthEventsBoth(req, res) {
  try {
    const { segment, driverGroup } = parseSegmentDriverGroup(req);
    const ym = String(req.query.ym || '').trim();
    if (!/^\d{4}-\d{2}$/.test(ym)) {
      return res.status(400).json({ message: 'پارامتر ym نامعتبر است' });
    }
    const rows = await fetchAllEmployees();
    const { hires, exits } = listMonthEventsBoth(rows, { segment, driverGroup, ym, kind: 'hires' });
    const [jy, jm] = ym.split('-');
    return res.json({
      ym,
      label: `${jy}/${jm}`,
      hires,
      exits,
    });
  } catch (err) {
    console.error('[HR month events both]', err);
    return res.status(500).json({ message: 'خطا در جزئیات ماه' });
  }
}

async function getMonthEvents(req, res) {
  try {
    const { segment, driverGroup } = parseSegmentDriverGroup(req);
    const kind = req.query.kind === 'exits' ? 'exits' : 'hires';
    const ym = String(req.query.ym || '').trim();
    if (!/^\d{4}-\d{2}$/.test(ym)) {
      return res.status(400).json({ message: 'پارامتر ym نامعتبر است' });
    }
    const rows = await fetchAllEmployees();
    const people = listMonthEvents(rows, { segment, driverGroup, ym, kind });
    const [jy, jm] = ym.split('-');
    return res.json({
      ym,
      label: `${jy}/${jm}`,
      kind,
      people,
    });
  } catch (err) {
    console.error('[HR month events]', err);
    return res.status(500).json({ message: 'خطا در جزئیات ماه' });
  }
}

module.exports = {
  HR_VIEW_ROLES,
  importHrFromExcel: importHrFromExcelWithStore,
  getMeta,
  getDashboardStats,
  getMonthEvents,
  getMonthEventsBoth,
  getActiveFacet,
  getRangeEvents,
};