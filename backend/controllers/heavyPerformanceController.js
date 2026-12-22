const pool = require('../db');
const { isKingGpsConfigured, getLocations } = require('../services/kingGpsClient');
const { extractOdometer } = require('../services/gpsTourAnalyzer');
const {
  rebuildAllClosedPeriods,
  rebuildPeriod,
} = require('../services/heavyPerformance/rebuildHeavyPerformance');
const { plateDigitVariants, plateDigits, normalizePlate } = require('../services/heavyPerformance/fmsClient');
const {
  payrollMapForEmployees,
  getPayrollForRow,
  payrollSumJoinedHeavyPerf,
  fleetPayrollTotal,
} = require('../services/driverPayroll/payrollLookup');
const {
  bolTotalsByPeriodDate,
  bolTotalsByDriverTours,
  getBolForDriver,
  getBolForPeriod,
  bolDetailLinesForDriverPeriod,
} = require('../services/bolCost/bolLookup');

function driverNetPerformance(row) {
  const income = Number(row.incomeFromRentRial);
  if (
    row.incomeFromRentRial == null &&
    !row.missionCost &&
    !row.fmsRepairCost &&
    row.companyGrossPayRial == null
  ) {
    return null;
  }
  return (
    (Number.isFinite(income) ? income : 0) -
    (Number(row.fmsRepairCost) || 0) -
    (Number(row.missionCost) || 0) -
    (Number(row.companyGrossPayRial) || 0)
  );
}

function fleetNetPerformance(row) {
  const income = Number(row.incomeFromRentRial) || 0;
  if (!income && !row.missionCost && !row.fmsPartsCost && !row.fmsLaborCost && !row.companyGrossPayRial) {
    return null;
  }
  return (
    income -
    (Number(row.fmsPartsCost) || 0) -
    (Number(row.fmsLaborCost) || 0) -
    (Number(row.missionCost) || 0) -
    (Number(row.companyGrossPayRial) || 0)
  );
}

const HEAVY_LIVE_FROM = '1405/05/26';

