const pool = require('../db');

async function createDashboardShareTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS dashboard_share_links (
      id VARCHAR(64) PRIMARY KEY,
      token_hash VARCHAR(64) NOT NULL UNIQUE,
      token_prefix VARCHAR(12) NOT NULL,
      allowed_tabs JSONB NOT NULL DEFAULT '[]'::jsonb,
      created_by VARCHAR(255),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      revoked_at TIMESTAMPTZ
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_dashboard_share_active
    ON dashboard_share_links (revoked_at)
  `);
}

module.exports = { createDashboardShareTable, runMigration: createDashboardShareTable };