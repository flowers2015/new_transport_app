/**
 * جداول داشبورد «عملکرد ترابری سنگین» — فقط دورهٔ بسته/بایگانی
 * به freight_announcements زنده و جداول مالی موجود دست نمی‌زند.
 */
require('dotenv').config();
const pool = require('../db');

async function createHeavyPerformanceTables() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(`
      CREATE TABLE IF NOT EXISTS heavy_perf_tours (
        id VARCHAR(64) PRIMARY KEY,
        period_id VARCHAR(255) NOT NULL,
        source_calculation_id VARCHAR(255) NOT NULL,
        announcement_id VARCHAR(255),
        announcement_code VARCHAR(255),
        role VARCHAR(20) NOT NULL DEFAULT 'main',
        driver_id VARCHAR(255),
        employee_id VARCHAR(50),
        driver_name VARCHAR(255),
        vehicle_plate VARCHAR(64),
        vehicle_code VARCHAR(64),
        vehicle_type VARCHAR(128),
        vehicle_category VARCHAR(32),
        bill_of_lading_date VARCHAR(64),
        bill_of_lading_number VARCHAR(128),
        loading_date VARCHAR(64),
        destinations TEXT,
        line_type VARCHAR(64),
        kilometers INTEGER NOT NULL DEFAULT 0,
        approved_kilometers INTEGER NOT NULL DEFAULT 0,
        excess_kilometers INTEGER NOT NULL DEFAULT 0,
        has_return BOOLEAN NOT NULL DEFAULT FALSE,
        has_return_bill BOOLEAN NOT NULL DEFAULT FALSE,
        has_helper BOOLEAN NOT NULL DEFAULT FALSE,
        tour_total_cost INTEGER NOT NULL DEFAULT 0,
        paid_to_driver_rial INTEGER NOT NULL DEFAULT 0,
        food_cost INTEGER NOT NULL DEFAULT 0,
        fuel_cost INTEGER NOT NULL DEFAULT 0,
        toll_cost INTEGER NOT NULL DEFAULT 0,
        loading_cost INTEGER NOT NULL DEFAULT 0,
        return_cargo_cost INTEGER NOT NULL DEFAULT 0,
        return_inter_branch_cost INTEGER NOT NULL DEFAULT 0,
        return_bill_cost INTEGER NOT NULL DEFAULT 0,
        multi_unload_cost INTEGER NOT NULL DEFAULT 0,
        excess_mission_cost INTEGER NOT NULL DEFAULT 0,
        helper_cost INTEGER NOT NULL DEFAULT 0,
        bill_of_lading_cost INTEGER NOT NULL DEFAULT 0,
        commission_or_allowance INTEGER NOT NULL DEFAULT 0,
        event_overspeed_count INTEGER NOT NULL DEFAULT 0,
        event_offroute_count INTEGER NOT NULL DEFAULT 0,
        events_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (period_id, source_calculation_id, role)
      )
    `);
    await client.query(`
      ALTER TABLE heavy_perf_tours
        ALTER COLUMN bill_of_lading_date TYPE VARCHAR(64),
        ALTER COLUMN loading_date TYPE VARCHAR(64)
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS heavy_perf_tours_emp_period_idx
        ON heavy_perf_tours (employee_id, period_id)
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS heavy_perf_tours_plate_period_idx
        ON heavy_perf_tours (vehicle_plate, period_id)
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS heavy_perf_tours_period_idx
        ON heavy_perf_tours (period_id)
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS heavy_perf_driver_periods (
        id VARCHAR(64) PRIMARY KEY,
        period_id VARCHAR(255) NOT NULL,
        employee_id VARCHAR(50) NOT NULL,
        driver_id VARCHAR(255),
        driver_name VARCHAR(255),
        dominant_category VARCHAR(32),
        is_mixed_category BOOLEAN NOT NULL DEFAULT FALSE,
        tour_count INTEGER NOT NULL DEFAULT 0,
        helper_tour_count INTEGER NOT NULL DEFAULT 0,
        kilometers INTEGER NOT NULL DEFAULT 0,
        helper_kilometers INTEGER NOT NULL DEFAULT 0,
        km_per_tour INTEGER NOT NULL DEFAULT 0,
        return_tour_count INTEGER NOT NULL DEFAULT 0,
        return_tour_percent NUMERIC(6,1) NOT NULL DEFAULT 0,
        paid_to_driver_rial INTEGER NOT NULL DEFAULT 0,
        plate_count INTEGER NOT NULL DEFAULT 0,
        plates TEXT,
        event_overspeed_count INTEGER NOT NULL DEFAULT 0,
        event_offroute_count INTEGER NOT NULL DEFAULT 0,
        peer_count INTEGER NOT NULL DEFAULT 0,
        percentile NUMERIC(6,1),
        band VARCHAR(20),
        rank_eligible BOOLEAN NOT NULL DEFAULT FALSE,
        fms_admission_count INTEGER,
        fms_repair_cost BIGINT,
        fms_incident_count INTEGER,
        rebuilt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (period_id, employee_id)
      )
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS heavy_perf_dp_emp_idx
        ON heavy_perf_driver_periods (employee_id)
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS heavy_perf_dp_period_cat_idx
        ON heavy_perf_driver_periods (period_id, dominant_category)
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS heavy_perf_vehicle_costs (
        id VARCHAR(64) PRIMARY KEY,
        period_id VARCHAR(255) NOT NULL,
        plate VARCHAR(64) NOT NULL,
        plate_digits VARCHAR(32),
        repair_center_admission_id VARCHAR(64),
        parts_cost BIGINT,
        activities_cost BIGINT,
        repair_duration_minutes INTEGER,
        downtime_hours NUMERIC(10,2),
        downtime_days NUMERIC(10,2),
        receiver_personnel_code VARCHAR(50),
        receiver_full_name VARCHAR(255),
        matched_employee_id VARCHAR(50),
        fetched_at TIMESTAMPTZ,
        UNIQUE (period_id, repair_center_admission_id)
      )
    `);
    for (const spec of [
      'plate_digits VARCHAR(32)',
      'downtime_hours NUMERIC(10,2)',
      'downtime_days NUMERIC(10,2)',
      'matched_employee_id VARCHAR(50)',
    ]) {
      try {
        await client.query(`ALTER TABLE heavy_perf_vehicle_costs ADD COLUMN ${spec}`);
      } catch (e) {
        if (e.code !== '42701') throw e;
      }
    }
    await client.query(`
      CREATE INDEX IF NOT EXISTS heavy_perf_vc_plate_idx
        ON heavy_perf_vehicle_costs (plate, period_id)
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS heavy_perf_incidents (
        id VARCHAR(64) PRIMARY KEY,
        period_id VARCHAR(255) NOT NULL,
        plate VARCHAR(64),
        plate_digits VARCHAR(32),
        incident_key VARCHAR(255) NOT NULL,
        incident_time TIMESTAMPTZ,
        province_name VARCHAR(128),
        city_name VARCHAR(128),
        damage_status_title VARCHAR(128),
        incident_status_title VARCHAR(128),
        incident_status_code VARCHAR(64),
        driver_full_name VARCHAR(255),
        driver_personnel_code VARCHAR(50),
        in_period_range BOOLEAN NOT NULL DEFAULT TRUE,
        fetched_at TIMESTAMPTZ,
        UNIQUE (period_id, incident_key)
      )
    `);
    for (const spec of ['plate_digits VARCHAR(32)', 'in_period_range BOOLEAN DEFAULT TRUE']) {
      try {
        await client.query(`ALTER TABLE heavy_perf_incidents ADD COLUMN ${spec}`);
      } catch (e) {
        if (e.code !== '42701') throw e;
      }
    }
    await client.query(`
      CREATE INDEX IF NOT EXISTS heavy_perf_inc_emp_idx
        ON heavy_perf_incidents (driver_personnel_code, period_id)
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS heavy_perf_inc_plate_idx
        ON heavy_perf_incidents (plate, period_id)
    `);

    await client.query('COMMIT');
    console.log('✅ heavy_perf_* tables ready');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('❌ create_heavy_performance_tables failed:', err);
    throw err;
  } finally {
    client.release();
  }
}

if (require.main === module) {
  createHeavyPerformanceTables()
    .then(async () => {
      const { rebuildAllClosedPeriods } = require('../services/heavyPerformance/rebuildHeavyPerformance');
      const stats = await rebuildAllClosedPeriods();
      console.log('✅ heavy performance rebuild:', stats);
      process.exit(0);
    })
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}

module.exports = createHeavyPerformanceTables;
