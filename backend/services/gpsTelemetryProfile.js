/**
 * پروفایل تله‌متری بر اساس مدل GPS (بدون برند خودرو)
 * BCE → can_odo | Teltonika 640/641 → io192 | Teltonika 920 → io16
 */
const MAX_ODO_KM = 3_000_000;

/** آستانه سرعت/ولتاژ — روشن و در حرکت: سرعت > ۱۴؛ توقف روشن: ≤۱۴ و ولتاژ ≥۲۷؛ خاموش: ≤۱۴ و ولتاژ <۲۶٫۵ */
const MOTION_SPEED_MOVING_MIN = 14;
const ENGINE_SUPPLY_VOLT_ON_MIN = 27;
const ENGINE_SUPPLY_VOLT_OFF_MAX = 26.5;

function safeFloat(value, defaultValue = null) {
  if (value === null || value === undefined || value === '') return defaultValue;
  const n = Number(value);
  return Number.isFinite(n) ? n : defaultValue;
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

/** مسافت تجمعی IO تلتونیکا: متر + overflow امضادار */
function normalizeIoDistanceKm(raw) {
  let n = safeFloat(raw);
  if (n == null) return null;
  if (n < 0) n = n >>> 0;
  if (n <= 0) return null;
  let km = n > 10_000 ? n / 1000 : n;
  if (km <= 0 || km > MAX_ODO_KM) return null;
  return round1(km);
}

function normalizeCanOdoKm(raw) {
  const n = safeFloat(raw);
  if (n == null || n <= 0 || n > MAX_ODO_KM) return null;
  return round1(n);
}

function resolveGpsDeviceKind(gpsModelName) {
  const n = String(gpsModelName || '').toLowerCase();
  if (/bce|fm\s*blue/.test(n)) return 'bce';
  if (/fmb\s*920|fmb920/.test(n)) return 'teltonika920';
  if (/fmb\s*64[01]|fmb640|fmb641|teltonika/.test(n)) return 'teltonika640';
  if (/fmb|fma/.test(n)) return 'teltonika640';
  return 'unknown';
}

function realMileageLabelForKind(kind) {
  if (kind === 'bce') return 'مسافت واقعی (CAN)';
  if (kind === 'teltonika920') return 'مسافت واقعی (IO16)';
  if (kind === 'teltonika640') return 'مسافت واقعی (IO192)';
  return 'مسافت واقعی';
}

function odometerSourceLabel(source) {
  if (!source) return 'ندارد';
  if (source === 'can_odo') return 'CAN';
  if (source === 'io192') return 'IO192';
  if (source === 'io196') return 'IO196';
  if (source === 'io16') return 'IO16';
  if (source === 'odo' || source === 'odor') return 'ODO';
  if (source === 'io12') return 'IO12';
  return String(source).toUpperCase();
}

function tryKey(params, key) {
  if (!params) return null;
  const raw = params[key];
  if (raw === undefined || raw === null || raw === '') return null;
  if (key === 'can_odo') {
    const km = normalizeCanOdoKm(raw);
    return km != null ? { value: km, source: key } : null;
  }
  if (key === 'io192' || key === 'io16' || key === 'io196') {
    const km = normalizeIoDistanceKm(raw);
    return km != null ? { value: km, source: key } : null;
  }
  if (key === 'odo' || key === 'odor') {
    const km = normalizeCanOdoKm(raw) ?? normalizeIoDistanceKm(raw);
    return km != null ? { value: km, source: key } : null;
  }
  return null;
}

function extractOdometerReading(params, gpsModelName) {
  if (!params || typeof params !== 'object') return { value: null, source: null };
  const kind = resolveGpsDeviceKind(gpsModelName);
  const order =
    kind === 'bce'
      ? ['can_odo', 'odo', 'odor']
      : kind === 'teltonika920'
        ? ['io16', 'io192', 'odo']
        : kind === 'teltonika640'
          ? ['io192', 'odo', 'odor']
          : ['can_odo', 'io192', 'io16', 'odo', 'odor'];

  for (const key of order) {
    const hit = tryKey(params, key);
    if (hit) return hit;
  }
  return { value: null, source: null };
}

function extractOdometerCan(params) {
  if (!params || typeof params !== 'object') return null;
  return normalizeCanOdoKm(params.can_odo);
}

function suggestTourMileageSelection(gpsModelName, tour) {
  const kind = resolveGpsDeviceKind(gpsModelName);
  const label = realMileageLabelForKind(kind);
  if (kind === 'bce') {
    if (tour?.mileageCan != null && Number(tour.mileageCan) > 0) {
      return { source: 'can', mileage: Number(tour.mileageCan), labelFa: label };
    }
  } else if (kind === 'teltonika640' || kind === 'teltonika920') {
    if (tour?.mileageGps != null && Number(tour.mileageGps) > 0) {
      return { source: 'gps', mileage: Number(tour.mileageGps), labelFa: label };
    }
  }
  if (tour?.mileageGps != null && Number(tour.mileageGps) > 0) {
    return {
      source: 'gps',
      mileage: Number(tour.mileageGps),
      labelFa: odometerSourceLabel(tour.odometerGpsSource) !== 'ندارد'
        ? `مسافت واقعی (${odometerSourceLabel(tour.odometerGpsSource)})`
        : label,
    };
  }
  if (tour?.mileageCan != null && Number(tour.mileageCan) > 0) {
    return { source: 'can', mileage: Number(tour.mileageCan), labelFa: 'مسافت واقعی (CAN)' };
  }
  const track = tour?.mileageGpsTrack ?? tour?.detailSummary?.mileageGpsTrack;
  if (track != null && Number(track) > 0) {
    return { source: 'track', mileage: Number(track), labelFa: 'مسافت مسیر' };
  }
  return { source: null, mileage: null, labelFa: null };
}

function extractLiveSpeed(params, locSpeed, gpsModelName) {
  const kind = resolveGpsDeviceKind(gpsModelName);
  const king = safeFloat(locSpeed, 0) || 0;
  if (kind === 'bce') {
    const ws = safeFloat(params?.wheel_speed);
    if (ws != null && ws >= 0) return { value: ws, source: 'wheel_speed' };
  }
  if (kind === 'teltonika640' || kind === 'teltonika920') {
    const io80 = safeFloat(params?.io80);
    if (io80 != null && io80 >= 0) return { value: io80, source: 'io80' };
  }
  return { value: king, source: 'king_speed' };
}

function extractEngineRpm(params, gpsModelName) {
  const kind = resolveGpsDeviceKind(gpsModelName);
  if (kind === 'bce') return safeFloat(params?.can_taho);
  if (kind === 'teltonika640' || kind === 'teltonika920') return safeFloat(params?.io88);
  return safeFloat(params?.can_taho) ?? safeFloat(params?.io88);
}

/** ولتاژ باس به ولت — BCE: ai2 (معمولاً ولت) · Teltonika io66 در King اغلب mV است */
function normalizeSupplyVoltageVolts(raw, kind) {
  let v = safeFloat(raw);
  if (v == null) return null;
  const teltonika = kind === 'teltonika640' || kind === 'teltonika920';
  if (teltonika) {
    if (v > 100) {
      v = v / 1000;
      // بعضی payloadها یک رقم اعشار اضافه دارند (مثلاً ۲۷۴۵۰۰ → ۲۷٫۴۵ V)
      if (v > 60) v = v / 10;
    }
  } else if (kind === 'bce') {
    if (v > 100) v = v / 1000;
  } else if (v > 100) {
    v = v / 1000;
    if (v > 60) v = v / 10;
  }
  if (v < 5 || v > 45) return null;
  return round1(v);
}

/** ولتاژ باتری/باس — BCE: ai2 · Teltonika: io66 */
function extractSupplyVoltage(params, gpsModelName) {
  if (!params || typeof params !== 'object') return null;
  const kind = resolveGpsDeviceKind(gpsModelName);
  let raw = null;
  if (kind === 'bce') raw = params.ai2;
  else if (kind === 'teltonika640' || kind === 'teltonika920') raw = params.io66;
  else raw = params.ai2 ?? params.io66;
  return normalizeSupplyVoltageVolts(raw, kind);
}

/**
 * @returns {{ statusBucket, statusLabel, moving, engineOn, supplyVoltage }}
 */
function classifyMotionEngineState(opts = {}) {
  const speed = safeFloat(opts.speed, 0) || 0;
  const voltage = safeFloat(opts.voltage);
  const rpm = safeFloat(opts.rpm);
  const noSignal = Boolean(opts.noSignal);
  const skipEngineIdle = Boolean(opts.skipEngineIdle);

  if (noSignal) {
    return {
      statusBucket: 'no_signal',
      statusLabel: 'آفلاین/بدون سیگنال',
      moving: false,
      engineOn: null,
      supplyVoltage: voltage,
    };
  }

  if (speed > MOTION_SPEED_MOVING_MIN) {
    return {
      statusBucket: 'moving',
      statusLabel: 'در حال حرکت · موتور روشن',
      moving: true,
      engineOn: true,
      supplyVoltage: voltage,
    };
  }

  if (voltage != null) {
    if (voltage >= ENGINE_SUPPLY_VOLT_ON_MIN) {
      if (skipEngineIdle) {
        return {
          statusBucket: 'stopped',
          statusLabel: 'متوقف',
          moving: false,
          engineOn: true,
          supplyVoltage: voltage,
        };
      }
      return {
        statusBucket: 'idle_engine',
        statusLabel: 'توقف · موتور روشن',
        moving: false,
        engineOn: true,
        supplyVoltage: voltage,
      };
    }
    if (voltage < ENGINE_SUPPLY_VOLT_OFF_MAX) {
      return {
        statusBucket: 'stopped',
        statusLabel: 'توقف · موتور خاموش',
        moving: false,
        engineOn: false,
        supplyVoltage: voltage,
      };
    }
    return {
      statusBucket: 'stopped',
      statusLabel: 'توقف (ولتاژ مرزی)',
      moving: false,
      engineOn: null,
      supplyVoltage: voltage,
    };
  }

  if (!skipEngineIdle && rpm != null && rpm >= 350) {
    return {
      statusBucket: 'idle_engine',
      statusLabel: 'توقف · موتور روشن',
      moving: false,
      engineOn: true,
      supplyVoltage: null,
    };
  }

  return {
    statusBucket: 'stopped',
    statusLabel: 'توقف · موتور خاموش',
    moving: false,
    engineOn: false,
    supplyVoltage: null,
  };
}

function extractFuelTotal(params, gpsModelName) {
  if (!params || typeof params !== 'object') return null;
  const kind = resolveGpsDeviceKind(gpsModelName);
  const keys =
    kind === 'bce'
      ? ['total_fuel', 'can_total_fuel', 'fuel_total']
      : ['io86', 'total_fuel', 'can_total_fuel', 'fuel_total'];
  for (const key of keys) {
    const v = safeFloat(params[key]);
    if (v != null && v >= 0) return round1(v);
  }
  return null;
}

function extractTankLevel(params, gpsModelName) {
  if (!params || typeof params !== 'object') return null;
  const kind = resolveGpsDeviceKind(gpsModelName);
  const keys =
    kind === 'bce' ? ['can_fls', 'fls', 'fuel_level'] : ['io87', 'can_fls', 'fls', 'fuel_level'];
  for (const key of keys) {
    const v = safeFloat(params[key]);
    if (v != null && v >= 0 && v <= 100) return round1(v);
  }
  return null;
}

const {
  SITES,
  haversineM,
  isStaffCampusName,
  isStaffCampusCoords,
} = require('./openTourGeoSites');

/** فاصلهٔ قابل‌قبول تا حصار ستاد/مجتمع (متر) وقتی نام حصار نزدیک‌ترین = ستاد است */
const STAFF_FENCE_NEAR_METERS = 1200;
const STAFF_COORD_BUFFER_M = 350;

function isNearStaffFenceByCoords(lat, lng) {
  if (lat == null || lng == null) return false;
  if (isStaffCampusCoords(lat, lng)) return true;
  for (const site of SITES) {
    const d = haversineM(lat, lng, site.center[0], site.center[1]);
    if (d <= site.radiusM + STAFF_COORD_BUFFER_M) return true;
  }
  return false;
}

/**
 * محدوده شهری = داخل یا نزدیک حصارهای ستاد/مجتمع؛ برون‌شهری = دور از ستاد و نزدیک حصار دیگر یا جاده.
 */
function resolveFleetRangeScope(opts = {}) {
  const lat = safeFloat(opts.lat);
  const lng = safeFloat(opts.lng);
  const zoneRaw = opts.nearestZoneName ?? opts.nearestZone;
  const zone = String(zoneRaw || '').trim();
  const hasZone = zone && zone !== 'ندارد';
  const dist = safeFloat(opts.nearestZoneDistance);

  if (lat != null && lng != null && isNearStaffFenceByCoords(lat, lng)) {
    return 'urban';
  }

  if (hasZone && isStaffCampusName(zone)) {
    if (dist == null || dist <= STAFF_FENCE_NEAR_METERS) return 'urban';
  }

  if (hasZone && !isStaffCampusName(zone)) {
    return 'interurban';
  }

  if (hasZone && isStaffCampusName(zone) && dist != null && dist > STAFF_FENCE_NEAR_METERS) {
    return 'interurban';
  }

  return 'interurban';
}

/** دمای یخچال تریلی (کد منابع GPS با T…) — Teltonika: io26 */
function isTrailerFridgeVehicleCode(vehicleCode) {
  return /^T\d/i.test(String(vehicleCode || '').trim());
}

/** پارامترهای King: params + کلیدهای io* روی خود آبجکت موقعیت */
function kingLocationParams(loc) {
  if (!loc || typeof loc !== 'object') return {};
  let base =
    loc.params && typeof loc.params === 'object' ? { ...loc.params } : {};
  if (typeof loc.params === 'string' && loc.params.trim()) {
    try {
      const parsed = JSON.parse(loc.params);
      if (parsed && typeof parsed === 'object') base = { ...base, ...parsed };
    } catch (_) {
      /* ignore */
    }
  }
  for (const [k, v] of Object.entries(loc)) {
    if (v === undefined || v === null || v === '') continue;
    if (/^io\d+$/i.test(k)) {
      const lk = k.toLowerCase();
      if (base[lk] == null && base[k] == null) base[lk] = v;
    }
    if (/^temp\d*$/i.test(k) && base[k.toLowerCase()] == null) {
      base[k.toLowerCase()] = v;
    }
  }
  return base;
}

function pickParamValue(params, keys) {
  if (!params || typeof params !== 'object') return null;
  for (const key of keys) {
    const raw = params[key];
    if (raw !== undefined && raw !== null && raw !== '') return raw;
  }
  const byLower = new Map();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    byLower.set(String(k).toLowerCase(), v);
  }
  for (const key of keys) {
    const raw = byLower.get(String(key).toLowerCase());
    if (raw !== undefined && raw !== null && raw !== '') return raw;
  }
  for (const [k, v] of byLower) {
    if (/^io26$/i.test(k)) return v;
  }
  return null;
}

