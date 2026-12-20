'use strict';

const XLSX = require('xlsx');
const { parseRial } = require('../driverPayroll/payrollMath');
const { normBolNumber, normBolDate } = require('./bolNorm');

const COL = {
  truckOwnership: ['مالکیت کامیون'],
  fleetGroup: ['گروه ناوگان'],
  plateSeries: ['سری پلاک'],
  truckPlate: ['پلاک کامیون'],
  driverName: ['نام راننده'],
  driverSmart: ['هوشمند راننده'],
  driverNationalId: ['کد ملی راننده'],
  bolNumber: ['شماره بارنامه'],
  bolDate: ['تاریخ'],
  issuer: ['صادر کننده'],
  rowNo: ['ردیف'],
  shippingCoCost: ['هزینه شرکت حمل'],
  baseFreight: ['کرایه پایه'],
  goodsOwner: ['صاحب کالا'],
  cargoName: ['نام محموله'],
  destCity: ['شهر مقصد'],
  originCity: ['شهر مبدا'],
  cargoValue: ['ارزش محموله'],
  cargoSender: ['فرستنده محموله'],
  insuranceVat: ['مبلغ بیمه و ارزش افزوده', 'بیمه و ارزش افزوده'],
  totalCosts: ['جمع هزینه ها', 'جمع هزینه‌ها', 'جمع هزینه ها (ریال)'],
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

function parseBolCostWorkbook(buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) throw new Error('فایل اکسل خالی است.');
  const sheet = wb.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  if (!rows.length) throw new Error('شیت بدون داده است.');

  let headerRowIdx = 0;
  for (let i = 0; i < Math.min(rows.length, 20); i++) {
    const line = (rows[i] || []).map(normHeader).join(' ');
    if (line.includes('بارنامه') && line.includes('هزینه')) {
      headerRowIdx = i;
      break;
    }
  }
  const headers = rows[headerRowIdx] || [];
  const iBol = findCol(headers, COL.bolNumber);
  const iDate = findCol(headers, COL.bolDate);
  const iTotal = findCol(headers, COL.totalCosts);
  const iBase = findCol(headers, COL.baseFreight);
  if (iBol < 0 || iTotal < 0) {
    throw new Error('ستون‌های «شماره بارنامه» و «جمع هزینه‌ها» پیدا نشد.');
  }

  const idx = (aliases) => findCol(headers, aliases);

  const out = [];
  for (let r = headerRowIdx + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const rawBol = row[iBol];
    if (rawBol == null || String(rawBol).trim() === '') continue;
    const bol_number_norm = normBolNumber(rawBol);
    if (!bol_number_norm) continue;
    const cellDate = iDate >= 0 ? row[iDate] : '';
    out.push({
      truck_ownership: idx(COL.truckOwnership) >= 0 ? String(row[idx(COL.truckOwnership)] || '').trim() : '',
      fleet_group: idx(COL.fleetGroup) >= 0 ? String(row[idx(COL.fleetGroup)] || '').trim() : '',
      plate_series: idx(COL.plateSeries) >= 0 ? String(row[idx(COL.plateSeries)] || '').trim() : '',
      truck_plate: idx(COL.truckPlate) >= 0 ? String(row[idx(COL.truckPlate)] || '').trim() : '',
      driver_name: idx(COL.driverName) >= 0 ? String(row[idx(COL.driverName)] || '').trim() : '',
      driver_smart_id: idx(COL.driverSmart) >= 0 ? String(row[idx(COL.driverSmart)] || '').trim() : '',
      driver_national_id:
        idx(COL.driverNationalId) >= 0 ? String(row[idx(COL.driverNationalId)] || '').trim() : '',
      bol_number_raw: String(rawBol).trim(),
      bol_number_norm,
      bol_date_raw: cellDate != null ? String(cellDate) : '',
      bol_date_norm: normBolDate(cellDate),
      issuer: idx(COL.issuer) >= 0 ? String(row[idx(COL.issuer)] || '').trim() : '',
      excel_row_no: idx(COL.rowNo) >= 0 ? String(row[idx(COL.rowNo)] || '').trim() : '',
      shipping_company_cost: idx(COL.shippingCoCost) >= 0 ? parseRial(row[idx(COL.shippingCoCost)]) : 0,
      base_freight: iBase >= 0 ? parseRial(row[iBase]) : 0,
      goods_owner: idx(COL.goodsOwner) >= 0 ? String(row[idx(COL.goodsOwner)] || '').trim() : '',
      cargo_name: idx(COL.cargoName) >= 0 ? String(row[idx(COL.cargoName)] || '').trim() : '',
      dest_city: idx(COL.destCity) >= 0 ? String(row[idx(COL.destCity)] || '').trim() : '',
      origin_city: idx(COL.originCity) >= 0 ? String(row[idx(COL.originCity)] || '').trim() : '',
      cargo_value: idx(COL.cargoValue) >= 0 ? parseRial(row[idx(COL.cargoValue)]) : 0,
      cargo_sender: idx(COL.cargoSender) >= 0 ? String(row[idx(COL.cargoSender)] || '').trim() : '',
      insurance_vat_amount: idx(COL.insuranceVat) >= 0 ? parseRial(row[idx(COL.insuranceVat)]) : 0,
      total_costs: parseRial(row[iTotal]),
    });
  }
  if (!out.length) throw new Error('هیچ ردیف بارنامه معتبر خوانده نشد.');
  return { rows: out, sheetName };
}

module.exports = { parseBolCostWorkbook };