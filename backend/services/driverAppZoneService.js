const { callKingGps, isKingGpsConfigured } = require('./kingGpsClient');

const CACHE_MS = 10 * 60 * 1000;
let cache = { at: 0, zones: [] };

function parseVertices(raw) {
  const nums = String(raw || '')
    .split(',')
    .map((x) => Number(String(x).trim()))
    .filter((n) => Number.isFinite(n));
  const pts = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    pts.push({ lat: nums[i], lng: nums[i + 1] });
  }
  return pts;
}

function polygonArea(pts) {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    a += (pts[j].lng + pts[i].lng) * (pts[j].lat - pts[i].lat);
  }
  return Math.abs(a / 2);
}

function pointInPolygon(lat, lng, pts) {
  let hit = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const yi = pts[i].lat;
    const xi = pts[i].lng;
    const yj = pts[j].lat;
    const xj = pts[j].lng;
    const intersect =
      yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi || 1e-12) + xi;
    if (intersect) hit = !hit;
  }
  return hit;
}

function distanceKm(lat1, lng1, lat2, lng2) {
  const dLat = (lat2 - lat1) * 111.32;
  const dLng = (lng2 - lng1) * 111.32 * Math.cos((lat1 * Math.PI) / 180);
  return Math.sqrt(dLat * dLat + dLng * dLng);
}

function centroid(pts) {
  let lat = 0;
  let lng = 0;
  for (const p of pts) {
    lat += p.lat;
    lng += p.lng;
  }
  return { lat: lat / pts.length, lng: lng / pts.length };
}

async function loadZones() {
  if (cache.zones.length && Date.now() - cache.at < CACHE_MS) return cache.zones;
  if (!isKingGpsConfigured()) return cache.zones;
  const data = await callKingGps('USER_GET_ZONES');
  if (!data || data.error || typeof data !== 'object') return cache.zones;
  const zones = [];
  for (const [id, z] of Object.entries(data)) {
    if (!z || typeof z !== 'object') continue;
    const pts = parseVertices(z.vertices);
    if (pts.length < 3) continue;
    zones.push({
      id: String(id),
      name: String(z.name || '').trim(),
      pts,
      area: polygonArea(pts),
    });
  }
  if (zones.length) cache = { at: Date.now(), zones };
  return cache.zones;
}

async function resolveZone(lat, lng) {
  const latN = Number(lat);
  const lngN = Number(lng);
  if (!Number.isFinite(latN) || !Number.isFinite(lngN)) {
    return { zoneName: null, zoneNames: [], zoneStatus: 'no_point' };
  }
  const zones = await loadZones();
  if (!zones.length) {
    return { zoneName: null, zoneNames: [], zoneStatus: 'unavailable' };
  }
  const hits = zones
    .filter((z) => z.name && pointInPolygon(latN, lngN, z.pts))
    .sort((a, b) => a.area - b.area);
  if (hits.length) {
    return {
      zoneName: hits[0].name,
      zoneNames: hits.map((z) => z.name),
      zoneStatus: 'inside',
    };
  }
  let nearest = null;
  for (const z of zones) {
    if (!z.name) continue;
    const c = centroid(z.pts);
    const km = distanceKm(latN, lngN, c.lat, c.lng);
    if (!nearest || km < nearest.km) nearest = { name: z.name, km };
  }
  return {
    zoneName: nearest ? nearest.name : null,
    zoneNames: nearest ? [nearest.name] : [],
    zoneStatus: 'outside',
    nearestKm: nearest ? Math.round(nearest.km * 10) / 10 : null,
  };
}

module.exports = {
  loadZones,
  resolveZone,
};