function fridgeTempPlausible(c) {
  return c >= -40 && c <= 25;
}

/** یخچال بدون سنسور (مثلاً T168): io26 ثابت ~۱۱ و io104/106/108/86 = 3000 */
function trailerFridgeSensorAbsent(params) {
  if (!params || typeof params !== 'object') return true;
  const io26 = safeFloat(pickParamValue(params, ['io26']));
  if (io26 == null) return true;
  const sentinel3000 = ['io104', 'io106', 'io108', 'io86'].filter((k) => {
    const v = pickParamValue(params, [k]);
    return v != null && String(v).trim() === '3000';
  }).length;
  if (sentinel3000 >= 2 && io26 > 0 && io26 <= 20) return true;
  return false;
}

/** فقط Teltonika io26 — مقدار خام King همیشه ÷۱۰۰ (۶۱۰→۶٫۱، −۳۳→−۰٫۳۳) */
function decodeIo26FridgeCelsius(raw) {
  const v0 = safeFloat(raw);
  if (v0 == null) return null;
  const c = round1(v0 / 100);
  return fridgeTempPlausible(c) ? c : null;
}

function resolveTrailerFridgeReading(params, vehicleCode) {
  const trailer = isTrailerFridgeVehicleCode(vehicleCode);
  if (!trailer) {
    return { temp1: extractFridgeTemperature(params, { vehicleCode }), fridgeSensorAbsent: false };
  }
  if (trailerFridgeSensorAbsent(params)) {
    return { temp1: null, fridgeSensorAbsent: true };
  }
  const raw = pickParamValue(params, ['io26']);
  return {
    temp1: decodeIo26FridgeCelsius(raw),
    fridgeSensorAbsent: false,
  };
}

