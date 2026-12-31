'use strict';

const XLSX = require('xlsx');
const fs = require('fs');
const path = require('path');
const { gregorianToJalali, jalaliToGregorian } = require('../../utils/jalali');

const COL = {
  address: 'Dim_Employee.Address',
  birthShamsi: 'Dim_Employee.BirthDate_Shamsi',
  confirmDate: 'Dim_Employee.Confirm_Date',
  creationDate: 'Dim_Employee.Creation_Date',
  deptTitle: 'Dim_Employee.Departement_Title',
  educationDegree: 'Dim_Employee.Education_Degree',
  educationField: 'Dim_Employee.Education_Field',
  employeeCode: 'Dim_Employee.Employee_Code',
  employeeId: 'Dim_Employee.Employee_ID',
  fatherName: 'Dim_Employee.Father_Name',
  firstName: 'Dim_Employee.FirstName',
  fullName: 'Dim_Employee.Fullname',
  gender: 'Dim_Employee.Gender',
  isActive: 'Dim_Employee.Is_Active',
  isActiveTitle: 'Dim_Employee.Is_Active_Title',
  isMarried: 'Dim_Employee.Is_Married',
  lastName: 'Dim_Employee.LastName',
  leftDate: 'Dim_Employee.Lefting_Date',
  mobile: 'Dim_Employee.Mobile',
  nationalId: 'Dim_Employee.National_ID',
  orgName: 'Dim_Employee.Organization_Name',
  postTitle: 'Dim_Employee.Post_Title',
  workLocation: 'Dim_Employee.Work_Location_Title',
};

/** واحد ترابری + ترابری سنگین: راننده یا اداری (بر اساس پست)؛ سبک/خودرو شخصی → عمدتاً اداری */
const DEPT_DRIVER_MAIN = new Set(['ترابری سنگین', 'واحد ترابری']);
const DEPT_DRIVER_LIGHT = 'ترابری سبک';
const DEPT_ADMIN_FLEETS = new Set(['ترابری سبک', 'ترابری خودروهای شخصی', 'ترابری شخصی']);

/** سمت‌های صریح اداری در ترابری سنگین / واحد ترابری */
const ADMIN_POST_PATTERN =
  /کارشناس|رئیس|مدیر|معاون|اداری|فنور|فنی|متصدی|کارمند|منشی|حسابدار|سرپرست|کاردان|انبار|امور|پشتیبانی|برنامه|تدارکات|حراست|نگهبانی|مشاور/i;

function normalizePostForMatch(postTitle) {
  return str(postTitle).replace(/\s+/g, '');
}

function str(v) {
  return String(v ?? '').trim();
}

/** ISO yyyy-mm-dd بدون شیفت UTC (مهم برای ایران) */
function toIsoLocalDate(dt) {
  const y = dt.getFullYear();
  const m = dt.getMonth() + 1;
  const d = dt.getDate();
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function parseGregorianDate(raw) {
  if (raw == null || raw === '') return null;
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return toIsoLocalDate(raw);
  }
  if (typeof raw === 'number' && raw > 1000) {
    const d = XLSX.SSF.parse_date_code(raw);
    if (d) {
      const dt = new Date(d.y, d.m - 1, d.d);
      return toIsoLocalDate(dt);
    }
  }
  const s = str(raw);
  if (!s) return null;
  const jalali = /^\d{4}[/-]\d{1,2}[/-]\d{1,2}$/.test(s);
  if (jalali) {
    const [jy, jm, jd] = s.split(/[/-]/).map((x) => parseInt(x, 10));
    if (jm < 1 || jm > 12 || jd < 1 || jd > 31) return null;
    const [gy, gm, gd] = jalaliToGregorian(jy, jm, jd);
    return toIsoLocalDate(new Date(gy, gm - 1, gd));
  }
  const m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(s);
  if (m) {
    const mo = parseInt(m[1], 10);
    const da = parseInt(m[2], 10);
    const yr = parseInt(m[3], 10);
    if (mo < 1 || mo > 12 || da < 1 || da > 31) return null;
    return toIsoLocalDate(new Date(yr, mo - 1, da));
  }
  const t = Date.parse(s);
  if (!Number.isNaN(t)) return toIsoLocalDate(new Date(t));
  return null;
}

function normalizeLeftDate(hireDate, leftDate, isActive) {
  if (!leftDate) return null;
  if (isActive && leftDate) return null;
  return leftDate;
}

function rawRowObject(raw) {
  if (!raw) return null;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return typeof raw === 'object' ? raw : null;
}

/** ردیف‌هایی که قبلاً به‌خاطر تاریخ ترک کارِ قبل از استخدام دور ریخته شده‌اند */
function recoveredLeftDate(storedLeftDate, isActive, rawRow) {
  if (storedLeftDate) return storedLeftDate;
  if (isActive) return null;
  const row = rawRowObject(rawRow);
  if (!row) return null;
  return normalizeLeftDate(null, parseGregorianDate(row[COL.leftDate]), false);
}

