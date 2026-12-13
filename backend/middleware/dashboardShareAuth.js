const { authenticateToken } = require('./authMiddleware');
const { resolveActiveShare } = require('../services/dashboardShareService');

function extractShareKey(req) {
  const header = req.headers['x-dashboard-share'];
  if (header) return String(header).trim();
  const q = req.query?.k || req.query?.key || req.query?.shareKey;
  if (q) return String(q).trim();
  return '';
}

function shareMethodAllowed(req) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return true;
  const url = String(req.originalUrl || req.url || '');
  if (req.method === 'POST' && /\/gps-live\/lookup-(vehicle|driver)(\?|$)/.test(url)) return true;
  return false;
}

function authenticateTokenOrDashboardShare(requiredTabs = []) {
  const need = Array.isArray(requiredTabs) ? requiredTabs : [requiredTabs];
  return async (req, res, next) => {
    const key = extractShareKey(req);
    if (key) {
      try {
        const link = await resolveActiveShare(key);
        if (!link) {
          return res.status(401).json({
            message: 'لینک داشبورد نامعتبر یا باطل شده است.',
            code: 'SHARE_INVALID',
          });
        }
        if (need.length && !need.some((t) => link.allowedTabs.includes(t))) {
          return res.status(403).json({
            message: 'این بخش در لینک اشتراک فعال نیست.',
            code: 'SHARE_TAB_DENIED',
          });
        }
        if (!shareMethodAllowed(req)) {
          return res.status(403).json({
            message: 'لینک داشبورد فقط مشاهده است.',
            code: 'SHARE_READ_ONLY',
          });
        }
        req.dashboardShare = link;
        req.user = {
          id: 'dashboard-share',
          role: 'dashboard_share',
          username: 'dashboard_share',
        };
        return next();
      } catch (err) {
        return res.status(500).json({ message: err?.message || 'خطای لینک داشبورد' });
      }
    }
    return authenticateToken(req, res, next);
  };
}

function authorizeRoleOrShare(allowedRoles) {
  return (req, res, next) => {
    if (req.dashboardShare) return next();
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ message: 'Forbidden: You do not have the required role.' });
    }
    next();
  };
}

module.exports = {
  authenticateTokenOrDashboardShare,
  authorizeRoleOrShare,
  extractShareKey,
};