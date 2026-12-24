/**
 * تشخیص باز / تمام / نامشخص تور — فقط داشبورد open-freight-tours
 * اول حصار/کیلومتر/مقصد؛ اگر نتیجه نداد: مصوب + لحظه‌ای داخل مجموعه تهران
 */
const {
  isHqCoords,
  isHqZoneName,
  isStaffCampusName,
  isTehranCampusZone,
  isStaffCampusCoords,
  loadingZoneMatchesOrigin,
  destCityMatchesFence,
} = require('./openTourGeoSites');
const { liveLooksOnRoad } = require('./openTourJudge');

const MIN_REAL_MOVE_KM = 20;
const FAKE_EXIT_MAX_KM = 18;
const HQ_STOP_SPEED = 8;

function parseMs(iso) {
  if (!iso) return NaN;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? NaN : d.getTime();
}

function isStopped(item) {
  const sp = item.liveGps?.speed;
  if (sp != null && sp > HQ_STOP_SPEED) return false;
  if (sp != null && sp <= HQ_STOP_SPEED) return true;
  const lab = String(item.liveGps?.statusLabel || '');
  if (lab.includes('متوقف')) return true;
  if (/موتور\s*خاموش/.test(lab)) return true;
  return false;
}

function hasLeftCampus(item) {
  return item.gpsTour?.leftCampus === true;
}

function exitedIso(item) {
  if (!hasLeftCampus(item)) return null;
  return item.gpsTour?.tourStart || item.warehouseGps?.exit?.iso || null;
}

function tourEndIso(item) {
  return item.warehouseGps?.tourEnd?.iso || item.gpsTour?.tourEnd || null;
}

function atStaffCampusNow(item) {
  if (liveLooksOnRoad(item)) return false;
  const lat = item.liveGps?.lat;
  const lng = item.liveGps?.lng;
  if (lat != null && lng != null && (isStaffCampusCoords(lat, lng) || isHqCoords(lat, lng))) {
    return true;
  }
  const zone = item.liveGps?.nearestZone;
  if (zone && (isStaffCampusName(zone) || isHqZoneName(zone) || isTehranCampusZone(zone))) {
    return true;
  }
  if (item.liveGps?.atStaffDepot) return true;
  return false;
}

const atHqNow = atStaffCampusNow;

function isRouteCorridorZone(zoneName) {
  const n = String(zoneName || '')
    .trim()
    .toLowerCase();
  if (!n) return false;
  if (n.startsWith('مسیر') || n.includes('جاده ')) return true;
  return (n.match(/-/g) || []).length >= 2;
}

function destCitiesOfItem(item) {
  return (item.destinations || []).map((d) => d.city).filter(Boolean);
}

/** فقط حصار خود مقصد؛ موقعیت زنده و دالان جاده‌ای زمان مقصد نمی‌سازند */
function zoneLooksLikeDestVisit(zone, cities) {
  if (!zone || isTehranCampusZone(zone) || isRouteCorridorZone(zone)) return false;
  return (cities || []).some((c) => destCityMatchesFence(zone, c));
}

function destVisitedLegacy(item) {
  if ((item.destFenceHits || []).some((h) => !isRouteCorridorZone(h.zone))) return true;
  const cities = destCitiesOfItem(item);
  if (!cities.length) return false;
  const zones = [
    ...(item.zoneVisits || []).map((v) => v.zone),
    ...(item.fenceStops || []).map((s) => s.zone),
    ...(item.zoneMarkerEvents || []).map((m) => m.zone),
    item.liveGps?.nearestZone,
  ].filter(Boolean);
  return zones.some((z) => zoneLooksLikeDestVisit(z, cities));
}

function destVisitTimes(item) {
  const cities = destCitiesOfItem(item);
  const times = [];
  const pushTime = (zone, iso) => {
    if (!zoneLooksLikeDestVisit(zone, cities)) return;
    const ms = parseMs(iso);
    if (Number.isFinite(ms)) times.push(ms);
  };
  for (const h of item.destFenceHits || []) pushTime(h.zone, h.iso || h.time);
  for (const v of item.zoneVisits || []) pushTime(v.zone, v.iso || v.time);
  for (const m of item.zoneMarkerEvents || []) pushTime(m.zone, m.time || m.iso);
  return times;
}

