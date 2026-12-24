require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const pool = require('../db');
const jwt = require('jsonwebtoken');
const { getLocations, getEvents, formatDt } = require('../services/kingGpsClient');
const { fetchDispatchBoardEntries } = require('../services/dispatch/dispatchBoard');
const { destCityMatchesFence, isTehranCampusZone } = require('../services/openTourGeoSites');

function locZone(loc) {
  return String(
    loc?.nearest_zone_name || loc?.nearest_zone || loc?.zone_name || loc?.zonename || ''
  ).trim();
}

async function token() {
  const r = await pool.query(
    `SELECT id, username, role FROM users WHERE role IN ('admin','transport_user','planner_manager') ORDER BY role LIMIT 1`
  );
  const u = r.rows[0];
  return jwt.sign({ userId: u.id, username: u.username, role: u.role }, process.env.JWT_SECRET, {
    expiresIn: '1h',
  });
}

async function fetchBoard(scope, lines) {
  const tk = await token();
  const q = new URLSearchParams({ fleetScope: scope, liveGps: 'true' });
  if (lines) q.set('lineTypes', lines);
  const res = await fetch('http://127.0.0.1:3000/api/v1/gps-live/open-freight-tours?' + q, {
    headers: { Authorization: 'Bearer ' + tk },
  });
  const data = await res.json().catch(() => ({}));
  return {
    status: res.status,
    fromSnapshot: data.fromSnapshot,
    snapshotAgeMs: data.snapshotAgeMs,
    items: data.items || [],
    allItems: data.allItems || [],
    counts: data.counts || {},
  };
}

async function mapPool(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return out;
}

async function liveForImei(imei) {
  if (!imei) return null;
  const locMap = await getLocations(imei);
  if (!locMap || locMap.error || locMap.plainText) return { error: locMap?.error || locMap?.plainText };
  const loc = locMap[imei] || locMap[String(imei)] || Object.values(locMap)[0] || null;
  if (!loc || typeof loc !== 'object') return null;
  return {
    zone: locZone(loc),
    speed: loc.speed ?? null,
    lat: loc.lat ?? loc.latitude ?? null,
    lng: loc.lng ?? loc.lon ?? loc.longitude ?? null,
    dt: loc.dt_tracker || loc.dt || loc.time || null,
  };
}

function parseMarkers(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }
  return [];
}

function markerZone(m) {
  return String(m?.zone || m?.zone_name || m?.name || m?.geofence || '').trim();
}

function markerType(m) {
  return String(m?.type || m?.event || m?.event_desc || '').trim();
}

function markerTime(m) {
  return m?.iso || m?.time || m?.dt || m?.event_time || null;
}

