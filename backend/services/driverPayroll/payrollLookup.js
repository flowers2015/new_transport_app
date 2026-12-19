'use strict';

const pool = require('../../db');

async function payrollMapForEmployees(periodIds, employeeIds) {
  if (!periodIds?.length || !employeeIds?.length) return new Map();
  const norms = [
    ...new Set(employeeIds.map((e) => String(e).replace(/^0+/, '') || String(e))),
  ];
  const { rows } = await pool.query(
    `
    SELECT financial_period_id, personnel_code_norm,
           gross_salary_benefits, insurance_employee_7, insurance_employer_23, company_gross_pay
    FROM driver_payroll_rows
    WHERE financial_period_id = ANY($1::varchar[])
      AND personnel_code_norm = ANY($2::text[])
    `,
    [periodIds, norms]
  );
  const map = new Map();
  for (const r of rows) {
    map.set(`${r.financial_period_id}::${r.personnel_code_norm}`, {
      companyGrossPayRial: Number(r.company_gross_pay) || 0,
      grossSalaryBenefitsRial: Number(r.gross_salary_benefits) || 0,
      insuranceEmployer23Rial: Number(r.insurance_employer_23) || 0,
    });
  }
  return map;
}

function getPayrollForRow(map, periodId, employeeId) {
  const norm = String(employeeId || '').replace(/^0+/, '') || String(employeeId);
  return map.get(`${periodId}::${norm}`) || null;
}

/** جمع ناخالص شرکت برای رانندگان همان دوره در بایگانی عملکرد سنگین (کل + تفکیک دسته) */
async function payrollSumJoinedHeavyPerf(periodIds) {
  if (!periodIds?.length) return new Map();
  const { rows } = await pool.query(
    `
    SELECT pr.financial_period_id AS period_id,
           COALESCE(dp.dominant_category, '') AS dominant_category,
           COALESCE(SUM(pr.company_gross_pay), 0)::bigint AS total_company_gross
    FROM driver_payroll_rows pr
    INNER JOIN heavy_perf_driver_periods dp
      ON dp.period_id = pr.financial_period_id
     AND regexp_replace(COALESCE(dp.employee_id, ''), '^0+', '') = pr.personnel_code_norm
    WHERE pr.financial_period_id = ANY($1::varchar[])
    GROUP BY pr.financial_period_id, dp.dominant_category
    `,
    [periodIds]
  );
  const map = new Map();
  for (const r of rows) {
    const periodId = r.period_id;
    const amt = Number(r.total_company_gross) || 0;
    map.set(`${periodId}::all`, (map.get(`${periodId}::all`) || 0) + amt);
    const cat = String(r.dominant_category || '').trim();
    if (cat === 'تریلی' || cat === 'ده چرخ') {
      map.set(`${periodId}::${cat}`, (map.get(`${periodId}::${cat}`) || 0) + amt);
    }
  }
  return map;
}

function fleetPayrollTotal(map, periodId, fleetCat) {
  const cat = fleetCat || 'all';
  return map.get(`${periodId}::${cat}`) ?? map.get(`${periodId}::all`) ?? 0;
}

module.exports = {
  payrollMapForEmployees,
  getPayrollForRow,
  payrollSumJoinedHeavyPerf,
  fleetPayrollTotal,
};