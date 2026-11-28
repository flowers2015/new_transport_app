const crypto = require('crypto');
const pool = require('../../db');

const MIN_PEERS = 8;

function n(v) {
  const x = Number(v);
  return Number.isFinite(x) ? Math.round(x) : 0;
}

function vehicleCategory(raw) {
  const v = String(raw || '').toLowerCase();
  if (!v) return 'نامشخص';
  if (v.includes('ده چرخ') || v.includes('دهچرخ') || v.includes('10 چرخ') || v.includes('ده‌چرخ')) {
    return 'ده چرخ';
  }
  if (v.includes('تریلی') || v.includes('تریلر') || v.includes('کشنده') || v.includes('مینی')) {
    return 'تریلی';
  }
  return 'نامشخص';
}

function tourKilometers(row) {
  const stored = n(row.total_kilometers);
  if (stored > 0) return stored;
  return n(row.approved_kilometers) + n(row.excess_kilometers) + n(row.depot_total_mileage || 0);
}

function helperCostOf(row) {
  const stored = n(row.helper_driver_cost);
  const parts =
    n(row.helper_driver_allowance) +
    n(row.helper_driver_food_cost) +
    n(row.helper_driver_excess_mission_cost);
  return stored > 0 ? stored : parts;
}

function commissionOrAllowance(row) {
  const tour = n(row.tour_cost);
  const fixed = n(row.fixed_allowance);
  return tour > 0 ? tour : fixed;
}

function bandFromPercentile(p, eligible) {
  if (!eligible || p == null) return null;
  if (p >= 75) return 'عالی';
  if (p >= 50) return 'خوب';
  if (p >= 25) return 'متوسط';
  return 'ضعیف';
}

function newId() {
  return crypto.randomUUID();
}

function shortDate(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (!s) return null;
  const m = s.match(/(\d{4}[/-]\d{1,2}[/-]\d{1,2})/);
  if (m) return m[1].replace(/-/g, '/').slice(0, 16);
  return s.slice(0, 32);
}

