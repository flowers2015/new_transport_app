'use strict';

function normBolNumber(raw) {
  let s = String(raw ?? '')
    .trim()
    .replace(/\s+/g, '')
    .replace(/٫/g, '.');
  if (!s) return '';
  if (/^\d+$/.test(s.replace(/\./g, ''))) {
    const digits = s.replace(/\D/g, '');
    return digits.replace(/^0+/, '') || '0';
  }
  return s;
}

function jalaliSortKey(s) {
  const m = String(s || '')
    .replace(/-/g, '/')
    .match(/(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (!m) return null;
  return `${m[1]}/${String(m[2]).padStart(2, '0')}/${String(m[3]).padStart(2, '0')}`;
}

function normBolDate(raw) {
  if (raw == null || raw === '') return null;
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const { gregorianToJalali } = require('../../utils/jalali');
    const [jy, jm, jd] = gregorianToJalali(
      raw.getFullYear(),
      raw.getMonth() + 1,
      raw.getDate()
    );
    return jalaliSortKey(`${jy}/${jm}/${jd}`);
  }
  const s = String(raw).trim().replace(/-/g, '/');
  const key = jalaliSortKey(s);
  if (key) return key;
  const num = Number(raw);
  if (Number.isFinite(num) && num > 20000 && num < 80000) {
    const XLSX = require('xlsx');
    const d = XLSX.SSF.parse_date_code(num);
    if (d) {
      const { gregorianToJalali } = require('../../utils/jalali');
      const [jy, jm, jd] = gregorianToJalali(d.y, d.m, d.d);
      return jalaliSortKey(`${jy}/${jm}/${jd}`);
    }
  }
  return null;
}

function dateInPeriod(bolDateNorm, startDate, endDate) {
  const d = jalaliSortKey(bolDateNorm);
  const a = jalaliSortKey(startDate);
  const b = jalaliSortKey(endDate);
  if (!d || !a || !b) return false;
  return d >= a && d <= b;
}

module.exports = { normBolNumber, normBolDate, jalaliSortKey, dateInPeriod };