function jalaliSortKey(s) {
  const m = String(s || '')
    .replace(/-/g, '/')
    .match(/(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (!m) return '0000/00/00';
  return `${m[1]}/${String(m[2]).padStart(2, '0')}/${String(m[3]).padStart(2, '0')}`;
}

function isHeavyLivePeriod(p) {
  return jalaliSortKey(p.startDate) >= HEAVY_LIVE_FROM;
}

const TRAVEL_SQL = `
  COALESCE(SUM(t.food_cost) FILTER (WHERE t.role = 'main'), 0)::bigint AS food_cost,
  COALESCE(SUM(t.fuel_cost) FILTER (WHERE t.role = 'main'), 0)::bigint AS fuel_cost,
  COALESCE(SUM(t.toll_cost) FILTER (WHERE t.role = 'main'), 0)::bigint AS toll_cost,
  COALESCE(SUM(t.loading_cost) FILTER (WHERE t.role = 'main'), 0)::bigint AS loading_cost,
  COALESCE(SUM(t.bill_of_lading_cost) FILTER (WHERE t.role = 'main'), 0)::bigint AS bill_of_lading_cost,
  COALESCE(SUM(t.return_cargo_cost) FILTER (WHERE t.role = 'main'), 0)::bigint AS return_cargo_cost,
  COALESCE(SUM(t.return_inter_branch_cost) FILTER (WHERE t.role = 'main'), 0)::bigint AS return_inter_branch_cost,
  COALESCE(SUM(t.return_bill_cost) FILTER (WHERE t.role = 'main'), 0)::bigint AS return_bill_cost,
  COALESCE(SUM(t.multi_unload_cost) FILTER (WHERE t.role = 'main'), 0)::bigint AS multi_unload_cost,
  COALESCE(SUM(t.excess_mission_cost) FILTER (WHERE t.role = 'main'), 0)::bigint AS excess_mission_cost,
  COALESCE(SUM(dc.fixed_allowance) FILTER (WHERE t.role = 'main'), 0)::bigint AS fixed_allowance,
  COALESCE(SUM(dc.helper_driver_allowance) FILTER (
    WHERE t.role = 'main' AND NULLIF(TRIM(dc.helper_driver_employee_id), '') IS NOT NULL
  ), 0)::bigint AS helper_allowance,
  COALESCE(SUM(dc.helper_driver_food_cost) FILTER (
    WHERE t.role = 'main' AND NULLIF(TRIM(dc.helper_driver_employee_id), '') IS NOT NULL
  ), 0)::bigint AS helper_food,
  COALESCE(SUM(dc.helper_driver_excess_mission_cost) FILTER (
    WHERE t.role = 'main' AND NULLIF(TRIM(dc.helper_driver_employee_id), '') IS NOT NULL
  ), 0)::bigint AS helper_excess
`;

const TRAVEL_FROM = `
  FROM heavy_perf_tours t
  LEFT JOIN driver_calculations dc ON dc.id::text = t.source_calculation_id::text
`;

function numRial(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function packTravel(r) {
  const helperAllowance = numRial(r.helper_allowance);
  const helperFood = numRial(r.helper_food);
  const helperExcess = numRial(r.helper_excess);
  const b = {
    food: numRial(r.food_cost),
    fuel: numRial(r.fuel_cost),
    toll: numRial(r.toll_cost),
    loading: numRial(r.loading_cost),
    billOfLading: numRial(r.bill_of_lading_cost),
    returnCargo: numRial(r.return_cargo_cost),
    returnInterBranch: numRial(r.return_inter_branch_cost),
    returnBill: numRial(r.return_bill_cost),
    multiUnload: numRial(r.multi_unload_cost),
    excessMission: numRial(r.excess_mission_cost),
    fixedAllowance: numRial(r.fixed_allowance),
    helperAllowance,
    helperFood,
    helperExcess,
    helper: helperAllowance + helperFood + helperExcess,
  };
  b.total =
    b.food +
    b.fuel +
    b.toll +
    b.loading +
    b.billOfLading +
    b.returnCargo +
    b.returnInterBranch +
    b.returnBill +
    b.multiUnload +
    b.excessMission +
    b.fixedAllowance +
    b.helper;
  return b;
}

function emptyTravel() {
  return packTravel({});
}

function parsePeriodIds(query) {
  if (!query) return [];
  return String(query)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

async function listClosedPeriods() {
  const { rows } = await pool.query(
    `SELECT id, period_name, start_date, end_date, status, closed_at
     FROM financial_periods
     WHERE status IN ('closed', 'archived')
     ORDER BY closed_at DESC NULLS LAST, start_date DESC`
  );
  return rows
    .map((p) => ({
      id: p.id,
      periodName: p.period_name,
      startDate: p.start_date,
      endDate: p.end_date,
      status: p.status,
      closedAt: p.closed_at,
    }))
    .filter(isHeavyLivePeriod);
}

function filterLastN(periods, ids, defaultN = 12) {
  if (ids.length) return periods.filter((p) => ids.includes(p.id));
  return periods.slice(0, defaultN);
}

function bandCounts(rows) {
  const c = { عالی: 0, خوب: 0, متوسط: 0, ضعیف: 0, بدونرتبه: 0 };
  for (const r of rows) {
    if (r.band && c[r.band] != null) c[r.band] += 1;
    else c.بدونرتبه += 1;
  }
  return c;
}

function driverTotalCostRial(row) {
  return (
    (Number(row.fmsRepairCost) || 0) +
    (Number(row.missionCost) || 0) +
    (Number(row.companyGrossPayRial) || 0)
  );
}

function driverDerivedMetrics(row) {
  const totalCost = driverTotalCostRial(row);
  const km = Number(row.kilometers) || 0;
  const income = Number(row.incomeFromRentRial) || 0;
  const costPerKmRial = km > 0 ? Math.round(totalCost / km) : null;
  const costToIncomePercent =
    income > 0 ? Math.round((totalCost / income) * 1000) / 10 : null;
  return { totalCostRial: totalCost, costPerKmRial, costToIncomePercent };
}

function mapDriverPeriod(r, totals) {
  const tourCount = Number(r.tour_count) || 0;
  const km = Number(r.kilometers) || 0;
  const helperTours = Number(r.helper_tour_count) || 0;
  const returns = Number(r.return_tour_count) || 0;
  return {
    periodId: r.period_id,
    periodName: r.period_name,
    startDate: r.start_date,
    endDate: r.end_date,
    employeeId: r.employee_id,
    driverName: r.driver_name,
    dominantCategory: r.dominant_category,
    isMixedCategory: r.is_mixed_category,
    tourCount,
    tourCountPercentOfRange: totals.tours > 0 ? Math.round((tourCount / totals.tours) * 1000) / 10 : 0,
    helperTourCount: helperTours,
    helperTourPercent: tourCount + helperTours > 0
      ? Math.round((helperTours / (tourCount + helperTours)) * 1000) / 10
      : 0,
    kilometers: km,
    kmPercentOfRange: totals.km > 0 ? Math.round((km / totals.km) * 1000) / 10 : 0,
    helperKilometers: Number(r.helper_kilometers) || 0,
    kmPerTour: Number(r.km_per_tour) || 0,
    returnTourCount: returns,
    returnTourPercent: Number(r.return_tour_percent) || 0,
    paidToDriverRial: Number(r.paid_to_driver_rial) || 0,
    plateCount: Number(r.plate_count) || 0,
    plates: r.plates || '',
    eventOverspeedCount: Number(r.event_overspeed_count) || 0,
    eventOffrouteCount: Number(r.event_offroute_count) || 0,
    peerCount: Number(r.peer_count) || 0,
    percentile: r.percentile == null ? null : Number(r.percentile),
    band: r.band || null,
    rankEligible: Boolean(r.rank_eligible),
    fmsAdmissionCount: r.fms_admission_count == null ? null : Number(r.fms_admission_count),
    fmsRepairCost: r.fms_repair_cost == null ? null : Number(r.fms_repair_cost),
    fmsIncidentCount: r.fms_incident_count == null ? null : Number(r.fms_incident_count),
  };
}

function empIdNorm(id) {
  const s = String(id || '').replace(/^0+/, '').trim();
  return s;
}

function costReceiverMatchesDriver(c, employeeId) {
  const empNorm = empIdNorm(employeeId);
  if (!empNorm) return false;
  return empIdNorm(c.receiver_personnel_code) === empNorm;
}

async function loadDriverPlatesInPeriods(periodIds, employeeIds) {
  if (!periodIds.length || !employeeIds.length) return [];
  const { rows } = await pool.query(
    `
    SELECT
      t.employee_id,
      t.vehicle_plate AS plate,
      t.period_id,
      MAX(fp.period_name) AS period_name,
      COUNT(*) FILTER (WHERE t.role = 'main')::int AS tour_count,
      COALESCE(SUM(t.kilometers) FILTER (WHERE t.role = 'main'), 0)::int AS kilometers
    FROM heavy_perf_tours t
    JOIN financial_periods fp ON fp.id = t.period_id
    WHERE t.employee_id = ANY($2::text[])
      AND t.period_id = ANY($1::varchar[])
      AND NULLIF(TRIM(t.vehicle_plate), '') IS NOT NULL
    GROUP BY t.employee_id, t.vehicle_plate, t.period_id
    ORDER BY kilometers DESC
    `,
    [periodIds, employeeIds]
  );
  return rows;
}

let locOdoCache = { at: 0, byImei: new Map() };

function codeKey(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  return s.replace(/^0+/, '') || s;
}

async function fetchOdoForImei(imei, gpsModelName) {
  const locMap = await getLocations(imei);
  if (!locMap || locMap.error || locMap.plainText) return null;
  const loc = locMap[imei] || locMap[String(imei)] || Object.values(locMap)[0] || null;
  const params = loc?.params && typeof loc.params === 'object' ? loc.params : {};
  const odo = extractOdometer(params, gpsModelName);
  if (odo?.value == null || !Number.isFinite(Number(odo.value))) return null;
  return Math.round(Number(odo.value));
}

async function loadLiveOdoByImei(wanted) {
  const unique = [...new Map(wanted.map((w) => [w.imei, w])).values()].filter((w) => w.imei);
  const byImei = new Map();
  if (!unique.length || !isKingGpsConfigured()) return byImei;
  const fresh = Date.now() - locOdoCache.at < 90_000;
  const missing = [];
  for (const w of unique) {
    if (fresh && locOdoCache.byImei.has(w.imei)) {
      byImei.set(w.imei, locOdoCache.byImei.get(w.imei));
    } else {
      missing.push(w);
    }
  }
  const conc = 5;
  for (let i = 0; i < missing.length; i += conc) {
    const chunk = missing.slice(i, i + conc);
    const parts = await Promise.all(
      chunk.map(async (w) => {
        try {
          const v = await fetchOdoForImei(w.imei, w.gpsModelName);
          return [w.imei, v];
        } catch (e) {
          console.warn('⚠️ [heavy-perf] odo', w.imei, e.message);
          return [w.imei, null];
        }
      })
    );
    for (const [imei, v] of parts) {
      byImei.set(imei, v);
      locOdoCache.byImei.set(imei, v);
    }
  }
  locOdoCache.at = Date.now();
  return byImei;
}

async function loadVehicleOdometers(periodIds, employeeIds) {
  const odoByKey = new Map();
  if (!periodIds.length || !employeeIds.length) return odoByKey;
  const { rows } = await pool.query(
    `
    SELECT t.period_id, t.employee_id,
      TRIM(t.vehicle_code) AS vehicle_code,
      TRIM(t.vehicle_plate) AS plate,
      COALESCE(SUM(t.kilometers) FILTER (WHERE t.role = 'main'), 0)::int AS km
    FROM heavy_perf_tours t
    WHERE t.period_id = ANY($1::varchar[])
      AND t.employee_id = ANY($2::text[])
      AND (
        NULLIF(TRIM(t.vehicle_code), '') IS NOT NULL
        OR NULLIF(TRIM(t.vehicle_plate), '') IS NOT NULL
      )
    GROUP BY t.period_id, t.employee_id, TRIM(t.vehicle_code), TRIM(t.vehicle_plate)
    `,
    [periodIds, employeeIds]
  );
  const best = new Map();
  for (const r of rows) {
    const k = `${r.period_id}::${r.employee_id}`;
    const prev = best.get(k);
    if (!prev || Number(r.km) > Number(prev.km)) best.set(k, r);
  }
  if (!best.size) return odoByKey;

  const { rows: resRows } = await pool.query(`
    SELECT TRIM(r.vehicle_code) AS vehicle_code, TRIM(r.imei) AS imei,
           TRIM(r.plate_number) AS plate_number, m.name AS gps_model_name
    FROM gps_resources r
    LEFT JOIN gps_device_models m ON m.id = r.gps_model_id
    WHERE r.is_active = TRUE
      AND NULLIF(TRIM(r.imei), '') IS NOT NULL
  `);
  const byCode = new Map();
  const byPlate = new Map();
  for (const r of resRows) {
    const rec = { imei: r.imei, gpsModelName: r.gps_model_name };
    const ck = codeKey(r.vehicle_code);
    if (ck && !byCode.has(ck)) byCode.set(ck, rec);
    const pk = plateDigits(normalizePlate(r.plate_number));
    if (pk && !byPlate.has(pk)) byPlate.set(pk, rec);
    for (const d of plateDigitVariants(r.plate_number)) {
      if (d && !byPlate.has(d)) byPlate.set(d, rec);
    }
  }

  const wanted = [];
  const keyToImei = new Map();
  for (const [k, rec] of best) {
    const hit =
      byCode.get(codeKey(rec.vehicle_code)) ||
      byPlate.get(plateDigits(normalizePlate(rec.plate))) ||
      plateDigitVariants(rec.plate).map((d) => byPlate.get(d)).find(Boolean);
    if (!hit?.imei) continue;
    keyToImei.set(k, hit.imei);
    wanted.push(hit);
  }
  const byImei = await loadLiveOdoByImei(wanted);
  for (const [k, imei] of keyToImei) {
    const v = byImei.get(imei);
    odoByKey.set(k, v == null ? null : v);
  }
  return odoByKey;
}

async function enrichMappedDriverRows(periodIds, mappedRows, opts = {}) {
  if (!mappedRows.length) return [];
  const employeeIds = [...new Set(mappedRows.map((r) => String(r.employeeId)).filter(Boolean))];

  let costRows = opts.costRows;
  if (!costRows) {
    try {
      const costRes = await pool.query(
        `
        SELECT vc.*, fp.period_name
        FROM heavy_perf_vehicle_costs vc
        JOIN financial_periods fp ON fp.id = vc.period_id
        WHERE vc.period_id = ANY($1::varchar[])
        ORDER BY NULLIF(regexp_replace(COALESCE(vc.repair_center_admission_id,''), '[^0-9]', '', 'g'), '')::bigint ASC NULLS LAST
        `,
        [periodIds]
      );
      costRows = costRes.rows;
    } catch {
      costRows = [];
    }
  }

  let financeByKey = {};
  try {
    const financeRes = await pool.query(
      `
      SELECT t.period_id, t.employee_id, ${TRAVEL_SQL}
      ${TRAVEL_FROM}
      WHERE t.period_id = ANY($1::varchar[]) AND t.employee_id = ANY($2::text[])
      GROUP BY t.period_id, t.employee_id
      `,
      [periodIds, employeeIds]
    );
    financeByKey = Object.fromEntries(
      financeRes.rows.map((r) => [`${r.period_id}::${r.employee_id}`, r])
    );
  } catch (e) {
    console.warn('⚠️ [heavy-perf] tour finance batch skipped:', e.message);
  }

  let payrollMap = new Map();
  try {
    payrollMap = await payrollMapForEmployees(periodIds, employeeIds);
  } catch (payErr) {
    console.warn('⚠️ [heavy-perf] payroll batch skipped:', payErr.message);
  }

  let bolDriverMap = new Map();
  try {
    bolDriverMap = await bolTotalsByDriverTours(periodIds, employeeIds);
  } catch (bolErr) {
    console.warn('⚠️ [heavy-perf] bol-cost batch skipped:', bolErr.message);
  }

  let odoByKey = new Map();
  try {
    odoByKey = await loadVehicleOdometers(periodIds, employeeIds);
  } catch (odoErr) {
    console.warn('⚠️ [heavy-perf] vehicle odometer skipped:', odoErr.message);
  }

  return mappedRows.map((row) => {
    const eid = String(row.employeeId);
    const ownCosts = costRows.filter(
      (c) => c.period_id === row.periodId && costReceiverMatchesDriver(c, eid)
    );
    const travel = packTravel(financeByKey[`${row.periodId}::${eid}`] || {});
    const pay = getPayrollForRow(payrollMap, row.periodId, eid);
    const bol = getBolForDriver(bolDriverMap, row.periodId, eid);
    const bolSheet = bol?.bolSheetCostRial || 0;
    const merged = {
      ...row,
      vehicleOdometer: odoByKey.has(`${row.periodId}::${eid}`)
        ? odoByKey.get(`${row.periodId}::${eid}`)
        : null,
      fmsAdmissionCount: ownCosts.length,
      fmsRepairCost: ownCosts.reduce(
        (s, c) => s + (Number(c.parts_cost) || 0) + (Number(c.activities_cost) || 0),
        0
      ),
      missionCost: travel.total + bolSheet,
      travelBreakdown: travel,
      companyGrossPayRial: pay ? pay.companyGrossPayRial : null,
      incomeFromRentRial: bol ? bol.incomeFromRentRial : null,
      netPerformanceRial: null,
    };
    const withNet = {
      ...merged,
      netPerformanceRial: driverNetPerformance(merged),
      ...driverDerivedMetrics({ ...merged, netPerformanceRial: driverNetPerformance(merged) }),
    };
    return withNet;
  });
}

async function getMeta(req, res) {
  try {
    const periods = await listClosedPeriods();
    const { rows: drivers } = await pool.query(
      `SELECT employee_id, MAX(driver_name) AS driver_name
       FROM heavy_perf_driver_periods
       GROUP BY employee_id
       ORDER BY MAX(driver_name)`
    );
    res.json({
      periods,
      drivers: drivers.map((d) => ({
        employeeId: d.employee_id,
        driverName: d.driver_name,
      })),
    });
  } catch (e) {
    console.error('❌ [heavy-perf] getMeta', e);
    res.status(500).json({ message: 'خطا در دریافت فهرست دوره‌ها' });
  }
}

async function getDriverProfile(req, res) {
  try {
    try {
      const { ensureFmsColumns } = require('../services/heavyPerformance/syncFms');
      await ensureFmsColumns();
    } catch (e) {
      console.warn('⚠️ [heavy-perf] ensureFmsColumns:', e.message);
    }
    const employeeId = String(req.params.employeeId || '').trim();
    if (!employeeId) return res.status(400).json({ message: 'کد پرسنلی الزامی است.' });
    const allPeriods = await listClosedPeriods();
    const selected = filterLastN(allPeriods, parsePeriodIds(req.query.periodIds));
    const periodIds = selected.map((p) => p.id);
    if (periodIds.length === 0) {
      return res.json({ employeeId, periods: [], rows: [], lastPeriod: null, bandCounts: bandCounts([]), plates: [] });
    }

    const { rows } = await pool.query(
      `
      SELECT dp.*, fp.period_name, fp.start_date, fp.end_date, fp.closed_at
      FROM heavy_perf_driver_periods dp
      JOIN financial_periods fp ON fp.id = dp.period_id
      WHERE dp.employee_id = $1
        AND dp.period_id = ANY($2::varchar[])
      ORDER BY fp.closed_at DESC NULLS LAST, fp.start_date DESC
      `,
      [employeeId, periodIds]
    );

    const totals = {
      tours: rows.reduce((s, r) => s + (Number(r.tour_count) || 0), 0),
      km: rows.reduce((s, r) => s + (Number(r.kilometers) || 0), 0),
    };
    let mapped = rows.map((r) => mapDriverPeriod(r, totals));
    let lastPeriod = mapped[0] || null;

    const plateRows = await loadDriverPlatesInPeriods(periodIds, [employeeId]);

    const empNorm = empIdNorm(employeeId);

    let costRows = [];
    let incidentRows = [];
    try {
    const costRes = await pool.query(
      `
      SELECT vc.*, fp.period_name
      FROM heavy_perf_vehicle_costs vc
      JOIN financial_periods fp ON fp.id = vc.period_id
      WHERE vc.period_id = ANY($1::varchar[])
        AND NULLIF(regexp_replace(COALESCE(vc.receiver_personnel_code,''), '^0+', ''), '') = $2
      ORDER BY NULLIF(regexp_replace(COALESCE(vc.repair_center_admission_id,''), '[^0-9]', '', 'g'), '')::bigint ASC NULLS LAST
      `,
      [periodIds, empNorm]
    );
    costRows = costRes.rows;

    const incRes = await pool.query(
      `
      SELECT i.*, fp.period_name, fp.start_date, fp.end_date
      FROM heavy_perf_incidents i
      JOIN financial_periods fp ON fp.id = i.period_id
      WHERE (
          regexp_replace(COALESCE(i.driver_personnel_code,''), '^0+', '') = $2
          OR regexp_replace(COALESCE(i.plate,''), '[^0-9]', '', 'g') IN (
            SELECT DISTINCT regexp_replace(TRIM(vehicle_plate), '[^0-9]', '', 'g') FROM heavy_perf_tours
            WHERE employee_id = $1
              AND NULLIF(TRIM(vehicle_plate), '') IS NOT NULL
              AND NULLIF(regexp_replace(TRIM(vehicle_plate), '[^0-9]', '', 'g'), '') IS NOT NULL
          )
        )
      ORDER BY i.incident_time DESC NULLS LAST
      `,
      [employeeId, empNorm]
    );
    incidentRows = incRes.rows;
    } catch (fmsReadErr) {
      console.warn('⚠️ [heavy-perf] FMS tables read skipped:', fmsReadErr.message);
    }

    const digitSet = [
      ...new Set(
        [
          ...costRows.flatMap((r) => plateDigitVariants(r.plate_digits || r.plate)),
          ...plateRows.flatMap((p) => plateDigitVariants(p.plate)),
        ].filter(Boolean)
      ),
    ];
    const vehicleResources = {};
    if (digitSet.length) {
      try {
        const vr = await pool.query(
          `
          SELECT
            vehicle_code,
            COALESCE(NULLIF(TRIM(current_vehicle_type), ''), NULLIF(TRIM(type), ''), NULLIF(TRIM(vehicle_tip), ''), '') AS vehicle_type,
            vehicle_tip,
            type,
            usage_type,
            vehicle_category,
            TRIM(CONCAT(plate_part1, plate_letter, plate_part2, '-', plate_city_code)) AS plate,
            regexp_replace(
              CONCAT(
                COALESCE(plate_part1::text, ''),
                COALESCE(plate_letter::text, ''),
                COALESCE(plate_part2::text, ''),
                COALESCE(plate_city_code::text, '')
              ),
              '[^0-9]', '', 'g'
            ) AS plate_digits
          FROM vehicles
          WHERE deleted_at IS NULL
            AND regexp_replace(
              CONCAT(
                COALESCE(plate_part1::text, ''),
                COALESCE(plate_letter::text, ''),
                COALESCE(plate_part2::text, ''),
                COALESCE(plate_city_code::text, '')
              ),
              '[^0-9]', '', 'g'
            ) = ANY($1::text[])
          `,
          [digitSet]
        );
        for (const row of vr.rows) {
          const blob = `${row.vehicle_type || ''} ${row.vehicle_tip || ''} ${row.type || ''} ${row.usage_type || ''} ${row.vehicle_category || ''}`;
          vehicleResources[row.plate_digits] = {
            vehicleCode: row.vehicle_code || null,
            vehicleType: row.vehicle_type || null,
            isReefer: /یخچال/.test(blob),
            plate: row.plate || null,
          };
        }
      } catch (vehErr) {
        console.warn('⚠️ [heavy-perf] vehicle resources lookup skipped:', vehErr.message);
      }
    }
    const metaByPlate = (plate, digits) => {
      for (const k of plateDigitVariants(digits || plate)) {
        if (vehicleResources[k]) return vehicleResources[k];
      }
      return {};
    };
    costRows = costRows.map((r) => {
      const meta = metaByPlate(r.plate, r.plate_digits) || {};
      return {
        ...r,
        vehicle_code: meta.vehicleCode || null,
        vehicle_type: meta.vehicleType || null,
        is_reefer: Boolean(meta.isReefer),
      };
    });

    costRows = costRows.map((r) => ({
      ...r,
      charged_to_driver: costReceiverMatchesDriver(r, employeeId),
    }));

    mapped = await enrichMappedDriverRows(periodIds, mapped, { costRows, plateRows });
    lastPeriod = mapped[0] || null;

    const baseline = selected[selected.length - 1] || selected[0];
    const inSelected = incidentRows.filter((i) => periodIds.includes(i.period_id) && i.in_period_range !== false);
    const sinceBaseline = incidentRows.filter((i) => {
      if (!baseline) return false;
      return String(i.start_date || '') >= String(baseline.startDate || '');
    });

    res.json({
      employeeId,
      driverName: mapped[0]?.driverName || rows[0]?.driver_name || '',
      selectedPeriods: selected,
      rows: mapped,
      lastPeriod,
      bandCounts: bandCounts(mapped.filter((r) => r.rankEligible)),
      bandCountsAll: bandCounts(mapped),
      totals: {
        periods: mapped.length,
        tours: totals.tours,
        helperTours: mapped.reduce((s, r) => s + r.helperTourCount, 0),
        kilometers: totals.km,
        helperKilometers: mapped.reduce((s, r) => s + r.helperKilometers, 0),
        returnTours: mapped.reduce((s, r) => s + r.returnTourCount, 0),
        returnPercent: totals.tours > 0
          ? Math.round((mapped.reduce((s, r) => s + r.returnTourCount, 0) / totals.tours) * 1000) / 10
          : 0,
        paidToDriverRial: mapped.reduce((s, r) => s + r.paidToDriverRial, 0),
        overspeed: mapped.reduce((s, r) => s + r.eventOverspeedCount, 0),
        offroute: mapped.reduce((s, r) => s + r.eventOffrouteCount, 0),
      },
      plates: plateRows.map((p) => {
        const meta = metaByPlate(p.plate) || {};
        return {
          plate: p.plate,
          periodId: p.period_id,
          periodName: p.period_name || '',
          tourCount: p.tour_count,
          kilometers: p.kilometers,
          vehicleCode: meta.vehicleCode || null,
          vehicleType: meta.vehicleType || null,
          isReefer: Boolean(meta.isReefer),
        };
      }),
      vehicleCosts: costRows,
      vehicleResources,
      incidents: inSelected,
      incidentsSinceBaseline: {
        baselinePeriodId: baseline?.id || null,
        baselinePeriodName: baseline?.periodName || null,
        hasIncident: sinceBaseline.length > 0,
        count: sinceBaseline.length,
        items: sinceBaseline,
      },
      downtimeDays: costRows
        .filter((r) => r.charged_to_driver)
        .reduce((s, r) => s + (Number(r.downtime_days) || 0), 0),
      missionCost: mapped.reduce((s, r) => s + (Number(r.missionCost) || 0), 0),
      fmsRepairCostOwn: mapped.reduce((s, r) => s + (Number(r.fmsRepairCost) || 0), 0),
    });
  } catch (e) {
    console.error('❌ [heavy-perf] getDriverProfile', e);
    res.status(500).json({ message: 'خطا در پروفایل راننده' });
  }
}

async function getPeriodDrivers(req, res) {
  try {
    try {
      const { ensureFmsColumns } = require('../services/heavyPerformance/syncFms');
      await ensureFmsColumns();
    } catch (e) {
      console.warn('⚠️ [heavy-perf] ensureFmsColumns:', e.message);
    }
    const allPeriods = await listClosedPeriods();
    const fromParam = String(req.params.periodId || '').trim();
    const requested = fromParam ? [fromParam] : parsePeriodIds(req.query.periodIds);
    const selected = requested.length
      ? allPeriods.filter((p) => requested.includes(p.id))
      : allPeriods;
    const periodIds = selected.map((p) => p.id);
    if (!periodIds.length) {
      return res.json({ periodIds: [], rows: [], bandCounts: bandCounts([]) });
    }
    const { rows } = await pool.query(
      `
      SELECT dp.*, fp.period_name, fp.start_date, fp.end_date, fp.closed_at
      FROM heavy_perf_driver_periods dp
      JOIN financial_periods fp ON fp.id = dp.period_id
      WHERE dp.period_id = ANY($1::varchar[])
      ORDER BY fp.closed_at DESC NULLS LAST, fp.start_date DESC, dp.driver_name ASC NULLS LAST, dp.employee_id ASC
      `,
      [periodIds]
    );
    const totalsByPeriod = new Map();
    for (const r of rows) {
      const cur = totalsByPeriod.get(r.period_id) || { tours: 0, km: 0 };
      cur.tours += Number(r.tour_count) || 0;
      cur.km += Number(r.kilometers) || 0;
      totalsByPeriod.set(r.period_id, cur);
    }
    let mapped = rows.map((r) =>
      mapDriverPeriod(r, totalsByPeriod.get(r.period_id) || { tours: 0, km: 0 })
    );
    mapped = await enrichMappedDriverRows(periodIds, mapped);
    res.json({
      periodIds,
      rows: mapped,
      bandCounts: bandCounts(mapped.filter((r) => r.rankEligible)),
    });
  } catch (e) {
    console.error('❌ [heavy-perf] getPeriodDrivers', e);
    res.status(500).json({ message: 'خطا در فهرست رانندگان دوره' });
  }
}

async function getDriverPeriodBolDetails(req, res) {
  try {
    const employeeId = String(req.params.employeeId || '').trim();
    const periodId = String(req.params.periodId || '').trim();
    if (!employeeId || !periodId) {
      return res.status(400).json({ message: 'کد پرسنلی و دوره الزامی است.' });
    }
    const lines = await bolDetailLinesForDriverPeriod(employeeId, periodId);
    const totalIncome = lines.reduce((s, l) => s + (l.incomeFromRentRial || 0), 0);
    res.json({ employeeId, periodId, lines, totalIncomeFromRentRial: totalIncome });
  } catch (e) {
    console.error('❌ [heavy-perf] getDriverPeriodBolDetails', e);
    res.status(500).json({ message: 'خطا در ریز درآمد کرایه' });
  }
}

function travelFromTourRow(r) {
  if (String(r.role || '') !== 'main') return emptyTravel();
  const helperId = String(r.dc_helper_employee_id || '').trim();
  return packTravel({
    food_cost: r.food_cost,
    fuel_cost: r.fuel_cost,
    toll_cost: r.toll_cost,
    loading_cost: r.loading_cost,
    bill_of_lading_cost: r.bill_of_lading_cost,
    return_cargo_cost: r.return_cargo_cost,
    return_inter_branch_cost: r.return_inter_branch_cost,
    return_bill_cost: r.return_bill_cost,
    multi_unload_cost: r.multi_unload_cost,
    excess_mission_cost: r.excess_mission_cost,
    fixed_allowance: r.dc_fixed_allowance,
    helper_allowance: helperId ? r.dc_helper_allowance : 0,
    helper_food: helperId ? r.dc_helper_food : 0,
    helper_excess: helperId ? r.dc_helper_excess : 0,
  });
}

async function getDriverPeriodTours(req, res) {
  try {
    const employeeId = String(req.params.employeeId || '').trim();
    const periodId = String(req.params.periodId || '').trim();
    const { rows } = await pool.query(
      `
      SELECT t.*, fp.period_name,
             COALESCE(dc.fixed_allowance, 0) AS dc_fixed_allowance,
             COALESCE(dc.helper_driver_allowance, 0) AS dc_helper_allowance,
             COALESCE(dc.helper_driver_food_cost, 0) AS dc_helper_food,
             COALESCE(dc.helper_driver_excess_mission_cost, 0) AS dc_helper_excess,
             dc.helper_driver_employee_id AS dc_helper_employee_id
      FROM heavy_perf_tours t
      JOIN financial_periods fp ON fp.id = t.period_id
      LEFT JOIN driver_calculations dc ON dc.id::text = t.source_calculation_id::text
      WHERE t.employee_id = $1 AND t.period_id = $2
      ORDER BY t.bill_of_lading_date DESC NULLS LAST, t.role ASC
      `,
      [employeeId, periodId]
    );
    const tours = rows.map((r) => {
      const travel = travelFromTourRow(r);
      return {
        ...r,
        travelCostRial: travel.total,
        travelBreakdown: travel,
      };
    });
    const travelTotal = tours.reduce((s, t) => s + (Number(t.travelCostRial) || 0), 0);
    res.json({
      employeeId,
      periodId,
      tours,
      travelCostRial: travelTotal,
      paidToDriverRial: travelTotal,
    });
  } catch (e) {
    console.error('❌ [heavy-perf] getDriverPeriodTours', e);
    res.status(500).json({ message: 'خطا در ریز سفر' });
  }
}

async function getCompare(req, res) {
  try {
    const a = String(req.query.a || '').trim();
    const b = String(req.query.b || '').trim();
    if (!a || !b) return res.status(400).json({ message: 'دو کد پرسنلی لازم است.' });
    const allPeriods = await listClosedPeriods();
    const selected = filterLastN(allPeriods, parsePeriodIds(req.query.periodIds));
    const periodIds = selected.map((p) => p.id);
    const load = async (emp) => {
      const { rows } = await pool.query(
        `
        SELECT dp.*, fp.period_name, fp.start_date, fp.end_date, fp.closed_at
        FROM heavy_perf_driver_periods dp
        JOIN financial_periods fp ON fp.id = dp.period_id
        WHERE dp.employee_id = $1 AND dp.period_id = ANY($2::varchar[])
        ORDER BY fp.closed_at DESC NULLS LAST, fp.start_date DESC
        `,
        [emp, periodIds]
      );
      const totals = {
        tours: rows.reduce((s, r) => s + (Number(r.tour_count) || 0), 0),
        km: rows.reduce((s, r) => s + (Number(r.kilometers) || 0), 0),
      };
      const mappedRows = rows.map((r) => mapDriverPeriod(r, totals));
      return {
        employeeId: emp,
        driverName: rows[0]?.driver_name || '',
        rows: mappedRows,
        bandCounts: bandCounts(mappedRows.filter((x) => x.rankEligible)),
      };
    };
    const [left, right] = await Promise.all([load(a), load(b)]);
    let payrollMap = new Map();
    try {
      payrollMap = await payrollMapForEmployees(
        periodIds,
        [left.employeeId, right.employeeId]
      );
    } catch (payErr) {
      console.warn('⚠️ [heavy-perf] compare payroll skipped:', payErr.message);
    }
    for (const side of [left, right]) {
      side.rows = side.rows.map((row) => {
        const pay = getPayrollForRow(payrollMap, row.periodId, side.employeeId);
        return { ...row, companyGrossPayRial: pay ? pay.companyGrossPayRial : null };
      });
    }
    res.json({ selectedPeriods: selected, left, right });
  } catch (e) {
    console.error('❌ [heavy-perf] getCompare', e);
    res.status(500).json({ message: 'خطا در مقایسه راننده' });
  }
}

function quartileAt(sorted, p) {
  if (!sorted.length) return null;
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  if (lo === hi) return sorted[lo];
  return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo));
}

function fleetVehicleCat(veh) {
  const blob = `${veh.current_vehicle_type || ''} ${veh.type || ''} ${veh.vehicle_tip || ''} ${veh.usage_type || ''} ${veh.vehicle_category || ''}`;
  const v = blob.toLowerCase();
  if (v.includes('ده چرخ') || v.includes('دهچرخ') || v.includes('10 چرخ') || v.includes('ده‌چرخ')) {
    return 'ده چرخ';
  }
  if (
    v.includes('یخچال') ||
    v.includes('تریلی') ||
    v.includes('تریلر') ||
    v.includes('کشنده') ||
    v.includes('مینی')
  ) {
    return 'تریلی';
  }
  return 'نامشخص';
}

function emptyFleetMoney() {
  return { admissions: 0, parts: 0, labor: 0, mission: 0, breakdown: emptyTravel() };
}

function addFleetMoney(map, periodId, cat, fields) {
  const key = `${periodId}::${cat}`;
  const b = map.get(key) || emptyFleetMoney();
  if (fields.admissions) b.admissions += fields.admissions;
  if (fields.parts) b.parts += fields.parts;
  if (fields.labor) b.labor += fields.labor;
  if (fields.mission) b.mission += fields.mission;
  if (fields.breakdown) {
    for (const k of Object.keys(fields.breakdown)) {
      b.breakdown[k] = (b.breakdown[k] || 0) + (fields.breakdown[k] || 0);
    }
  }
  map.set(key, b);
}

function moneyOf(map, periodId, cat) {
  return map.get(`${periodId}::${cat}`) || emptyFleetMoney();
}

function sliceStats(driverKmList, tours, returnTours, kilometers, helpers) {
  const sorted = [...driverKmList].sort((a, b) => a - b);
  const driverCount = driverKmList.length;
  const t = Number(tours) || 0;
  const ret = Number(returnTours) || 0;
  const km = Number(kilometers) || 0;
  return {
    driverCount,
    tours: t,
    helperTours: Number(helpers) || 0,
    returnTours: ret,
    returnPercent: t > 0 ? Math.round((ret / t) * 1000) / 10 : 0,
    kilometers: km,
    kmPerTour: t > 0 ? Math.round(km / t) : 0,
    kmQ1: quartileAt(sorted, 0.25),
    kmMedian: quartileAt(sorted, 0.5),
    kmQ3: quartileAt(sorted, 0.75),
  };
}

async function getFleet(req, res) {
  try {
    try {
      const { ensureFmsColumns } = require('../services/heavyPerformance/syncFms');
      await ensureFmsColumns();
    } catch (e) {
      console.warn('⚠️ [heavy-perf] ensureFmsColumns:', e.message);
    }
    const allPeriods = await listClosedPeriods();
    const selected = filterLastN(allPeriods, parsePeriodIds(req.query.periodIds));
    const periodIds = selected.map((p) => p.id);
    if (!periodIds.length) {
      return res.json({ selectedPeriods: [], views: { all: [], trailer: [], ten: [] } });
    }

    const { rows: driverCat } = await pool.query(
      `
      SELECT
        period_id,
        employee_id,
        vehicle_category,
        COUNT(*) FILTER (WHERE role = 'main')::int AS tours,
        COUNT(*) FILTER (WHERE role = 'helper')::int AS helper_tours,
        COUNT(*) FILTER (WHERE role = 'main' AND has_return)::int AS return_tours,
        COALESCE(SUM(kilometers) FILTER (WHERE role = 'main'), 0)::int AS kilometers
      FROM heavy_perf_tours
      WHERE period_id = ANY($1::varchar[])
      GROUP BY period_id, employee_id, vehicle_category
      `,
      [periodIds]
    );

    const periodMeta = new Map(selected.map((p) => [p.id, p]));

    const moneyMap = new Map();
    try {
      const { rows: missionRows } = await pool.query(
        `
        SELECT t.period_id, t.vehicle_category, ${TRAVEL_SQL}
        ${TRAVEL_FROM}
        WHERE t.period_id = ANY($1::varchar[])
        GROUP BY t.period_id, t.vehicle_category
        `,
        [periodIds]
      );
      for (const r of missionRows) {
        const breakdown = packTravel(r);
        addFleetMoney(moneyMap, r.period_id, 'all', { mission: breakdown.total, breakdown });
        if (r.vehicle_category === 'تریلی' || r.vehicle_category === 'ده چرخ') {
          addFleetMoney(moneyMap, r.period_id, r.vehicle_category, {
            mission: breakdown.total,
            breakdown,
          });
        }
      }
    } catch (e) {
      console.warn('⚠️ [heavy-perf] fleet mission skipped:', e.message);
    }

    try {
      const { rows: costRows } = await pool.query(
        `
        SELECT period_id, plate,
          regexp_replace(COALESCE(plate,''), '[^0-9]', '', 'g') AS plate_digits,
          COALESCE(parts_cost, 0)::bigint AS parts,
          COALESCE(activities_cost, 0)::bigint AS labor
        FROM heavy_perf_vehicle_costs
        WHERE period_id = ANY($1::varchar[])
        `,
        [periodIds]
      );
      const { rows: vehs } = await pool.query(
        `
        SELECT
          current_vehicle_type, type, vehicle_tip, usage_type, vehicle_category,
          regexp_replace(
            CONCAT(
              COALESCE(plate_part1::text, ''),
              COALESCE(plate_letter::text, ''),
              COALESCE(plate_part2::text, ''),
              COALESCE(plate_city_code::text, '')
            ),
            '[^0-9]', '', 'g'
          ) AS plate_digits
        FROM vehicles
        WHERE deleted_at IS NULL
        `
      );
      const vehByDigits = new Map();
      for (const v of vehs) {
        for (const d of plateDigitVariants(v.plate_digits)) {
          if (d) vehByDigits.set(d, v);
        }
      }
      for (const c of costRows) {
        let veh = null;
        for (const d of plateDigitVariants(c.plate_digits || c.plate)) {
          if (vehByDigits.has(d)) {
            veh = vehByDigits.get(d);
            break;
          }
        }
        const cat = veh ? fleetVehicleCat(veh) : 'نامشخص';
        const parts = Number(c.parts) || 0;
        const labor = Number(c.labor) || 0;
        addFleetMoney(moneyMap, c.period_id, 'all', { admissions: 1, parts, labor });
        if (cat === 'تریلی' || cat === 'ده چرخ') {
          addFleetMoney(moneyMap, c.period_id, cat, { admissions: 1, parts, labor });
        }
      }
    } catch (e) {
      console.warn('⚠️ [heavy-perf] fleet FMS costs skipped:', e.message);
    }

    let payrollFleetMap = new Map();
    try {
      payrollFleetMap = await payrollSumJoinedHeavyPerf(periodIds);
    } catch (payErr) {
      console.warn('⚠️ [heavy-perf] fleet payroll skipped:', payErr.message);
    }

    let bolPeriodMap = new Map();
    try {
      bolPeriodMap = await bolTotalsByPeriodDate(periodIds);
    } catch (bolErr) {
      console.warn('⚠️ [heavy-perf] bol-cost fleet skipped:', bolErr.message);
    }

    function withMoney(periodId, matchCat, stats) {
      const cat = matchCat || 'all';
      const m = moneyOf(moneyMap, periodId, cat);
      const fleetCat =
        matchCat === 'تریلی' ? 'تریلی' : matchCat === 'ده چرخ' ? 'ده چرخ' : 'all';
      const companyGrossPayRial = fleetPayrollTotal(payrollFleetMap, periodId, fleetCat);
      const bol = getBolForPeriod(bolPeriodMap, periodId);
      const bolSheet = bol.bolSheetCostRial || 0;
      const incomeFromRentRial = bol.incomeFromRentRial || 0;
      const missionWithBol = m.mission + bolSheet;
      return {
        ...stats,
        fmsAdmissionCount: m.admissions,
        fmsPartsCost: m.parts,
        fmsLaborCost: m.labor,
        missionCost: missionWithBol,
        bolSheetCostRial: bolSheet,
        incomeFromRentRial,
        companyGrossPayRial,
        fleetTotalCost: m.parts + m.labor + missionWithBol + companyGrossPayRial,
        travelBreakdown: m.breakdown,
        netPerformanceRial: fleetNetPerformance({
          incomeFromRentRial,
          fmsPartsCost: m.parts,
          fmsLaborCost: m.labor,
          missionCost: missionWithBol,
          companyGrossPayRial,
        }),
      };
    }

    function buildView(matchCat) {
      const byPeriod = new Map();
      for (const p of selected) {
        byPeriod.set(p.id, {
          periodId: p.id,
          periodName: p.periodName,
          startDate: p.startDate,
          endDate: p.endDate,
          driverKm: [],
          tours: 0,
          helperTours: 0,
          returnTours: 0,
          kilometers: 0,
        });
      }
      const driverAllKm = new Map();
      for (const r of driverCat) {
        if (matchCat && r.vehicle_category !== matchCat) continue;
        const bucket = byPeriod.get(r.period_id);
        if (!bucket) continue;
        bucket.tours += Number(r.tours) || 0;
        bucket.helperTours += Number(r.helper_tours) || 0;
        bucket.returnTours += Number(r.return_tours) || 0;
        bucket.kilometers += Number(r.kilometers) || 0;
        if ((Number(r.tours) || 0) > 0) {
          const key = `${r.period_id}::${r.employee_id}`;
          driverAllKm.set(key, (driverAllKm.get(key) || 0) + (Number(r.kilometers) || 0));
        }
      }
      for (const [key, km] of driverAllKm) {
        const periodId = key.split('::')[0];
        const bucket = byPeriod.get(periodId);
        if (bucket) bucket.driverKm.push(km);
      }
      return selected.map((p) => {
        const b = byPeriod.get(p.id);
        const stats = sliceStats(b.driverKm, b.tours, b.returnTours, b.kilometers, b.helperTours);
        return withMoney(p.id, matchCat, {
          periodId: p.id,
          periodName: p.periodName,
          startDate: p.startDate,
          endDate: p.endDate,
          ...stats,
        });
      });
    }

    const views = {
      all: buildView(null),
      trailer: buildView('تریلی'),
      ten: buildView('ده چرخ'),
    };

    res.json({
      selectedPeriods: selected,
      views,
      periodMeta: [...periodMeta.values()],
    });
  } catch (e) {
    console.error('❌ [heavy-perf] getFleet', e);
    res.status(500).json({ message: 'خطا در آمار ناوگان' });
  }
}

async function postRebuild(req, res) {
  try {
    const periodId = req.body?.periodId ? String(req.body.periodId) : null;
    const stats = periodId ? await rebuildPeriod(periodId) : await rebuildAllClosedPeriods();
    res.json({ message: 'بازسازی انجام شد', stats });
  } catch (e) {
    console.error('❌ [heavy-perf] rebuild', e);
    res.status(500).json({ message: 'خطا در بازسازی: ' + e.message });
  }
}

async function postSyncFms(req, res) {
  try {
    const ids = Array.isArray(req.body?.periodIds) ? req.body.periodIds.map(String) : [];
    const force = Boolean(req.body?.force);
    const { syncClosedPeriods } = require('../services/heavyPerformance/syncFms');
    const stats = await syncClosedPeriods(ids.length ? ids : null, { force });
    res.json({ message: stats.ok ? 'همگام‌سازی ناوگان انجام شد' : stats.message, stats });
  } catch (e) {
    console.error('❌ [heavy-perf] sync-fms', e);
    res.status(500).json({ message: 'خطا در همگام‌سازی FMS: ' + e.message });
  }
}

module.exports = {
  getMeta,
  getPeriodDrivers,
  getDriverProfile,
  getDriverPeriodBolDetails,
  getDriverPeriodTours,
  getCompare,
  getFleet,
  postRebuild,
  postSyncFms,
};
