const { DASHBOARD_SHARE_TABS, defaultTabIds } = require('../config/dashboardShareTabs');
const {
  getActiveLink,
  resolveActiveShare,
  rotateToken,
  updateActiveTabs,
  revokeActive,
} = require('../services/dashboardShareService');

function publicSharePath(token) {
  return `/#/share/dashboard?k=${encodeURIComponent(token)}`;
}

async function getShareSession(req, res) {
  const key =
    req.headers['x-dashboard-share'] || req.query?.k || req.query?.key || req.query?.shareKey;
  const link = await resolveActiveShare(key);
  if (!link) {
    return res.status(401).json({ message: 'لینک نامعتبر یا باطل شده است.', code: 'SHARE_INVALID' });
  }
  return res.json({
    ok: true,
    allowedTabs: link.allowedTabs,
    tokenPrefix: link.tokenPrefix,
  });
}

async function adminGetShare(req, res) {
  try {
    const active = await getActiveLink();
    return res.json({
      catalog: DASHBOARD_SHARE_TABS,
      defaultTabs: defaultTabIds(),
      active: active
        ? {
            id: active.id,
            tokenPrefix: active.token_prefix,
            allowedTabs: active.allowed_tabs,
            createdAt: active.created_at,
            createdBy: active.created_by,
          }
        : null,
    });
  } catch (err) {
    return res.status(500).json({ message: err?.message || 'خطا' });
  }
}

async function adminRotateShare(req, res) {
  try {
    const createdBy = req.user?.username || req.user?.id || null;
    const result = await rotateToken({ tabs: req.body?.tabs, createdBy });
    return res.json({
      token: result.token,
      tokenPrefix: result.token_prefix,
      allowedTabs: result.allowedTabs,
      path: publicSharePath(result.token),
      createdAt: result.created_at,
      notice: 'این کلید فقط همین بار نمایش داده می‌شود. توکن قبلی باطل شد.',
    });
  } catch (err) {
    return res.status(err.status || 500).json({ message: err?.message || 'خطا در ساخت توکن' });
  }
}

async function adminUpdateTabs(req, res) {
  try {
    const row = await updateActiveTabs(req.body?.tabs);
    return res.json({
      tokenPrefix: row.token_prefix,
      allowedTabs: row.allowed_tabs,
      createdAt: row.created_at,
    });
  } catch (err) {
    return res.status(err.status || 500).json({ message: err?.message || 'خطا در ذخیره تب‌ها' });
  }
}

async function adminRevokeShare(req, res) {
  try {
    const prev = await revokeActive();
    return res.json({ ok: true, revoked: Boolean(prev) });
  } catch (err) {
    return res.status(500).json({ message: err?.message || 'خطا در ابطال' });
  }
}

module.exports = {
  getShareSession,
  adminGetShare,
  adminRotateShare,
  adminUpdateTabs,
  adminRevokeShare,
};