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

/** فرمت درخواست FMS: 12-ع-912-78 */
function toFmsPlate(raw) {
  const s = normalizePlate(raw);
  const m = s.match(/^(\d{2,3})[-/]?([آ-یA-Za-z])?[-/]?(\d{3})[-/](\d{2})$/);
  if (m && m[2]) return `${m[1]}-${m[2]}-${m[3]}-${m[4]}`;
  const d = s.match(/^(\d{2,3})[-/](\d{3})[-/](\d{2})$/);
  if (d) return `${d[1]}-${d[2]}-${d[3]}`;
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

async function fetchAllPages(path, params, callState) {
  const items = [];
  let page = 1;
  const pageSize = Math.min(20, Number(process.env.FMS_PAGE_SIZE || 20));
  const maxCalls = callState?.max ?? Number(process.env.FMS_MAX_CALLS_PER_SYNC || 80);
  let calls = 0;
  while ((callState ? callState.used : calls) < maxCalls) {
    const body = await fmsGet(path, { ...params, page, pageSize });
    calls += 1;
    if (callState) callState.used += 1;
    const batch = Array.isArray(body.items) ? body.items : [];
    items.push(...batch);
    const totalPages = Number(body.totalPages || 1);
    if (page >= totalPages || batch.length === 0) break;
    page += 1;
  }
  return { items, calls };
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function fetchBatched(path, extraParams, plates, callState) {
  if (!plates.length) return { items: [], calls: 0 };
  const batchSize = Math.min(40, Number(process.env.FMS_PLATE_BATCH || 40));
  const unique = [...new Set(plates.map(toFmsPlate).filter(Boolean))];
  const items = [];
  let calls = 0;
  for (const group of chunk(unique, batchSize)) {
    if (callState && callState.used >= callState.max) break;
    const part = await fetchAllPages(path, { ...extraParams, plates: group.join(',') }, callState);
    items.push(...part.items);
    calls += part.calls;
  }
  return { items, calls };
}

async function fetchVehicleCosts({ plates, startDate, endDate, callState }) {
  return fetchBatched(
    '/external-api/v1/vehicle-costs',
    { startDate, endDate, costType: 'all' },
    plates,
    callState
  );
}

async function fetchIncidents({ plates, startDate, endDate, callState }) {
  return fetchBatched(
    '/external-api/v1/fleet-incidents',
    { startDate, endDate, status: 'all' },
    plates,
    callState
  );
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
};
