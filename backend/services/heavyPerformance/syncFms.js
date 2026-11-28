const crypto = require('crypto');
const pool = require('../../db');
const {
  apiKey,
  normalizePlate,
  plateDigits,
  toFmsPlate,
  normalizeEmp,
  toGregorianYmd,
  fetchVehicleCosts,
  fetchIncidents,
} = require('./fmsClient');

const DIGITS_SQL = (col) => `regexp_replace(COALESCE(${col},''), '[^0-9]', '', 'g')`;

function downtimeDaysFromMinutes(minutes) {
  const m = Number(minutes);
  if (!Number.isFinite(m) || m <= 0) return 0;
  return Math.round((m / 1440) * 100) / 100;
}

async function addColumn(table, spec) {
  try {
    await pool.query(`ALTER TABLE ${table} ADD COLUMN ${spec}`);
  } catch (e) {
    if (e.code === '42701') return;
    if (e.code === '42P01') {
      const create = require('../../migrations/create_heavy_performance_tables');
      await create();
      try {
        await pool.query(`ALTER TABLE ${table} ADD COLUMN ${spec}`);
      } catch (e2) {
        if (e2.code !== '42701') throw e2;
      }
      return;
    }
    throw e;
  }
}

async function ensureFmsColumns() {
  await addColumn('heavy_perf_vehicle_costs', 'downtime_days NUMERIC(10,2)');
  await addColumn('heavy_perf_vehicle_costs', 'downtime_hours NUMERIC(10,2)');
  await addColumn('heavy_perf_vehicle_costs', 'matched_employee_id VARCHAR(50)');
  await addColumn('heavy_perf_vehicle_costs', 'plate_digits VARCHAR(32)');
  await addColumn('heavy_perf_incidents', 'in_period_range BOOLEAN DEFAULT TRUE');
  await addColumn('heavy_perf_incidents', 'plate_digits VARCHAR(32)');
  await pool.query(`
    UPDATE heavy_perf_vehicle_costs
    SET plate_digits = regexp_replace(COALESCE(plate, ''), '[^0-9]', '', 'g')
    WHERE plate_digits IS NULL OR plate_digits = ''
  `);
  await pool.query(`
    UPDATE heavy_perf_incidents
    SET plate_digits = regexp_replace(COALESCE(plate, ''), '[^0-9]', '', 'g')
    WHERE plate_digits IS NULL OR plate_digits = ''
  `);
}

async function loadCompanyHeavyPlates() {
  const { rows } = await pool.query(`
    SELECT DISTINCT
      TRIM(CONCAT(plate_part1, plate_letter, plate_part2, '-', plate_city_code)) AS plate
    FROM vehicles
    WHERE deleted_at IS NULL
      AND vehicle_category = 'خودرو سنگین'
      AND NULLIF(TRIM(plate_part1::text), '') IS NOT NULL
      AND NULLIF(TRIM(plate_letter::text), '') IS NOT NULL
      AND NULLIF(TRIM(plate_part2::text), '') IS NOT NULL
      AND NULLIF(TRIM(plate_city_code::text), '') IS NOT NULL
  `);
  const local = rows.map((r) => normalizePlate(r.plate)).filter(Boolean);
  return [...new Set(local.map(toFmsPlate))];
}

function periodGregorian(period) {
  const start = toGregorianYmd(period.start_date || period.startDate);
  const end = toGregorianYmd(period.end_date || period.endDate);
  return { start, end };
}

