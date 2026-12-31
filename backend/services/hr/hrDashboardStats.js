'use strict';

const { parseJalaliDateString, gregorianToJalali, formatJalali } = require('../../utils/jalali');
const { jalaliYmFromIsoDate, leftDateRecordedBeforeHire } = require('./hrExcelImport');

function percentile(sortedNums, p) {
  if (!sortedNums.length) return null;
  const idx = (sortedNums.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedNums[lo];
  return sortedNums[lo] + (sortedNums[hi] - sortedNums[lo]) * (idx - lo);
}

function ageYearsFromBirthShamsi(birthShamsi, asOf = new Date()) {
  const d = parseJalaliDateString(String(birthShamsi || '').trim());
  if (!d) return null;
  let age = asOf.getFullYear() - d.getFullYear();
  const m = asOf.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && asOf.getDate() < d.getDate())) age -= 1;
  return age >= 0 && age < 120 ? age : null;
}

/** مدت همکاری به سال (فعال: تا امروز) */
function tenureYears(hireIso, asOf = new Date(), endIso = null) {
  if (!hireIso) return null;
  const h = new Date(hireIso + 'T12:00:00');
  if (Number.isNaN(h.getTime())) return null;
  const end = endIso ? new Date(endIso + 'T12:00:00') : asOf;
  if (Number.isNaN(end.getTime()) || end < h) return null;
  const years = (end.getTime() - h.getTime()) / (365.25 * 86400000);
  return years >= 0 ? Math.round(years * 10) / 10 : null;
}

function isoToJalaliLabel(iso) {
  if (!iso) return null;
  const d = new Date(iso + 'T12:00:00');
  if (Number.isNaN(d.getTime())) return null;
  return formatJalali(d);
}

function birthYearShamsi(birthShamsi) {
  const m = /^\s*(\d{4})/.exec(String(birthShamsi || ''));
  return m ? parseInt(m[1], 10) : null;
}

