const crypto = require('crypto');
const pool = require('../db');
const { defaultTabIds, sanitizeTabIds } = require('../config/dashboardShareTabs');

function hashToken(plain) {
  return crypto.createHash('sha256').update(String(plain), 'utf8').digest('hex');
}

function generatePlainToken() {
  return crypto.randomBytes(24).toString('base64url');
}

async function getActiveLink() {
  const { rows } = await pool.query(
    `
    SELECT id, token_prefix, allowed_tabs, created_by, created_at
    FROM dashboard_share_links
    WHERE revoked_at IS NULL
    ORDER BY created_at DESC
    LIMIT 1
    `
  );
  return rows[0] || null;
}

async function resolveActiveShare(plainToken) {
  const t = String(plainToken || '').trim();
  if (!t || t.length < 16) return null;
  const { rows } = await pool.query(
    `
    SELECT id, allowed_tabs, token_prefix
    FROM dashboard_share_links
    WHERE token_hash = $1 AND revoked_at IS NULL
    LIMIT 1
    `,
    [hashToken(t)]
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    tokenPrefix: row.token_prefix,
    allowedTabs: sanitizeTabIds(row.allowed_tabs),
  };
}

async function revokeAllActive() {
  await pool.query(
    `UPDATE dashboard_share_links SET revoked_at = NOW() WHERE revoked_at IS NULL`
  );
}

async function rotateToken({ tabs, createdBy } = {}) {
  const current = await getActiveLink();
  const allowed = sanitizeTabIds(tabs && tabs.length ? tabs : current?.allowed_tabs || defaultTabIds());
  const plain = generatePlainToken();
  await revokeAllActive();
  const { rows } = await pool.query(
    `
    INSERT INTO dashboard_share_links (id, token_hash, token_prefix, allowed_tabs, created_by)
    VALUES ($1, $2, $3, $4::jsonb, $5)
    RETURNING id, token_prefix, allowed_tabs, created_at
    `,
    [crypto.randomUUID(), hashToken(plain), plain.slice(0, 8), JSON.stringify(allowed), createdBy || null]
  );
  return { ...rows[0], allowedTabs: allowed, token: plain };
}

async function updateActiveTabs(tabs) {
  const allowed = sanitizeTabIds(tabs);
  if (!allowed.length) {
    const err = new Error('حداقل یک تب باید انتخاب شود.');
    err.status = 400;
    throw err;
  }
  const current = await getActiveLink();
  if (!current) {
    const err = new Error('توکن فعالی نیست. ابتدا توکن بسازید.');
    err.status = 400;
    throw err;
  }
  const { rows } = await pool.query(
    `
    UPDATE dashboard_share_links
    SET allowed_tabs = $1::jsonb
    WHERE id = $2 AND revoked_at IS NULL
    RETURNING id, token_prefix, allowed_tabs, created_at
    `,
    [JSON.stringify(allowed), current.id]
  );
  return rows[0];
}

async function revokeActive() {
  const current = await getActiveLink();
  if (!current) return null;
  await revokeAllActive();
  return current;
}

module.exports = {
  getActiveLink,
  resolveActiveShare,
  rotateToken,
  updateActiveTabs,
  revokeActive,
  hashToken,
};