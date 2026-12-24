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
  const source = String(query.source || '').toLowerCase() === 'board' ? 'board' : 'live_archive';
  return `${fleet}|${lines}|${source}`;
}

function getOpenToursSnapshot(query) {
  const hit = store.get(snapshotKey(query));
  if (!hit || !hit.payload) return null;
  return hit;
}

function setOpenToursSnapshot(query, payload, opts = {}) {
  const key = snapshotKey(query);
  const prev = store.get(key);
  const complete = Boolean(opts.complete);
  if (prev?.complete && !complete) return;
  store.set(key, {
    at: Date.now(),
    payload,
    complete,
  });
}

function allSnapshotPayloads() {
  return [...store.values()].map((v) => v.payload).filter(Boolean);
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
  const payload = await computeFn({
    ...query,
    liveGps: 'true',
    refreshLive: 'true',
    kingEvents: 'true',
    kingEventsAuto: '1',
  });
  setOpenToursSnapshot(query, payload, { complete: true });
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
