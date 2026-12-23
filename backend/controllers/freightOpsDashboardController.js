const pool = require('../db');
const jalaliUtils = require('../utils/jalali');

const LINE_DEFS = [
  { key: 'IceCream', label: 'بستنی', unit: 'carton', unitLabel: 'کارتن' },
  { key: 'Dairy', label: 'پاستوریزه', unit: 'ton', unitLabel: 'تن' },
  { key: 'Ambient', label: 'لبنیات-فروتلند', unit: 'ton', unitLabel: 'تن' },
];

const CITY_NORM = (col) =>
  `REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(${col}, ''), 'ي', 'ی'), 'ك', 'ک'), '‌', ''), ' ', '')`;

function normalizeLineKey(raw) {
  const t = String(raw || '').trim();
  if (!t) return null;
  if (t === 'IceCream' || t.includes('بستنی')) return 'IceCream';
  if (t === 'Dairy' || t.includes('پاستوریزه')) return 'Dairy';
  if (t === 'Ambient' || t.includes('فروتلند') || t.includes('لبنیات')) return 'Ambient';
  return null;
}

function isPersonal(type) {
  const t = String(type || '').toLowerCase();
  return t === 'personal' || t.includes('شخص');
}

function toTons(rawKg) {
  const n = Number(rawKg) || 0;
  if (n <= 0) return 0;
  return n >= 100 ? n / 1000 : n;
}

function vehicleCategory(raw) {
  const t = String(raw || '')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .trim();
  if (!t) return 'نامشخص';
  if (t.includes('ده چرخ') || t.includes('ده‌چرخ')) return 'ده‌چرخ';
  if (t.includes('مینی') && (t.includes('تک') || t.includes('tak'))) return 'مینی تک';
  if (t.includes('مینی')) return 'مینی تریلی';
  if (t.includes('جفت')) return 'جفت';
  if (t === 'تک' || t.includes('تک ') || t.startsWith('تک') || t.endsWith(' تک')) return 'تک';
  if (t.includes('تریلی') || t.includes('تریلر')) return 'تریلی';
  if (t.includes('کشنده')) return 'کشنده';
  return t;
}

/** گروه نمایشی داشبورد: کشنده + مینی‌تریلی + تریلی */
function parseDestinationsJson(raw) {
  if (!raw) return [];
  const arr = Array.isArray(raw) ? raw : [];
  return arr.map((d) => ({
    city: d.city || '',
    representativeName: d.representative_name || d.representativeName || '',
    representativeType: d.representative_type || d.representativeType || null,
    lisCode: d.lis_code || d.lisCode || '',
    brandType: d.brand_type || d.brandType || '',
    deliveryDate: d.delivery_date || d.deliveryDate || '',
    unloadTime: d.unload_time || d.unloadTime || '',
    tonnage: d.tonnage,
  }));
}

function mergeVehicleCatGroup(cat) {
  const t = String(cat || '').trim();
  if (!t || t === 'نامشخص') return 'نامشخص';
  if (t.includes('مینی تک')) return 'مینی تک';
  if (t.includes('کشنده') || t.includes('مینی تریلی') || t === 'تریلی' || t.includes('تریلی')) return 'تریلی';
  return t;
}

function quartiles(values) {
  const a = values.filter((n) => Number.isFinite(n) && n > 0).sort((x, y) => x - y);
  if (!a.length) return null;
  const at = (p) => {
    const i = (a.length - 1) * p;
    const lo = Math.floor(i);
    const hi = Math.ceil(i);
    return lo === hi ? a[lo] : a[lo] + (a[hi] - a[lo]) * (i - lo);
  };
  return {
    min: Math.round(a[0]),
    q1: Math.round(at(0.25)),
    median: Math.round(at(0.5)),
    q3: Math.round(at(0.75)),
    max: Math.round(a[a.length - 1]),
    n: a.length,
  };
}

function parseRange(query) {
  const { startYear, startMonth, startDay, endYear, endMonth, endDay } = query || {};
  if (!startYear || !startMonth || !startDay || !endYear || !endMonth || !endDay) {
    return { error: 'تمام پارامترهای تاریخ الزامی است.' };
  }
  const [sy, sm, sd] = jalaliUtils.jalaliToGregorian(
    parseInt(startYear, 10),
    parseInt(startMonth, 10),
    parseInt(startDay, 10)
  );
  const [ey, em, ed] = jalaliUtils.jalaliToGregorian(
    parseInt(endYear, 10),
    parseInt(endMonth, 10),
    parseInt(endDay, 10)
  );
  const startDate = new Date(sy, sm - 1, sd, 0, 0, 0, 0);
  const endDate = new Date(ey, em - 1, ed, 23, 59, 59, 999);
  return {
    startDate,
    endDate,
    startJalali: `${startYear}/${String(startMonth).padStart(2, '0')}/${String(startDay).padStart(2, '0')}`,
    endJalali: `${endYear}/${String(endMonth).padStart(2, '0')}/${String(endDay).padStart(2, '0')}`,
  };
}

