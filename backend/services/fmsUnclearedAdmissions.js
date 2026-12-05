/**
 * پذیرش‌های تعمیرگاه FMS — ورود ثبت شده، ترخیص/خروج نداده (بدون هزینه در UI)
 */
const pool = require('../db');
const {
  apiKey,
  normalizePlate,
  plateDigits,
  toFmsPlate,
  fetchUnclearedAdmissionsBatched,
} = require('./heavyPerformance/fmsClient');

const CACHE_MS = Math.min(
  60 * 60 * 1000,
  Math.max(60_000, Number(process.env.FMS_UNCLEARED_CACHE_MS || 600_000))
);
let cache = { key: '', at: 0, payload: null };

function pickField(obj, keys) {
  for (const k of keys) {
    if (obj[k] == null || obj[k] === '') continue;
    return obj[k];
  }
  return null;
}

function parseIsoTime(v) {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** رکورد باز: تاریخ/زمان خروج خالی، یا صریحاً ترخیص نشده */
function isUnclearedAdmission(item) {
  if (!item || typeof item !== 'object') return false;

  const discharge = pickField(item, [
    'dischargeDate',
    'dischargeTime',
    'clearanceDate',
    'exitDate',
    'repairCenterDischargeDate',
    'repairCenterDischargeTime',
    'dischargedAt',
    'releaseDate',
  ]);
  if (discharge) return false;

  const explicit = item.isDischarged ?? item.discharged;
  if (explicit === true || explicit === 'true' || explicit === 1) return false;
  if (explicit === false || explicit === 'false' || explicit === 0) return true;

  const st = String(
    item.admissionStatus || item.status || item.statusTitle || item.dischargeStatusTitle || ''
  );
  if (/ترخیص|discharged|closed|بسته/i.test(st)) return false;
  if (/باز|open|in.repair|در حال تعمیر|پذیرش/.test(st) && !/ترخیص/.test(st)) return true;

  const admissionId = pickField(item, [
    'repairCenterAdmissionId',
    'admissionId',
    'repairCenterAdmissionNo',
    'admissionNo',
    'id',
  ]);
  return admissionId != null;
}

function toTehranDisplay(input) {
  if (!input) return { jalali: null, time: null };
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return { jalali: null, time: null };
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Tehran',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(d);
    const get = (t) => parts.find((p) => p.type === t)?.value;
    const y = Number(get('year'));
    const mo = Number(get('month'));
    const da = Number(get('day'));
    const { gregorianToJalali } = require('../utils/jalali');
    const [jy, jm, jd] = gregorianToJalali(y, mo, da);
    const jalali = `${jy}/${String(jm).padStart(2, '0')}/${String(jd).padStart(2, '0')}`;
    const time = `${get('hour')}:${get('minute')}:${get('second')}`;
    return { jalali, time };
  } catch (_) {
    return { jalali: null, time: null };
  }
}

function mapFmsRow(item, plateToResource) {
  const plateRaw = pickField(item, ['plate', 'vehiclePlate', 'plateNumber']) || '';
  const plateNorm = normalizePlate(plateRaw);
  const digits = plateDigits(plateRaw);
  let res =
    plateToResource.get(plateNorm) ||
    plateToResource.get(toFmsPlate(plateRaw)) ||
    (digits ? plateToResource.get(`digits:${digits}`) : null);

  if (!res && digits) {
    for (const [k, v] of plateToResource) {
      if (k.startsWith('digits:') && k.slice(7) === digits) {
        res = v;
        break;
      }
    }
  }

  const admissionId = String(
    pickField(item, [
      'repairCenterAdmissionId',
      'admissionId',
      'repairCenterAdmissionNo',
      'admissionNo',
      'id',
    ]) || ''
  ).trim();

  const admissionIso = parseIsoTime(
    pickField(item, [
      'admissionTime',
      'admissionDate',
      'enterDate',
      'entryDate',
      'repairCenterAdmissionTime',
      'repairCenterAdmissionDate',
      'createdAt',
      'receiveDate',
    ])
  );

  const now = Date.now();
  let hoursOpen = null;
  let daysOpen = null;
  if (admissionIso) {
    const ms = Math.max(0, now - admissionIso.getTime());
    hoursOpen = Math.round((ms / 3600000) * 10) / 10;
    daysOpen = Math.round((ms / 86400000) * 10) / 10;
  }

  return {
    vehicleCode: res?.vehicleCode || null,
    plate: plateNorm || plateRaw || null,
    plateFms: toFmsPlate(plateRaw) || plateRaw,
    admissionId: admissionId || null,
    admissionIso: admissionIso ? admissionIso.toISOString() : null,
    admissionDisplay: toTehranDisplay(admissionIso),
    hoursOpen,
    daysOpen,
    receiverName:
      pickField(item, ['receiverFullName', 'receiverName', 'driverFullName']) || null,
    receiverPersonnelCode:
      pickField(item, ['receiverPersonnelCode', 'receiverCode']) || null,
    repairCenterName:
      pickField(item, ['repairCenterName', 'workshopName', 'centerName']) || null,
    statusLabel:
      pickField(item, ['admissionStatusTitle', 'statusTitle', 'admissionStatus', 'status']) ||
      'ترخیص نشده',
    inGpsResources: Boolean(res),
  };
}