function hqReturnAfterExit(item) {
  if (tourEndIso(item) && destVisitedLegacy(item)) return true;
  const destTimes = destVisitTimes(item);
  if (!destTimes.length) return false;
  const firstDest = Math.min(...destTimes);
  const visits = item.zoneVisits || [];
  const markers = item.zoneMarkerEvents || [];
  const campusEnterAfterDest = (zone, type, iso) => {
    if (!/ورود|in/i.test(String(type || ''))) return false;
    if (!(isTehranCampusZone(zone) || isHqZoneName(zone))) return false;
    const ms = parseMs(iso);
    return Number.isFinite(ms) && ms > firstDest + 20 * 60 * 1000;
  };
  if (visits.some((v) => campusEnterAfterDest(v.zone, v.type, v.iso || v.time))) return true;
  return markers.some((m) => campusEnterAfterDest(m.zone, m.type || m.rawType, m.time || m.iso));
}

function assessFakeExit(item) {
  if (destVisitedLegacy(item)) return false;
  if (!hasLeftCampus(item)) return false;
  const exitMs = parseMs(exitedIso(item));
  if (!Number.isFinite(exitMs)) return false;
  const km = Number(item.kmSinceTourStart);
  const lowKm = !Number.isFinite(km) || km < FAKE_EXIT_MAX_KM;
  if (!lowKm) return false;
  if (!atStaffCampusNow(item) || !isStopped(item)) return false;
  const hoursSinceExit = (Date.now() - exitMs) / 3600000;
  return hoursSinceExit >= 2;
}

function missionAnchorMs(item) {
  const exitMs = parseMs(exitedIso(item));
  if (Number.isFinite(exitMs)) return exitMs;
  const loadEnd = parseMs(item.warehouseLoading?.endedAt);
  if (Number.isFinite(loadEnd)) return loadEnd;
  return parseMs(item.assignedAt);
}

function approvedDaysOf(item) {
  const d = Number(item.approvedMissionDays);
  return Number.isFinite(d) && d > 0 ? d : null;
}

function elapsedMissionDays(item) {
  const start = missionAnchorMs(item);
  if (!Number.isFinite(start)) return null;
  return (Date.now() - start) / 86400000;
}

function pastApprovedWindow(item) {
  const days = approvedDaysOf(item);
  const elapsed = elapsedMissionDays(item);
  if (days == null || elapsed == null) return false;
  return elapsed >= days;
}

/** ساعت از پایان بارگیری، وگرنه از تخصیص */
function hoursSinceLoadOrAssign(item) {
  const loadEnd = parseMs(item.warehouseLoading?.endedAt);
  const assign = parseMs(item.assignedAt);
  const start = Number.isFinite(loadEnd) ? loadEnd : assign;
  if (!Number.isFinite(start)) return null;
  return (Date.now() - start) / 3600000;
}

/**
 * در مجموعه ستاد ایستاده و از پایان بارگیری (یا تخصیص اگر بارگیری انبار نیست)
 * حداقل ۶۰٪ مدت مصوب گذشته → تمام، حتی اگر کل مصوب تمام نشده باشد
 */
function settledHomeWithoutEvidence(item) {
  if (item.warehouseLoading?.status === 'in_progress') return false;
  const approved = approvedDaysOf(item);
  const hours = hoursSinceLoadOrAssign(item);
  if (approved == null || hours == null) return false;
  return hours >= 0.6 * approved * 24;
}

