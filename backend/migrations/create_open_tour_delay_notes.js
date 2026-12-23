const pool = require('../db');

async function createOpenTourDelayNotes() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS open_tour_delay_notes (
      id VARCHAR(64) PRIMARY KEY,
      announcement_id VARCHAR(64) NOT NULL,
      card_kind VARCHAR(64) NOT NULL,
      driver_id VARCHAR(64),
      driver_name VARCHAR(255),
      vehicle_code VARCHAR(64),
      line_type VARCHAR(64),
      justified VARCHAR(16) NOT NULL,
      reason_code VARCHAR(64),
      reason_label VARCHAR(255),
      comment_text TEXT NOT NULL,
      incident_started_at TIMESTAMPTZ NOT NULL,
      tour_ended_at TIMESTAMPTZ,
      duration_until_end_ms BIGINT,
      created_by_user_id VARCHAR(64),
      created_by_name VARCHAR(255),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT open_tour_delay_notes_justified_chk
        CHECK (justified IN ('with_reason', 'no_reason')),
      CONSTRAINT open_tour_delay_notes_card_chk
        CHECK (card_kind IN (
          'over_approved',
          'tour_started_stuck_depot',
          'dairy_load_done_no_tour',
          'excessive_offcampus_stop',
          'temp_drop'
        )),
      CONSTRAINT open_tour_delay_notes_ann_card_uidx UNIQUE (announcement_id, card_kind)
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS open_tour_delay_notes_driver_idx
    ON open_tour_delay_notes (driver_id, created_at DESC)
  `);
}

module.exports = { createOpenTourDelayNotes, runMigration: createOpenTourDelayNotes };
