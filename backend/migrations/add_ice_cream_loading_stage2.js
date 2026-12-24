const pool = require('../db');

async function addIceCreamLoadingStage2() {
  const client = await pool.connect();
  try {
    const cols = [
      'ADD COLUMN IF NOT EXISTS loading_status_2 VARCHAR(20) DEFAULT NULL',
      'ADD COLUMN IF NOT EXISTS loading_started_at_2 TIMESTAMPTZ DEFAULT NULL',
      'ADD COLUMN IF NOT EXISTS loading_ended_at_2 TIMESTAMPTZ DEFAULT NULL',
      'ADD COLUMN IF NOT EXISTS loading_started_by_2 VARCHAR(255) DEFAULT NULL',
      'ADD COLUMN IF NOT EXISTS loading_ended_by_2 VARCHAR(255) DEFAULT NULL',
    ];
    for (const col of cols) {
      await client.query(`ALTER TABLE freight_announcements ${col}`);
    }
    console.log('OK ice cream loading stage-2 columns');
  } finally {
    client.release();
  }
}

if (require.main === module) {
  addIceCreamLoadingStage2()
    .then(() => process.exit(0))
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}

module.exports = addIceCreamLoadingStage2;
