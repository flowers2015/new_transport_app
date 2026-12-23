/**
 * لایه داوری تور باز — فقط داشبورد open-freight-tours
 * پر کردن خروج/شروع تور از رویداد حصار وقتی ستون رسمی خالی است؛ بدون King اضافه و بدون مالی.
 */
const {
  isHqZoneName,
  isStaffCampusName,
  isTehranCampusZone,
  loadingZoneMatchesOrigin,
  destCityMatchesFence,
} = require('./openTourGeoSites');

const MIN_TOUR_KM = 20;
const INTRA_CAMPUS_REENTER_MS = 3 * 3600000;
const MAX_TOUR_START_AFTER_ASSIGN_MS = 2 * 86400000;

function tourStartBoundsForItem(item) {
  const assignMs = item.assignedAt ? new Date(item.assignedAt).getTime() : NaN;
  const dairy = /Dairy|پاستوریزه/i.test(String(item.lineType || '')) || item.warehouseLoading?.isDairyLine;
  const loadEndMs =
    dairy && item.warehouseLoading?.endedAt
      ? new Date(item.warehouseLoading.endedAt).getTime()
      : NaN;
  let minMs = Number.isFinite(assignMs) ? assignMs : NaN;
  if (Number.isFinite(loadEndMs)) {
    minMs = Number.isFinite(minMs) ? Math.max(minMs, loadEndMs) : loadEndMs;
  }
  const maxMs = Number.isFinite(assignMs) ? assignMs + MAX_TOUR_START_AFTER_ASSIGN_MS : Infinity;
  return { minMs, maxMs };
}

