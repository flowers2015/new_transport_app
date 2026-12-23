/**
 * مکان‌های منطقی تور باز — مختصات از export مناطق King (میهن و اطراف)
 * فقط برای داشبورد open-freight-tours؛ تابلو/پیگیری زنده دست نمی‌خورد.
 */
function norm(s) {
  return String(s || '')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/‌/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** @type {{ id: string, role: 'hq'|'loading', center: [number,number], radiusM: number, labels: string[], originKeys: string[] }[]} */
const SITES = [
  {
    id: 'hq_central_mihan',
    role: 'hq',
    center: [35.5383, 51.1725],
    radiusM: 520,
    labels: [
      'انبار مرکزی میهن',
      'پارکینگ انبار مرکزی میهن',
      'تعمیرگاه انبار مرکزی میهن',
      'سکو شیر انبار مرکزی',
      'سکو شیر',
    ],
    originKeys: [],
  },
  {
    id: 'loading_amin_zadeh',
    role: 'loading',
    center: [35.5344, 51.191],
    radiusM: 450,
    labels: ['سردخانه امین زاده', 'امین زاده', 'امین‌زاده'],
    originKeys: ['امین زاده', 'امین‌زاده', 'amin'],
  },
  {
    id: 'loading_panda',
    role: 'loading',
    center: [35.5115, 51.253],
    radiusM: 480,
    labels: ['کارخانه پاندا', 'پاندا'],
    originKeys: ['پاندا', 'کارخانه پاندا'],
  },
  {
    id: 'loading_shahr_labaniat',
    role: 'loading',
    center: [35.5202, 51.2612],
    radiusM: 420,
    labels: ['شهرلبنیات میهن', 'شهر لبنیات'],
    originKeys: ['شهرلبنیات', 'شهر لبنیات', 'کارخانه شهرلبنیات'],
  },
  {
    id: 'loading_golfam',
    role: 'loading',
    center: [35.5055, 51.3098],
    radiusM: 400,
    labels: ['انبار گلفام', 'گلفام'],
    originKeys: ['گلفام'],
  },
  {
    id: 'loading_mihan_plant',
    role: 'loading',
    center: [35.5408, 51.207],
    radiusM: 380,
    labels: ['کارخانه میهن'],
    originKeys: ['کارخانه میهن', 'میهن'],
  },
  {
    id: 'loading_beverage_city',
    role: 'loading',
    center: [35.515, 51.2595],
    radiusM: 400,
    labels: ['شهرنوشیدنی', 'شهر نوشیدنی فروتلند', 'فروتلند'],
    originKeys: ['شهرنوشیدنی', 'شهر نوشیدنی', 'فروتلند'],
  },
  {
    id: 'hq_aria_diesel',
    role: 'hq',
    center: [35.532, 51.165],
    radiusM: 450,
    labels: ['آریا دیزل', 'اریادیزل', 'aria'],
    originKeys: [],
  },
];

function haversineM(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toR = (d) => (d * Math.PI) / 180;
  const dLat = toR(lat2 - lat1);
  const dLng = toR(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toR(lat1)) * Math.cos(toR(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function findSiteAtCoords(lat, lng) {
  if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  let best = null;
  let bestD = Infinity;
  for (const site of SITES) {
    const d = haversineM(lat, lng, site.center[0], site.center[1]);
    if (d <= site.radiusM && d < bestD) {
      best = site;
      bestD = d;
    }
  }
  return best;
}

function zoneMatchesSite(zoneName, site) {
  const z = norm(zoneName);
  if (!z) return false;
  return site.labels.some((l) => {
    const k = norm(l);
    return k.length >= 2 && (z.includes(k) || k.includes(z));
  });
}

function findSiteForZoneName(zoneName) {
  const z = norm(zoneName);
  if (!z) return null;
  for (const site of SITES) {
    if (site.labels.some((l) => zoneMatchesSite(zoneName, site))) return site;
    if (site.originKeys.some((k) => z.includes(norm(k)) || norm(k).includes(z))) return site;
  }
  return null;
}

function loadingZonesForOrigin(originCity) {
  const p = norm(originCity);
  if (!p) return [];
  const labels = [];
  for (const site of SITES) {
    if (site.role !== 'loading') continue;
    if (site.originKeys.some((k) => p.includes(norm(k)) || norm(k).includes(p))) {
      labels.push(...site.labels);
    }
  }
  return [...new Set(labels)];
}

function isHqCoords(lat, lng) {
  const s = findSiteAtCoords(lat, lng);
  return s?.role === 'hq';
}

/** مجموعه تهران (فایل مناطق، به‌جز قم): ستاد و نقطهٔ صفر — محل بارگیری هم می‌تواند باشد */
function isStaffCampusName(zoneName) {
  if (findSiteForZoneName(zoneName)) return true;
  return isHqZoneName(zoneName);
}

function isStaffCampusCoords(lat, lng) {
  return Boolean(findSiteAtCoords(lat, lng));
}

function isHqZoneName(zoneName) {
  const s = findSiteForZoneName(zoneName);
  if (s?.role === 'hq') return true;
  const n = norm(zoneName);
  if (n.includes('آریا') && n.includes('دیزل')) return true;
  if (n.includes('انبار مرکزی') || n.includes('پارکینگ') && n.includes('میهن')) return true;
  if (n.includes('تعمیرگاه') && n.includes('میهن')) return true;
  return false;
}

/**
 * کل مجموعه تهران: کارخانه/بارگیری + انبار/پارکینگ/تعمیرگاه.
 * جابه‌جایی بین این حصارها تور نیست.
 */
function isTehranCampusZone(zoneName) {
  if (findSiteForZoneName(zoneName) || isStaffCampusName(zoneName) || isHqZoneName(zoneName)) {
    return true;
  }
  const n = norm(zoneName);
  if (!n) return false;
  if (n.includes('شهرلبنیات') || n.includes('شهر لبنیات')) return true;
  if (n.includes('انبار مرکزی') || n.includes('پخش تهران')) return true;
  if (n.includes('پارکینگ') && n.includes('میهن')) return true;
  if (n.includes('تعمیرگاه') && (n.includes('میهن') || n.includes('ستاد'))) return true;
  if (n.includes('سکو شیر')) return true;
  if (n.includes('امین زاد')) return true;
  if (n.includes('پاندا') || n.includes('گلفام')) return true;
  if (n.includes('فروتلند') || n.includes('شهر نوشیدنی') || n.includes('شهرنوشیدنی')) return true;
  if (n.includes('کارخانه میهن')) return true;
  if (n.includes('آریا') && n.includes('دیزل')) return true;
  return false;
}

function destMatchKey(s) {
  return norm(s)
    .replace(/[()،,]/g, ' ')
    .replace(/شعبه/g, ' ')
    .replace(/سردخانه/g, ' ')
    .replace(/دپو/g, ' ')
    .replace(/سازمانی/g, ' ')
    .replace(/زنجیره\s*ای/g, ' ')
    .replace(/تخم\s*مرغ/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const DEST_EQUIV_CLUSTERS = [['چالوس', 'تنکابن']];

function destCompact(s) {
  return destMatchKey(s).replace(/\s+/g, '');
}

function destKeysEquivalent(a, b) {
  const ka = destCompact(a);
  const kb = destCompact(b);
  if (!ka || !kb) return false;
  return DEST_EQUIV_CLUSTERS.some((cl) => {
    const keys = cl.map(destCompact).filter(Boolean);
    const inA = keys.some((k) => ka.includes(k) || k.includes(ka));
    const inB = keys.some((k) => kb.includes(k) || k.includes(kb));
    return inA && inB;
  });
}

function destCityMatchesFence(zoneName, city) {
  const z = destMatchKey(zoneName);
  const c = destMatchKey(city);
  if (!z || !c || c.length < 2) return false;
  const zc = z.replace(/\s+/g, '');
  const cc = c.replace(/\s+/g, '');
  if (zc.includes(cc) || cc.includes(zc)) return true;
  if (destKeysEquivalent(zoneName, city)) return true;
  const zTok = z.split(' ').filter((t) => t.length >= 2);
  const cTok = c.split(' ').filter((t) => t.length >= 2);
  return cTok.some((t) => zTok.includes(t) || zc.includes(t));
}

function loadingZoneMatchesOrigin(zoneName, originCity) {
  if (!originCity) return false;
  const aliases = loadingZonesForOrigin(originCity);
  const z = norm(zoneName);
  return aliases.some((a) => {
    const k = norm(a);
    return k.length >= 2 && (z.includes(k) || k.includes(z));
  });
}

module.exports = {
  SITES,
  findSiteAtCoords,
  findSiteForZoneName,
  loadingZonesForOrigin,
  loadingZoneMatchesOrigin,
  destCityMatchesFence,
  DEST_EQUIV_CLUSTERS,
  isHqCoords,
  isHqZoneName,
  isStaffCampusName,
  isTehranCampusZone,
  isStaffCampusCoords,
  zoneMatchesSite,
  haversineM,
};