function responseBucket(days) {
  if (days <= 0) return 'onTime';
  if (days === 1) return 'd1';
  if (days === 2) return 'd2';
  if (days === 3) return 'd3';
  if (days === 4) return 'd4';
  return 'd5p';
}

function emptyBuckets() {
  return { onTime: 0, d1: 0, d2: 0, d3: 0, d4: 0, d5p: 0 };
}

function findExtremes(items, valueFn) {
  let minI = null;
  let maxI = null;
  for (const it of items) {
    const v = valueFn(it);
    if (!Number.isFinite(v) || v <= 0) continue;
    if (!minI || v < valueFn(minI)) minI = it;
    if (!maxI || v > valueFn(maxI)) maxI = it;
  }
  const pack = (it) =>
    it
      ? {
          code: it.code,
          loadingDate: it.loadingDate,
          city: it.lastCity,
          province: it.province,
          units: it.units,
          unitLabel: it.unitLabel,
          value: Math.round(valueFn(it)),
          bill: it.bill,
          freight: Math.round(it.freight || 0),
          vehicleType: it.vehicleType,
          vehicleCat: it.vehicleCat,
          lineLabel: it.lineLabel,
          kind: it.personal ? 'شخصی' : 'شرکتی',
        }
      : null;
  return { min: pack(minI), max: pack(maxI) };
}

function modeOf(nums) {
  if (!nums.length) return null;
  const map = new Map();
  for (const n of nums) {
    const k = Math.round(n);
    map.set(k, (map.get(k) || 0) + 1);
  }
  let best = null;
  let c = 0;
  for (const [k, v] of map) {
    if (v > c) {
      best = k;
      c = v;
    }
  }
  return best;
}

function rangeFromPeriodDates(startJalali, endJalali) {
  const [sy, sm, sd] = String(startJalali || '').replace(/-/g, '/').split('/');
  const [ey, em, ed] = String(endJalali || '').replace(/-/g, '/').split('/');
  return parseRange({
    startYear: sy,
    startMonth: sm,
    startDay: sd,
    endYear: ey,
    endMonth: em,
    endDay: ed,
  });
}

function isPersonalAssignment(type) {
  const t = String(type || '').toLowerCase();
  return t === 'personal' || t.includes('شخص');
}

