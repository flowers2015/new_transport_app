/**
 * تورهای باز — فقط خواندنی برای داشبورد ترابری
 */
const pool = require('../db');
const { BASE_COMPLEX_KEYWORDS } = require('../services/gpsTourAnalyzer');
const {
  isKingGpsConfigured,
  getLocations,
  getEvents,
  formatDt,
} = require('../services/kingGpsClient');
const { parseZoneEvents } = require('../services/gpsTourAnalyzer');
const {
  extractOdometerReading,
  extractEngineRpm,
  extractSupplyVoltage,
  extractLiveSpeed,
  classifyMotionEngineState,
  MOTION_SPEED_MOVING_MIN,
  extractFridgeTemperature,
  isTrailerFridgeVehicleCode,
  kingLocationParams,
  resolveTrailerFridgeReading,
  resolveFleetRangeScope,
} = require('../services/gpsTelemetryProfile');
const {
  normalizeFreightAnnouncementStatus,
  statusMatchesAny,
} = require('../utils/freightEnums');
const { fetchDispatchBoardEntries } = require('../services/dispatch/dispatchBoard');
const {
  isHqCoords,
  isHqZoneName,
  isStaffCampusName,
  isTehranCampusZone,
  isStaffCampusCoords,
  loadingZonesForOrigin,
  destCityMatchesFence,
  DEST_EQUIV_CLUSTERS,
} = require('../services/openTourGeoSites');
const {
  assessTourResolution,
  pastApprovedWindow,
  settledHomeWithoutEvidence,
} = require('../services/openTourResolution');
const {
  applyOpenTourJudgment,
  liveStillOnCampus,
  liveLooksOnRoad,
  MIN_TOUR_KM,
} = require('../services/openTourJudge');
const {
  catalogs: delayNoteCatalogs,
  loadNotesByAnnouncementIds,
  attachDelayNotes,
  stampTourEndedOnNotes,
  stampNotesLeftBoard,
  upsertDelayNote,
  listDriverNotes,
  listAllDelayNotes,
  countDelayNotes,
  isInspectorUser,
  patchNoteOnPayloads,
} = require('../services/openTourDelayNotes');
const {
  getOpenToursSnapshot,
  setOpenToursSnapshot,
  allSnapshotPayloads,
  wrapPayload,
  setComputeOpenFreightTours,
} = require('../services/openFreightToursSnapshot');

const DRIVER_NAME_JOINS = `
  LEFT JOIN drivers d ON fa.assigned_driver_id = d.id
  LEFT JOIN personal_drivers pd ON fa.assigned_driver_id = pd.id
`;

const RESOLVED_DRIVER_NAME_SQL = `NULLIF(TRIM(COALESCE(
  fa.assigned_driver_name, d.name, pd.name
)), '')`;

/** همان وضعیت‌های قابل‌نمایش پیگیری اعلام‌بار زنده (پیش از اتمام تخصیص) */
const TRANSPORT_LIVE_BOARD_STATUSES = [
  'PendingCompanyAssignment',
  'PendingPersonalAssignment',
  'Assigned',
  'InTransit',
];

const TRANSPORT_LIVE_EXCLUDED_NORM = new Set([
  'ChangeRequested',
  'Finalized',
  'Cancelled',
  'Archived',
  'Leftover',
  'ReturnedToCreator',
  'Draft',
  'Rejected',
  'ReAnnounced',
]);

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

function isStaffComplex(zoneName) {
  const name = String(zoneName || '')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .toLowerCase();
  if (!name.trim()) return false;
  return BASE_COMPLEX_KEYWORDS.some((h) => name.includes(h.toLowerCase()));
}

function safeFloat(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function loadingStatusFa(st) {
  const s = String(st || '');
  if (s === 'in_progress') return 'در حال بارگیری';
  if (s === 'completed') return 'تمام‌شده';
  return 'شروع‌نشده';
}

function parseZoneMarkersJson(raw) {
  if (!raw) return [];
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(v) ? v : [];
  } catch (_) {
    return [];
  }
}

function zoneMarkerFromRecord(m) {
  if (!m) return null;
  return {
    type: m.type || m.rawType,
    zone: m.zone,
    time: m.time,
    odometer: safeFloat(m.odometer),
    odometerCan: safeFloat(m.odometerCan),
    odometerSource: m.odometerSource || null,
  };
}

function markerTimeMs(m) {
  const dt = parseKingEventTime(m?.time);
  if (dt) return dt.getTime();
  const d = m?.time ? new Date(m.time) : null;
  return d && !Number.isNaN(d.getTime()) ? d.getTime() : NaN;
}

function isZoneExitType(t) {
  const s = String(t || '');
  return s.includes('خروج') || /zone_out/i.test(s);
}

function isZoneEnterType(t) {
  const s = String(t || '');
  return s.includes('ورود') || /zone_in/i.test(s);
}

function pickMarkerOdoKm(m) {
  if (!m) return null;
  const odo = safeFloat(m.odometer);
  if (odo != null && odo >= 0) return Math.round(odo * 10) / 10;
  return null;
}

function applyTourResolutionToItem(it) {
  if (!it) return;
  it.tourResolution = assessTourResolution(it);
}

/** پیمایش از شروع تور: odo_start ذخیره‌شده، یا ورود/خروج حصار نزدیک خروج بارگیری، منهای CAN/io192 لحظه‌ای */
function applyKmSinceTourStart(it) {
  if (!it) return;
  if (!it.gpsTour?.leftCampus) {
    it.kmSinceTourStart = null;
    return;
  }
  let odoStart = safeFloat(it.gpsTour?.odoStartCan);
  let odoEnd = it.liveGps?.odoCanNow != null ? safeFloat(it.liveGps.odoCanNow) : null;

  const markers = (it.zoneMarkerEvents || [])
    .map(zoneMarkerFromRecord)
    .filter(Boolean);

  const tourStartIso = it.warehouseGps?.exit?.iso || it.gpsTour?.tourStart;
  const tourStartMs = tourStartIso ? new Date(tourStartIso).getTime() : NaN;
  const assignMs = it.assignedAt ? new Date(it.assignedAt).getTime() : NaN;
  const refMs = Number.isFinite(tourStartMs) ? tourStartMs : assignMs;

  if (odoStart == null && Number.isFinite(refMs) && markers.length) {
    const WINDOW_MS = 4 * 3600000;
    const candidates = [];
    for (const m of markers) {
      const odo = pickMarkerOdoKm(m);
      const tms = markerTimeMs(m);
      if (odo == null || !Number.isFinite(tms)) continue;
      if (tms < refMs - WINDOW_MS) continue;
      if (tms > refMs + WINDOW_MS) continue;
      candidates.push({
        odo,
        tms,
        dt: Math.abs(tms - refMs),
        exit: isZoneExitType(m.type),
        enter: isZoneEnterType(m.type),
      });
    }
    candidates.sort((a, b) => {
      if (a.exit !== b.exit) return a.exit ? -1 : 1;
      if (a.enter !== b.enter) return a.enter ? 1 : -1;
      return a.dt - b.dt;
    });
    if (candidates.length) odoStart = candidates[0].odo;
    else {
      const afterAssign = markers
        .map((m) => ({ odo: pickMarkerOdoKm(m), tms: markerTimeMs(m), exit: isZoneExitType(m.type) }))
        .filter((x) => x.odo != null && Number.isFinite(x.tms) && x.tms >= (assignMs || 0) - 600000)
        .sort((a, b) => {
          if (a.exit !== b.exit) return a.exit ? -1 : 1;
          return a.tms - b.tms;
        });
      odoStart = afterAssign[0]?.odo ?? null;
    }
  }

  if (odoEnd == null && Number.isFinite(refMs) && markers.length) {
    const latest = markers
      .map((m) => ({ odo: pickMarkerOdoKm(m), tms: markerTimeMs(m) }))
      .filter((x) => x.odo != null && Number.isFinite(x.tms) && x.tms >= refMs - 120000)
      .sort((a, b) => b.tms - a.tms);
    odoEnd = latest[0]?.odo ?? null;
  }

  if (odoStart != null && odoEnd != null) {
    const delta = odoEnd - odoStart;
    if (Number.isFinite(delta) && delta >= 0 && delta <= 25000) {
      it.kmSinceTourStart = Math.round(delta * 10) / 10;
      return;
    }
  }

  if (odoStart != null && odoEnd != null && odoEnd < odoStart) {
    it.kmSinceTourStart = null;
  }
}