async function syncPeriod(period, callState) {
  const { start, end } = periodGregorian(period);
  if (!start || !end) {
    return { periodId: period.id, skipped: 'bad_dates', costs: 0, incidents: 0, calls: 0 };
  }

  const plates = await loadCompanyHeavyPlates();
  if (!plates.length) {
    return { periodId: period.id, skipped: 'no_plates', costs: 0, incidents: 0, calls: 0 };
  }

  const budget = callState || {
    used: 0,
    max: Number(process.env.FMS_MAX_CALLS_PER_SYNC || 80),
  };
  const usedBefore = budget.used;
  const costs = await fetchVehicleCosts({ plates, startDate: start, endDate: end, callState: budget });
  const incs = await fetchIncidents({ plates, startDate: start, endDate: end, callState: budget });

  const { rows: empPlates } = await pool.query(
    `
    SELECT DISTINCT employee_id, TRIM(vehicle_plate) AS plate
    FROM heavy_perf_tours
    WHERE period_id = $1 AND employee_id IS NOT NULL
    `,
    [period.id]
  );
  let costN = 0;
  for (const item of costs.items) {
    const plate = normalizePlate(item.plate);
    const digits = plateDigits(plate);
    const admissionId = String(item.repairCenterAdmissionId || '');
    if (!admissionId) continue;
    const minutes = Number(item.repairDurationMinutes);
    const days = downtimeDaysFromMinutes(minutes);
    const hours = Number.isFinite(minutes) ? Math.round((minutes / 60) * 100) / 100 : null;
    const receiver = String(item.receiverPersonnelCode || '').trim();
    const matched =
      empPlates.find((e) => normalizeEmp(e.employee_id) === normalizeEmp(receiver))?.employee_id ||
      empPlates.find((e) => plateDigits(e.plate) === digits)?.employee_id ||
      null;
    await pool.query(
      `
      INSERT INTO heavy_perf_vehicle_costs (
        id, period_id, plate, plate_digits, repair_center_admission_id,
        parts_cost, activities_cost, repair_duration_minutes,
        downtime_hours, downtime_days,
        receiver_personnel_code, receiver_full_name, matched_employee_id, fetched_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NOW())
      ON CONFLICT (period_id, repair_center_admission_id) DO UPDATE SET
        plate = EXCLUDED.plate,
        plate_digits = EXCLUDED.plate_digits,
        parts_cost = EXCLUDED.parts_cost,
        activities_cost = EXCLUDED.activities_cost,
        repair_duration_minutes = EXCLUDED.repair_duration_minutes,
        downtime_hours = EXCLUDED.downtime_hours,
        downtime_days = EXCLUDED.downtime_days,
        receiver_personnel_code = EXCLUDED.receiver_personnel_code,
        receiver_full_name = EXCLUDED.receiver_full_name,
        matched_employee_id = EXCLUDED.matched_employee_id,
        fetched_at = NOW()
      `,
      [
        crypto.randomUUID(),
        period.id,
        plate,
        digits || null,
        admissionId,
        Number.isFinite(Number(item.totalPartsCost)) ? Math.round(Number(item.totalPartsCost)) : null,
        Number.isFinite(Number(item.totalActivitiesCost)) ? Math.round(Number(item.totalActivitiesCost)) : null,
        Number.isFinite(minutes) ? Math.round(minutes) : null,
        hours,
        days,
        receiver || null,
        item.receiverFullName || null,
        matched,
      ]
    );
    costN += 1;
  }

  let incN = 0;
  for (const item of incs.items) {
    const plate = normalizePlate(item.plate);
    const digits = plateDigits(plate);
    const time = item.incidentTime ? new Date(item.incidentTime) : null;
    const key = `${plate}|${item.incidentTime || ''}|${item.driverPersonnelCode || ''}`;
    await pool.query(
      `
      INSERT INTO heavy_perf_incidents (
        id, period_id, plate, plate_digits, incident_key, incident_time,
        province_name, city_name, damage_status_title,
        incident_status_title, incident_status_code,
        driver_full_name, driver_personnel_code, in_period_range, fetched_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,TRUE,NOW())
      ON CONFLICT (period_id, incident_key) DO UPDATE SET
        plate = EXCLUDED.plate,
        plate_digits = EXCLUDED.plate_digits,
        incident_time = EXCLUDED.incident_time,
        province_name = EXCLUDED.province_name,
        city_name = EXCLUDED.city_name,
        damage_status_title = EXCLUDED.damage_status_title,
        incident_status_title = EXCLUDED.incident_status_title,
        incident_status_code = EXCLUDED.incident_status_code,
        driver_full_name = EXCLUDED.driver_full_name,
        driver_personnel_code = EXCLUDED.driver_personnel_code,
        in_period_range = TRUE,
        fetched_at = NOW()
      `,
      [
        crypto.randomUUID(),
        period.id,
        plate,
        digits || null,
        key.slice(0, 250),
        time && !Number.isNaN(time.getTime()) ? time.toISOString() : null,
        item.provinceName || null,
        item.cityName || null,
        item.damageStatusTitle || null,
        item.incidentStatusTitle || null,
        item.incidentStatusCode || null,
        item.driverFullName || null,
        String(item.driverPersonnelCode || '').trim() || null,
      ]
    );
    incN += 1;
  }

  await pool.query(
    `
    UPDATE heavy_perf_driver_periods dp SET
      fms_admission_count = sub.adm,
      fms_repair_cost = sub.cost,
      fms_incident_count = sub.inc
    FROM (
      SELECT d.employee_id,
        (
          SELECT COUNT(*)::int FROM heavy_perf_vehicle_costs vc
          WHERE vc.period_id = $1
            AND (
              vc.matched_employee_id = d.employee_id
              OR COALESCE(NULLIF(vc.plate_digits,''), ${DIGITS_SQL('vc.plate')}) IN (
                SELECT DISTINCT ${DIGITS_SQL('t.vehicle_plate')} FROM heavy_perf_tours t
                WHERE t.period_id = $1 AND t.employee_id = d.employee_id
                  AND NULLIF(${DIGITS_SQL('t.vehicle_plate')}, '') IS NOT NULL
              )
            )
        ) AS adm,
        (
          SELECT COALESCE(SUM(COALESCE(vc.parts_cost,0)+COALESCE(vc.activities_cost,0)),0)
          FROM heavy_perf_vehicle_costs vc
          WHERE vc.period_id = $1
            AND (
              vc.matched_employee_id = d.employee_id
              OR COALESCE(NULLIF(vc.plate_digits,''), ${DIGITS_SQL('vc.plate')}) IN (
                SELECT DISTINCT ${DIGITS_SQL('t.vehicle_plate')} FROM heavy_perf_tours t
                WHERE t.period_id = $1 AND t.employee_id = d.employee_id
                  AND NULLIF(${DIGITS_SQL('t.vehicle_plate')}, '') IS NOT NULL
              )
            )
        ) AS cost,
        (
          SELECT COUNT(*)::int FROM heavy_perf_incidents i
          WHERE i.period_id = $1 AND i.in_period_range IS TRUE
            AND (
              regexp_replace(COALESCE(i.driver_personnel_code,''), '^0+', '')
                = regexp_replace(d.employee_id, '^0+', '')
              OR COALESCE(NULLIF(i.plate_digits,''), ${DIGITS_SQL('i.plate')}) IN (
                SELECT DISTINCT ${DIGITS_SQL('t.vehicle_plate')} FROM heavy_perf_tours t
                WHERE t.period_id = $1 AND t.employee_id = d.employee_id
                  AND NULLIF(${DIGITS_SQL('t.vehicle_plate')}, '') IS NOT NULL
              )
            )
        ) AS inc
      FROM heavy_perf_driver_periods d
      WHERE d.period_id = $1
    ) sub
    WHERE dp.period_id = $1 AND dp.employee_id = sub.employee_id
    `,
    [period.id]
  );

  return {
    periodId: period.id,
    plates: plates.length,
    costs: costN,
    incidents: incN,
    calls: budget.used - usedBefore,
  };
}

