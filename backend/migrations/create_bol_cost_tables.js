'use strict';

async function createBolCostTables() {
  const pool = require('../db');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS bol_cost_imports (
      id BIGSERIAL PRIMARY KEY,
      source_filename TEXT,
      uploaded_by VARCHAR(128),
      uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      row_count INT NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS bol_cost_rows (
      id BIGSERIAL PRIMARY KEY,
      import_id BIGINT NOT NULL REFERENCES bol_cost_imports(id) ON DELETE CASCADE,
      truck_ownership TEXT,
      fleet_group TEXT,
      plate_series TEXT,
      truck_plate TEXT,
      driver_name TEXT,
      driver_smart_id TEXT,
      driver_national_id TEXT,
      bol_number_raw TEXT,
      bol_number_norm VARCHAR(64) NOT NULL,
      bol_date_raw TEXT,
      bol_date_norm VARCHAR(32),
      issuer TEXT,
      excel_row_no TEXT,
      shipping_company_cost BIGINT NOT NULL DEFAULT 0,
      base_freight BIGINT NOT NULL DEFAULT 0,
      goods_owner TEXT,
      cargo_name TEXT,
      dest_city TEXT,
      origin_city TEXT,
      cargo_value BIGINT NOT NULL DEFAULT 0,
      cargo_sender TEXT,
      insurance_vat_amount BIGINT NOT NULL DEFAULT 0,
      total_costs BIGINT NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_bol_cost_rows_date ON bol_cost_rows (bol_date_norm);
    CREATE INDEX IF NOT EXISTS idx_bol_cost_rows_bol ON bol_cost_rows (bol_number_norm);
  `);
}

module.exports = { createBolCostTables, runMigration: createBolCostTables };