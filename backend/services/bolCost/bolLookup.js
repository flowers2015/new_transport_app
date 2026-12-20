'use strict';

const pool = require('../../db');

const BOL_NORM_TOUR = `regexp_replace(
  regexp_replace(TRIM(COALESCE(t.bill_of_lading_number, '')), '\\s+', '', 'g'),
  '^0+', ''
)`;

function normNameSql(columnExpr) {
  return `lower(replace(replace(replace(TRIM(COALESCE(${columnExpr}, '')), ' ', ''), '‌', ''), E'\\t', ''))`;
}

function driverBolCombinedCte() {
  const tourName = normNameSql('t.driver_name');
  const excelName = normNameSql('b.driver_name');
  const excelName2 = normNameSql('b.driver_name');
  return `
WITH bol_agg AS (
  SELECT bol_number_norm,
         MAX(bol_number_raw) AS bol_number_raw,
         MAX(bol_date_norm) AS bol_date_norm,
         MAX(origin_city) AS origin_city,
         MAX(dest_city) AS dest_city,
         MAX(driver_name) AS driver_name,
         SUM(total_costs)::bigint AS total_costs,
         SUM(base_freight)::bigint AS base_freight
  FROM bol_cost_rows
  GROUP BY bol_number_norm
),
matched_bol AS (
  SELECT DISTINCT t.period_id, t.employee_id, b.bol_number_norm
  FROM heavy_perf_tours t
  INNER JOIN bol_agg b ON b.bol_number_norm = ${BOL_NORM_TOUR}
  WHERE t.period_id = ANY($1::varchar[])
    AND t.employee_id = ANY($2::text[])
    AND t.role = 'main'
    AND NULLIF(TRIM(t.bill_of_lading_number), '') IS NOT NULL
),
driver_alias AS (
  SELECT DISTINCT period_id, employee_id, norm_name FROM (
    SELECT t.period_id, t.employee_id, ${tourName} AS norm_name
    FROM heavy_perf_tours t
    WHERE t.period_id = ANY($1::varchar[]) AND t.employee_id = ANY($2::text[])
    UNION
    SELECT mb.period_id, mb.employee_id, ${excelName} AS norm_name
    FROM matched_bol mb
    INNER JOIN bol_agg b ON b.bol_number_norm = mb.bol_number_norm
    WHERE NULLIF(TRIM(b.driver_name), '') IS NOT NULL
  ) x
  WHERE norm_name <> ''
),
by_tour_bol AS (
  SELECT mb.period_id, mb.employee_id, mb.bol_number_norm,
         b.total_costs, b.base_freight, TRUE AS via_tour_bol
  FROM matched_bol mb
  INNER JOIN bol_agg b ON b.bol_number_norm = mb.bol_number_norm
),
by_driver_name AS (
  SELECT da.period_id, da.employee_id, b.bol_number_norm,
         b.total_costs, b.base_freight, FALSE AS via_tour_bol
  FROM driver_alias da
  INNER JOIN financial_periods fp ON fp.id = da.period_id
  INNER JOIN bol_agg b
    ON ${excelName2} = da.norm_name
   AND b.bol_date_norm IS NOT NULL
   AND REPLACE(b.bol_date_norm, '-', '/') >= REPLACE(fp.start_date::text, '-', '/')
   AND REPLACE(b.bol_date_norm, '-', '/') <= REPLACE(fp.end_date::text, '-', '/')
  WHERE NOT EXISTS (
    SELECT 1 FROM by_tour_bol bt
    WHERE bt.period_id = da.period_id
      AND bt.employee_id = da.employee_id
      AND bt.bol_number_norm = b.bol_number_norm
  )
),
combined AS (
  SELECT * FROM by_tour_bol
  UNION ALL
  SELECT * FROM by_driver_name
)
`;
}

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

async function bolTotalsByDriverTours(periodIds, employeeIds) {
  if (!periodIds?.length || !employeeIds?.length) return new Map();
  const emps = [...new Set(employeeIds.map(String))];
  const { rows } = await pool.query(
    `
    ${driverBolCombinedCte()}
    SELECT period_id, employee_id,
           COALESCE(SUM(total_costs), 0)::bigint AS total_costs,
           COALESCE(SUM(base_freight), 0)::bigint AS base_freight
    FROM combined
    GROUP BY period_id, employee_id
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

async function bolDetailLinesForDriverPeriod(employeeId, periodId) {
  const { rows } = await pool.query(
    `
    ${driverBolCombinedCte()}
    SELECT
      c.bol_number_norm,
      MAX(b.bol_number_raw) AS bol_number,
      MAX(b.bol_date_norm) AS bol_date,
      MAX(b.origin_city) AS origin_city,
      MAX(b.dest_city) AS dest_city,
      MAX(b.driver_name) AS driver_name,
      SUM(c.total_costs)::bigint AS total_costs,
      SUM(c.base_freight)::bigint AS base_freight,
      BOOL_OR(c.via_tour_bol) AS via_tour_bol
    FROM combined c
    INNER JOIN bol_agg b ON b.bol_number_norm = c.bol_number_norm
    GROUP BY c.bol_number_norm
    ORDER BY MAX(b.bol_date_norm) DESC NULLS LAST, c.bol_number_norm
    `,
    [[periodId], [employeeId]]
  );
  return rows.map((r) => {
    const base = Number(r.base_freight) || 0;
    const total = Number(r.total_costs) || 0;
    return {
      bolNumber: r.bol_number || '',
      bolDate: r.bol_date || '',
      driverName: r.driver_name || '',
      originCity: r.origin_city || '',
      destCity: r.dest_city || '',
      baseFreightRial: base,
      totalCostsRial: total,
      incomeFromRentRial: base + total,
      viaTourBol: Boolean(r.via_tour_bol),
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