function extractFridgeTemperature(params, opts = {}) {
  const trailer = opts.trailerFridge ?? isTrailerFridgeVehicleCode(opts.vehicleCode);
  if (trailer) {
    return resolveTrailerFridgeReading(params, opts.vehicleCode).temp1;
  }
  const raw = pickParamValue(params, ['temp1', 'io72']);
  const v0 = safeFloat(raw);
  if (v0 == null || v0 > 80 || v0 < -80) return null;
  return round1(v0);
}

function modelCapabilities(gpsModelName) {
  const kind = resolveGpsDeviceKind(gpsModelName);
  const realLabel = realMileageLabelForKind(kind);
  let hint = null;
  if (kind === 'bce') hint = 'کیلومتر واقعی از CAN (can_odo).';
  else if (kind === 'teltonika920') hint = 'کیلومتر واقعی از IO16 (نه CAN).';
  else if (kind === 'teltonika640') hint = 'کیلومتر واقعی از IO192؛ اعداد منفی در King نرمال می‌شوند.';
  return {
    deviceKind: kind,
    realMileageLabelFa: realLabel,
    hasCanOdo: kind === 'bce',
    hasIo192: kind === 'teltonika640',
    hasIo16Odo: kind === 'teltonika920',
    hint,
  };
}

module.exports = {
  MAX_ODO_KM,
  resolveGpsDeviceKind,
  realMileageLabelForKind,
  odometerSourceLabel,
  normalizeIoDistanceKm,
  normalizeCanOdoKm,
  extractOdometerReading,
  extractOdometerCan,
  suggestTourMileageSelection,
  extractLiveSpeed,
  extractEngineRpm,
  extractSupplyVoltage,
  normalizeSupplyVoltageVolts,
  classifyMotionEngineState,
  MOTION_SPEED_MOVING_MIN,
  ENGINE_SUPPLY_VOLT_ON_MIN,
  ENGINE_SUPPLY_VOLT_OFF_MAX,
  extractFuelTotal,
  extractTankLevel,
  modelCapabilities,
  resolveFleetRangeScope,
  extractFridgeTemperature,
  isTrailerFridgeVehicleCode,
  kingLocationParams,
  trailerFridgeSensorAbsent,
  decodeIo26FridgeCelsius,
  resolveTrailerFridgeReading,
};