async function fetchAnnouncementRows(client, startDate, endDate, archivePeriodId) {
  const params = [startDate.toISOString(), endDate.toISOString()];
  let dateSql = `AND assign.assigned_at >= $1 AND assign.assigned_at <= $2`;
  if (archivePeriodId) {
    params.push(archivePeriodId);
    dateSql = `
        AND (
          (
            assign.assigned_at >= $1 AND assign.assigned_at <= $2
            AND (
              LOWER(COALESCE(fa.assignment_type, '')) LIKE '%شخص%'
              OR LOWER(COALESCE(fa.assignment_type, '')) = 'personal'
            )
          )
          OR EXISTS (
            SELECT 1 FROM driver_calculations dc
            WHERE dc.announcement_id = fa.id AND dc.period_id = $3
          )
        )`;
  }
  const q = await client.query(
    `
      SELECT
        fa.id,
        fa.announcement_code AS code,
        fa.line_type,
        fa.assignment_type,
        COALESCE(
          NULLIF(TRIM(v.current_vehicle_type), ''),
          NULLIF(TRIM(fa.vehicle_type), ''),
          'نامشخص'
        ) AS vehicle_type,
        COALESCE(fa.total_freight_cost, 0)::float AS total_freight,
        ${
          archivePeriodId
            ? `fin.total_cost::float AS archive_cost, fin.tour_cost::float AS archive_commission,`
            : `NULL::float AS archive_cost, NULL::float AS archive_commission,`
        }
        COALESCE(fa.carton_count, 0)::float AS carton_count,
        COALESCE(fa.cargo_value, 0)::float AS cargo_value,
        CAST(fa.loading_date AS TEXT) AS loading_date,
        fa.bill_of_lading_number AS bill,
        fa.assignment_finalized_at,
        assign.assigned_at,
        last_dest.city AS last_city,
        COALESCE(last_dest.tonnage, 0)::float AS last_tonnage,
        dr.province,
        COALESCE(dr.round_trip_km, 0)::float AS round_trip_km,
        NULLIF(TRIM(fa.origin_city), '') AS origin_city,
        NULLIF(TRIM(fa.representative_name), '') AS representative_name,
        fa.representative_type,
        dest_agg.dest_cities,
        dest_json.destinations_json,
        dispatch_first.city AS dispatch_dest_city
      FROM freight_announcements fa
      LEFT JOIN vehicles v ON v.id = fa.assigned_vehicle_id
      ${
        archivePeriodId
          ? `LEFT JOIN LATERAL (
        SELECT dc.total_cost, dc.tour_cost
        FROM driver_calculations dc
        WHERE dc.announcement_id = fa.id AND dc.period_id = $3
        ORDER BY dc.updated_at DESC NULLS LAST
        LIMIT 1
      ) fin ON TRUE`
          : ''
      }
      INNER JOIN LATERAL (
        SELECT MIN(src.ts) AS assigned_at
        FROM (
          SELECT da.created_at AS ts
          FROM dispatch_assignments da
          WHERE da.freight_announcement_id = fa.id
            AND (da.is_cancelled IS NULL OR da.is_cancelled = FALSE)
          UNION ALL
          SELECT fah.created_at
          FROM freight_announcement_history fah
          WHERE fah.freight_announcement_id = fa.id
            AND fah.action IN ('ASSIGNED', 'REASSIGNED', 'ASSIGNED_STAGE1', 'ASSIGNED_STAGE2')
        ) src
      ) assign ON assign.assigned_at IS NOT NULL
      LEFT JOIN LATERAL (
        SELECT fd.city, fd.tonnage
        FROM freight_destinations fd
        WHERE fd.freight_announcement_id = fa.id
        ORDER BY COALESCE(fd.sort_order, 999999) DESC, fd.created_at DESC NULLS LAST
        LIMIT 1
      ) last_dest ON TRUE
      LEFT JOIN LATERAL (
        SELECT dr.province, dr.round_trip_km
        FROM dispatch_routes dr
        WHERE dr.is_active IS TRUE
          AND ${CITY_NORM('dr.city')} = ${CITY_NORM('last_dest.city')}
        ORDER BY COALESCE(dr.round_trip_km, 0) DESC NULLS LAST
        LIMIT 1
      ) dr ON TRUE
      LEFT JOIN LATERAL (
        SELECT STRING_AGG(DISTINCT TRIM(fd.city), '، ') AS dest_cities
        FROM freight_destinations fd
        WHERE fd.freight_announcement_id = fa.id
          AND TRIM(COALESCE(fd.city, '')) <> ''
      ) dest_agg ON TRUE
      LEFT JOIN LATERAL (
        SELECT COALESCE(
          json_agg(
            json_build_object(
              'city', NULLIF(TRIM(fd.city), ''),
              'representative_name', NULLIF(TRIM(fd.representative_name), ''),
              'representative_type', fd.representative_type,
              'lis_code', NULLIF(TRIM(fd.lis_code), ''),
              'brand_type', NULLIF(TRIM(fd.brand_type::text), ''),
              'delivery_date', NULLIF(TRIM(fd.delivery_date), ''),
              'unload_time', NULLIF(TRIM(COALESCE(fd.unload_time, fd.platform_arrival_time)::text), ''),
              'tonnage', fd.tonnage
            )
            ORDER BY COALESCE(fd.sort_order, 999999), fd.created_at ASC
          ),
          '[]'::json
        ) AS destinations_json
        FROM freight_destinations fd
        WHERE fd.freight_announcement_id = fa.id
      ) dest_json ON TRUE
      LEFT JOIN LATERAL (
        SELECT TRIM(fd.city) AS city
        FROM dispatch_assignments da
        INNER JOIN freight_destinations fd ON fd.id = da.freight_destination_id
        WHERE da.freight_announcement_id = fa.id
          AND (da.is_cancelled IS NULL OR da.is_cancelled = FALSE)
        ORDER BY da.created_at ASC
        LIMIT 1
      ) dispatch_first ON TRUE
      WHERE fa.status = 'Finalized'
        AND fa.assignment_finalized_at IS NOT NULL
        AND COALESCE(fa.finance_disposition, '') <> 'rejected'
        AND fa.assignment_type IS NOT NULL
        ${dateSql}
    `,
    params
  );
  return q.rows;
}

