'use strict';

const fs = require('fs');
const path = require('path');
const pool = require('../db');
const { parseBolCostWorkbook } = require('../services/bolCost/bolExcelImport');
const { decodeMultipartFilename } = require('../utils/uploadFilename');

const UPLOAD_DIR = path.join(__dirname, '..', 'uploads', 'bol-costs');
function ensureDir() {
  if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

async function fetchStoredDateRange() {
  const { rows } = await pool.query(`
    SELECT
      MIN(bol_date_norm) AS date_from,
      MAX(bol_date_norm) AS date_to,
      COUNT(*)::int AS row_count
    FROM bol_cost_rows
    WHERE bol_date_norm IS NOT NULL AND TRIM(bol_date_norm) <> ''
  `);
  const r = rows[0] || {};
  return {
    rowCount: Number(r.row_count) || 0,
    storedDateFrom: r.date_from || null,
    storedDateTo: r.date_to || null,
  };
}

async function listImports(req, res) {
  try {
    const { rows } = await pool.query(`
      SELECT * FROM bol_cost_imports ORDER BY uploaded_at DESC LIMIT 30
    `);
    const range = await fetchStoredDateRange();
    const count = await pool.query('SELECT COUNT(*)::int AS c FROM bol_cost_rows');
    res.json({
      imports: rows,
      rowCount: count.rows[0]?.c || 0,
      storedDateFrom: range.storedDateFrom,
      storedDateTo: range.storedDateTo,
    });
  } catch (e) {
    console.error('[bol-cost] listImports', e);
    res.status(500).json({ message: 'خطا در خواندن وضعیت هزینه بارنامه' });
  }
}

async function importFromExcel(req, res) {
  const client = await pool.connect();
  let began = false;
  try {
    if (!req.file?.buffer?.length) {
      return res.status(400).json({ message: 'فایل اکسل ارسال نشده است.' });
    }
    const parsed = parseBolCostWorkbook(req.file.buffer);
    const sourceFilename = decodeMultipartFilename(
      req.body.originalFileName || req.file.originalname
    );
    const uploadedBy = req.user?.username || req.user?.id || null;

    ensureDir();
    const archiveName = `bol-cost-${Date.now()}${path.extname(sourceFilename) || '.xlsx'}`;
    fs.writeFileSync(path.join(UPLOAD_DIR, archiveName), req.file.buffer);

    await client.query('BEGIN');
    began = true;

    const imp = await client.query(
      `
      INSERT INTO bol_cost_imports (source_filename, uploaded_by, row_count)
      VALUES ($1, $2, $3) RETURNING id
      `,
      [sourceFilename, uploadedBy, parsed.rows.length]
    );
    const importId = imp.rows[0].id;

    const insertSql = `
      INSERT INTO bol_cost_rows (
        import_id, truck_ownership, fleet_group, plate_series, truck_plate,
        driver_name, driver_smart_id, driver_national_id,
        bol_number_raw, bol_number_norm, bol_date_raw, bol_date_norm,
        issuer, excel_row_no, shipping_company_cost, base_freight,
        goods_owner, cargo_name, dest_city, origin_city, cargo_value,
        cargo_sender, insurance_vat_amount, total_costs
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24
      )
    `;
    for (const r of parsed.rows) {
      await client.query(insertSql, [
        importId,
        r.truck_ownership,
        r.fleet_group,
        r.plate_series,
        r.truck_plate,
        r.driver_name,
        r.driver_smart_id,
        r.driver_national_id,
        r.bol_number_raw,
        r.bol_number_norm,
        r.bol_date_raw,
        r.bol_date_norm,
        r.issuer,
        r.excel_row_no,
        r.shipping_company_cost,
        r.base_freight,
        r.goods_owner,
        r.cargo_name,
        r.dest_city,
        r.origin_city,
        r.cargo_value,
        r.cargo_sender,
        r.insurance_vat_amount,
        r.total_costs,
      ]);
    }
    await client.query('COMMIT');

    const after = await fetchStoredDateRange();
    const totalRows = await pool.query('SELECT COUNT(*)::int AS c FROM bol_cost_rows');

    return res.json({
      message: 'ردیف‌های جدید به جدول هزینه بارنامه اضافه شد.',
      rowCount: parsed.rows.length,
      totalRowCount: totalRows.rows[0]?.c || 0,
      storedDateFrom: after.storedDateFrom,
      storedDateTo: after.storedDateTo,
      archivedAs: archiveName,
    });
  } catch (err) {
    if (began) await client.query('ROLLBACK');
    console.error('[bol-cost] import', err);
    return res.status(err.message?.includes('ستون') ? 400 : 500).json({
      message: err.message || 'خطا در بارگذاری اکسل',
    });
  } finally {
    client.release();
  }
}

module.exports = { listImports, importFromExcel };