async function rebuildPeriod(periodId, clientOrPool = pool) {
  const ownClient = clientOrPool === pool;
  const client = ownClient ? await pool.connect() : clientOrPool;
  try {
    if (ownClient) await client.query('BEGIN');

    const periodRes = await client.query(
      `SELECT id, period_name, start_date, end_date, status
       FROM financial_periods WHERE id = $1`,
      [periodId]
    );
    if (!periodRes.rowCount) {
      throw new Error('دوره یافت نشد');
    }
    const period = periodRes.rows[0];
    if (period.status !== 'closed' && period.status !== 'archived') {
      await client.query(`DELETE FROM heavy_perf_tours WHERE period_id = $1`, [periodId]);
      await client.query(`DELETE FROM heavy_perf_driver_periods WHERE period_id = $1`, [periodId]);
      if (ownClient) await client.query('COMMIT');
      return { periodId, tours: 0, drivers: 0, skipped: 'not_closed' };
    }

    const calcRes = await client.query(
      `
      SELECT
        dc.*,
        d.name AS joined_driver_name,
        d.employee_id AS joined_employee_id,
        fa.announcement_code,
        fa.loading_date,
        fa.line_type,
        COALESCE(NULLIF(TRIM(fa.vehicle_type), ''), NULLIF(TRIM(dc.vehicle_code), ''), '') AS resolved_vehicle_type
      FROM driver_calculations dc
      LEFT JOIN drivers d ON d.id::text = dc.driver_id::text
      LEFT JOIN freight_announcements fa ON fa.id = dc.announcement_id
      WHERE dc.period_id = $1
      `,
      [periodId]
    );

    const overspeedByCalc = new Map();
    try {
      const gpsExists = await client.query(
        `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'gps_tour_snapshots'`
      );
      if (gpsExists.rowCount) {
        const gpsRes = await client.query(
          `
          SELECT gts.driver_calculation_id AS calc_id,
                 MAX(COALESCE(gtd.overspeed_rule_count, gt.overspeed_count_events, 0))::int AS overspeed
          FROM gps_tour_snapshots gts
          LEFT JOIN gps_tours gt ON gt.id = gts.gps_tour_id
          LEFT JOIN gps_tour_details gtd ON gtd.tour_id = gts.gps_tour_id
          WHERE gts.driver_calculation_id IS NOT NULL
          GROUP BY gts.driver_calculation_id
          `
        );
        for (const g of gpsRes.rows) overspeedByCalc.set(String(g.calc_id), n(g.overspeed));
      }
    } catch (e) {
      console.warn('⚠️ [heavy-perf] GPS events skipped:', e.message);
    }

    await client.query(`DELETE FROM heavy_perf_tours WHERE period_id = $1`, [periodId]);
    await client.query(`DELETE FROM heavy_perf_driver_periods WHERE period_id = $1`, [periodId]);

    const insertTour = `
      INSERT INTO heavy_perf_tours (
        id, period_id, source_calculation_id, announcement_id, announcement_code, role,
        driver_id, employee_id, driver_name, vehicle_plate, vehicle_code, vehicle_type, vehicle_category,
        bill_of_lading_date, bill_of_lading_number, loading_date, destinations, line_type,
        kilometers, approved_kilometers, excess_kilometers,
        has_return, has_return_bill, has_helper,
        tour_total_cost, paid_to_driver_rial,
        food_cost, fuel_cost, toll_cost, loading_cost,
        return_cargo_cost, return_inter_branch_cost, return_bill_cost,
        multi_unload_cost, excess_mission_cost, helper_cost, bill_of_lading_cost,
        commission_or_allowance,
        event_overspeed_count, event_offroute_count, events_json
      ) VALUES (
        $1,$2,$3,$4,$5,$6,
        $7,$8,$9,$10,$11,$12,$13,
        $14,$15,$16,$17,$18,
        $19,$20,$21,
        $22,$23,$24,
        $25,$26,
        $27,$28,$29,$30,
        $31,$32,$33,
        $34,$35,$36,$37,
        $38,
        $39,$40,$41::jsonb
      )
    `;

    let tourCount = 0;
    for (const row of calcRes.rows) {
      const helperAmt = helperCostOf(row);
      const totalCost = n(row.total_cost);
      const km = tourKilometers(row);
      const cat = vehicleCategory(row.resolved_vehicle_type || row.vehicle_type);
      const hasReturn = n(row.return_cargo_cost) + n(row.return_inter_branch_cargo_cost) > 0;
      const hasReturnBill = n(row.return_bill_of_lading_cost) > 0;
      const hasHelper = Boolean(
        helperAmt > 0 ||
          String(row.helper_driver_employee_id || row.helper_driver_id || '').trim()
      );
      const overspeed = n(overspeedByCalc.get(String(row.id)));
      const dest =
        row.destinations == null
          ? ''
          : typeof row.destinations === 'string'
            ? row.destinations
            : JSON.stringify(row.destinations);
      const mainPaid = Math.max(0, totalCost - helperAmt);
      const emp = String(row.joined_employee_id || row.employee_id || '').trim() || null;

      if (emp) {
        await client.query(insertTour, [
          newId(),
          periodId,
          row.id,
          row.announcement_id || null,
          row.announcement_code || null,
          'main',
          row.driver_id || null,
          emp,
          row.joined_driver_name || row.driver_name || null,
          row.vehicle_plate || null,
          row.vehicle_code || null,
          row.resolved_vehicle_type || null,
          cat,
          shortDate(row.bill_of_lading_date),
          row.bill_of_lading_number || null,
          shortDate(row.loading_date),
          dest,
          row.line_type || null,
          km,
          n(row.approved_kilometers),
          n(row.excess_kilometers),
          hasReturn,
          hasReturnBill,
          hasHelper,
          totalCost,
          mainPaid,
          n(row.food_cost),
          n(row.fuel_cost),
          n(row.toll_cost),
          n(row.loading_cost),
          n(row.return_cargo_cost),
          n(row.return_inter_branch_cargo_cost),
          n(row.return_bill_of_lading_cost),
          n(row.multi_unload_cost),
          n(row.excess_mission_cost),
          helperAmt,
          n(row.bill_of_lading_cost),
          commissionOrAllowance(row),
          overspeed,
          0,
          JSON.stringify({ overspeed, offroute: 0, source: overspeed ? 'gps_tour_details' : null }),
        ]);
        tourCount += 1;
      }

      const helperEmp = String(row.helper_driver_employee_id || '').trim();
      if (helperEmp) {
        const helperKm = n(row.helper_driver_excess_kilometers);
        await client.query(insertTour, [
          newId(),
          periodId,
          row.id,
          row.announcement_id || null,
          row.announcement_code || null,
          'helper',
          row.helper_driver_id || null,
          helperEmp,
          row.helper_driver_name || null,
          row.vehicle_plate || null,
          row.vehicle_code || null,
          row.resolved_vehicle_type || null,
          cat,
          shortDate(row.bill_of_lading_date),
          row.bill_of_lading_number || null,
          shortDate(row.loading_date),
          dest,
          row.line_type || null,
          helperKm,
          0,
          helperKm,
          hasReturn,
          hasReturnBill,
          true,
          0,
          helperAmt,
          n(row.helper_driver_food_cost),
          0,
          0,
          0,
          0,
          0,
          0,
          0,
          n(row.helper_driver_excess_mission_cost),
          0,
          0,
          n(row.helper_driver_allowance),
          0,
          0,
          JSON.stringify({ overspeed: 0, offroute: 0, source: 'helper_row' }),
        ]);
        tourCount += 1;
      }
    }

    const aggRes = await client.query(
      `
      SELECT
        employee_id,
        MAX(driver_id) AS driver_id,
        MAX(driver_name) AS driver_name,
        COUNT(*) FILTER (WHERE role = 'main')::int AS tour_count,
        COUNT(*) FILTER (WHERE role = 'helper')::int AS helper_tour_count,
        COALESCE(SUM(kilometers) FILTER (WHERE role = 'main'), 0)::int AS kilometers,
        COALESCE(SUM(kilometers) FILTER (WHERE role = 'helper'), 0)::int AS helper_kilometers,
        COUNT(*) FILTER (WHERE role = 'main' AND has_return)::int AS return_tour_count,
        COALESCE(SUM(paid_to_driver_rial), 0)::int AS paid_to_driver_rial,
        COUNT(DISTINCT NULLIF(TRIM(vehicle_plate), ''))::int AS plate_count,
        STRING_AGG(DISTINCT NULLIF(TRIM(vehicle_plate), ''), '، ') AS plates,
        COALESCE(SUM(event_overspeed_count) FILTER (WHERE role = 'main'), 0)::int AS event_overspeed_count,
        COALESCE(SUM(event_offroute_count) FILTER (WHERE role = 'main'), 0)::int AS event_offroute_count,
        COUNT(*) FILTER (WHERE role = 'main' AND vehicle_category = 'تریلی')::int AS trailer_tours,
        COUNT(*) FILTER (WHERE role = 'main' AND vehicle_category = 'ده چرخ')::int AS ten_tours
      FROM heavy_perf_tours
      WHERE period_id = $1 AND employee_id IS NOT NULL AND TRIM(employee_id) <> ''
      GROUP BY employee_id
      `,
      [periodId]
    );

    const driverRows = aggRes.rows.map((r) => {
      const mainTours = n(r.tour_count);
      const trailer = n(r.trailer_tours);
      const ten = n(r.ten_tours);
      let dominant = 'نامشخص';
      let mixed = false;
      if (trailer > 0 && ten > 0) mixed = true;
      if (mainTours > 0) {
        if (trailer >= ten && trailer > 0) dominant = 'تریلی';
        else if (ten > trailer) dominant = 'ده چرخ';
      }
      const km = n(r.kilometers);
      return {
        ...r,
        dominant_category: dominant,
        is_mixed_category: mixed,
        km_per_tour: mainTours > 0 ? Math.round(km / mainTours) : 0,
        return_tour_percent: mainTours > 0 ? Math.round((n(r.return_tour_count) / mainTours) * 1000) / 10 : 0,
      };
    });

    const byCat = new Map();
    for (const r of driverRows) {
      if (r.dominant_category === 'نامشخص' || n(r.tour_count) === 0) continue;
      if (!byCat.has(r.dominant_category)) byCat.set(r.dominant_category, []);
      byCat.get(r.dominant_category).push(r);
    }
    for (const [, list] of byCat) {
      list.sort((a, b) => n(b.kilometers) - n(a.kilometers));
      const eligible = list.length >= MIN_PEERS;
      const denom = Math.max(list.length - 1, 1);
      list.forEach((r, idx) => {
        r.peer_count = list.length;
        r.rank_eligible = eligible;
        if (!eligible) {
          r.percentile = null;
          r.band = null;
          return;
        }
        r.percentile = Math.round((1 - idx / denom) * 1000) / 10;
        r.band = bandFromPercentile(r.percentile, true);
      });
    }

    for (const r of driverRows) {
      await client.query(
        `
        INSERT INTO heavy_perf_driver_periods (
          id, period_id, employee_id, driver_id, driver_name,
          dominant_category, is_mixed_category,
          tour_count, helper_tour_count, kilometers, helper_kilometers, km_per_tour,
          return_tour_count, return_tour_percent, paid_to_driver_rial,
          plate_count, plates,
          event_overspeed_count, event_offroute_count,
          peer_count, percentile, band, rank_eligible
        ) VALUES (
          $1,$2,$3,$4,$5,
          $6,$7,
          $8,$9,$10,$11,$12,
          $13,$14,$15,
          $16,$17,
          $18,$19,
          $20,$21,$22,$23
        )
        `,
        [
          newId(),
          periodId,
          r.employee_id,
          r.driver_id || null,
          r.driver_name || null,
          r.dominant_category,
          r.is_mixed_category,
          n(r.tour_count),
          n(r.helper_tour_count),
          n(r.kilometers),
          n(r.helper_kilometers),
          n(r.km_per_tour),
          n(r.return_tour_count),
          r.return_tour_percent,
          n(r.paid_to_driver_rial),
          n(r.plate_count),
          r.plates || null,
          n(r.event_overspeed_count),
          n(r.event_offroute_count),
          n(r.peer_count),
          r.percentile == null ? null : r.percentile,
          r.band || null,
          Boolean(r.rank_eligible),
        ]
      );
    }

    if (ownClient) await client.query('COMMIT');
    return { periodId, tours: tourCount, drivers: driverRows.length };
  } catch (err) {
    if (ownClient) await client.query('ROLLBACK');
    throw err;
  } finally {
    if (ownClient) client.release();
  }
}