function jalaliSortKey(s) {
  const m = String(s || '')
    .replace(/-/g, '/')
    .match(/(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (!m) return '0000/00/00';
  return `${m[1]}/${String(m[2]).padStart(2, '0')}/${String(m[3]).padStart(2, '0')}`;
}

async function syncClosedPeriods(periodIds, { force = false } = {}) {
  if (!apiKey()) {
    return { ok: false, message: 'FMS_API_KEY در محیط سرور تنظیم نشده', results: [] };
  }
  await ensureFmsColumns();
  let periods;
  if (periodIds && periodIds.length) {
    const r = await pool.query(
      `SELECT id, period_name, start_date, end_date FROM financial_periods
       WHERE id = ANY($1::varchar[]) AND status IN ('closed','archived')
       ORDER BY start_date ASC`,
      [periodIds]
    );
    periods = r.rows;
  } else {
    const r = await pool.query(
      `SELECT id, period_name, start_date, end_date FROM financial_periods
       WHERE status IN ('closed','archived')
       ORDER BY start_date ASC`
    );
    periods = r.rows;
  }
  periods = periods.filter((p) => jalaliSortKey(p.start_date) >= '1405/05/26');

  const existing = new Map();
  if (periods.length) {
    const { rows } = await pool.query(
      `SELECT period_id, COUNT(*)::int AS n
       FROM heavy_perf_vehicle_costs
       WHERE period_id = ANY($1::varchar[])
       GROUP BY period_id`,
      [periods.map((p) => p.id)]
    );
    for (const r of rows) existing.set(r.period_id, r.n);
  }

  const budget = { used: 0, max: Number(process.env.FMS_MAX_CALLS_PER_SYNC || 220) };
  const results = [];
  for (const p of periods) {
    const have = existing.get(p.id) || 0;
    if (!force && have > 0) {
      results.push({
        periodId: p.id,
        periodName: p.period_name,
        skipped: 'already',
        costs: have,
      });
      continue;
    }
    if (budget.used >= budget.max) {
      results.push({ periodId: p.id, periodName: p.period_name, skipped: 'quota' });
      continue;
    }
    try {
      const one = await syncPeriod(p, budget);
      results.push({ ...one, periodName: p.period_name });
    } catch (e) {
      results.push({ periodId: p.id, periodName: p.period_name, error: e.message, code: e.code });
      if (e.code === 'RATE' || e.code === 'NO_KEY') break;
    }
  }
  return { ok: true, results };
}

module.exports = {
  syncClosedPeriods,
  syncPeriod,
  ensureFmsColumns,
  downtimeDaysFromMinutes,
};