async function loadGpsResourcePlateMap() {
  const { rows } = await pool.query(`
    SELECT
      TRIM(r.vehicle_code::text) AS vehicle_code,
      NULLIF(TRIM(r.plate_number), '') AS plate_number,
      NULLIF(
        TRIM(
          CONCAT(
            v.plate_part1, v.plate_letter, v.plate_part2, '-', v.plate_city_code
          )
        ),
        '-'
      ) AS vehicle_plate
    FROM gps_resources r
    LEFT JOIN vehicles v ON TRIM(v.vehicle_code::text) = TRIM(r.vehicle_code::text)
    WHERE r.is_active = TRUE
  `);

  const map = new Map();
  for (const row of rows) {
    const vehicleCode = row.vehicle_code ? String(row.vehicle_code) : null;
    const candidates = [row.plate_number, row.vehicle_plate].filter(Boolean);
    for (const p of candidates) {
      const norm = normalizePlate(p);
      const fms = toFmsPlate(p);
      const digits = plateDigits(p);
      const payload = { vehicleCode, plate: norm };
      if (norm) map.set(norm, payload);
      if (fms) map.set(fms, payload);
      if (digits) map.set(`digits:${digits}`, payload);
    }
  }
  return { map, resourceCount: rows.length };
}

async function queryUnclearedRepairs({ forceRefresh = false } = {}) {
  if (!apiKey()) {
    return {
      ok: false,
      code: 'NO_KEY',
      message: 'FMS_API_KEY تنظیم نشده است',
      items: [],
      vehicleCount: 0,
      admissionCount: 0,
    };
  }

  const cacheKey = 'gps_resources';
  if (
    !forceRefresh &&
    cache.payload &&
    cache.key === cacheKey &&
    Date.now() - cache.at < CACHE_MS
  ) {
    return { ...cache.payload, fromCache: true };
  }

  const { map: plateToResource, resourceCount } = await loadGpsResourcePlateMap();
  const fmsPlates = [
    ...new Set(
      [...plateToResource.values()]
        .map((x) => x.plate)
        .filter(Boolean)
        .map(toFmsPlate)
    ),
  ];

  if (!fmsPlates.length) {
    const empty = {
      ok: true,
      items: [],
      vehicleCount: 0,
      admissionCount: 0,
      plateCount: 0,
      resourceCount,
      message: 'پلاک فعال در منابع GPS نیست',
      fetchedAt: new Date().toISOString(),
    };
    cache = { key: cacheKey, at: Date.now(), payload: empty };
    return empty;
  }

  const callState = {
    used: 0,
    max: Math.min(120, Number(process.env.FMS_MAX_CALLS_UNCLEARED || 40)),
  };

  let raw = { items: [], incomplete: false, endpointMissing: false, endpointError: null };
  try {
    raw = await fetchUnclearedAdmissionsBatched(fmsPlates, callState);
  } catch (e) {
    const payload = {
      ok: false,
      code: e.code || 'FMS_ERROR',
      message: e.message || 'خطا در استعلام FMS',
      items: [],
      vehicleCount: 0,
      admissionCount: 0,
      plateCount: fmsPlates.length,
      resourceCount,
      fetchedAt: new Date().toISOString(),
    };
    cache = { key: cacheKey, at: Date.now(), payload };
    return payload;
  }

  const openRaw = raw.items.filter(isUnclearedAdmission);
  const mapped = openRaw
    .map((row) => mapFmsRow(row, plateToResource))
    .filter((r) => r.inGpsResources && r.admissionId);

  mapped.sort((a, b) => (b.daysOpen ?? 0) - (a.daysOpen ?? 0));

  const vehicleCodes = new Set(mapped.map((m) => m.vehicleCode).filter(Boolean));

  const payload = {
    ok: !raw.endpointMissing,
    code: raw.endpointMissing ? 'NO_ENDPOINT' : raw.incomplete ? 'PARTIAL' : 'OK',
    message: raw.endpointMissing
      ? raw.endpointError ||
        'مسیر API ترخیص‌نشده از FMS در دسترس نیست — FMS_UNCLEARED_ADMISSIONS_PATH را از پشتیبانی میهن بگیرید'
      : raw.incomplete
        ? 'بخشی از پلاک‌ها به‌خاطر سقف API استعلام نشد'
        : null,
    items: mapped,
    vehicleCount: vehicleCodes.size,
    admissionCount: mapped.length,
    plateCount: fmsPlates.length,
    resourceCount,
    apiCalls: callState.used,
    incomplete: Boolean(raw.incomplete),
    endpointPath: raw.endpointPath,
    fetchedAt: new Date().toISOString(),
  };

  cache = { key: cacheKey, at: Date.now(), payload };
  return payload;
}

module.exports = {
  queryUnclearedRepairs,
  isUnclearedAdmission,
};