async function getFreightOpsDashboard(req, res) {
  try {
    let range = parseRange(req.query);
    let archivePeriodId = null;
    let periodMeta = null;
    if (req.query.periodId) {
      const { rows: per } = await pool.query(
        `SELECT id, period_name, start_date, end_date, status FROM financial_periods WHERE id = $1`,
        [req.query.periodId]
      );
      if (!per[0]) return res.status(404).json({ message: 'دوره مالی پیدا نشد' });
      periodMeta = per[0];
      range = rangeFromPeriodDates(per[0].start_date, per[0].end_date);
      if (range.error) return res.status(400).json({ message: range.error });
      if (per[0].status === 'closed' || per[0].status === 'archived') {
        archivePeriodId = per[0].id;
      }
    } else if (!range.error) {
      const { rows: per } = await pool.query(
        `SELECT id, period_name, start_date, end_date, status
         FROM financial_periods
         WHERE REPLACE(start_date, '-', '/') = $1
           AND REPLACE(end_date, '-', '/') = $2
         LIMIT 1`,
        [range.startJalali, range.endJalali]
      );
      if (per[0]) {
        periodMeta = per[0];
        if (per[0].status === 'closed' || per[0].status === 'archived') {
          archivePeriodId = per[0].id;
        }
      }
    }
    if (range.error) return res.status(400).json({ message: range.error });
    const { startDate, endDate, startJalali, endJalali } = range;

    const client = await pool.connect();
    let rows;
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL statement_timeout = '60000'`);
      rows = await fetchAnnouncementRows(client, startDate, endDate, archivePeriodId);
      await client.query('COMMIT');
    } catch (e) {
      try {
        await client.query('ROLLBACK');
      } catch {
        /* ignore */
      }
      throw e;
    } finally {
      client.release();
    }

    const tours = rows.map((r) => {
      const lineKey = normalizeLineKey(r.line_type);
      const def = LINE_DEFS.find((d) => d.key === lineKey);
      const loading = String(r.loading_date || '')
        .split('T')[0]
        .replace(/-/g, '/');
      const assignedJalali = r.assigned_at ? jalaliUtils.timestampToJalaliDate(r.assigned_at) : null;
      let days = null;
      if (loading && assignedJalali) {
        days = jalaliUtils.daysDifferenceJalali(loading, assignedJalali);
        if (days != null && days < 0) days = 0;
      }
      const personal = isPersonal(r.assignment_type);
      const oneWayKm = (Number(r.round_trip_km) || 0) / 2;
      const carton = Number(r.carton_count) || 0;
      const ton = toTons(r.last_tonnage);
      let freight = Number(r.total_freight) || 0;
      if (!personal && archivePeriodId) {
        const paid = Math.max(0, (Number(r.archive_cost) || 0) - (Number(r.archive_commission) || 0));
        if (paid > 0) freight = paid;
      }
      const units = def?.unit === 'carton' ? carton : ton;
      const unitFare = units > 0 ? freight / units : null;
      const tkm = def?.unit === 'carton' ? carton * oneWayKm : ton * oneWayKm;
      const rialPerWork = tkm > 0 ? freight / tkm : null;
      return {
        id: r.id,
        code: r.code,
        bill: r.bill,
        lineKey,
        lineLabel: def?.label || r.line_type,
        unit: def?.unit || 'ton',
        unitLabel: def?.unitLabel || 'تن',
        personal,
        vehicleType: r.vehicle_type || 'نامشخص',
        vehicleCat: vehicleCategory(r.vehicle_type),
        lastCity: String(r.last_city || '').trim() || 'نامشخص',
        province: String(r.province || '').trim() || 'نامشخص',
        originCity: String(r.origin_city || '').trim() || 'نامشخص',
        destinationCities: String(r.dest_cities || '').trim() || '',
        representativeName: String(r.representative_name || '').trim() || '',
        representativeType: r.representative_type || null,
        destinations: parseDestinationsJson(r.destinations_json),
        dispatchDestCity: String(r.dispatch_dest_city || '').trim() || '',
        loadingDate: loading,
        freight,
        cargoValue: Number(r.cargo_value) || 0,
        units,
        unitFare,
        oneWayKm,
        tkm,
        rialPerWork,
        days,
      };
    });

    const dispatchLines = LINE_DEFS.map((def) => {
      const list = tours.filter((t) => t.lineKey === def.key);
      const personalCount = list.filter((t) => t.personal).length;
      const companyCount = list.length - personalCount;
      const personalFreightSum = list.filter((t) => t.personal).reduce((s, t) => s + t.freight, 0);
      const total = list.length;
      const buckets = emptyBuckets();
      for (const t of list) {
        if (t.days == null) continue;
        buckets[responseBucket(t.days)] += 1;
      }
      return {
        lineKey: def.key,
        lineLabel: def.label,
        unit: def.unit,
        unitLabel: def.unitLabel,
        totalAssignments: total,
        personalCount,
        companyCount,
        personalToTotalPercent: total ? Math.round((personalCount / total) * 1000) / 10 : 0,
        personalFreightSum: Math.round(personalFreightSum),
        response: buckets,
        share: {
          company: companyCount,
          personal: personalCount,
        },
      };
    });

    const unitStats = LINE_DEFS.map((def) => {
      const list = tours.filter((t) => t.lineKey === def.key && t.unitFare);
      const q = quartiles(list.map((t) => t.unitFare));
      return {
        lineKey: def.key,
        lineLabel: def.label,
        unitLabel: def.unitLabel,
        stats: q,
        extremes: findExtremes(list, (t) => t.unitFare),
      };
    });

    function workStats(unit, grain) {
      const list = tours.filter((t) => t.unit === unit && t.rialPerWork && t.tkm > 0);
      const by = new Map();
      for (const t of list) {
        const key = grain === 'province' ? t.province : t.lastCity;
        if (!by.has(key)) by.set(key, { freight: 0, tkm: 0, sample: t });
        const b = by.get(key);
        b.freight += t.freight;
        b.tkm += t.tkm;
        if ((t.rialPerWork || 0) < (b.sample.rialPerWork || Infinity)) b.sample = t;
      }
      const rowsGrain = [...by.entries()].map(([name, b]) => ({
        name,
        rate: b.tkm > 0 ? b.freight / b.tkm : null,
        sample: b.sample,
        tkm: b.tkm,
        freight: b.freight,
      }));
      const q = quartiles(rowsGrain.map((r) => r.rate).filter(Boolean));
      const sorted = rowsGrain.filter((r) => r.rate).sort((a, b) => a.rate - b.rate);
      const packPlace = (row) => {
        if (!row) return null;
        const base = findExtremes([row.sample], (t) => t.rialPerWork);
        const packed = base.min || {};
        return {
          ...packed,
          city: grain === 'city' ? row.name : packed.city,
          province: grain === 'province' ? row.name : packed.province,
          value: Math.round(row.rate),
          freight: Math.round(row.freight),
          units: Math.round(row.tkm),
          unitLabel: unit === 'carton' ? 'کارتن‌کیلومتر' : 'تن‌کیلومتر',
        };
      };
      return {
        stats: q,
        minName: sorted[0]?.name || null,
        maxName: sorted[sorted.length - 1]?.name || null,
        extremes: { min: packPlace(sorted[0]), max: packPlace(sorted[sorted.length - 1]) },
      };
    }

    const workKm = {
      tonProvince: workStats('ton', 'province'),
      tonCity: workStats('ton', 'city'),
      cartonProvince: workStats('carton', 'province'),
      cartonCity: workStats('carton', 'city'),
    };

    const mix = dispatchLines.map((l) => ({
      lineKey: l.lineKey,
      lineLabel: l.lineLabel,
      companyCount: l.companyCount,
      personalCount: l.personalCount,
      companyPercent: l.totalAssignments ? Math.round((l.companyCount / l.totalAssignments) * 1000) / 10 : 0,
      personalPercent: l.personalToTotalPercent,
      total: l.totalAssignments,
    }));

    const catMap = new Map();
    for (const t of tours) {
      if (!t.lineKey) continue;
      const k = `${t.vehicleCat}::${t.lineKey}`;
      if (!catMap.has(k)) catMap.set(k, { tours: [] });
      catMap.get(k).tours.push(t);
    }
    const vehicleCats = [];
    for (const [k, b] of catMap) {
      const [vehicleCat, lineKey] = k.split('::');
      const def = LINE_DEFS.find((d) => d.key === lineKey);
      const fares = b.tours.map((t) => t.freight).filter((n) => n > 0);
      const q = quartiles(fares);
      vehicleCats.push({
        vehicleCat,
        lineKey,
        lineLabel: def?.label || lineKey,
        unitLabel: def?.unitLabel,
        stats: q ? { ...q, n: b.tours.length } : { min: null, median: null, max: null, n: b.tours.length },
        extremes: findExtremes(b.tours, (t) => t.freight),
      });
    }
    vehicleCats.sort((a, b) => a.vehicleCat.localeCompare(b.vehicleCat, 'fa') || a.lineLabel.localeCompare(b.lineLabel, 'fa'));

    function countLast(grain, fleet) {
      const map = new Map();
      for (const t of tours) {
        if (fleet === 'company' && t.personal) continue;
        if (fleet === 'personal' && !t.personal) continue;
        const name = grain === 'province' ? t.province : t.lastCity;
        map.set(name, (map.get(name) || 0) + 1);
      }
      return [...map.entries()]
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count);
    }

    function sumWork(unit, grain, fleet) {
      const map = new Map();
      for (const t of tours) {
        if (t.unit !== unit || !t.tkm) continue;
        if (fleet === 'company' && t.personal) continue;
        if (fleet === 'personal' && !t.personal) continue;
        const name = grain === 'province' ? t.province : t.lastCity;
        map.set(name, (map.get(name) || 0) + t.tkm);
      }
      return [...map.entries()]
        .map(([name, value]) => ({ name, value: Math.round(value) }))
        .sort((a, b) => b.value - a.value);
    }

    function unitFareBars(lineKey) {
      const map = new Map();
      for (const t of tours) {
        if (t.lineKey !== lineKey || !t.unitFare) continue;
        const k = t.lastCity;
        if (!map.has(k)) map.set(k, []);
        map.get(k).push(t.unitFare);
      }
      return [...map.entries()]
        .map(([name, vals]) => ({
          name,
          value: Math.round(vals.reduce((s, v) => s + v, 0) / vals.length),
          n: vals.length,
        }))
        .sort((a, b) => b.value - a.value);
    }

    const charts = {
      vehiclesProvince: {
        all: countLast('province', 'all'),
        company: countLast('province', 'company'),
        personal: countLast('province', 'personal'),
      },
      vehiclesCity: {
        all: countLast('city', 'all'),
        company: countLast('city', 'company'),
        personal: countLast('city', 'personal'),
      },
      dairyTonByCity: unitFareBars('Dairy'),
      ambientTonByCity: unitFareBars('Ambient'),
      iceCartonByCity: unitFareBars('IceCream'),
      tonKmProvince: {
        all: sumWork('ton', 'province', 'all'),
        company: sumWork('ton', 'province', 'company'),
        personal: sumWork('ton', 'province', 'personal'),
      },
      tonKmCity: {
        all: sumWork('ton', 'city', 'all'),
        company: sumWork('ton', 'city', 'company'),
        personal: sumWork('ton', 'city', 'personal'),
      },
      cartonKmProvince: {
        all: sumWork('carton', 'province', 'all'),
        company: sumWork('carton', 'province', 'company'),
        personal: sumWork('carton', 'province', 'personal'),
      },
      cartonKmCity: {
        all: sumWork('carton', 'city', 'all'),
        company: sumWork('carton', 'city', 'company'),
        personal: sumWork('carton', 'city', 'personal'),
      },
    };

    const detailMap = new Map();
    for (const t of tours) {
      if (!t.lineKey) continue;
      const k = `${t.lineKey}::${t.vehicleType}::${t.province}::${t.lastCity}`;
      if (!detailMap.has(k)) {
        detailMap.set(k, {
          lineKey: t.lineKey,
          lineLabel: t.lineLabel,
          vehicleType: t.vehicleType,
          province: t.province,
          lastCity: t.lastCity,
          unitLabel: t.unitLabel,
          fares: [],
          unitFares: [],
          units: 0,
          freight: 0,
          cargo: 0,
          trips: 0,
        });
      }
      const d = detailMap.get(k);
      d.trips += 1;
      d.units += t.units || 0;
      d.freight += t.freight;
      d.cargo += t.cargoValue;
      d.fares.push(t.freight);
      if (t.unitFare) d.unitFares.push(t.unitFare);
    }
    const details = [...detailMap.values()].map((d) => {
      const meanTotal = d.fares.length ? d.fares.reduce((s, v) => s + v, 0) / d.fares.length : null;
      const unitFare = d.units > 0 ? d.freight / d.units : null;
      return {
        lineKey: d.lineKey,
        lineLabel: d.lineLabel,
        vehicleType: d.vehicleType,
        province: d.province,
        lastCity: d.lastCity,
        unitLabel: d.unitLabel,
        units: Math.round(d.units * 100) / 100,
        modeFare: modeOf(d.fares),
        meanFare: meanTotal != null ? Math.round(meanTotal) : null,
        unitFare: unitFare != null ? Math.round(unitFare) : null,
        fareToValuePct: d.cargo > 0 ? Math.round((d.freight / d.cargo) * 1000) / 10 : null,
        totalFreight: Math.round(d.freight),
        trips: d.trips,
      };
    });

    const totals = dispatchLines.reduce(
      (a, l) => {
        a.totalAssignments += l.totalAssignments;
        a.personalCount += l.personalCount;
        a.companyCount += l.companyCount;
        a.personalFreightSum += l.personalFreightSum;
        return a;
      },
      { totalAssignments: 0, personalCount: 0, companyCount: 0, personalFreightSum: 0 }
    );
    totals.personalToTotalPercent = totals.totalAssignments
      ? Math.round((totals.personalCount / totals.totalAssignments) * 1000) / 10
      : 0;

    const mapAgg = new Map();
    for (const t of tours) {
      if (!t.lineKey) continue;
      const k = `${t.province}::${t.lastCity}::${t.lineKey}::${t.vehicleCat}::${t.personal ? 'personal' : 'company'}`;
      if (!mapAgg.has(k)) {
        mapAgg.set(k, {
          province: t.province,
          city: t.lastCity,
          lineKey: t.lineKey,
          lineLabel: t.lineLabel,
          vehicleCat: t.vehicleCat,
          kind: t.personal ? 'personal' : 'company',
          count: 0,
        });
      }
      mapAgg.get(k).count += 1;
    }

    const loadingOriginMap = new Map();
    for (const t of tours) {
      if (!t.lineKey) continue;
      const origin = t.originCity || 'نامشخص';
      const cat = mergeVehicleCatGroup(t.vehicleCat);
      const rowKey = `${origin}::${cat}`;
      if (!loadingOriginMap.has(rowKey)) {
        loadingOriginMap.set(rowKey, { origin, vehicleCat: cat, count: 0 });
      }
      loadingOriginMap.get(rowKey).count += 1;
    }
    const loadingByOrigin = new Map();
    for (const row of loadingOriginMap.values()) {
      if (!loadingByOrigin.has(row.origin)) {
        loadingByOrigin.set(row.origin, { origin: row.origin, total: 0, byCat: [] });
      }
      const bucket = loadingByOrigin.get(row.origin);
      bucket.total += row.count;
      bucket.byCat.push({ vehicleCat: row.vehicleCat, count: row.count });
    }
    const loadingOrigins = [...loadingByOrigin.values()]
      .map((o) => {
        const byCat = o.byCat
          .map((c) => ({
            vehicleCat: c.vehicleCat,
            count: c.count,
            percent: o.total ? Math.round((c.count / o.total) * 1000) / 10 : 0,
          }))
          .sort((a, b) => b.count - a.count);
        return { origin: o.origin, total: o.total, byCat };
      })
      .sort((a, b) => b.total - a.total);

    const drillRows = tours
      .filter((t) => t.lineKey)
      .map((t) => {
        const firstDestCity =
          (t.destinations && t.destinations.find((d) => String(d.city || '').trim())?.city) ||
          t.lastCity ||
          '';
        const sortCity = String(firstDestCity || t.lastCity || '').trim() || 'نامشخص';
        return {
          lineKey: t.lineKey,
          lineLabel: t.lineLabel,
          loadingDate: t.loadingDate,
          originCity: t.originCity,
          vehicleCat: mergeVehicleCatGroup(t.vehicleCat),
          representativeName: t.representativeName,
          representativeType: t.representativeType,
          destinations: t.destinations,
          sortCity,
          personal: t.personal,
        };
      });

    res.json({
      fromJalali: startJalali,
      toJalali: endJalali,
      basis: 'assigned_at',
      gate: 'assignment_finalized_at',
      companySource: archivePeriodId ? 'archive' : 'live',
      period: periodMeta
        ? {
            id: periodMeta.id,
            periodName: periodMeta.period_name,
            status: periodMeta.status,
            startDate: periodMeta.start_date,
            endDate: periodMeta.end_date,
          }
        : null,
      dispatchLines,
      totals,
      unitStats,
      workKm,
      mix,
      vehicleCats,
      charts,
      mapPoints: [...mapAgg.values()],
      loadingOrigins,
      drillRows,
      details,
      tourCount: tours.length,
    });
  } catch (error) {
    console.error('❌ [FreightOpsDashboard]', error);
    res.status(500).json({ message: 'خطا در دریافت داشبورد تخصیص و کرایه', error: error.message });
  }
}

/** دوره‌های داشبورد عملیات از شهریور ۱۴۰۴ به بعد (۲۶–۲۵) */
const OPS_PERIODS_FROM_JALALI = '1404/06/26';

async function listOpsPeriods(req, res) {
  try {
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 200));
    const { rows } = await pool.query(
      `SELECT id, period_name, start_date, end_date, status, closed_at
       FROM financial_periods
       WHERE start_date >= $3
       ORDER BY start_date DESC
       OFFSET $1 LIMIT $2`,
      [offset, limit, OPS_PERIODS_FROM_JALALI]
    );
    const { rows: cnt } = await pool.query(
      `SELECT COUNT(*)::int AS n FROM financial_periods WHERE start_date >= $1`,
      [OPS_PERIODS_FROM_JALALI]
    );
    res.json({
      total: cnt[0]?.n || 0,
      offset,
      limit,
      periods: rows.map((p) => ({
        id: p.id,
        periodName: p.period_name,
        startDate: p.start_date,
        endDate: p.end_date,
        status: p.status,
        closedAt: p.closed_at,
        isOpen: p.status === 'open',
      })),
    });
  } catch (error) {
    console.error('❌ [FreightOpsDashboard periods]', error);
    res.status(500).json({ message: 'خطا در دریافت دوره‌ها' });
  }
}

async function compareOpsPeriods(req, res) {
  try {
    const ids = String(req.query.ids || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 12);
    if (!ids.length) return res.status(400).json({ message: 'حداقل یک دوره انتخاب کنید' });
    const { rows: periods } = await pool.query(
      `SELECT id, period_name, start_date, end_date, status
       FROM financial_periods WHERE id = ANY($1::varchar[])
       ORDER BY start_date ASC`,
      [ids]
    );
    const client = await pool.connect();
    const items = [];
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL statement_timeout = '120000'`);
      for (const p of periods) {
        const range = rangeFromPeriodDates(p.start_date, p.end_date);
        if (range.error) continue;
        const archivePeriodId = p.status === 'closed' || p.status === 'archived' ? p.id : null;
        const rows = await fetchAnnouncementRows(client, range.startDate, range.endDate, archivePeriodId);
        const tours = rows.map((r) => ({
          lineKey: normalizeLineKey(r.line_type),
          personal: isPersonal(r.assignment_type),
          freight: Number(r.total_freight) || 0,
        }));
        const lines = LINE_DEFS.map((def) => {
          const list = tours.filter((t) => t.lineKey === def.key);
          const personalCount = list.filter((t) => t.personal).length;
          const companyCount = list.length - personalCount;
          const personalFreightSum = list.filter((t) => t.personal).reduce((s, t) => s + t.freight, 0);
          return {
            lineKey: def.key,
            lineLabel: def.label,
            totalAssignments: list.length,
            personalCount,
            companyCount,
            personalToTotalPercent: list.length ? Math.round((personalCount / list.length) * 1000) / 10 : 0,
            personalFreightSum: Math.round(personalFreightSum),
            companyFreightSum: Math.round(list.filter((t) => !t.personal).reduce((s, t) => s + t.freight, 0)),
          };
        });
        const totals = lines.reduce(
          (a, l) => {
            a.totalAssignments += l.totalAssignments;
            a.personalCount += l.personalCount;
            a.companyCount += l.companyCount;
            a.personalFreightSum += l.personalFreightSum;
            a.companyFreightSum += l.companyFreightSum;
            return a;
          },
          { totalAssignments: 0, personalCount: 0, companyCount: 0, personalFreightSum: 0, companyFreightSum: 0 }
        );
        totals.personalToTotalPercent = totals.totalAssignments
          ? Math.round((totals.personalCount / totals.totalAssignments) * 1000) / 10
          : 0;
        items.push({
          id: p.id,
          periodName: p.period_name,
          startDate: p.start_date,
          endDate: p.end_date,
          status: p.status,
          companySource: archivePeriodId ? 'archive' : 'live',
          lines,
          totals,
        });
      }
      await client.query('COMMIT');
    } catch (e) {
      try {
        await client.query('ROLLBACK');
      } catch {
        /* ignore */
      }
      throw e;
    } finally {
      client.release();
    }
    res.json({ items });
  } catch (error) {
    console.error('❌ [FreightOpsDashboard compare]', error);
    res.status(500).json({ message: 'خطا در مقایسه دوره‌ها', error: error.message });
  }
}

module.exports = { getFreightOpsDashboard, listOpsPeriods, compareOpsPeriods };
