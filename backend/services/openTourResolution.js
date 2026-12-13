/**
 * تشخیص باز / تمام / نامشخص تور — فقط داشبورد open-freight-tours
 */
const {
  findSiteAtCoords,
  isHqCoords,
  isHqZoneName,
  loadingZoneMatchesOrigin,
} = require('./openTourGeoSites');

const MIN_REAL_MOVE_KM = 20;
const FAKE_EXIT_MAX_KM = 18;
const HQ_STOP_SPEED = 8;

function approvedWindowDays(approved) {
  const d = Number(approved);
  if (!Number.isFinite(d) || d <= 0) return { after: 1, before: 0.5 };
  if (d <= 2) return { after: 1, before: 0.5 };
  if (d <= 4) return { after: 1.5, before: 1 };
  return { after: 2, before: 1.5 };
}

function parseMs(iso) {
  if (!iso) return NaN;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? NaN : d.getTime();
}

function isStopped(item) {
  const sp = item.liveGps?.speed;
  if (sp != null && sp <= HQ_STOP_SPEED) return true;
  return item.liveGps?.statusLabel?.includes('متوقف') || item.liveGps?.statusLabel?.includes('موتور');
}

function exitedIso(item) {
  return item.warehouseGps?.exit?.iso || null;
}

function tourEndIso(item) {
  return item.warehouseGps?.tourEnd?.iso || item.gpsTour?.tourEnd || null;
}

function atHqNow(item) {
  const lat = item.liveGps?.lat;
  const lng = item.liveGps?.lng;
  if (lat != null && lng != null && isHqCoords(lat, lng)) return true;
  const zone = item.liveGps?.nearestZone;
  if (zone && isHqZoneName(zone)) return true;
  if (item.liveGps?.atStaffDepot) return true;
  return false;
}

function destVisitedLegacy(item) {
  const cities = (item.destinations || []).map((d) => d.city).filter(Boolean);
  if (!cities.length) return false;
  const norm = (s) =>
    String(s || '')
      .replace(/\s+/g, '')
      .toLowerCase();
  return (item.zoneVisits || []).some((v) => {
    const z = norm(v.zone);
    if (!z || z.length < 2) return false;
    return cities.some((c) => {
      const p = norm(c);
      return p.length >= 2 && (z.includes(p) || p.includes(z));
    });
  });
}

function hqReturnAfterExit(item) {
  const exitMs = parseMs(exitedIso(item));
  if (!Number.isFinite(exitMs)) return false;
  if (tourEndIso(item)) return true;
  return (item.zoneVisits || []).some((v) => {
    if (!/ورود|in/i.test(String(v.type || ''))) return false;
    if (!isHqZoneName(v.zone)) return false;
    const ms = parseMs(v.iso || v.time);
    return Number.isFinite(ms) && ms > exitMs + 45 * 60 * 1000;
  });
}

function assessFakeExit(item) {
  const exitMs = parseMs(exitedIso(item));
  if (!Number.isFinite(exitMs)) return false;
  const km = Number(item.kmSinceTourStart);
  const lowKm = !Number.isFinite(km) || km < FAKE_EXIT_MAX_KM;
  if (!lowKm) return false;
  if (!atHqNow(item) || !isStopped(item)) return false;
  const hoursSinceExit = (Date.now() - exitMs) / 3600000;
  return hoursSinceExit >= 2;
}

/**
 * @returns {{ status: 'open'|'closed'|'uncertain', score: number, reasons: string[], fakeExit: boolean }}
 */
function assessTourResolution(item) {
  const reasons = [];
  let score = 0.5;

  const exit = exitedIso(item);
  const approved = item.approvedMissionDays;
  const win = approvedWindowDays(approved);
  const assignMs = parseMs(item.assignedAt);
  const exitMs = parseMs(exit);
  const elapsedDays =
    Number.isFinite(assignMs) ? (Date.now() - assignMs) / 86400000 : null;
  const km = Number(item.kmSinceTourStart);
  const fakeExit = assessFakeExit(item);
  const destOk = destVisitedLegacy(item);
  const hqRet = hqReturnAfterExit(item);
  const loading = item.warehouseLoading?.status === 'in_progress';

  if (fakeExit) {
    reasons.push('خروج حصار ثبت شده ولی پیمایش کم و هنوز در ستاد');
    score -= 0.15;
  }

  if (tourEndIso(item) && isHqZoneName(item.warehouseGps?.tourEnd?.zone || item.gpsTour?.endHub)) {
    reasons.push('پایان تور در ستاد (حصار)');
    score += 0.45;
  }

  if (destOk && hqRet) {
    reasons.push('مقصد + برگشت به ستاد');
    score += 0.4;
  }

  if (atHqNow(item) && isStopped(item)) {
    if (Number.isFinite(km) && km >= MIN_REAL_MOVE_KM) {
      reasons.push(`در ستاد با پیمایش ${km} km`);
      score += 0.35;
    } else if (hqRet && elapsedDays != null && elapsedDays >= (approved || 1) + win.after) {
      reasons.push('برگشت ستاد و گذشت از پنجره مصوب');
      score += 0.3;
    } else if (!exit) {
      score -= 0.05;
    }
  }

  if (loading) {
    reasons.push('بارگیری در جریان');
    score += 0.25;
  }

  if (item.liveGps?.moving && !atHqNow(item)) {
    reasons.push('در حال حرکت خارج از ستاد');
    score -= 0.35;
  }

  if (Number.isFinite(km) && km >= MIN_REAL_MOVE_KM && !atHqNow(item)) {
    reasons.push('پیمایش معنادار — احتمالاً در مسیر');
    score -= 0.2;
  }

  if (!exit && !item.zoneVisits?.length && !item.liveGps) {
    reasons.push('داده GPS/حصار ناکافی');
    score = Math.min(score, 0.55);
    score = Math.max(score, 0.45);
  }

  const origin = item.loadingPlace || item.warehouseLoading?.originCity;
  const loadExitZone = item.warehouseGps?.exit?.zone;
  if (origin && loadExitZone && !loadingZoneMatchesOrigin(loadExitZone, origin)) {
    reasons.push('خروج بارگیری با محل اعلام هم‌خوان نیست');
    score -= 0.1;
  }

  score = Math.max(0, Math.min(1, Math.round(score * 100) / 100));

  let status = 'uncertain';
  if (score >= 0.72) status = 'closed';
  else if (score <= 0.38 && !loading) status = 'open';
  else if (fakeExit && atHqNow(item)) status = 'open';
  else if (destOk && hqRet) status = 'closed';
  else if (atHqNow(item) && Number.isFinite(km) && km >= MIN_REAL_MOVE_KM && isStopped(item)) {
    status = 'closed';
  }

  if (status === 'uncertain' && reasons.length === 0) reasons.push('شواهد متوسط');

  const statusFa =
    status === 'closed' ? 'تمام / در ستاد' : status === 'open' ? 'باز' : 'نامشخص';

  return { status, score, reasons, fakeExit, statusFa };
}

function isTourResolvedByAssessment(item) {
  const r = item.tourResolution;
  if (r?.status === 'closed') return true;
  if (r?.status === 'open') return false;
  return null;
}

module.exports = {
  assessTourResolution,
  assessFakeExit,
  isTourResolvedByAssessment,
  atHqNow,
  approvedWindowDays,
  MIN_REAL_MOVE_KM,
  FAKE_EXIT_MAX_KM,
};