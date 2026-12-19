'use strict';

async function createDriverPayrollTables() {
  const pool = require('../db');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS driver_payroll_imports (
      id BIGSERIAL PRIMARY KEY,
      financial_period_id VARCHAR(64) NOT NULL REFERENCES financial_periods(id) ON DELETE CASCADE,
      period_name VARCHAR(256),
      source_filename TEXT,
      uploaded_by VARCHAR(128),
      uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      row_count INT NOT NULL DEFAULT 0,
      UNIQUE (financial_period_id)
    );
    CREATE INDEX IF NOT EXISTS idx_driver_payroll_imports_period
      ON driver_payroll_imports (financial_period_id);

    CREATE TABLE IF NOT EXISTS driver_payroll_rows (
      id BIGSERIAL PRIMARY KEY,
      financial_period_id VARCHAR(64) NOT NULL REFERENCES financial_periods(id) ON DELETE CASCADE,
      import_id BIGINT NOT NULL REFERENCES driver_payroll_imports(id) ON DELETE CASCADE,
      personnel_code_raw TEXT,
      personnel_code_norm VARCHAR(32) NOT NULL,
      driver_name TEXT,
      gross_salary_benefits BIGINT NOT NULL DEFAULT 0,
      insurance_employee_7 BIGINT NOT NULL DEFAULT 0,
      total_deductions BIGINT NOT NULL DEFAULT 0,
      net_pay BIGINT NOT NULL DEFAULT 0,
      insurance_employer_23 BIGINT NOT NULL DEFAULT 0,
      company_gross_pay BIGINT NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_driver_payroll_rows_period_emp
      ON driver_payroll_rows (financial_period_id, personnel_code_norm);
  `);
}

module.exports = { createDriverPayrollTables, runMigration: createDriverPayrollTables };