function tehranMinutesOfDay(iso) {
  if (!iso) return null;
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tehran',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const h = Number(parts.find((p) => p.type === 'hour')?.value);
  const m = Number(parts.find((p) => p.type === 'minute')?.value);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

/** انبار شخصی بارگیری (مثلاً امین‌زاده) — شبانه عملیات ندارد؛ عبور چندثانیه‌ای = نویز */
function isPrivateLoadingWarehouseZone(zoneName) {
  const n = String(zoneName || '')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .toLowerCase();
  return (
    (n.includes('امین') && n.includes('زاد')) ||
    n.includes('امین زاده') ||
    n.includes('امین‌زاده')
  );
}

/** فقط برای انبارهای شخصی: شب عملیات بارگیری نداریم (ستاد/شیفت شب جداست) */
function isPrivateLoadingNightSuspect(iso) {
  const mins = tehranMinutesOfDay(iso);
  if (mins == null) return false;
  return mins < 6 * 60 || mins >= 23 * 60;
}

const ZONE_FLICKER_MS = 3 * 60 * 1000;
const MIN_LOAD_STAY_MS = 25 * 60 * 1000;
const TYPICAL_DEPART_MS = 2 * 86400000;
const MAX_LOAD_LOOK_MS = 12 * 86400000;
const MAX_TOUR_START_AFTER_ASSIGN_MS = 2 * 86400000;

function tourStartBoundsFromTimes(assignedAt, loadingEndedAt) {
  const assignMs = assignedAt ? new Date(assignedAt).getTime() : NaN;
  const loadEndMs = loadingEndedAt ? new Date(loadingEndedAt).getTime() : NaN;
  let minMs = Number.isFinite(assignMs) ? assignMs : NaN;
  if (Number.isFinite(loadEndMs)) {
    minMs = Number.isFinite(minMs) ? Math.max(minMs, loadEndMs) : loadEndMs;
  }
  const maxMs = Number.isFinite(assignMs) ? assignMs + MAX_TOUR_START_AFTER_ASSIGN_MS : Infinity;
  return { minMs, maxMs, assignMs };
}

function tmsInTourStartWindow(tms, bounds) {
  if (!Number.isFinite(tms)) return false;
  if (Number.isFinite(bounds.minMs) && tms < bounds.minMs) return false;
  if (Number.isFinite(bounds.maxMs) && tms > bounds.maxMs) return false;
  return true;
}

function normZoneText(s) {
  return String(s || '')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/‌/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function isRouteFence(zoneName) {
  const n = normZoneText(zoneName);
  if (!n) return false;
  if (n.startsWith('مسیر') || n.includes('جاده ') || n.includes('-چابهار') || n.includes('ایرانشهر-')) {
    return true;
  }
  // دالان بین‌شهری مثل «کرمان-جیرفت-بندرعباس» یا «اهواز بروجرد-دزفول-اهواز» توقف مشتری نیست
  return (n.match(/-/g) || []).length >= 2;
}

function isHqHomeDepot(zoneName) {
  return isHqReturnOrWorkshop(zoneName);
}

/** کارخانه/محل بارگیری — تور اینجا تمام نمی‌شود */
function isLoadingPlantZone(zoneName) {
  const n = normZoneText(zoneName);
  return (
    n.includes('شهرلبنیات') ||
    n.includes('شهر لبنیات') ||
    n.includes('فروتلند') ||
    n.includes('پاندا') ||
    n.includes('گلفام') ||
    (n.includes('امین') && n.includes('زاد')) ||
    n.includes('کارخانه میهن') ||
    n.includes('بابک') ||
    n.includes('شهربابک')
  );
}

/** برگشت به انبار/تعمیرگاه ستاد = اتمام تور */
function isHqReturnOrWorkshop(zoneName) {
  if (isHqZoneName(zoneName)) return true;
  const n = normZoneText(zoneName);
  if (!n || isLoadingPlantZone(zoneName)) return false;
  if (n.includes('تعمیرگاه') || n.includes('workshop') || n.includes('fms')) return true;
  if (n.includes('انبار مرکزی') || n.includes('پخش تهران') || n.includes('شهر نوشیدنی')) return true;
  if (n.includes('ستاد') && (n.includes('انبار') || n.includes('مجتمع') || n.includes('تعمیر'))) {
    return true;
  }
  return false;
}

/** بعد از شروع تور و دیدن مقصد، ورود به هر نقطه مجموعه تهران پایان تور است */
function isTourEndCampusZone(zoneName) {
  return Boolean(zoneName) && (isTehranCampusZone(zoneName) || isHqReturnOrWorkshop(zoneName));
}

/** King زمان بدون zone را UTC می‌فرستد؛ تهران ثابت UTC+03:30 است */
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

function zoneMatchesPlace(zoneName, place) {
  const z = normZoneText(zoneName);
  const p = normZoneText(place);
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
  ];
  return keys.some((k) => z.includes(k) && p.includes(k));
}

function stayMatchesLoadingOrigin(stay, place) {
  if (!stay || !place) return false;
  if (isHqReturnOrWorkshop(stay.zone)) return false;
  if (zoneMatchesPlace(stay.zone, place)) return true;
  const aliases = loadingZonesForOrigin(place);
  return aliases.some((a) => zoneMatchesPlace(stay.zone, a));
}

function stampFromIso(iso, zone) {
  return { ...toTehranDisplay(iso), zone, iso };
}

function parseFenceEvents(markers) {
  const evs = [];
  for (const m of markers || []) {
    const zone = m.zone;
    const type = String(m.type || m.rawType || '');
    const isIn = /ورود|in/i.test(type);
    const isOut = /خروج|out/i.test(type);
    if (!zone || (!isIn && !isOut) || isRouteFence(zone)) continue;
    const parsedT = parseKingEventTime(m.time);
    const tms = parsedT ? parsedT.getTime() : NaN;
    if (!Number.isFinite(tms)) continue;
    evs.push({ zone, isIn, isOut, time: m.time, tms, staff: isStaffComplex(zone) });
  }
  evs.sort((a, b) => a.tms - b.tms);
  const drop = new Set();
  for (let i = 0; i < evs.length; i++) {
    const a = evs[i];
    for (let j = i + 1; j < evs.length; j++) {
      const b = evs[j];
      if (b.tms - a.tms > ZONE_FLICKER_MS) break;
      if (a.zone !== b.zone) continue;
      if ((a.isIn && b.isOut) || (a.isOut && b.isIn)) {
        const campus = isTehranCampusZone(a.zone) || isHqReturnOrWorkshop(a.zone);
        if (campus) {
          if (a.isIn && b.isOut) drop.add(j);
          else drop.add(i);
        } else {
          drop.add(i);
          drop.add(j);
        }
      }
    }
    if (
      isPrivateLoadingWarehouseZone(a.zone) &&
      isPrivateLoadingNightSuspect(a.time) &&
      !drop.has(i)
    ) {
      const pair = evs.findIndex(
        (b, j) =>
          j > i &&
          !drop.has(j) &&
          b.zone === a.zone &&
          b.tms - a.tms <= ZONE_FLICKER_MS &&
          ((a.isIn && b.isOut) || (a.isOut && b.isIn))
      );
      if (pair >= 0) {
        drop.add(i);
        drop.add(pair);
      }
    }
  }
  return evs.filter((_, idx) => !drop.has(idx));
}

function collectZoneStays(events) {
  const stays = [];
  for (let i = 0; i < events.length; i++) {
    const a = events[i];
    if (!a.isIn) continue;
    let out = null;
    for (let j = i + 1; j < events.length; j++) {
      const b = events[j];
      if (b.zone === a.zone && b.isOut) {
        out = b;
        break;
      }
    }
    if (!out) {
      const leftForOther = events.some(
        (b) => b.tms > a.tms + 90 * 1000 && b.zone !== a.zone && !isRouteFence(b.zone)
      );
      if (leftForOther) continue;
    }
    const outMs = out ? out.tms : null;
    stays.push({
      zone: a.zone,
      inEv: a,
      outEv: out,
      inMs: a.tms,
      outMs,
      dur: outMs != null ? outMs - a.tms : 0,
      staff: a.staff,
    });
  }
  return stays;
}

const MIN_FENCE_STOP_MS = 30 * 60 * 1000;
const EXCESSIVE_OFFCAMPUS_STOP_MS = 4 * 60 * 60 * 1000;

function formatStayFa(ms) {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const mins = Math.max(0, Math.round(ms / 60000));
  if (mins < 60) return `${mins} دقیقه`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const d = Math.floor(h / 24);
  const rh = h % 24;
  if (d > 0) {
    if (rh && m) return `${d} روز و ${rh} ساعت و ${m} دقیقه`;
    if (rh) return `${d} روز و ${rh} ساعت`;
    if (m) return `${d} روز و ${m} دقیقه`;
    return `${d} روز`;
  }
  return m ? `${h} ساعت و ${m} دقیقه` : `${h} ساعت`;
}

function clockHm(timeStr) {
  const s = String(timeStr || '');
  return s.length >= 5 ? s.slice(0, 5) : s || null;
}

function liveLeftOpenFenceStay(it, stayZone) {
  const live = it.liveGps;
  if (!live) return false;
  const zoneNow = String(live.nearestZone || '').trim();
  const speed = live.speed;
  const moving = live.moving === true || (speed != null && speed > 15);
  if (zoneNow && stayZone && !citiesLooselyMatch(zoneNow, stayZone)) return true;
  if (moving && speed != null && speed >= 25) return true;
  return false;
}

function applyFenceStopCards(it) {
  const markers = (it.zoneMarkerEvents || []).length
    ? it.zoneMarkerEvents
    : (it.zoneVisits || [])
        .filter((v) => v.iso || v.time)
        .map((v) => ({ type: v.type, zone: v.zone, time: v.iso || v.time }));
  if (!markers.length) {
    it.fenceStops = [];
    return;
  }
  const events = parseFenceEvents(markers);
  const stays = collectZoneStays(events);
  const now = Date.now();
  const assignMs = it.assignedAt ? new Date(it.assignedAt).getTime() : NaN;
  const seen = new Set();
  const cards = [];
  for (const s of stays) {
    if (!s.zone || isRouteFence(s.zone) || isTehranCampusZone(s.zone)) continue;
    if (Number.isFinite(assignMs) && s.inMs < assignMs) continue;
    let closed = s.outMs != null;
    if (!closed && liveLeftOpenFenceStay(it, s.zone)) {
      continue;
    }
    const endMs = closed ? s.outMs : now;
    const dur = endMs - s.inMs;
    if (dur < MIN_FENCE_STOP_MS) continue;
    const key = `${s.zone}|${s.inMs}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const inDisp = toTehranDisplay(s.inEv.time);
    const outDisp = closed ? toTehranDisplay(s.outEv.time) : { jalali: null, time: null };
    cards.push({
      zone: s.zone,
      inJalali: inDisp.jalali,
      inTime: clockHm(inDisp.time),
      outJalali: outDisp.jalali,
      outTime: clockHm(outDisp.time),
      inside: !closed,
      durationFa: formatStayFa(dur),
      durationMs: dur,
      inMs: s.inMs,
    });
  }
  cards.sort((a, b) => a.inMs - b.inMs);
  it.fenceStops = cards.map(({ inMs, ...rest }) => rest);
}

function fenceStayMs(s) {
  const n = Number(s?.durationMs);
  if (Number.isFinite(n) && n > 0) return n;
  const t = String(s?.durationFa || '');
  const day = t.match(/(\d+)\s*روز/);
  const hour = t.match(/(\d+)\s*ساعت/) || t.match(/(\d+)\s*س(?:\s|$)/);
  const min = t.match(/(\d+)\s*دقیقه/) || t.match(/(\d+)\s*د(?:\s|$)/);
  let ms = 0;
  if (day) ms += Number(day[1]) * 86400000;
  if (hour) ms += Number(hour[1]) * 3600000;
  if (min) ms += Number(min[1]) * 60000;
  return ms;
}

/** پاستوریزه: باید >۰ تا ۸؛ بستنی: باید < -۱۵. فقط بعد از شروع تور واقعی. */
function fridgeTempOutOfRange(item) {
  const temp = item.liveGps?.temp1;
  if (temp == null || item.liveGps?.fridgeSensorAbsent) return false;
  if (isDairyLineItem(item)) return temp <= 0 || temp > 8;
  if (isIceCreamLineItem(item)) return temp >= -15;
  return false;
}

function applyFridgeAlert(item) {
  if (!item.liveGps) return;
  item.liveGps.fridgeAlert = false;
  if (item.liveGps.fridgeSensorAbsent || item.liveGps.temp1 == null) return;
  if (!tourDepartureRecorded(item)) return;
  if (item.tourResolution?.status === 'closed') return;
  if (destinationVisited(item)) return;
  if (returnedToHqAfterDest(item) || returnedToHqAfterExit(item)) return;
  if (liveStillOnCampus(item) || item.liveGps.atStaffDepot || stoppedInCampusOrDepot(item)) return;
  item.liveGps.fridgeAlert = fridgeTempOutOfRange(item);
}

/** توقف جاری ≥۴ ساعت در حصار غیرستاد + محدوده برون‌شهری */
function assessExcessiveOffCampusStop(item) {
  if (!item.liveGps) return null;
  const zoneNow = item.liveGps.nearestZone;
  if (item.liveGps.atStaffDepot) return null;
  if (zoneNow && isTehranCampusZone(zoneNow)) return null;
  const scope =
    item.liveGps.rangeScope ||
    (zoneNow && !isTehranCampusZone(zoneNow) && !isStaffCampusName(zoneNow)
      ? 'interurban'
      : null);
  if (scope !== 'interurban') return null;
  const ongoing = (item.fenceStops || []).filter(
    (s) => s.inside && fenceStayMs(s) >= EXCESSIVE_OFFCAMPUS_STOP_MS
  );
  if (!ongoing.length) return null;
  const longest = ongoing.reduce((a, b) => (fenceStayMs(a) >= fenceStayMs(b) ? a : b));
  const dur = fenceStayMs(longest);
  return {
    zone: longest.zone || zoneNow || null,
    durationFa: formatStayFa(dur),
    durationMs: dur,
    rangeScope: 'interurban',
  };
}

function isDestLikeZone(zoneName, destCities, routeCities) {
  return fenceMatchesDestCities(zoneName, destCities, routeCities);
}

/**
 * یک تور: بارگیری واقعی → خروج همان محل = شروع · برگشت ستاد بعد از مقصد = پایان
 * آخرین خروج ستاد چند روز بعد (سفر بعدی) استفاده نمی‌شود.
 */
function inferTourWindows(markers, ctx = {}) {
  const events = parseFenceEvents(markers);
  const assignedMs = ctx.assignedAt ? new Date(ctx.assignedAt).getTime() : NaN;
  const loadStartMs = ctx.loadingStartedAt ? new Date(ctx.loadingStartedAt).getTime() : NaN;
  const loadEndMs = ctx.loadingEndedAt ? new Date(ctx.loadingEndedAt).getTime() : NaN;
  const bounds = tourStartBoundsFromTimes(ctx.assignedAt, ctx.loadingEndedAt);
  const fromMs = Number.isFinite(assignedMs)
    ? assignedMs
    : Number.isFinite(loadStartMs)
      ? loadStartMs
      : events[0]?.tms || 0;
  const scoped = events.filter((e) => e.tms >= fromMs);
  const stays = collectZoneStays(scoped);

  const typicalEnd = Number.isFinite(assignedMs) ? assignedMs + TYPICAL_DEPART_MS : Infinity;
  const lookEnd = Number.isFinite(assignedMs) ? assignedMs + MAX_LOAD_LOOK_MS : Infinity;
  const place = ctx.loadingPlace || '';

  const hasPlace = Boolean(String(place || '').trim());
  const plantLong = stays.filter(
    (s) => isLoadingPlantZone(s.zone) && s.inMs <= lookEnd && s.dur >= MIN_LOAD_STAY_MS
  );
  const typicalLong = stays.filter(
    (s) => s.inMs <= typicalEnd && s.dur >= MIN_LOAD_STAY_MS && !isHqReturnOrWorkshop(s.zone)
  );
  const typicalAny = stays.filter(
    (s) => s.inMs <= typicalEnd && s.dur >= MIN_LOAD_STAY_MS && !isHqReturnOrWorkshop(s.zone)
  );
  const lateLong = stays.filter(
    (s) => s.inMs <= lookEnd && s.dur >= MIN_LOAD_STAY_MS && !isHqReturnOrWorkshop(s.zone)
  );

  function pickLastOriginStay(list) {
    const matches = list.filter(
      (s) => stayMatchesLoadingOrigin(s, place) && s.inMs <= lookEnd && (s.dur >= 10 * 60 * 1000 || !s.outEv)
    );
    if (!matches.length) return null;
    if (Number.isFinite(loadEndMs)) {
      const covering = matches.filter((s) => {
        const out = s.outMs != null ? s.outMs : Infinity;
        return s.inMs <= loadEndMs && out >= loadEndMs - 10 * 60 * 1000;
      });
      if (covering.length) {
        return covering.sort((a, b) => (b.outMs || 0) - (a.outMs || 0))[0];
      }
      const afterEnd = matches.filter((s) => (s.outMs != null ? s.outMs : s.inMs) >= loadEndMs);
      if (afterEnd.length) {
        return afterEnd.sort((a, b) => (a.outMs || a.inMs) - (b.outMs || b.inMs))[0];
      }
    }
    return matches.sort((a, b) => (b.outMs || b.inMs) - (a.outMs || a.inMs))[0];
  }

  let loadStay = null;
  if (hasPlace) {
    loadStay = pickLastOriginStay(stays);
  } else {
    loadStay =
      plantLong.sort((a, b) => a.inMs - b.inMs)[0] ||
      typicalLong.sort((a, b) => a.inMs - b.inMs)[0] ||
      typicalAny.sort((a, b) => a.inMs - b.inMs)[0] ||
      lateLong.sort((a, b) => a.inMs - b.inMs)[0] ||
      null;
  }

  let entry = null;
  let exit = null;
  if (loadStay) {
    const inIso = parseKingEventTime(loadStay.inEv.time) || loadStay.inEv.time;
    entry = stampFromIso(inIso, loadStay.zone);
    if (loadStay.outEv) {
      const outIso = parseKingEventTime(loadStay.outEv.time) || loadStay.outEv.time;
      exit = stampFromIso(outIso, loadStay.zone);
    }
  }

  if (!exit && hasPlace) {
    const originOuts = scoped.filter(
      (e) => e.isOut && stayMatchesLoadingOrigin({ zone: e.zone }, place)
    );
    let pick = null;
    if (Number.isFinite(loadEndMs)) {
      pick =
        originOuts
          .filter((e) => e.tms >= loadEndMs - 15 * 60 * 1000)
          .sort((a, b) => a.tms - b.tms)[0] || null;
    }
    if (!pick && originOuts.length) {
      pick = originOuts.sort((a, b) => b.tms - a.tms)[0];
    }
    if (pick && Number.isFinite(assignedMs) && pick.tms < assignedMs) pick = null;
    if (pick && Number.isFinite(loadEndMs) && pick.tms < loadEndMs) pick = null;
    if (pick) {
      const outIso = parseKingEventTime(pick.time) || pick.time;
      exit = stampFromIso(outIso, pick.zone);
    }
  }

  if (exit) {
    const exMs = new Date(exit.iso).getTime();
    if (Number.isFinite(assignedMs) && exMs < assignedMs) exit = null;
    if (exit && Number.isFinite(loadEndMs) && new Date(exit.iso).getTime() < loadEndMs) exit = null;
  }

  const destCities = ctx.destCities || [];
  const routeCities = ctx.routeCities || [];
  const afterMs = Number.isFinite(bounds.minMs) ? bounds.minMs : scoped[0]?.tms || 0;
  let lastLeave = null;
  for (const out of scoped) {
    if (!out.isOut || !isTehranCampusZone(out.zone) || out.tms < afterMs) continue;
    if (!tmsInTourStartWindow(out.tms, bounds)) continue;
    if (isDestLikeZone(out.zone, destCities, routeCities)) continue;
    const nextIn = scoped.find(
      (e) => e.isIn && !isRouteFence(e.zone) && e.tms > out.tms + 90 * 1000
    );
    if (nextIn && isTehranCampusZone(nextIn.zone)) continue;
    lastLeave = out;
    break;
  }
  const leftCampus = Boolean(lastLeave);
  const leaveExit = lastLeave
    ? stampFromIso(parseKingEventTime(lastLeave.time) || lastLeave.time, lastLeave.zone)
    : null;

  let tourEnd = null;
  const destHits = scoped.filter(
    (e) =>
      isDestLikeZone(e.zone, destCities, routeCities) &&
      (!Number.isFinite(assignedMs) || e.tms >= assignedMs)
  );
  if (destHits.length && lastLeave) {
    const firstDestMs = Math.min(...destHits.map((e) => e.tms));
    const leaveMs = lastLeave.tms;
    for (const ev of scoped) {
      if (!ev.isIn || ev.tms < firstDestMs + 20 * 60 * 1000) continue;
      if (Number.isFinite(leaveMs) && ev.tms < leaveMs) continue;
      if (!isTourEndCampusZone(ev.zone)) continue;
      const endIso = parseKingEventTime(ev.time) || ev.time;
      tourEnd = stampFromIso(endIso, ev.zone);
      break;
    }
  }

  return { entry, exit, tourEnd, leftCampus, leaveExit };
}

function buildWarehouseGpsFromMarkers(markers, tourStart, startHub, ctx = {}) {
  const inferred = inferTourWindows(markers, {
    loadingPlace: ctx.loadingPlace || startHub,
    assignedAt: ctx.assignedAt,
    loadingStartedAt: ctx.loadingStartedAt,
    loadingEndedAt: ctx.loadingEndedAt,
    destCities: ctx.destCities,
    routeCities: ctx.routeCities,
  });
  let { entry, exit } = inferred;
  if (!exit && tourStart) {
    exit = {
      ...toTehranDisplay(tourStart),
      zone: startHub || 'شروع تور',
      iso: tourStart,
      inferred: true,
    };
  }
  return { entry, exit, tourEnd: inferred.tourEnd };
}

function applyTourStartWindowGuard(it) {
  const bounds = tourStartBoundsFromTimes(it.assignedAt, it.warehouseLoading?.endedAt);
  const startIso = it.gpsTour?.tourStart;
  const startMs = startIso ? new Date(startIso).getTime() : NaN;
  if (startIso && !tmsInTourStartWindow(startMs, bounds)) {
    it.gpsTour = {
      ...(it.gpsTour || {}),
      tourStart: null,
      startHub: null,
      startDisplay: { jalali: null, time: null },
      leftCampus: false,
      mileageCan: null,
      odoStartCan: null,
    };
  }
  const exitIso = it.warehouseGps?.exit?.iso;
  if (exitIso) {
    const ex = new Date(exitIso).getTime();
    if (Number.isFinite(bounds.assignMs) && ex < bounds.assignMs) {
      it.warehouseGps = { ...it.warehouseGps, exit: null };
    } else if (Number.isFinite(bounds.minMs) && ex < bounds.minMs && it.warehouseLoading?.endedAt) {
      it.warehouseGps = { ...it.warehouseGps, exit: null };
    }
  }
}

function applyInferredTourToItem(it) {
  const markers = (it.zoneMarkerEvents || []).length
    ? it.zoneMarkerEvents
    : (it.zoneVisits || [])
        .filter((v) => v.iso)
        .map((v) => ({ type: v.type, zone: v.zone, time: v.iso }));
  if (!markers.length) {
    applyTourStartWindowGuard(it);
    return;
  }
  const inferred = inferTourWindows(markers, {
    loadingPlace: it.loadingPlace,
    assignedAt: it.assignedAt,
    loadingStartedAt: it.warehouseLoading?.startedAt,
    loadingEndedAt: it.warehouseLoading?.endedAt,
    destCities: (it.destinations || []).map((d) => d.city),
    routeCities: it.routeCityNames || [],
  });
  const prevWh = it.warehouseGps || {};
  const destCities = (it.destinations || []).map((d) => d.city);
  const routeCities = it.routeCityNames || [];
  const prevHub = it.gpsTour?.startHub;
  const prevStart = it.gpsTour?.tourStart;
  if (prevHub && isDestLikeZone(prevHub, destCities, routeCities)) {
    it.destFenceHits = [
      ...(it.destFenceHits || []),
      { zone: prevHub, type: 'start_hub', time: prevStart, iso: prevStart },
    ];
  }
  const bounds = tourStartBoundsFromTimes(it.assignedAt, it.warehouseLoading?.endedAt);
  let startIso = inferred.leaveExit?.iso || (inferred.leftCampus ? inferred.exit?.iso : null) || null;
  if (startIso && !tmsInTourStartWindow(new Date(startIso).getTime(), bounds)) startIso = null;
  const startHubGuess = startIso
    ? inferred.leaveExit?.zone || inferred.exit?.zone || prevHub || null
    : null;
  if (startHubGuess && isDestLikeZone(startHubGuess, destCities, routeCities)) {
    it.destFenceHits = [
      ...(it.destFenceHits || []),
      { zone: startHubGuess, type: 'start_hub', time: startIso, iso: startIso },
    ];
    startIso = null;
  }
  const leftCampus = Boolean(startIso);
  it.warehouseGps = {
    entry: inferred.entry || prevWh.entry || null,
    exit: inferred.exit || prevWh.exit || null,
    tourEnd: inferred.tourEnd || null,
  };
  it.gpsTour = {
    ...(it.gpsTour || {}),
    tourStart: startIso,
    tourEnd: inferred.tourEnd?.iso || null,
    startHub: startIso
      ? inferred.leaveExit?.zone || inferred.exit?.zone || it.gpsTour?.startHub || null
      : null,
    endHub: inferred.tourEnd?.zone || null,
    startDisplay: startIso ? toTehranDisplay(startIso) : { jalali: null, time: null },
    endDisplay: inferred.tourEnd ? toTehranDisplay(inferred.tourEnd.iso) : { jalali: null, time: null },
    endedAtStaff: Boolean(inferred.tourEnd),
    leftCampus,
    mileageCan: startIso ? it.gpsTour?.mileageCan ?? null : null,
    odoStartCan: startIso ? it.gpsTour?.odoStartCan ?? null : null,
  };
}

function buildZoneVisitList(markers, limit = 24) {
  const rows = [];
  for (const m of markers || []) {
    if (isRouteFence(m.zone)) continue;
    const dt = parseKingEventTime(m.time);
    const iso = dt ? dt.toISOString() : m.time;
    const tms = dt ? dt.getTime() : 0;
    rows.push({
      type: String(m.type || m.rawType || '—'),
      zone: m.zone || '—',
      iso,
      tms,
      ...toTehranDisplay(iso),
    });
  }
  rows.sort((a, b) => a.tms - b.tms);
  return rows.slice(-limit).map(({ tms, ...rest }) => rest);
}

function parseMissionDays(v) {
  if (v == null || v === '') return null;
  const s = toEnDigits(v).trim();
  if (/نیست|نامشخص|ندارد/i.test(s)) return null;
  const direct = Number(s);
  if (Number.isFinite(direct) && direct > 0) return Math.round(direct * 10) / 10;
  const m = s.match(/\d+(\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 10) / 10 : null;
}

/** ستون «حق ماموریت مصوب» در مدیریت شهرها — در عمل مدت مصوب (روز) است */
function parseApprovedAllowanceDays(v) {
  if (v == null || v === '') return null;
  const n = Number(toEnDigits(v));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 10) / 10 : null;
}

function cityMatchKey(s) {
  return toEnDigits(s)
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/آ|أ|إ|ٱ/g, 'ا')
    .replace(/[()،,]/g, ' ')
    .replace(/شهرستان/g, ' ')
    .replace(/‌/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function cityCompactKey(s) {
  return cityMatchKey(s).replace(/\s+/g, '');
}

function citiesLooselyMatch(a, b) {
  const x = cityMatchKey(a);
  const y = cityMatchKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const xc = cityCompactKey(a);
  const yc = cityCompactKey(b);
  if (xc && yc && xc === yc) return true;
  if (xc.length >= 3 && yc.length >= 3 && (xc.includes(yc) || yc.includes(xc))) return true;
  if (x.includes(y) || y.includes(x)) return true;
  const xt = x.split(' ').filter((t) => t.length >= 2);
  const yt = y.split(' ').filter((t) => t.length >= 2);
  return xt.some((t) => yt.includes(t));
}

function stripFenceDecorations(s) {
  return cityMatchKey(s)
    .replace(/شعبه/g, ' ')
    .replace(/سردخانه/g, ' ')
    .replace(/نمایندگی/g, ' ')
    .replace(/نماینده/g, ' ')
    .replace(/پخش/g, ' ')
    .replace(/سازمانی/g, ' ')
    .replace(/زنجیره\s*ای/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** شهرهای نزدیک عملیاتی — فقط برای تطبیق حصار با مقصد اعلام‌شده */
const DEST_NEAR = [
  ['آبادان', 'خرمشهر', 'اروندکنار'],
  ['بندرعباس', 'بندرلنگه', 'قشم', 'میناب'],
  ['تهران', 'پخش تهران', 'ورامین', 'ری'],
  ...(Array.isArray(DEST_EQUIV_CLUSTERS) ? DEST_EQUIV_CLUSTERS : []),
];

function destNearMatch(zoneLabel, destCities) {
  const z = stripFenceDecorations(zoneLabel);
  return DEST_NEAR.some(
    (cluster) =>
      cluster.some((c) => citiesLooselyMatch(z, c) || citiesLooselyMatch(zoneLabel, c)) &&
      (destCities || []).some((d) => cluster.some((c) => citiesLooselyMatch(d, c)))
  );
}

function fenceMatchesDestCities(zone, destCities, routeCities = []) {
  if (!zone || isRouteFence(zone) || isLoadingPlantZone(zone)) return false;
  if (isHqReturnOrWorkshop(zone)) return false;
  const dests = (destCities || []).filter(Boolean);
  if (!dests.length) return false;
  const stripped = stripFenceDecorations(zone);
  if (dests.some((c) => citiesLooselyMatch(stripped, c) || citiesLooselyMatch(zone, c) || destCityMatchesFence(zone, c))) {
    return true;
  }
  if (destNearMatch(zone, dests) || destNearMatch(stripped, dests)) return true;
  for (const rc of routeCities) {
    if (!citiesLooselyMatch(stripped, rc) && !citiesLooselyMatch(zone, rc)) continue;
    if (dests.some((d) => citiesLooselyMatch(rc, d))) return true;
    if (destNearMatch(rc, dests)) return true;
  }
  return false;
}

/** مثل ادمین/مالی: نام شهر جدول مسیرها باید با مقصد یکی باشد (نه شامل بودن) */
function pickExactCityRoute(routeRows, city) {
  const key = cityCompactKey(city);
  if (!key) return null;
  let best = null;
  for (const rt of routeRows) {
    if (rt.is_active === false) continue;
    if (cityCompactKey(rt.city) !== key) continue;
    const allowanceDays = parseApprovedAllowanceDays(rt.approved_allowance);
    const expectedRaw =
      rt.expected_days != null && String(rt.expected_days).trim() !== ''
        ? String(rt.expected_days).trim()
        : null;
    const days = allowanceDays ?? parseMissionDays(expectedRaw);
    const km = Number(rt.round_trip_km) || 0;
    const active = rt.is_active !== false;
    const score =
      (allowanceDays != null ? 16 : 0) +
      (days != null ? 8 : 0) +
      (active ? 2 : 0) +
      (km > 0 ? 1 : 0);
    if (!best || score > best.score || (score === best.score && km > best.km)) {
      const raw =
        allowanceDays != null ? String(allowanceDays) : expectedRaw;
      best = { days, raw, km, score, city: rt.city };
    }
  }
  return best;
}

const LOCAL_STAFF_CITIES = [
  'البرز',
  'ورامین',
  'کرج',
  'فردیس',
  'نظرآباد',
  'گرمدره',
  'ماهدشت',
  'پاکدشت',
  'پیشوا',
  'شهرنوشیدنی',
  'شهر نوشیدنی',
];

function isLocalStaffCity(city) {
  const key = cityCompactKey(city);
  if (!key) return false;
  return LOCAL_STAFF_CITIES.some((c) => cityCompactKey(c) === key);
}

function isLocalStaffOnlyDests(dests) {
  const list = (dests || []).filter((d) => (d.city || '').trim());
  if (!list.length) return false;
  return list.every((d) => isLocalStaffCity(d.city));
}

function tourStartIsoForItem(it) {
  return (
    it.warehouseGps?.exit?.iso ||
    it.gpsTour?.tourStart ||
    it.warehouseLoading?.endedAt ||
    null
  );
}

/** مدت مأموریت و «بیش از مصوب» فقط از خروج/شروع تور — نه پایان بارگیری انبار */
function tourMissionStartIso(it) {
  return it.warehouseGps?.exit?.iso || it.gpsTour?.tourStart || null;
}

function loadingTimeMs(value) {
  if (!value) return NaN;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : NaN;
}

/**
 * شروع/پایان بارگیری از همان اعلام‌بار.
 * بستنی دو محله: اگر هر دو تمام شده باشند دیرترِ پایان‌ها؛ اگر فقط یکی باشد همان یکی.
 * اگر مرحله‌ای هنوز در حال بارگیری باشد پایان تور هنوز نیامده.
 */
function resolveAnnouncementLoading(row) {
  const status1 = row?.loading_status ? String(row.loading_status) : '';
  const status2 = row?.loading_status_2 ? String(row.loading_status_2) : '';
  const start1 = row?.loading_started_at || null;
  const start2 = row?.loading_started_at_2 || null;
  const end1 = row?.loading_ended_at || null;
  const end2 = row?.loading_ended_at_2 || null;
  const inProgress = status1 === 'in_progress' || status2 === 'in_progress';
  const starts = [start1, start2].filter(Boolean);
  const ends = [end1, end2].filter(Boolean);
  const startedAt = starts.length
    ? starts.slice().sort((a, b) => loadingTimeMs(a) - loadingTimeMs(b))[0]
    : null;
  const endedAt =
    !inProgress && ends.length
      ? ends.slice().sort((a, b) => loadingTimeMs(b) - loadingTimeMs(a))[0]
      : null;
  let status = status1 || status2 || null;
  if (inProgress) status = 'in_progress';
  else if (endedAt) status = 'completed';
  return { status, startedAt, endedAt, inProgress };
}

function rowAssignMs(row) {
  const t = row?.assigned_at || row?.assignment_finalized_at || row?.updated_at || row?.created_at;
  const ms = t ? new Date(t).getTime() : 0;
  return Number.isFinite(ms) ? ms : 0;
}

function vehicleTourKey(row) {
  const code = row?.vehicle_code != null ? String(row.vehicle_code).trim() : '';
  if (code) return `c:${code}`;
  const id = row?.assigned_vehicle_id != null ? String(row.assigned_vehicle_id).trim() : '';
  return id ? `i:${id}` : '';
}

/** تور زنده بر آرشیو مقدم است؛ برای هر خودرو فقط آخرین تخصیص */
function pickLatestTourRowsPerVehicle(liveRows, archiveRows) {
  const liveByVehicle = new Map();
  const liveNoKey = [];
  for (const row of liveRows || []) {
    const key = vehicleTourKey(row);
    if (!key) {
      liveNoKey.push(row);
      continue;
    }
    const prev = liveByVehicle.get(key);
    if (!prev || rowAssignMs(row) >= rowAssignMs(prev)) liveByVehicle.set(key, row);
  }
  const archiveByVehicle = new Map();
  const archiveNoKey = [];
  for (const row of archiveRows || []) {
    const key = vehicleTourKey(row);
    if (!key) {
      archiveNoKey.push(row);
      continue;
    }
    if (liveByVehicle.has(key)) continue;
    const prev = archiveByVehicle.get(key);
    if (!prev || rowAssignMs(row) >= rowAssignMs(prev)) archiveByVehicle.set(key, row);
  }
  return [
    ...[...liveByVehicle.values()].map((row) => ({ row, rowKind: 'live_board' })),
    ...liveNoKey.map((row) => ({ row, rowKind: 'live_board' })),
    ...[...archiveByVehicle.values()].map((row) => ({ row, rowKind: 'archive_gps' })),
    ...archiveNoKey.map((row) => ({ row, rowKind: 'archive_gps' })),
  ];
}

/** بازهٔ رویداد حصار King: پایان بارگیری؛ اگر نبود تاریخ تخصیص تا ورود/خروج محل بارگیری دیده شود */
function kingEventsFromIso(it) {
  if (loadingEndBelongsToThisAssign(it) && it.warehouseLoading?.endedAt) {
    return it.warehouseLoading.endedAt;
  }
  return (
    it.assignedAt ||
    it.assignmentFinalizedAt ||
    tourStartIsoForItem(it) ||
    it.sortAt ||
    null
  );
}

function companyRowNeedsKingZones(i) {
  if (i.zoneSource === 'king_events' || i.zoneSource === 'king_events_empty' || i.zoneSource === 'no_imei') {
    return false;
  }
  const noVisits = !i.zoneVisits || i.zoneVisits.length === 0;
  const noWhTimes = !i.warehouseGps?.entry?.jalali && !i.warehouseGps?.exit?.jalali;
  return noVisits || noWhTimes;
}

function attachTourMetrics(items, nowMs) {
  for (const it of items) {
    const startIso = tourMissionStartIso(it);
    if (!startIso) {
      it.tourElapsedDays = null;
      it.tourElapsedHours = null;
      it.missionDaysDelta = null;
      it.daysOverApproved = null;
      continue;
    }
    const startMs = new Date(startIso).getTime();
    if (!Number.isFinite(startMs)) {
      it.tourElapsedDays = null;
      it.tourElapsedHours = null;
      it.missionDaysDelta = null;
      it.daysOverApproved = null;
      continue;
    }
    const endIso = it.gpsTour?.tourEnd || it.warehouseGps?.tourEnd?.iso;
    const endMs = endIso ? new Date(endIso).getTime() : nowMs;
    const elapsedMs = Math.max(0, (Number.isFinite(endMs) ? endMs : nowMs) - startMs);
    it.tourElapsedDays = Math.round((elapsedMs / 86400000) * 10) / 10;
    it.tourElapsedHours = Math.round((elapsedMs / 3600000) * 10) / 10;
    if (it.approvedMissionDays != null && it.tourElapsedDays != null) {
      const elapsed = it.tourElapsedDays;
      it.missionDaysDelta = Math.round((elapsed - it.approvedMissionDays) * 10) / 10;
      it.daysOverApproved = it.missionDaysDelta > 0 ? it.missionDaysDelta : null;
    } else {
      it.missionDaysDelta = null;
      it.daysOverApproved = null;
    }
  }
}

function toEnDigits(s) {
  return String(s || '')
    .replace(/[۰-۹]/g, (ch) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(ch)))
    .replace(/[٠-٩]/g, (ch) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(ch)));
}

function normalizeVehicleCode(code) {
  let s = toEnDigits(code).trim();
  if (!s) return '';
  const tPrefix = /^T/i.test(s);
  const core = s.replace(/^T/i, '').replace(/^0+/, '');
  return tPrefix ? `T${core}` : core;
}

/** کد یخچال در منابع GPS: اعلام 118 → T118 */
function trailerGpsCode(code) {
  const norm = normalizeVehicleCode(code);
  if (!norm) return '';
  return /^T/i.test(norm) ? norm : `T${norm}`;
}

function vehicleCodeAliases(code) {
  const raw = toEnDigits(code).trim();
  const norm = normalizeVehicleCode(code);
  const set = new Set();
  if (raw) set.add(raw);
  if (norm) set.add(norm);
  const t = trailerGpsCode(code);
  if (t) set.add(t);
  if (norm && /^T/i.test(norm)) set.add(norm.slice(1));
  return [...set];
}

function isTrailerResourceRow(row) {
  const raw = String(row?.vehicle_code || '').trim();
  return /^T/i.test(raw) || String(row?.asset_kind || '') === 'semi_trailer';
}

function lookupTrailerImei(imeiByCode, code) {
  if (!code) return null;
  const tKey = trailerGpsCode(code);
  if (tKey && imeiByCode.has(tKey)) return imeiByCode.get(tKey);
  if (/^T/i.test(normalizeVehicleCode(code))) {
    const raw = toEnDigits(code).trim();
    if (imeiByCode.has(raw)) return imeiByCode.get(raw);
  }
  return null;
}

function lookupTractorImei(imeiByCode, code) {
  if (!code) return null;
  const norm = normalizeVehicleCode(code).replace(/^T/i, '');
  const raw = toEnDigits(code).trim();
  if (norm && imeiByCode.has(norm)) return imeiByCode.get(norm);
  if (raw && !/^T/i.test(raw) && imeiByCode.has(raw)) return imeiByCode.get(raw);
  return null;
}

/** موقعیت/حصار: اول کشنده؛ اگر نبود یخچال T… */
function lookupImei(imeiByCode, code) {
  if (!code) return null;
  if (/^T/i.test(normalizeVehicleCode(code))) {
    return lookupTrailerImei(imeiByCode, code);
  }
  return lookupTractorImei(imeiByCode, code) || lookupTrailerImei(imeiByCode, code);
}

/** کلیدهای کش live — کشنده فقط روی کد عددی؛ یخچال فقط T… */
function liveStoreAliases(code) {
  const norm = normalizeVehicleCode(code);
  if (/^T/i.test(norm)) {
    return [...new Set([norm, trailerGpsCode(code)].filter(Boolean))];
  }
  const core = norm.replace(/^T/i, '');
  return core ? [core] : [];
}

function lookupModel(modelByCode, code) {
  if (!code) return null;
  for (const a of vehicleCodeAliases(code)) {
    if (modelByCode.has(a)) return modelByCode.get(a);
  }
  return null;
}

async function loadActiveGpsResources(codes) {
  if (!codes.length) return { imeiByCode: new Map(), modelByCode: new Map() };
  const aliases = [
    ...new Set(codes.flatMap((c) => vehicleCodeAliases(c)).filter(Boolean)),
  ];
  const { rows } = await pool.query(
    `
    SELECT TRIM(r.vehicle_code::text) AS vehicle_code, r.imei, r.asset_kind, m.name AS gps_model_name
    FROM gps_resources r
    LEFT JOIN gps_device_models m ON m.id = r.gps_model_id
    WHERE r.is_active = TRUE
      AND r.imei IS NOT NULL
      AND TRIM(r.imei) <> ''
      AND (
        TRIM(r.vehicle_code::text) = ANY($1::text[])
        OR TRIM(BOTH '0' FROM TRIM(r.vehicle_code::text)) = ANY($1::text[])
        OR REGEXP_REPLACE(UPPER(TRIM(r.vehicle_code::text)), '^T', '') = ANY($1::text[])
      )
    ORDER BY CASE WHEN r.asset_kind = 'tractor' THEN 0 ELSE 1 END, r.id
    `,
    [aliases]
  );
  const imeiByCode = new Map();
  const modelByCode = new Map();
  const put = (key, imei, model, force = false) => {
    if (!key) return;
    if (!force && imeiByCode.has(key)) return;
    imeiByCode.set(key, imei);
    if (model) modelByCode.set(key, model);
  };
  for (const r of rows) {
    const imei = String(r.imei).trim();
    const model = r.gps_model_name || null;
    const raw = String(r.vehicle_code || '').trim();
    const norm = normalizeVehicleCode(raw);
    const trailer = isTrailerResourceRow(r);
    if (trailer) {
      const tKey = trailerGpsCode(raw);
      put(tKey, imei, model, true);
      put(raw, imei, model, true);
    } else {
      if (norm) put(norm, imei, model);
      if (raw && raw !== norm) put(raw, imei, model);
    }
  }
  return { imeiByCode, modelByCode };
}

function tourClosedAtBase(item) {
  if (item.tourResolution?.status === 'closed') return true;
  const speed = item.liveGps?.speed;
  const moving = speed != null && speed > MOTION_SPEED_MOVING_MIN;
  if (item.liveGps?.atStaffDepot && !moving) return true;
  const endHub = item.gpsTour?.endHub || item.warehouseGps?.tourEnd?.zone;
  if (item.gpsTour?.endedAtStaff) return true;
  if (item.warehouseGps?.tourEnd?.iso && isTourEndCampusZone(item.warehouseGps.tourEnd.zone)) {
    return true;
  }
  if (item.gpsTour?.tourEnd && isTourEndCampusZone(endHub)) return true;
  return false;
}

/** منطق TransportLiveContainer + وضعیت‌های فارسی دیتابیس */
function isOnTransportLiveBoard(status, assignmentFinalizedAt) {
  if (assignmentFinalizedAt != null) return false;
  const norm = normalizeFreightAnnouncementStatus(status);
  if (TRANSPORT_LIVE_EXCLUDED_NORM.has(norm)) return false;
  if (statusMatchesAny(status, TRANSPORT_LIVE_BOARD_STATUSES)) return true;
  const s = String(status || '');
  return /انتظار.*تخصیص|تخصیص یافته|در حال حمل/i.test(s);
}

function isArchiveOpenCandidate(row) {
  const norm = normalizeFreightAnnouncementStatus(row.status);
  if (
    ['Cancelled', 'Archived', 'Leftover', 'ReturnedToCreator', 'Draft', 'Rejected', 'ReAnnounced', 'ChangeRequested'].includes(
      String(norm)
    )
  ) {
    return false;
  }
  if (row.assignment_finalized_at != null) return true;
  return String(norm) === 'Finalized';
}

function isPersonalAssignmentType(assignmentType) {
  return /person|شخص/i.test(String(assignmentType || ''));
}

/** شرکتی: یک ردیف به ازای کد خودرو — جدیدترین تخصیص */
function dedupeByVehicleCodeLatest(items) {
  const byCode = new Map();
  const noCode = [];
  for (const it of items) {
    const code = it.vehicleCode ? String(it.vehicleCode).trim() : '';
    if (!code) {
      noCode.push(it);
      continue;
    }
    const prev = byCode.get(code);
    if (!prev) {
      byCode.set(code, it);
      continue;
    }
    const ta = prev.sortAt ? new Date(prev.sortAt).getTime() : 0;
    const tb = it.sortAt ? new Date(it.sortAt).getTime() : 0;
    if (tb >= ta) byCode.set(code, it);
  }
  return [...byCode.values(), ...noCode];
}

/** تور از نگاه GPS تمام شده یا رسوب کرده — از جدول داشبورد خارج می‌شود (تابلو اعلام بار دست نخورده) */
function isOpenTourResolved(item) {
  if (item.tourResolution?.status === 'closed') return true;
  if (item.tourResolution?.status === 'open') return false;
  if (destinationVisited(item) && returnedToHqAfterDest(item)) return true;
  if (item.gpsTour?.leftCampus && (item.gpsTour?.endedAtStaff || item.warehouseGps?.tourEnd?.iso)) {
    return true;
  }
  if (!tourHasExited(item)) return false;
  if (!returnedToHqAfterExit(item)) return false;
  const assignedMs = item.assignedAt ? new Date(item.assignedAt).getTime() : NaN;
  const exitMs = item.warehouseGps?.exit?.iso
    ? new Date(item.warehouseGps.exit.iso).getTime()
    : NaN;
  if (!Number.isFinite(assignedMs) || !Number.isFinite(exitMs)) return false;
  const daysSinceAssign = (Date.now() - assignedMs) / 86400000;
  const hoursSinceExit = (Date.now() - exitMs) / 3600000;
  return daysSinceAssign >= 2 && hoursSinceExit >= 36;
}

/** ردیف جدول تور باز: زنده یا آرشیوِ هنوز بسته‌نشده؛ مسیر تابلو فقط برای برگشت اضطراری */
function isBoardListRow(item) {
  if (isOpenTourResolved(item)) return false;
  if (item.rowKind === 'dispatch_board') return true;
  if (item.rowKind !== 'live_board' && item.rowKind !== 'archive_gps') return false;
  if (isPersonalAssignmentType(item.assignmentType) && isLocalStaffOnlyDests(item.destinations)) {
    return false;
  }
  return true;
}

function lineTypeMatchesBoard(lineType, lineAliases) {
  if (!lineAliases.length) return true;
  const lt = String(lineType || '');
  return lineAliases.some((a) => lt === a || lt.includes(a));
}

/** زیرمجموعه: واقعاً در راه / تور GPS باز (برای کارت‌های هشدار، نه حذف از جدول) */
function isPhysicallyEnRoute(item) {
  const st = String(item.status || '');
  if (st.includes('Delivered') || st.includes('تحویل شده')) return false;
  if (!isBoardListRow(item)) return false;
  if (tourClosedAtBase(item)) return false;
  const loading = item.warehouseLoading?.status === 'in_progress';
  const speed = item.liveGps?.speed;
  const creeping = speed == null || speed <= 15;
  if (item.liveGps?.atStaffDepot && creeping && !loading) return false;
  return true;
}

function assessLoadTimeGap(item) {
  const entryIso = item.warehouseGps?.entry?.iso;
  const exitIso = item.warehouseGps?.exit?.iso || item.gpsTour?.tourStart;
  if (!entryIso || !exitIso) return null;
  const a = new Date(entryIso).getTime();
  const b = new Date(exitIso).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  const days = Math.abs(b - a) / 86400000;
  if (days <= 2) return null;
  return {
    code: 'load_exit_gap',
    days: Math.round(days * 10) / 10,
    message: `ورود محل بارگیری تا خروج/شروع تور ${Math.round(days * 10) / 10} روز فاصله دارد — کاندید بررسی (معمولاً حصار غلط)`,
  };
}

function tourDepartureRecorded(item) {
  return Boolean(item.gpsTour?.leftCampus && (item.gpsTour?.tourStart || item.warehouseGps?.exit?.iso));
}

function tourHasExited(item) {
  return tourDepartureRecorded(item);
}

function clearlyEnRouteFromDepot(item) {
  if (liveLooksOnRoad(item)) return true;
  if (liveStillOnCampus(item)) return false;
  const km = Number(item.kmSinceTourStart);
  if (Number.isFinite(km) && km >= MIN_TOUR_KM) return true;
  const speed = item.liveGps?.speed;
  if (speed != null && speed > 25) return true;
  return false;
}

function visitTimeMs(v) {
  const iso = v?.iso || v?.time;
  if (!iso) return NaN;
  const dt = parseKingEventTime(iso);
  return dt ? dt.getTime() : NaN;
}

function destCitiesOf(item) {
  return (item.destinations || []).map((d) => d.city).filter(Boolean);
}

function zoneLooksLikeDest(item, zone) {
  if (!zone || isTehranCampusZone(zone) || isRouteFence(zone)) return false;
  return fenceMatchesDestCities(zone, destCitiesOf(item), item.routeCityNames || []);
}

/** مقصد را از همهٔ رویدادها نگه می‌دارد، نه فقط ۲۴ تای آخر جدول */
function attachDestFenceHits(item) {
  const cities = destCitiesOf(item);
  const preexisting = item.destFenceHits || [];
  if (!cities.length) {
    item.destFenceHits = preexisting;
    return;
  }
  const routeCities = item.routeCityNames || [];
  const seen = new Set();
  const hits = [];
  const pushHit = (zone, type, time) => {
    if (!zone || isTehranCampusZone(zone)) return;
    if (!fenceMatchesDestCities(zone, cities, routeCities)) return;
    const key = `${zone}|${time || ''}|${type || ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    hits.push({ zone, type: type || null, time: time || null, iso: time || null });
  };
  for (const h of preexisting) {
    pushHit(h.zone, h.type, h.time || h.iso);
  }
  const markers = (item.zoneMarkerEvents || []).length
    ? item.zoneMarkerEvents
    : item.zoneVisits || [];
  for (const m of markers) {
    pushHit(m.zone, m.type || m.rawType, m.time || m.iso);
  }
  for (const s of item.fenceStops || []) {
    pushHit(s.zone, 'stop', null);
  }
  if (item.gpsTour?.startHub) {
    pushHit(item.gpsTour.startHub, 'start_hub', item.gpsTour.tourStart);
  }
  item.destFenceHits = hits;
}

function destinationVisited(item) {
  if ((item.destFenceHits || []).some((h) => h.zone && !isRouteFence(h.zone))) return true;
  const cities = destCitiesOf(item);
  if (!cities.length) return false;
  const routeCities = item.routeCityNames || [];
  const zones = [
    ...(item.zoneVisits || []).map((v) => v.zone),
    ...(item.fenceStops || []).map((s) => s.zone),
    item.liveGps?.nearestZone,
  ].filter(Boolean);
  return zones.some(
    (z) => !isTehranCampusZone(z) && !isRouteFence(z) && fenceMatchesDestCities(z, cities, routeCities)
  );
}

function destHitTimes(item) {
  const fromHits = (item.destFenceHits || [])
    .filter((h) => h.zone && !isRouteFence(h.zone) && zoneLooksLikeDest(item, h.zone))
    .map((h) => visitTimeMs({ iso: h.iso || h.time }))
    .filter((t) => Number.isFinite(t));
  if (fromHits.length) return fromHits;
  const fromVisits = (item.zoneVisits || [])
    .filter((v) => zoneLooksLikeDest(item, v.zone))
    .map((v) => visitTimeMs(v))
    .filter((t) => Number.isFinite(t));
  if (fromVisits.length) return fromVisits;
  return (item.zoneMarkerEvents || [])
    .filter((m) => zoneLooksLikeDest(item, m.zone))
    .map((m) => visitTimeMs({ iso: m.time || m.iso }))
    .filter((t) => Number.isFinite(t));
}

function returnedToHqAfterDest(item) {
  if (item.warehouseGps?.tourEnd?.iso && destinationVisited(item)) return true;
  const destTimes = destHitTimes(item);
  if (!destTimes.length) return false;
  const firstDest = Math.min(...destTimes);
  const visits = item.zoneVisits || [];
  const hqFromVisits = visits.some((v) => {
    const t = String(v.type || '');
    if (!/ورود|in/i.test(t)) return false;
    if (!isTourEndCampusZone(v.zone)) return false;
    const ms = visitTimeMs(v);
    return Number.isFinite(ms) && ms > firstDest + 20 * 60 * 1000;
  });
  if (hqFromVisits) return true;
  return (item.zoneMarkerEvents || []).some((m) => {
    const t = String(m.type || m.rawType || '');
    if (!/ورود|in/i.test(t)) return false;
    if (!isTourEndCampusZone(m.zone)) return false;
    const ms = visitTimeMs({ iso: m.time || m.iso });
    return Number.isFinite(ms) && ms > firstDest + 20 * 60 * 1000;
  });
}

function returnedToHqAfterExit(item) {
  if (!item.gpsTour?.leftCampus) return false;
  if (item.warehouseGps?.tourEnd?.iso) return true;
  if (returnedToHqAfterDest(item)) return true;
  const exitMs = item.warehouseGps?.exit?.iso
    ? new Date(item.warehouseGps.exit.iso).getTime()
    : NaN;
  if (!Number.isFinite(exitMs)) return false;
  return (item.zoneVisits || []).some((v) => {
    const t = String(v.type || '');
    if (!/ورود|in/i.test(t)) return false;
    if (!isTourEndCampusZone(v.zone)) return false;
    const ms = visitTimeMs(v);
    return Number.isFinite(ms) && ms > exitMs + 30 * 60 * 1000;
  });
}

function stalledAtStaffAfterExit(item) {
  const speed = item.liveGps?.speed;
  const stopped = speed == null || speed <= 5;
  if (!stopped || item.liveGps?.moving) return false;
  return item.liveGps?.atStaffDepot === true;
}

function isDairyLineItem(item) {
  if (item.warehouseLoading?.isDairyLine) return true;
  const lt = String(item.lineType || '');
  return /Dairy|پاستوریزه/i.test(lt);
}

function isIceCreamLineItem(item) {
  const lt = String(item.lineType || '');
  return /IceCream|بستنی/i.test(lt);
}

function assignMsOf(item) {
  const t = item.assignedAt ? new Date(item.assignedAt).getTime() : NaN;
  return Number.isFinite(t) ? t : NaN;
}

/** پایان بار این تخصیص — نه بار خودروی قبلی */
function loadingEndBelongsToThisAssign(item) {
  const endAt = item.warehouseLoading?.endedAt;
  if (!endAt) return false;
  const endMs = new Date(endAt).getTime();
  if (!Number.isFinite(endMs)) return false;
  const aMs = assignMsOf(item);
  if (!Number.isFinite(aMs)) return true;
  return endMs >= aMs - 15 * 60 * 1000;
}

function visitAfterThisAssign(item, v) {
  const aMs = assignMsOf(item);
  if (!Number.isFinite(aMs)) return true;
  const t = visitTimeMs(v);
  if (!Number.isFinite(t)) return false;
  return t >= aMs - 15 * 60 * 1000;
}

function warehouseLoadingCompleted(item) {
  return loadingEndBelongsToThisAssign(item);
}

/** توقف در ستاد / انبار مرکزی / پارکینگ — مناطق تعریف‌شده */
function stoppedInCampusOrDepot(item) {
  const zone = String(item.liveGps?.nearestZone || '');
  if (zone && destinationVisited({ ...item, zoneVisits: [{ zone }] })) return false;
  const speed = item.liveGps?.speed;
  const creeping = speed == null || speed <= 8;
  if (item.liveGps?.atStaffDepot && !item.liveGps?.moving && creeping) return true;
  if (stalledAtStaffAfterExit(item)) return true;
  if (
    creeping &&
    /انبار مرکزی|پارکینگ انبار|پارکینگ.*میهن|سکو شیر|ستاد|شهرلبنیات|امین\s*زاد/i.test(zone)
  ) {
    return true;
  }
  return false;
}

/**
 * پاستوریزه: بعد از پایان بارگیری انبار اگر خروج/شروع تور نیامده → هشدار.
 * بستنی: فقط بعد از ثبت خروج/شروع تور اگر هنوز در انبار/ستاد ایستاده → هشدار.
 */
function liveAtWorkshopNow(item) {
  const zone = item.liveGps?.nearestZone;
  if (!zone) return false;
  if (isHqReturnOrWorkshop(zone) && /تعمیرگاه|workshop|fms/i.test(String(zone))) return true;
  return /تعمیرگاه/i.test(String(zone));
}

function dairyCampusZoneNow(item) {
  const zone = item.liveGps?.nearestZone;
  if (liveLooksOnRoad(item) || clearlyEnRouteFromDepot(item)) return false;
  if (liveStillOnCampus(item) || stoppedInCampusOrDepot(item)) return true;
  if (!zone) return false;
  return (
    isTehranCampusZone(zone) ||
    isLoadingPlantZone(zone) ||
    isHqReturnOrWorkshop(zone) ||
    isHqZoneName(zone) ||
    isStaffCampusName(zone)
  );
}

function dairyLoadFinished(item) {
  if (warehouseLoadingCompleted(item)) return true;
  const origin = item.loadingPlace || item.warehouseLoading?.originCity;
  const atLoad = (z) =>
    Boolean(z) && (isLoadingPlantZone(z) || zoneMatchesPlace(z, origin));
  const visits = (item.zoneVisits || []).filter((v) => visitAfterThisAssign(item, v));
  if (visits.some((v) => /خروج|out/i.test(String(v.type || '')) && atLoad(v.zone))) return true;
  const hadLoadIn = visits.some((v) => /ورود|in/i.test(String(v.type || '')) && atLoad(v.zone));
  const nowZ = item.liveGps?.nearestZone;
  if (hadLoadIn && nowZ && (liveAtWorkshopNow(item) || isHqReturnOrWorkshop(nowZ) || isHqZoneName(nowZ))) {
    return true;
  }
  const exitIso = item.warehouseGps?.exit?.iso;
  const exitMs = exitIso ? new Date(exitIso).getTime() : NaN;
  const aMs = assignMsOf(item);
  if (
    item.warehouseGps?.exit?.zone &&
    atLoad(item.warehouseGps.exit.zone) &&
    Number.isFinite(exitMs) &&
    (!Number.isFinite(aMs) || exitMs >= aMs - 15 * 60 * 1000)
  ) {
    return true;
  }
  return false;
}

function dairyStillLoadingAtPlant(item) {
  if (item.warehouseLoading?.status !== 'in_progress') return false;
  if (liveAtWorkshopNow(item)) return false;
  const zone = item.liveGps?.nearestZone;
  if (isHqReturnOrWorkshop(zone) || isHqZoneName(zone)) return false;
  return isLoadingPlantZone(zone);
}

/** بعد از بارگیری: شهرلبنیات همیشه؛ ستاد/تعمیرگاه فقط اگر هنوز «تازه بعد بار» باشد (نه چند روز بعد در پارکینگ) */
const DAIRY_NO_TOUR_HQ_HOURS = 24;

function hoursSinceDairyLoadEnd(item) {
  if (!loadingEndBelongsToThisAssign(item)) return null;
  const raw = item.warehouseLoading?.hoursSinceLoadingEnd;
  if (raw != null && raw !== '') {
    const h = Number(raw);
    if (Number.isFinite(h) && h >= 0) return h;
  }
  const endAt = item.warehouseLoading?.endedAt;
  const ms = Date.now() - new Date(endAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) return null;
  return ms / 3600000;
}

function dairyNoTourShouldFlag(item) {
  if (!dairyLoadFinished(item) && !warehouseLoadingCompleted(item)) return false;
  const zone = item.liveGps?.nearestZone;
  const origin = item.loadingPlace || item.warehouseLoading?.originCity;
  if (isLoadingPlantZone(zone) || zoneMatchesPlace(zone, origin)) return true;
  const hours = hoursSinceDairyLoadEnd(item);
  const recent = hours != null && hours <= DAIRY_NO_TOUR_HQ_HOURS;
  if (!recent) return false;
  return liveAtWorkshopNow(item) || isHqReturnOrWorkshop(zone) || isHqZoneName(zone) || dairyCampusZoneNow(item);
}

function dairyNoTourAlert(item) {
  const zone = item.liveGps?.nearestZone || '';
  if (liveAtWorkshopNow(item)) {
    return {
      level: 'critical',
      code: 'dairy_at_workshop_no_departure',
      message: 'پاستوریزه — بارگیری تمام، خودرو در تعمیرگاه است و تور شروع نشده',
    };
  }
  if (isLoadingPlantZone(zone) || zoneMatchesPlace(zone, item.loadingPlace || item.warehouseLoading?.originCity)) {
    return {
      level: 'warning',
      code: 'dairy_loading_done_no_departure',
      message: 'پاستوریزه — بارگیری تمام، هنوز در محل بارگیری/شهرلبنیات است و تور شروع نشده',
    };
  }
  return {
    level: 'warning',
    code: 'dairy_loading_done_no_departure',
    message: 'پاستوریزه — بارگیری تمام، خودرو در ستاد است و تور شروع نشده',
  };
}

function assessDepartureAlert(item) {
  if (
    item.rowKind !== 'live_board' &&
    item.rowKind !== 'dispatch_board' &&
    item.rowKind !== 'archive_gps'
  ) {
    return null;
  }
  const loading = item.warehouseLoading?.status === 'in_progress';

  if (!tourDepartureRecorded(item)) {
    if (clearlyEnRouteFromDepot(item) || liveLooksOnRoad(item)) return null;
    if (isDairyLineItem(item) && dairyCampusZoneNow(item) && !dairyStillLoadingAtPlant(item)) {
      if (dairyNoTourShouldFlag(item)) {
        return dairyNoTourAlert(item);
      }
    }
    if (item.tourResolution?.status === 'closed') return null;
    if (loading) return null;
    if (settledHomeWithoutEvidence(item) && stoppedInCampusOrDepot(item)) return null;
    return null;
  }

  if (destinationVisited(item)) return null;

  if (item.tourResolution?.fakeExit && !destinationVisited(item)) {
    return {
      level: 'critical',
      code: 'tour_started_still_at_depot',
      message: 'خروج و شروع تور ثبت شده اما خودرو هنوز در محدوده انبار/ستاد ایستاده (پیمایش کم)',
    };
  }

  if (
    returnedToHqAfterExit(item) &&
    !destinationVisited(item) &&
    stoppedInCampusOrDepot(item)
  ) {
    return {
      level: 'critical',
      code: 'exited_returned_hq_without_dest',
      message:
        'بارگیری تمام و خروج ثبت شده، اما بدون رسیدن به مقصد به انبار/ستاد برگشته و توقف کرده',
    };
  }

  const showStillAtDepot =
    !returnedToHqAfterExit(item) &&
    !destinationVisited(item) &&
    stoppedInCampusOrDepot(item);

  if (showStillAtDepot) {
    if (isIceCreamLineItem(item) || isDairyLineItem(item) || item.warehouseLoading?.isDairyLine) {
      return {
        level: 'critical',
        code: 'tour_started_still_at_depot',
        message: 'خروج و شروع تور ثبت شده اما خودرو هنوز در محدوده انبار/ستاد ایستاده — عازم مقصد نشده',
      };
    }
    return {
      level: 'critical',
      code: 'tour_started_still_at_depot',
      message: 'خروج و شروع تور ثبت شده اما خودرو هنوز در محدوده انبار/ستاد ایستاده — عازم مقصد نشده',
    };
  }

  return null;
}

const QUEUE_CAT_LABEL = {
  trailer: 'تریلی',
  'mini-trailer': 'مینی‌تریلی',
  'ten-wheel': 'ده‌چرخ',
  تریلی: 'تریلی',
  'مینی تریلی': 'مینی‌تریلی',
  'ده چرخ': 'ده‌چرخ',
};

async function fetchQueueSummary() {
  try {
    const { rows } = await pool.query(`
      SELECT
        COALESCE(NULLIF(TRIM(q.vehicle_category), ''), NULLIF(TRIM(v.type), ''), 'نامشخص') AS cat,
        COUNT(*)::int AS n
      FROM dispatch_queue_entries q
      LEFT JOIN vehicles v ON v.id = q.vehicle_id
      GROUP BY 1
      ORDER BY n DESC
    `);
    const byCategory = rows.map((r) => ({
      category: r.cat,
      label: QUEUE_CAT_LABEL[r.cat] || r.cat,
      count: Number(r.n) || 0,
    }));
    const total = byCategory.reduce((s, x) => s + x.count, 0);
    return { total, byCategory };
  } catch (e) {
    if (e?.code === '42P01') return { total: 0, byCategory: [] };
    throw e;
  }
}

async function attachDestinationsAndMissionDays(items) {
  const ids = items
    .map((i) => i.announcementId)
    .filter((id) => id && !String(id).startsWith('gps:'));
  if (!ids.length) return;

  let destRes;
  try {
    destRes = await pool.query(
      `SELECT freight_announcement_id, city, representative_name, delivery_date, tonnage
       FROM freight_destinations
       WHERE freight_announcement_id = ANY($1::varchar[])
       ORDER BY freight_announcement_id, COALESCE(sort_order, 2147483647) ASC, id ASC`,
      [ids]
    );
  } catch (_) {
    destRes = await pool.query(
      `SELECT freight_announcement_id, city, representative_name, delivery_date, tonnage
       FROM freight_destinations
       WHERE freight_announcement_id = ANY($1::varchar[])
       ORDER BY freight_announcement_id, id ASC`,
      [ids]
    );
  }
  const destMap = new Map();
  for (const d of destRes.rows) {
    const k = String(d.freight_announcement_id);
    const list = destMap.get(k) || [];
    list.push({
      city: d.city,
      representativeName: d.representative_name,
      deliveryDate: d.delivery_date,
    });
    destMap.set(k, list);
  }

  let routeRows = [];
  try {
    const rr = await pool.query(
      `
      SELECT
        city,
        expected_days::TEXT AS expected_days,
        approved_allowance,
        round_trip_km,
        is_active
      FROM dispatch_routes
      WHERE is_active IS NOT FALSE
      `
    );
    routeRows = rr.rows;
  } catch (e) {
    console.error('❌ [open-freight-tours] خواندن جدول مدیریت شهرها (dispatch_routes):', e.message);
    routeRows = [];
  }

  const routeCityNames = [
    ...new Set(routeRows.map((r) => String(r.city || '').trim()).filter(Boolean)),
  ];

  let missionFilled = 0;
  for (const it of items) {
    if (String(it.announcementId).startsWith('gps:')) continue;
    const dests = destMap.get(String(it.announcementId)) || [];
    it.destinations = dests;
    it.routeCityNames = routeCityNames;
    it.destinationsLabel =
      dests
        .map((d) => {
          const city = (d.city || '').trim();
          const rep = (d.representativeName || '').trim();
          if (!city) return '';
          return rep ? `${city} (${rep})` : city;
        })
        .filter(Boolean)
        .join(' · ') || '—';

    const lastDest = dests.length ? dests[dests.length - 1] : null;
    it.lastDestinationCity = lastDest?.city || null;

    let found = null;
    for (const d of dests) {
      if (!d.city) continue;
      const hit = pickExactCityRoute(routeRows, d.city);
      if (hit?.days == null) continue;
      if (!found || hit.km > found.km) found = hit;
    }
    it.approvedMissionDays = found?.days ?? null;
    it.approvedMissionDaysLabel = found?.days != null ? String(found.days) : null;
    it.approvedMissionRouteCity = found?.days != null ? found.city : null;

    if (it.approvedMissionDays != null) missionFilled += 1;
  }

  console.log('📊 [open-freight-tours] مدت مصوب = approved_allowance مدیریت شهرها (با fallback expected_days)', {
    routes: routeRows.length,
    announcements: ids.length,
    filled: missionFilled,
  });
}

async function fetchGpsOnlyOpenRows(vehicleCodesWithAnn) {
  const { rows } = await pool.query(`
    SELECT DISTINCT ON (TRIM(COALESCE(t.vehicle_code, '')))
      t.id AS tour_id,
      t.vehicle_code,
      t.imei,
      t.start_hub,
      t.end_hub,
      t.tour_start,
      t.tour_end,
      t.odo_start_can,
      t.zone_markers_json,
      COALESCE(
        CASE WHEN v.plate_part1 IS NOT NULL
          THEN CONCAT(v.plate_part1, v.plate_letter, v.plate_part2, '-', v.plate_city_code)
          ELSE NULL END,
        r.plate_number
      ) AS vehicle_plate
    FROM gps_tours t
    LEFT JOIN vehicles v ON TRIM(v.vehicle_code::text) = TRIM(t.vehicle_code::text)
    LEFT JOIN gps_resources r ON TRIM(r.vehicle_code::text) = TRIM(t.vehicle_code::text) AND r.is_active = TRUE
    WHERE t.tour_start >= NOW() - INTERVAL '120 days'
      AND TRIM(COALESCE(t.vehicle_code, '')) <> ''
    ORDER BY TRIM(COALESCE(t.vehicle_code, '')), t.tour_start DESC
  `);

  const now = Date.now();
  const out = [];
  for (const row of rows) {
    const code = String(row.vehicle_code || '').trim();
    if (!code || vehicleCodesWithAnn.has(code)) continue;
    if (isStaffComplex(row.end_hub)) continue;

    const refMs = row.tour_start ? new Date(row.tour_start).getTime() : NaN;
    const daysOpen = Number.isFinite(refMs)
      ? Math.round(((now - refMs) / 86400000) * 10) / 10
      : null;

    const markers = parseZoneMarkersJson(row.zone_markers_json);
    const zoneMarkerEvents = markers.map((m) => zoneMarkerFromRecord(m)).filter(Boolean);
    const warehouseGps = buildWarehouseGpsFromMarkers(markers, row.tour_start, row.start_hub, {
      assignedAt: row.tour_start,
    });
    const zoneVisits = buildZoneVisitList(markers);

    out.push({
      announcementId: `gps:${row.tour_id}`,
      announcementCode: null,
      lineType: null,
      status: null,
      assignmentType: null,
      rowKind: 'gps_only',
      openReason:
        'تور GPS ذخیره‌شده برای خودرو، بدون اعلام‌بار باز متصل در تابلو (پایان تور غیر ستاد)',
      driverName: null,
      vehicleCode: code,
      vehiclePlate: row.vehicle_plate,
      loadingPlace: null,
      loadingDate: null,
      daysOpen,
      approvedMissionDays: null,
      daysOverApproved: null,
      assignmentFinalizedAt: null,
      assignmentFinalizedDisplay: toTehranDisplay(null),
      assignedAt: row.tour_start,
      assignedDisplay: toTehranDisplay(row.tour_start),
      gpsTour: {
        tourStart: row.tour_start,
        tourEnd: row.tour_end,
        startHub: row.start_hub,
        endHub: row.end_hub,
        startDisplay: toTehranDisplay(row.tour_start),
        endDisplay: toTehranDisplay(row.tour_end),
        mileageCan: null,
        odoStartCan: safeFloat(row.odo_start_can),
        endedAtStaff: false,
      },
      gpsStaffHint: false,
      sortAt: row.tour_start,
      destinations: [],
      destinationsLabel: '—',
      warehouseLoading: null,
      warehouseGps,
      zoneMarkerEvents,
      zoneVisits,
      zoneSource: markers.length ? 'snapshot' : null,
      kmSinceTourStart: null,
    });
  }
  return out;
}

async function fridgeTempFromKing(code, primaryImei, primaryParams, imeiByCode) {
  const tCode = isTrailerFridgeVehicleCode(code)
    ? String(code).trim()
    : `T${normalizeVehicleCode(code).replace(/^T/i, '')}`;
  let trailerParams = null;
  if (isTrailerFridgeVehicleCode(code)) {
    trailerParams = primaryParams;
  } else {
    const tImei = lookupTrailerImei(imeiByCode, tCode);
    if (tImei) {
      try {
        const tMap = await getLocations(tImei);
        if (tMap && !tMap.error) {
          const tLoc = tMap[tImei] || tMap[String(tImei)];
          if (tLoc) trailerParams = kingLocationParams(tLoc);
        }
      } catch (_) {
        /* skip */
      }
    }
  }
  if (trailerParams) {
    return resolveTrailerFridgeReading(trailerParams, tCode);
  }
  return { temp1: null, fridgeSensorAbsent: false };
}

async function enrichLiveStaffHints(items, imeiByCode, modelByCode) {
  if (!isKingGpsConfigured()) return;
  const codes = [
    ...new Set(items.map((i) => i.vehicleCode).filter(Boolean).map(String)),
  ];

  const liveByCode = new Map();
  const fetchCodes = [
    ...new Set(
      codes.flatMap((c) => {
        const list = [String(c)];
        if (isTrailerFridgeVehicleCode(c)) list.push(normalizeVehicleCode(c));
        else list.push(`T${normalizeVehicleCode(c).replace(/^T/i, '')}`);
        return list.filter(Boolean);
      })
    ),
  ];
  for (const code of fetchCodes) {
    const imei = isTrailerFridgeVehicleCode(code)
      ? lookupTrailerImei(imeiByCode, code)
      : lookupTractorImei(imeiByCode, code) || lookupTrailerImei(imeiByCode, code);
    if (!imei) continue;
    try {
      const locMap = await getLocations(imei);
      if (!locMap || locMap.error) continue;
      const loc = locMap[imei] || locMap[String(imei)];
      if (!loc) continue;
      const zone = loc.nearest_zone_name || loc.nearest_zone || null;
      const params = kingLocationParams(loc);
      const model = lookupModel(modelByCode, code);
      const kingSpeed = safeFloat(loc.speed) ?? 0;
      const speed = extractLiveSpeed(params, kingSpeed, model).value ?? kingSpeed;
      const fridge = await fridgeTempFromKing(code, imei, params, imeiByCode);
      const temp1 = fridge.temp1;
      const fridgeSensorAbsent = Boolean(fridge.fridgeSensorAbsent);
      const lat = safeFloat(loc.lat ?? loc.latitude);
      const lng = safeFloat(loc.lng ?? loc.lon ?? loc.longitude);
      const odoNow = extractOdometerReading(params, model).value;
      const rpmLive = extractEngineRpm(params, model);
      const supplyVoltage = extractSupplyVoltage(params, model);
      const motion = classifyMotionEngineState({
        speed,
        voltage: supplyVoltage,
        rpm: rpmLive,
        noSignal: false,
      });
      const statusLabel = motion.statusLabel;
      const dist = safeFloat(loc.nearest_zone_distance ?? loc.nearest_zone_dist);
      const atStaffDepot =
        isStaffCampusName(zone) ||
        isHqReturnOrWorkshop(zone) ||
        (lat != null && lng != null && (isStaffCampusCoords(lat, lng) || isHqCoords(lat, lng)));
      const rangeScope = resolveFleetRangeScope({
        lat,
        lng,
        nearestZoneName: zone,
        nearestZoneDistance: dist,
      });
      const bundle = {
        nearestZone: zone,
        atStaffDepot,
        rangeScope,
        speed,
        statusLabel,
        moving: motion.moving,
        engineOn: motion.engineOn,
        supplyVoltage: motion.supplyVoltage,
        lat,
        lng,
        temp1,
        fridgeSensorAbsent,
        odoCanNow: odoNow != null ? Math.round(odoNow * 10) / 10 : null,
        fridgeAlert: false,
      };
      for (const alias of liveStoreAliases(code)) {
        const prev = liveByCode.get(alias);
        if (
          !prev ||
          (bundle.temp1 != null && prev.temp1 == null) ||
          (bundle.fridgeSensorAbsent && !prev.fridgeSensorAbsent)
        ) {
          liveByCode.set(alias, bundle);
        }
      }
    } catch (_) {
      /* skip */
    }
  }

  for (const it of items) {
    const code = it.vehicleCode ? String(it.vehicleCode) : null;
    const core = code ? normalizeVehicleCode(code).replace(/^T/i, '') : '';
    let live = core ? liveByCode.get(core) || null : null;
    if (!live && code) live = liveByCode.get(normalizeVehicleCode(code)) || null;
    const tKey = code ? trailerGpsCode(code) : '';
    const tLive = tKey ? liveByCode.get(tKey) : null;
    if (live && tLive && (tLive.temp1 != null || tLive.fridgeSensorAbsent)) {
      live = {
        ...live,
        temp1: tLive.temp1,
        fridgeSensorAbsent: tLive.fridgeSensorAbsent,
        fridgeAlert: tLive.fridgeAlert,
      };
    } else if (!live && tLive) {
      live = tLive;
    }
    it.liveGps = live || null;
    applyKmSinceTourStart(it);
  }
}

function zoneKingPendingItems(items) {
  return items
    .filter((i) => {
      if (!i.vehicleCode) return false;
      if (i.rowKind === 'live_board' || i.rowKind === 'archive_gps') {
        return companyRowNeedsKingZones(i);
      }
      if (i.zoneSource === 'king_events_empty' || i.zoneSource === 'king_events') return false;
      return !i.zoneVisits || i.zoneVisits.length === 0;
    })
    .sort((a, b) => {
      const aEn = a.operationalOpen ? 0 : 1;
      const bEn = b.operationalOpen ? 0 : 1;
      if (aEn !== bEn) return aEn - bEn;
      const aTried = a.zoneSource === 'no_imei' ? 2 : a.zoneSource ? 1 : 0;
      const bTried = b.zoneSource === 'no_imei' ? 2 : b.zoneSource ? 1 : 0;
      if (aTried !== bTried) return aTried - bTried;
      const ta = a.sortAt ? new Date(a.sortAt).getTime() : 0;
      const tb = b.sortAt ? new Date(b.sortAt).getTime() : 0;
      return tb - ta;
    });
}

async function enrichZonesFromKingEvents(items, imeiByCode, modelByCode, opts = {}) {
  if (!isKingGpsConfigured()) {
    return { limit: 0, offset: 0, pendingTotal: 0, fetched: 0, filled: 0 };
  }
  const limit = Math.min(40, Math.max(1, Number(opts.limit) || 12));
  let offset = Math.max(0, Number(opts.offset) || 0);
  const pending = zoneKingPendingItems(items);
  if (offset >= pending.length && pending.length) {
    offset = offset % pending.length;
  }
  let targets = pending.slice(offset, offset + limit);
  if (!targets.length && pending.length) {
    offset = 0;
    targets = pending.slice(0, limit);
  }

  let filled = 0;
  for (const it of targets) {
    const code = String(it.vehicleCode);
    const imei = lookupImei(imeiByCode, code);
    if (!imei) {
      it.zoneSource = it.zoneSource || 'no_imei';
      continue;
    }
    const from = kingEventsFromIso(it);
    if (!from) {
      it.zoneSource = it.zoneSource || 'no_range';
      continue;
    }
    try {
      const events = await getEvents(imei, formatDt(new Date(from)), formatDt(new Date()));
      if (events && !Array.isArray(events)) continue;
      const parsed = parseZoneEvents(events, lookupModel(modelByCode, code));
      if (!parsed.length) {
        it.zoneSource = 'king_events_empty';
        continue;
      }
      it.zoneMarkerEvents = parsed.map((e) => {
        const dt = parseKingEventTime(e.time);
        return {
          type: e.type,
          zone: e.zone,
          time: dt ? dt.toISOString() : e.time,
          odometer: e.odometer,
          odometerCan: e.odometerCan,
          odometerSource: e.odometerSource,
        };
      });
      it.zoneVisits = buildZoneVisitList(
        parsed.map((ev) => ({ type: ev.type, zone: ev.zone, time: ev.time }))
      );
      it.zoneSource = 'king_events';
      filled += 1;
      applyInferredTourToItem(it);
    } catch (_) {
      /* skip */
    }
  }
  return {
    limit,
    offset,
    pendingTotal: pending.length,
    fetched: targets.length,
    filled,
    nextOffset: pending.length ? (offset + limit) % pending.length : 0,
  };
}

async function computeOpenFreightTours(query) {
  const req = { query: query || {} };
  const t0 = Date.now();
  try {
    const fleetScopeRaw = String(req.query.fleetScope || 'company').toLowerCase();
    const fleetScope =
      fleetScopeRaw === 'personal' || fleetScopeRaw === 'noncompany'
        ? 'personal'
        : fleetScopeRaw === 'all'
          ? 'all'
          : 'company';
    const lineRaw = String(req.query.lineTypes || req.query.lineType || req.query.line || '').trim();
    const lineKeys = lineRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const LINE_ALIASES = {
      IceCream: ['IceCream', 'بستنی'],
      Dairy: ['Dairy', 'پاستوریزه'],
      Ambient: ['Ambient', 'لبنیات', 'لبنیات-فروتلند', 'فروتلند'],
    };
    const lineAliases = [
      ...new Set(lineKeys.flatMap((k) => LINE_ALIASES[k] || [k])),
    ];
    const skipKing = ['0', 'no', 'off'].includes(
      String(req.query.liveGps ?? 'true').toLowerCase()
    ) || String(req.query.liveGps).toLowerCase() === 'false';
    const refreshLive =
      !['0', 'no', 'off', 'false'].includes(String(req.query.refreshLive ?? 'true').toLowerCase());
    const params = [];
    let lineClause = '';
    if (lineAliases.length) {
      params.push(lineAliases);
      lineClause = ` AND (fa.line_type = ANY($${params.length}::text[]) OR fa.line_type ILIKE ANY($${params.length}::text[]))`;
    }

    const queueSummary = await fetchQueueSummary();

    const assignedAtSql = `
        (
          SELECT MAX(src.ts)
          FROM (
            SELECT fah.created_at AS ts
            FROM freight_announcement_history fah
            WHERE fah.freight_announcement_id = fa.id
              AND fah.action IN ('ASSIGNED', 'REASSIGNED', 'ASSIGNED_STAGE1', 'ASSIGNED_STAGE2')
            UNION ALL
            SELECT da.created_at AS ts
            FROM dispatch_assignments da
            WHERE da.freight_announcement_id = fa.id
              AND (da.is_cancelled IS NULL OR da.is_cancelled = FALSE)
          ) src
        )`;

    const selectCols = `
        fa.id,
        fa.announcement_code,
        fa.line_type,
        fa.status,
        fa.origin_city,
        fa.loading_date,
        fa.loading_type,
        fa.loading_status,
        fa.loading_started_at,
        fa.loading_ended_at,
        fa.loading_status_2,
        fa.loading_started_at_2,
        fa.loading_ended_at_2,
        fa.assignment_type,
        fa.assigned_driver_id,
        fa.assigned_vehicle_id,
        fa.assignment_finalized_at,
        fa.updated_at,
        fa.created_at,
        ${RESOLVED_DRIVER_NAME_SQL} AS driver_name,
        v.vehicle_code,
        COALESCE(
          CASE WHEN v.plate_part1 IS NOT NULL
            THEN CONCAT(v.plate_part1, v.plate_letter, v.plate_part2, '-', v.plate_city_code)
            ELSE NULL END,
          fa.vehicle_plate
        ) AS vehicle_plate,
        ${assignedAtSql} AS assigned_at,
        gs.tour_start,
        gs.tour_end,
        gs.start_hub,
        gs.end_hub,
        gs.mileage_can,
        gs.odo_start_can,
        gs.zone_markers_json`;

    const gpsSnapJoin = `
      LEFT JOIN LATERAL (
        SELECT
          snap.tour_start,
          snap.tour_end,
          snap.start_hub,
          snap.end_hub,
          snap.mileage_can,
          t.odo_start_can,
          t.zone_markers_json
        FROM gps_tour_snapshots snap
        LEFT JOIN gps_tours t ON t.id = snap.gps_tour_id
        WHERE snap.announcement_id = fa.id
        ORDER BY snap.created_at DESC
        LIMIT 1
      ) gs ON TRUE`;

    const deadStatusSql = `
        fa.status NOT IN (
          'Cancelled', 'لغو شده',
          'Archived', 'بایگانی شده',
          'Reannounced', 'اعلام مجدد شده',
          'Leftover', 'بار مانده',
          'ReturnedToCreator', 'برگشت به اعلام‌کننده',
          'Draft', 'پیش‌نویس',
          'Rejected', 'رد شده',
          'ChangeRequested', 'درخواست تغییر'
        )`;

    const personalTypeSql = `(
          LOWER(COALESCE(fa.assignment_type, '')) LIKE '%person%'
          OR fa.assignment_type LIKE '%شخص%'
        )`;
    const companyTypeSql = `NOT ${personalTypeSql}`;
    const liveOpenSql = `
        fa.assigned_vehicle_id IS NOT NULL
        AND ${deadStatusSql}
        AND fa.assignment_finalized_at IS NULL
        AND fa.status NOT IN ('Finalized', 'نهایی شده', 'تکمیل شده')`;
    const archiveOpenSql = `
        fa.assigned_vehicle_id IS NOT NULL
        AND ${deadStatusSql}
        AND (
          fa.assignment_finalized_at IS NOT NULL
          OR fa.status IN ('Finalized', 'نهایی شده', 'تکمیل شده')
        )
        AND COALESCE(fa.assignment_finalized_at, fa.updated_at, fa.created_at) >= NOW() - INTERVAL '45 days'`;

    const companyLiveSql = `
      SELECT
        ${selectCols}
      FROM freight_announcements fa
      ${DRIVER_NAME_JOINS}
      INNER JOIN vehicles v ON v.id = fa.assigned_vehicle_id
      ${gpsSnapJoin}
      WHERE ${liveOpenSql}
        AND ${companyTypeSql}
        ${lineClause}
      ORDER BY COALESCE(${assignedAtSql}, fa.updated_at, fa.created_at) DESC NULLS LAST
      LIMIT 600
    `;

    const personalLiveSql = `
      SELECT
        ${selectCols}
      FROM freight_announcements fa
      ${DRIVER_NAME_JOINS}
      LEFT JOIN vehicles v ON v.id = fa.assigned_vehicle_id
      ${gpsSnapJoin}
      WHERE ${liveOpenSql}
        AND ${personalTypeSql}
        ${lineClause}
      ORDER BY COALESCE(fa.updated_at, fa.created_at) DESC
      LIMIT 800
    `;

    const companyArchiveSql = `
      SELECT
        ${selectCols}
      FROM freight_announcements fa
      ${DRIVER_NAME_JOINS}
      INNER JOIN vehicles v ON v.id = fa.assigned_vehicle_id
      ${gpsSnapJoin}
      WHERE ${archiveOpenSql}
        AND ${companyTypeSql}
        ${lineClause}
      ORDER BY COALESCE(fa.assignment_finalized_at, fa.updated_at, fa.created_at) DESC NULLS LAST
      LIMIT 800
    `;

    const personalArchiveSql = `
      SELECT
        ${selectCols}
      FROM freight_announcements fa
      ${DRIVER_NAME_JOINS}
      LEFT JOIN vehicles v ON v.id = fa.assigned_vehicle_id
      ${gpsSnapJoin}
      WHERE ${archiveOpenSql}
        AND ${personalTypeSql}
        ${lineClause}
      ORDER BY COALESCE(fa.assignment_finalized_at, fa.updated_at, fa.created_at) DESC NULLS LAST
      LIMIT 800
    `;

    let rows = [];
    let boardEntryByAnnId = null;
    let dispatchBoardMeta = null;
    let companyBoardEntries = [];
    let pickedTourRows = [];
    const useBoardSource =
      fleetScope === 'company' && String(req.query.source || '').toLowerCase() === 'board';

    if (useBoardSource) {
      const boardPack = await fetchDispatchBoardEntries(pool);
      companyBoardEntries = boardPack.entries.filter((e) =>
        lineTypeMatchesBoard(e.lineType, lineAliases)
      );
      boardEntryByAnnId = new Map(
        companyBoardEntries.map((e) => [String(e.freightAnnouncementId), e])
      );
      dispatchBoardMeta = {
        sqlAssignmentRows: boardPack.sqlRowCount,
        filteredAssignmentRows: boardPack.filteredAssignmentRows,
        announcementEntries: boardPack.entries.length,
        afterLineFilter: companyBoardEntries.length,
        fallback: true,
      };
      const annIds = [...boardEntryByAnnId.keys()];
      if (annIds.length) {
        const { rows: faRows } = await pool.query(
          `
          SELECT
            ${selectCols}
          FROM freight_announcements fa
          ${DRIVER_NAME_JOINS}
          LEFT JOIN vehicles v ON v.id = fa.assigned_vehicle_id
          ${gpsSnapJoin}
          WHERE fa.id = ANY($1::varchar[])
          `,
          [annIds]
        );
        rows = faRows;
      }
    } else {
      const liveSql = fleetScope === 'personal' ? personalLiveSql : companyLiveSql;
      const archiveSql = fleetScope === 'personal' ? personalArchiveSql : companyArchiveSql;
      const [liveQ, archiveQ] = await Promise.all([
        pool.query(liveSql, params),
        pool.query(archiveSql, params),
      ]);
      pickedTourRows = pickLatestTourRowsPerVehicle(liveQ.rows, archiveQ.rows);
      rows = pickedTourRows.map((p) => p.row);
    }

    const now = Date.now();
    const items = [];
    let skippedFleetScope = 0;
    let skippedNoRowKind = 0;
    let liveBoardRows = 0;
    let archiveRows = 0;

    const faById = new Map(rows.map((r) => [String(r.id), r]));
    const iteration = useBoardSource
      ? companyBoardEntries.map((boardEntry) => ({
          boardEntry,
          row: faById.get(String(boardEntry.freightAnnouncementId)) || null,
          rowKindHint: 'dispatch_board',
        }))
      : pickedTourRows.map((picked) => ({
          boardEntry: null,
          row: picked.row,
          rowKindHint: picked.rowKind,
        }));

    for (const { boardEntry, row, rowKindHint } of iteration) {
      if (!row) {
        skippedNoRowKind += 1;
        continue;
      }
      const status = String(row.status || '');
      const hasGpsTour = row.tour_start != null;

      let rowKind = null;
      let openReason = '';

      const personalAnn = isPersonalAssignmentType(row.assignment_type);
      if (fleetScope === 'personal' && !personalAnn) {
        skippedFleetScope += 1;
        continue;
      }

      if (useBoardSource) {
        if (!boardEntry) {
          skippedNoRowKind += 1;
          continue;
        }
        rowKind = 'dispatch_board';
        liveBoardRows += 1;
        openReason =
          'مسیر برگشت: فهرست تابلو اعلام بار (dispatch_assignments؛ خودرو/راننده هنوز در نوبت نیست)';
      } else if (rowKindHint === 'archive_gps' && isArchiveOpenCandidate(row)) {
        rowKind = 'archive_gps';
        archiveRows += 1;
        openReason =
          'آخرین تور آرشیو اعلام‌بار برای این خودرو؛ تور زندهٔ باز ندارد و GPS هنوز بسته نشده';
      } else {
        const onLiveBoard = isOnTransportLiveBoard(status, row.assignment_finalized_at);
        if (onLiveBoard) {
          rowKind = 'live_board';
          liveBoardRows += 1;
          openReason =
            'تور جاری پیگیری اعلام‌بار زنده (بدون اتمام تخصیص؛ بر آرشیو مقدم است)';
        } else {
          skippedNoRowKind += 1;
          continue;
        }
      }

      if (!rowKind) continue;

      const refDate =
        rowKind === 'dispatch_board' && boardEntry?.createdAt
          ? boardEntry.createdAt
          : rowKind === 'archive_gps'
            ? row.assignment_finalized_at || row.tour_start || row.assigned_at
            : row.assigned_at || row.updated_at || row.created_at;
      const refMs = refDate ? new Date(refDate).getTime() : NaN;
      const daysOpen =
        rowKind === 'dispatch_board' && boardEntry
          ? boardEntry.daysSinceAssignment
          : Number.isFinite(refMs)
            ? Math.round(((now - refMs) / 86400000) * 10) / 10
            : null;

      const markers = parseZoneMarkersJson(row.zone_markers_json);
      const zoneMarkerEvents = markers.map((m) => zoneMarkerFromRecord(m)).filter(Boolean);
      const resolvedLoading = resolveAnnouncementLoading(row);
      const warehouseGps = buildWarehouseGpsFromMarkers(markers, row.tour_start, row.start_hub, {
        loadingPlace: row.origin_city,
        assignedAt: row.assigned_at || row.updated_at || row.created_at,
        loadingStartedAt: resolvedLoading.startedAt,
        loadingEndedAt: resolvedLoading.endedAt,
      });
      const zoneVisits = buildZoneVisitList(markers);

      const loadingStatus = resolvedLoading.status;
      const loadingStarted = resolvedLoading.startedAt;
      const loadingEnded = resolvedLoading.endedAt;
      let hoursSinceLoadingEnd = null;
      let hoursInLoading = null;
      if (loadingEnded) {
        const endMs = new Date(loadingEnded).getTime();
        if (Number.isFinite(endMs)) {
          hoursSinceLoadingEnd = Math.round(((now - endMs) / 3600000) * 100) / 100;
        }
      }
      if (loadingStarted) {
        const stMs = new Date(loadingStarted).getTime();
        const endRef = loadingEnded ? new Date(loadingEnded).getTime() : now;
        if (Number.isFinite(stMs) && Number.isFinite(endRef) && endRef >= stMs) {
          hoursInLoading = Math.round(((endRef - stMs) / 3600000) * 100) / 100;
        }
      }

      const warehouseLoading = {
        status: loadingStatus,
        statusFa: loadingStatusFa(loadingStatus),
        isDairyLine:
          String(row.line_type || '').includes('Dairy') ||
          String(row.line_type || '').includes('پاستوریزه'),
        originCity: row.origin_city || null,
        startedAt: loadingStarted,
        endedAt: loadingEnded,
        startedDisplay: toTehranDisplay(loadingStarted),
        endedDisplay: toTehranDisplay(loadingEnded),
        hoursInLoading,
        hoursSinceLoadingEnd,
      };

      items.push({
        announcementId: row.id,
        announcementCode: row.announcement_code || boardEntry?.announcementCode || null,
        lineType: row.line_type,
        status,
        assignmentType: row.assignment_type,
        rowKind,
        openReason,
        driverName: boardEntry?.driver?.name || row.driver_name,
        driverId: boardEntry?.driver?.id || row.assigned_driver_id || null,
        vehicleCode: boardEntry?.vehicle?.vehicleCode
          ? String(boardEntry.vehicle.vehicleCode)
          : row.vehicle_code
            ? String(row.vehicle_code)
            : null,
        boardRouteExpectedDays: boardEntry?.route?.expectedDays ?? null,
        daysSinceAssignment: boardEntry?.daysSinceAssignment ?? null,
        vehiclePlate: row.vehicle_plate,
        loadingPlace: row.origin_city || null,
        loadingDate: row.loading_date,
        warehouseLoading,
        warehouseGps,
        zoneMarkerEvents,
        zoneVisits,
        zoneSource: markers.length ? 'snapshot' : null,
        kmSinceTourStart: null,
        daysOpen,
        approvedMissionDays: null,
        daysOverApproved: null,
        tourElapsedDays: null,
        tourElapsedHours: null,
        missionDaysDelta: null,
        assignmentFinalizedAt: row.assignment_finalized_at,
        assignmentFinalizedDisplay: toTehranDisplay(row.assignment_finalized_at),
        assignedAt:
          (useBoardSource && boardEntry?.createdAt) ||
          row.assigned_at ||
          row.updated_at ||
          row.created_at,
        assignedDisplay: toTehranDisplay(
          (useBoardSource && boardEntry?.createdAt) ||
            row.assigned_at ||
            row.updated_at ||
            row.created_at
        ),
        gpsTour: hasGpsTour
          ? {
              tourStart: row.tour_start,
              tourEnd: row.tour_end,
              startHub: row.start_hub,
              endHub: row.end_hub,
              startDisplay: toTehranDisplay(row.tour_start),
              endDisplay: toTehranDisplay(row.tour_end),
              mileageCan: row.mileage_can != null ? Number(row.mileage_can) : null,
              odoStartCan: safeFloat(row.odo_start_can),
              endedAtStaff: isStaffComplex(row.end_hub),
            }
          : null,
        gpsStaffHint: hasGpsTour && isStaffComplex(row.end_hub),
        sortAt: refDate,
        liveGps: null,
      });
    }

    const itemsBeforeDedupe = items.length;
    const dedupedItems = items;

    const vehicleCodesWithAnn = new Set(
      items.map((i) => i.vehicleCode).filter(Boolean).map(String)
    );
    if (fleetScope === 'all') {
      const gpsOnly = await fetchGpsOnlyOpenRows(vehicleCodesWithAnn);
      items.push(...gpsOnly);
    }

    items.sort((a, b) => {
      const ta = a.sortAt ? new Date(a.sortAt).getTime() : 0;
      const tb = b.sortAt ? new Date(b.sortAt).getTime() : 0;
      return tb - ta;
    });

    await attachDestinationsAndMissionDays(items);
    for (const it of items) applyInferredTourToItem(it);

    const resourceCodes = [
      ...new Set(items.map((i) => i.vehicleCode).filter(Boolean).map(String)),
    ];
    const { imeiByCode, modelByCode } = await loadActiveGpsResources(resourceCodes);

    const skipKingEvents = ['0', 'no', 'off'].includes(
      String(req.query.kingEvents ?? 'true').toLowerCase()
    );

    let kingEventsMeta = null;
    if (!skipKing) {
      await enrichLiveStaffHints(items, imeiByCode, modelByCode);
    }

    if (!skipKing && !skipKingEvents) {
      const kingLimit = parseInt(String(req.query.kingEventsLimit || '12'), 10);
      let kingOffset = parseInt(String(req.query.kingEventsOffset || '0'), 10);
      const kingAuto = ['1', 'true', 'yes', 'on'].includes(
        String(req.query.kingEventsAuto || '').toLowerCase()
      );
      const maxBatches = kingAuto
        ? Math.min(20, Math.max(1, parseInt(String(req.query.kingEventsMaxBatches || '15'), 10) || 15))
        : 1;

      let totalFilled = 0;
      let batchesRun = 0;
      for (let b = 0; b < maxBatches; b++) {
        const meta = await enrichZonesFromKingEvents(items, imeiByCode, modelByCode, {
          limit: kingLimit,
          offset: kingOffset,
        });
        batchesRun += 1;
        totalFilled += meta.filled || 0;
        kingEventsMeta = { ...meta, batchesRun, totalFilled };
        kingOffset = meta.nextOffset ?? 0;
        const pendingAfter = zoneKingPendingItems(items).length;
        if (pendingAfter === 0) break;
        if (!meta.fetched) break;
        if (b < maxBatches - 1) {
          await new Promise((r) => setTimeout(r, 280));
        }
      }
    }

    for (const it of items) applyInferredTourToItem(it);
    for (const it of items) applyOpenTourJudgment(it, { phase: 'beforeKm' });
    for (const it of items) {
      applyKmSinceTourStart(it);
    }
    for (const it of items) applyOpenTourJudgment(it, { phase: 'afterKm' });
    for (const it of items) applyTourStartWindowGuard(it);
    for (const it of items) applyKmSinceTourStart(it);
    attachTourMetrics(items, now);

    for (const it of items) {
      applyFenceStopCards(it);
      attachDestFenceHits(it);
      applyTourResolutionToItem(it);
      it.dataReview = assessLoadTimeGap(it);
      it.onLiveBoard = isBoardListRow(it);
      it.operationalOpen = isPhysicallyEnRoute(it);
      it.enRoute = it.onLiveBoard;
      it.departureAlert = assessDepartureAlert(it);
      it.excessiveOffCampusStop = assessExcessiveOffCampusStop(it);
      applyFridgeAlert(it);
    }

    const notesMap = await loadNotesByAnnouncementIds(items.map((i) => i.announcementId));
    attachDelayNotes(items, notesMap);
    await stampTourEndedOnNotes(items);

    const boardItems = items.filter((i) => i.onLiveBoard);
    await stampNotesLeftBoard(boardItems.map((i) => i.announcementId));
    const earlyReturnItems = items
      .filter((i) => isOpenTourResolved(i) || i.tourResolution?.status === 'closed')
      .filter((i) => {
        const ap = Number(i.approvedMissionDays);
        const el = i.tourElapsedDays;
        if (!Number.isFinite(ap) || ap <= 0 || el == null || !Number.isFinite(el)) return false;
        if (el >= ap) return false;
        return destinationVisited(i) || Boolean(i.warehouseGps?.tourEnd?.iso);
      })
      .map((i) => ({
        announcementId: i.announcementId,
        vehicleCode: i.vehicleCode,
        driverName: i.driverName,
        destinationsLabel: i.destinationsLabel,
        tourElapsedDays: i.tourElapsedDays,
        approvedMissionDays: i.approvedMissionDays,
        lastDestinationCity: i.lastDestinationCity,
      }));
    const physicallyEnRoute = boardItems.filter((i) => i.operationalOpen);
    for (const it of items) {
      delete it.routeCityNames;
      delete it.destFenceHits;
    }
    for (const it of boardItems) {
      delete it.routeCityNames;
      delete it.destFenceHits;
    }
    console.log('📊 [open-freight-tours]', {
      fleetScope,
      sqlRows: rows.length,
      dispatchBoard: dispatchBoardMeta,
      liveBoardCandidates: liveBoardRows,
      boardList: boardItems.length,
      physicallyEnRoute: physicallyEnRoute.length,
      skippedFleetScope,
      skippedNoRowKind,
    });
    const counts = {
      total: boardItems.length,
      enRoute: boardItems.length,
      physicallyEnRoute: physicallyEnRoute.length,
      stuckAtDepotCritical: boardItems.filter(
        (i) => i.departureAlert?.level === 'critical' || i.departureAlert?.level === 'warning'
      ).length,
      loadingInProgress: boardItems.filter(
        (i) => i.warehouseLoading?.status === 'in_progress'
      ).length,
      loadingCompleted: boardItems.filter(
        (i) => i.warehouseLoading?.status === 'completed'
      ).length,
      overApprovedDays: boardItems.filter(
        (i) => i.daysOverApproved != null && i.daysOverApproved > 0
      ).length,
      tempDrop: boardItems.filter((i) => i.liveGps?.fridgeAlert).length,
      queueTotal: queueSummary.total,
      needsReview: boardItems.filter((i) => i.dataReview).length,
      earlyReturns: earlyReturnItems.length,
    };

    const dairyLoadingDoneNoTour = boardItems.filter(
      (i) =>
        i.departureAlert?.code === 'dairy_loading_done_no_departure' ||
        i.departureAlert?.code === 'dairy_at_workshop_no_departure',
    ).length;
    const tourStartedStillAtDepot = boardItems.filter(
      (i) => i.departureAlert?.code === 'tour_started_still_at_depot',
    ).length;
    const excessiveOffCampusStop = boardItems.filter((i) => i.excessiveOffCampusStop).length;

    const enRouteByLoading = [
      {
        key: 'dairy_load_done_no_tour',
        label: 'پاستوریزه — بار تمام، شروع تور نشده',
        count: dairyLoadingDoneNoTour,
      },
      {
        key: 'tour_started_stuck_depot',
        label: 'شروع تور خورده، هنوز در انبار/ستاد',
        count: tourStartedStillAtDepot,
      },
      {
        key: 'in_progress',
        label: 'در حال بارگیری (انبار — پاستوریزه)',
        count: counts.loadingInProgress,
      },
      {
        key: 'completed',
        label: 'بارگیری انبار تمام شده',
        count: counts.loadingCompleted,
      },
      {
        key: 'excessive_offcampus_stop',
        label: 'توقف بیش از حد (≥۴ ساعت، خارج ستاد، برون‌شهری)',
        count: excessiveOffCampusStop,
      },
    ];

    return {
      fetchedAt: new Date().toISOString(),
      fetchMs: Date.now() - t0,
      counts: {
        ...counts,
        dairyLoadingDoneNoTour,
        tourStartedStillAtDepot,
        excessiveOffCampusStop,
        delayNotesTotal: await countDelayNotes(),
      },
      queueSummary,
      enRouteByLoading,
      earlyReturnItems,
      kingEvents: kingEventsMeta,
      boardMeta: {
        sqlRows: rows.length,
        dispatchBoard: dispatchBoardMeta,
        builtRows: itemsBeforeDedupe,
        afterVehicleDedupe: dedupedItems.length,
        liveBoardCandidates: liveBoardRows,
        archiveCandidates: archiveRows,
        skippedFleetScope,
        skippedNoRowKind,
        boardReturned: boardItems.length,
        physicallyEnRoute: physicallyEnRoute.length,
      },
      items: boardItems,
      allItems: items,
      notes: [
        fleetScope === 'company'
          ? useBoardSource
            ? 'مسیر برگشت: جدول شرکتی از تابلو اعلام بار.'
            : 'جدول شرکتی: آخرین تور هر خودرو از پیگیری اعلام‌بار زنده؛ اگر زنده نبود از آرشیو اعلام‌بار. تور زنده بر آرشیو مقدم است.'
          : `جدول (${fleetScope}): آخرین تور هر خودرو از پیگیری زنده، وگرنه آرشیو.`,
        fleetScope === 'company'
          ? 'شرکتی: اتمام تخصیص تور را از جدول حذف نمی‌کند؛ اگر GPS تور را نبسته باشد ردیف از آرشیو می‌ماند.'
          : 'شخصی: فقط assignment_type شخصی؛ زنده بر آرشیو مقدم است.',
        'نویز حصار: فقط انبار شخصی (امین‌زاده) شب — ورود/خروج زیر ۳ دقیقه حذف می‌شود؛ شیفت شب ستاد دست نخورده.',
        'شروع تور از تخصیص زودتر نیست؛ اگر پایان بارگیری انبار باشد از آن هم زودتر نیست؛ حداکثر ۲ روز بعد از تخصیص. حصار/تور GPS قبل از این اعلام‌بار چسبانده نمی‌شود.',
        'ورود به محل بارگیری/خروج تور: اول از snapshot تور؛ اگر نبود از رویداد حصار King (بدون انتظار تایید مالی).',
        'حصار King: به‌صورت خودکار ۱۲‌تا ۱۲‌تا از King پر می‌شود (kingEventsAuto).',
        'مدت مصوب = ستون روزهای مورد انتظار همان ردیف شهر در مدیریت مسیرها (خواندن از دیتابیس، تطبیق دقیق نام شهر آخرین مقصد).',
        'پاستوریزه و بستنی: اگر پایان بارگیری انبار باشد جست‌وجوی حصار از همان تاریخ است؛ اگر مرحله‌ای هنوز در حال بارگیری باشد پایان حساب نمی‌شود. بستنی دو محله: دو پایان → دیرتر؛ فقط یک پایان → همان یکی. اگر پایان نباشد ورود/خروج محل بارگیری، بعد تاریخ تخصیص. مقصد دیده‌شده + ورود ستاد بعدی = برگشت تور.',
        'رویداد حصار: دالان جاده‌ای (نام چند شهر با خط تیره، مثل کرمان-جیرفت-بندرعباس) نشان داده نمی‌شود؛ فقط ورود/خروج مشتری و ستاد.',
        'ستون توقف حصار: ماندن ≥۳۰ دقیقه در حصار غیرستاد (دالان و مجموعه تهران حذف). تا ۴ کارت در یک نگاه؛ بقیه اسکرول افقی.',
        'کارت توقف بیش از حد: توقف جاری ≥۴ ساعت در حصار غیرستاد + GPS برون‌شهری. ستون توقف حصار همچنان از ۳۰ دقیقه به بالا نشان داده می‌شود.',
        'مدت مصوب = ستون approved_allowance (حق ماموریت مصوب) در dispatch_routes؛ بین مقاصد شهر با بیشترین کیلومتر. اگر خالی بود از عدد داخل expected_days.',
        'ورود ستاد بعد از حصار شعبه/شهر مقصد (با تطبیق نام شهرهای مدیریت مسیر، مثل شعبه ساری) = پایان تور؛ خروج چندثانیه‌ای ستاد میپینگ است نه حرکت دوباره.',
        'از جدول خارج می‌شود اگر حصار/مقصد/کیلومتر تمام بودن را نشان دهد؛ اگر نه: مصوب گذشته و الان در مجموعه تهران ایستاده باشد.',
        'اگر مصوب تمام نشده و در همان مجموعه ایستاده: ردیف می‌ماند و هشدار حرکت‌نکردن می‌آید. شروع تور = خروج محل بارگیری بعد از پایان بارگیری انبار؛ اگر ورود نباشد همان خروج مبدأ.',
        'بعد از ثبت خروج واقعی از مجموعه ستاد: اگر هنوز در انبار مرکزی/ستاد/پارکینگ ایستاده و مقصد نرفته → هشدار قرمز. زنده روی جاده (سرعت و حصار غیرستاد) پرچم کهنهٔ ستاد را باطل می‌کند.',
        'ساعت حصار King به‌صورت UTC خوانده و به تهران (UTC+03:30) تبدیل می‌شود.',
        'اتمام تور: توقف در انبار مرکزی/پخش تهران/تعمیرگاه ستاد — این ردیف‌ها در جدول در مسیر نمی‌آیند.',
        'پیمایش از شروع تور فقط بعد از خروج واقعی از مجموعه ستاد پر می‌شود؛ ۲–۳ کیلومتر شهرلبنیات→انبار پیمایش تور نیست.',
        'تشخیص باز/تمام تور: امتیاز شواهد (ستاد GPS، پیمایش، مقصد، خروج جعلی حصار) — فقط همین API داشبورد.',
        'نوبت اعلام‌بار: فقط خواندن dispatch_queue_entries — ثبت نوبت دست نخورده.',
      ],
    };
  } catch (err) {
    console.error('❌ [open-freight-tours]', err);
    throw err;
  }
}

async function getOpenFreightTours(req, res) {
  try {
    const cached = getOpenToursSnapshot(req.query);
    if (cached) {
      return res.json(wrapPayload(cached.payload, true, cached.at));
    }
    const payload = await computeOpenFreightTours({
      ...req.query,
      liveGps: 'true',
      refreshLive: 'true',
      kingEvents: 'false',
    });
    setOpenToursSnapshot(req.query, payload, { complete: false });
    return res.json(wrapPayload(payload, false, Date.now()));
  } catch (err) {
    console.error('❌ [open-freight-tours]', err);
    return res.status(500).json({ message: err?.message || 'خطا در دریافت تورهای باز' });
  }
}

function findSnapshotItem(announcementId) {
  const id = String(announcementId || '');
  for (const payload of allSnapshotPayloads()) {
    const lists = [payload.items, payload.allItems].filter(Array.isArray);
    for (const list of lists) {
      const hit = list.find((r) => String(r.announcementId) === id);
      if (hit) return hit;
    }
  }
  return null;
}

async function getOpenTourDelayCatalogs(req, res) {
  return res.json(delayNoteCatalogs());
}

async function getOpenTourDelayNotes(req, res) {
  try {
    const driverId = String(req.query.driverId || '').trim();
    if (driverId) {
      const items = await listDriverNotes(driverId);
      return res.json({ items });
    }
    const items = await listAllDelayNotes();
    return res.json({ items });
  } catch (err) {
    return res.status(500).json({ message: err?.message || 'خطا در سابقه' });
  }
}

async function postOpenTourDelayNote(req, res) {
  try {
    if (!isInspectorUser(req.user)) {
      return res.status(403).json({ message: 'فقط نقش بازرسی می‌تواند علت را ثبت کند.' });
    }
    const announcementId = String(req.body?.announcementId || '').trim();
    const cardKind = String(req.body?.cardKind || '').trim();
    const item = findSnapshotItem(announcementId);
    if (!item) {
      return res.status(400).json({ message: 'این خودرو در تابلوی فعلی نیست؛ کمی بعد دوباره تلاش کنید.' });
    }
    const note = await upsertDelayNote({
      item,
      cardKind,
      justified: req.body?.justified,
      reasonCode: req.body?.reasonCode,
      comment: req.body?.comment,
      user: req.user,
    });
    patchNoteOnPayloads(allSnapshotPayloads(), note);
    return res.json({ note });
  } catch (err) {
    const status = err.status || 500;
    return res.status(status).json({ message: err.message || 'ثبت نشد' });
  }
}

setComputeOpenFreightTours(computeOpenFreightTours);

module.exports = {
  getOpenFreightTours,
  getOpenTourDelayCatalogs,
  getOpenTourDelayNotes,
  postOpenTourDelayNote,
};