function leftDateRecordedBeforeHire(hireDate, leftDate) {
  return Boolean(hireDate && leftDate && leftDate < hireDate);
}

function parseActive(raw, title) {
  const t = str(title);
  if (t === 'فعال') return true;
  if (t === 'غیرفعال') return false;
  const n = str(raw);
  if (n === '1' || n.toLowerCase() === 'true') return true;
  if (n === '0' || n.toLowerCase() === 'false') return false;
  return false;
}

function isAdministrativePost(postTitle) {
  const p = str(postTitle);
  if (!p) return false;
  const compact = normalizePostForMatch(p);
  return ADMIN_POST_PATTERN.test(p) || ADMIN_POST_PATTERN.test(compact);
}

function classifyPersonnel(postTitle, deptTitle) {
  const d = str(deptTitle);
  const post = str(postTitle);
  const isDriverPost = /راننده/.test(post);

  if (DEPT_DRIVER_MAIN.has(d)) {
    if (isDriverPost) return { kind: 'driver', fleet: 'main' };
    if (isAdministrativePost(post)) return { kind: 'administrative', fleet: null };
    /** پست خالی در HR اکسل برای بیشتر راننده‌هاست */
    return { kind: 'driver', fleet: 'main' };
  }
  if (DEPT_DRIVER_LIGHT === d || DEPT_ADMIN_FLEETS.has(d)) {
    if (isDriverPost && d === DEPT_DRIVER_LIGHT) {
      return { kind: 'driver', fleet: 'light' };
    }
    return { kind: 'administrative', fleet: null };
  }
  return { kind: 'administrative', fleet: null };
}

function rowToEmployee(row) {
  const employeeCode = str(row[COL.employeeCode]);
  if (!employeeCode) return null;

  const created = parseGregorianDate(row[COL.creationDate]);
  const hireDate = created;
  const isActive = parseActive(row[COL.isActive], row[COL.isActiveTitle]);
  const leftDate = normalizeLeftDate(hireDate, parseGregorianDate(row[COL.leftDate]), isActive);
  const deptTitle = str(row[COL.deptTitle]);
  const postTitle = str(row[COL.postTitle]);
  const { kind, fleet } = classifyPersonnel(postTitle, deptTitle);

  return {
    employee_code: employeeCode,
    employee_id: str(row[COL.employeeId]) || null,
    first_name: str(row[COL.firstName]) || null,
    last_name: str(row[COL.lastName]) || null,
    full_name: str(row[COL.fullName]) || null,
    father_name: str(row[COL.fatherName]) || null,
    national_id: str(row[COL.nationalId]) || null,
    mobile: str(row[COL.mobile]) || null,
    tel: str(row[COL.tel]) || null,
    address: str(row[COL.address]) || null,
    gender: str(row[COL.gender]) || null,
    department_title: deptTitle || null,
    organization_name: str(row[COL.orgName]) || null,
    post_title: postTitle || null,
    work_location_title: str(row[COL.workLocation]) || null,
    education_degree: str(row[COL.educationDegree]) || null,
    education_field: str(row[COL.educationField]) || null,
    is_active: isActive,
    is_active_title: str(row[COL.isActiveTitle]) || null,
    is_married_title: str(row[COL.isMarried]) || null,
    birth_date_shamsi: str(row[COL.birthShamsi]) || null,
    hire_date: hireDate,
    left_date: leftDate,
    personnel_kind: kind,
    driver_fleet: kind === 'driver' ? fleet : null,
    raw_row: row,
  };
}

function parseHrWorkbookFile(filePath) {
  const workbook = XLSX.readFile(filePath);
  const sheetName = workbook.SheetNames.includes('HR') ? 'HR' : workbook.SheetNames[0];
  const worksheet = workbook.Sheets[sheetName];
  const data = XLSX.utils.sheet_to_json(worksheet, { defval: '' });
  const employees = [];
  const errors = [];
  for (let i = 0; i < data.length; i++) {
    const emp = rowToEmployee(data[i]);
    if (!emp) {
      errors.push({ row: i + 2, error: 'کد پرسنلی خالی' });
      continue;
    }
    employees.push(emp);
  }
  return { employees, errors, sheetName, totalRows: data.length };
}

function jalaliYmFromIsoDate(iso) {
  if (!iso) return null;
  const [y, m, d] = iso.split('-').map((x) => parseInt(x, 10));
  const [jy, jm] = gregorianToJalali(y, m, d);
  return `${jy}-${String(jm).padStart(2, '0')}`;
}

module.exports = {
  classifyPersonnel,
  isAdministrativePost,
  toIsoLocalDate,
  COL,
  DEPT_DRIVER_MAIN,
  DEPT_DRIVER_LIGHT,
  parseHrWorkbookFile,
  rowToEmployee,
  recoveredLeftDate,
  leftDateRecordedBeforeHire,
  jalaliYmFromIsoDate,
  HR_UPLOAD_DIR: path.join(__dirname, '..', '..', 'uploads', 'hr-import'),
  HR_CURRENT_FILENAME: 'hr-current.xlsx',
};