function assessTourResolution(item) {
  const reasons = [];
  const loading = item.warehouseLoading?.status === 'in_progress';
  const km = Number(item.kmSinceTourStart);
  const fakeExit = assessFakeExit(item);
  const destOk = destVisitedLegacy(item);
  const hqRet = hqReturnAfterExit(item);
  const campus = atStaffCampusNow(item);
  const stopped = isStopped(item);
  const movingAway = item.liveGps?.moving && !campus;

  if (destOk && hqRet) {
    reasons.push('مقصد دیده شده و برگشت ستاد (حصار)');
    return {
      status: 'closed',
      score: 0.9,
      reasons,
      fakeExit: false,
      statusFa: 'تمام / در ستاد',
    };
  }

  if (fakeExit && !destOk) {
    reasons.push('خروج حصار ثبت شده ولی پیمایش کم و هنوز در مجموعه ستاد');
    return {
      status: 'open',
      score: 0.3,
      reasons,
      fakeExit: true,
      statusFa: 'باز',
    };
  }

  if (
    hasLeftCampus(item) &&
    tourEndIso(item) &&
    (isTehranCampusZone(item.warehouseGps?.tourEnd?.zone || item.gpsTour?.endHub) ||
      isHqZoneName(item.warehouseGps?.tourEnd?.zone || item.gpsTour?.endHub))
  ) {
    reasons.push('پایان تور در ستاد (حصار)');
    return {
      status: 'closed',
      score: 0.88,
      reasons,
      fakeExit: false,
      statusFa: 'تمام / در ستاد',
    };
  }

  if (
    hasLeftCampus(item) &&
    campus &&
    stopped &&
    Number.isFinite(km) &&
    km >= MIN_REAL_MOVE_KM &&
    !loading
  ) {
    reasons.push(`در مجموعه ستاد با پیمایش ${km} کیلومتر`);
    return {
      status: 'closed',
      score: 0.82,
      reasons,
      fakeExit: false,
      statusFa: 'تمام / در ستاد',
    };
  }

  if (movingAway) {
    reasons.push('در حال حرکت خارج از مجموعه ستاد');
    return {
      status: 'open',
      score: 0.25,
      reasons,
      fakeExit: false,
      statusFa: 'باز',
    };
  }

  if (loading) {
    reasons.push('بارگیری در جریان');
    return {
      status: 'open',
      score: 0.4,
      reasons,
      fakeExit: false,
      statusFa: 'باز',
    };
  }

  const dairyNeverLeft =
    (/Dairy|پاستوریزه/i.test(String(item.lineType || '')) || item.warehouseLoading?.isDairyLine) &&
    !hasLeftCampus(item);

  if (campus && stopped && settledHomeWithoutEvidence(item)) {
    if (dairyNeverLeft) {
      reasons.push('پاستوریزه هنوز از مجموعه ستاد/بارگیری خارج نشده — هشدار شروع‌نشدن تور');
      return {
        status: 'open',
        score: 0.35,
        reasons,
        fakeExit: false,
        statusFa: 'باز',
      };
    }
    const hours = hoursSinceLoadOrAssign(item);
    const approved = approvedDaysOf(item);
    reasons.push(
      `از پایان بارگیری/تخصیص ${Math.round((hours || 0) * 10) / 10} ساعت گذشته (≥۶۰٪ مصوب ${approved} روز) و در مجموعه ستاد ایستاده`
    );
    return {
      status: 'closed',
      score: 0.8,
      reasons,
      fakeExit: false,
      statusFa: 'تمام / در ستاد',
    };
  }

  if (pastApprovedWindow(item) && campus && stopped) {
    if (dairyNeverLeft) {
      reasons.push('پاستوریزه مصوب گذشته ولی تور شروع نشده و در مجموعه ستاد است');
      return {
        status: 'open',
        score: 0.35,
        reasons,
        fakeExit: false,
        statusFa: 'باز',
      };
    }
    const elapsed = elapsedMissionDays(item);
    const approved = approvedDaysOf(item);
    reasons.push(
      `منطق حصار/کیلومتر کافی نبود؛ مصوب ${approved} روز گذشته (${Math.round((elapsed || 0) * 10) / 10} روز) و الان در مجموعه ستاد ایستاده`
    );
    return {
      status: 'closed',
      score: 0.78,
      reasons,
      fakeExit: false,
      statusFa: 'تمام / در ستاد',
    };
  }

  if (campus && stopped && !pastApprovedWindow(item)) {
    reasons.push('داخل مجموعه ستاد ایستاده — تازه است؛ هشدار حرکت‌نکردن');
    return {
      status: 'uncertain',
      score: 0.5,
      reasons,
      fakeExit: false,
      statusFa: 'نامشخص',
    };
  }

  if (!exitedIso(item) && !item.zoneVisits?.length) {
    reasons.push('داده حصار ناکافی');
  } else if (reasons.length === 0) {
    reasons.push('شواهد متوسط');
  }

  const origin = item.loadingPlace || item.warehouseLoading?.originCity;
  const loadExitZone = item.warehouseGps?.exit?.zone;
  if (origin && loadExitZone && !loadingZoneMatchesOrigin(loadExitZone, origin)) {
    reasons.push('خروج بارگیری با محل اعلام هم‌خوان نیست');
  }

  return {
    status: 'uncertain',
    score: 0.5,
    reasons,
    fakeExit: false,
    statusFa: 'نامشخص',
  };
}

module.exports = {
  assessTourResolution,
  assessFakeExit,
  atHqNow,
  atStaffCampusNow,
  pastApprovedWindow,
  settledHomeWithoutEvidence,
  hoursSinceLoadOrAssign,
  MIN_REAL_MOVE_KM,
  FAKE_EXIT_MAX_KM,
};