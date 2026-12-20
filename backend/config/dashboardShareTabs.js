/** کاتالوگ تب‌های قابل اشتراک داشبورد ترابری — تب جدید را فقط اینجا اضافه کنید */
const DASHBOARD_SHARE_TABS = [
  { id: 'hrResources', label: 'منابع انسانی (HR)', defaultOn: false },
  { id: 'freightOps', label: 'تخصیص و کرایه', defaultOn: true },
  { id: 'heavyFleet', label: 'عملکرد ترابری سنگین', defaultOn: true },
  { id: 'freightArchive', label: 'آرشیو اعلام بار', defaultOn: false },
  { id: 'openTours', label: 'تورهای باز', defaultOn: true },
  { id: 'gpsLive', label: 'داشبورد لحظه‌ای GPS', defaultOn: true },
  { id: 'gpsTourExplore', label: 'کاوش تور GPS', defaultOn: false },
  { id: 'performance', label: 'شاخص عملکرد', defaultOn: false },
  { id: 'daily', label: 'آمار روزانه', defaultOn: false },
  { id: 'lines', label: 'آمار تخصیص', defaultOn: false },
  { id: 'representatives', label: 'آمار کرایه پخش/نماینده', defaultOn: false },
  { id: 'analytics', label: 'آنالیز کرایه', defaultOn: false },
];

const ALL_TAB_IDS = DASHBOARD_SHARE_TABS.map((t) => t.id);

function defaultTabIds() {
  return DASHBOARD_SHARE_TABS.filter((t) => t.defaultOn).map((t) => t.id);
}

function sanitizeTabIds(input) {
  const set = new Set(ALL_TAB_IDS);
  const list = Array.isArray(input) ? input : [];
  const out = [];
  for (const raw of list) {
    const id = String(raw || '').trim();
    if (set.has(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

module.exports = {
  DASHBOARD_SHARE_TABS,
  ALL_TAB_IDS,
  defaultTabIds,
  sanitizeTabIds,
};