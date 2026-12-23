const pool = require('../db');

async function addExcessiveStopDelayNoteKind() {
  await pool.query(`
    ALTER TABLE open_tour_delay_notes
      DROP CONSTRAINT IF EXISTS open_tour_delay_notes_card_chk
  `);
  await pool.query(`
    ALTER TABLE open_tour_delay_notes
      ADD CONSTRAINT open_tour_delay_notes_card_chk
      CHECK (card_kind IN (
        'over_approved',
        'tour_started_stuck_depot',
        'dairy_load_done_no_tour',
        'excessive_offcampus_stop',
        'temp_drop'
      ))
  `);
}

module.exports = {
  addExcessiveStopDelayNoteKind,
  runMigration: addExcessiveStopDelayNoteKind,
};