function isoLocalFromJalaliString(s) {
  const d = parseJalaliDateString(s);
  if (!d) return null;
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  const day = d.getDate();
  return `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parseJalaliRangeStart(s) {
  return isoLocalFromJalaliString(s);
}

function parseJalaliRangeEnd(s) {
  return isoLocalFromJalaliString(s);
}

function isoToJalaliKey(iso) {
  if (!iso) return null;
  const [y, m, d] = iso.split('-').map((x) => parseInt(x, 10));
  const [jy, jm, jd] = gregorianToJalali(y, m, d);
  return `${jy}/${String(jm).padStart(2, '0')}/${String(jd).padStart(2, '0')}`;
}

/** مقایسه بازه شمسی با تاریخ میلادی ذخیره‌شده — هم‌خوان با فیلتر کاربر */
function inJalaliRangeFromIso(iso, startJalali, endJalali) {
  const jk = isoToJalaliKey(iso);
  if (!jk || !startJalali || !endJalali) return false;
  const norm = (s) =>
    String(s)
      .trim()
      .replace(/-/g, '/')
      .split('/')
      .map((p, i) => (i === 0 ? p : String(parseInt(p, 10)).padStart(2, '0')))
      .join('/');
  const a = norm(jk);
  const lo = norm(startJalali);
  const hi = norm(endJalali);
  return a >= lo && a <= hi;
}

function inIsoRange(iso, startIso, endIso) {
  if (!iso) return false;
  if (startIso && iso < startIso) return false;
  if (endIso && iso > endIso) return false;
  return true;
}

/** segment: driver | administrative — driverGroup: main | light (فقط برای راننده) */
function filterRows(rows, { segment, driverGroup }) {
  if (segment === 'administrative') {
    return rows.filter((r) => r.personnel_kind === 'administrative');
  }
  if (segment === 'driver') {
    let list = rows.filter((r) => r.personnel_kind === 'driver');
    if (driverGroup === 'light') {
      list = list.filter((r) => r.driver_fleet === 'light');
    } else {
      list = list.filter((r) => r.driver_fleet === 'main');
    }
    return list;
  }
  return rows;
}

function buildAgeBuckets(ages) {
  const buckets = [
    { key: 'under30', label: 'زیر ۳۰', min: 0, max: 29, count: 0 },
    { key: '30_39', label: '۳۰–۳۹', min: 30, max: 39, count: 0 },
    { key: '40_49', label: '۴۰–۴۹', min: 40, max: 49, count: 0 },
    { key: '50_59', label: '۵۰–۵۹', min: 50, max: 59, count: 0 },
    { key: '60plus', label: '۶۰+', min: 60, max: 200, count: 0 },
  ];
  for (const a of ages) {
    if (a == null) continue;
    const b = buckets.find((x) => a >= x.min && a <= x.max);
    if (b) b.count += 1;
  }
  const total = ages.filter((a) => a != null).length;
  return buckets.map((b) => ({
    ...b,
    percent: total ? Math.round((b.count / total) * 1000) / 10 : 0,
  }));
}

function countByField(rows, field) {
  const map = new Map();
  for (const r of rows) {
    const k = (r[field] && String(r[field]).trim()) || 'نامشخص';
    map.set(k, (map.get(k) || 0) + 1);
  }
  const total = rows.length;
  return [...map.entries()]
    .map(([name, count]) => ({
      name,
      count,
      percent: total ? Math.round((count / total) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.count - a.count);
}

function monthlyHireExit(rows, rangeStartJalali = null, rangeEndJalali = null) {
  const hireMap = new Map();
  const exitMap = new Map();
  const inMonthlyRange = (iso) => {
    if (!iso) return false;
    if (rangeStartJalali && rangeEndJalali) {
      return inJalaliRangeFromIso(iso, rangeStartJalali, rangeEndJalali);
    }
    return true;
  };
  for (const r of rows) {
    if (inMonthlyRange(r.hire_date)) {
      const hy = jalaliYmFromIsoDate(r.hire_date);
      if (hy) hireMap.set(hy, (hireMap.get(hy) || 0) + 1);
    }
    if (r.left_date && inMonthlyRange(r.left_date)) {
      const ey = jalaliYmFromIsoDate(r.left_date);
      if (ey) exitMap.set(ey, (exitMap.get(ey) || 0) + 1);
    }
  }
  const keys = new Set([...hireMap.keys(), ...exitMap.keys()]);
  const series = [...keys]
    .sort()
    .map((ym) => {
      const [jy, jm] = ym.split('-');
      return {
        ym,
        label: `${jy}/${jm}`,
        hires: hireMap.get(ym) || 0,
        exits: exitMap.get(ym) || 0,
      };
    });
  let maxHire = { count: 0, ym: null, label: null };
  let maxExit = { count: 0, ym: null, label: null };
  for (const p of series) {
    if (p.hires > maxHire.count) maxHire = { count: p.hires, ym: p.ym, label: p.label };
    if (p.exits > maxExit.count) maxExit = { count: p.exits, ym: p.ym, label: p.label };
  }
  return { series, maxHire, maxExit };
}

function computeDashboardStats(allRows, opts = {}) {
  const { segment = 'driver', driverGroup = 'main', rangeStart, rangeEnd } = opts;
  const rows = filterRows(allRows, { segment, driverGroup });
  const activeRows = rows.filter((r) => r.is_active);
  const inactiveRows = rows.filter((r) => !r.is_active);

  const ages = activeRows
    .map((r) => ageYearsFromBirthShamsi(r.birth_date_shamsi))
    .filter((a) => a != null);
  const avgAge =
    ages.length ? Math.round((ages.reduce((s, a) => s + a, 0) / ages.length) * 10) / 10 : null;

  const tenures = activeRows
    .map((r) => tenureYears(r.hire_date))
    .filter((d) => d != null)
    .sort((a, b) => a - b);

  const rangeStartIso = rangeStart ? parseJalaliRangeStart(rangeStart) : null;
  const rangeEndIso = rangeEnd ? parseJalaliRangeEnd(rangeEnd) : null;

  const inRange = (iso, startJ, endJ) =>
    startJ && endJ ? inJalaliRangeFromIso(iso, startJ, endJ) : inIsoRange(iso, rangeStartIso, rangeEndIso);

  const addedInRange = rows.filter((r) => inRange(r.hire_date, rangeStart, rangeEnd)).length;
  /** خروج: Lefting_Date معتبر داخل بازه شمسی — مستقل از تاریخ ورود */
  const removedInRange = rows.filter(
    (r) => r.left_date && inRange(r.left_date, rangeStart, rangeEnd),
  ).length;

  const married = { متاهل: 0, مجرد: 0, other: 0 };
  for (const r of activeRows) {
    const t = String(r.is_married_title || '').trim();
    if (t === 'متاهل') married.متاهل += 1;
    else if (t === 'مجرد') married.مجرد += 1;
    else married.other += 1;
  }
  const marriedTotal = activeRows.length;
  const marriageStats = [
    {
      name: 'متاهل',
      count: married.متاهل,
      percent: marriedTotal ? Math.round((married.متاهل / marriedTotal) * 1000) / 10 : 0,
    },
    {
      name: 'مجرد',
      count: married.مجرد,
      percent: marriedTotal ? Math.round((married.مجرد / marriedTotal) * 1000) / 10 : 0,
    },
  ];
  if (married.other) {
    marriageStats.push({
      name: 'نامشخص',
      count: married.other,
      percent: marriedTotal ? Math.round((married.other / marriedTotal) * 1000) / 10 : 0,
    });
  }

  const { series: monthlySeries, maxHire, maxExit } = monthlyHireExit(rows, rangeStart, rangeEnd);
  const postTitles = countByField(activeRows, 'post_title');

  return {
    segment,
    driverGroup: segment === 'driver' ? driverGroup : null,
    activeCount: activeRows.length,
    /** دیگر تجمیعی نیست؛ همان خروج در بازه (تاریخ ترک کار) */
    inactiveCount: removedInRange,
    inactiveCountLegacy: inactiveRows.length,
    postTitles,
    age: {
      average: avgAge,
      max: ages.length ? Math.max(...ages) : null,
      buckets: buildAgeBuckets(ages),
      withBirthDate: ages.length,
    },
    tenureYears: {
      min: tenures.length ? tenures[0] : null,
      max: tenures.length ? tenures[tenures.length - 1] : null,
      median: percentile(tenures, 0.5),
      p25: percentile(tenures, 0.25),
      p75: percentile(tenures, 0.75),
      sampleSize: tenures.length,
    },
    range: {
      start: rangeStart || null,
      end: rangeEnd || null,
      added: addedInRange,
      removed: removedInRange,
      net: addedInRange - removedInRange,
    },
    marriage: marriageStats,
    education: countByField(activeRows, 'education_degree'),
    monthly: {
      series: monthlySeries,
      peakHire: maxHire,
      peakExit: maxExit,
    },
  };
}

function employeeEventRow(r, kind) {
  const endForTenure = kind === 'exits' && r.left_date ? r.left_date : null;
  const years = tenureYears(r.hire_date, new Date(), endForTenure);
  return {
    employeeCode: r.employee_code,
    fullName: r.full_name || [r.first_name, r.last_name].filter(Boolean).join(' ') || '—',
    firstName: r.first_name,
    lastName: r.last_name,
    departmentTitle: r.department_title,
    postTitle: r.post_title,
    birthYearShamsi: birthYearShamsi(r.birth_date_shamsi),
    hireDateJalali: isoToJalaliLabel(r.hire_date),
    leftDateJalali: leftDateRecordedBeforeHire(r.hire_date, r.left_date)
      ? 'تاریخ خروج اشتباه ثبت شده'
      : isoToJalaliLabel(r.left_date),
    yearsWorked: years,
    isActive: r.is_active,
  };
}

function listMonthEvents(allRows, opts) {
  const { segment, driverGroup, ym, kind } = opts;
  const rows = filterRows(allRows, { segment, driverGroup });
  const wantHires = kind === 'hires';
  const list = rows.filter((r) => {
    const iso = wantHires ? r.hire_date : r.left_date;
    if (!iso) return false;
    const rowYm = jalaliYmFromIsoDate(iso);
    return rowYm === ym;
  });
  return list.map((r) => employeeEventRow(r, wantHires ? 'hires' : 'exits'));
}

function listRangeEvents(allRows, opts) {
  const { segment, driverGroup, rangeStart, rangeEnd, kind } = opts;
  const rows = filterRows(allRows, { segment, driverGroup });

  if (kind === 'active') {
    return rows.filter((r) => r.is_active).map((r) => employeeEventRow(r, 'hires'));
  }
  if (kind === 'inactive' || kind === 'exits') {
    return rows
      .filter((r) => r.left_date && inJalaliRangeFromIso(r.left_date, rangeStart, rangeEnd))
      .map((r) => employeeEventRow(r, 'exits'));
  }
  if (kind === 'hires') {
    return rows
      .filter((r) => r.hire_date && inJalaliRangeFromIso(r.hire_date, rangeStart, rangeEnd))
      .map((r) => employeeEventRow(r, 'hires'));
  }
  return [];
}

function listMonthEventsBoth(allRows, opts) {
  const hires = listMonthEvents(allRows, { ...opts, kind: 'hires' });
  const exits = listMonthEvents(allRows, { ...opts, kind: 'exits' }).filter((p) => p.leftDateJalali);
  return { hires, exits };
}

const AGE_BUCKET_DEFS = [
  { key: 'under30', label: 'زیر ۳۰', min: 0, max: 29 },
  { key: '30_39', label: '۳۰–۳۹', min: 30, max: 39 },
  { key: '40_49', label: '۴۰–۴۹', min: 40, max: 49 },
  { key: '50_59', label: '۵۰–۵۹', min: 50, max: 59 },
  { key: '60plus', label: '۶۰+', min: 60, max: 200 },
];

function listActiveFacet(allRows, opts) {
  const { segment, driverGroup, facet, value } = opts;
  let list = filterRows(allRows, { segment, driverGroup }).filter((r) => r.is_active);

  if (facet === 'marriage') {
    list = list.filter((r) => {
      const t = String(r.is_married_title || '').trim();
      if (value === 'متاهل') return t === 'متاهل';
      if (value === 'مجرد') return t === 'مجرد';
      if (value === 'نامشخص') return t !== 'متاهل' && t !== 'مجرد';
      return false;
    });
  } else if (facet === 'age') {
    const def = AGE_BUCKET_DEFS.find((x) => x.key === value);
    list = list.filter((r) => {
      const age = ageYearsFromBirthShamsi(r.birth_date_shamsi);
      if (!def || age == null) return false;
      return age >= def.min && age <= def.max;
    });
  } else if (facet === 'education') {
    list = list.filter((r) => {
      const k = (r.education_degree && String(r.education_degree).trim()) || 'نامشخص';
      return k === value;
    });
  } else {
    return [];
  }

  return list.map((r) => employeeEventRow(r, 'hires'));
}

module.exports = {
  computeDashboardStats,
  filterRows,
  ageYearsFromBirthShamsi,
  tenureYears,
  listMonthEvents,
  listMonthEventsBoth,
  listActiveFacet,
  listRangeEvents,
  isoToJalaliLabel,
};