async function rebuildAllClosedPeriods() {
  const { rows } = await pool.query(
    `SELECT id FROM financial_periods
     WHERE status IN ('closed', 'archived')
     ORDER BY closed_at ASC NULLS LAST, start_date ASC`
  );
  const results = [];
  for (const p of rows) {
    results.push(await rebuildPeriod(p.id));
  }
  const stale = await pool.query(
    `DELETE FROM heavy_perf_tours t
     WHERE NOT EXISTS (
       SELECT 1 FROM financial_periods fp
       WHERE fp.id = t.period_id AND fp.status IN ('closed', 'archived')
     )`
  );
  await pool.query(
    `DELETE FROM heavy_perf_driver_periods d
     WHERE NOT EXISTS (
       SELECT 1 FROM financial_periods fp
       WHERE fp.id = d.period_id AND fp.status IN ('closed', 'archived')
     )`
  );
  return {
    periods: results.length,
    tours: results.reduce((s, r) => s + (r.tours || 0), 0),
    drivers: results.reduce((s, r) => s + (r.drivers || 0), 0),
    staleToursRemoved: stale.rowCount,
  };
}

async function clearPeriod(periodId) {
  await pool.query(`DELETE FROM heavy_perf_tours WHERE period_id = $1`, [periodId]);
  await pool.query(`DELETE FROM heavy_perf_driver_periods WHERE period_id = $1`, [periodId]);
}

module.exports = {
  rebuildPeriod,
  rebuildAllClosedPeriods,
  clearPeriod,
  MIN_PEERS,
};
