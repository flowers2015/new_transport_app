'use strict';

const pool = require('../db');

async function createHrEmployeesTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS hr_import_meta (
      id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      imported_at TIMESTAMPTZ,
      imported_by_user_id VARCHAR(255),
      source_filename TEXT,
      row_count INTEGER DEFAULT 0
    );
  `);

  await pool.query(`
    INSERT INTO hr_import_meta (id) VALUES (1)
    ON CONFLICT (id) DO NOTHING;
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS hr_employees (
      id SERIAL PRIMARY KEY,
      employee_code VARCHAR(32) NOT NULL,
      employee_id VARCHAR(64),
      first_name TEXT,
      last_name TEXT,
      full_name TEXT,
      father_name TEXT,
      national_id VARCHAR(32),
      mobile TEXT,
      tel TEXT,
      address TEXT,
      gender TEXT,
      department_title TEXT,
      organization_name TEXT,
      post_title TEXT,
      work_location_title TEXT,
      education_degree TEXT,
      education_field TEXT,
      is_active BOOLEAN NOT NULL DEFAULT FALSE,
      is_active_title TEXT,
      is_married_title TEXT,
      birth_date_shamsi TEXT,
      hire_date DATE,
      left_date DATE,
      personnel_kind VARCHAR(24) NOT NULL DEFAULT 'administrative',
      driver_fleet VARCHAR(24),
      raw_row JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_hr_employees_code ON hr_employees (employee_code);
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_hr_employees_kind ON hr_employees (personnel_kind);
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_hr_employees_active ON hr_employees (is_active);
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_hr_employees_hire ON hr_employees (hire_date);
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_hr_employees_left ON hr_employees (left_date);
  `);
}

module.exports = { createHrEmployeesTable };