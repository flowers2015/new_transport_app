const { lineTypeMatches, normalizeFreightLineTypeKey } = require('./freightEnums');

const LINE_PAIRS = [
  ['Basteni', 'بستنی'],
  ['IceCream', 'بستنی'],
  ['Pasturized', 'پاستوریزه'],
  ['Dairy', 'پاستوریزه'],
  ['Ambient', 'لبنیات-فروتلند'],
];

const ALLOWED_START_STATUSES = [
  'Assigned',
  'InTransit',
  'PendingPersonalAssignment',
  'PendingCompanyAssignment',
  'ChangeRequested',
];

const PLACE_ALIAS_GROUPS = [
  ['شهرلبنیات', 'شهر لبنیات', 'کارخانه شهرلبنیات', 'شهرلبنیات میهن'],
  ['پاندا', 'کارخانه پاندا'],
  ['امین زاده', 'امین‌زاده', 'سردخانه امین زاده', 'سردخانه امین‌زاده'],
  ['گلفام', 'انبار گلفام'],
  ['شهرنوشیدنی', 'شهر نوشیدنی', 'فروتلند', 'شهر نوشیدنی فروتلند'],
  ['کارخانه میهن'],
  ['انبار مرکزی', 'انبار مرکزی میهن'],
];

function linesMatch(warehouseLine, announcementLine) {
  const w = String(warehouseLine || '').trim();
  const a = String(announcementLine || '').trim();
  if (!w || !a) return false;
  if (w === a) return true;
  if (lineTypeMatches(w, a)) return true;
  return LINE_PAIRS.some(
    ([en, fa]) => (w === en && a === fa) || (w === fa && a === en)
  );
}

function cityKey(value) {
  return String(value || '')
    .trim()
    .replace(/\s+/g, '')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/‌/g, '');
}

function isShahrLabaniatPlace(value) {
  const n = cityKey(value);
  return n.includes('شهرلبنیات') || (n.includes('لبنیات') && n.includes('میهن'));
}

function aliasGroupKey(value) {
  const n = cityKey(value);
  if (!n) return '';
  for (const group of PLACE_ALIAS_GROUPS) {
    if (group.some((g) => {
      const k = cityKey(g);
      return k && (n === k || n.includes(k) || k.includes(n));
    })) {
      return cityKey(group[0]);
    }
  }
  return n;
}

function citiesMatch(warehouseCity, originCity) {
  const w = cityKey(warehouseCity);
  const o = cityKey(originCity);
  if (!w || !o) return false;
  if (w === o) return true;
  if (isShahrLabaniatPlace(warehouseCity) && isShahrLabaniatPlace(originCity)) return true;
  const wg = aliasGroupKey(warehouseCity);
  const og = aliasGroupKey(originCity);
  if (wg && og && wg === og) return true;
  return o.includes(w) || w.includes(o);
}

function parseOriginPlaces(originCity, loadingType) {
  const raw = String(originCity || '').trim();
  if (!raw) return [];
  const parts = raw.split(/\s+و\s+/).map((p) => p.trim()).filter(Boolean);
  if (String(loadingType || '') === 'double' && parts.length >= 2) {
    return [parts[0], parts[1]];
  }
  if (parts.length >= 2) return [parts[0], parts[1]];
  return [raw];
}

function isIceCreamAnnouncement(announcement) {
  return normalizeFreightLineTypeKey(announcement && announcement.line_type) === 'IceCream';
}

function isDoubleIceCreamLoading(announcement) {
  if (!isIceCreamAnnouncement(announcement)) return false;
  const places = parseOriginPlaces(
    announcement.origin_city,
    announcement.loading_type
  );
  return places.length >= 2 || String(announcement.loading_type || '') === 'double';
}

function warehouseMatchesPlace(warehouse, place) {
  return (
    citiesMatch(warehouse && warehouse.city, place) ||
    citiesMatch(warehouse && warehouse.name, place)
  );
}

