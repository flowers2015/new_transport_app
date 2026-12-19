/**
 * لایه داوری تور باز — فقط داشبورد open-freight-tours
 * پر کردن خروج/شروع تور از رویداد حصار وقتی ستون رسمی خالی است؛ بدون King اضافه و بدون مالی.
 */
const {
  isHqZoneName,
  isStaffCampusName,
  loadingZoneMatchesOrigin,
} = require('./openTourGeoSites');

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
  let anchor = NaN;
  if (Number.isFinite(loadEndMs)) anchor = loadEndMs - 20 * 60 * 1000;
  else if (Number.isFinite(loadStartMs)) anchor = loadStartMs;
  else if (Number.isFinite(assignMs)) anchor = assignMs - 6 * 3600000;
  else anchor = 0;

  const outs = [];
  for (const m of markers) {
    if (!isOutType(m.type)) continue;
    const zone = m.zone;
    if (!zone || isRouteFence(zone)) continue;
    const dt = parseKingEventTime(m.time);
    if (!dt) continue;
    const tms = dt.getTime();
    if (tms < anchor) continue;
    outs.push({ zone, time: m.time, tms, iso: dt.toISOString() });
  }
  outs.sort((a, b) => a.tms - b.tms);
  return outs;
}

function physicallyAwayFromCampus(item) {
  const km = Number(item.kmSinceTourStart);
  if (Number.isFinite(km) && km > 25) return true;
  const zone = item.liveGps?.nearestZone;
  if (zone && !isStaffCampusName(zone)) return true;
  if (item.liveGps?.atStaffDepot === false) {
    if (Number.isFinite(km) && km > 8) return true;
    const sp = item.liveGps?.speed;
    if (sp != null && sp > 10) return true;
  }
  return false;
}

function pickDepartureExit(item, exits, { allowAnyExit = false } = {}) {
  if (!exits.length) return null;

  const loadingDone = item.warehouseLoading?.endedAt || item.warehouseLoading?.status === 'completed';
  const fromOrigin = exits.filter((e) => zoneMatchesLoadingPlace(item, e.zone));
  if (fromOrigin.length) return fromOrigin[0];

  if (loadingDone) {
    const central = exits.filter((e) => isCentralWarehouseExitZone(e.zone));
    if (central.length) return central[0];
  }

  const campus = exits.filter((e) => isStaffCampusName(e.zone));
  if (campus.length && (loadingDone || allowAnyExit)) return campus[0];

  if (allowAnyExit) return exits[0];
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
  const exit = stampExit(pick);
  if (!exit) return false;
  it.warehouseGps = { ...(it.warehouseGps || {}), exit };
  it.gpsTour = {
    ...(it.gpsTour || {}),
    tourStart: exit.iso,
    startHub: exit.zone,
    startDisplay: toTehranDisplay(exit.iso),
  };
  it.tourJudge = {
    ...(it.tourJudge || {}),
    exitFilledByJudge: true,
    exitSource: source,
    exitSourceFa: 'از رویداد حصار',
  };
  return true;
}

function looksLikeLowKmCampusExit(it) {
  const iso = it.warehouseGps?.exit?.iso;
  if (!iso) return false;
  const km = Number(it.kmSinceTourStart);
  if (Number.isFinite(km) && km >= 20) return false;
  const zone = it.liveGps?.nearestZone;
  if (it.liveGps?.atStaffDepot === true) return true;
  if (zone && isStaffCampusName(zone)) {
    const sp = it.liveGps?.speed;
    if (sp == null || sp <= 8) return true;
  }
  const exitMs = new Date(iso).getTime();
  if (!Number.isFinite(exitMs)) return false;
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
    if (!it.warehouseGps?.exit?.iso) {
      const pick = pickDepartureExit(it, exits, { allowAnyExit: away });
      if (pick) applyExitToItem(it, pick, 'fence_before_km');
    }
    return;
  }

  if (!it.warehouseGps?.exit?.iso) {
    const pick = pickDepartureExit(it, exits, { allowAnyExit: true });
    if (pick) applyExitToItem(it, pick, 'fence_after_km');
    return;
  }

  if (looksLikeLowKmCampusExit(it) && exits.length > 1) {
    const currentMs = new Date(it.warehouseGps.exit.iso).getTime();
    const later = exits.filter((e) => e.tms > currentMs + 5 * 60 * 1000);
    const pick = pickDepartureExit(it, later, { allowAnyExit: away });
    if (pick && pick.zone !== it.warehouseGps.exit.zone) {
      applyExitToItem(it, pick, 'fence_replaced_low_km');
    }
  }

  if (!it.warehouseGps?.exit?.iso && away && exits.length) {
    const pick = exits[exits.length - 1];
    if (pick && !isStaffCampusName(pick.zone)) {
      applyExitToItem(it, pick, 'fence_live_away');
    }
  }
}

module.exports = {
  applyOpenTourJudgment,
  physicallyAwayFromCampus,
};