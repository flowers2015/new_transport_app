const pool = require('../db');

async function createDriverAppTables() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS driver_app_trips (
      id VARCHAR(64) PRIMARY KEY,
      announcement_id VARCHAR(64) NOT NULL,
      bill_of_lading_number VARCHAR(80) NOT NULL,
      phone_norm VARCHAR(20) NOT NULL,
      token_hash VARCHAR(128) NOT NULL,
      confirm_status VARCHAR(20) NOT NULL DEFAULT 'pending',
      confirmed_at TIMESTAMPTZ,
      mismatch_at TIMESTAMPTZ,
      tracking_started_at TIMESTAMPTZ,
      tracking_ended_at TIMESTAMPTZ,
      end_reason VARCHAR(64),
      point_count INTEGER NOT NULL DEFAULT 0,
      last_lat DOUBLE PRECISION,
      last_lng DOUBLE PRECISION,
      last_accuracy DOUBLE PRECISION,
      last_at TIMESTAMPTZ,
      location_requested_at TIMESTAMPTZ,
      last_app_seen_at TIMESTAMPTZ,
      last_permission_state VARCHAR(32),
      last_fail_reason VARCHAR(80),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT driver_app_trips_confirm_chk
        CHECK (confirm_status IN ('pending', 'confirmed', 'mismatch'))
    )
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS driver_app_trips_ann_phone_uidx
    ON driver_app_trips (announcement_id, phone_norm)
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS driver_app_trips_token_idx
    ON driver_app_trips (token_hash)
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS driver_app_trips_active_idx
    ON driver_app_trips (confirm_status, tracking_ended_at, last_at DESC)
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS driver_app_points (
      id BIGSERIAL PRIMARY KEY,
      trip_id VARCHAR(64) NOT NULL REFERENCES driver_app_trips(id) ON DELETE CASCADE,
      lat DOUBLE PRECISION NOT NULL,
      lng DOUBLE PRECISION NOT NULL,
      accuracy DOUBLE PRECISION,
      speed_kmh DOUBLE PRECISION,
      recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS driver_app_points_trip_time_idx
    ON driver_app_points (trip_id, recorded_at DESC)
  `);
  await pool.query(`ALTER TABLE driver_app_points ADD COLUMN IF NOT EXISTS speed_kmh DOUBLE PRECISION`);
  await pool.query(`ALTER TABLE driver_app_points ADD COLUMN IF NOT EXISTS zone_name VARCHAR(255)`);
  await pool.query(`ALTER TABLE driver_app_points ADD COLUMN IF NOT EXISTS zone_status VARCHAR(32)`);
  await pool.query(`ALTER TABLE driver_app_trips ADD COLUMN IF NOT EXISTS last_speed_kmh DOUBLE PRECISION`);
  await pool.query(`ALTER TABLE driver_app_trips ADD COLUMN IF NOT EXISTS last_zone_name VARCHAR(255)`);
  await pool.query(`ALTER TABLE driver_app_trips ADD COLUMN IF NOT EXISTS last_zone_status VARCHAR(32)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS driver_app_installs (
      device_id VARCHAR(80) PRIMARY KEY,
      version_code INTEGER,
      first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

module.exports = { createDriverAppTables };
