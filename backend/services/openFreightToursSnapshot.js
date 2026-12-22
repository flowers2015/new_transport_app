/**
 * اسنپ‌شات ۱۰ دقیقه‌ای فقط برای GET تورهای باز داشبورد ترابری.
 */
const SNAPSHOT_MS = 10 * 60 * 1000;

const store = new Map();
let ticking = false;
let computeFn = null;

function snapshotKey(query = {}) {
  const fleet = String(query.fleetScope || 'company').toLowerCase();
  const lines = String(query.lineTypes || query.lineType || query.line || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .sort()
    .join(',');
  return `${fleet}|${lines}`;
}

function getOpenToursSnapshot(query) {
  const hit = store.get(snapshotKey(query));
  if (!hit || !hit.payload) return null;
  return hit;
}

function setOpenToursSnapshot(query, payload) {
  store.set(snapshotKey(query), {
    at: Date.now(),
    payload,
  });
}

function allSnapshotPayloads() {
  return [...store.values()].map((v) => v.payload).filter(Boolean);
}

function mergeZonePayload(prevPayload, nextPayload) {
  if (!prevPayload?.items?.length) return nextPayload;
  const prev = prevPayload.items;
  const next = Array.isArray(nextPayload.items) ? nextPayload.items : [];
  const byId = new Map(next.map((r) => [r.announcementId, r]));
  const nextIds = new Set(byId.keys());
  const prevIds = new Set(prev.map((r) => r.announcementId));
  const merged = prev
    .filter((r) => nextIds.has(r.announcementId))
    .map((r) => {
      const n = byId.get(r.announcementId);
      if (!n) return r;
      return {
        ...n,
        liveGps: n.liveGps || r.liveGps,
        delayNotes: n.delayNotes || r.delayNotes,
        zoneVisits: n.zoneVisits?.length ? n.zoneVisits : r.zoneVisits,
        fenceStops: Array.isArray(n.fenceStops) ? n.fenceStops : r.fenceStops,
        warehouseGps: n.warehouseGps?.exit || n.warehouseGps?.entry ? n.warehouseGps : r.warehouseGps,
        gpsTour: n.gpsTour ? { ...(r.gpsTour || {}), ...n.gpsTour } : r.gpsTour,
      };
    });
  const added = next.filter((r) => !prevIds.has(r.announcementId));
  const items = [...merged, ...added];
  return {
    ...nextPayload,
    items,
    allItems: Array.isArray(nextPayload.allItems) ? nextPayload.allItems : items,
    counts: nextPayload.counts || prevPayload.counts,
  };
}

function wrapPayload(payload, fromSnapshot, at) {
  return {
    ...payload,
    fromSnapshot,
    snapshotAt: at ? new Date(at).toISOString() : new Date().toISOString(),
    snapshotAgeMs: at ? Date.now() - at : 0,
    snapshotIntervalMs: SNAPSHOT_MS,
  };
}

function setComputeOpenFreightTours(fn) {
  computeFn = fn;
}

async function refreshSnapshotQuery(query) {
  if (!computeFn) return;
  const gps = await computeFn({
    ...query,
    liveGps: 'true',
    refreshLive: 'true',
    kingEvents: 'false',
  });
  setOpenToursSnapshot(query, gps);
  let payload = gps;
  let offset = 0;
  for (let round = 0; round < 8; round++) {
    const next = await computeFn({
      ...query,
      liveGps: 'true',
      refreshLive: 'false',
      kingEvents: 'true',
      kingEventsAuto: '1',
      kingEventsOffset: String(offset),
    });
    payload = mergeZonePayload(payload, next);
    setOpenToursSnapshot(query, payload);
    const pending = next.kingEvents?.pendingTotal ?? 0;
    if (pending <= 0) break;
    const nextOff = next.kingEvents?.nextOffset ?? 0;
    if (round > 0 && nextOff === offset) break;
    offset = nextOff;
  }
}

async function snapshotTick() {
  if (ticking || !computeFn) return;
  ticking = true;
  try {
    await refreshSnapshotQuery({ fleetScope: 'company' });
    await refreshSnapshotQuery({ fleetScope: 'personal', lineTypes: 'Dairy' });
  } catch (err) {
    console.error('❌ [open-tours-snapshot]', err?.message || err);
  } finally {
    ticking = false;
  }
}

function startOpenFreightToursSnapshotScheduler() {
  setTimeout(() => {
    snapshotTick();
  }, 8000);
  setInterval(snapshotTick, SNAPSHOT_MS);
  console.log('🕒 [open-tours-snapshot] every 10 min');
}

module.exports = {
  SNAPSHOT_MS,
  snapshotKey,
  getOpenToursSnapshot,
  setOpenToursSnapshot,
  allSnapshotPayloads,
  wrapPayload,
  setComputeOpenFreightTours,
  startOpenFreightToursSnapshotScheduler,
  refreshSnapshotQuery,
};