async function main() {
  const board = await fetchDispatchBoardEntries(pool);
  const personal = await pool.query(
    `SELECT fa.id, fa.announcement_code, fa.line_type, fa.status, fa.assignment_type,
            fa.assignment_finalized_at, fa.origin_city, v.vehicle_code, fa.assigned_driver_name,
            fa.updated_at
     FROM freight_announcements fa
     LEFT JOIN vehicles v ON v.id = fa.assigned_vehicle_id
     WHERE fa.assigned_vehicle_id IS NOT NULL
       AND fa.assignment_finalized_at IS NULL
       AND fa.status NOT IN ('Finalized','نهایی شده','Cancelled','لغو شده','Archived','بایگانی شده')
       AND (LOWER(COALESCE(fa.assignment_type,'')) LIKE '%person%' OR fa.assignment_type LIKE '%شخص%')
     ORDER BY fa.updated_at DESC
     LIMIT 200`
  );

  const gps = await pool.query(
    `SELECT TRIM(vehicle_code::text) AS vehicle_code, TRIM(imei) AS imei
     FROM gps_resources
     WHERE is_active = TRUE AND imei IS NOT NULL AND TRIM(imei) <> ''`
  );
  const imeiByCode = new Map(gps.rows.map((r) => [String(r.vehicle_code), r.imei]));

  const queue = await pool.query(
    `SELECT DISTINCT TRIM(COALESCE(v.vehicle_code, dqe.vehicle_id::text)) AS vehicle_code
     FROM dispatch_queue_entries dqe
     LEFT JOIN vehicles v ON v.id::text = dqe.vehicle_id::text`
  );
  const inQueue = new Set(queue.rows.map((r) => String(r.vehicle_code || '')).filter(Boolean));

  const dests = await pool.query(
    `SELECT freight_announcement_id, city
     FROM freight_destinations
     WHERE freight_announcement_id = ANY($1::varchar[])`,
    [[...board.entries.map((e) => e.freightAnnouncementId), ...personal.rows.map((r) => r.id)]]
  );
  const destByAnn = new Map();
  for (const d of dests.rows) {
    const k = String(d.freight_announcement_id);
    if (!destByAnn.has(k)) destByAnn.set(k, []);
    destByAnn.get(k).push(d.city);
  }

  const companyAnns = board.entries.map((e) => ({
    scope: 'company',
    id: String(e.freightAnnouncementId),
    code: String(e.vehicle?.vehicleCode || ''),
    line: e.lineType,
    driver: e.driver?.name,
    dests: destByAnn.get(String(e.freightAnnouncementId)) || e.destinations || [],
    assignedAt: e.createdAt,
    origin: e.originCity,
    inQueue: inQueue.has(String(e.vehicle?.vehicleCode || '')),
    assignmentFinalizedAt: e.assignmentFinalizedAt || null,
  }));
  const personalAnns = personal.rows.map((r) => ({
    scope: 'personal',
    id: String(r.id),
    code: String(r.vehicle_code || ''),
    line: r.line_type,
    driver: r.assigned_driver_name,
    dests: destByAnn.get(String(r.id)) || [],
    assignedAt: r.updated_at,
    origin: r.origin_city,
    status: r.status,
    inQueue: false,
  }));

  const candidates = [...companyAnns, ...personalAnns];
  const liveRows = await mapPool(candidates, 4, async (a) => {
    const imei = imeiByCode.get(a.code) || imeiByCode.get('T' + a.code) || null;
    const live = await liveForImei(imei);
    return { ...a, imei, live };
  });

  const companyApi = await fetchBoard('company');
  const personalDairyApi = await fetchBoard('personal', 'Dairy');
  const personalIceApi = await fetchBoard('personal', 'IceCream');
  const personalAmbApi = await fetchBoard('personal', 'Ambient');
  const companyCodes = new Set(companyApi.items.map((i) => String(i.vehicleCode || '')));
  const personalCodes = new Set(
    [...personalDairyApi.items, ...personalIceApi.items, ...personalAmbApi.items].map((i) =>
      String(i.vehicleCode || '')
    )
  );

  const allIds = candidates.map((a) => a.id);
  const snaps = allIds.length
    ? await pool.query(
        `SELECT DISTINCT ON (snap.announcement_id)
            snap.announcement_id, snap.tour_start, snap.tour_end, snap.start_hub, snap.end_hub,
            t.zone_markers_json
         FROM gps_tour_snapshots snap
         LEFT JOIN gps_tours t ON t.id = snap.gps_tour_id
         WHERE snap.announcement_id = ANY($1::varchar[])
         ORDER BY snap.announcement_id, snap.created_at DESC`,
        [allIds]
      )
    : { rows: [] };
  const snapByAnn = new Map(snaps.rows.map((r) => [String(r.announcement_id), r]));

  const atDest = liveRows.filter((a) => {
    const zone = a.live?.zone || '';
    if (!zone || isTehranCampusZone(zone)) return false;
    return (a.dests || []).some((city) => destCityMatchesFence(zone, city));
  });

  const missingAtDest = [];
  for (const a of atDest) {
    const onBoard = a.scope === 'company' ? companyCodes.has(a.code) : personalCodes.has(a.code);
    if (onBoard) continue;
    const snap = snapByAnn.get(a.id);
    const markers = parseMarkers(snap?.zone_markers_json);
    missingAtDest.push({
      ...a,
      tourStart: snap?.tour_start || null,
      tourEnd: snap?.tour_end || null,
      endHub: snap?.end_hub || null,
      markerCount: markers.length,
      markersBrief: markers.slice(-12).map((m) => ({
        zone: markerZone(m),
        type: markerType(m),
        time: markerTime(m),
      })),
    });
  }

  const missingAny = liveRows
    .filter((a) => {
      const onBoard = a.scope === 'company' ? companyCodes.has(a.code) : personalCodes.has(a.code);
      return !onBoard;
    })
    .map((a) => ({
      scope: a.scope,
      code: a.code,
      line: a.line,
      driver: a.driver,
      dests: a.dests,
      zone: a.live?.zone || null,
      speed: a.live?.speed ?? null,
      inQueue: a.inQueue,
      assignmentFinalizedAt: a.assignmentFinalizedAt || null,
    }));

  const eventDump = [];
  for (const m of missingAtDest.slice(0, 8)) {
    if (!m.imei) continue;
    const from = m.assignedAt ? new Date(m.assignedAt) : new Date(Date.now() - 3 * 86400000);
    const to = new Date();
    try {
      const ev = await getEvents(m.imei, formatDt(from), formatDt(to));
      const list = Array.isArray(ev) ? ev : ev?.events || ev?.data || [];
      eventDump.push({
        code: m.code,
        scope: m.scope,
        count: Array.isArray(list) ? list.length : 0,
        last: (Array.isArray(list) ? list : []).slice(-15).map((e) => ({
          type: e.event_desc || e.type || e.event,
          zone: e.zone_name || e.zone || e.name,
          time: e.dt_tracker || e.dt || e.time,
        })),
      });
    } catch (err) {
      eventDump.push({ code: m.code, error: String(err.message || err) });
    }
  }

  const hiddenFromAllItems = (companyApi.allItems || [])
    .filter((i) => i.onLiveBoard === false)
    .map((i) => ({
      code: i.vehicleCode,
      dest: i.lastDestinationCity || i.destinationsLabel,
      zone: i.liveGps?.nearestZone,
      resolution: i.tourResolution?.status,
      reasons: i.tourResolution?.reasons,
      tourEnd: i.warehouseGps?.tourEnd || i.gpsTour?.tourEnd,
    }));

  console.log(
    JSON.stringify(
      {
        dispatchEntries: board.entries.length,
        personalLive: personal.rows.length,
        companyBoard: {
          status: companyApi.status,
          fromSnapshot: companyApi.fromSnapshot,
          snapshotAgeMs: companyApi.snapshotAgeMs,
          items: companyApi.items.length,
          codes: [...companyCodes],
        },
        personalBoard: {
          dairy: personalDairyApi.items.length,
          ice: personalIceApi.items.length,
          ambient: personalAmbApi.items.length,
          codes: [...personalCodes],
        },
        atDestCount: atDest.length,
        atDest: atDest.map((a) => ({
          scope: a.scope,
          code: a.code,
          dests: a.dests,
          zone: a.live?.zone,
          speed: a.live?.speed,
          onCompany: companyCodes.has(a.code),
          onPersonal: personalCodes.has(a.code),
        })),
        missingAtDest,
        missingAny,
        hiddenFromAllItems,
        eventDump,
        sampleLive: liveRows.find((r) => r.live && r.live.zone) || liveRows[0],
      },
      null,
      2
    )
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
