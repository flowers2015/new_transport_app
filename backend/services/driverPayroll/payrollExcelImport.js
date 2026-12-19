'use strict';

const XLSX = require('xlsx');
const {
  parseRial,
  normPersonnelCode,
  calcEmployerInsurance23,
  calcCompanyGrossPay,
} = require('./payrollMath');

const COL = {
  personnelCode: ['شماره پرسنل', 'کد پرسنل', 'کد پرسنلی'],
  driverName: ['نام پرسنل', 'نام و نام خانوادگی', 'نام راننده'],
  gross: ['جمع حقوق و مزایا', 'جمع حقوق ومزایا'],
  insurance: ['بیمه تامین اجتماعی', 'بیمه تأمین اجتماعی', 'تامین اجتماعی'],
  deductions: ['جمع کسورات'],
  net: ['جمع خالص پرداختی', 'خالص پرداختی'],
};

function normHeader(h) {
  return String(h || '')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/‌/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function findCol(headers, aliases) {
  const map = new Map(headers.map((h, i) => [normHeader(h), i]));
  for (const a of aliases) {
    const key = normHeader(a);
    if (map.has(key)) return map.get(key);
    for (const [h, idx] of map) {
      if (h.includes(key) || key.includes(h)) return idx;
    }
  }
  return -1;
}

function parsePayrollWorkbook(buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: false });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) throw new Error('فایل اکسل خالی است.');
  const sheet = wb.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  if (!rows.length) throw new Error('شیت بدون داده است.');

  let headerRowIdx = 0;
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const line = (rows[i] || []).map(normHeader).join(' ');
    if (line.includes('پرسنل') && (line.includes('حقوق') || line.includes('بیمه'))) {
      headerRowIdx = i;
      break;
    }
  }
  const headers = rows[headerRowIdx] || [];
  const iCode = findCol(headers, COL.personnelCode);
  const iName = findCol(headers, COL.driverName);
  const iGross = findCol(headers, COL.gross);
  const iIns = findCol(headers, COL.insurance);
  const iDed = findCol(headers, COL.deductions);
  const iNet = findCol(headers, COL.net);

  if (iCode < 0 || iGross < 0) {
    throw new Error('ستون‌های «شماره پرسنل» و «جمع حقوق و مزایا» پیدا نشد.');
  }
  if (iIns < 0) {
    throw new Error('ستون «بیمه تامین اجتماعی» پیدا نشد.');
  }

  const out = [];
  for (let r = headerRowIdx + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const rawCode = row[iCode];
    if (rawCode == null || String(rawCode).trim() === '') continue;
    const personnel_code_norm = normPersonnelCode(rawCode);
    if (!personnel_code_norm) continue;
    const gross = parseRial(row[iGross]);
    const ins7 = parseRial(row[iIns]);
    const emp23 = calcEmployerInsurance23(ins7);
    const companyGross = calcCompanyGrossPay(gross, ins7);
    out.push({
      personnel_code_raw: String(rawCode).trim(),
      personnel_code_norm,
      driver_name: iName >= 0 ? String(row[iName] || '').trim() : '',
      gross_salary_benefits: gross,
      insurance_employee_7: ins7,
      total_deductions: iDed >= 0 ? parseRial(row[iDed]) : 0,
      net_pay: iNet >= 0 ? parseRial(row[iNet]) : 0,
      insurance_employer_23: emp23,
      company_gross_pay: companyGross,
    });
  }
  if (!out.length) throw new Error('هیچ ردیف پرسنلی معتبر خوانده نشد.');
  return { rows: out, sheetName };
}

module.exports = { parsePayrollWorkbook, normPersonnelCode };