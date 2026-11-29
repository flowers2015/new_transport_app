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

const colCache = {};

async function colsOf(table) {
  if (!colCache[table]) {
    const { rows } = await pool.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = $1`,
      [table]
    );
    colCache[table] = new Set(rows.map((r) => r.column_name));
  }
  return colCache[table];
}

async function addColumn(table, spec) {
  const name = spec.split(/\s+/)[0];
  try {
    await pool.query(`ALTER TABLE public.${table} ADD COLUMN ${spec}`);
    delete colCache[table];
    console.log(`[heavy-perf] column added: ${table}.${name}`);
  } catch (e) {
    if (e.code === '42701') return;
    console.warn(`[heavy-perf] add ${table}.${name}:`, e.code, e.message);
  }
}

async function ensureFmsColumns() {
  await addColumn('heavy_perf_vehicle_costs', 'downtime_days NUMERIC(10,2)');
  await addColumn('heavy_perf_vehicle_costs', 'downtime_hours NUMERIC(10,2)');
  await addColumn('heavy_perf_vehicle_costs', 'matched_employee_id VARCHAR(50)');
  await addColumn('heavy_perf_vehicle_costs', 'plate_digits VARCHAR(32)');
  await addColumn('heavy_perf_incidents', 'in_period_range BOOLEAN DEFAULT TRUE');
  await addColumn('heavy_perf_incidents', 'plate_digits VARCHAR(32)');
  try {
    await pool.query(`
      UPDATE public.heavy_perf_vehicle_costs
      SET plate_digits = regexp_replace(COALESCE(plate, ''), '[^0-9]', '', 'g')
      WHERE plate_digits IS NULL OR plate_digits = ''
    `);
  } catch (e) {
    console.warn('[heavy-perf] backfill vehicle plate_digits:', e.message);
  }
  try {
    await pool.query(`
      UPDATE public.heavy_perf_incidents
      SET plate_digits = regexp_replace(COALESCE(plate, ''), '[^0-9]', '', 'g')
      WHERE plate_digits IS NULL OR plate_digits = ''
    `);
  } catch (e) {
    console.warn('[heavy-perf] backfill incident plate_digits:', e.message);
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS heavy_perf_fms_sync (
      period_id VARCHAR(255) PRIMARY KEY,
      complete BOOLEAN NOT NULL DEFAULT FALSE,
      incomplete_reason VARCHAR(64),
      cost_rows INTEGER NOT NULL DEFAULT 0,
      incident_rows INTEGER NOT NULL DEFAULT 0,
      plate_count INTEGER NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS heavy_perf_fms_batch (
      period_id VARCHAR(255) NOT NULL,
      kind VARCHAR(20) NOT NULL,
      batch_key TEXT NOT NULL,
      PRIMARY KEY (period_id, kind, batch_key)
    )
  `);
  await pool.query(`
    INSERT INTO heavy_perf_fms_sync (period_id, complete, updated_at)
    SELECT DISTINCT period_id, TRUE, NOW()
    FROM heavy_perf_vehicle_costs
    ON CONFLICT (period_id) DO NOTHING
  `);
}

async function loadDoneBatches(periodId, kind) {
  const { rows } = await pool.query(
    `SELECT batch_key FROM heavy_perf_fms_batch WHERE period_id = $1 AND kind = $2`,
    [periodId, kind]
  );
  return new Set(rows.map((r) => r.batch_key));
}

async function markBatchDone(periodId, kind, key) {
  await pool.query(
    `INSERT INTO heavy_perf_fms_batch (period_id, kind, batch_key) VALUES ($1,$2,$3)
     ON CONFLICT DO NOTHING`,
    [periodId, kind, key]
  );
}