function warehouseMatchesAnnouncement(warehouse, announcement) {
  if (!linesMatch(warehouse && warehouse.line_type, announcement && announcement.line_type)) {
    return false;
  }
  const places = parseOriginPlaces(
    announcement && announcement.origin_city,
    announcement && announcement.loading_type
  );
  if (!places.length) return false;
  return places.some((place) => warehouseMatchesPlace(warehouse, place));
}

function keeperPlaceIndexes(warehouses, announcement) {
  const places = parseOriginPlaces(
    announcement && announcement.origin_city,
    announcement && announcement.loading_type
  );
  const indexes = [];
  places.forEach((place, idx) => {
    if ((warehouses || []).some((w) => linesMatch(w.line_type, announcement.line_type) && warehouseMatchesPlace(w, place))) {
      indexes.push(idx + 1);
    }
  });
  return indexes;
}

function loadingStatusOf(row) {
  return row && row.loading_status ? String(row.loading_status) : '';
}

function slotStatusOf(row, slot) {
  if (slot === 2) return row && row.loading_status_2 ? String(row.loading_status_2) : '';
  return loadingStatusOf(row);
}

function tehranDateKey(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function isIceCreamOpenLoading(row, now = new Date()) {
  if (!row || !isIceCreamAnnouncement(row)) return false;
  const status = String(row.status || '');
  if (status !== 'Finalized' && status !== 'نهایی شده') return false;
  if (!row.assigned_driver_id && !row.assignedDriverId) return false;
  if (!row.assigned_vehicle_id && !row.assignedVehicleId) return false;
  const finalizedAt = row.assignment_finalized_at || row.assignmentFinalizedAt;
  if (!finalizedAt || tehranDateKey(finalizedAt) !== tehranDateKey(now)) return false;
  if (isDoubleIceCreamLoading(row)) {
    return slotStatusOf(row, 1) !== 'completed' || slotStatusOf(row, 2) !== 'completed';
  }
  return slotStatusOf(row, 1) !== 'completed';
}

function canStart(row, slot = 1) {
  if (!row) return false;
  if (!ALLOWED_START_STATUSES.includes(row.status) && !isIceCreamOpenLoading(row)) return false;
  if (!row.assigned_driver_id && !row.assignedDriverId) return false;
  const st = slotStatusOf(row, slot);
  return !st || st === 'not_started';
}

function canEnd(row, slot = 1) {
  return slotStatusOf(row, slot) === 'in_progress';
}

function canCancelStart(row, slot = 1) {
  return slotStatusOf(row, slot) === 'in_progress';
}

function canReopen(row, slot = 1) {
  return slotStatusOf(row, slot) === 'completed';
}

function canReset(row, slot = 1) {
  const st = slotStatusOf(row, slot);
  return st === 'in_progress' || st === 'completed';
}

function displayLoadingStatus(row) {
  if (!isDoubleIceCreamLoading(row)) return loadingStatusOf(row) || null;
  const s1 = slotStatusOf(row, 1);
  const s2 = slotStatusOf(row, 2);
  if (s1 === 'completed' && s2 === 'completed') return 'completed';
  if (s1 === 'in_progress' || s2 === 'in_progress' || s1 === 'completed' || s2 === 'completed') {
    return 'in_progress';
  }
  return null;
}

function isWarehouseKeeperRole(role) {
  return String(role || '').toLowerCase() === 'warehouse_keeper';
}

module.exports = {
  LINE_PAIRS,
  ALLOWED_START_STATUSES,
  linesMatch,
  citiesMatch,
  parseOriginPlaces,
  isIceCreamAnnouncement,
  isDoubleIceCreamLoading,
  warehouseMatchesAnnouncement,
  keeperPlaceIndexes,
  canStart,
  isIceCreamOpenLoading,
  canEnd,
  canCancelStart,
  canReopen,
  canReset,
  displayLoadingStatus,
  slotStatusOf,
  isWarehouseKeeperRole,
};
