'use strict';

function parseRial(v) {
  if (v == null || v === '') return 0;
  const s = String(v).replace(/,/g, '').replace(/[^\d.-]/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

function normPersonnelCode(raw) {
  const s = String(raw ?? '').trim();
  const digits = s.replace(/[^\d]/g, '');
  if (digits) {
    const stripped = digits.replace(/^0+/, '');
    return stripped || '0';
  }
  return s.replace(/^0+/, '') || s;
}

/** بیمه ستون = ۷٪ سهم کارگر؛ سهم کارفرما = همان پایه × ۲۳٪ → employee7 * 23/7 */
function calcEmployerInsurance23(employeeInsurance7) {
  const e7 = Number(employeeInsurance7) || 0;
  if (e7 <= 0) return 0;
  return Math.round((e7 * 23) / 7);
}

function calcCompanyGrossPay(grossSalaryBenefits, employeeInsurance7) {
  const gross = Number(grossSalaryBenefits) || 0;
  const emp23 = calcEmployerInsurance23(employeeInsurance7);
  return gross + emp23;
}

module.exports = {
  parseRial,
  normPersonnelCode,
  calcEmployerInsurance23,
  calcCompanyGrossPay,
};