async function saveSyncState(periodId, fields) {
  await pool.query(
    `
    INSERT INTO heavy_perf_fms_sync (
      period_id, complete, incomplete_reason, cost_rows, incident_rows, plate_count, updated_at
    ) VALUES ($1,$2,$3,$4,$5,$6,NOW())
    ON CONFLICT (period_id) DO UPDATE SET
      complete = EXCLUDED.complete,
      incomplete_reason = EXCLUDED.incomplete_reason,
      cost_rows = EXCLUDED.cost_rows,
      incident_rows = EXCLUDED.incident_rows,
      plate_count = EXCLUDED.plate_count,
      updated_at = NOW()
    `,
    [
      periodId,
      Boolean(fields.complete),
      fields.incomplete_reason || null,
      fields.cost_rows || 0,
      fields.incident_rows || 0,
      fields.plate_count || 0,
    ]
  );
}

async function countPeriodRows(periodId) {
  const [c, i] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS n FROM heavy_perf_vehicle_costs WHERE period_id = $1`, [periodId]),
    pool.query(`SELECT COUNT(*)::int AS n FROM heavy_perf_incidents WHERE period_id = $1`, [periodId]),
  ]);
  return { costs: c.rows[0].n, incidents: i.rows[0].n };
}

async function upsertRow(table, conflictCols, data) {
  const cols = await colsOf(table);
  const keys = Object.keys(data).filter((k) => cols.has(k));
  if (!keys.length) {
    throw new Error(`جدول ${table} ستون قابل درج ندارد`);
  }
  const values = keys.map((k) => data[k]);
  const placeholders = keys.map((_, i) => `$${i + 1}`);
  const insertCols = [...keys];
  if (cols.has('fetched_at') && !keys.includes('fetched_at')) {
    insertCols.push('fetched_at');
    placeholders.push('NOW()');
  }
  const updates = keys
    .filter((k) => k !== 'id' && !conflictCols.includes(k))
    .map((k) => `${k} = EXCLUDED.${k}`);
  if (cols.has('fetched_at')) updates.push('fetched_at = NOW()');
  await pool.query(
    `
    INSERT INTO public.${table} (${insertCols.join(', ')})
    VALUES (${placeholders.join(', ')})
    ON CONFLICT (${conflictCols.join(', ')}) DO UPDATE SET ${updates.join(', ')}
    `,
    values
  );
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
  const { rows: empPlates } = await pool.query(
    `
    SELECT DISTINCT employee_id, TRIM(vehicle_plate) AS plate
    FROM heavy_perf_tours
    WHERE period_id = $1 AND employee_id IS NOT NULL
    `,
    [period.id]
  );

  async function persistCosts(items) {
    let n = 0;
    for (const item of items) {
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
      await upsertRow('heavy_perf_vehicle_costs', ['period_id', 'repair_center_admission_id'], {
        id: crypto.randomUUID(),
        period_id: period.id,
        plate,
        plate_digits: digits || null,
        repair_center_admission_id: admissionId,
        parts_cost: Number.isFinite(Number(item.totalPartsCost))
          ? Math.round(Number(item.totalPartsCost))
          : null,
        activities_cost: Number.isFinite(Number(item.totalActivitiesCost))
          ? Math.round(Number(item.totalActivitiesCost))
          : null,
        repair_duration_minutes: Number.isFinite(minutes) ? Math.round(minutes) : null,
        downtime_hours: hours,
        downtime_days: days,
        receiver_personnel_code: receiver || null,
        receiver_full_name: item.receiverFullName || null,
        matched_employee_id: matched,
      });
      n += 1;
    }
    return n;
  }

  async function persistIncs(items) {
    let n = 0;
    for (const item of items) {
      const plate = normalizePlate(item.plate);
      const digits = plateDigits(plate);
      const time = item.incidentTime ? new Date(item.incidentTime) : null;
      const key = `${plate}|${item.incidentTime || ''}|${item.driverPersonnelCode || ''}`;
      await upsertRow('heavy_perf_incidents', ['period_id', 'incident_key'], {
        id: crypto.randomUUID(),
        period_id: period.id,
        plate,
        plate_digits: digits || null,
        incident_key: key.slice(0, 250),
        incident_time: time && !Number.isNaN(time.getTime()) ? time.toISOString() : null,
        province_name: item.provinceName || null,
        city_name: item.cityName || null,
        damage_status_title: item.damageStatusTitle || null,
        incident_status_title: item.incidentStatusTitle || null,
        incident_status_code: item.incidentStatusCode || null,
        driver_full_name: item.driverFullName || null,
        driver_personnel_code: String(item.driverPersonnelCode || '').trim() || null,
        in_period_range: true,
      });
      n += 1;
    }
    return n;
  }

  let costN = 0;
  let incN = 0;
  let incomplete = false;
  let incompleteReason = null;
  const skipCosts = await loadDoneBatches(period.id, 'costs');
  const skipIncs = await loadDoneBatches(period.id, 'incidents');

  try {
    const costs = await fetchVehicleCosts({
      plates,
      startDate: start,
      endDate: end,
      callState: budget,
      skipKeys: skipCosts,
      onGroup: async (key, items) => {
        costN += await persistCosts(items);
        await markBatchDone(period.id, 'costs', key);
      },
    });
    if (costs.incomplete) {
      incomplete = true;
      incompleteReason = 'quota';
    } else {
      const incs = await fetchIncidents({
        plates,
        startDate: start,
        endDate: end,
        callState: budget,
        skipKeys: skipIncs,
        onGroup: async (key, items) => {
          incN += await persistIncs(items);
          await markBatchDone(period.id, 'incidents', key);
        },
      });
      if (incs.incomplete) {
        incomplete = true;
        incompleteReason = 'quota';
      }
    }
  } catch (e) {
    const counts = await countPeriodRows(period.id);
    await saveSyncState(period.id, {
      complete: false,
      incomplete_reason: e.code === 'RATE' ? 'rate' : 'error',
      cost_rows: counts.costs,
      incident_rows: counts.incidents,
      plate_count: plates.length,
    });
    throw e;
  }

  const vcCols = await colsOf('heavy_perf_vehicle_costs');
  const incCols = await colsOf('heavy_perf_incidents');
  const matchEmp = vcCols.has('matched_employee_id')
    ? 'vc.matched_employee_id = d.employee_id OR'
    : '';
  const inRange = incCols.has('in_period_range') ? 'AND COALESCE(i.in_period_range, TRUE) IS TRUE' : '';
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
              ${matchEmp}
              ${DIGITS_SQL('vc.plate')} IN (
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
              ${matchEmp}
              ${DIGITS_SQL('vc.plate')} IN (
                SELECT DISTINCT ${DIGITS_SQL('t.vehicle_plate')} FROM heavy_perf_tours t
                WHERE t.period_id = $1 AND t.employee_id = d.employee_id
                  AND NULLIF(${DIGITS_SQL('t.vehicle_plate')}, '') IS NOT NULL
              )
            )
        ) AS cost,
        (
          SELECT COUNT(*)::int FROM heavy_perf_incidents i
          WHERE i.period_id = $1 ${inRange}
            AND (
              regexp_replace(COALESCE(i.driver_personnel_code,''), '^0+', '')
                = regexp_replace(d.employee_id, '^0+', '')
              OR ${DIGITS_SQL('i.plate')} IN (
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

  const counts = await countPeriodRows(period.id);
  await saveSyncState(period.id, {
    complete: !incomplete,
    incomplete_reason: incomplete ? incompleteReason : null,
    cost_rows: counts.costs,
    incident_rows: counts.incidents,
    plate_count: plates.length,
  });

  return {
    periodId: period.id,
    plates: plates.length,
    costs: counts.costs,
    incidents: counts.incidents,
    calls: budget.used - usedBefore,
    incomplete,
    incompleteReason,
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
      `SELECT period_id, complete, cost_rows, incident_rows
       FROM heavy_perf_fms_sync
       WHERE period_id = ANY($1::varchar[])`,
      [periods.map((p) => p.id)]
    );
    for (const r of rows) existing.set(r.period_id, r);
  }

  const budget = { used: 0, max: Number(process.env.FMS_MAX_CALLS_PER_SYNC || 220) };
  const results = [];
  for (const p of periods) {
    const prev = existing.get(p.id);
    if (!force && prev && prev.complete) {
      results.push({
        periodId: p.id,
        periodName: p.period_name,
        skipped: 'already',
        costs: prev.cost_rows,
        incidents: prev.incident_rows,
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