function normZone(s) {
  return String(s || '')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/‌/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function parseKingEventTime(t) {
  if (!t) return null;
  if (t instanceof Date) return Number.isNaN(t.getTime()) ? null : t;
  const s = String(t).trim();
  if (!s) return null;
  const hasTz = /Z$/i.test(s) || /[+-]\d{2}:?\d{2}$/.test(s);
  const normalized = s.includes('T') ? s : s.replace(' ', 'T');
  const d = new Date(hasTz ? normalized : `${normalized}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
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
    let hh = get('hour');
    if (hh === '24') hh = '00';
    const time = `${hh}:${get('minute')}:${get('second')}`;
    return { jalali, time };
  } catch (_) {
    return { jalali: null, time: null };
  }
}

function isRouteFence(zoneName) {
  const n = normZone(zoneName);
  if (!n) return false;
  if (n.startsWith('مسیر') || n.includes('جاده ') || n.includes('-چابهار') || n.includes('ایرانشهر-')) {
    return true;
  }
  return (n.match(/-/g) || []).length >= 2;
}

function isOutType(type) {
  return /خروج|out/i.test(String(type || ''));
}

function isInType(type) {
  return /ورود|in/i.test(String(type || ''));
}

function liveLooksOnRoad(item) {
  const zone = item.liveGps?.nearestZone;
  const sp = item.liveGps?.speed;
  if (zone && isTehranCampusZone(zone)) return false;
  if (zone && !isTehranCampusZone(zone) && sp != null && sp > 15) return true;
  if (zone && !isTehranCampusZone(zone) && item.liveGps?.moving) return true;
  if (sp != null && sp > 40 && item.liveGps?.moving) return true;
  return false;
}

function liveStillOnCampus(item) {
  if (liveLooksOnRoad(item)) return false;
  const zone = item.liveGps?.nearestZone;
  if (zone && isTehranCampusZone(zone)) return true;
  if (item.liveGps?.atStaffDepot === true) return true;
  return false;
}

/** خروج از یک حصار ستاد فقط وقتی شروع تور است که بعدش وارد حصار ستاد دیگری نشود. */
function exitLeavesTehranCampus(item, exitTms) {
  if (!Number.isFinite(exitTms)) return false;
  const markers = markersFromItem(item);
  let nextIn = null;
  for (const m of markers) {
    if (!isInType(m.type) || !m.zone || isRouteFence(m.zone)) continue;
    const dt = parseKingEventTime(m.time);
    if (!dt) continue;
    const tms = dt.getTime();
    if (tms <= exitTms + 90 * 1000) continue;
    if (!nextIn || tms < nextIn.tms) nextIn = { zone: m.zone, tms };
  }
  if (nextIn && isTehranCampusZone(nextIn.zone) && nextIn.tms - exitTms <= INTRA_CAMPUS_REENTER_MS) {
    return false;
  }
  if (nextIn && !isTehranCampusZone(nextIn.zone)) return true;
  if (liveLooksOnRoad(item) && (!nextIn || !isTehranCampusZone(nextIn.zone))) return true;
  if (liveStillOnCampus(item)) {
    const km = Number(item.kmSinceTourStart);
    if (!Number.isFinite(km) || km < MIN_TOUR_KM) return false;
  }
  const km = Number(item.kmSinceTourStart);
  if (!liveStillOnCampus(item) && Number.isFinite(km) && km >= MIN_TOUR_KM) return true;
  const sp = item.liveGps?.speed;
  if (!liveStillOnCampus(item) && sp != null && sp > 25) return true;
  return false;
}

function isAssignedDestZone(item, zoneName) {
  const cities = (item.destinations || []).map((d) => d.city).filter(Boolean);
  if (!zoneName || !cities.length) return false;
  if (isTehranCampusZone(zoneName)) return false;
  return cities.some((c) => destCityMatchesFence(zoneName, c));
}

function zoneMatchesLoadingPlace(item, zoneName) {
  const place = item.loadingPlace;
  if (place && loadingZoneMatchesOrigin(zoneName, place)) return true;
  const z = normZone(zoneName);
  const p = normZone(place);
  if (!z || !p) return false;
  if (z.includes(p) || p.includes(z)) return true;
  const keys = [
    'شهرلبنیات',
    'شهر لبنیات',
    'امین زاد',
    'پاندا',
    'فروتلند',
    'گلفام',
    'انبار مرکزی',
    'بابک',
    'شهربابک',
    'کارخانه',
  ];
  return keys.some((k) => z.includes(k) && p.includes(k));
}

function isCentralWarehouseExitZone(zoneName) {
  const n = normZone(zoneName);
  if (isHqZoneName(zoneName)) return true;
  return n.includes('انبار مرکزی') || (n.includes('پارکینگ') && n.includes('میهن'));
}

function markersFromItem(it) {
  if ((it.zoneMarkerEvents || []).length) {
    return it.zoneMarkerEvents.map((m) => ({
      type: m.type || m.rawType,
      zone: m.zone,
      time: m.time,
    }));
  }
  return (it.zoneVisits || [])
    .filter((v) => v.iso)
    .map((v) => ({ type: v.type, zone: v.zone, time: v.iso }));
}

function collectExitEventsAfterAnchor(item) {
  const markers = markersFromItem(item);
  const loadEndMs = item.warehouseLoading?.endedAt
    ? new Date(item.warehouseLoading.endedAt).getTime()
    : NaN;
  const loadStartMs = item.warehouseLoading?.startedAt
    ? new Date(item.warehouseLoading.startedAt).getTime()
    : NaN;
  const assignMs = item.assignedAt ? new Date(item.assignedAt).getTime() : NaN;
  const bounds = tourStartBoundsForItem(item);
  let anchor = Number.isFinite(bounds.minMs) ? bounds.minMs : NaN;
  if (!Number.isFinite(anchor)) {
    if (Number.isFinite(assignMs)) anchor = assignMs;
    else if (Number.isFinite(loadStartMs)) anchor = loadStartMs;
    else anchor = 0;
  }

  const outs = [];
  for (const m of markers) {
    if (!isOutType(m.type)) continue;
    const zone = m.zone;
    if (!zone || isRouteFence(zone)) continue;
    const dt = parseKingEventTime(m.time);
    if (!dt) continue;
    const tms = dt.getTime();
    if (tms < anchor) continue;
    if (Number.isFinite(bounds.maxMs) && tms > bounds.maxMs) continue;
    if (isAssignedDestZone(item, zone)) continue;
    outs.push({ zone, time: m.time, tms, iso: dt.toISOString() });
  }
  outs.sort((a, b) => a.tms - b.tms);
  return outs;
}

function physicallyAwayFromCampus(item) {
  if (liveLooksOnRoad(item)) return true;
  if (liveStillOnCampus(item)) return false;
  const km = Number(item.kmSinceTourStart);
  if (Number.isFinite(km) && km >= MIN_TOUR_KM) return true;
  const sp = item.liveGps?.speed;
  if (sp != null && sp > 25) return true;
  return false;
}

function pickDepartureExit(item, exits, { allowAnyExit = false } = {}) {
  if (!exits.length) return null;
  const leaving = exits.filter(
    (e) => !isAssignedDestZone(item, e.zone) && exitLeavesTehranCampus(item, e.tms)
  );
  if (!leaving.length) return null;
  const campusLeaving = leaving.filter((e) => isTehranCampusZone(e.zone) || isStaffCampusName(e.zone));
  const fromOrigin = leaving.filter((e) => zoneMatchesLoadingPlace(item, e.zone));
  const central = leaving.filter((e) => isCentralWarehouseExitZone(e.zone));
  const pool = campusLeaving.length ? campusLeaving : fromOrigin.length ? fromOrigin : central;
  if (pool.length) return pool[0];
  if (allowAnyExit) return leaving[0];
  return null;
}

function stampExit(pick) {
  const iso = pick.iso || parseKingEventTime(pick.time)?.toISOString();
  if (!iso) return null;
  return {
    ...toTehranDisplay(iso),
    zone: pick.zone,
    iso,
    inferred: true,
  };
}

function applyExitToItem(it, pick, source) {
  if (isAssignedDestZone(it, pick?.zone)) return false;
  const exit = stampExit(pick);
  if (!exit) return false;
  const prevExit = it.warehouseGps?.exit;
  it.warehouseGps = {
    ...(it.warehouseGps || {}),
    exit: prevExit?.iso ? prevExit : exit,
  };
  it.gpsTour = {
    ...(it.gpsTour || {}),
    tourStart: exit.iso,
    startHub: exit.zone,
    startDisplay: toTehranDisplay(exit.iso),
    leftCampus: true,
  };
  it.tourJudge = {
    ...(it.tourJudge || {}),
    exitFilledByJudge: true,
    exitSource: source,
    exitSourceFa: 'از رویداد حصار',
  };
  return true;
}

function clearInferredTourStart(it) {
  it.gpsTour = {
    ...(it.gpsTour || {}),
    tourStart: null,
    startHub: null,
    startDisplay: { jalali: null, time: null },
    tourEnd: null,
    endHub: null,
    endDisplay: { jalali: null, time: null },
    endedAtStaff: false,
    leftCampus: false,
  };
  if (it.warehouseGps) {
    it.warehouseGps = { ...it.warehouseGps, tourEnd: null };
  }
}

function looksLikeLowKmCampusExit(it) {
  if (it.warehouseGps?.tourEnd?.iso || it.gpsTour?.endedAtStaff) return false;
  if (!it.gpsTour?.leftCampus && !it.gpsTour?.tourStart) return false;
  if (liveLooksOnRoad(it)) return false;
  const km = Number(it.kmSinceTourStart);
  if (Number.isFinite(km) && km >= MIN_TOUR_KM) return false;
  if (liveStillOnCampus(it)) return true;
  return physicallyAwayFromCampus(it) === false;
}

/**
 * @param {object} it ردیف تور باز
 * @param {{ phase?: 'beforeKm'|'afterKm' }} opts
 */
function applyOpenTourJudgment(it, opts = {}) {
  if (!it || (it.rowKind !== 'live_board' && it.rowKind !== 'dispatch_board')) return;
  const phase = opts.phase || 'beforeKm';
  const exits = collectExitEventsAfterAnchor(it);
  const away = physicallyAwayFromCampus(it);

  if (phase === 'beforeKm') {
    if (!it.gpsTour?.leftCampus) {
      const pick = pickDepartureExit(it, exits, { allowAnyExit: away });
      if (pick) applyExitToItem(it, pick, 'fence_before_km');
    }
    return;
  }

  if (looksLikeLowKmCampusExit(it)) {
    clearInferredTourStart(it);
  }

  if (!it.gpsTour?.leftCampus) {
    const pick = pickDepartureExit(it, exits, { allowAnyExit: away });
    if (pick) applyExitToItem(it, pick, 'fence_after_km');
  }
}

module.exports = {
  applyOpenTourJudgment,
  physicallyAwayFromCampus,
  exitLeavesTehranCampus,
  liveStillOnCampus,
  liveLooksOnRoad,
  MIN_TOUR_KM,
};