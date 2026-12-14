'use strict';

const path = require('path');
const XLSX = require('xlsx');
const { parseHrWorkbookFile } = require('../services/hr/hrExcelImport');
const { parseJalaliDateString } = require('../utils/jalali');
const { listRangeEvents, filterRows } = require('../services/hr/hrDashboardStats');

const file = path.join(__dirname, '../uploads/hr-import/hr-current.xlsx');
const { employees } = parseHrWorkbookFile(file);
const start = parseJalaliDateString('1405/01/01').toISOString().slice(0, 10);
const end = parseJalaliDateString('1405/12/29').toISOString().slice(0, 10);

const exits = listRangeEvents(employees, {
  segment: 'driver',
  driverGroup: 'main',
  rangeStart: '1405/01/01',
  rangeEnd: '1405/12/29',
  kind: 'exits',
});
console.log('Driver main exits (Lefting_Date in range):', exits.length);
for (const e of exits) {
  console.log(' -', e.employeeCode, e.fullName, e.leftDateJalali);
}

const drivers = filterRows(employees, { segment: 'driver', driverGroup: 'main' });
const wb = XLSX.readFile(file);
const data = XLSX.utils.sheet_to_json(wb.Sheets.HR, { defval: '' });
const COL = 'Dim_Employee.Lefting_Date';
const DEPT = 'Dim_Employee.Departement_Title';
const POST = 'Dim_Employee.Post_Title';
const ACTIVE = 'Dim_Employee.Is_Active_Title';
const CODE = 'Dim_Employee.Employee_Code';
const NAME = 'Dim_Employee.Fullname';

function isDriverMain(row) {
  const d = String(row[DEPT] || '').trim();
  const post = String(row[POST] || '');
  return /راننده/.test(post) && (d === 'ترابری سنگین' || d === 'واحد ترابری');
}

let inactiveNoLeft = 0;
const inactiveIn1405Jalali = [];
for (const row of data) {
  if (!isDriverMain(row)) continue;
  if (String(row[ACTIVE]).trim() !== 'غیرفعال') continue;
  const leftStr = String(row[COL] ?? '').trim();
  if (!leftStr) {
    inactiveNoLeft++;
    continue;
  }
  if (/^1405[/-]/.test(leftStr)) {
    inactiveIn1405Jalali.push({
      code: String(row[CODE]).trim(),
      name: row[NAME],
      raw: leftStr,
      parsed: employees.find((e) => e.employee_code === String(row[CODE]).trim())?.left_date,
    });
  }
}

console.log('\nInactive drivers main, empty Lefting_Date:', inactiveNoLeft);
console.log('Inactive with raw Jalali 1405 left string:', inactiveIn1405Jalali.length);
console.log(inactiveIn1405Jalali.slice(0, 25));

const mdyMiss = [];
for (const row of data) {
  if (!isDriverMain(row)) continue;
  if (String(row[ACTIVE]).trim() !== 'غیرفعال') continue;
  const raw = String(row[COL] ?? '').trim();
  if (!/^\d{1,2}[/-]\d{1,2}[/-]\d{4}$/.test(raw)) continue;
  const code = String(row[CODE]).trim();
  const emp = employees.find((e) => e.employee_code === code);
  if (!emp?.left_date) continue;
  if (emp.left_date < start || emp.left_date > end) {
    mdyMiss.push({
      code,
      name: row[NAME],
      raw,
      parsed: emp.left_date,
      inRange: emp.left_date >= start && emp.left_date <= end,
    });
  }
}
console.log('\nInactive MDY left (parsed outside 1405 jalali ISO range):', mdyMiss.length);
console.log(mdyMiss.slice(0, 20));