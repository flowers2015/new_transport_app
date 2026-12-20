'use strict';

const pool = require('../../db');

/** تجمیع دوره‌ای: تاریخ بارنامه داخل بازه start/end دوره مالی */
async function bolTotalsByPeriodDate(periodIds) {
  if (!periodIds?.length) return new Map();
  const { rows } = await pool.query(
    `
    SELECT fp.id AS period_id,
           COALESCE(SUM(b.total_costs), 0)::bigint AS total_costs,
           COALESCE(SUM(b.base_freight), 0)::bigint AS base_freight
    FROM financial_periods fp
    LEFT JOIN bol_cost_rows b
      ON b.bol_date_norm IS NOT NULL
     AND REPLACE(b.bol_date_norm, '-', '/') >= REPLACE(fp.start_date::text, '-', '/')
     AND REPLACE(b.bol_date_norm, '-', '/') <= REPLACE(fp.end_date::text, '-', '/')
    WHERE fp.id = ANY($1::varchar[])
    GROUP BY fp.id
    `,
    [periodIds]
  );
  const map = new Map();
  for (const r of rows) {
    const total = Number(r.total_costs) || 0;
    const base = Number(r.base_freight) || 0;
    map.set(r.period_id, {
      bolSheetCostRial: total,
      incomeFromRentRial: total + base,
    });
  }
  return map;
}

/** پروفایل راننده: تطبیق شماره بارنامه با تورهای همان دوره در بایگانی سنگین */
async function bolTotalsByDriverTours(periodIds, employeeIds) {
  if (!periodIds?.length || !employeeIds?.length) return new Map();
  const emps = [...new Set(employeeIds.map(String))];
  const { rows } = await pool.query(
    `
    SELECT t.period_id,
           t.employee_id,
           COALESCE(SUM(b.total_costs), 0)::bigint AS total_costs,
           COALESCE(SUM(b.base_freight), 0)::bigint AS base_freight
    FROM heavy_perf_tours t
    INNER JOIN (
      SELECT bol_number_norm,
             SUM(total_costs)::bigint AS total_costs,
             SUM(base_freight)::bigint AS base_freight
      FROM bol_cost_rows
      GROUP BY bol_number_norm
    ) b
      ON b.bol_number_norm = regexp_replace(
           regexp_replace(TRIM(COALESCE(t.bill_of_lading_number, '')), '\\s+', '', 'g'),
           '^0+', ''
         )
    WHERE t.period_id = ANY($1::varchar[])
      AND t.employee_id = ANY($2::text[])
      AND t.role = 'main'
      AND NULLIF(TRIM(t.bill_of_lading_number), '') IS NOT NULL
      AND NULLIF(regexp_replace(TRIM(t.bill_of_lading_number), '\\s+', '', 'g'), '') IS NOT NULL
    GROUP BY t.period_id, t.employee_id
    `,
    [periodIds, emps]
  );
  const map = new Map();
  for (const r of rows) {
    const total = Number(r.total_costs) || 0;
    const base = Number(r.base_freight) || 0;
    map.set(`${r.period_id}::${r.employee_id}`, {
      bolSheetCostRial: total,
      incomeFromRentRial: total + base,
    });
  }
  return map;
}

function getBolForDriver(map, periodId, employeeId) {
  return map.get(`${periodId}::${employeeId}`) || null;
}

function getBolForPeriod(map, periodId) {
  return map.get(periodId) || { bolSheetCostRial: 0, incomeFromRentRial: 0 };
}

/** ریز بارنامه‌های تطبیق‌داده‌شده با تورهای راننده در همان دوره */
async function bolDetailLinesForDriverPeriod(employeeId, periodId) {
  const { rows } = await pool.query(
    `
    SELECT
      MAX(b.bol_number_raw) AS bol_number,
      MAX(b.bol_date_norm) AS bol_date,
      MAX(b.origin_city) AS origin_city,
      MAX(b.dest_city) AS dest_city,
      SUM(b.base_freight)::bigint AS base_freight,
      SUM(b.total_costs)::bigint AS total_costs
    FROM heavy_perf_tours t
    INNER JOIN bol_cost_rows b
      ON b.bol_number_norm = regexp_replace(
           regexp_replace(TRIM(COALESCE(t.bill_of_lading_number, '')), '\\s+', '', 'g'),
           '^0+', ''
         )
    WHERE t.period_id = $1
      AND t.employee_id = $2
      AND t.role = 'main'
      AND NULLIF(TRIM(t.bill_of_lading_number), '') IS NOT NULL
    GROUP BY b.bol_number_norm
    ORDER BY MAX(b.bol_date_norm) DESC NULLS LAST, b.bol_number_norm
    `,
    [periodId, employeeId]
  );
  return rows.map((r) => {
    const base = Number(r.base_freight) || 0;
    const total = Number(r.total_costs) || 0;
    return {
      bolNumber: r.bol_number || '',
      bolDate: r.bol_date || '',
      originCity: r.origin_city || '',
      destCity: r.dest_city || '',
      baseFreightRial: base,
      totalCostsRial: total,
      incomeFromRentRial: base + total,
    };
  });
}

module.exports = {
  bolTotalsByPeriodDate,
  bolTotalsByDriverTours,
  getBolForDriver,
  getBolForPeriod,
  bolDetailLinesForDriverPeriod,
};