const BASE = (process.env.FMS_API_BASE || 'https://fms.mihan.co.ir').replace(/\/$/, '');

function apiKey() {
  return String(process.env.FMS_API_KEY || '').trim();
}

function normalizePlate(raw) {
  return String(raw || '')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[\s‌]/g, '')
    .replace(/–/g, '-')
    .trim();
}

/** رقم‌های پلاک — برای تطبیق 12ع912-78 با 12-ع-912-78 و 12-912/78 */
function plateDigits(raw) {
  return normalizePlate(raw).replace(/[^0-9]/g, '');
}

/** FMS گاهی شهر را اول می‌گذارد: 21-ع-242-42 ≡ 42ع242-21 */
function plateDigitVariants(raw) {
  const d = plateDigits(raw);
  const m = d.match(/^(\d{2})(\d{3})(\d{2})$/);
  if (!m) return d ? [d] : [];
  return [...new Set([d, `${m[3]}${m[2]}${m[1]}`])];
}

/** فرمت درخواست FMS: همیشه حرف ع — 12-ع-912-78 (ج/ب/… در ناوگان محلی هم ع استعلام می‌شود) */
function toFmsPlate(raw) {
  const s = normalizePlate(raw);
  const m = s.match(/^(\d{2,3})[-/]?(?:[آ-یA-Za-z]+)?[-/]?(\d{3})[-/](\d{2})$/);
  if (m) return `${m[1]}-ع-${m[2]}-${m[3]}`;
  const d = s.match(/^(\d{2,3})[-/](\d{3})[-/](\d{2})$/);
  if (d) return `${d[1]}-ع-${d[2]}-${d[3]}`;
  return s;
}

function normalizeEmp(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  return s.replace(/^0+/, '') || '0';
}

function toGregorianYmd(jalali) {
  const jalaliUtils = require('../../utils/jalali');
  const d = jalaliUtils.parseJalaliDateString(String(jalali || '').replace(/-/g, '/'));
  if (!d) return null;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

async function fmsGet(path, params) {
  const key = apiKey();
  if (!key) {
    const err = new Error('FMS_API_KEY تنظیم نشده است');
    err.code = 'NO_KEY';
    throw err;
  }
  const url = new URL(`${BASE}${path}`);
  for (const [k, v] of Object.entries(params || {})) {
    if (v != null && v !== '') url.searchParams.set(k, String(v));
  }
  const res = await fetch(url, {
    method: 'GET',
    headers: { 'X-API-Key': key, Accept: 'application/json' },
  });
  const text = await res.text();
  let body = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { raw: text };
  }
  if (res.status === 429) {
    const err = new Error('سقف روزانه API ناوگان تمام شد (429)');
    err.code = 'RATE';
    throw err;
  }
  if (!res.ok) {
    const err = new Error(body.message || `FMS HTTP ${res.status}`);
    err.code = 'HTTP';
    err.status = res.status;
    throw err;
  }
  return body;
}

function groupKey(group) {
  return [...group].sort().join(',');
}

async function fetchAllPages(path, params, callState) {
  const items = [];
  let page = 1;
  const pageSize = Math.min(20, Number(process.env.FMS_PAGE_SIZE || 20));
    const maxCalls = callState?.max ?? Number(process.env.FMS_MAX_CALLS_PER_SYNC || 400);
  let calls = 0;
  let incomplete = false;
  while (true) {
    if ((callState ? callState.used : calls) >= maxCalls) {
      incomplete = true;
      break;
    }
    const body = await fmsGet(path, { ...params, page, pageSize });
    calls += 1;
    if (callState) callState.used += 1;
    const batch = Array.isArray(body.items) ? body.items : [];
    items.push(...batch);
    const totalPages = Number(body.totalPages || 1);
    if (page >= totalPages || batch.length === 0) break;
    page += 1;
  }
  return { items, calls, incomplete };
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function fetchBatched(path, extraParams, plates, callState, { skipKeys, onGroup } = {}) {
  if (!plates.length) return { items: [], calls: 0, incomplete: false, groupsTotal: 0, groupsDone: 0 };
  const batchSize = Math.min(40, Number(process.env.FMS_PLATE_BATCH || 40));
  const unique = [...new Set(plates.map(toFmsPlate).filter(Boolean))];
  const groups = chunk(unique, batchSize);
  const skip = skipKeys instanceof Set ? skipKeys : new Set();
  const items = [];
  let calls = 0;
  let groupsDone = 0;
  let incomplete = false;
  for (const group of groups) {
    const key = groupKey(group);
    if (skip.has(key)) {
      groupsDone += 1;
      continue;
    }
    if (callState && callState.used >= callState.max) {
      incomplete = true;
      break;
    }
    const part = await fetchAllPages(path, { ...extraParams, plates: group.join(',') }, callState);
    items.push(...part.items);
    calls += part.calls;
    if (typeof onGroup === 'function') await onGroup(key, part.items);
    groupsDone += 1;
    if (part.incomplete) {
      incomplete = true;
      break;
    }
  }
  if (groupsDone < groups.length) incomplete = true;
  return { items, calls, incomplete, groupsTotal: groups.length, groupsDone };
}

async function fetchVehicleCosts({ plates, startDate, endDate, callState, skipKeys, onGroup }) {
  return fetchBatched(
    '/external-api/v1/vehicle-costs',
    { startDate, endDate, costType: 'all' },
    plates,
    callState,
    { skipKeys, onGroup }
  );
}

async function fetchIncidents({ plates, startDate, endDate, callState, skipKeys, onGroup }) {
  return fetchBatched(
    '/external-api/v1/fleet-incidents',
    { startDate, endDate, status: 'all' },
    plates,
    callState,
    { skipKeys, onGroup }
  );
}

function unclearedPath() {
  return (
    String(process.env.FMS_UNCLEARED_ADMISSIONS_PATH || '').trim() ||
    '/external-api/v1/repair-center-uncleared-admissions'
  );
}

function defaultUnclearedDateRange() {
  const end = new Date();
  const start = new Date(end);
  const days = Math.min(366, Math.max(30, Number(process.env.FMS_UNCLEARED_LOOKBACK_DAYS || 120)));
  start.setUTCDate(start.getUTCDate() - days);
  const fmt = (d) => d.toISOString().slice(0, 10);
  return { startDate: fmt(start), endDate: fmt(end) };
}

/**
 * پذیرش باز (ورود بدون ترخیص) — مسیر از env؛ پارامترها مثل vehicle-costs (plates + بازه)
 */
async function fetchUnclearedAdmissionsBatched(plates, callState) {
  const path = unclearedPath();
  const range = defaultUnclearedDateRange();
  const extra = { ...range };
  const statusParam = String(process.env.FMS_UNCLEARED_STATUS_PARAM || '').trim();
  if (statusParam) extra.status = statusParam;

  try {
    const result = await fetchBatched(path, extra, plates, callState);
    return { ...result, endpointPath: path, endpointMissing: false };
  } catch (e) {
    if (e.status === 404 || /یافت نشد/.test(String(e.message || ''))) {
      return {
        items: [],
        calls: 0,
        incomplete: false,
        endpointMissing: true,
        endpointError: e.message,
        endpointPath: path,
      };
    }
    throw e;
  }
}

module.exports = {
  apiKey,
  normalizePlate,
  plateDigits,
  plateDigitVariants,
  toFmsPlate,
  normalizeEmp,
  toGregorianYmd,
  fetchVehicleCosts,
  fetchIncidents,
  fetchUnclearedAdmissionsBatched,
  unclearedPath,
  groupKey,
  chunk,
};
