const pool = require('../db'); // Assuming a db connection pool is exported from ../db.js
const crypto = require('crypto');

let freightHelperDriverColsReady = false;
async function ensureFreightHelperDriverColumns(db = pool) {
  if (freightHelperDriverColsReady) return;
  await db.query(`
    ALTER TABLE freight_announcements
      ADD COLUMN IF NOT EXISTS helper_driver_id VARCHAR(255),
      ADD COLUMN IF NOT EXISTS helper_driver_name VARCHAR(255),
      ADD COLUMN IF NOT EXISTS helper_driver_employee_id VARCHAR(255),
      ADD COLUMN IF NOT EXISTS helper_driver_contact VARCHAR(255)
  `);
  freightHelperDriverColsReady = true;
}
const {
  logFreightHistory,
  compareObjects,
  compareDestinations,
  calculateTotalFreightCost,
  generateChangeDescription
} = require('../services/freightHistoryService');
const { formatJalali, parseJalaliDateString, jalaliToGregorian, timestampToJalaliDate, validateJalaliDateString } = require('../utils/jalali');
const { logAdminAction } = require('./userManagementController');
const {
  assertIntakeUnlockedForTransport,
  isEnteringTransportIntake,
  INTAKE_LOCK_MESSAGE,
} = require('../services/freightIntakeLockService');
const { ensureJalaliDateColumns } = require('../services/ensureJalaliDateColumns');
const {
  joinAnnouncementNotes,
  partitionNotesForDestinationSplit,
} = require('../utils/announcementNotes');
const {
  warehouseMatchesAnnouncement,
  isWarehouseKeeperRole,
  isIceCreamOpenLoading,
} = require('../utils/warehouseLoading');
const {
  DAIRY_LINE_TYPES_SQL,
  normalizeFreightLineTypeKey,
  normalizeFreightAnnouncementStatus,
  lineTypeSqlAliases,
  allLineTypeSqlValues,
  formatFreightLineTypeFa,
  isDairyLineTypeValue,
  isIceCreamLineType,
  isDairyOrAmbientLineType,
  isPlannerFullEditStatus,
  resolveAssignmentQueueFromLineType,
  statusMatchesAny,
} = require('../utils/freightEnums');

const CHANGE_REQUESTED_STATUSES = ['ChangeRequested', 'درخواست تغییر'];
const ARCHIVED_STATUS_CANDIDATES = ['Archived', 'بایگانی شده'];

/** یک‌بار در عمر پروسس — جلوگیری از ALTER تکراری روی هر GET/POST */
let freightListSchemaReady = false;
let financeDispositionSchemaReady = false;
let hasOriginalCreatorColCache = null;
let usersNameColumnCache = null;
let hasIsReannouncementColCache = null;
let destinationSortOrderColumnCache = null;

async function resolveUsersDisplayNameColumn() {
  if (usersNameColumnCache) return usersNameColumnCache;
  try {
    const columnCheck = await pool.query(`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_name = 'users'
        AND column_name IN ('full_name', 'name')
    `);
    const hasFullName = columnCheck.rows.some((r) => r.column_name === 'full_name');
    const hasName = columnCheck.rows.some((r) => r.column_name === 'name');
    usersNameColumnCache = hasFullName ? 'full_name' : hasName ? 'name' : 'username';
  } catch (_) {
    usersNameColumnCache = 'username';
  }
  return usersNameColumnCache;
}

async function fetchDestinationsWithCreators(clientOrPool, announcementId) {
  const db = clientOrPool || pool;
  const nameColumn = await resolveUsersDisplayNameColumn();
  const hasOrig = await hasDestinationOriginalCreatorColumn(db);
  const orderSql = 'ORDER BY created_at ASC';
  try {
    if (hasOrig) {
      const destResult = await db.query(
        `SELECT
           d.*,
           u_orig.id AS original_creator_user_id,
           u_orig.${nameColumn} AS original_creator_full_name,
           u_orig.username AS original_creator_username
         FROM freight_destinations d
         LEFT JOIN users u_orig ON u_orig.id = d.original_created_by_user_id
         WHERE d.freight_announcement_id = $1
         ORDER BY COALESCE(d.sort_order, 999999) ASC, d.created_at ASC`,
        [announcementId]
      );
      return destResult.rows;
    }
    const destResult = await db.query(
      `SELECT *
       FROM freight_destinations
       WHERE freight_announcement_id = $1
       ORDER BY COALESCE(sort_order, 999999) ASC, created_at ASC`,
      [announcementId]
    );
    return destResult.rows;
  } catch (err) {
    console.warn('⚠️ [fetchDestinationsWithCreators] fallback without sort_order:', err.message);
    if (hasOrig) {
      const destResult = await db.query(
        `SELECT
           d.*,
           u_orig.id AS original_creator_user_id,
           u_orig.${nameColumn} AS original_creator_full_name,
           u_orig.username AS original_creator_username
         FROM freight_destinations d
         LEFT JOIN users u_orig ON u_orig.id = d.original_created_by_user_id
         WHERE d.freight_announcement_id = $1
         ${orderSql}`,
        [announcementId]
      );
      return destResult.rows;
    }
    const destResult = await db.query(
      `SELECT * FROM freight_destinations WHERE freight_announcement_id = $1 ${orderSql}`,
      [announcementId]
    );
    return destResult.rows;
  }
}

async function attachAnnouncementCreatorFields(clientOrPool, announcement) {
  if (!announcement) return announcement;
  const nameColumn = await resolveUsersDisplayNameColumn();
  const creatorId = announcement.created_by_user_id;
  if (!creatorId) {
    announcement.creator_user_id = announcement.creator_user_id || null;
    return announcement;
  }
  const db = clientOrPool || pool;
  const { rows } = await db.query(
    `SELECT id, ${nameColumn} AS creator_full_name, username AS creator_username
     FROM users WHERE id = $1`,
    [creatorId]
  );
  if (rows[0]) {
    announcement.creator_user_id = rows[0].id;
    announcement.creator_full_name = rows[0].creator_full_name;
    announcement.creator_username = rows[0].creator_username;
  }
  return announcement;
}

function resolveActingUserId(user) {
  return user?.userId || user?.id || null;
}

function resolveActingUserName(user) {
  const { name, username, fullName, full_name: fullNameSnake } = user || {};
  const displayName = fullName || fullNameSnake || name || null;
  if (username) {
    return displayName ? `${username} - ${displayName}` : username;
  }
  return displayName || 'system';
}

const CREATE_PERMISSION_ROLES = new Set([
  'planner',
  'کارمند برنامه‌ریزی',
  'PlanningEmployee',
  'planning_employee',
  'sales_expert',
  'کارشناس فروش',
  'SalesExpert',
]);

const SALES_EXPERT_ROLES = new Set([
  'sales_expert',
  'کارشناس فروش',
  'SalesExpert',
]);

const PLANNING_EMPLOYEE_ROLES = new Set([
  'planner',
  'کارمند برنامه‌ریزی',
  'PlanningEmployee',
  'planning_employee',
]);


function isCreatePermissionRole(role) {
  return CREATE_PERMISSION_ROLES.has(role);
}

function isSalesExpertRole(role) {
  return SALES_EXPERT_ROLES.has(role);
}

function isPlanningEmployeeRole(role) {
  return PLANNING_EMPLOYEE_ROLES.has(role);
}

const PLANNING_MANAGER_ROLES = new Set([
  'planner_manager',
  'planning_manager',
  'PlanningManager',
  'مدیر برنامه‌ریزی',
  'admin',
  'ادمین',
]);

function isPlanningManagerRole(role) {
  return PLANNING_MANAGER_ROLES.has(role);
}

/** شیت عملیاتی پاستوریزه — جدا از تاریخ بارگیری */
const ANNOUNCEMENT_WEEK_DAYS = [
  'شنبه',
  'یکشنبه',
  'دوشنبه',
  'سه‌شنبه',
  'چهارشنبه',
  'پنج‌شنبه',
  'جمعه',
];

function normalizeAnnouncementWeekDay(value) {
  let raw = String(value ?? '')
    .trim()
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک');
  if (raw === 'سه شنبه') raw = 'سه‌شنبه';
  if (raw === 'پنج شنبه') raw = 'پنج‌شنبه';
  return ANNOUNCEMENT_WEEK_DAYS.includes(raw) ? raw : '';
}

function resolveAnnouncementWeekDayForLine(lineType, value, { required = false } = {}) {
  const normalized = normalizeAnnouncementWeekDay(value);
  if (isDairyLineTypeValue(lineType)) {
    if (!normalized) {
      if (required) {
        const err = new Error('برای پاستوریزه انتخاب «اعلام بار روز» الزامی است.');
        err.statusCode = 400;
        throw err;
      }
      return null;
    }
    return normalized;
  }
  return normalized || null;
}

/** بعد از ارجاع تا قبل از اتمام تخصیص — فقط LIS */
function isDairyLisOnlyWindowStatus(status) {
  return statusMatchesAny(status, [
    'PendingManagerApproval',
    'PendingPersonalAssignment',
    'PendingCompanyAssignment',
    'Assigned',
  ]);
}

function isAssignmentFinalizedRecord(record) {
  if (!record) return false;
  if (record.assignment_finalized_at) return true;
  return statusMatchesAny(record.status, ['Finalized', 'InTransit']);
}

async function keeperOwnsAnnouncement(userId, announcement) {
  if (!userId || !announcement) return false;
  const result = await pool.query(
    `SELECT w.* FROM warehouses w
     JOIN user_warehouse_assignments uwa ON uwa.warehouse_id = w.id
     WHERE uwa.user_id = $1 AND w.is_active = TRUE`,
    [userId]
  );
  return result.rows.some((w) => warehouseMatchesAnnouncement(w, announcement));
}

function mapDestRowsForRealtime(rows) {
  return (rows || []).map((d) => ({
    id: d.id,
    city: d.city,
    representativeName: d.representative_name,
    tonnage: d.tonnage,
    freightCost: d.freight_cost,
    unloadTime: d.unload_time,
    deliveryDate: d.delivery_date,
    loadingDate: d.loading_date,
    platformArrivalTime: d.platform_arrival_time,
    representativeType: d.representative_type,
    lisCode: d.lis_code,
    brandType: d.brand_type,
    brand: d.brand,
    brand2: d.brand2,
    products: d.products,
    cargoValue: d.cargo_value,
    originalCreatedByUserId: d.original_created_by_user_id,
  }));
}

async function assertCreateLinePermission(userId, lineType) {
  const normalizedLineType = normalizeFreightLineTypeKey(lineType);
  const tableCheck = await pool.query(`
    SELECT EXISTS (
      SELECT FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name = 'planning_manager_approval_permissions'
    );
  `);

  if (!tableCheck.rows[0].exists) return;

  const permissionCheck = await pool.query(
    `
      SELECT COUNT(*) as count
      FROM planning_manager_approval_permissions
      WHERE user_id = $1 AND line_type = $2 AND permission_type = 'create'
    `,
    [userId, normalizedLineType]
  );

  if (parseInt(permissionCheck.rows[0].count, 10) < 1) {
    const err = new Error(
      `شما مجوز ایجاد اعلام بار برای لاین "${lineType}" را ندارید. لطفاً با ادمین تماس بگیرید.`
    );
    err.statusCode = 403;
    throw err;
  }
}

let destinationOriginalCreatorColumnCache = null;

async function hasDestinationOriginalCreatorColumn(db) {
  if (destinationOriginalCreatorColumnCache != null) {
    return destinationOriginalCreatorColumnCache;
  }
  try {
    const client = db || pool;
    const colCheck = await client.query(`
      SELECT 1
      FROM information_schema.columns
      WHERE table_name = 'freight_destinations'
        AND column_name = 'original_created_by_user_id'
      LIMIT 1
    `);
    destinationOriginalCreatorColumnCache = (colCheck.rowCount || 0) > 0;
  } catch (_) {
    destinationOriginalCreatorColumnCache = false;
  }
  return destinationOriginalCreatorColumnCache;
}

async function hasDestinationSortOrderColumn(db) {
  try {
    if (destinationSortOrderColumnCache !== null && (!db || db === pool)) {
      return destinationSortOrderColumnCache;
    }
    const client = db || pool;
    const colCheck = await client.query(`
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'freight_destinations'
        AND column_name = 'sort_order'
      LIMIT 1
    `);
    const exists = (colCheck.rowCount || 0) > 0;
    if (!db || db === pool) {
      destinationSortOrderColumnCache = exists;
    }
    return exists;
  } catch (_) {
    return false;
  }
}

/** DDL را روی pool (خارج از تراکنش) اجرا کن تا با ROLLBACK از بین نرود */
async function ensureDestinationSortOrderColumn() {
  try {
    if (await hasDestinationSortOrderColumn(pool)) return true;
    await pool.query(`
      ALTER TABLE freight_destinations
      ADD COLUMN IF NOT EXISTS sort_order INTEGER
    `);
    destinationSortOrderColumnCache = true;
    return true;
  } catch (err) {
    console.warn('⚠️ [freight] could not ensure sort_order column:', err.message);
    return false;
  }
}

let destinationLoadingDateColumnCache = null;
async function ensureDestinationLoadingDateColumn() {
  try {
    if (destinationLoadingDateColumnCache === true) return true;
    const colCheck = await pool.query(`
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'freight_destinations'
        AND column_name = 'loading_date'
      LIMIT 1
    `);
    if ((colCheck.rowCount || 0) > 0) {
      destinationLoadingDateColumnCache = true;
      return true;
    }
    await pool.query(`
      ALTER TABLE freight_destinations
      ADD COLUMN IF NOT EXISTS loading_date VARCHAR(20)
    `);
    destinationLoadingDateColumnCache = true;
    return true;
  } catch (err) {
    console.warn('⚠️ [freight] could not ensure destination loading_date column:', err.message);
    // false را کش نکن تا تلاش بعدی شانس داشته باشد
    destinationLoadingDateColumnCache = null;
    return false;
  }
}

let destinationPlatformArrivalColumnCache = null;
async function ensureDestinationPlatformArrivalColumn() {
  try {
    if (destinationPlatformArrivalColumnCache === true) return true;
    const colCheck = await pool.query(`
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'freight_destinations'
        AND column_name = 'platform_arrival_time'
      LIMIT 1
    `);
    if ((colCheck.rowCount || 0) > 0) {
      destinationPlatformArrivalColumnCache = true;
      return true;
    }
    await pool.query(`
      ALTER TABLE freight_destinations
      ADD COLUMN IF NOT EXISTS platform_arrival_time VARCHAR(20)
    `);
    destinationPlatformArrivalColumnCache = true;
    return true;
  } catch (err) {
    console.warn('⚠️ [freight] could not ensure destination platform_arrival_time column:', err.message);
    destinationPlatformArrivalColumnCache = null;
    return false;
  }
}

/**
 * مشخصات بلوک مقصد (ارزش / تاریخ بارگیری / ساعت حضور) را از اعلام‌بار روی مقصدهایی که خالی‌اند بنویس.
 * ارزش هر مقصد متعلق به همان مقصد است؛ فقط وقتی خالی است از روی اعلام‌بار پر می‌شود.
 * فیلدهای پر از قبل دست نخورده می‌مانند تا بعد از ترکیب ردیف‌ها هر مقصد همان مقدار ثبت‌شده خودش را داشته باشد.
 */
async function materializeDestinationBlockFieldsFromAnnouncement(client, announcementId) {
  if (!announcementId) return;

  await ensureDestinationSortOrderColumn();

  // تک‌مقصد خالی: کل ارزش ردیف متعلق به همان مقصد است
  await client.query(
    `UPDATE freight_destinations d
     SET cargo_value = fa.cargo_value
     FROM freight_announcements fa
     WHERE d.freight_announcement_id = fa.id
       AND fa.id = $1
       AND (d.cargo_value IS NULL OR d.cargo_value = 0)
       AND COALESCE(fa.cargo_value, 0) > 0
       AND (
         SELECT COUNT(*)::int FROM freight_destinations x
         WHERE x.freight_announcement_id = fa.id
       ) = 1`,
    [announcementId]
  );

  // چند مقصد همه بدون ارزش: ارزش ردیف را بین مقصدها تقسیم کن (نه همه روی اولی)
  const { rows: zeroCheck } = await client.query(
    `SELECT
       COALESCE(SUM(COALESCE(cargo_value, 0)), 0) AS cargo_sum,
       COUNT(*)::int AS dest_count
     FROM freight_destinations
     WHERE freight_announcement_id = $1`,
    [announcementId]
  );
  const cargoSum = Number(zeroCheck[0]?.cargo_sum) || 0;
  const destCount = Number(zeroCheck[0]?.dest_count) || 0;
  if (cargoSum === 0 && destCount > 1) {
    const { rows: annRows } = await client.query(
      `SELECT COALESCE(cargo_value, 0) AS cargo_value FROM freight_announcements WHERE id = $1`,
      [announcementId]
    );
    const annCargo = Number(annRows[0]?.cargo_value) || 0;
    if (annCargo > 0) {
      const { rows: destIds } = await client.query(
        `SELECT id
         FROM freight_destinations
         WHERE freight_announcement_id = $1
         ORDER BY COALESCE(sort_order, 999999) ASC, created_at ASC`,
        [announcementId]
      );
      const n = destIds.length;
      const base = Math.floor(annCargo / n);
      let allocated = 0;
      for (let i = 0; i < n; i++) {
        const share = i === n - 1 ? annCargo - allocated : base;
        allocated += share;
        await client.query(
          `UPDATE freight_destinations SET cargo_value = $1 WHERE id = $2`,
          [share, destIds[i].id]
        );
      }
    }
  }

  if (await ensureDestinationLoadingDateColumn()) {
    await client.query(
      `UPDATE freight_destinations d
       SET loading_date = fa.loading_date
       FROM freight_announcements fa
       WHERE d.freight_announcement_id = fa.id
         AND fa.id = $1
         AND (d.loading_date IS NULL OR TRIM(COALESCE(d.loading_date, '')) = '')
         AND fa.loading_date IS NOT NULL
         AND TRIM(COALESCE(fa.loading_date, '')) <> ''`,
      [announcementId]
    );
  }

  if (await ensureDestinationPlatformArrivalColumn()) {
    await client.query(
      `UPDATE freight_destinations d
       SET platform_arrival_time = fa.platform_arrival_time
       FROM freight_announcements fa
       WHERE d.freight_announcement_id = fa.id
         AND fa.id = $1
         AND (d.platform_arrival_time IS NULL OR TRIM(COALESCE(d.platform_arrival_time, '')) = '')
         AND fa.platform_arrival_time IS NOT NULL
         AND TRIM(COALESCE(fa.platform_arrival_time, '')) <> ''`,
      [announcementId]
    );
  }
}

/**
 * قبل از transfer/split: ارزش همان مقصد را قطعی کن.
 * - اگر خودش دارد → همان
 * - اگر مقصدهای ردیف خالی‌اند → اول materialize (تک‌مقصد یا تقسیم مساوی)
 * - اگر هنوز خالی و بقیه ارزش دارند → باقی‌ماندهٔ (ann - siblings)
 */
async function ensureDestinationOwnCargoValue(client, destinationId) {
  if (!destinationId) return 0;

  const loadRow = async () => {
    const { rows } = await client.query(
      `SELECT
         d.id,
         d.freight_announcement_id,
         COALESCE(d.cargo_value, 0) AS cargo_value,
         COALESCE(fa.cargo_value, 0) AS ann_cargo,
         (
           SELECT COUNT(*)::int FROM freight_destinations x
           WHERE x.freight_announcement_id = d.freight_announcement_id
         ) AS dest_count,
         (
           SELECT COALESCE(SUM(COALESCE(x.cargo_value, 0)), 0)
           FROM freight_destinations x
           WHERE x.freight_announcement_id = d.freight_announcement_id
             AND x.id <> d.id
         ) AS siblings_sum
       FROM freight_destinations d
       JOIN freight_announcements fa ON fa.id = d.freight_announcement_id
       WHERE d.id = $1
       FOR UPDATE OF d`,
      [destinationId]
    );
    return rows[0] || null;
  };

  let row = await loadRow();
  if (!row) return 0;

  let current = Number(row.cargo_value) || 0;
  if (current > 0) return current;

  // اول همه مقصدهای خالی ردیف را از روی اعلام‌بار پر/تقسیم کن
  await materializeDestinationBlockFieldsFromAnnouncement(client, row.freight_announcement_id);
  row = await loadRow();
  if (!row) return 0;

  current = Number(row.cargo_value) || 0;
  if (current > 0) return current;

  const annCargo = Number(row.ann_cargo) || 0;
  const destCount = Number(row.dest_count) || 0;
  const siblingsSum = Number(row.siblings_sum) || 0;
  let resolved = 0;

  if (destCount <= 1) {
    resolved = annCargo;
  } else if (siblingsSum > 0 && annCargo > siblingsSum) {
    resolved = annCargo - siblingsSum;
  }

  if (resolved > 0) {
    await client.query(
      `UPDATE freight_destinations SET cargo_value = $1 WHERE id = $2`,
      [resolved, destinationId]
    );
  }
  return resolved;
}

/** بعد از INSERT مقصد: مقادیر بلوک ارسال‌شده از کلاینت را بنویس (بدون overwrite مقادیر موجود خالی‌نمانده) */
async function applyDestinationBlockFieldsFromPayload(db, destinations) {
  if (!Array.isArray(destinations) || destinations.length === 0) return;
  const hasLoading = await ensureDestinationLoadingDateColumn();
  const hasPlatform = await ensureDestinationPlatformArrivalColumn();
  if (!hasLoading && !hasPlatform) return;

  for (const d of destinations) {
    const destId = d.id || d.destinationId;
    if (!destId || typeof destId !== 'string') continue;
    const loading = String(d.loadingDate || d.loading_date || '').trim() || null;
    const platform = String(d.platformArrivalTime || d.platform_arrival_time || '').trim() || null;
    if (!loading && !platform) continue;

    if (hasLoading && hasPlatform) {
      await db.query(
        `UPDATE freight_destinations
         SET loading_date = COALESCE($1, loading_date),
             platform_arrival_time = COALESCE($2, platform_arrival_time)
         WHERE id = $3`,
        [loading, platform, destId]
      );
    } else if (hasLoading && loading) {
      await db.query(
        `UPDATE freight_destinations SET loading_date = COALESCE($1, loading_date) WHERE id = $2`,
        [loading, destId]
      );
    } else if (hasPlatform && platform) {
      await db.query(
        `UPDATE freight_destinations SET platform_arrival_time = COALESCE($1, platform_arrival_time) WHERE id = $2`,
        [platform, destId]
      );
    }
  }
}

/** سازگاری با نام قبلی */
async function seedDestinationCargoFromAnnouncementIfNeeded(client, announcementId) {
  await materializeDestinationBlockFieldsFromAnnouncement(client, announcementId);
}

/**
 * همگام‌سازی فیلدهای سطح اعلام‌بار از روی مقصدها بعد از transfer/split:
 * - cargo_value = SUM(dest.cargo_value)  (قانون جمع/تفریق)
 * - هرگز با جمع صفر، ارزش مثبت قبلی ردیف را پاک نکن (اول materialize کن)
 * - created_by از مالک واقعی مقصدها
 * - تاریخ/ساعت بلوک مقصد (delivery/loading/platform روی dest) دست نخورده می‌مانند
 */
async function syncAnnouncementAggregatesFromDestinations(client, announcementId) {
  if (!announcementId) return;

  const sumCargo = async () => {
    const { rows: cargoRows } = await client.query(
      `SELECT COALESCE(SUM(COALESCE(d.cargo_value, 0)), 0) AS cargo_sum
       FROM freight_destinations d
       WHERE d.freight_announcement_id = $1`,
      [announcementId]
    );
    return Number(cargoRows[0]?.cargo_sum) || 0;
  };

  let cargoSum = await sumCargo();
  if (cargoSum <= 0) {
    await materializeDestinationBlockFieldsFromAnnouncement(client, announcementId);
    cargoSum = await sumCargo();
  }

  if (cargoSum > 0) {
    await client.query(
      `UPDATE freight_announcements
       SET cargo_value = $1, updated_at = NOW()
       WHERE id = $2`,
      [cargoSum, announcementId]
    );
  }
  // اگر هنوز صفر است، cargo_value قبلی اعلام‌بار را صفر نکن

  // تاریخ تحویل سطح اعلام‌بار را از مقصدها نساز/عوض نکن — بلوک مقصد جدا است

  const hasOrig = await hasDestinationOriginalCreatorColumn(client);
  if (!hasOrig) return;

  const { rows } = await client.query(
    `SELECT
       COALESCE(d.original_created_by_user_id, fa.created_by_user_id) AS creator_id,
       COUNT(*)::int AS cnt
     FROM freight_destinations d
     JOIN freight_announcements fa ON fa.id = d.freight_announcement_id
     WHERE d.freight_announcement_id = $1
     GROUP BY COALESCE(d.original_created_by_user_id, fa.created_by_user_id)`,
    [announcementId]
  );

  if (rows.length === 1 && rows[0].creator_id) {
    await client.query(
      `UPDATE freight_announcements
       SET created_by_user_id = $1, updated_at = NOW()
       WHERE id = $2 AND created_by_user_id IS NULL`,
      [rows[0].creator_id, announcementId]
    );
  }
}

/** تناژ کیلوگرم — ذخیره/پارس بدون خطای float (مثل 18000→17998) */
function normalizeTonnageKg(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null;
    // عدد صحیح یا بسیار نزدیک به صحیح
    const nearest = Math.round(value);
    if (Math.abs(value - nearest) < 1e-6) return nearest;
    // دو رقم اعشار از طریق سنت صحیح
    const cents = Math.round(value * 100);
    return cents / 100;
  }
  let s = String(value).trim()
    .replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))
    .replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
    .replace(/٬/g, '')
    .replace(/،/g, '')
    .replace(/\s/g, '');
  // هزارگان اروپایی: 18.000 → 18000
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) {
    s = s.replace(/\./g, '').replace(',', '.');
  } else {
    s = s.replace(/,/g, '');
  }
  s = s.replace(/٫/g, '.');
  if (!s) return null;
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  const m = /^(\d+)\.(\d+)$/.exec(s);
  if (m) {
    const whole = parseInt(m[1], 10);
    const fracRaw = m[2];
    if (fracRaw.length <= 2) {
      const frac = parseInt(fracRaw.padEnd(2, '0').slice(0, 2), 10);
      return whole + frac / 100;
    }
    // بیش از ۲ رقم → رُند به ۲ رقم از روی سنت
    const cents = Math.round(parseFloat(`${m[1]}.${fracRaw}`) * 100);
    if (!Number.isFinite(cents)) return null;
    return cents / 100;
  }
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return null;
  const nearest = Math.round(n);
  if (Math.abs(n - nearest) < 1e-6) return nearest;
  return Math.round(n * 100) / 100;
}

function buildDestinationInsertParams(
  announcementId,
  d,
  destId = crypto.randomUUID(),
  originalCreatedByUserId = null,
  includeOriginalCreator = true,
  sortOrder = null
) {
  const products = d.products;
  let productsJson = '[]';
  if (Array.isArray(products)) {
    productsJson = JSON.stringify(products);
  } else if (typeof products === 'string' && products.trim()) {
    try {
      productsJson = JSON.stringify(JSON.parse(products));
    } catch {
      productsJson = '[]';
    }
  }

  const base = [
    destId,
    announcementId,
    d.city || null,
    d.representativeName || d.representative_name || null,
    normalizeTonnageKg(d.tonnage),
    d.freightCost ?? d.freight_cost ?? null,
    d.cargoValue ?? d.cargo_value ?? null,
    d.unloadTime || d.unload_time || null,
    d.deliveryDate || d.delivery_date || null,
    d.representativeType || d.representative_type || 'agent',
    d.lisCode || d.lis_code || null,
    d.brandType || d.brand_type || null,
    d.brand || null,
    d.brand2 || null,
    productsJson,
  ];

  if (includeOriginalCreator) {
    base.push(
      d.originalCreatedByUserId || d.original_created_by_user_id || originalCreatedByUserId || null
    );
  }
  if (sortOrder !== null && sortOrder !== undefined) {
    base.push(sortOrder);
  }
  return base;
}

async function insertFreightDestinations(clientOrPool, announcementId, destinations, originalCreatedByUserId = null) {
  const db = clientOrPool;
  const includeOriginalCreator = await hasDestinationOriginalCreatorColumn(db);
  // DDL خارج از تراکنش فعلی (اگر db همان client تراکنش باشد)
  const hasSortOrder = await ensureDestinationSortOrderColumn();

  let insertDestQuery;
  if (includeOriginalCreator && hasSortOrder) {
    insertDestQuery = `INSERT INTO freight_destinations (
        id, freight_announcement_id, city, representative_name, tonnage, freight_cost, cargo_value,
        unload_time, delivery_date, representative_type, lis_code, brand_type, brand, brand2, products,
        original_created_by_user_id, sort_order, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17, NOW())`;
  } else if (includeOriginalCreator) {
    insertDestQuery = `INSERT INTO freight_destinations (
        id, freight_announcement_id, city, representative_name, tonnage, freight_cost, cargo_value,
        unload_time, delivery_date, representative_type, lis_code, brand_type, brand, brand2, products,
        original_created_by_user_id, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16, NOW())`;
  } else if (hasSortOrder) {
    insertDestQuery = `INSERT INTO freight_destinations (
        id, freight_announcement_id, city, representative_name, tonnage, freight_cost, cargo_value,
        unload_time, delivery_date, representative_type, lis_code, brand_type, brand, brand2, products,
        sort_order, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16, NOW())`;
  } else {
    insertDestQuery = `INSERT INTO freight_destinations (
        id, freight_announcement_id, city, representative_name, tonnage, freight_cost, cargo_value,
        unload_time, delivery_date, representative_type, lis_code, brand_type, brand, brand2, products,
        created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15, NOW())`;
  }

  for (let index = 0; index < destinations.length; index++) {
    const d = destinations[index];
    const destId = d.id || d.destinationId || crypto.randomUUID();
    // اگر id تکراری از DELETE+INSERT در همان تراکنش مشکلی ندارد؛ id نامعتبر را نو کن
    const safeId =
      typeof destId === 'string' && /^[0-9a-f-]{36}$/i.test(destId) ? destId : crypto.randomUUID();
    await db.query(
      insertDestQuery,
      buildDestinationInsertParams(
        announcementId,
        d,
        safeId,
        originalCreatedByUserId,
        includeOriginalCreator,
        hasSortOrder ? (d.sort_order ?? d.sortOrder ?? index) : null
      )
    );
  }

  if (includeOriginalCreator) {
    await db.query(
      `
      UPDATE freight_destinations d
      SET original_created_by_user_id = fa.created_by_user_id
      FROM freight_announcements fa
      WHERE d.freight_announcement_id = fa.id
        AND d.freight_announcement_id = $1
        AND d.original_created_by_user_id IS NULL
        AND fa.created_by_user_id IS NOT NULL
      `,
      [announcementId]
    );
  }

  // تاریخ بارگیری / ساعت حضور را از payload مقصد بنویس، سپس خالی‌ها را از اعلام‌بار پر کن
  try {
    await applyDestinationBlockFieldsFromPayload(db, destinations);
    await materializeDestinationBlockFieldsFromAnnouncement(db, announcementId);
  } catch (e) {
    console.warn('⚠️ [insertFreightDestinations] materialize block fields:', e.message);
  }
}

async function collectReferencedDestinationIds(client, announcementId) {
  const referenced = new Set();
  try {
    const da = await client.query(
      `SELECT freight_destination_id AS id
       FROM dispatch_assignments
       WHERE freight_announcement_id = $1 AND freight_destination_id IS NOT NULL`,
      [announcementId]
    );
    for (const row of da.rows) {
      if (row.id) referenced.add(String(row.id));
    }
  } catch (_) {
    /* جدول/ستون ممکن است نباشد */
  }
  try {
    const tx = await client.query(
      `SELECT destination_id AS id
       FROM freight_transactions
       WHERE announcement_id = $1 AND destination_id IS NOT NULL`,
      [announcementId]
    );
    for (const row of tx.rows) {
      if (row.id) referenced.add(String(row.id));
    }
  } catch (_) {
    /* جدول/ستون ممکن است نباشد */
  }
  return referenced;
}

function destinationProductsJson(d) {
  const products = d?.products;
  if (Array.isArray(products)) return JSON.stringify(products);
  if (typeof products === 'string' && products.trim()) {
    try {
      return JSON.stringify(JSON.parse(products));
    } catch {
      return '[]';
    }
  }
  return '[]';
}

function normalizeLisCodeValue(d) {
  const lisRaw = d?.lisCode != null ? d.lisCode : d?.lis_code;
  if (lisRaw == null || String(lisRaw).trim() === '') return null;
  return String(lisRaw).trim();
}

function cargoValueFromDest(d) {
  const cargoRaw = d?.cargoValue ?? d?.cargo_value;
  if (cargoRaw === undefined || cargoRaw === null || cargoRaw === '') return null;
  const cargoValue = Number(cargoRaw);
  return Number.isFinite(cargoValue) && cargoValue > 0 ? cargoValue : null;
}

/**
 * ویرایش: مقصدهای موجود را درجا آپدیت کن (DELETE+INSERT با FK تخصیص/مالی کل تراکنش را برمی‌گرداند).
 * در مشارکتی پاستوریزه، مقصد دیگران حذف/بازنویسی نمی‌شود؛ فقط کد LIS روی آن‌ها قابل ثبت است.
 */
async function upsertFreightDestinations(client, announcementId, destinations, originalCreatedByUserIdOrOptions = null) {
  const options =
    originalCreatedByUserIdOrOptions &&
    typeof originalCreatedByUserIdOrOptions === 'object' &&
    !Array.isArray(originalCreatedByUserIdOrOptions)
      ? originalCreatedByUserIdOrOptions
      : { announcementCreatorUserId: originalCreatedByUserIdOrOptions };

  const editorUserId = options.editorUserId ? String(options.editorUserId) : '';
  const announcementCreatorUserId = options.announcementCreatorUserId
    ? String(options.announcementCreatorUserId)
    : '';
  const protectOthers = !!options.protectOthersDestinations;
  const newDestOwnerUserId = announcementCreatorUserId || editorUserId || null;

  const includeOriginalCreator = await hasDestinationOriginalCreatorColumn(client);
  const hasSortOrder = await ensureDestinationSortOrderColumn();
  const existingSelect = [
    'id',
    includeOriginalCreator ? 'original_created_by_user_id' : null,
    hasSortOrder ? 'sort_order' : null,
  ]
    .filter(Boolean)
    .join(', ');
  const existing = await client.query(
    `SELECT ${existingSelect} FROM freight_destinations WHERE freight_announcement_id = $1`,
    [announcementId]
  );
  const existingById = new Map(existing.rows.map((r) => [String(r.id), r]));
  const existingIds = new Set(existingById.keys());
  const referenced = await collectReferencedDestinationIds(client, announcementId);
  const hasLoading = await ensureDestinationLoadingDateColumn();
  const hasPlatform = await ensureDestinationPlatformArrivalColumn();
  const keepIds = new Set();
  const toInsert = [];

  const ownerOfExisting = (row) =>
    String(row?.original_created_by_user_id || announcementCreatorUserId || '');
  const isOthersDest = (row) => {
    if (!protectOthers || !editorUserId || !row) return false;
    const owner = ownerOfExisting(row);
    return !!owner && owner !== editorUserId;
  };

  if (protectOthers) {
    for (const [destId, row] of existingById.entries()) {
      if (isOthersDest(row)) keepIds.add(destId);
    }
  }

  let maxSort = -1;
  for (const row of existing.rows) {
    const n = Number(row.sort_order);
    if (Number.isFinite(n) && n > maxSort) maxSort = n;
  }
  let nextAppendSort = maxSort + 1;

  const updateOwnDestination = async (idStr, d, sortOrder) => {
    const city = d.city != null ? String(d.city).trim() : null;
    const sets = [
      'city = COALESCE($1, city)',
      'representative_name = $2',
      'tonnage = $3',
      'freight_cost = $4',
      'cargo_value = COALESCE($5, cargo_value)',
      'unload_time = $6',
      'delivery_date = $7',
      'representative_type = COALESCE($8, representative_type)',
      'lis_code = $9',
      'brand_type = $10',
      'brand = $11',
      'brand2 = $12',
      'products = $13',
    ];
    const values = [
      city || null,
      d.representativeName || d.representative_name || null,
      normalizeTonnageKg(d.tonnage),
      d.freightCost ?? d.freight_cost ?? null,
      cargoValueFromDest(d),
      d.unloadTime || d.unload_time || null,
      d.deliveryDate || d.delivery_date || null,
      d.representativeType || d.representative_type || 'agent',
      normalizeLisCodeValue(d),
      d.brandType || d.brand_type || null,
      d.brand || null,
      d.brand2 || null,
      destinationProductsJson(d),
    ];
    if (hasSortOrder) {
      sets.push(`sort_order = $${values.length + 1}`);
      values.push(sortOrder);
    }
    if (hasLoading) {
      const loading = String(d.loadingDate || d.loading_date || '').trim() || null;
      if (loading) {
        sets.push(`loading_date = COALESCE($${values.length + 1}, loading_date)`);
        values.push(loading);
      }
    }
    if (hasPlatform) {
      const platform = String(d.platformArrivalTime || d.platform_arrival_time || '').trim() || null;
      if (platform) {
        sets.push(`platform_arrival_time = COALESCE($${values.length + 1}, platform_arrival_time)`);
        values.push(platform);
      }
    }
    values.push(idStr, announcementId);
    await client.query(
      `UPDATE freight_destinations
       SET ${sets.join(', ')}
       WHERE id = $${values.length - 1} AND freight_announcement_id = $${values.length}`,
      values
    );
  };

  for (let index = 0; index < destinations.length; index++) {
    const d = destinations[index];
    const rawId = d.id || d.destinationId;
    const idStr = rawId != null ? String(rawId).trim() : '';
    if (idStr && existingIds.has(idStr)) {
      keepIds.add(idStr);
      const row = existingById.get(idStr);
      if (isOthersDest(row)) {
        await client.query(
          `UPDATE freight_destinations
           SET lis_code = $1
           WHERE id = $2 AND freight_announcement_id = $3`,
          [normalizeLisCodeValue(d), idStr, announcementId]
        );
      } else {
        await updateOwnDestination(idStr, d, index);
      }
    } else {
      const safeId =
        idStr && /^[0-9a-f-]{36}$/i.test(idStr) ? idStr : crypto.randomUUID();
      const sortOrder = protectOthers ? nextAppendSort++ : index;
      toInsert.push({
        ...d,
        id: safeId,
        sort_order: sortOrder,
        originalCreatedByUserId:
          d.originalCreatedByUserId ||
          d.original_created_by_user_id ||
          newDestOwnerUserId,
      });
    }
  }

  const toDelete = [...existingIds].filter((destId) => !keepIds.has(destId));
  const deletable = toDelete.filter((destId) => {
    if (referenced.has(destId)) return false;
    const row = existingById.get(destId);
    if (isOthersDest(row)) return false;
    return true;
  });
  const blocked = toDelete.filter((destId) => !deletable.includes(destId));
  if (deletable.length > 0) {
    await client.query(
      `DELETE FROM freight_destinations
       WHERE freight_announcement_id = $1 AND id = ANY($2::varchar[])`,
      [announcementId, deletable]
    );
  }
  if (toInsert.length > 0) {
    await insertFreightDestinations(client, announcementId, toInsert, newDestOwnerUserId);
  } else {
    try {
      await applyDestinationBlockFieldsFromPayload(client, destinations);
      await materializeDestinationBlockFieldsFromAnnouncement(client, announcementId);
    } catch (e) {
      console.warn('⚠️ [upsertFreightDestinations] materialize:', e.message);
    }
  }
  if (blocked.length > 0) {
    console.warn('⚠️ [upsertFreightDestinations] kept referenced/foreign destinations:', {
      announcementId,
      blocked,
    });
  }
}

async function updateAnnouncementStatusWithFallback(client, announcementId, candidates) {
  let lastError = null;
  for (const statusValue of candidates) {
    try {
      const result = await client.query(
        `UPDATE freight_announcements SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING status`,
        [statusValue, announcementId]
      );
      if (result.rowCount > 0) {
        return result.rows[0].status;
      }
      throw new Error('اعلام بار برای به‌روزرسانی وضعیت یافت نشد.');
    } catch (error) {
      lastError = error;
      // invalid_text_representation = enum mismatch
      if (error.code === '22P02') {
        continue;
      }
      throw error;
    }
  }
  throw lastError || new Error('وضعیت «بایگانی» در پایگاه داده پشتیبانی نمی‌شود.');
}

async function safeRollback(client) {
  try {
    await client.query('ROLLBACK');
  } catch (_) {
    // ignore — transaction may already be closed
  }
}

/**
 * تبدیل فرمت تاریخ از 1404-08-14 به 1404/08/14
 * اگر Date object است، آن را به Jalali string تبدیل می‌کند
 * چون PostgreSQL ممکن است `/` را به `-` تبدیل کند یا Date object برگرداند
 */
function normalizeJalaliDate(dateInput) {
  if (!dateInput) {
    return dateInput;
  }
  
  // اگر Date object است (از PostgreSQL برگشته)، آن را به Jalali string تبدیل کن
  if (dateInput instanceof Date) {
    const jalaliStr = formatJalali(dateInput);
    console.log(`📅 [normalizeJalaliDate] Date object converted: "${dateInput.toISOString()}" → "${jalaliStr}"`);
    return jalaliStr;
  }
  
  // اگر string است
  if (typeof dateInput === 'string') {
    const original = dateInput;
    // اگر فرمت YYYY-MM-DD دارد، به YYYY/MM/DD تبدیل کن
    const result = dateInput.replace(/^(\d{4})-(\d{1,2})-(\d{1,2})$/, '$1/$2/$3');
    if (original !== result) {
      console.log(`📅 [normalizeJalaliDate] String converted: "${original}" → "${result}"`);
    }
    return result;
  }
  
  console.log(`📅 [normalizeJalaliDate] Unknown type:`, { dateInput, type: typeof dateInput });
  return dateInput;
}

/**
 * اطمینان از اینکه تاریخ با `/` ذخیره شود (نه `-`)
 */
function ensureJalaliDateFormat(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') {
    console.log(`📅 [ensureJalaliDateFormat] Input is not string:`, { dateStr, type: typeof dateStr });
    return dateStr;
  }
  const original = dateStr;
  const result = dateStr.replace(/-/g, '/');
  if (original !== result) {
    console.log(`📅 [ensureJalaliDateFormat] Converted: "${original}" → "${result}"`);
  }
  return result;
}

/** اعتبارسنجی تاریخ شمسی قبل از ذخیره — خطای واضح به‌جای 500 */
function assertValidJalaliDateField(value, fieldLabel) {
  if (value == null || value === '') return null;
  const str = ensureJalaliDateFormat(String(value));
  const check = validateJalaliDateString(str);
  if (!check.ok) {
    const err = new Error(`${fieldLabel}: ${check.message}`);
    err.statusCode = 400;
    throw err;
  }
  return check.normalized;
}

function jalaliDateToDate(jy, jm, jd) {
  const [gy, gm, gd] = jalaliToGregorian(jy, jm, jd);
  return new Date(gy, gm - 1, gd);
}

function shiftJalaliMonth(jy, jm, offset) {
  let year = jy;
  let month = jm + offset;
  while (month > 12) {
    month -= 12;
    year += 1;
  }
  while (month < 1) {
    month += 12;
    year -= 1;
  }
  return { year, month };
}

function getJalaliMonthRange(jy, jm, offset) {
  const { year: startYear, month: startMonth } = shiftJalaliMonth(jy, jm, offset);
  const startDate = jalaliDateToDate(startYear, startMonth, 1);
  const { year: nextYear, month: nextMonth } = shiftJalaliMonth(startYear, startMonth, 1);
  const nextStartDate = jalaliDateToDate(nextYear, nextMonth, 1);
  return {
    start: startDate,
    endExclusive: nextStartDate,
    jalali: { year: startYear, month: startMonth }
  };
}

function roundNumber(value, digits = 0) {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return null;
  }
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function calculateMedian(values) {
  if (!values || values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }
  return sorted[mid];
}

function calculateMode(values, precision = 2) {
  if (!values || values.length === 0) {
    return null;
  }

  const counts = new Map();
  let maxCount = 0;
  let modeValue = null;

  values.forEach(value => {
    if (value === null || value === undefined || Number.isNaN(value)) {
      return;
    }
    const rounded = Number(value.toFixed(precision));
    const freq = (counts.get(rounded) || 0) + 1;
    counts.set(rounded, freq);

    if (freq > maxCount || (freq === maxCount && (modeValue === null || rounded < modeValue))) {
      maxCount = freq;
      modeValue = rounded;
    }
  });

  return modeValue;
}

/**
 * جستجوی محدود مدیریت اعلام بار (ادمین) — بدون بارگذاری کل جدول.
 * GET /api/freight-announcements?adminSearch=true&announcementCode=...
 */
async function getFreightAnnouncementsAdminSearch(req, res) {
  try {
    const {
      date,
      loadingDate,
      destination,
      billOfLading,
      driverName,
      creatorName,
      vehicleCode,
      lineType,
      announcementCode,
    } = req.query;

    const announcementCodeRaw = String(
      announcementCode || req.query.announcement_code || req.query.code || ''
    ).trim();
    const dateRaw = String(date || '').trim();
    const loadingDateRaw = String(loadingDate || req.query.loading_date || '').trim();
    const destRaw = String(destination || '').trim();
    const bolRaw = String(billOfLading || '').trim();
    const driverRaw = String(driverName || '').trim();
    const creatorRaw = String(creatorName || '').trim();
    const vehicleRaw = String(vehicleCode || req.query.vehicle_code || '').trim();

    if (
      !announcementCodeRaw &&
      !dateRaw &&
      !loadingDateRaw &&
      !destRaw &&
      !bolRaw &&
      !driverRaw &&
      !creatorRaw &&
      !vehicleRaw
    ) {
      return res.json([]);
    }

    const nameColumn = await resolveUsersDisplayNameColumn();
    const limitNum = Math.min(parseInt(String(req.query.limit || '100'), 10) || 100, 200);
    const faLoadingNorm = sqlJalaliLoadingDate('fa');
    const fdLoadingNorm = sqlJalaliLoadingDate('fd');

    let query = `
      SELECT DISTINCT ON (fa.id)
        fa.*,
        u_creator.id as creator_user_id,
        u_creator.${nameColumn} as creator_full_name,
        u_creator.username as creator_username,
        COALESCE(NULLIF(TRIM(fa.assigned_driver_name), ''), NULLIF(TRIM(d.name), ''), NULLIF(TRIM(pd.name), '')) as assigned_driver_name,
        fa.carrier_name,
        COALESCE(d.mobile, pd.mobile) as resolved_driver_contact,
        COALESCE(fa.assigned_driver_employee_id, d.employee_id, pd.driver_smart_id) as assigned_driver_employee_id,
        COALESCE(fa.assigned_vehicle_model, v.model) as assigned_vehicle_model,
        COALESCE(fa.assigned_vehicle_brand, v.brand) as assigned_vehicle_brand,
        COALESCE(
          fa.vehicle_plate,
          CASE WHEN v.plate_part1 IS NOT NULL
            THEN CONCAT(v.plate_part1, v.plate_letter, v.plate_part2, '-', v.plate_city_code)
            ELSE NULL
          END
        ) as vehicle_plate,
        v.plate_part1, v.plate_letter, v.plate_part2, v.plate_city_code
      FROM freight_announcements fa
      LEFT JOIN users u_creator ON fa.created_by_user_id = u_creator.id
      LEFT JOIN LATERAL (
        SELECT user_name
        FROM freight_announcement_history
        WHERE freight_announcement_id = fa.id AND action = 'CREATED'
        ORDER BY created_at ASC
        LIMIT 1
      ) creator_hist ON true
      LEFT JOIN drivers d ON fa.assigned_driver_id = d.id
      LEFT JOIN vehicles v ON fa.assigned_vehicle_id = v.id
      LEFT JOIN personal_drivers pd ON fa.assigned_driver_id = pd.id
      WHERE fa.status NOT IN ('Reannounced', 'Archived', 'بایگانی شده', 'Cancelled')
    `;
    const params = [];
    let paramIndex = 1;

    if (lineType && String(lineType).trim() && !announcementCodeRaw) {
      const aliases = lineTypeSqlAliases(lineType);
      if (aliases.length) {
        query += ` AND fa.line_type::text = ANY($${paramIndex}::text[])`;
        params.push(aliases);
        paramIndex += 1;
      }
    }

    if (announcementCodeRaw) {
      query += ` AND fa.announcement_code ILIKE $${paramIndex}`;
      params.push(`%${announcementCodeRaw}%`);
      paramIndex += 1;
    }

    if (loadingDateRaw) {
      const loadingNorm = loadingDateRaw.replace(/-/g, '/');
      query += ` AND (
        ${faLoadingNorm} LIKE $${paramIndex}
        OR EXISTS (
          SELECT 1 FROM freight_destinations fd
          WHERE fd.freight_announcement_id = fa.id
            AND ${fdLoadingNorm} LIKE $${paramIndex}
        )
      )`;
      params.push(`%${loadingNorm}%`);
      paramIndex += 1;
    }

    if (dateRaw) {
      const normalizedDate = dateRaw.replace(/\//g, '-');
      const dateMatch = normalizedDate.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
      if (dateMatch) {
        const [, jy, jm, jd] = dateMatch.map(Number);
        const jalaliDateStr = `${jy}-${String(jm).padStart(2, '0')}-${String(jd).padStart(2, '0')}`;
        const dayStart = parseJalaliDateString(jalaliDateStr.replace(/-/g, '/'));
        if (dayStart) {
          const dayEnd = new Date(dayStart);
          dayEnd.setDate(dayEnd.getDate() + 1);
          query += ` AND fa.created_at >= $${paramIndex} AND fa.created_at < $${paramIndex + 1}`;
          params.push(dayStart, dayEnd);
          paramIndex += 2;
        }
      }
    }

    if (bolRaw) {
      query += ` AND fa.bill_of_lading_number ILIKE $${paramIndex}`;
      params.push(`%${bolRaw}%`);
      paramIndex += 1;
    }

    if (driverRaw) {
      query += ` AND (COALESCE(fa.assigned_driver_name, d.name, pd.name) ILIKE $${paramIndex})`;
      params.push(`%${driverRaw}%`);
      paramIndex += 1;
    }

    if (creatorRaw) {
      query += ` AND (
        COALESCE(
          NULLIF(TRIM(u_creator.${nameColumn}), ''),
          NULLIF(TRIM(creator_hist.user_name), '')
        ) ILIKE $${paramIndex}
        OR u_creator.username ILIKE $${paramIndex}
      )`;
      params.push(`%${creatorRaw}%`);
      paramIndex += 1;
    }

    if (vehicleRaw) {
      query += ` AND (
        COALESCE(v.vehicle_code, '') ILIKE $${paramIndex}
        OR COALESCE(v.serial_number, '') ILIKE $${paramIndex}
      )`;
      params.push(`%${vehicleRaw}%`);
      paramIndex += 1;
    }

    if (destRaw) {
      query += ` AND EXISTS (
        SELECT 1 FROM freight_destinations fd
        WHERE fd.freight_announcement_id = fa.id
          AND fd.city ILIKE $${paramIndex}
      )`;
      params.push(`%${destRaw}%`);
      paramIndex += 1;
    }

    query += ` ORDER BY fa.id, fa.created_at DESC`;
    query = `
      SELECT * FROM (${query}) admin_fa
      ORDER BY admin_fa.loading_date DESC NULLS LAST, admin_fa.created_at DESC
      LIMIT $${paramIndex}
    `;
    params.push(limitNum);

    const { rows } = await pool.query(query, params);
    const ids = rows.map((r) => r.id);
    if (ids.length > 0) {
      const destResult = await pool.query(
        `SELECT * FROM freight_destinations
         WHERE freight_announcement_id = ANY($1)
         ORDER BY created_at ASC`,
        [ids]
      );
      const byFa = new Map();
      for (const d of destResult.rows) {
        const key = d.freight_announcement_id;
        if (!byFa.has(key)) byFa.set(key, []);
        byFa.get(key).push(d);
      }
      for (const announcement of rows) {
        announcement.destinations = byFa.get(announcement.id) || [];
        if (announcement.loading_date && typeof announcement.loading_date === 'string') {
          announcement.loading_date = announcement.loading_date.replace(/-/g, '/');
        }
      }
    }

    return res.json(rows);
  } catch (error) {
    console.error('❌ [getFreightAnnouncementsAdminSearch]', error);
    return res.status(500).json({ message: 'خطا در جستجوی اعلام بار' });
  }
}

/**
 * Fetches all freight announcements with related information.
 */
async function getFreightAnnouncements(req, res) {
  try {
    // بررسی و اضافه کردن ستون‌ها فقط یک‌بار در عمر پروسس
    if (!freightListSchemaReady) {
      try {
        await ensureFreightHelperDriverColumns(pool);
        await pool.query(`
          ALTER TABLE freight_announcements 
          ADD COLUMN IF NOT EXISTS assignment_finalized_at TIMESTAMPTZ
        `);
        await pool.query(`
          ALTER TABLE freight_announcements 
          ADD COLUMN IF NOT EXISTS awaiting_bill_of_lading_at TIMESTAMPTZ
        `);
        await pool.query(`
          ALTER TABLE freight_announcements 
          ADD COLUMN IF NOT EXISTS announcement_source VARCHAR(50) DEFAULT 'standard'
        `);
        await pool.query(`
          ALTER TABLE freight_announcements 
          ADD COLUMN IF NOT EXISTS exception_reason TEXT
        `);
        await pool.query(`
          ALTER TABLE freight_announcements 
          ADD COLUMN IF NOT EXISTS finance_exception_metadata_locked BOOLEAN DEFAULT FALSE
        `);
        await pool.query(`
          ALTER TABLE freight_announcements 
          ADD COLUMN IF NOT EXISTS display_pinned BOOLEAN DEFAULT FALSE
        `);
        await pool.query(`
          ALTER TABLE freight_announcements 
          ADD COLUMN IF NOT EXISTS display_sort_order INTEGER
        `);
        await ensureFinanceDispositionColumns(pool);
        await pool.query(`
          CREATE INDEX IF NOT EXISTS idx_freight_destinations_announcement_id
          ON freight_destinations (freight_announcement_id)
        `);
        freightListSchemaReady = true;
      } catch (alterError) {
        console.warn('⚠️ [getFreightAnnouncements] Could not ensure assignment/finalize columns exist:', alterError.message);
      }
    }

    if (['true', '1', 'yes'].includes(String(req.query.adminSearch || '').toLowerCase())) {
      return getFreightAnnouncementsAdminSearch(req, res);
    }
    
    // اگر includeLeftover=true باشد، Leftover را هم شامل می‌کند (برای صفحه برنامه ریزی)
    // ChangeRequested باید نمایش داده شود تا planner بتواند آن را ببیند و تأیید/رد کند
    // اگر includeFinalized=true باشد، Finalized و InTransit را هم شامل می‌کند (برای Freight Finance)
    // forTransportFinance=true: فقط تورهای قابل‌محاسبه مالی ترابری (سبک‌تر)
    const { includeLeftover, includeFinalized, includeFinanceExceptions, forTransportFinance } =
      req.query;
    const transportFinanceMode =
      forTransportFinance === 'true' || forTransportFinance === '1';
    
    let whereClause = "WHERE fa.status NOT IN (";
    if (includeFinalized === 'true' || transportFinanceMode) {
      // برای Freight Finance: فقط Reannounced, Archived, Cancelled را فیلتر کن
      whereClause += "'Reannounced', 'Archived', 'بایگانی شده', 'Cancelled'";
    } else {
      // برای Transport Live: Finalized را هم فیلتر کن
      whereClause += "'Finalized', 'Reannounced', 'Archived', 'بایگانی شده', 'Cancelled'";
    }
    if (includeLeftover !== 'true') {
      whereClause += ", 'Leftover', 'ReturnedToCreator'";
    }
    // حتی در includeFinalized (مالی) این وضعیت نباید بیاید
    if (includeFinalized === 'true' || transportFinanceMode) {
      whereClause += ", 'ReturnedToCreator', 'Leftover'";
    }
    whereClause += ")";

    const openIceCreamLoading = ['1', 'true', 'yes'].includes(
      String(req.query.openIceCreamLoading || '').toLowerCase()
    );
    if (openIceCreamLoading) {
      const iceCreamLines = lineTypeSqlAliases('IceCream')
        .map((line) => `'${String(line).replace(/'/g, "''")}'`)
        .join(', ');
      whereClause = `WHERE fa.line_type IN (${iceCreamLines})
        AND fa.status IN ('Finalized', 'نهایی شده')
        AND fa.assigned_driver_id IS NOT NULL
        AND fa.assigned_vehicle_id IS NOT NULL
        AND COALESCE(fa.assignment_finalized_at, da.assignment_finalized_at) IS NOT NULL
        AND (COALESCE(fa.assignment_finalized_at, da.assignment_finalized_at) AT TIME ZONE 'Asia/Tehran')::date
            = (NOW() AT TIME ZONE 'Asia/Tehran')::date`;
    }

    let transportFinanceFilter = '';
    if (transportFinanceMode) {
      transportFinanceFilter = `
        AND fa.status = 'Finalized'
        AND fa.assigned_driver_id IS NOT NULL
        AND fa.assigned_vehicle_id IS NOT NULL
        AND COALESCE(fa.finance_disposition, '') <> 'rejected'
        AND (
          COALESCE(fa.announcement_source, 'standard') = 'finance_exception'
          OR LOWER(COALESCE(fa.assignment_type, '')) IN ('company', 'شرکتی')
        )
      `;
    }
    
    // تور استثنایی مالی: در کارتابل ترابری/برنامه‌ریزی مخفی؛ در مالی ترابری (includeFinalized) نمایش داده شود
    let financeExceptionFilter = '';
    if (
      includeFinalized !== 'true' &&
      includeFinanceExceptions !== 'true' &&
      !transportFinanceMode
    ) {
      financeExceptionFilter = ` AND COALESCE(fa.announcement_source, 'standard') <> 'finance_exception'`;
    }

    console.log(`🔍 [getFreightAnnouncements] includeLeftover=${includeLeftover}, includeFinalized=${includeFinalized}, includeFinanceExceptions=${includeFinanceExceptions}, forTransportFinance=${transportFinanceMode}, whereClause=${whereClause}`);
    
    // Get user role and ID for filtering
    const userRole = req.user?.role || req.user?.userRole;
    const userId = req.user?.id || req.user?.userId;
    const isPlanningEmployee = isPlanningEmployeeRole(userRole);
    const isSalesExpert = isSalesExpertRole(userRole);
    const isPlanningManager = userRole === 'planner_manager' || userRole === 'مدیر برنامه‌ریزی';
    
    // کارمند/کارشناس: اعلام‌بارهای خودشان + ردیف‌هایی که مقصدشان بعد از ادغام روی اعلام‌بار دیگری رفته
    let userFilter = '';
    let hasOriginalCreatorCol = hasOriginalCreatorColCache;
    if (hasOriginalCreatorCol === null) {
      try {
        const colCheck = await pool.query(`
          SELECT 1
          FROM information_schema.columns
          WHERE table_name = 'freight_destinations'
            AND column_name = 'original_created_by_user_id'
          LIMIT 1
        `);
        hasOriginalCreatorCol = (colCheck.rowCount || 0) > 0;
        hasOriginalCreatorColCache = hasOriginalCreatorCol;
      } catch (_) {
        hasOriginalCreatorCol = false;
        hasOriginalCreatorColCache = false;
      }
    }

    // کارمند/کارشناس:
    // - پاستوریزه: همه ردیف‌های پاستوریزه را می‌بینند (مسیر مشترک)
    // - بستنی / لبنیات-فروتلند: فقط اعلام‌بار خودشان (+ مقصدهای منتقل‌شده به ردیف دیگر)
    if ((isPlanningEmployee || isSalesExpert) && userId) {
      const safeUserId = String(userId).replace(/'/g, "''");
      if (hasOriginalCreatorCol) {
        userFilter = ` AND (
          fa.line_type IN ${DAIRY_LINE_TYPES_SQL}
          OR fa.created_by_user_id = '${safeUserId}'
          OR EXISTS (
            SELECT 1
            FROM freight_destinations d_own
            WHERE d_own.freight_announcement_id = fa.id
              AND d_own.original_created_by_user_id = '${safeUserId}'
          )
        )`;
      } else {
        userFilter = ` AND (
          fa.line_type IN ${DAIRY_LINE_TYPES_SQL}
          OR fa.created_by_user_id = '${safeUserId}'
        )`;
      }
    }
    
    const branchCityFilter = '';

    const isCarrierUser = userRole === 'carrier_user';
    if (isCarrierUser && userId) {
      try {
        const carrierRow = await pool.query('SELECT carrier_id FROM users WHERE id = $1', [userId]);
        const carrierId = carrierRow.rows[0]?.carrier_id;
        if (!carrierId) {
          return res.json({ announcements: [], total: 0 });
        }
        userFilter += ` AND fa.handoff_carrier_id = '${carrierId}' AND fa.handoff_status = 'with_carrier'`;
        console.log(`🚚 [getFreightAnnouncements] Carrier filter for carrier_id=${carrierId}`);
      } catch (carrierFilterErr) {
        console.error('❌ [getFreightAnnouncements] Carrier filter error:', carrierFilterErr);
        return res.json({ announcements: [], total: 0 });
      }
    }
    
    // بررسی اینکه کدام ستون name در جدول users وجود دارد
    let nameColumn = usersNameColumnCache;
    if (!nameColumn) {
      const columnCheck = await pool.query(`
        SELECT column_name 
        FROM information_schema.columns 
        WHERE table_name = 'users' 
        AND column_name IN ('full_name', 'name')
      `);
      const hasFullName = columnCheck.rows.some(r => r.column_name === 'full_name');
      const hasName = columnCheck.rows.some(r => r.column_name === 'name');
      nameColumn = hasFullName ? 'full_name' : (hasName ? 'name' : 'username');
      usersNameColumnCache = nameColumn;
    }

    let isReannouncementSelect;
    if (hasIsReannouncementColCache === null) {
      const reannounceColCheck = await pool.query(`
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'freight_announcements' AND column_name = 'is_reannouncement'
      `);
      hasIsReannouncementColCache = (reannounceColCheck.rowCount || 0) > 0;
    }
    isReannouncementSelect = hasIsReannouncementColCache
      ? 'COALESCE(fa.is_reannouncement, FALSE) AS is_reannouncement'
      : 'FALSE AS is_reannouncement';

    // در حالت مالی ترابری subquery همبسته را در SELECT اصلی نمی‌گذاریم؛
    // بعد از گرفتن لیست، assigned_at را با یک query batch پر می‌کنیم (سبک + تاریخ تخصیص درست).
    const assignedAtSelect = transportFinanceMode
      ? 'NULL::timestamptz as assigned_at'
      : `(
          SELECT MAX(src.ts)
          FROM (
            SELECT fah.created_at AS ts
            FROM freight_announcement_history fah
            WHERE fah.freight_announcement_id = fa.id
              AND fah.action IN (
                'ASSIGNED',
                'REASSIGNED',
                'ASSIGNED_STAGE1',
                'ASSIGNED_STAGE2'
              )
            UNION ALL
            SELECT da_src.created_at AS ts
            FROM dispatch_assignments da_src
            WHERE da_src.freight_announcement_id = fa.id
              AND (da_src.is_cancelled IS NULL OR da_src.is_cancelled = FALSE)
          ) src
        ) as assigned_at`;
    const { rows } = await pool.query(`
      SELECT DISTINCT ON (fa.id)
        fa.*,
        fa.rejection_reason,
        -- اطلاعات کارمند اعلام‌کننده
        u_creator.id as creator_user_id,
        u_creator.${nameColumn} as creator_full_name,
        u_creator.username as creator_username,
        -- اگر admin مقدار صریح set کرده، از آن استفاده کن، در غیر این صورت از JOIN
        -- نام راننده ذخیره‌شده روی اعلام بار (بدون JOIN) — برای تفکیک از نام باربری
        fa.assigned_driver_name,
        fa.carrier_name,
        COALESCE(fa.assigned_driver_name, d.name, pd.name) as resolved_driver_name,
        COALESCE(d.mobile, pd.mobile) as resolved_driver_contact,
        COALESCE(fa.assigned_driver_employee_id, d.employee_id, pd.driver_smart_id) as assigned_driver_employee_id,
        COALESCE(fa.assigned_vehicle_model, v.model) as assigned_vehicle_model,
        COALESCE(fa.assigned_vehicle_brand, v.brand) as assigned_vehicle_brand,
        COALESCE(fa.vehicle_plate, 
          CASE WHEN v.plate_part1 IS NOT NULL 
            THEN CONCAT(v.plate_part1, v.plate_letter, v.plate_part2, '-', v.plate_city_code)
            ELSE NULL 
          END
        ) as vehicle_plate,
        v.plate_part1, v.plate_letter, v.plate_part2, v.plate_city_code,
        COALESCE(fa.assignment_finalized_at, da.assignment_finalized_at) as assignment_finalized_at,
        ${assignedAtSelect},
        -- تشخیص assignment_type: اگر driver در personal_drivers است، personal است
        CASE 
          WHEN pd.id IS NOT NULL THEN 'personal'
          WHEN fa.assignment_type IS NOT NULL THEN fa.assignment_type
          WHEN d.id IS NOT NULL THEN 'company'
          ELSE NULL
        END as detected_assignment_type,
        ${isReannouncementSelect}
      FROM freight_announcements fa
      LEFT JOIN users u_creator ON fa.created_by_user_id = u_creator.id
      LEFT JOIN drivers d ON fa.assigned_driver_id = d.id
      LEFT JOIN vehicles v ON fa.assigned_vehicle_id = v.id
      LEFT JOIN personal_drivers pd ON fa.assigned_driver_id = pd.id
      LEFT JOIN LATERAL (
        SELECT assignment_finalized_at
        FROM dispatch_assignments
        WHERE freight_announcement_id = fa.id 
          AND (is_cancelled IS NULL OR is_cancelled = FALSE)
        ORDER BY created_at DESC
        LIMIT 1
      ) da ON true
      ${whereClause}${userFilter}${branchCityFilter}${financeExceptionFilter}${transportFinanceFilter}
      ORDER BY fa.id, fa.created_at DESC
    `);
    
    const finalizedCount = rows.filter(r => r.status === 'Finalized').length;
    const inTransitCount = rows.filter(r => r.status === 'InTransit').length;
    const leftoverCount = rows.filter(r => r.status === 'Leftover').length;
    const pendingPersonalCount = rows.filter(r => r.status === 'PendingPersonalAssignment').length;
    const pendingCompanyCount = rows.filter(r => r.status === 'PendingCompanyAssignment').length;
    console.log(`📊 [getFreightAnnouncements] Found ${rows.length} announcements. Status breakdown:`, {
      PendingPersonalAssignment: pendingPersonalCount,
      PendingCompanyAssignment: pendingCompanyCount,
      Leftover: leftoverCount,
      Finalized: finalizedCount,
      InTransit: inTransitCount,
      userRole: req.user?.role || req.user?.userRole,
      userId: req.user?.id || req.user?.userId
    });
    
    // Fetch destinations in one query (به‌جای N+1) و تبدیل تاریخ‌ها
    await ensureDestinationSortOrderColumn();
    const allDestinationsStats = {
      total: 0,
      pakhsh: 0,
      namayande: 0,
      namayandeNames: new Set(),
      sampleDestinations: []
    };

    const destByAnnId = new Map();
    if (rows.length > 0) {
      const annIds = rows.map((r) => r.id);

      // کارتابل مالی: تاریخ تخصیص را یکجا برای همان IDها بگیر (نه NULL و نه subquery همبسته)
      if (transportFinanceMode) {
        try {
          const assignedRes = await pool.query(
            `SELECT freight_announcement_id, MAX(ts) AS assigned_at
             FROM (
               SELECT fah.freight_announcement_id, fah.created_at AS ts
               FROM freight_announcement_history fah
               WHERE fah.freight_announcement_id = ANY($1)
                 AND fah.action IN (
                   'ASSIGNED',
                   'REASSIGNED',
                   'ASSIGNED_STAGE1',
                   'ASSIGNED_STAGE2'
                 )
               UNION ALL
               SELECT da_src.freight_announcement_id, da_src.created_at AS ts
               FROM dispatch_assignments da_src
               WHERE da_src.freight_announcement_id = ANY($1)
                 AND (da_src.is_cancelled IS NULL OR da_src.is_cancelled = FALSE)
             ) src
             GROUP BY freight_announcement_id`,
            [annIds]
          );
          const assignedById = new Map(
            assignedRes.rows.map((r) => [String(r.freight_announcement_id), r.assigned_at])
          );
          for (const row of rows) {
            row.assigned_at = assignedById.get(String(row.id)) || null;
          }
        } catch (assignedErr) {
          console.error('❌ [getFreightAnnouncements] batch assigned_at (finance):', assignedErr.message);
        }
      }

      let destResult;
      if (hasOriginalCreatorCol) {
        destResult = await pool.query(
          `SELECT
             d.*,
             u_orig.id AS original_creator_user_id,
             u_orig.${nameColumn} AS original_creator_full_name,
             u_orig.username AS original_creator_username
           FROM freight_destinations d
           LEFT JOIN users u_orig ON u_orig.id = d.original_created_by_user_id
           WHERE d.freight_announcement_id = ANY($1)
           ORDER BY d.freight_announcement_id,
                    COALESCE(d.sort_order, 999999) ASC,
                    d.created_at ASC`,
          [annIds]
        );
      } else {
        destResult = await pool.query(
          `SELECT *
           FROM freight_destinations
           WHERE freight_announcement_id = ANY($1)
           ORDER BY freight_announcement_id,
                    COALESCE(sort_order, 999999) ASC,
                    created_at ASC`,
          [annIds]
        );
      }
      for (const dest of destResult.rows) {
        const key = String(dest.freight_announcement_id);
        if (!destByAnnId.has(key)) destByAnnId.set(key, []);
        destByAnnId.get(key).push(dest);
      }
    }

    for (let announcement of rows) {
      const destRowsList = destByAnnId.get(String(announcement.id)) || [];
      announcement.destinations = destRowsList.map((dest) => ({
        ...dest,
        tonnage: normalizeTonnageKg(dest.tonnage),
      }));
      const creatorNames = [];
      const seenCreators = new Set();
      const annCreatorLabel = announcement.creator_full_name || announcement.creator_username;
      const annCreatorKey =
        announcement.created_by_user_id || announcement.creator_user_id || annCreatorLabel;
      // فقط سازندگان واقعی مقصدها (original یا fallback به اعلام‌کننده ردیف) — نه union اجباری با host
      for (const dest of announcement.destinations) {
        const label =
          dest.original_creator_full_name ||
          dest.original_creator_username ||
          annCreatorLabel;
        const key =
          dest.original_created_by_user_id ||
          dest.original_creator_user_id ||
          annCreatorKey;
        if (label && key && !seenCreators.has(String(key))) {
          seenCreators.add(String(key));
          creatorNames.push(label);
        }
      }
      if (creatorNames.length === 0 && annCreatorLabel && annCreatorKey) {
        creatorNames.push(annCreatorLabel);
      }
      if (creatorNames.length > 0) {
        announcement.destination_creator_names = creatorNames.join('، ');
      }
      
      // آمار representative_name
      destRowsList.forEach(dest => {
        allDestinationsStats.total++;
        const repName = dest.representative_name || '';
        const normalizedRepName = repName === null || repName === '' ? '' : repName;
        const isPakhsh = normalizedRepName === 'پخش' || normalizedRepName === '';
        
        if (isPakhsh) {
          allDestinationsStats.pakhsh++;
        } else {
          allDestinationsStats.namayande++;
          allDestinationsStats.namayandeNames.add(normalizedRepName);
          if (allDestinationsStats.sampleDestinations.length < 10) {
            allDestinationsStats.sampleDestinations.push({
              annId: announcement.id,
              annCode: announcement.announcement_code || 'N/A',
              city: dest.city || '',
              repName: normalizedRepName,
              destId: dest.id
            });
          }
        }
      });
      
      // اگر assignment_type null است اما detected_assignment_type داریم، از آن استفاده کن
      if (!announcement.assignment_type && announcement.detected_assignment_type) {
        announcement.assignment_type = announcement.detected_assignment_type;
      }
      // شرکتی: نام/پلاک اغلب فقط روی drivers/vehicles است — برای پنل ادمین روی اعلام‌بار هم برگردان
      if (!announcement.assigned_driver_name && announcement.resolved_driver_name) {
        announcement.assigned_driver_name = announcement.resolved_driver_name;
      }
      if (!announcement.assigned_driver_contact && announcement.resolved_driver_contact) {
        announcement.assigned_driver_contact = announcement.resolved_driver_contact;
      }
      
      // تبدیل فرمت تاریخ از 1404-08-14 به 1404/08/14 (اگر لازم باشد)
      if (announcement.loading_date) {
        const before = announcement.loading_date;
        announcement.loading_date = normalizeJalaliDate(announcement.loading_date);
        if (before !== announcement.loading_date) {
          console.log(`📅 [getFreightAnnouncements] ID ${announcement.id}: "${before}" → "${announcement.loading_date}"`);
        }
      }
      
      // normalize delivery_date هم
      if (announcement.delivery_date) {
        announcement.delivery_date = normalizeJalaliDate(announcement.delivery_date);
      }
    }
    
    // لاگ آمار نماینده‌ها و پخش‌ها
    console.log('📊 [getFreightAnnouncements] آمار نماینده‌ها و پخش‌ها:', {
      totalDestinations: allDestinationsStats.total,
      pakhshCount: allDestinationsStats.pakhsh,
      namayandeCount: allDestinationsStats.namayande,
      uniqueNamayandeNames: Array.from(allDestinationsStats.namayandeNames),
      sampleNamayandeDestinations: allDestinationsStats.sampleDestinations
    });
    
    // لاگ نمونه برای بررسی
    if (rows.length > 0) {
      console.log(`📅 [getFreightAnnouncements] Sample first item:`, {
        id: rows[0].id,
        loading_date: rows[0].loading_date,
        type: typeof rows[0].loading_date
      });
    }
    
    const payload = openIceCreamLoading
      ? rows.filter((row) => isIceCreamOpenLoading(row))
      : rows;
    res.json(payload);
  } catch (error) {
    console.error('Failed to get freight announcements:', error);
    res.status(500).json({ message: 'Internal server error while fetching freight announcements.' });
  }
}

/**
 * Fetches a single freight announcement by ID.
 */
async function getFreightAnnouncementById(req, res) {
  const { id } = req.params;
  try {
    const { rows } = await pool.query('SELECT * FROM freight_announcements WHERE id = $1', [id]);
    if (rows.length === 0) {
      return res.status(404).json({ message: 'Freight announcement not found.' });
    }
    
    // تبدیل فرمت تاریخ از 1404-08-14 به 1404/08/14 (اگر لازم باشد)
    const announcement = rows[0];
    console.log(`📅 [getFreightAnnouncementById] ID ${id}: Loading from DB:`, {
      loading_date: announcement.loading_date,
      type: typeof announcement.loading_date
    });
    
    if (announcement.loading_date) {
      const before = announcement.loading_date;
      announcement.loading_date = normalizeJalaliDate(announcement.loading_date);
      console.log(`📅 [getFreightAnnouncementById] ID ${id}: After normalization:`, {
        before,
        after: announcement.loading_date
      });
    }
    
    // normalize delivery_date هم
    if (announcement.delivery_date) {
      announcement.delivery_date = normalizeJalaliDate(announcement.delivery_date);
    }
    
    // پیمایش مصوب = بیشترین round_trip_km بین همه شهرهای مقصد (نه فقط اولین مقصد)
    const destRows = await pool.query(
      'SELECT city FROM freight_destinations WHERE freight_announcement_id = $1 ORDER BY created_at ASC',
      [id]
    );

    if (destRows.rows.length > 0) {
      let maxKm = 0;
      let maxDays = null;
      for (const dest of destRows.rows) {
        const city = (dest.city || '').trim();
        if (!city) continue;
        const routeRows = await pool.query(
          `SELECT round_trip_km, expected_days
           FROM dispatch_routes
           WHERE is_active = TRUE AND LOWER(TRIM(city)) = LOWER(TRIM($1))
           ORDER BY round_trip_km DESC
           LIMIT 1`,
          [city]
        );
        if (routeRows.rows.length > 0) {
          const km = Number(routeRows.rows[0].round_trip_km) || 0;
          if (km > maxKm) {
            maxKm = km;
            maxDays = routeRows.rows[0].expected_days ?? null;
          }
        }
      }
      if (maxKm > 0) {
        announcement.approved_kilometers = maxKm;
        announcement.approved_mission_days = maxDays;
      }
    }
    
    // دریافت شماره بارنامه و تاریخ صدور بارنامه از freight_transactions اگر وجود دارد
    const transactionRows = await pool.query(
      'SELECT bill_of_lading_number, transaction_date FROM freight_transactions WHERE announcement_id = $1 ORDER BY created_at DESC LIMIT 1',
      [id]
    );
    
    if (transactionRows.rows.length > 0) {
      announcement.bill_of_lading_number = transactionRows.rows[0].bill_of_lading_number || null;
      announcement.bill_of_lading_date = transactionRows.rows[0].transaction_date || null;
    }
    
    // دریافت تمام مقاصد
    await ensureDestinationSortOrderColumn();
    const allDestRows = await pool.query(
      'SELECT * FROM freight_destinations WHERE freight_announcement_id = $1 ORDER BY COALESCE(sort_order, 999999) ASC, created_at ASC',
      [id]
    );
    announcement.destinations = allDestRows.rows;
    
    res.json(announcement);
  } catch (error) {
    console.error(`Failed to get freight announcement ${id}:`, error);
    res.status(500).json({ message: 'Internal server error while fetching the freight announcement.' });
  }
}

function isLockedDriverCalculation(row) {
  const status = String(row?.commission_status || '').toLowerCase();
  return Boolean(
    row?.is_paid === true ||
      row?.period_id ||
      status === 'commission_calculated' ||
      status === 'paid'
  );
}

function parseAssignmentFinalizedAtInput(value) {
  if (value === undefined) return { provided: false, date: undefined };
  if (value === null || String(value).trim() === '') return { provided: true, date: null };
  const s = String(value).trim();
  const year = Number(s.slice(0, 4));
  if (/^\d{4}-\d{2}-\d{2}/.test(s) && year >= 1700) {
    const [gy, gm, gd] = s.slice(0, 10).split('-').map(Number);
    if (!gy || !gm || !gd) return { provided: true, date: null };
    return { provided: true, date: new Date(gy, gm - 1, gd, 12, 0, 0) };
  }
  const jalali = s.replace(/-/g, '/');
  if (/^\d{4}\/\d{1,2}\/\d{1,2}/.test(jalali)) {
    const d = parseJalaliDateString(jalali.split(/[ T]/)[0]);
    if (d) d.setHours(12, 0, 0, 0);
    return { provided: true, date: d || null };
  }
  const d = new Date(s);
  return { provided: true, date: Number.isNaN(d.getTime()) ? null : d };
}

/** وقتی ادمین راننده/خودرو را در مدیریت اعلام بار عوض می‌کند، مالی و تخصیص نوبت هم باید همان را ببینند. */
async function syncLinkedAssignmentAfterAdminEdit(client, {
  announcementId,
  oldDriverId,
  newDriverId,
  newVehicleId,
  helperDriverId,
  helperDriverName,
  helperDriverEmployeeId,
  assignmentFinalizedAt,
  vehicleType,
}) {
  const nextDriver = newDriverId ? String(newDriverId).trim() : '';
  const prevDriver = oldDriverId ? String(oldDriverId).trim() : '';
  const nextVehicle = newVehicleId ? String(newVehicleId).trim() : '';
  const driverChanged = Boolean(prevDriver && nextDriver && prevDriver !== nextDriver);
  const finalizedAt =
    assignmentFinalizedAt === undefined ? undefined : assignmentFinalizedAt;

  const ensureCompanyDriver = async (driverId) => {
    if (!driverId) return false;
    const check = await client.query(
      `SELECT id FROM drivers WHERE id = $1 AND COALESCE(is_deleted, FALSE) = FALSE LIMIT 1`,
      [driverId]
    );
    return check.rowCount > 0;
  };

  const resolveVehicleId = async (vehicleId) => {
    if (!vehicleId) return null;
    const check = await client.query('SELECT id FROM vehicles WHERE id = $1 LIMIT 1', [vehicleId]);
    return check.rowCount ? String(check.rows[0].id) : null;
  };

  try {
    const existing = await client.query(
      `SELECT id FROM dispatch_assignments
       WHERE freight_announcement_id = $1
         AND (is_cancelled IS NULL OR is_cancelled = FALSE)
       LIMIT 1`,
      [announcementId]
    );

    if (existing.rowCount > 0) {
      if (nextDriver) {
        await client.query(
          `UPDATE dispatch_assignments
           SET driver_id = $2,
               vehicle_id = COALESCE($3, vehicle_id)
           WHERE freight_announcement_id = $1
             AND (is_cancelled IS NULL OR is_cancelled = FALSE)`,
          [announcementId, nextDriver, nextVehicle || null]
        );
      }
      if (finalizedAt !== undefined) {
        await client.query(
          `UPDATE dispatch_assignments
           SET assignment_finalized_at = $2
           WHERE freight_announcement_id = $1
             AND (is_cancelled IS NULL OR is_cancelled = FALSE)`,
          [announcementId, finalizedAt]
        );
      }
    } else if (nextDriver && (await ensureCompanyDriver(nextDriver))) {
      const vehicleId = await resolveVehicleId(nextVehicle);
      const categoryLabel = vehicleType ? String(vehicleType).trim() || null : null;
      const destRoute = await client.query(
        `SELECT dr2.id, dr2.round_trip_km
         FROM freight_destinations fd
         INNER JOIN dispatch_routes dr2
           ON dr2.is_active = TRUE
          AND REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(dr2.city, ''), 'ي', 'ی'), 'ك', 'ک'), '‌', ''), ' ', '')
            = REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(fd.city, ''), 'ي', 'ی'), 'ك', 'ک'), '‌', ''), ' ', '')
         WHERE fd.freight_announcement_id = $1
         ORDER BY COALESCE(dr2.round_trip_km, 0) DESC NULLS LAST
         LIMIT 1`,
        [announcementId]
      );
      const routeRow = destRoute.rows[0] || null;
      await client.query(
        `INSERT INTO dispatch_assignments
           (id, freight_announcement_id, vehicle_id, driver_id, stage, assignment_finalized_at,
            created_at, vehicle_category, queue_type, is_cancelled, route_id, distance_km)
         VALUES ($1, $2, $3, $4, $5, $6, COALESCE($6, NOW()), $7, $8, FALSE, $9, $10)`,
        [
          crypto.randomUUID(),
          announcementId,
          vehicleId,
          nextDriver,
          'stage2',
          finalizedAt === undefined ? null : finalizedAt,
          categoryLabel,
          'far',
          routeRow ? routeRow.id : null,
          routeRow && routeRow.round_trip_km != null ? Number(routeRow.round_trip_km) : null,
        ]
      );
    }
  } catch (err) {
    console.warn('⚠️ [updateFreightAnnouncement] sync dispatch_assignments:', err.message);
  }

  try {
    const tableCheck = await client.query(
      `SELECT 1 FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = 'driver_calculations'`
    );
    if (tableCheck.rowCount) {
      if (helperDriverId !== undefined || helperDriverName !== undefined) {
        await client.query(
          `UPDATE driver_calculations
           SET helper_driver_id = $2,
               helper_driver_name = $3,
               helper_driver_employee_id = $4
           WHERE announcement_id = $1
             AND COALESCE(is_paid, FALSE) = FALSE
             AND period_id IS NULL
             AND LOWER(COALESCE(commission_status, '')) NOT IN ('commission_calculated', 'paid')`,
          [
            announcementId,
            helperDriverId ? String(helperDriverId) : null,
            helperDriverName ? String(helperDriverName).trim() || null : null,
            helperDriverEmployeeId ? String(helperDriverEmployeeId).trim() || null : null,
          ]
        );
      }

      if (driverChanged) {
        const oldCalcs = await client.query(
          `SELECT id, is_paid, period_id, commission_status
           FROM driver_calculations
           WHERE announcement_id = $1 AND driver_id = $2`,
          [announcementId, prevDriver]
        );
        const newCalcs = await client.query(
          `SELECT id, is_paid, period_id, commission_status
           FROM driver_calculations
           WHERE announcement_id = $1 AND driver_id = $2`,
          [announcementId, nextDriver]
        );
        const newHasOpen = newCalcs.rows.some((r) => !isLockedDriverCalculation(r));
        const newHasAny = newCalcs.rowCount > 0;

        for (const row of oldCalcs.rows) {
          if (isLockedDriverCalculation(row)) continue;
          if (newHasOpen || newHasAny) {
            await client.query(`DELETE FROM driver_calculations WHERE id = $1`, [row.id]);
          } else {
            await client.query(
              `UPDATE driver_calculations SET driver_id = $1 WHERE id = $2`,
              [nextDriver, row.id]
            );
          }
        }
      }
    }
  } catch (err) {
    console.warn('⚠️ [updateFreightAnnouncement] sync driver_calculations:', err.message);
  }
}

/**
 * Updates an existing freight announcement. Supports updating status and core fields.
 * If destinations are provided, replaces existing destinations.
 * با ثبت کامل تغییرات در تاریخچه
 */
async function updateFreightAnnouncement(req, res) {
  const { id } = req.params;
  const userId = req.user?.id || req.user?.userId; // استخراج userId در ابتدای تابع
  try {
    await ensureJalaliDateColumns();
    await ensureFreightHelperDriverColumns();

    let {
      loadingDate,
      deliveryDate, // تاریخ تحویل بار (برای بستنی)
      lineType,
      cargoValue,
      vehicleType,
      notes,
      status,
      destinations,
      originCity,
      brand,
      representativeType,
      representativeName,
      cartonCount,
      palletCount,
      loadingType,
      priority,
      products,
      platformArrivalTime,
      announcementWeekDay,
      // فیلدهای تخصیص و مالی (برای ویرایش توسط admin)
      totalFreightCost,
      tariffFreightCost,
      billOfLadingNumber,
      assignedDriverId,
      assignedDriverName,
      assignedDriverEmployeeId,
      assignedVehicleId,
      assignedVehicleModel,
      assignedVehicleBrand,
      vehiclePlate,
      assignmentType,
      helperDriverId,
      helperDriverName,
      helperDriverEmployeeId,
      helperDriverContact,
      assignmentFinalizedAt,
    } = req.body || {};
    const helperDriverIdRaw = helperDriverId ?? req.body?.helper_driver_id;
    const helperDriverNameRaw = helperDriverName ?? req.body?.helper_driver_name;
    const helperDriverEmployeeIdRaw =
      helperDriverEmployeeId ?? req.body?.helper_driver_employee_id;
    const helperDriverContactRaw = helperDriverContact ?? req.body?.helper_driver_contact;
    const assignmentFinalizedParsed = parseAssignmentFinalizedAtInput(
      assignmentFinalizedAt !== undefined
        ? assignmentFinalizedAt
        : req.body?.assignment_finalized_at
    );

    const weekDayInput =
      announcementWeekDay !== undefined && announcementWeekDay !== null && announcementWeekDay !== ''
        ? announcementWeekDay
        : req.body?.announcement_week_day;

    // ستون ترتیب مقصد را قبل از تراکنش بساز (تا با ROLLBACK حذف نشود)
    await ensureDestinationSortOrderColumn();

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // 1. گرفتن رکورد قبلی (برای مقایسه)
      const oldRecordQuery = await client.query('SELECT * FROM freight_announcements WHERE id = $1', [id]);
      if (oldRecordQuery.rowCount === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ message: 'Freight announcement not found.' });
      }
      const oldRecord = oldRecordQuery.rows[0];
      const role = req.user?.role;
      const lisCodeOnlyRequested = req.body?.lisCodeOnly === true;
      const remittanceOnlyRequested = req.body?.remittanceOnly === true;
      const isPlannerOrSales =
        isPlanningEmployeeRole(role) || isSalesExpertRole(role);
      const isKeeper = isWarehouseKeeperRole(role);
      const isDairyAnnouncement = isDairyLineTypeValue(lineType || oldRecord.line_type);
      const isIceCreamAnnouncement = isIceCreamLineType(oldRecord.line_type);
      if (isDairyAnnouncement && Array.isArray(destinations) && destinations.length > 10) {
        await client.query('ROLLBACK');
        return res.status(400).json({ message: 'اعلام بار پاستوریزه حداکثر ۱۰ مقصد دارد.' });
      }

      // مسیر باریک بستنی: فقط سکو / حواله‌گیر / ارجاع به بارچین — بدون کد LIS و بدون اجبار فیلد
      if (remittanceOnlyRequested) {
        if (!isKeeper) {
          await client.query('ROLLBACK');
          return res.status(403).json({
            message: 'ثبت حواله بستنی فقط برای انباردار مجاز است.',
          });
        }
        if (!isIceCreamAnnouncement) {
          await client.query('ROLLBACK');
          return res.status(403).json({
            message: 'ثبت حواله بدون کد LIS فقط برای لاین بستنی مجاز است.',
          });
        }
        const owns = await keeperOwnsAnnouncement(userId, oldRecord);
        if (!owns) {
          await client.query('ROLLBACK');
          return res.status(403).json({
            message: 'این اعلام بار مربوط به انبار شما نیست.',
          });
        }
        if (
          !isIceCreamOpenLoading(oldRecord) &&
          (isAssignmentFinalizedRecord(oldRecord) ||
            !isDairyLisOnlyWindowStatus(oldRecord.status))
        ) {
          await client.query('ROLLBACK');
          return res.status(403).json({
            message: 'در این وضعیت امکان ثبت یا ویرایش حواله وجود ندارد.',
          });
        }

        const dockRaw = req.body?.dockNumber ?? req.body?.dock_number;
        const dockStr = String(dockRaw == null ? '' : dockRaw).trim();
        let dockNumber = null;
        if (dockStr) {
          if (!/^\d+$/.test(dockStr)) {
            await client.query('ROLLBACK');
            return res.status(400).json({ message: 'شماره سکو باید فقط عدد باشد.' });
          }
          dockNumber = Number(dockStr);
          if (!Number.isInteger(dockNumber) || dockNumber < 1) {
            await client.query('ROLLBACK');
            return res.status(400).json({ message: 'شماره سکو باید فقط عدد باشد.' });
          }
        }

        const receiverId = String(
          req.body?.remittanceReceiverId || req.body?.remittance_receiver_id || ''
        ).trim();
        const receiverNameRaw = String(
          req.body?.remittanceReceiverName || req.body?.remittance_receiver_name || ''
        ).trim();
        if (!receiverId && receiverNameRaw) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            message: 'حواله‌گیر را فقط از فهرست تعریف‌شده انتخاب کنید. ورود دستی مجاز نیست.',
          });
        }
        let receiverName = null;
        if (receiverId) {
          const receiverRes = await client.query(
            `SELECT id, full_name FROM lis_remittance_receivers
             WHERE id = $1 AND is_active = TRUE`,
            [receiverId]
          );
          if (!receiverRes.rowCount) {
            await client.query('ROLLBACK');
            return res.status(400).json({
              message: 'حواله‌گیر نامعتبر است. فقط از فهرست تعریف‌شده انتخاب کنید.',
            });
          }
          receiverName = receiverRes.rows[0].full_name;
        }

        const referredRaw =
          req.body?.remittanceReferredToPicker ?? req.body?.remittance_referred_to_picker;
        const referred = referredRaw === true || referredRaw === 'true' || referredRaw === 1;
        await client.query(
          `UPDATE freight_announcements
           SET dock_number = $2,
               remittance_receiver_id = $3,
               remittance_receiver_name = $4,
               remittance_referred_to_picker = $5,
               updated_at = NOW()
           WHERE id = $1`,
          [id, dockNumber, receiverId || null, receiverName, referred]
        );

        try {
          let remittanceUserName =
            req.user?.username ||
            req.user?.name ||
            req.user?.fullName ||
            'کاربر';
          let remittanceDescription = 'ثبت حواله بستنی';
          try {
            const { getKeeperActor } = require('./warehouseController');
            const actor = await getKeeperActor(userId);
            remittanceUserName = actor.historyName || remittanceUserName;
            remittanceDescription = `ثبت حواله توسط ${remittanceUserName}`;
          } catch (actorErr) {
            remittanceDescription = 'ثبت حواله توسط انباردار';
            console.warn('⚠️ [updateFreightAnnouncement] keeper actor lookup skipped:', actorErr?.message);
          }
          if (receiverName) remittanceDescription += ` — حواله‌گیر ${receiverName}`;
          if (dockNumber) remittanceDescription += ` — سکو ${dockNumber}`;
          if (referred) remittanceDescription += ' — حواله به بارچین ارجاع شده';
          await logFreightHistory({
            announcementId: id,
            userId,
            userName: remittanceUserName,
            action: 'REMITTANCE_UPDATED',
            newStatus: oldRecord.status,
            description: remittanceDescription,
            ipAddress: req.ip,
            client,
          });
        } catch (histErr) {
          console.warn('⚠️ [updateFreightAnnouncement] remittance history log skipped:', histErr?.message);
        }

        await client.query('COMMIT');

        const destRows = await pool.query(
          `SELECT * FROM freight_destinations
           WHERE freight_announcement_id = $1
           ORDER BY COALESCE(sort_order, 999999) ASC, created_at ASC`,
          [id]
        );
        const { rows } = await pool.query(
          'SELECT * FROM freight_announcements WHERE id = $1',
          [id]
        );
        const updated = rows[0];
        if (updated?.loading_date) {
          updated.loading_date = normalizeJalaliDate(updated.loading_date);
        }
        if (updated?.delivery_date) {
          updated.delivery_date = normalizeJalaliDate(updated.delivery_date);
        }
        updated.destinations = destRows.rows;

        try {
          const realtimeService = require('../services/realtimeService');
          realtimeService.notifyAnnouncementUpdate(
            id,
            'updated',
            {
              status: updated.status,
              lineType: updated.line_type,
              destinations: mapDestRowsForRealtime(destRows.rows),
            },
            userId
          );
        } catch (realtimeError) {
          console.error(
            '❌ [updateFreightAnnouncement] remittance realtime notification error:',
            realtimeError
          );
        }

        return res.json(updated);
      }

      // مسیر باریک: فقط به‌روزرسانی کد LIS مقاصد (پاستوریزه، بعد از ارجاع تا قبل اتمام تخصیص)
      if (lisCodeOnlyRequested) {
        if (isKeeper) {
          if (!isDairyAnnouncement) {
            await client.query('ROLLBACK');
            return res.status(403).json({
              message: 'ثبت کد LIS فقط برای لاین پاستوریزه مجاز است.',
            });
          }
          const owns = await keeperOwnsAnnouncement(userId, oldRecord);
          if (!owns) {
            await client.query('ROLLBACK');
            return res.status(403).json({
              message: 'این اعلام بار مربوط به انبار شما نیست.',
            });
          }
        } else if (!isPlannerOrSales || !isDairyAnnouncement) {
          await client.query('ROLLBACK');
          return res.status(403).json({
            message:
              'ثبت کد LIS فقط برای کارمند برنامه‌ریزی / کارشناس فروش و لاین پاستوریزه مجاز است.',
          });
        }
        if (
          isAssignmentFinalizedRecord(oldRecord) ||
          !isDairyLisOnlyWindowStatus(oldRecord.status)
        ) {
          await client.query('ROLLBACK');
          return res.status(403).json({
            message: 'در این وضعیت امکان ثبت یا ویرایش کد LIS وجود ندارد.',
          });
        }
        if (!Array.isArray(destinations)) {
          await client.query('ROLLBACK');
          return res.status(400).json({ message: 'destinations الزامی است.' });
        }

        const existingDestQuery = await client.query(
          `SELECT id FROM freight_destinations WHERE freight_announcement_id = $1`,
          [id]
        );
        const allowedIds = new Set(existingDestQuery.rows.map((r) => String(r.id)));
        for (const d of destinations) {
          if (!d?.id || !allowedIds.has(String(d.id))) continue;
          const lisRaw = d.lisCode != null ? d.lisCode : d.lis_code;
          const lisValue =
            lisRaw == null || String(lisRaw).trim() === ''
              ? null
              : String(lisRaw).trim();
          await client.query(
            `UPDATE freight_destinations
             SET lis_code = $1
             WHERE id = $2 AND freight_announcement_id = $3`,
            [lisValue, d.id, id]
          );
        }

        if (isKeeper) {
          const dockRaw = req.body?.dockNumber ?? req.body?.dock_number;
          const dockDigits = String(dockRaw == null ? '' : dockRaw).replace(/\D/g, '');
          let dockNumber = null;
          if (dockDigits) {
            dockNumber = Number(dockDigits);
            if (!Number.isInteger(dockNumber) || dockNumber < 1) {
              await client.query('ROLLBACK');
              return res.status(400).json({ message: 'شماره سکو باید عدد باشد.' });
            }
          }
          const receiverId = String(
            req.body?.remittanceReceiverId || req.body?.remittance_receiver_id || ''
          ).trim();
          if (!receiverId) {
            await client.query('ROLLBACK');
            return res.status(400).json({
              message: 'حواله‌گیر را از فهرست تعریف‌شده انتخاب کنید.',
            });
          }
          const receiverRes = await client.query(
            `SELECT id, full_name FROM lis_remittance_receivers
             WHERE id = $1 AND is_active = TRUE`,
            [receiverId]
          );
          if (!receiverRes.rowCount) {
            await client.query('ROLLBACK');
            return res.status(400).json({
              message: 'حواله‌گیر نامعتبر است. فقط از فهرست تعریف‌شده انتخاب کنید.',
            });
          }
          const referredRaw =
            req.body?.remittanceReferredToPicker ?? req.body?.remittance_referred_to_picker;
          const referred = referredRaw === true || referredRaw === 'true' || referredRaw === 1;
          await client.query(
            `UPDATE freight_announcements
             SET dock_number = $2,
                 remittance_receiver_id = $3,
                 remittance_receiver_name = $4,
                 remittance_referred_to_picker = $5,
                 updated_at = NOW()
             WHERE id = $1`,
            [id, dockNumber, receiverId, receiverRes.rows[0].full_name, referred]
          );
        } else {
          await client.query(
            `UPDATE freight_announcements SET updated_at = NOW() WHERE id = $1`,
            [id]
          );
        }

        try {
          let lisUserName =
            req.user?.username ||
            req.user?.name ||
            req.user?.fullName ||
            'کاربر';
          let lisDescription = 'به‌روزرسانی کد LIS مقاصد (ویرایش محدود پس از ارجاع)';
          if (isKeeper) {
            try {
              const { getKeeperActor } = require('./warehouseController');
              const actor = await getKeeperActor(userId);
              lisUserName = actor.historyName || lisUserName;
              lisDescription = `ثبت کد LIS توسط ${lisUserName} (ویرایش محدود پس از ارجاع به ترابری)`;
              const dockRaw = req.body?.dockNumber ?? req.body?.dock_number;
              const dockDigits = String(dockRaw == null ? '' : dockRaw).replace(/\D/g, '');
              const receiverName =
                req.body?.remittanceReceiverName ||
                req.body?.remittance_receiver_name ||
                '';
              if (receiverName) lisDescription += ` — حواله‌گیر ${receiverName}`;
              if (dockDigits) lisDescription += ` — سکو ${dockDigits}`;
              if (
                req.body?.remittanceReferredToPicker === true ||
                req.body?.remittance_referred_to_picker === true
              ) {
                lisDescription += ' — حواله به بارچین ارجاع شده';
              }
            } catch (actorErr) {
              lisDescription = 'ثبت کد LIS توسط انباردار (ویرایش محدود پس از ارجاع به ترابری)';
              console.warn('⚠️ [updateFreightAnnouncement] keeper actor lookup skipped:', actorErr?.message);
            }
          }
          await logFreightHistory({
            announcementId: id,
            userId,
            userName: lisUserName,
            action: 'LIS_CODE_UPDATED',
            newStatus: oldRecord.status,
            description: lisDescription,
            ipAddress: req.ip,
            client,
          });
        } catch (histErr) {
          console.warn('⚠️ [updateFreightAnnouncement] LIS history log skipped:', histErr?.message);
        }

        await client.query('COMMIT');

        const destRows = await pool.query(
          `SELECT * FROM freight_destinations
           WHERE freight_announcement_id = $1
           ORDER BY COALESCE(sort_order, 999999) ASC, created_at ASC`,
          [id]
        );
        const { rows } = await pool.query(
          'SELECT * FROM freight_announcements WHERE id = $1',
          [id]
        );
        const updated = rows[0];
        if (updated?.loading_date) {
          updated.loading_date = normalizeJalaliDate(updated.loading_date);
        }
        if (updated?.delivery_date) {
          updated.delivery_date = normalizeJalaliDate(updated.delivery_date);
        }
        updated.destinations = destRows.rows;

        try {
          const realtimeService = require('../services/realtimeService');
          realtimeService.notifyAnnouncementUpdate(
            id,
            'updated',
            {
              status: updated.status,
              lineType: updated.line_type,
              destinations: mapDestRowsForRealtime(destRows.rows),
            },
            userId
          );
        } catch (realtimeError) {
          console.error(
            '❌ [updateFreightAnnouncement] LIS realtime notification error:',
            realtimeError
          );
        }

        return res.json(updated);
      }

      if (isKeeper) {
        await client.query('ROLLBACK');
        return res.status(403).json({
          message: isIceCreamAnnouncement
            ? 'انباردار فقط مجاز به ثبت حواله است.'
            : 'انباردار فقط مجاز به ثبت کد LIS است.',
        });
      }

      // کارمند/کارشناس پس از ارجاع نباید ویرایش کامل بزند (فقط مسیر lisCodeOnly)
      if (
        isPlannerOrSales &&
        isDairyAnnouncement &&
        !isPlannerFullEditStatus(oldRecord.status)
      ) {
        await client.query('ROLLBACK');
        return res.status(403).json({
          message:
            'پس از ارجاع فقط ثبت کد LIS مجاز است. برای ویرایش کامل بار را باید به اعلام‌کننده برگردانید.',
        });
      }

      // کارشناس فروش: ارجاع مثل تایید مدیر → مستقیم صف شخصی/شرکتی
      let effectiveStatus = normalizeFreightAnnouncementStatus(status);
      let effectiveAssignmentType = assignmentType;
      if (
        isSalesExpertRole(req.user?.role) &&
        effectiveStatus === 'PendingManagerApproval'
      ) {
        const queue = resolveAssignmentQueueFromLineType(lineType || oldRecord.line_type);
        effectiveStatus = queue.status;
        effectiveAssignmentType = queue.assignmentType;
      }

      if (
        effectiveStatus &&
        isEnteringTransportIntake(oldRecord.status, effectiveStatus)
      ) {
        try {
          await assertIntakeUnlockedForTransport({
            lineType: lineType || oldRecord.line_type,
            announcementId: id,
            userId: resolveActingUserId(req.user),
            userName: resolveActingUserName(req.user),
            oldStatus: oldRecord.status,
            ipAddress: req.ip,
            client,
          });
        } catch (lockErr) {
          // تاریخچه INTAKE_BLOCKED داخل همین تراکنش نوشته شده — باید commit شود
          await client.query('COMMIT');
          return res.status(lockErr.statusCode || 403).json({
            message: lockErr.message || INTAKE_LOCK_MESSAGE,
            code: lockErr.code || 'FREIGHT_INTAKE_LOCKED',
          });
        }
      }
      
      // گرفتن مقاصد قبلی
      const oldDestQuery = await client.query(
        'SELECT * FROM freight_destinations WHERE freight_announcement_id = $1 ORDER BY COALESCE(sort_order, 999999) ASC, created_at ASC',
        [id]
      );
      const oldDestinations = oldDestQuery.rows;

      // 2. آپدیت فیلدهای اصلی
      const fields = [];
      const values = [];
      let idx = 1;
      
      // اطمینان از فرمت `/` برای ذخیره در دیتابیس
      if (loadingDate) { 
        console.log(`📅 [updateFreightAnnouncement] ID ${id}: Received from frontend:`, {
          loadingDate,
          type: typeof loadingDate
        });
        const normalizedDate = ensureJalaliDateFormat(loadingDate);
        console.log(`📅 [updateFreightAnnouncement] ID ${id}: Normalized for DB:`, {
          normalizedDate,
          willSave: normalizedDate
        });
        fields.push(`loading_date = $${idx++}`); 
        values.push(normalizedDate); 
      }
      if (lineType) {
        fields.push(`line_type = $${idx++}`);
        values.push(normalizeFreightLineTypeKey(lineType) || lineType);
      }
      if (cargoValue !== undefined) { fields.push(`cargo_value = $${idx++}`); values.push(cargoValue); }
      if (vehicleType) { fields.push(`vehicle_type = $${idx++}`); values.push(vehicleType); }
      
      // فیلدهای اضافی بستنی
      if (deliveryDate !== undefined) { 
        const normalizedDeliveryDate = ensureJalaliDateFormat(deliveryDate);
        fields.push(`delivery_date = $${idx++}`); 
        values.push(normalizedDeliveryDate || null); 
      }
      if (originCity !== undefined) { fields.push(`origin_city = $${idx++}`); values.push(originCity); }
      if (brand !== undefined) { fields.push(`brand = $${idx++}`); values.push(brand); }
      if (representativeType !== undefined) { fields.push(`representative_type = $${idx++}`); values.push(representativeType); }
      if (representativeName !== undefined) { fields.push(`representative_name = $${idx++}`); values.push(representativeName); }
      if (cartonCount !== undefined) { fields.push(`carton_count = $${idx++}`); values.push(cartonCount); }
      if (palletCount !== undefined) { fields.push(`pallet_count = $${idx++}`); values.push(palletCount); }
      if (loadingType !== undefined) { fields.push(`loading_type = $${idx++}`); values.push(loadingType); }
      if (priority !== undefined) { fields.push(`priority = $${idx++}`); values.push(priority); }
      if (products !== undefined) { 
        fields.push(`products = $${idx++}`); 
        values.push(Array.isArray(products) ? JSON.stringify(products) : '[]'); 
      }
      
      // فیلدهای پاستوریزه و لبنیات
      if (platformArrivalTime !== undefined) { fields.push(`platform_arrival_time = $${idx++}`); values.push(platformArrivalTime); }
      if (announcementWeekDay !== undefined || req.body?.announcement_week_day !== undefined) {
        try {
          const weekDayValue = resolveAnnouncementWeekDayForLine(
            lineType || oldRecord.line_type,
            weekDayInput,
            { required: isDairyLineTypeValue(lineType || oldRecord.line_type) }
          );
          fields.push(`announcement_week_day = $${idx++}`);
          values.push(weekDayValue);
        } catch (weekErr) {
          await client.query('ROLLBACK');
          return res.status(weekErr.statusCode || 400).json({ message: weekErr.message });
        }
      }
      
      // فیلدهای تخصیص و مالی (برای ویرایش توسط admin)
      if (totalFreightCost !== undefined) { fields.push(`total_freight_cost = $${idx++}`); values.push(totalFreightCost); }
      if (tariffFreightCost !== undefined) {
        const tariffRaw = tariffFreightCost;
        if (tariffRaw === null || tariffRaw === '' || String(tariffRaw).trim() === '') {
          fields.push(`tariff_freight_cost = $${idx++}`);
          values.push(null);
        } else {
          const tariffNum = Number(tariffRaw);
          if (!Number.isFinite(tariffNum) || tariffNum < 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ message: 'کرایه تعرفه نامعتبر است.' });
          }
          fields.push(`tariff_freight_cost = $${idx++}`);
          values.push(tariffNum);
        }
      }
      const assignmentKind = String(
        effectiveAssignmentType || oldRecord.assignment_type || ''
      ).toLowerCase();
      const isCompanyAssignment =
        assignmentKind === 'company' || assignmentKind === 'شرکتی';
      let incomingDriverId =
        assignedDriverId !== undefined && String(assignedDriverId || '').trim()
          ? String(assignedDriverId).trim()
          : null;
      const incomingVehicleId =
        assignedVehicleId !== undefined && String(assignedVehicleId || '').trim()
          ? String(assignedVehicleId).trim()
          : null;
      const nameChanged =
        assignedDriverName != null &&
        String(assignedDriverName).trim() !== String(oldRecord.assigned_driver_name || '').trim();
      if (isCompanyAssignment && (!incomingDriverId || nameChanged)) {
        try {
          const emp = assignedDriverEmployeeId || req.body?.assigned_driver_employee_id;
          if (emp && String(emp).trim()) {
            const byEmp = await client.query(
              `SELECT id FROM drivers
               WHERE COALESCE(is_deleted, FALSE) = FALSE AND TRIM(COALESCE(employee_id, '')) = $1
               LIMIT 1`,
              [String(emp).trim()]
            );
            if (byEmp.rows[0]) incomingDriverId = String(byEmp.rows[0].id);
          }
          if ((!incomingDriverId || nameChanged) && assignedDriverName && String(assignedDriverName).trim()) {
            const byName = await client.query(
              `SELECT id FROM drivers
               WHERE COALESCE(is_deleted, FALSE) = FALSE AND TRIM(name) ILIKE $1
               LIMIT 2`,
              [String(assignedDriverName).trim()]
            );
            if (byName.rows.length === 1) {
              incomingDriverId = String(byName.rows[0].id);
            } else if (byName.rows.length > 1 && oldRecord.assigned_driver_id) {
              const other = byName.rows.find(
                (row) => String(row.id) !== String(oldRecord.assigned_driver_id)
              );
              if (other) incomingDriverId = String(other.id);
            }
          }
        } catch (lookupErr) {
          console.warn('⚠️ [updateFreightAnnouncement] driver lookup:', lookupErr.message);
        }
      }
      const driverIdForSnapshot = isCompanyAssignment
        ? incomingDriverId || oldRecord.assigned_driver_id || null
        : null;
      const vehicleIdForSnapshot = incomingVehicleId || oldRecord.assigned_vehicle_id || null;

      if (isCompanyAssignment && (driverIdForSnapshot || vehicleIdForSnapshot)) {
        try {
          if (driverIdForSnapshot) {
            const driverSnap = await client.query(
              'SELECT name, employee_id FROM drivers WHERE id = $1',
              [driverIdForSnapshot]
            );
            const d = driverSnap.rows[0];
            const driverChanged =
              incomingDriverId &&
              String(oldRecord.assigned_driver_id || '') !== incomingDriverId;
            if (d) {
              if (driverChanged || !assignedDriverName || !String(assignedDriverName).trim()) {
                assignedDriverName = d.name || oldRecord.assigned_driver_name || null;
              }
              if (driverChanged || !assignedDriverEmployeeId || !String(assignedDriverEmployeeId).trim()) {
                assignedDriverEmployeeId =
                  d.employee_id || oldRecord.assigned_driver_employee_id || null;
              }
            }
          }
          if (vehicleIdForSnapshot) {
            const vehicleSnap = await client.query(
              `SELECT plate_part1, plate_letter, plate_part2, plate_city_code, model, brand
               FROM vehicles WHERE id = $1`,
              [vehicleIdForSnapshot]
            );
            const v = vehicleSnap.rows[0];
            if (v) {
              if (!assignedVehicleModel) {
                assignedVehicleModel = v.model || oldRecord.assigned_vehicle_model || null;
              }
              if (!assignedVehicleBrand) {
                assignedVehicleBrand = v.brand || oldRecord.assigned_vehicle_brand || null;
              }
              if (!vehiclePlate || !String(vehiclePlate).trim()) {
                vehiclePlate =
                  v.plate_part1 && v.plate_letter && v.plate_part2
                    ? `${v.plate_part1}${v.plate_letter}${v.plate_part2}${
                        v.plate_city_code ? `-${v.plate_city_code}` : ''
                      }`
                    : oldRecord.vehicle_plate || null;
              }
            }
          }
        } catch (snapErr) {
          console.warn(
            '⚠️ [updateFreightAnnouncement] company assignment snapshot skipped:',
            snapErr.message
          );
        }
      }

      let incomingHelperId =
        helperDriverIdRaw !== undefined && String(helperDriverIdRaw || '').trim()
          ? String(helperDriverIdRaw).trim()
          : null;
      let resolvedHelperName =
        helperDriverNameRaw !== undefined ? String(helperDriverNameRaw || '').trim() : '';
      let resolvedHelperEmployeeId =
        helperDriverEmployeeIdRaw !== undefined
          ? String(helperDriverEmployeeIdRaw || '').trim()
          : '';
      let resolvedHelperContact =
        helperDriverContactRaw !== undefined ? String(helperDriverContactRaw || '').trim() : '';

      if (!isCompanyAssignment) {
        incomingHelperId = null;
        resolvedHelperName = '';
        resolvedHelperEmployeeId = '';
        resolvedHelperContact = '';
      } else if (incomingHelperId || resolvedHelperName || resolvedHelperEmployeeId) {
        try {
          if (!incomingHelperId && resolvedHelperEmployeeId) {
            const byEmp = await client.query(
              `SELECT id FROM drivers
               WHERE COALESCE(is_deleted, FALSE) = FALSE AND TRIM(COALESCE(employee_id, '')) = $1
               LIMIT 1`,
              [resolvedHelperEmployeeId]
            );
            if (byEmp.rows[0]) incomingHelperId = String(byEmp.rows[0].id);
          }
          if (!incomingHelperId && resolvedHelperName) {
            const byName = await client.query(
              `SELECT id FROM drivers
               WHERE COALESCE(is_deleted, FALSE) = FALSE AND TRIM(name) ILIKE $1
               LIMIT 2`,
              [resolvedHelperName]
            );
            if (byName.rows.length === 1) incomingHelperId = String(byName.rows[0].id);
          }
          if (incomingHelperId && incomingDriverId && incomingHelperId === incomingDriverId) {
            await client.query('ROLLBACK');
            return res.status(400).json({ message: 'راننده کمکی نمی‌تواند همان راننده اصلی باشد.' });
          }
          if (incomingHelperId) {
            const helperSnap = await client.query(
              'SELECT name, mobile, employee_id FROM drivers WHERE id = $1',
              [incomingHelperId]
            );
            const h = helperSnap.rows[0];
            if (h) {
              if (!resolvedHelperName) resolvedHelperName = h.name || '';
              if (!resolvedHelperEmployeeId) resolvedHelperEmployeeId = h.employee_id || '';
              if (!resolvedHelperContact) resolvedHelperContact = h.mobile || '';
            }
          }
        } catch (helperErr) {
          if (helperErr.statusCode === 400) throw helperErr;
          console.warn('⚠️ [updateFreightAnnouncement] helper driver lookup:', helperErr.message);
        }
      }

      if (billOfLadingNumber !== undefined) { fields.push(`bill_of_lading_number = $${idx++}`); values.push(billOfLadingNumber); }
      if (isCompanyAssignment && incomingDriverId) {
        fields.push(`assigned_driver_id = $${idx++}`);
        values.push(incomingDriverId);
      } else if (!isCompanyAssignment && assignedDriverId !== undefined) {
        fields.push(`assigned_driver_id = $${idx++}`);
        values.push(incomingDriverId);
      }
      if (assignedDriverName !== undefined) {
        const trimmedName = String(assignedDriverName || '').trim();
        fields.push(`assigned_driver_name = $${idx++}`);
        values.push(trimmedName || null);
      }
      if (!isCompanyAssignment && assignedDriverName !== undefined) {
        fields.push(`assigned_driver_employee_id = $${idx++}`);
        values.push(null);
      } else if (isCompanyAssignment && assignedDriverEmployeeId !== undefined && String(assignedDriverEmployeeId || '').trim()) {
        fields.push(`assigned_driver_employee_id = $${idx++}`);
        values.push(String(assignedDriverEmployeeId).trim());
      }
      if (incomingVehicleId) {
        fields.push(`assigned_vehicle_id = $${idx++}`);
        values.push(incomingVehicleId);
      }
      if (assignedVehicleModel !== undefined && String(assignedVehicleModel || '').trim()) {
        fields.push(`assigned_vehicle_model = $${idx++}`);
        values.push(String(assignedVehicleModel).trim());
      }
      if (assignedVehicleBrand !== undefined && String(assignedVehicleBrand || '').trim()) {
        fields.push(`assigned_vehicle_brand = $${idx++}`);
        values.push(String(assignedVehicleBrand).trim());
      }
      if (vehiclePlate !== undefined && String(vehiclePlate || '').trim()) {
        fields.push(`vehicle_plate = $${idx++}`);
        values.push(String(vehiclePlate).trim());
      }
      if (effectiveAssignmentType !== undefined && String(effectiveAssignmentType || '').trim()) {
        fields.push(`assignment_type = $${idx++}`);
        values.push(effectiveAssignmentType);
      }

      const helperPayloadSent =
        helperDriverIdRaw !== undefined || helperDriverNameRaw !== undefined;
      if (!isCompanyAssignment && (helperPayloadSent || assignedDriverName !== undefined)) {
        fields.push(`helper_driver_id = $${idx++}`);
        values.push(null);
        fields.push(`helper_driver_name = $${idx++}`);
        values.push(null);
        fields.push(`helper_driver_employee_id = $${idx++}`);
        values.push(null);
        fields.push(`helper_driver_contact = $${idx++}`);
        values.push(null);
      } else if (isCompanyAssignment && helperPayloadSent) {
        fields.push(`helper_driver_id = $${idx++}`);
        values.push(incomingHelperId);
        fields.push(`helper_driver_name = $${idx++}`);
        values.push(resolvedHelperName || null);
        fields.push(`helper_driver_employee_id = $${idx++}`);
        values.push(resolvedHelperEmployeeId || null);
        fields.push(`helper_driver_contact = $${idx++}`);
        values.push(resolvedHelperContact || null);
      }

      if (assignmentFinalizedParsed.provided) {
        fields.push(`assignment_finalized_at = $${idx++}`);
        values.push(assignmentFinalizedParsed.date);
      }
      
      // یادداشت — در مشارکتی پاستوریزه توضیح جدید را با قبلی با " :- " جمع کن تا پاک نشود
      if (notes !== undefined) {
        const notesColumn = await client.query(
          `SELECT 1 FROM information_schema.columns WHERE table_name = 'freight_announcements' AND column_name = 'notes'`
        );
        if (notesColumn.rowCount > 0) {
          let notesToSave = notes;
          const oldNotes = oldRecord.notes;
          if (
            isDairyAnnouncement &&
            oldNotes &&
            notes != null &&
            String(notes).trim() !== '' &&
            String(notes).trim() !== String(oldNotes).trim()
          ) {
            const oldSegs = String(oldNotes)
              .split(/\s*:-\s*/)
              .map((s) => s.trim())
              .filter(Boolean);
            const newLower = String(notes).toLowerCase();
            const preservesAll = oldSegs.every((seg) => newLower.includes(seg.toLowerCase()));
            if (!preservesAll) {
              notesToSave = joinAnnouncementNotes(oldNotes, notes);
            }
          }
          fields.push(`notes = $${idx++}`);
          values.push(notesToSave);
        }
      }
      
      if (effectiveStatus) { fields.push(`status = $${idx++}`); values.push(effectiveStatus); }

      // اعلام مجدد: کارمند برنامه‌ریزی بار «بار مانده» را برای تایید مدیر دوباره ارسال کرده
      // کارشناس فروش: اعلام مجدد مستقیم به صف ترابری
      const leftoverStatuses = ['Leftover', 'بار مانده'];
      const reannounceTargetStatuses = [
        'PendingManagerApproval',
        'PendingPersonalAssignment',
        'PendingCompanyAssignment',
      ];
      if (
        reannounceTargetStatuses.includes(effectiveStatus) &&
        leftoverStatuses.includes(oldRecord.status)
      ) {
        const reannounceCol = await client.query(
          `SELECT 1 FROM information_schema.columns
           WHERE table_name = 'freight_announcements' AND column_name = 'is_reannouncement'`
        );
        if (reannounceCol.rowCount > 0) {
          fields.push(`is_reannouncement = $${idx++}`);
          values.push(true);
        }
      }

      fields.push(`updated_at = NOW()`);

      if (fields.length > 1) { // حداقل updated_at
        const updateQuery = `UPDATE freight_announcements SET ${fields.join(', ')} WHERE id = $${idx}`;
        values.push(id);
        await client.query(updateQuery, values);
      }

      // 3. آپدیت مقاصد — درجا (نه DELETE همه) تا FK تخصیص/مالی ویرایش را برنگرداند
      let newDestinations = oldDestinations;
      if (Array.isArray(destinations)) {
        const isPrivilegedEditor =
          role === 'admin' || role === 'ادمین' || isPlanningManagerRole(role);
        const protectOthersDestinations =
          isDairyAnnouncement && isPlannerOrSales && !isPrivilegedEditor;
        await upsertFreightDestinations(client, id, destinations, {
          editorUserId: userId,
          announcementCreatorUserId: oldRecord.created_by_user_id,
          protectOthersDestinations,
        });

        if (totalFreightCost === undefined) {
          const newTotalFreight = calculateTotalFreightCost(destinations);
          await client.query(
            'UPDATE freight_announcements SET total_freight_cost = $1 WHERE id = $2',
            [newTotalFreight, id]
          );
        }

        const destCountRes = await client.query(
          `SELECT COUNT(*)::int AS c FROM freight_destinations WHERE freight_announcement_id = $1`,
          [id]
        );
        const destCount = Number(destCountRes.rows[0]?.c) || 0;
        const cargoNum = cargoValue !== undefined ? Number(cargoValue) : Number(oldRecord.cargo_value);
        if (destCount === 1 && Number.isFinite(cargoNum) && cargoNum > 0) {
          await client.query(
            `UPDATE freight_destinations
             SET cargo_value = $1
             WHERE freight_announcement_id = $2`,
            [cargoNum, id]
          );
        }

        const destAfter = await client.query(
          `SELECT * FROM freight_destinations
           WHERE freight_announcement_id = $1
           ORDER BY COALESCE(sort_order, 999999) ASC, created_at ASC`,
          [id]
        );
        newDestinations = destAfter.rows;
      }

      await syncAnnouncementAggregatesFromDestinations(client, id);

      // 4. گرفتن رکورد جدید (برای مقایسه)
      const newRecordQuery = await client.query('SELECT * FROM freight_announcements WHERE id = $1', [id]);
      const newRecord = newRecordQuery.rows[0];

      // 5. مقایسه و شناسایی تغییرات
      const fieldsToTrack = [
        'loading_date', 'line_type', 'cargo_value', 'vehicle_type', 'notes', 'status',
        'origin_city', 'brand', 'representative_type', 'representative_name', 
        'carton_count', 'pallet_count', 'loading_type', 'priority', 'products', 'platform_arrival_time', 'announcement_week_day', 'total_freight_cost',
        'tariff_freight_cost',
        'bill_of_lading_number', 'assigned_driver_id', 'assigned_driver_name', 
        'assigned_driver_employee_id', 'assigned_vehicle_id', 'assigned_vehicle_model',
        'assigned_vehicle_brand', 'vehicle_plate', 'assignment_type',
        'helper_driver_id', 'helper_driver_name', 'helper_driver_employee_id',
        'assignment_finalized_at'
      ];
      
      const fieldChanges = compareObjects(oldRecord, newRecord, fieldsToTrack);
      
      // مقایسه مقاصد
      const destinationChanges = compareDestinations(oldDestinations, newDestinations);
      
      // ترکیب تغییرات
      const allChanges = { ...fieldChanges };
      if (destinationChanges) {
        Object.assign(allChanges, destinationChanges);
      }

      // 6. ثبت تاریخچه (فقط اگه تغییری رخ داده)
      if (allChanges && Object.keys(allChanges).length > 0) {
        // ساخت userName به فرمت "username - name - role"
        // ابتدا باید name رو از دیتابیس بخونیم چون در JWT token نیست
        // userId قبلاً در ابتدای تابع تعریف شده (خط 472)
        let userFullName = '';
        if (userId) {
          try {
            const userCheck = await pool.query(`
              SELECT column_name 
              FROM information_schema.columns 
              WHERE table_name = 'users' 
              AND column_name IN ('full_name', 'name')
            `);
            const hasFullName = userCheck.rows.some(r => r.column_name === 'full_name');
            const hasName = userCheck.rows.some(r => r.column_name === 'name');
            const nameColumn = hasFullName ? 'full_name' : (hasName ? 'name' : 'username');
            
            const userRow = await pool.query(`SELECT ${nameColumn} as display_name FROM users WHERE id = $1`, [userId]);
            if (userRow.rows.length > 0) {
              userFullName = userRow.rows[0].display_name || '';
            }
          } catch (e) {
            console.error('Failed to fetch user name:', e);
          }
        }
        
        const userName = (() => {
          const username = req.user?.username || '';
          const name = userFullName;
          const role = req.user?.role || '';
          
          // نقش‌های فارسی
          const roleLabels = {
            'transport_user': 'کاربر ترابری (شرکت)',
            'personal_transport_user': 'کاربر ترابری (شخصی)',
            'planner': 'کارمند برنامه‌ریزی',
            'planner_manager': 'مدیر برنامه‌ریزی',
            'sales_expert': 'کارشناس فروش',
            'transport_finance': 'مالی ترابری',
            'finance': 'مالی شعب',
            'central_finance': 'مالی ستاد',
            'admin': 'مدیر سیستم',
            'system': 'سیستم'
          };
          const roleLabel = roleLabels[role] || role || '';
          
          if (username && name && roleLabel) {
            return `${username} - ${name} - ${roleLabel}`;
          } else if (username && name) {
            return `${username} - ${name}`;
          } else if (username) {
            return username;
          } else if (name) {
            return name;
          }
          return 'کاربر';
        })();
        
        let action = 'EDITED';
        if (destinationChanges && !fieldChanges) {
          action = 'DESTINATIONS_CHANGED';
        } else if (oldRecord.status !== newRecord.status) {
          action = 'STATUS_CHANGED';
          if (
            ['Leftover', 'بار مانده'].includes(oldRecord.status) &&
            [
              'PendingManagerApproval',
              'PendingPersonalAssignment',
              'PendingCompanyAssignment',
            ].includes(newRecord.status)
          ) {
            action = 'REANNOUNCED';
          }
        }
        
        // اگر فقط وضعیت از Draft یا Leftover به صف تایید/ترابری تغییر کرده (ارجاع)، فقط تغییر وضعیت را ثبت کن
        let filteredChanges = allChanges;
        const routedStatuses = [
          'PendingManagerApproval',
          'PendingPersonalAssignment',
          'PendingCompanyAssignment',
        ];
        if (
          (oldRecord.status === 'Draft' ||
            oldRecord.status === 'پیش‌نویس' ||
            oldRecord.status === 'Leftover' ||
            oldRecord.status === 'بار مانده') &&
          routedStatuses.includes(newRecord.status)
        ) {
          // فقط تغییر وضعیت را نگه دار، بقیه را حذف کن
          filteredChanges = {};
          if (allChanges && allChanges.status) {
            filteredChanges.status = allChanges.status;
          } else {
            filteredChanges.status = {
              old: oldRecord.status,
              new: newRecord.status
            };
          }
          if (allChanges && allChanges.assignment_type) {
            filteredChanges.assignment_type = allChanges.assignment_type;
          }
        }

        let description = generateChangeDescription(
          action,
          filteredChanges,
          oldRecord.status,
          newRecord.status,
          newRecord.line_type
        );
        if (
          isSalesExpertRole(req.user?.role) &&
          routedStatuses.includes(newRecord.status) &&
          newRecord.status !== 'PendingManagerApproval'
        ) {
          const queueLabel =
            newRecord.assignment_type === 'personal' ? 'شخصی' : 'شرکتی';
          description = `کارشناس فروش اعلام بار را مستقیم به صف ترابری ${queueLabel} ارجاع داد`;
        }
        if (
          ['ReturnedToCreator', 'برگشت به اعلام‌کننده'].includes(oldRecord.status) &&
          routedStatuses.includes(newRecord.status)
        ) {
          description = `ارسال مجدد پس از اصلاح توسط اعلام‌کننده — وضعیت جدید: ${newRecord.status}`;
        }
        
        await logFreightHistory({
          announcementId: id,
          userId: userId,
          userName: userName,
          action: action,
          oldStatus: oldRecord.status,
          newStatus: newRecord.status,
          fieldChanges: filteredChanges,
          description: description,
          ipAddress: req.ip,
          client: client
        });

        // ثبت در Audit Trail (اگر reason ارسال شده باشد - یعنی تغییر دستی توسط admin)
        const reason = req.body.reason;
        if (reason) {
          await logAdminAction(
            req,
            'update',
            'freight_announcements',
            id,
            oldRecord,
            newRecord,
            reason
          );
        }
      }

      await syncLinkedAssignmentAfterAdminEdit(client, {
        announcementId: id,
        oldDriverId: oldRecord.assigned_driver_id,
        newDriverId: newRecord.assigned_driver_id,
        newVehicleId: newRecord.assigned_vehicle_id,
        helperDriverId: newRecord.helper_driver_id,
        helperDriverName: newRecord.helper_driver_name,
        helperDriverEmployeeId: newRecord.helper_driver_employee_id,
        assignmentFinalizedAt:
          assignmentFinalizedParsed.provided
            ? assignmentFinalizedParsed.date
            : newRecord.assignment_finalized_at,
        vehicleType: newRecord.vehicle_type,
      });

      await client.query('COMMIT');

      // 7. برگرداندن رکورد آپدیت شده
      const { rows } = await pool.query('SELECT * FROM freight_announcements WHERE id = $1', [id]);
      const updated = rows[0];
      
      console.log(`📅 [updateFreightAnnouncement] ID ${id}: After UPDATE, reading from DB:`, {
        loading_date: updated.loading_date,
        type: typeof updated.loading_date
      });
      
      // تبدیل فرمت تاریخ از 1404-08-14 به 1404/08/14 (اگر لازم باشد)
      if (updated.loading_date) {
        const before = updated.loading_date;
        updated.loading_date = normalizeJalaliDate(updated.loading_date);
        console.log(`📅 [updateFreightAnnouncement] ID ${id}: Sending to frontend:`, {
          before,
          after: updated.loading_date
        });
      }
      
      // normalize delivery_date هم
      if (updated.delivery_date) {
        updated.delivery_date = normalizeJalaliDate(updated.delivery_date);
      }
      
      updated.destinations = await fetchDestinationsWithCreators(pool, id);
      await attachAnnouncementCreatorFields(pool, updated);
      const destRows = { rows: updated.destinations || [] };

      // ارسال real-time notification برای update (با فیلدهای کامل تا UI فوری عوض شود)
      try {
        const realtimeService = require('../services/realtimeService');
        realtimeService.notifyAnnouncementUpdate(
          id,
          'updated',
          {
            status: updated.status,
            lineType: updated.line_type || newRecord.line_type,
            line_type: updated.line_type || newRecord.line_type,
            loadingDate: updated.loading_date,
            loading_date: updated.loading_date,
            deliveryDate: updated.delivery_date,
            delivery_date: updated.delivery_date,
            cargoValue: updated.cargo_value,
            cargo_value: updated.cargo_value,
            totalFreightCost: updated.total_freight_cost,
            total_freight_cost: updated.total_freight_cost,
            tariffFreightCost: updated.tariff_freight_cost,
            tariff_freight_cost: updated.tariff_freight_cost,
            billOfLadingNumber: updated.bill_of_lading_number,
            bill_of_lading_number: updated.bill_of_lading_number,
            assignedDriverName: updated.assigned_driver_name,
            assigned_driver_name: updated.assigned_driver_name,
            assignedDriverId: updated.assigned_driver_id,
            assigned_driver_id: updated.assigned_driver_id,
            assignedDriverEmployeeId: updated.assigned_driver_employee_id,
            helperDriverId: updated.helper_driver_id,
            helper_driver_id: updated.helper_driver_id,
            helperDriverName: updated.helper_driver_name,
            helper_driver_name: updated.helper_driver_name,
            helperDriverEmployeeId: updated.helper_driver_employee_id,
            assignmentType: updated.assignment_type,
            assignment_type: updated.assignment_type,
            assignmentFinalizedAt: updated.assignment_finalized_at,
            assignment_finalized_at: updated.assignment_finalized_at,
            vehiclePlate: updated.vehicle_plate,
            vehicle_plate: updated.vehicle_plate,
            vehicleType: updated.vehicle_type,
            vehicle_type: updated.vehicle_type,
            notes: updated.notes,
            platformArrivalTime: updated.platform_arrival_time,
            platform_arrival_time: updated.platform_arrival_time,
            announcementWeekDay: updated.announcement_week_day,
            announcement_week_day: updated.announcement_week_day,
            originCity: updated.origin_city,
            origin_city: updated.origin_city,
            brand: updated.brand,
            destinations: mapDestRowsForRealtime(destRows.rows),
          },
          userId
        );
      } catch (realtimeError) {
        console.error('❌ [updateFreightAnnouncement] Error sending realtime notification:', realtimeError);
      }
      
      return res.json(updated);
    } catch (e) {
      await client.query('ROLLBACK');
      if (e?.code === '23503') {
        return res.status(409).json({
          message:
            'مقصد به تخصیص نوبت یا سند مالی وصل است. مقصد را ویرایش کنید یا مقصد جدید اضافه کنید؛ حذف کامل این مقصد ممکن نیست.',
        });
      }
      throw e;
    } finally {
      client.release();
    }
  } catch (error) {
    console.error('Failed to update freight announcement:', {
      message: error?.message,
      code: error?.code,
      detail: error?.detail,
      hint: error?.hint,
      stack: error?.stack,
    });
    return res.status(500).json({
      message: 'Internal server error while updating freight announcement.',
      detail: process.env.NODE_ENV === 'development' ? error?.message : undefined,
    });
  }
}

/**
 * Creates a new freight announcement with optional destinations.
 * Expects camelCase fields from frontend; maps to DB snake_case.
 */
async function createFreightAnnouncement(req, res) {
  try {
    await ensureJalaliDateColumns();

    const {
      loadingDate,
      deliveryDate, // تاریخ تحویل بار (برای بستنی)
      lineType,
      cargoValue,
      vehicleType,
      notes,
      originCity,
      brand,
      representativeType,
      representativeName,
      cartonCount,
      palletCount,
      loadingType,
      priority,
      products,
      platformArrivalTime,
      announcementWeekDay,
      destinations = [],
      isDraft,
    } = req.body || {};

    if (!loadingDate || !lineType || !vehicleType) {
      return res.status(400).json({ message: 'loadingDate, lineType and vehicleType are required.' });
    }
    if (isDairyLineTypeValue(lineType) && Array.isArray(destinations) && destinations.length > 10) {
      return res.status(400).json({ message: 'اعلام بار پاستوریزه حداکثر ۱۰ مقصد دارد.' });
    }

    const weekDayInput =
      announcementWeekDay !== undefined && announcementWeekDay !== null && announcementWeekDay !== ''
        ? announcementWeekDay
        : req.body?.announcement_week_day;

    let resolvedWeekDay = null;
    try {
      resolvedWeekDay = resolveAnnouncementWeekDayForLine(lineType, weekDayInput, {
        required: isDairyLineTypeValue(lineType),
      });
    } catch (weekErr) {
      return res.status(weekErr.statusCode || 400).json({ message: weekErr.message });
    }

    let normalizedLoadingDate;
    let normalizedDeliveryDate = null;
    try {
      normalizedLoadingDate = assertValidJalaliDateField(loadingDate, 'تاریخ بارگیری');
      if (deliveryDate) {
        normalizedDeliveryDate = assertValidJalaliDateField(deliveryDate, 'تاریخ تحویل بار');
      }
    } catch (dateErr) {
      return res.status(dateErr.statusCode || 400).json({ message: dateErr.message });
    }

    // بررسی مجوز ایجاد اعلام بار برای کارمندان برنامه‌ریزی و کارشناس فروش
    const userId = req.user?.id || req.user?.userId;
    const role = req.user?.role;
    if (isCreatePermissionRole(role)) {
      try {
        await assertCreateLinePermission(userId, lineType);
      } catch (permErr) {
        return res.status(permErr.statusCode || 403).json({ message: permErr.message });
      }
    }

    const id = crypto.randomUUID();
    const announcementCode = `ANN-${Date.now()}`;

    let status = isDraft ? 'Draft' : 'PendingManagerApproval';
    // کارشناس فروش: بدون صف مدیر، مستقیم صف ترابری (همان قوانین شخصی/شرکتی)
    let createAssignmentType = representativeType || null;
    let salesQueueMeta = null;
    if (!isDraft && isSalesExpertRole(role)) {
      salesQueueMeta = resolveAssignmentQueueFromLineType(lineType);
      status = salesQueueMeta.status;
      createAssignmentType = salesQueueMeta.assignmentType;
      try {
        await assertIntakeUnlockedForTransport({
          lineType,
          announcementId: null,
          userId,
          userName: resolveActingUserName(req.user),
          oldStatus: null,
          ipAddress: req.ip,
        });
      } catch (lockErr) {
        return res.status(lockErr.statusCode || 403).json({
          message: lockErr.message || INTAKE_LOCK_MESSAGE,
          code: lockErr.code || 'FREIGHT_INTAKE_LOCKED',
        });
      }
    }

    // Calculate total freight cost if provided in destinations
    const totalFreightCost = Array.isArray(destinations)
      ? destinations.reduce((sum, d) => sum + (Number(d.freightCost) || 0), 0)
      : 0;

    const insertAnnouncementQuery = `
      INSERT INTO freight_announcements (
        id, announcement_code, loading_date, delivery_date, line_type, status, cargo_value,
        vehicle_type, assignment_type, assigned_driver_id, assigned_vehicle_id,
        total_freight_cost, platform_arrival_time, announcement_week_day, carton_count, pallet_count, loading_type,
        created_at, updated_at,
        origin_city, brand, representative_type, representative_name, priority, products, notes,
        created_by_user_id
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        $8, $9, NULL, NULL,
        $10, $11, $12, $13, $14, $15, NOW(), NOW(),
        $16, $17, $18, $19, $20, $21, $22, $23
      )
    `;

    // اطمینان از فرمت `/` برای ذخیره در دیتابیس
    console.log(`📅 [createFreightAnnouncement] Received from frontend:`, {
      loadingDate,
      type: typeof loadingDate
    });
    console.log(`📅 [createFreightAnnouncement] Normalized for DB:`, {
      normalizedLoadingDate,
      willSave: normalizedLoadingDate
    });

    await pool.query(insertAnnouncementQuery, [
      id,
      announcementCode,
      normalizedLoadingDate,
      normalizedDeliveryDate,
      normalizeFreightLineTypeKey(lineType) || lineType,
      status,
      cargoValue || 0,
      vehicleType,
      createAssignmentType, // کارشناس فروش: personal/company؛ بقیه: رفتار قبلی (representativeType)
      totalFreightCost || null,
      platformArrivalTime || null,
      resolvedWeekDay,
      cartonCount || null,
      palletCount || null,
      loadingType || null,
      originCity || null,
      brand || null,
      representativeType || null,
      representativeName || null,
      priority || null,
      Array.isArray(products) ? JSON.stringify(products) : '[]',
      notes || null,
      userId || null, // created_by_user_id
    ]);

    // Insert destinations if provided
    if (Array.isArray(destinations) && destinations.length > 0) {
      // Detect unload_time column existence for flexible insert
      await insertFreightDestinations(pool, id, destinations, userId || null);
    }

    // Fetch the created record with destinations for response
    const { rows } = await pool.query(
      `SELECT 
         fa.*,
         d.name as assigned_driver_name,
         d.employee_id as assigned_driver_employee_id,
         v.model as assigned_vehicle_model,
         v.brand as assigned_vehicle_brand,
         v.plate_part1, v.plate_letter, v.plate_part2, v.plate_city_code
       FROM freight_announcements fa
       LEFT JOIN drivers d ON fa.assigned_driver_id = d.id
       LEFT JOIN vehicles v ON fa.assigned_vehicle_id = v.id
       WHERE fa.id = $1`,
      [id]
    );

    const created = rows[0];
    
    console.log(`📅 [createFreightAnnouncement] ID ${id}: After INSERT, reading from DB:`, {
      loading_date: created.loading_date,
      type: typeof created.loading_date
    });
    
    // تبدیل فرمت تاریخ از 1404-08-14 به 1404/08/14 (اگر لازم باشد)
    if (created.loading_date) {
      const before = created.loading_date;
      created.loading_date = normalizeJalaliDate(created.loading_date);
      console.log(`📅 [createFreightAnnouncement] ID ${id}: Sending to frontend:`, {
        before,
        after: created.loading_date
      });
    }
    
    // normalize delivery_date هم
    if (created.delivery_date) {
      created.delivery_date = normalizeJalaliDate(created.delivery_date);
    }
    
    created.destinations = await fetchDestinationsWithCreators(pool, id);
    await attachAnnouncementCreatorFields(pool, created);
    const destRows = { rows: created.destinations || [] };

    // Attach optional UI fields if supplied to avoid null reference on client
    created.origin_city = originCity || null;
    created.brand = brand || null;
    created.representative_type = representativeType || null;
    created.representative_name = representativeName || null;
    created.priority = priority || null;
    created.products = Array.isArray(products) ? products : [];
    created.platform_arrival_time = platformArrivalTime || null;
    created.announcement_week_day = resolvedWeekDay;
    created.notes = notes || null;

    // ثبت رویداد CREATED در تاریخچه - فرمت: "username - name - role"
    // ابتدا باید name رو از دیتابیس بخونیم چون در JWT token نیست
    // userId قبلاً در خط 864 تعریف شده
    let userFullName = '';
    if (userId) {
      try {
        const userCheck = await pool.query(`
          SELECT column_name 
          FROM information_schema.columns 
          WHERE table_name = 'users' 
          AND column_name IN ('full_name', 'name')
        `);
        const hasFullName = userCheck.rows.some(r => r.column_name === 'full_name');
        const hasName = userCheck.rows.some(r => r.column_name === 'name');
        const nameColumn = hasFullName ? 'full_name' : (hasName ? 'name' : 'username');
        
        const userRow = await pool.query(`SELECT ${nameColumn} as display_name FROM users WHERE id = $1`, [userId]);
        if (userRow.rows.length > 0) {
          userFullName = userRow.rows[0].display_name || '';
        }
      } catch (e) {
        console.error('Failed to fetch user name:', e);
      }
    }
    
    const userName = (() => {
      const username = req.user?.username || '';
      const name = userFullName;
      const role = req.user?.role || '';
      
      // نقش‌های فارسی
      const roleLabels = {
        'transport_user': 'کاربر ترابری (شرکت)',
        'personal_transport_user': 'کاربر ترابری (شخصی)',
        'planner': 'کارمند برنامه‌ریزی',
        'planner_manager': 'مدیر برنامه‌ریزی',
        'sales_expert': 'کارشناس فروش',
        'transport_finance': 'مالی ترابری',
        'finance': 'مالی شعب',
        'central_finance': 'مالی ستاد',
        'admin': 'مدیر سیستم',
        'system': 'سیستم'
      };
      const roleLabel = roleLabels[role] || role || '';
      
      if (username && name && roleLabel) {
        return `${username} - ${name} - ${roleLabel}`;
      } else if (username && name) {
        return `${username} - ${name}`;
      } else if (username) {
        return username;
      } else if (name) {
        return name;
      }
      return 'کاربر';
    })();
    // گرفتن شهر برای نمایش در توضیحات (از همان destRows استفاده می‌کنیم)
    const city = destRows.rows[0]?.city || 'بدون مقصد';
    let description = `اعلام بار به مقصد ${city} ایجاد شد (${lineType})`;
    if (salesQueueMeta) {
      description = `کارشناس فروش اعلام بار به مقصد ${city} را مستقیم به صف ترابری ${salesQueueMeta.queueLabel} ارسال کرد (${lineType})`;
    }
    
    console.log(`📝 [createFreightAnnouncement] Creating history entry:`, {
      announcementId: id,
      city,
      lineType,
      description,
      destinationsCount: destRows.rows.length,
      firstDestination: destRows.rows[0]
    });
    
    await logFreightHistory({
      announcementId: id,
      userId: userId,
      userName: userName,
      action: 'CREATED',
      newStatus: status,
      description: description,
      ipAddress: req.ip
    });

    // ارسال real-time notification برای create (بعد از ذخیره کامل)
    // ارسال notification با داده کامل برای نمایش فوری در کارتابل
    try {
      const realtimeService = require('../services/realtimeService');
      
      // آماده‌سازی داده کامل برای optimistic update
      const notificationData = {
        status: status,
        assignmentType: salesQueueMeta ? salesQueueMeta.assignmentType : undefined,
        lineType: lineType,
        announcementCode: announcementCode,
        vehicleType: vehicleType,
        originCity: originCity,
        brand: brand,
        representativeType: representativeType,
        representativeName: representativeName,
        cartonCount: cartonCount,
        palletCount: palletCount,
        loadingType: loadingType,
        priority: priority,
        products: products,
        platformArrivalTime: platformArrivalTime,
        announcementWeekDay: resolvedWeekDay,
        announcement_week_day: resolvedWeekDay,
        cargoValue: cargoValue || 0,
        loadingDate: normalizedLoadingDate,
        deliveryDate: deliveryDate || null,
        destinations: destRows.rows.map(d => ({
          id: d.id,
          city: d.city,
          representativeName: d.representative_name,
          tonnage: d.tonnage,
          freightCost: d.freight_cost,
          cargoValue: d.cargo_value != null ? Number(d.cargo_value) : 0,
          unloadTime: d.unload_time,
          deliveryDate: d.delivery_date,
          representativeType: d.representative_type,
          lisCode: d.lis_code,
          brandType: d.brand_type,
          brand: d.brand,
          brand2: d.brand2,
        })),
        createdAt: created.created_at,
        id: id
      };
      
      console.log(`📢 [createFreightAnnouncement] Sending created notification for ${id}`, { 
        status, 
        lineType, 
        announcementCode,
        hasDestinations: notificationData.destinations?.length > 0
      });
      
      realtimeService.notifyAnnouncementUpdate(
        id,
        'created',
        notificationData,
        userId
      );
      
      console.log(`✅ [createFreightAnnouncement] Notification sent successfully`);
    } catch (realtimeError) {
      console.error('❌ [createFreightAnnouncement] Error sending realtime notification:', realtimeError);
    }

    return res.status(201).json(created);
  } catch (error) {
    if (error?.statusCode === 400) {
      return res.status(400).json({ message: error.message });
    }
    console.error('Failed to create freight announcement:', {
      message: error?.message,
      code: error?.code,
      detail: error?.detail,
      stack: error?.stack,
    });
    return res.status(500).json({ message: 'Internal server error while creating freight announcement.' });
  }
}

/**
 * تابع کمکی برای آپدیت وضعیت و ثبت تاریخچه (این تابع دیگه استفاده نمیشه)
 * از logFreightHistory در داخل updateFn استفاده کنید
 */

// POST /:id/approve
async function approveAnnouncement(req, res) {
  const { id: announcementId } = req.params;
  const { userId, name, username, role } = req.user;
  const userName = username 
    ? (name ? `${username} - ${name}` : username)
    : (name || 'مدیر');
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Fetch announcement info با مقاصد
    const { rows } = await client.query(
      'SELECT line_type, status, announcement_code FROM freight_announcements WHERE id = $1',
      [announcementId]
    );
    if (rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Announcement not found.' });
    }
    
    const { line_type: lineType, status: oldStatus, announcement_code: code } = rows[0];

    if (!isPlanningManagerRole(role)) {
      await client.query('ROLLBACK');
      return res.status(403).json({
        message: 'فقط مدیر برنامه‌ریزی می‌تواند اعلام بار را تایید کند.',
      });
    }

    const approvableStatuses = new Set(['PendingManagerApproval', 'در انتظار تایید مدیر']);
    if (!approvableStatuses.has(oldStatus)) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        message: 'فقط اعلام بار در انتظار تایید مدیر قابل تایید است.',
      });
    }
    
    // بررسی مجوز تاییدیه برای مدیران برنامه‌ریزی (غیر از admin)
    if (isPlanningManagerRole(role) && role !== 'admin' && role !== 'ادمین') {
      // تبدیل lineType به فرمت استاندارد
      let normalizedLineType = lineType;
      if (lineType === 'بستنی' || lineType === 'IceCream') {
        normalizedLineType = 'IceCream';
      } else if (lineType === 'پاستوریزه' || lineType === 'Dairy') {
        normalizedLineType = 'Dairy';
      } else if (lineType === 'لبنیات-فروتلند' || lineType === 'Ambient') {
        normalizedLineType = 'Ambient';
      }
      
      // بررسی وجود جدول
      const tableCheck = await client.query(`
        SELECT EXISTS (
          SELECT FROM information_schema.tables 
          WHERE table_schema = 'public' 
          AND table_name = 'planning_manager_approval_permissions'
        );
      `);
      
      if (tableCheck.rows[0].exists) {
        // بررسی مجوز
        const permissionCheck = await client.query(`
          SELECT COUNT(*) as count
          FROM planning_manager_approval_permissions
          WHERE user_id = $1 AND line_type = $2
        `, [userId, normalizedLineType]);
        
        const hasPermission = parseInt(permissionCheck.rows[0].count) > 0;
        
        if (!hasPermission) {
          await client.query('ROLLBACK');
          return res.status(403).json({ 
            message: `شما مجوز تاییدیه برای لاین "${lineType}" را ندارید. لطفاً با ادمین تماس بگیرید.` 
          });
        }
      }
    }
    
    // گرفتن مقاصد برای نمایش در توضیحات
    const destRows = await client.query(
      'SELECT city FROM freight_destinations WHERE freight_announcement_id = $1 ORDER BY created_at ASC LIMIT 3',
      [announcementId]
    );
    const destinations = destRows.rows.map(d => d.city).join('، ');
    const destinationLabel = destinations || 'بدون مقصد';
    
    let newStatus;
    let assignmentType;
    const queue = resolveAssignmentQueueFromLineType(lineType);
    newStatus = queue.status;
    assignmentType = queue.assignmentType;

    try {
      await assertIntakeUnlockedForTransport({
        lineType,
        announcementId,
        userId,
        userName,
        oldStatus,
        ipAddress: req.ip,
        client,
      });
    } catch (lockErr) {
      await client.query('COMMIT'); // تاریخچهٔ مسدودی نباید rollback شود
      return res.status(lockErr.statusCode || 403).json({
        message: lockErr.message || INTAKE_LOCK_MESSAGE,
        code: lockErr.code || 'FREIGHT_INTAKE_LOCKED',
      });
    }

    const description = `بار به مقصد ${destinationLabel} توسط ${userName} تایید شد و به صف ${assignmentType === 'company' ? 'شرکتی' : 'شخصی'} ارجاع شد`;

    // آپدیت وضعیت و نوع تخصیص
    const updateResult = await client.query(
      'UPDATE freight_announcements SET status = $1, assignment_type = $2, updated_at = NOW() WHERE id = $3 RETURNING id, status, assignment_type',
      [newStatus, assignmentType, announcementId]
    );
    console.log(`✅ [approveAnnouncement] Updated announcement ${announcementId}:`, {
      newStatus,
      assignmentType,
      updatedRows: updateResult.rowCount,
      returnedData: updateResult.rows[0]
    });
    
    // ثبت تاریخچه
    await logFreightHistory({
      announcementId,
      userId,
      userName,
      action: 'APPROVED',
      oldStatus,
      newStatus,
      fieldChanges: { assignmentType: { old: null, new: assignmentType } },
      description,
      ipAddress: req.ip,
      client
    });
    
    await client.query('COMMIT');
    
    // ارسال real-time notification (بعد از COMMIT)
    // دریافت داده کامل اعلام بار برای ارسال در notification
    try {
      const realtimeService = require('../services/realtimeService');
      
      // Fetch کامل announcement با destinations برای ارسال در notification
      const fullAnnouncementResult = await pool.query(
        `SELECT 
           fa.*,
           d.name as assigned_driver_name,
           d.employee_id as assigned_driver_employee_id,
           v.model as assigned_vehicle_model,
           v.brand as assigned_vehicle_brand,
           v.plate_part1, v.plate_letter, v.plate_part2, v.plate_city_code
         FROM freight_announcements fa
         LEFT JOIN drivers d ON fa.assigned_driver_id = d.id
         LEFT JOIN vehicles v ON fa.assigned_vehicle_id = v.id
         WHERE fa.id = $1`,
        [announcementId]
      );
      
      const fullAnnouncement = fullAnnouncementResult.rows[0];
      if (fullAnnouncement) {
        // دریافت destinations
        const destResult = await pool.query(
          'SELECT * FROM freight_destinations WHERE freight_announcement_id = $1 ORDER BY COALESCE(sort_order, 999999) ASC, created_at ASC',
          [announcementId]
        );
        
        // آماده‌سازی داده کامل برای optimistic update
        const notificationData = {
          id: announcementId,
          status: newStatus,
          assignmentType: assignmentType,
          announcementCode: code,
          lineType: lineType,
          vehicleType: fullAnnouncement.vehicle_type,
          originCity: fullAnnouncement.origin_city,
          brand: fullAnnouncement.brand,
          representativeType: fullAnnouncement.representative_type,
          representativeName: fullAnnouncement.representative_name,
          cartonCount: fullAnnouncement.carton_count,
          palletCount: fullAnnouncement.pallet_count,
          loadingType: fullAnnouncement.loading_type,
          priority: fullAnnouncement.priority,
          products: fullAnnouncement.products ? (typeof fullAnnouncement.products === 'string' ? JSON.parse(fullAnnouncement.products) : fullAnnouncement.products) : [],
          platformArrivalTime: fullAnnouncement.platform_arrival_time,
          cargoValue: fullAnnouncement.cargo_value || 0,
          loadingDate: normalizeJalaliDate(fullAnnouncement.loading_date),
          deliveryDate: fullAnnouncement.delivery_date ? normalizeJalaliDate(fullAnnouncement.delivery_date) : null,
          destinations: destResult.rows.map(d => ({
            id: d.id,
            city: d.city,
            representativeName: d.representative_name,
            tonnage: d.tonnage,
            freightCost: d.freight_cost,
            unloadTime: d.unload_time,
            deliveryDate: d.delivery_date,
            representativeType: d.representative_type
          })),
          createdAt: fullAnnouncement.created_at,
          updatedAt: fullAnnouncement.updated_at
        };
        
        console.log(`📢 [approveAnnouncement] Sending approved notification for ${announcementId}`, { 
          newStatus, 
          assignmentType, 
          code,
          hasDestinations: notificationData.destinations?.length > 0
        });
        
        realtimeService.notifyAnnouncementUpdate(
          announcementId,
          'approved',
          notificationData,
          userId
        );
        
        console.log(`✅ [approveAnnouncement] Notification sent successfully`);
      } else {
        console.warn(`⚠️ [approveAnnouncement] Could not fetch full announcement data for ${announcementId}`);
        // Fallback به notification ساده
        realtimeService.notifyAnnouncementUpdate(
          announcementId,
          'approved',
          { status: newStatus, assignmentType, announcementCode: code },
          userId
        );
      }
    } catch (realtimeError) {
      console.error('❌ [approveAnnouncement] Error sending realtime notification:', realtimeError);
      // خطا را ignore می‌کنیم تا approve موفق باشد
    }
    
    return res.status(200).json({ message: `Announcement approved and routed to ${assignmentType}.` });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('Failed to approve announcement:', e);
    return res.status(500).json({ message: 'Internal server error while approving announcement.' });
  } finally {
    client.release();
  }
}

// POST /:id/reject
async function rejectAnnouncement(req, res) {
  const { id: announcementId } = req.params;
  const { userId, name, username } = req.user;
  const userName = username 
    ? (name ? `${username} - ${name}` : username)
    : (name || 'مدیر');
  // وقتی مدیر رد می‌کنه، باید به Draft برگرده تا کارمند بتونه دوباره ویرایش کنه
  const newStatus = 'Draft';
  const reason = (req.body && req.body.reason) || 'بدون علت';
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    // گرفتن اطلاعات قبلی با مقاصد
    const { rows } = await client.query(
      'SELECT status, announcement_code, created_by_user_id FROM freight_announcements WHERE id = $1',
      [announcementId]
    );
    if (rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Announcement not found.' });
    }
    
    const { status: oldStatus, announcement_code: code, created_by_user_id } = rows[0];
    
    // گرفتن مقاصد برای نمایش در توضیحات
    const destRows = await client.query(
      'SELECT city FROM freight_destinations WHERE freight_announcement_id = $1 ORDER BY created_at ASC LIMIT 3',
      [announcementId]
    );
    const destinations = destRows.rows.map(d => d.city).join('، ');
    const destinationLabel = destinations || 'بدون مقصد';
    
    const description = `بار به مقصد ${destinationLabel} توسط ${userName} رد شد و به کارتابل کارمند برگشت. علت: ${reason}`;

    // ثبت علت رد و برگشت به Draft
      const col = await client.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'freight_announcements' AND column_name = 'rejection_reason'`);
      if (col.rowCount > 0) {
      await client.query(
        'UPDATE freight_announcements SET status = $1, rejection_reason = $2, updated_at = NOW() WHERE id = $3',
        [newStatus, reason, announcementId]
      );
    } else {
      await client.query(
        "UPDATE freight_announcements SET status = $1, notes = COALESCE(notes, '') || $2, updated_at = NOW() WHERE id = $3",
        [newStatus, " رد شده: " + reason, announcementId]
      );
    }
    
    // ثبت تاریخچه
    await logFreightHistory({
      announcementId,
      userId,
      userName,
      action: 'REJECTED',
      oldStatus,
      newStatus,
      fieldChanges: { rejectionReason: { old: null, new: reason } },
      description,
      ipAddress: req.ip,
      client
    });
    
    await client.query('COMMIT');
    
    // ارسال real-time notification
    try {
      const realtimeService = require('../services/realtimeService');
      realtimeService.notifyAnnouncementUpdate(
        announcementId,
        'rejected',
        { status: newStatus, rejectionReason: reason },
        userId
      );
    } catch (realtimeError) {
      console.error('❌ [rejectAnnouncement] Error sending realtime notification:', realtimeError);
    }
    
    return res.status(200).json({ message: 'Announcement rejected and returned to planner.' });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('Failed to reject announcement:', e);
    return res.status(500).json({ message: 'Internal server error while rejecting announcement.' });
  } finally {
    client.release();
  }
}

const RETURNABLE_STATUSES = new Set([
  'PendingPersonalAssignment',
  'PendingCompanyAssignment',
  'در انتظار تخصیص (شخصی)',
  'در انتظار تخصیص (شرکت)',
  'در انتظار تخصیص شخصی',
  'در انتظار تخصیص شرکتی',
]);

/**
 * ترابری شخصی: برگشت اعلام‌بار به اعلام‌کننده (کارشناس فروش / کارمند برنامه‌ریزی)
 * وضعیت ReturnedToCreator — در صف ترابری/مالی دیده نمی‌شود.
 */
async function returnAnnouncementToCreator(req, res) {
  const { id: announcementId } = req.params;
  const { userId, name, username, role } = req.user || {};
  const userName = username
    ? name
      ? `${username} - ${name}`
      : username
    : name || 'ترابری';
  const reason = String((req.body && req.body.reason) || '').trim();
  if (!reason) {
    return res.status(400).json({ message: 'علت برگشت الزامی است.' });
  }

  const newStatus = 'ReturnedToCreator';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows } = await client.query(
      `SELECT status, announcement_code, created_by_user_id, line_type, assignment_type
       FROM freight_announcements WHERE id = $1`,
      [announcementId]
    );
    if (rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'اعلام بار یافت نشد.' });
    }

    const row = rows[0];
    const oldStatus = row.status;
    if (!RETURNABLE_STATUSES.has(String(oldStatus))) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        message: 'فقط اعلام‌بارهای در انتظار تخصیص قابل برگشت به اعلام‌کننده هستند.',
      });
    }

    if (!row.created_by_user_id) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        message: 'اعلام‌کننده این بار مشخص نیست؛ امکان برگشت وجود ندارد.',
      });
    }

    const destRows = await client.query(
      'SELECT city FROM freight_destinations WHERE freight_announcement_id = $1 ORDER BY created_at ASC LIMIT 3',
      [announcementId]
    );
    const destinationLabel = destRows.rows.map((d) => d.city).filter(Boolean).join('، ') || 'بدون مقصد';

    const rejectionCol = await client.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_name = 'freight_announcements' AND column_name = 'rejection_reason'`
    );

    if (rejectionCol.rowCount > 0) {
      await client.query(
        `UPDATE freight_announcements
         SET status = $1,
             rejection_reason = $2,
             assignment_type = NULL,
             assigned_driver_id = NULL,
             assigned_vehicle_id = NULL,
             updated_at = NOW()
         WHERE id = $3`,
        [newStatus, reason, announcementId]
      );
    } else {
      await client.query(
        `UPDATE freight_announcements
         SET status = $1,
             notes = COALESCE(notes, '') || $2,
             assignment_type = NULL,
             assigned_driver_id = NULL,
             assigned_vehicle_id = NULL,
             updated_at = NOW()
         WHERE id = $3`,
        [newStatus, ` برگشت به اعلام‌کننده: ${reason}`, announcementId]
      );
    }

    const description = `برگشت از ترابری به اعلام‌کننده — مقصد ${destinationLabel}. علت: ${reason}`;

    await logFreightHistory({
      announcementId,
      userId,
      userName: `${userName}${role ? ` - ${role}` : ''}`,
      action: 'RETURNED_TO_CREATOR',
      oldStatus,
      newStatus,
      fieldChanges: { returnReason: { old: null, new: reason } },
      description,
      ipAddress: req.ip,
      client,
    });

    await client.query('COMMIT');

    try {
      const realtimeService = require('../services/realtimeService');
      realtimeService.notifyAnnouncementUpdate(
        announcementId,
        'returned_to_creator',
        {
          status: newStatus,
          rejectionReason: reason,
          createdByUserId: row.created_by_user_id,
        },
        userId
      );
    } catch (realtimeError) {
      console.error('❌ [returnAnnouncementToCreator] realtime error:', realtimeError);
    }

    return res.status(200).json({
      message: 'اعلام بار به اعلام‌کننده برگشت داده شد.',
      status: newStatus,
      createdByUserId: row.created_by_user_id,
    });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('Failed to return announcement to creator:', e);
    return res.status(500).json({ message: 'خطا در برگشت اعلام بار به اعلام‌کننده.' });
  } finally {
    client.release();
  }
}

/**
 * برگشت فقط یک مقصد به اعلام‌کننده.
 * اگر اعلام‌بار چند مقصد داشته باشد: مقصد جدا می‌شود و فقط همان تکه برمی‌گردد؛ بقیه در صف ترابری می‌مانند.
 * اگر تنها مقصد باشد: کل اعلام‌بار برمی‌گردد.
 * POST /:id/return-destination-to-creator  body: { destinationId, reason }
 */
async function returnDestinationToCreator(req, res) {
  const { id: requestedSourceId } = req.params;
  const { userId, name, username, role } = req.user || {};
  const userName = username
    ? name
      ? `${username} - ${name}`
      : username
    : name || 'ترابری';
  const reason = String((req.body && req.body.reason) || '').trim();
  const destinationId = req.body && req.body.destinationId;

  if (!reason) {
    return res.status(400).json({ message: 'علت برگشت الزامی است.' });
  }
  if (!destinationId) {
    return res.status(400).json({ message: 'destinationId الزامی است.' });
  }

  const newStatus = 'ReturnedToCreator';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows: destOwnerRows } = await client.query(
      `SELECT id, city, freight_announcement_id, original_created_by_user_id
       FROM freight_destinations
       WHERE id = $1
       FOR UPDATE`,
      [destinationId]
    );
    if (destOwnerRows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'مقصد یافت نشد.' });
    }

    const effectiveSourceId = String(destOwnerRows[0].freight_announcement_id);
    const destCity = destOwnerRows[0].city || 'بدون مقصد';
    if (String(requestedSourceId) !== effectiveSourceId) {
      console.warn('⚠️ [returnDestinationToCreator] source mismatch; using actual owner', {
        requestedSourceId,
        effectiveSourceId,
        destinationId,
      });
    }

    const { rows: sourceRows } = await client.query(
      `SELECT * FROM freight_announcements WHERE id = $1 FOR UPDATE`,
      [effectiveSourceId]
    );
    if (sourceRows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'اعلام بار یافت نشد.' });
    }
    const sourceAnn = sourceRows[0];
    const oldStatus = sourceAnn.status;
    // اعلام‌کننده واقعی همین مقصد (نه لزوماً مالک ردیف فعلی بعد از ادغام)
    const returnCreatorId =
      destOwnerRows[0].original_created_by_user_id || sourceAnn.created_by_user_id || null;

    if (!RETURNABLE_STATUSES.has(String(oldStatus))) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        message: 'فقط اعلام‌بارهای در انتظار تخصیص قابل برگشت به اعلام‌کننده هستند.',
      });
    }
    if (!returnCreatorId) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        message: 'اعلام‌کننده این بار مشخص نیست؛ امکان برگشت وجود ندارد.',
      });
    }

    const { rows: countRows } = await client.query(
      `SELECT COUNT(*)::int AS count FROM freight_destinations WHERE freight_announcement_id = $1`,
      [effectiveSourceId]
    );
    const destCount = countRows[0]?.count || 0;

    const rejectionCol = await client.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_name = 'freight_announcements' AND column_name = 'rejection_reason'`
    );

    // تنها مقصد: کل اعلام‌بار برمی‌گردد — مالک اعلام‌کننده همان اعلام‌کننده اصلی مقصد می‌شود
    if (destCount <= 1) {
      if (rejectionCol.rowCount > 0) {
        await client.query(
          `UPDATE freight_announcements
           SET status = $1,
               rejection_reason = $2,
               assignment_type = NULL,
               assigned_driver_id = NULL,
               assigned_vehicle_id = NULL,
               created_by_user_id = $3,
               updated_at = NOW()
           WHERE id = $4`,
          [newStatus, reason, returnCreatorId, effectiveSourceId]
        );
      } else {
        await client.query(
          `UPDATE freight_announcements
           SET status = $1,
               notes = COALESCE(notes, '') || $2,
               assignment_type = NULL,
               assigned_driver_id = NULL,
               assigned_vehicle_id = NULL,
               created_by_user_id = $3,
               updated_at = NOW()
           WHERE id = $4`,
          [newStatus, ` برگشت به اعلام‌کننده: ${reason}`, returnCreatorId, effectiveSourceId]
        );
      }

      await client.query(
        `UPDATE freight_destinations
         SET original_created_by_user_id = COALESCE(original_created_by_user_id, $1)
         WHERE id = $2`,
        [returnCreatorId, destinationId]
      );

      await logFreightHistory({
        announcementId: effectiveSourceId,
        userId,
        userName: `${userName}${role ? ` - ${role}` : ''}`,
        action: 'RETURNED_TO_CREATOR',
        oldStatus,
        newStatus,
        fieldChanges: { returnReason: { old: null, new: reason } },
        description: `برگشت از ترابری به اعلام‌کننده — مقصد ${destCity}. علت: ${reason}`,
        ipAddress: req.ip,
        client,
      });

      await client.query('COMMIT');

      try {
        const realtimeService = require('../services/realtimeService');
        realtimeService.notifyAnnouncementUpdate(
          effectiveSourceId,
          'returned_to_creator',
          {
            status: newStatus,
            rejectionReason: reason,
            createdByUserId: returnCreatorId,
          },
          userId
        );
      } catch (realtimeError) {
        console.error('❌ [returnDestinationToCreator] realtime error:', realtimeError);
      }

      return res.status(200).json({
        message: 'مقصد به اعلام‌کننده برگشت داده شد.',
        mode: 'whole',
        sourceAnnouncementId: effectiveSourceId,
        returnedAnnouncementId: effectiveSourceId,
        destinationId,
        status: newStatus,
        createdByUserId: returnCreatorId,
      });
    }

    // چند مقصد: فقط این مقصد را جدا کن و به ReturnedToCreator بفرست
    await materializeDestinationBlockFieldsFromAnnouncement(client, effectiveSourceId);
    const ensuredReturnCargo = await ensureDestinationOwnCargoValue(client, destinationId);
    const { rows: returnDestRows } = await client.query(
      `SELECT cargo_value, loading_date, delivery_date, platform_arrival_time
       FROM freight_destinations
       WHERE id = $1`,
      [destinationId]
    );
    const returnDest = returnDestRows[0] || {};
    const crypto = require('crypto');
    const newId = crypto.randomUUID();
    const annCode = `ANN-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

    const { rows: remainingForReturnNotes } = await client.query(
      `SELECT original_created_by_user_id
       FROM freight_destinations
       WHERE freight_announcement_id = $1 AND id <> $2`,
      [effectiveSourceId, destinationId]
    );
    const returnNotesPartition = partitionNotesForDestinationSplit(sourceAnn.notes, {
      leavingCreatorId: returnCreatorId,
      remainingCreatorIds: remainingForReturnNotes.map((r) => r.original_created_by_user_id),
    });

    await client.query(
      `INSERT INTO freight_announcements (
        id, announcement_code, loading_date, delivery_date, line_type, status, cargo_value,
        vehicle_type, assignment_type, assigned_driver_id, assigned_vehicle_id,
        total_freight_cost, platform_arrival_time, announcement_week_day, carton_count, pallet_count, loading_type,
        created_at, updated_at,
        origin_city, brand, representative_type, representative_name, priority, products, notes,
        created_by_user_id
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        $8, NULL, NULL, NULL,
        NULL, $9, $10, $11, $12, $13, NOW(), NOW(),
        $14, $15, $16, $17, $18, $19, $20, $21
      )`,
      [
        newId,
        annCode,
        returnDest.loading_date || sourceAnn.loading_date,
        returnDest.delivery_date || sourceAnn.delivery_date || null,
        sourceAnn.line_type,
        newStatus,
        Number(returnDest.cargo_value) || ensuredReturnCargo || 0,
        sourceAnn.vehicle_type || 'ده چرخ',
        returnDest.platform_arrival_time || sourceAnn.platform_arrival_time || null,
        sourceAnn.announcement_week_day || null,
        sourceAnn.carton_count || null,
        sourceAnn.pallet_count || null,
        sourceAnn.loading_type || null,
        sourceAnn.origin_city || null,
        sourceAnn.brand || null,
        sourceAnn.representative_type || null,
        sourceAnn.representative_name || null,
        sourceAnn.priority || null,
        sourceAnn.products || '[]',
        returnNotesPartition.splitNotes,
        returnCreatorId,
      ]
    );

    if ((sourceAnn.notes || null) !== (returnNotesPartition.hostNotes || null)) {
      await client.query(
        `UPDATE freight_announcements SET notes = $1, updated_at = NOW() WHERE id = $2`,
        [returnNotesPartition.hostNotes, effectiveSourceId]
      );
    }

    if (rejectionCol.rowCount > 0) {
      await client.query(
        `UPDATE freight_announcements SET rejection_reason = $1, updated_at = NOW() WHERE id = $2`,
        [reason, newId]
      );
    } else {
      await client.query(
        `UPDATE freight_announcements
         SET notes = COALESCE(notes, '') || $1, updated_at = NOW()
         WHERE id = $2`,
        [` برگشت به اعلام‌کننده: ${reason}`, newId]
      );
    }

    await client.query(
      `UPDATE freight_destinations
       SET freight_announcement_id = $1,
           created_at = NOW(),
           original_created_by_user_id = COALESCE(original_created_by_user_id, $3)
       WHERE id = $2`,
      [newId, destinationId, returnCreatorId]
    );

    await syncAnnouncementAggregatesFromDestinations(client, effectiveSourceId);
    await syncAnnouncementAggregatesFromDestinations(client, newId);

    await logFreightHistory({
      announcementId: effectiveSourceId,
      userId,
      userName: `${userName}${role ? ` - ${role}` : ''}`,
      action: 'DESTINATION_RETURNED_OUT',
      oldStatus,
      newStatus: oldStatus,
      description: `مقصد ${destCity} برای برگشت به اعلام‌کننده جدا شد → ${annCode}. علت: ${reason}`,
      ipAddress: req.ip,
      client,
    });

    await logFreightHistory({
      announcementId: newId,
      userId,
      userName: `${userName}${role ? ` - ${role}` : ''}`,
      action: 'RETURNED_TO_CREATOR',
      oldStatus,
      newStatus,
      fieldChanges: {
        returnReason: { old: null, new: reason },
        created_from: { old: null, new: effectiveSourceId },
        destination_id: { old: null, new: destinationId },
      },
      description: `برگشت از ترابری به اعلام‌کننده — فقط مقصد ${destCity} (از ${sourceAnn.announcement_code}). علت: ${reason}`,
      ipAddress: req.ip,
      client,
    });

    await client.query('COMMIT');

    try {
      const realtimeService = require('../services/realtimeService');
      realtimeService.notifyAnnouncementUpdate(
        newId,
        'returned_to_creator',
        {
          status: newStatus,
          rejectionReason: reason,
          createdByUserId: returnCreatorId,
          sourceAnnouncementId: effectiveSourceId,
          destinationId,
        },
        userId
      );
      realtimeService.notifyAnnouncementUpdate(
        effectiveSourceId,
        'destination_returned_out',
        {
          status: oldStatus,
          destinationId,
          returnedAnnouncementId: newId,
        },
        userId
      );
    } catch (realtimeError) {
      console.error('❌ [returnDestinationToCreator] realtime error:', realtimeError);
    }

    return res.status(200).json({
      message: `فقط مقصد ${destCity} به اعلام‌کننده برگشت داده شد؛ بقیه مقاصد در صف ترابری ماندند.`,
      mode: 'split',
      sourceAnnouncementId: effectiveSourceId,
      returnedAnnouncementId: newId,
      returnedAnnouncementCode: annCode,
      destinationId,
      status: newStatus,
      createdByUserId: returnCreatorId,
    });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('Failed to return destination to creator:', e);
    return res.status(500).json({ message: 'خطا در برگشت مقصد به اعلام‌کننده.' });
  } finally {
    client.release();
  }
}

function normalizeBillOfLadingNumber(value) {
  const map = {
    '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
    '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  };
  return String(value || '')
    .replace(/[۰-۹٠-٩]/g, (ch) => map[ch] || ch)
    .replace(/\s+/g, '')
    .trim();
}

async function checkDuplicateBillOfLading(req, res) {
  try {
    const number = normalizeBillOfLadingNumber(req.query?.number);
    const rawExclude = req.query?.excludeId;
    const excludeId = rawExclude ? String(rawExclude).trim() : null;
    if (!number) {
      return res.json({ duplicate: false, matches: [] });
    }

    const result = await pool.query(
      `SELECT fa.id, fa.announcement_code, fa.status, fa.bill_of_lading_number
       FROM freight_announcements fa
       WHERE fa.bill_of_lading_number IS NOT NULL
         AND TRIM(fa.bill_of_lading_number) <> ''
         AND translate(
               regexp_replace(TRIM(fa.bill_of_lading_number), '\\s+', '', 'g'),
               '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩',
               '01234567890123456789'
             ) = $1
         AND ($2::text IS NULL OR fa.id::text <> $2::text)
         AND (
           fa.created_at >= NOW() - INTERVAL '3 months'
           OR fa.updated_at >= NOW() - INTERVAL '3 months'
           OR COALESCE(fa.assignment_finalized_at, '-infinity'::timestamptz) >= NOW() - INTERVAL '3 months'
         )
       ORDER BY fa.updated_at DESC NULLS LAST
       LIMIT 8`,
      [number, excludeId]
    );

    return res.json({
      duplicate: result.rows.length > 0,
      matches: result.rows.map((r) => ({
        id: r.id,
        announcementCode: r.announcement_code,
        status: r.status,
        billOfLadingNumber: r.bill_of_lading_number,
      })),
    });
  } catch (error) {
    console.error('[checkDuplicateBillOfLading]', error.message);
    return res.status(500).json({ message: 'خطا در بررسی تکراری بودن بارنامه' });
  }
}

const DAIRY_AMBIENT_PLACEHOLDER_MOBILE = '11';
const DAIRY_AMBIENT_PLACEHOLDER_PLATE_RE = /11ع111/i;

function isDairyAmbientPlaceholderPayload(driverContact, vehiclePlate) {
  const mobile = String(driverContact || '').replace(/\D/g, '');
  const plate = String(vehiclePlate || '').replace(/\s/g, '');
  return mobile === DAIRY_AMBIENT_PLACEHOLDER_MOBILE && DAIRY_AMBIENT_PLACEHOLDER_PLATE_RE.test(plate);
}

/** کد ملی یکتا برای ثبت سریع (فرم ساده) */
async function generateUniquePersonalNationalId(client, mobile) {
  const digits = String(mobile || '').replace(/\D/g, '');
  let candidate =
    digits.length >= 10
      ? digits.slice(0, 10)
      : `9${Date.now().toString().slice(-9)}`;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const exists = await client.query(
      'SELECT 1 FROM personal_drivers WHERE national_id = $1',
      [candidate]
    );
    if (exists.rows.length === 0) return candidate;
    candidate = `${digits.slice(0, 6) || '9'}${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`;
  }
  return `9${Date.now()}`;
}

// Helper function for personal driver and vehicle assignment
async function assignPersonalDriverAndVehicle(req, res) {
  const { id: announcementId } = req.params;
  const { 
    nationalId,
    driverName,
    driverContact,
    driverSmartId,
    vehicleType,
    vehiclePlate,
    truckSmartId,
    destinations,
    totalFreightCost,
    billOfLadingNumber,
    tariffFreightCost,
    notes,
    assignmentFormMode,
  } = req.body;
  const formMode = assignmentFormMode === 'detailed' ? 'detailed' : 'simple';
  const userId = req.user?.userId || req.user?.id;
  // ساخت userName به فرمت "username - name - role"
  // ابتدا باید name رو از دیتابیس بخونیم چون در JWT token نیست
  let userFullName = '';
  if (userId) {
    try {
      const userCheck = await pool.query(`
        SELECT column_name 
        FROM information_schema.columns 
        WHERE table_name = 'users' 
        AND column_name IN ('full_name', 'name')
      `);
      const hasFullName = userCheck.rows.some(r => r.column_name === 'full_name');
      const hasName = userCheck.rows.some(r => r.column_name === 'name');
      const nameColumn = hasFullName ? 'full_name' : (hasName ? 'name' : 'username');
      
      const userRow = await pool.query(`SELECT ${nameColumn} as display_name FROM users WHERE id = $1`, [userId]);
      if (userRow.rows.length > 0) {
        userFullName = userRow.rows[0].display_name || '';
      }
    } catch (e) {
      console.error('Failed to fetch user name:', e);
    }
  }
  
  const userName = (() => {
    const username = req.user?.username || '';
    const name = userFullName;
    const role = req.user?.role || '';
    
    // نقش‌های فارسی
    const roleLabels = {
      'transport_user': 'کاربر ترابری (شرکت)',
      'personal_transport_user': 'کاربر ترابری (شخصی)',
      'planner': 'کارمند برنامه‌ریزی',
      'planner_manager': 'مدیر برنامه‌ریزی',
      'transport_finance': 'مالی ترابری',
      'finance': 'مالی شعب',
      'central_finance': 'مالی ستاد',
      'admin': 'مدیر سیستم',
      'system': 'سیستم'
    };
    const roleLabel = roleLabels[role] || role || '';
    
    console.log('🔍 [assignPersonalDriverAndVehicle] userName construction:', {
      username,
      name,
      role,
      roleLabel,
      userId
    });
    
    // همیشه سعی کن فرمت کامل رو برگردونی، حتی اگر name یا roleLabel خالی باشه
    if (username) {
      if (name && roleLabel) {
        return `${username} - ${name} - ${roleLabel}`;
      } else if (name) {
        return `${username} - ${name}`;
      } else if (roleLabel) {
        return `${username} - ${roleLabel}`;
      }
      return username;
    } else if (name) {
      if (roleLabel) {
        return `${name} - ${roleLabel}`;
      }
      return name;
    } else if (roleLabel) {
      return roleLabel;
    }
    return 'کاربر';
  })();

  if (!driverName || !driverContact || !vehicleType || !vehiclePlate) {
    return res.status(400).json({
      message: 'نام راننده، شماره تماس، نوع خودرو و پلاک خودرو الزامی است.',
    });
  }

  if (formMode === 'detailed' && (!nationalId || !driverSmartId || !truckSmartId)) {
    return res.status(400).json({
      message: 'در فرم تفصیلی، کد ملی، هوشمند راننده و هوشمند کامیون الزامی است.',
    });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    // Check if announcement exists
    const { rows } = await client.query(
      `SELECT assignment_type, assigned_driver_id, assigned_vehicle_id, status, announcement_code,
              line_type, vehicle_type, awaiting_bill_of_lading_at, carrier_name, handoff_carrier_id, handoff_status,
              total_freight_cost, freight_cost_locked_at, tariff_freight_cost
       FROM freight_announcements WHERE id = $1`,
      [announcementId]
    );
    if (rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'اعلام بار یافت نشد.' });
    }
    
    const { 
      assignment_type: assignmentType, 
      assigned_driver_id: oldDriverId,
      assigned_vehicle_id: oldVehicleId,
      status: oldStatus,
      announcement_code: code,
      line_type: lineType,
      vehicle_type: announcementVehicleType,
      awaiting_bill_of_lading_at: awaitingBillOfLadingAt,
      carrier_name: existingCarrierName,
      handoff_carrier_id: handoffCarrierId,
      handoff_status: handoffStatus,
      total_freight_cost: lockedFreightCost,
      tariff_freight_cost: existingTariffFreightCost,
    } = rows[0];

    const userRole = req.user?.role || '';
    const isCarrierUser = userRole === 'carrier_user';
    const effectiveVehicleType = isCarrierUser
      ? String(announcementVehicleType || '').trim() || String(vehicleType || '').trim()
      : String(vehicleType || '').trim();

    if (isCarrierUser) {
      const actorCarrierId = await (async () => {
        const uid = req.user?.userId || req.user?.id;
        if (!uid) return null;
        const cr = await client.query('SELECT carrier_id FROM users WHERE id = $1', [uid]);
        return cr.rows[0]?.carrier_id || null;
      })();
      if (!actorCarrierId || handoffCarrierId !== actorCarrierId || handoffStatus !== 'with_carrier') {
        await client.query('ROLLBACK');
        return res.status(403).json({ message: 'این بار به شما ارجاع نشده است.' });
      }
      if (!lockedFreightCost || Number(lockedFreightCost) <= 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({ message: 'کرایه از ترابری شخصی ثبت نشده است.' });
      }
      if (!billOfLadingNumber || !String(billOfLadingNumber).trim()) {
        await client.query('ROLLBACK');
        return res.status(400).json({ message: 'شماره بارنامه الزامی است.' });
      }
      const tariffNum = Number(tariffFreightCost);
      if (!Number.isFinite(tariffNum) || tariffNum <= 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({ message: 'کرایه تعرفه الزامی است.' });
      }
    }

    const dairyAmbientIsolated = isDairyOrAmbientLineType(lineType) && !isCarrierUser;
    const isCarrierOnlySave =
      dairyAmbientIsolated &&
      isDairyAmbientPlaceholderPayload(driverContact, vehiclePlate) &&
      !awaitingBillOfLadingAt;
    const snapshotDriverName = isCarrierOnlySave ? null : driverName;
    let nextCarrierName = isCarrierOnlySave
      ? String(driverName || '').trim() || null
      : existingCarrierName || null;
    if (!isCarrierOnlySave && dairyAmbientIsolated && !nextCarrierName && oldDriverId) {
      const pdCarrierRow = await client.query(
        'SELECT name, mobile FROM personal_drivers WHERE id = $1',
        [oldDriverId]
      );
      const pdCarrier = pdCarrierRow.rows[0];
      if (
        pdCarrier?.name &&
        String(pdCarrier.mobile || '').replace(/\D/g, '') === DAIRY_AMBIENT_PLACEHOLDER_MOBILE
      ) {
        nextCarrierName = String(pdCarrier.name).trim();
      }
    }
    
    if (!isCarrierUser && awaitingBillOfLadingAt) {
      const tariffNum = Number(tariffFreightCost);
      if (!Number.isFinite(tariffNum) || tariffNum <= 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          message: 'برای تکمیل در تب «در انتظار بارنامه»، کرایه تعرفه الزامی است.',
        });
      }
    }

    // Check if this is personal assignment
    if (assignmentType !== 'personal') {
      await client.query('ROLLBACK');
      return res.status(403).json({ message: 'این اعلام بار برای تخصیص شخصی نیست.' });
    }
    
    // Parse plate number - more flexible regex for Persian letters
    const plateMatch = vehiclePlate.match(/^(\d{2})([آ-یا-ی])(\d{3})-(\d{2})$/);
    if (!plateMatch) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'فرمت پلاک خودرو صحیح نیست. فرمت صحیح: 12ع345-67' });
    }
    
    const [, platePart1, plateLetter, platePart2, plateCityCode] = plateMatch;

    let effectiveNationalId = (nationalId || '').trim();
    let effectiveDriverSmartId = (driverSmartId || '').trim();
    let effectiveTruckSmartId = (truckSmartId || '').trim();

    if (formMode === 'simple') {
      if (dairyAmbientIsolated) {
        // هر اعلام بار رکورد جدا — بدون ادغام بر اساس موبایل/پلاک مشترک (مثلاً 11)
        effectiveNationalId = `DA-${announcementId}`;
        effectiveDriverSmartId = `DA-DRV-${announcementId}`.slice(0, 64);
        effectiveTruckSmartId = `DA-TRK-${announcementId}`.slice(0, 64);
      } else {
        const driverByMobile = await client.query(
          'SELECT id, national_id, driver_smart_id FROM personal_drivers WHERE mobile = $1 LIMIT 1',
          [driverContact]
        );
        if (driverByMobile.rows.length > 0) {
          effectiveNationalId = driverByMobile.rows[0].national_id;
          if (!effectiveDriverSmartId && driverByMobile.rows[0].driver_smart_id) {
            effectiveDriverSmartId = driverByMobile.rows[0].driver_smart_id;
          }
        } else if (!effectiveNationalId) {
          effectiveNationalId = await generateUniquePersonalNationalId(client, driverContact);
        }
        if (!effectiveDriverSmartId) {
          effectiveDriverSmartId = `DRV-${Date.now()}`;
        }

        const vehicleByPlate = await client.query(
          `SELECT id, truck_smart_id FROM personal_vehicles
           WHERE plate_part1 = $1 AND plate_letter = $2 AND plate_part2 = $3 AND plate_city_code = $4
           LIMIT 1`,
          [platePart1, plateLetter, platePart2, plateCityCode]
        );
        if (vehicleByPlate.rows.length > 0) {
          effectiveTruckSmartId = vehicleByPlate.rows[0].truck_smart_id;
        } else if (!effectiveTruckSmartId) {
          effectiveTruckSmartId = `TRK-${platePart1}${platePart2}${plateCityCode}-${Date.now()}`.slice(0, 64);
        }
      }
    } else {
      effectiveNationalId = effectiveNationalId || nationalId;
      effectiveDriverSmartId = effectiveDriverSmartId || driverSmartId;
      effectiveTruckSmartId = effectiveTruckSmartId || truckSmartId;
    }
    
    // Check if personal driver exists, if not create
    let personalDriverId;
    const existingDriver = await client.query(
      'SELECT id FROM personal_drivers WHERE national_id = $1',
      [effectiveNationalId]
    );
    
    if (existingDriver.rows.length > 0) {
      personalDriverId = existingDriver.rows[0].id;
      // Update driver info (only if driver_smart_id is different and not already used by another driver)
      if (effectiveDriverSmartId) {
        const existingSmartId = await client.query(
          'SELECT id FROM personal_drivers WHERE driver_smart_id = $1 AND id != $2',
          [effectiveDriverSmartId, personalDriverId]
        );
        
        if (existingSmartId.rows.length === 0) {
          await client.query(
            'UPDATE personal_drivers SET name = $1, mobile = $2, driver_smart_id = $3, updated_at = NOW() WHERE id = $4',
            [driverName, driverContact, effectiveDriverSmartId, personalDriverId]
          );
        } else {
          // Keep existing driver_smart_id if new one is already used
          await client.query(
            'UPDATE personal_drivers SET name = $1, mobile = $2, updated_at = NOW() WHERE id = $3',
            [driverName, driverContact, personalDriverId]
          );
        }
      } else {
        await client.query(
          'UPDATE personal_drivers SET name = $1, mobile = $2, updated_at = NOW() WHERE id = $3',
          [driverName, driverContact, personalDriverId]
        );
      }
    } else {
      // Create new personal driver
      const crypto = require('crypto');
      personalDriverId = crypto.randomUUID();
      
      // Check if driver_smart_id is already used
      if (effectiveDriverSmartId) {
        const existingSmartId = await client.query(
          'SELECT id FROM personal_drivers WHERE driver_smart_id = $1',
          [effectiveDriverSmartId]
        );
        
        if (existingSmartId.rows.length > 0) {
          // Generate a new unique driver_smart_id
          const newSmartId = `DRV-${Date.now()}`;
          await client.query(
            'INSERT INTO personal_drivers (id, national_id, name, mobile, driver_smart_id) VALUES ($1, $2, $3, $4, $5)',
            [personalDriverId, effectiveNationalId, driverName, driverContact, newSmartId]
          );
        } else {
          await client.query(
            'INSERT INTO personal_drivers (id, national_id, name, mobile, driver_smart_id) VALUES ($1, $2, $3, $4, $5)',
            [personalDriverId, effectiveNationalId, driverName, driverContact, effectiveDriverSmartId]
          );
        }
      } else {
        // Generate a new unique driver_smart_id if none provided
        const newSmartId = `DRV-${Date.now()}`;
        await client.query(
          'INSERT INTO personal_drivers (id, national_id, name, mobile, driver_smart_id) VALUES ($1, $2, $3, $4, $5)',
          [personalDriverId, effectiveNationalId, driverName, driverContact, newSmartId]
        );
      }
    }
    
    // Check if personal vehicle exists, if not create
    let personalVehicleId;
    const existingVehicle = await client.query(
      'SELECT id FROM personal_vehicles WHERE truck_smart_id = $1',
      [effectiveTruckSmartId]
    );
    
    if (existingVehicle.rows.length > 0) {
      personalVehicleId = existingVehicle.rows[0].id;
      // Update vehicle info
      await client.query(
        'UPDATE personal_vehicles SET vehicle_type = $1, plate_part1 = $2, plate_letter = $3, plate_part2 = $4, plate_city_code = $5, updated_at = NOW() WHERE id = $6',
        [effectiveVehicleType, platePart1, plateLetter, platePart2, plateCityCode, personalVehicleId]
      );
    } else {
      // Create new personal vehicle
      const crypto = require('crypto');
      personalVehicleId = crypto.randomUUID();
      await client.query(
        'INSERT INTO personal_vehicles (id, truck_smart_id, plate_part1, plate_letter, plate_part2, plate_city_code, vehicle_type) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [personalVehicleId, effectiveTruckSmartId, platePart1, plateLetter, platePart2, plateCityCode, effectiveVehicleType]
      );
    }
    
    // فقط کرایه مقصدها را به‌روز کن — DELETE+INSERT فیلدهایی مثل lis_code/brand/products را پاک می‌کرد
    if (Array.isArray(destinations) && destinations.length > 0) {
      for (const dest of destinations) {
        const destId = dest.id || dest.destinationId;
        if (!destId) continue;
        const cost = dest.freightCost ?? dest.freight_cost ?? 0;
        await client.query(
          `UPDATE freight_destinations
           SET freight_cost = $1
           WHERE id = $2 AND freight_announcement_id = $3`,
          [cost, destId, announcementId]
        );
      }
    }
    
    // Update freight announcement
    const effectiveFreightCost = isCarrierUser ? lockedFreightCost : (totalFreightCost || null);
    const updateFields = ['status = $1', 'assigned_driver_id = $2', 'assigned_vehicle_id = $3', 'bill_of_lading_number = $4', 'total_freight_cost = $5', 'updated_at = NOW()'];
    const updateValues = ['Assigned', personalDriverId, personalVehicleId, billOfLadingNumber || null, effectiveFreightCost];
    if (tariffFreightCost !== undefined && tariffFreightCost !== null && String(tariffFreightCost).trim() !== '') {
      const tariffNum = Number(tariffFreightCost);
      if (Number.isFinite(tariffNum) && tariffNum > 0) {
        updateFields.push(`tariff_freight_cost = $${updateValues.length + 1}`);
        updateValues.push(tariffNum);
      }
    }
    // awaiting_bill_of_lading_at فقط با «اتمام تخصیص» موفق پاک می‌شود — ثبت بارنامه ردیف را از تب pending خارج نمی‌کند
    let paramIndex = updateValues.length + 1;
    
    if (notes !== undefined) {
      const notesColumn = await client.query(
        `SELECT 1 FROM information_schema.columns WHERE table_name = 'freight_announcements' AND column_name = 'notes'`
      );
      if (notesColumn.rowCount > 0) {
        updateFields.push(`notes = $${paramIndex++}`);
        updateValues.push(notes || null);
      }
    }
    
    const notifyPlate = `${platePart1}${plateLetter}${platePart2}-${plateCityCode}`;

    const vehiclePlateColumn = await client.query(
      `SELECT 1 FROM information_schema.columns WHERE table_name = 'freight_announcements' AND column_name = 'vehicle_plate'`
    );
    if (vehiclePlateColumn.rowCount > 0) {
      updateFields.push(`vehicle_plate = $${paramIndex++}`);
      updateValues.push(notifyPlate);
    }

    const driverNameColumn = await client.query(
      `SELECT 1 FROM information_schema.columns WHERE table_name = 'freight_announcements' AND column_name = 'assigned_driver_name'`
    );
    if (driverNameColumn.rowCount > 0) {
      updateFields.push(`assigned_driver_name = $${paramIndex++}`);
      updateValues.push(snapshotDriverName);
    }

    const carrierNameColumn = await client.query(
      `SELECT 1 FROM information_schema.columns WHERE table_name = 'freight_announcements' AND column_name = 'carrier_name'`
    );
    if (carrierNameColumn.rowCount > 0 && dairyAmbientIsolated && nextCarrierName) {
      if (isCarrierOnlySave) {
        updateFields.push(`carrier_name = $${paramIndex++}`);
        updateValues.push(nextCarrierName);
      } else if (!existingCarrierName) {
        updateFields.push(`carrier_name = COALESCE(carrier_name, $${paramIndex++})`);
        updateValues.push(nextCarrierName);
      }
    }

    updateValues.push(announcementId);
    await client.query(
      `UPDATE freight_announcements SET ${updateFields.join(', ')} WHERE id = $${paramIndex}`,
      updateValues
    );
    
    // Log history
    const destRows = await client.query(
      'SELECT city FROM freight_destinations WHERE freight_announcement_id = $1 ORDER BY created_at ASC LIMIT 3',
      [announcementId]
    );
    const destinationList = destRows.rows.map(d => d.city).join('، ');
    const destinationLabel = destinationList || 'بدون مقصد';
    
    let oldAssignmentWasPlaceholder = false;
    if (oldDriverId) {
      const oldPdRow = await client.query('SELECT mobile FROM personal_drivers WHERE id = $1', [oldDriverId]);
      if (oldPdRow.rows[0]) {
        oldAssignmentWasPlaceholder =
          String(oldPdRow.rows[0].mobile || '').replace(/\D/g, '') === DAIRY_AMBIENT_PLACEHOLDER_MOBILE;
      }
    }
    const isRealDriverAssignment = !isDairyAmbientPlaceholderPayload(driverContact, vehiclePlate);
    const isReassignment = oldDriverId || oldVehicleId;
    const action = isReassignment ? 'REASSIGNED' : 'ASSIGNED';
    const description = isReassignment 
      ? `بار به مقصد ${destinationLabel} مجدداً تخصیص داده شد (راننده شخصی)`
      : `بار به مقصد ${destinationLabel} به راننده و خودرو شخصی تخصیص یافت`;
    
    const fieldChanges = {};
    if (oldDriverId !== personalDriverId) {
      fieldChanges.assignedDriverId = { old: oldDriverId, new: personalDriverId };
    }
    if (oldVehicleId !== personalVehicleId) {
      fieldChanges.assignedVehicleId = { old: oldVehicleId, new: personalVehicleId };
    }
    if (tariffFreightCost !== undefined && tariffFreightCost !== null && String(tariffFreightCost).trim() !== '') {
      const tariffNum = Number(tariffFreightCost);
      if (Number.isFinite(tariffNum) && tariffNum > 0) {
        fieldChanges.tariffFreightCost = {
          old: existingTariffFreightCost ?? null,
          new: tariffNum,
        };
      }
    }
    
    console.log('🔍 [assignPersonalDriverAndVehicle] Logging history with userName:', userName);
    
    await logFreightHistory({
      announcementId,
      userId,
      userName,
      action,
      oldStatus,
      newStatus: 'Assigned',
      fieldChanges,
      description,
      ipAddress: req.ip,
      client
    });

    await client.query('COMMIT');

    try {
      const realtimeService = require('../services/realtimeService');
      realtimeService.notifyAnnouncementUpdate(
        announcementId,
        'assigned',
        {
          status: 'Assigned',
          assignment_type: 'personal',
          assigned_driver_id: personalDriverId,
          assigned_vehicle_id: personalVehicleId,
          assigned_driver_name: snapshotDriverName,
          carrier_name: nextCarrierName,
          resolved_driver_contact: driverContact,
          vehicle_plate: notifyPlate,
          bill_of_lading_number: billOfLadingNumber || null,
          total_freight_cost: totalFreightCost || null,
          tariff_freight_cost:
            tariffFreightCost !== undefined && tariffFreightCost !== null && String(tariffFreightCost).trim() !== ''
              ? Number(tariffFreightCost)
              : undefined,
        },
        userId
      );
    } catch (realtimeError) {
      console.error('❌ [assignPersonalDriverAndVehicle] Error sending realtime notification:', realtimeError);
    }

    setImmediate(() => {
      const { notifyAssignmentAfterCommit } = require('../services/bale/baleAmbientAssignmentNotify');
      notifyAssignmentAfterCommit(announcementId, {
        isCarrierUser,
        isReassignment,
        isCarrierOnlySave,
        isRealDriverAssignment,
        oldAssignmentWasPlaceholder,
      }).catch((err) => {
        console.error('⚠️ [assignPersonalDriverAndVehicle] Bale notify error:', err.message);
      });
    });

    res.json({
      message: 'Assignment successful.',
      announcement: {
        id: announcementId,
        status: 'Assigned',
        assignment_type: 'personal',
        assigned_driver_id: personalDriverId,
        assigned_vehicle_id: personalVehicleId,
        assigned_driver_name: snapshotDriverName,
        carrier_name: nextCarrierName,
        resolved_driver_contact: driverContact,
        vehicle_plate: notifyPlate,
        bill_of_lading_number: billOfLadingNumber || null,
        total_freight_cost: totalFreightCost || null,
        tariff_freight_cost:
          tariffFreightCost !== undefined && tariffFreightCost !== null && String(tariffFreightCost).trim() !== ''
            ? Number(tariffFreightCost)
            : null,
      },
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error in personal assignment:', error);
    console.error('Error details:', {
      message: error.message,
      stack: error.stack,
      announcementId,
      nationalId,
      driverName,
      driverContact,
      vehicleType,
      vehiclePlate,
      truckSmartId
    });
    res.status(500).json({ message: 'خطا در تخصیص راننده و خودرو شخصی', error: error.message });
  } finally {
    client.release();
  }
}

// PUT /:id/assignment
async function assignVehicleAndDriver(req, res) {
  // Wrapper برای catch کردن همه خطاها
  try {
    return await assignVehicleAndDriverInternal(req, res);
  } catch (outerError) {
    console.error('❌ [assignVehicleAndDriver] OUTER CATCH - Unhandled error:', outerError);
    console.error('❌ [assignVehicleAndDriver] OUTER CATCH - Error stack:', outerError.stack);
    if (!res.headersSent) {
      return res.status(500).json({ 
        message: 'Internal server error while assigning.',
        error: process.env.NODE_ENV === 'development' ? outerError.message : undefined
      });
    }
  }
}

async function assignVehicleAndDriverInternal(req, res) {
  const { id: announcementId } = req.params;
  const { 
    vehicleId, 
    driverId, 
    assignmentType,
    totalFreightCost,
    billOfLadingNumber,
    notes,
    destinations,
    // Personal driver/vehicle info
    nationalId,
    driverName,
    driverContact,
    vehicleType,
    vehiclePlate,
    truckSmartId,
    helperDriverId: helperDriverIdRaw,
    helper_driver_id,
  } = req.body;
  const userId = req.user?.userId || req.user?.id;
  const userRole = req.user?.role || req.user?.userRole;
  
  // لاگ جامع درخواست
  console.log('🚀 [assignVehicleAndDriver] ========== START ASSIGNMENT ==========');
  console.log('🚀 [assignVehicleAndDriver] Request details:', {
    announcementId,
    vehicleId,
    driverId,
    assignmentType,
    totalFreightCost,
    billOfLadingNumber,
    notes: notes ? notes.substring(0, 50) + '...' : null,
    destinationsCount: destinations ? destinations.length : 0,
    userId,
    userRole,
    timestamp: new Date().toISOString()
  });
  // ساخت userName به فرمت "username - name - role"
  // ابتدا باید name رو از دیتابیس بخونیم چون در JWT token نیست
  let userFullName = '';
  if (userId) {
    try {
      const userCheck = await pool.query(`
        SELECT column_name 
        FROM information_schema.columns 
        WHERE table_name = 'users' 
        AND column_name IN ('full_name', 'name')
      `);
      const hasFullName = userCheck.rows.some(r => r.column_name === 'full_name');
      const hasName = userCheck.rows.some(r => r.column_name === 'name');
      const nameColumn = hasFullName ? 'full_name' : (hasName ? 'name' : 'username');
      
      const userRow = await pool.query(`SELECT ${nameColumn} as display_name FROM users WHERE id = $1`, [userId]);
      if (userRow.rows.length > 0) {
        userFullName = userRow.rows[0].display_name || '';
      }
    } catch (e) {
      console.error('Failed to fetch user name:', e);
    }
  }
  
  const userName = (() => {
    const username = req.user?.username || '';
    const name = userFullName;
    const role = req.user?.role || '';
    
    // نقش‌های فارسی
    const roleLabels = {
      'transport_user': 'کاربر ترابری (شرکت)',
      'personal_transport_user': 'کاربر ترابری (شخصی)',
      'planner': 'کارمند برنامه‌ریزی',
      'planner_manager': 'مدیر برنامه‌ریزی',
      'transport_finance': 'مالی ترابری',
      'finance': 'مالی شعب',
      'central_finance': 'مالی ستاد',
      'admin': 'مدیر سیستم',
      'system': 'سیستم'
    };
    const roleLabel = roleLabels[role] || role || '';
    
    if (username && name && roleLabel) {
      return `${username} - ${name} - ${roleLabel}`;
    } else if (username && name) {
      return `${username} - ${name}`;
    } else if (username) {
      return username;
    } else if (name) {
      return name;
    }
    return 'کاربر';
  })();

  console.log('🔍 [Assignment] Request details:', {
    announcementId,
    assignmentType,
    role: req.user?.role || '',
    userId,
    body: req.body
  });

  if (userRole === 'carrier_user') {
    req.body.assignmentType = 'personal';
    return await assignPersonalDriverAndVehicle(req, res);
  }

  // Check if this is personal assignment
  if (assignmentType === 'personal') {
    return await assignPersonalDriverAndVehicle(req, res);
  }

  if (!vehicleId || !driverId) {
    return res.status(400).json({ message: 'Vehicle ID and Driver ID are required for assignment.' });
  }

  let client = null;
  try {
    console.log('🔍 [assignVehicleAndDriver] Connecting to database pool...');
    client = await pool.connect();
    console.log('✅ [assignVehicleAndDriver] Database connection established');
    
    console.log('🔍 [assignVehicleAndDriver] Starting transaction...');
    await client.query('BEGIN');
    console.log('✅ [assignVehicleAndDriver] Transaction started');
    
    const { rows } = await client.query(
      'SELECT assignment_type, assigned_driver_id, assigned_vehicle_id, status, announcement_code, vehicle_type FROM freight_announcements WHERE id = $1',
      [announcementId]
    );
    if (rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Announcement not found.' });
    }
    
    const { 
      assignment_type: dbAssignmentType, 
      assigned_driver_id: oldDriverId,
      assigned_vehicle_id: oldVehicleId,
      status: oldStatus,
      announcement_code: code,
      vehicle_type: announcementVehicleType
    } = rows[0];

    // کنترل تطابق نوع خودرو با اعلام بار
    if (announcementVehicleType && (announcementVehicleType === 'تریلی' || announcementVehicleType === 'مینی تریلی' || announcementVehicleType === 'ده چرخ')) {
      // نوع عملیاتی خودرو: current_vehicle_type یا type (جدول vehicles ستون vehicle_type ندارد)
      let vehicleCheck;
      try {
        vehicleCheck = await client.query(
          `SELECT id, current_vehicle_type, type, vehicle_category,
                  plate_part1, plate_letter, plate_part2, plate_city_code,
                  vehicle_code, serial_number
           FROM vehicles WHERE id = $1`,
          [vehicleId]
        );
      } catch (vehicleColErr) {
        if (vehicleColErr.code === '42703') {
          vehicleCheck = await client.query(
            `SELECT id, type, vehicle_category,
                    plate_part1, plate_letter, plate_part2, plate_city_code,
                    serial_number
             FROM vehicles WHERE id = $1`,
            [vehicleId]
          );
        } else {
          throw vehicleColErr;
        }
      }
      
      if (vehicleCheck.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ message: 'خودرو یافت نشد.' });
      }
      
      const vehicle = vehicleCheck.rows[0];
      const vehicleType =
        vehicle.current_vehicle_type || vehicle.type || vehicle.vehicle_category || '';
      const plateLabel =
        vehicle.plate_part1 && vehicle.plate_letter && vehicle.plate_part2
          ? `${vehicle.plate_part1}${vehicle.plate_letter}${vehicle.plate_part2}`
          : vehicle.vehicle_code || vehicle.serial_number || 'این خودرو';
      
      // اگر نوع عملیاتی خودرو خالی است
      if (!vehicleType || vehicleType.trim() === '') {
        const plateInfo = plateLabel;
        await client.query('ROLLBACK');
        return res.status(400).json({ 
          message: `نوع خودرو برای ${plateInfo} تعریف نشده است. لطفاً به قسمت "مدیریت خودروها" بروید و نوع خودرو را تعریف کنید.` 
        });
      }
      
      // تطابق نوع خودرو با اعلام بار
      if (announcementVehicleType === 'تریلی' || announcementVehicleType === 'مینی تریلی') {
        // باید خودرو "کشنده" باشد
        if (vehicleType !== 'کشنده') {
          await client.query('ROLLBACK');
          return res.status(400).json({ 
            message: `این اعلام بار برای "${announcementVehicleType}" است، اما خودروی تخصیص داده شده (${plateLabel}) از نوع "${vehicleType}" است. لطفاً یک خودروی "کشنده" تخصیص دهید.` 
          });
        }
      } else if (announcementVehicleType === 'ده چرخ') {
        // باید خودرو "ده چرخ" باشد
        if (vehicleType !== 'ده چرخ') {
          await client.query('ROLLBACK');
          return res.status(400).json({ 
            message: `این اعلام بار برای "ده چرخ" است، اما خودروی تخصیص داده شده (${plateLabel}) از نوع "${vehicleType}" است. لطفاً یک خودروی "ده چرخ" تخصیص دهید.` 
          });
        }
      }
    }

    const userRole = req.user?.role || req.user?.userRole;
    
    console.log('🔍 [Assignment] Database values:', {
      dbAssignmentType,
      requestAssignmentType: assignmentType,
      userRole,
      oldStatus
    });
    
    // گرفتن مقاصد برای نمایش در توضیحات
    const destRows = await client.query(
      'SELECT city FROM freight_destinations WHERE freight_announcement_id = $1 ORDER BY created_at ASC LIMIT 3',
      [announcementId]
    );
    const destinations = destRows.rows.map(d => d.city).join('، ');
    const destinationLabel = destinations || 'بدون مقصد';
    
    // بررسی دسترسی - باید با assignmentType در دیتابیس مقایسه شود
    if (userRole === 'transport_user' && dbAssignmentType !== 'company') {
      await client.query('ROLLBACK');
      return res.status(403).json({ message: 'Assignment not allowed in current queue for Transport Company.' });
    }
    if (userRole === 'personal_transport_user' && dbAssignmentType !== 'personal') {
      await client.query('ROLLBACK');
      return res.status(403).json({ message: 'Assignment not allowed in current queue for Personal Transport.' });
    }
    
    // تشخیص نوع عملیات: تخصیص جدید یا تغییر تخصیص
    const isReassignment = oldDriverId || oldVehicleId;
    const action = isReassignment ? 'REASSIGNED' : 'ASSIGNED';
    const newStatus = 'Assigned';
    
    // توضیحات فارسی
    let description;
    if (isReassignment) {
      description = `بار به مقصد ${destinationLabel} مجدداً تخصیص داده شد`;
    } else {
      description = `بار به مقصد ${destinationLabel} به راننده و خودرو تخصیص یافت`;
    }
    
    const fieldChanges = {};
    if (oldDriverId !== driverId) {
      fieldChanges.assignedDriverId = { old: oldDriverId, new: driverId };
    }
    if (oldVehicleId !== vehicleId) {
      fieldChanges.assignedVehicleId = { old: oldVehicleId, new: vehicleId };
    }

    // آپدیت تخصیص و وضعیت
    const updateFields = ['status = $1', 'assigned_vehicle_id = $2', 'assigned_driver_id = $3', 'updated_at = NOW()'];
    const updateValues = [newStatus, vehicleId, driverId];
    let paramIndex = 4;
    
    // برای تخصیص شرکت، totalFreightCost باید null باشد (کرایه نداریم)
    // برای تخصیص شخصی، totalFreightCost باید مقدار داشته باشد
    if (assignmentType === 'company') {
      // برای company assignment، همیشه null set می‌کنیم (کرایه نداریم)
      updateFields.push(`total_freight_cost = NULL`);
    } else if (totalFreightCost !== undefined && totalFreightCost !== null) {
      // برای personal assignment، totalFreightCost را set می‌کنیم
      updateFields.push(`total_freight_cost = $${paramIndex++}`);
      updateValues.push(totalFreightCost);
    }
    
    if (billOfLadingNumber !== undefined) {
      updateFields.push(`bill_of_lading_number = $${paramIndex++}`);
      updateValues.push(billOfLadingNumber || null);
    }
    
    if (notes !== undefined) {
      const notesColumn = await client.query(
        `SELECT 1 FROM information_schema.columns WHERE table_name = 'freight_announcements' AND column_name = 'notes'`
      );
      if (notesColumn.rowCount > 0) {
        updateFields.push(`notes = $${paramIndex++}`);
        updateValues.push(notes || null);
      }
    }

    // ذخیره نام/پلاک برای نمایش در جدول ترابری (بدون وابستگی به JOIN)
    let assignmentDriverName = null;
    let assignmentDriverMobile = null;
    let assignmentVehiclePlate = null;
    try {
      const { rows: driverRows } = await client.query(
        'SELECT name, mobile, employee_id FROM drivers WHERE id = $1',
        [driverId]
      );
      const driverRow = driverRows[0];
      assignmentDriverName = driverRow?.name || null;
      assignmentDriverMobile = driverRow?.mobile || null;
      if (driverRow?.name) {
        updateFields.push(`assigned_driver_name = $${paramIndex++}`);
        updateValues.push(driverRow.name);
      }
      if (driverRow?.employee_id) {
        updateFields.push(`assigned_driver_employee_id = $${paramIndex++}`);
        updateValues.push(driverRow.employee_id);
      }
      const { rows: vehicleRows } = await client.query(
        'SELECT plate_part1, plate_letter, plate_part2, plate_city_code, model, brand FROM vehicles WHERE id = $1',
        [vehicleId]
      );
      const vehicleRow = vehicleRows[0];
      if (vehicleRow?.plate_part1 && vehicleRow?.plate_letter && vehicleRow?.plate_part2) {
        const plateStr = `${vehicleRow.plate_part1}${vehicleRow.plate_letter}${vehicleRow.plate_part2}${
          vehicleRow.plate_city_code ? `-${vehicleRow.plate_city_code}` : ''
        }`;
        updateFields.push(`vehicle_plate = $${paramIndex++}`);
        updateValues.push(plateStr);
        assignmentVehiclePlate = plateStr;
      }
      if (vehicleRow?.model) {
        updateFields.push(`assigned_vehicle_model = $${paramIndex++}`);
        updateValues.push(vehicleRow.model);
      }
      if (vehicleRow?.brand) {
        updateFields.push(`assigned_vehicle_brand = $${paramIndex++}`);
        updateValues.push(vehicleRow.brand);
      }
      updateFields.push(`assignment_type = $${paramIndex++}`);
      updateValues.push('company');

      try {
        await ensureFreightHelperDriverColumns(client);
        const helperDriverId = String(helperDriverIdRaw || helper_driver_id || '').trim() || null;
        if (helperDriverId && helperDriverId === String(driverId)) {
          await client.query('ROLLBACK');
          return res.status(400).json({ message: 'راننده کمکی نمی‌تواند همان راننده اصلی باشد.' });
        }
        if (helperDriverId) {
          const helperSnap = await client.query(
            'SELECT name, mobile, employee_id FROM drivers WHERE id = $1',
            [helperDriverId]
          );
          const h = helperSnap.rows[0];
          if (!h) {
            await client.query('ROLLBACK');
            return res.status(404).json({ message: 'راننده کمکی یافت نشد.' });
          }
          updateFields.push(`helper_driver_id = $${paramIndex++}`);
          updateValues.push(helperDriverId);
          updateFields.push(`helper_driver_name = $${paramIndex++}`);
          updateValues.push(h.name || null);
          updateFields.push(`helper_driver_employee_id = $${paramIndex++}`);
          updateValues.push(h.employee_id || null);
          updateFields.push(`helper_driver_contact = $${paramIndex++}`);
          updateValues.push(h.mobile || null);
        } else {
          updateFields.push('helper_driver_id = NULL');
          updateFields.push('helper_driver_name = NULL');
          updateFields.push('helper_driver_employee_id = NULL');
          updateFields.push('helper_driver_contact = NULL');
        }
      } catch (helperErr) {
        if (helperErr.statusCode || /راننده کمکی/.test(String(helperErr.message || ''))) {
          throw helperErr;
        }
        console.warn('⚠️ [assignVehicleAndDriver] helper driver columns:', helperErr.message);
      }
    } catch (snapshotError) {
      console.warn('⚠️ [assignVehicleAndDriver] Could not save assignment snapshot fields:', snapshotError.message);
    }
    
    updateValues.push(announcementId);
    
    await client.query(
      `UPDATE freight_announcements SET ${updateFields.join(', ')} WHERE id = $${paramIndex}`,
      updateValues
    );
    
    // فقط کرایه مقصدها را به‌روز کن — DELETE+INSERT فیلدهایی مثل lis_code/brand/products را پاک می‌کرد
    if (Array.isArray(destinations) && destinations.length > 0) {
      for (const dest of destinations) {
        const destId = dest.id || dest.destinationId;
        if (!destId) continue;
        const cost = dest.freightCost ?? dest.freight_cost ?? 0;
        await client.query(
          `UPDATE freight_destinations
           SET freight_cost = $1
           WHERE id = $2 AND freight_announcement_id = $3`,
          [cost, destId, announcementId]
        );
      }
    }
    
    // ثبت تاریخچه
    try {
      await logFreightHistory({
        announcementId,
        userId,
        userName,
        action,
        oldStatus,
        newStatus,
        fieldChanges,
        description,
        ipAddress: req.ip,
        client
      });
    } catch (historyError) {
      console.error('❌ [assignVehicleAndDriver] Error logging history (non-fatal):', historyError);
      // تاریخچه را ignore می‌کنیم تا assignment موفق باشد
    }

    // برای تخصیص‌های شرکت، باید رکورد در dispatch_assignments ایجاد کنیم تا در تابلو اعلام بار نمایش داده شود
    // اگر reassignment باشد، ابتدا dispatch_assignments قبلی را cancel می‌کنیم
    if (assignmentType === 'company') {
      console.log(`🔍 [assignVehicleAndDriver] Creating dispatch_assignments for company assignment, announcementId: ${announcementId}, isReassignment: ${isReassignment}`);
      try {
        // اگر reassignment باشد، dispatch_assignments قبلی را cancel می‌کنیم
        if (isReassignment) {
          // راننده قبلی این بار را نرفته — تاریخ اتمام تخصیصش هم باید پاک شود
          const cancelResult = await client.query(
            `UPDATE dispatch_assignments
             SET is_cancelled = TRUE,
                 assignment_finalized_at = NULL
             WHERE freight_announcement_id = $1 
               AND (is_cancelled IS NULL OR is_cancelled = FALSE)`,
            [announcementId]
          );
          console.log(`✅ [assignVehicleAndDriver] Cancelled ${cancelResult.rowCount} previous dispatch_assignments for reassignment ${announcementId}`);
        }

        const { clearPriorBoardAssignments } = require('../services/dispatch/dispatchBoard');
        await clearPriorBoardAssignments(client, {
          vehicleId,
          driverId,
          excludeFreightAnnouncementId: announcementId,
        });
        
        // گرفتن همه مقاصد
        const allDestRows = await client.query(
          'SELECT id, city FROM freight_destinations WHERE freight_announcement_id = $1 ORDER BY created_at ASC',
          [announcementId]
        );
        
        console.log(`🔍 [assignVehicleAndDriver] Found ${allDestRows.rows.length} destinations for announcement ${announcementId}`);

        if (allDestRows.rows.length > 0) {
          // پیدا کردن route برای primary destination (آخرین مقصد یا مقصد با بیشترین کیلومتر)
          let route = null;
          let primaryDestination = null;
          
          // ابتدا سعی می‌کنیم route را از مقصد با بیشترین کیلومتر پیدا کنیم
          // استفاده از Promise.all برای parallel queries (اگر تعداد مقاصد زیاد باشد)
          const routePromises = allDestRows.rows.map(dest => 
            client.query(
              `SELECT id, city, province, route_category, round_trip_km, distance_category
               FROM dispatch_routes
               WHERE is_active = TRUE AND city = $1
               ORDER BY round_trip_km DESC, route_category DESC
               LIMIT 1`,
              [dest.city]
            ).catch(err => {
              console.error(`❌ [assignVehicleAndDriver] Error fetching route for city ${dest.city}:`, err);
              return { rows: [] }; // return empty result on error
            })
          );
          
          const routeResults = await Promise.all(routePromises);
          
          // پیدا کردن route با بیشترین round_trip_km
          for (let i = 0; i < routeResults.length; i++) {
            const routeRows = routeResults[i].rows;
            if (routeRows.length > 0 && (!route || (routeRows[0].round_trip_km || 0) > (route.round_trip_km || 0))) {
              route = routeRows[0];
              primaryDestination = allDestRows.rows[i];
            }
          }
          
          // اگر route پیدا نشد، از آخرین مقصد استفاده کن
          if (!route && allDestRows.rows.length > 0) {
            const lastDest = allDestRows.rows[allDestRows.rows.length - 1];
            const { rows: routeRows } = await client.query(
              `SELECT id, city, province, route_category, round_trip_km, distance_category
               FROM dispatch_routes
               WHERE is_active = TRUE AND city = $1
               ORDER BY route_category DESC
               LIMIT 1`,
              [lastDest.city]
            ).catch(err => {
              console.error(`❌ [assignVehicleAndDriver] Error fetching route for last destination ${lastDest.city}:`, err);
              return { rows: [] };
            });
            if (routeRows && routeRows.length > 0) {
              route = routeRows[0];
              primaryDestination = lastDest;
            }
          }

          // تعیین stage بر اساس route
          let stage = 'stage1'; // پیش‌فرض
          if (route) {
            // اگر route وجود دارد، stage را بر اساس distance_category یا round_trip_km تعیین می‌کنیم
            if (route.distance_category === 'near' || (route.round_trip_km && route.round_trip_km < 500)) {
              stage = 'stage2';
            } else {
              stage = 'stage1';
            }
          }

          const {
            resolveDispatchQueueCategoryLabel,
            normalizeQueueType: normalizeDispatchQueueType,
          } = require('./dispatchController');

          // نوبت فعلی راننده (برای بازگرداندن به همان ردیف/دسته بعد از لغو)
          let queueEntryRow = null;
          try {
            const { rows: queueRows } = await client.query(
              `SELECT id, position, queue_type, vehicle_category
               FROM dispatch_queue_entries
               WHERE driver_id = $1
               ORDER BY created_at DESC
               LIMIT 1`,
              [driverId]
            );
            queueEntryRow = queueRows[0] || null;
          } catch (queueLookupErr) {
            console.warn('⚠️ [assignVehicleAndDriver] queue lookup skipped:', queueLookupErr.message);
          }

          const vehicleCategory = resolveDispatchQueueCategoryLabel({
            queueCategory: queueEntryRow?.vehicle_category,
            announcementVehicleType,
          });
          const queuePosition = queueEntryRow?.position ?? null;
          const queueEntryId = queueEntryRow?.id ?? null;

          // گرفتن timestampToJalaliDate
          let assignedAtJalali = null;
          try {
            const { timestampToJalaliDate } = require('../utils/jalali');
            const now = new Date();
            assignedAtJalali = timestampToJalaliDate(now);
          } catch (jalaliError) {
            console.error('❌ [assignVehicleAndDriver] Error converting date to Jalali:', jalaliError);
            // ادامه می‌دهیم با assignedAtJalali = null
          }

          // برای هر مقصد یک dispatch_assignments — route و km همان مقصد
          for (let i = 0; i < allDestRows.rows.length; i++) {
            const dest = allDestRows.rows[i];
            const destRoute = routeResults[i]?.rows?.[0] || null;
            try {
              // تعیین queue_type بر اساس نوبت، route یا stage
              let queueType = queueEntryRow?.queue_type || null;
              if (!queueType) {
                if (route && route.distance_category) {
                  queueType = normalizeDispatchQueueType(route.distance_category, stage);
                } else {
                  queueType = stage === 'stage1' ? 'far' : 'near';
                }
              } else {
                queueType = normalizeDispatchQueueType(queueType, stage);
              }
              
              await client.query(
                `INSERT INTO dispatch_assignments
                  (freight_announcement_id, freight_destination_id, vehicle_id, driver_id, stage, route_id, distance_km, created_by, created_at, assigned_at_jalali, queue_type, vehicle_category, queue_position, queue_entry_id)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), $9, $10, $11, $12, $13)`,
                [
                  announcementId,
                  dest.id,
                  vehicleId,
                  driverId,
                  stage,
                  destRoute ? destRoute.id : null,
                  destRoute ? destRoute.round_trip_km : null,
                  userId || null,
                  assignedAtJalali,
                  queueType,
                  vehicleCategory,
                  queuePosition,
                  queueEntryId,
                ]
              );
              
              console.log(`✅ [assignVehicleAndDriver] Successfully inserted dispatch_assignments for destination ${dest.id}`);
            } catch (insertError) {
              console.error(`❌ [assignVehicleAndDriver] Error inserting dispatch_assignments for destination ${dest.id}:`, insertError);
              console.error(`❌ [assignVehicleAndDriver] Insert error details:`, {
                announcementId,
                destinationId: dest.id,
                destinationCity: dest.city,
                vehicleId,
                driverId,
                stage,
                routeId: route ? route.id : null,
                queueType,
                vehicleCategory,
                assignedAtJalali,
                errorMessage: insertError.message,
                errorCode: insertError.code,
                errorDetail: insertError.detail,
                errorHint: insertError.hint,
                errorPosition: insertError.position,
                errorStack: insertError.stack
              });
              throw insertError; // خطا را throw می‌کنیم تا transaction rollback شود
            }
          }

          console.log(`✅ [assignVehicleAndDriver] Created ${allDestRows.rows.length} dispatch_assignments records for announcement ${announcementId}`);

          if (queueEntryId) {
            await client.query('DELETE FROM dispatch_queue_entries WHERE id = $1', [queueEntryId]);
            console.log(`✅ [assignVehicleAndDriver] Removed queue entry ${queueEntryId} after live assignment`);
          }
        } else {
          console.warn(`⚠️ [assignVehicleAndDriver] No destinations found for announcement ${announcementId}, skipping dispatch_assignments creation`);
        }
      } catch (dispatchError) {
        console.error('❌ [assignVehicleAndDriver] Error creating dispatch_assignments:', dispatchError);
        throw dispatchError;
      }
    } else {
      console.log(`ℹ️ [assignVehicleAndDriver] Assignment type is not 'company' (${assignmentType}), skipping dispatch_assignments creation`);
    }

    await client.query('COMMIT');
    
    // ارسال real-time notification
    try {
      const realtimeService = require('../services/realtimeService');
      const { rows: notifyDriverRows } = await pool.query(
        'SELECT name, mobile FROM drivers WHERE id = $1',
        [driverId]
      );
      const { rows: notifyVehicleRows } = await pool.query(
        'SELECT plate_part1, plate_letter, plate_part2, plate_city_code FROM vehicles WHERE id = $1',
        [vehicleId]
      );
      const nd = notifyDriverRows[0];
      const nv = notifyVehicleRows[0];
      let notifyPlate = null;
      if (nv?.plate_part1 && nv?.plate_letter && nv?.plate_part2) {
        notifyPlate = `${nv.plate_part1}${nv.plate_letter}${nv.plate_part2}${nv.plate_city_code ? `-${nv.plate_city_code}` : ''}`;
      }
      realtimeService.notifyAnnouncementUpdate(
        announcementId,
        'assigned',
        {
          status: newStatus,
          assignmentType: 'company',
          assigned_driver_id: driverId,
          assigned_vehicle_id: vehicleId,
          assigned_driver_name: nd?.name || null,
          resolved_driver_contact: nd?.mobile || null,
          vehicle_plate: notifyPlate,
          bill_of_lading_number: billOfLadingNumber || null,
        },
        userId
      );
    } catch (realtimeError) {
      console.error('❌ [assignVehicleAndDriver] Error sending realtime notification:', realtimeError);
      // خطا را ignore می‌کنیم تا assignment موفق باشد
    }
    
    return res.status(200).json({
      message: 'Assignment successful.',
      announcement: {
        id: announcementId,
        status: newStatus,
        assignment_type: 'company',
        assigned_driver_id: driverId,
        assigned_vehicle_id: vehicleId,
        assigned_driver_name: assignmentDriverName,
        resolved_driver_contact: assignmentDriverMobile,
        vehicle_plate: assignmentVehiclePlate,
        bill_of_lading_number: billOfLadingNumber || null,
      },
    });
  } catch (e) {
    console.error('❌ [assignVehicleAndDriver] ========== ASSIGNMENT FAILED ==========');
    console.error('❌ [assignVehicleAndDriver] Error message:', e.message);
    console.error('❌ [assignVehicleAndDriver] Error code:', e.code);
    console.error('❌ [assignVehicleAndDriver] Error detail:', e.detail);
    console.error('❌ [assignVehicleAndDriver] Error hint:', e.hint);
    console.error('❌ [assignVehicleAndDriver] Error position:', e.position);
    console.error('❌ [assignVehicleAndDriver] Error name:', e.name);
    console.error('❌ [assignVehicleAndDriver] Error stack:', e.stack);
    
    // تلاش برای stringify کردن error object
    try {
      console.error('❌ [assignVehicleAndDriver] Full error object:', JSON.stringify(e, Object.getOwnPropertyNames(e), 2));
    } catch (stringifyError) {
      console.error('❌ [assignVehicleAndDriver] Could not stringify error:', stringifyError);
      console.error('❌ [assignVehicleAndDriver] Error toString:', e.toString());
    }
    
    console.error('❌ [assignVehicleAndDriver] Request context:', {
      announcementId,
      assignmentType,
      vehicleId,
      driverId,
      userId,
      userRole: req.user?.role,
      hasClient: !!client,
      bodyKeys: Object.keys(req.body || {})
    });
    console.error('❌ [assignVehicleAndDriver] ===========================================');
    
    // Rollback transaction اگر client موجود باشد
    if (client) {
      try {
        await client.query('ROLLBACK');
        console.log('✅ [assignVehicleAndDriver] Transaction rolled back');
      } catch (rollbackError) {
        console.error('❌ [assignVehicleAndDriver] Error during rollback:', rollbackError);
      }
    }
    
    return res.status(500).json({ 
      message: 'Internal server error while assigning.',
      error: process.env.NODE_ENV === 'development' ? e.message : undefined,
      errorCode: process.env.NODE_ENV === 'development' ? e.code : undefined
    });
  } finally {
    if (client) {
      try {
        client.release();
        console.log('✅ [assignVehicleAndDriver] Database connection released');
      } catch (releaseError) {
        console.error('❌ [assignVehicleAndDriver] Error releasing connection:', releaseError);
      }
    }
    console.log('🔚 [assignVehicleAndDriver] ========== END ASSIGNMENT ==========');
  }
}

// POST /:id/assignment-queue
async function setAssignmentQueue(req, res) {
  const { id: announcementId } = req.params;
  const { nextQueue } = req.body || {};
  const { userId, name, username } = req.user;
  const userName = username 
    ? (name ? `${username} - ${name}` : username)
    : (name || 'مدیر');
  
  if (!['company', 'personal'].includes(nextQueue)) {
    return res.status(400).json({ message: 'nextQueue must be "company" or "personal"' });
  }
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    // گرفتن اطلاعات قبلی با مقاصد
    const { rows } = await client.query(
      'SELECT assignment_type, status, announcement_code FROM freight_announcements WHERE id = $1',
      [announcementId]
    );
    if (rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Announcement not found.' });
    }
    
    const { assignment_type: oldQueue, status: oldStatus, announcement_code: code } = rows[0];
    
    // گرفتن مقاصد برای نمایش در توضیحات
    const destRows = await client.query(
      'SELECT city FROM freight_destinations WHERE freight_announcement_id = $1 ORDER BY created_at ASC LIMIT 3',
      [announcementId]
    );
    const destinations = destRows.rows.map(d => d.city).join('، ');
    const destinationLabel = destinations || 'بدون مقصد';
    
  const newStatus = nextQueue === 'company' ? 'PendingCompanyAssignment' : 'PendingPersonalAssignment';
    const queueLabel = nextQueue === 'company' ? 'شرکتی' : 'شخصی';
    // تبدیل نام کاربر به فارسی
    const userLabel = userName === 'personal_transport_user' ? 'کاربر ترابری (شخصی)' : 
                     userName === 'transport_user' ? 'کاربر ترابری (شرکت)' : userName;
    const description = `بار به مقصد ${destinationLabel} توسط ${userLabel} به صف ${queueLabel} ارجاع شد`;
    
    // آپدیت وضعیت و صف
    await client.query(
      'UPDATE freight_announcements SET status = $1, assignment_type = $2, updated_at = NOW() WHERE id = $3',
      [newStatus, nextQueue, announcementId]
    );
    
    // ثبت تاریخچه
    await logFreightHistory({
    announcementId,
      userId,
      userName,
      action: 'QUEUE_CHANGED',
      oldStatus,
    newStatus,
      fieldChanges: { assignmentType: { old: oldQueue, new: nextQueue } },
      description,
      ipAddress: req.ip,
      client
    });
    
    await client.query('COMMIT');
    
    // ارسال real-time notification با داده کامل
    try {
      const realtimeService = require('../services/realtimeService');
      
      // دریافت داده کامل announcement برای ارسال در notification
      const fullAnnouncementResult = await pool.query(
        `SELECT 
           fa.*,
           d.name as assigned_driver_name,
           d.employee_id as assigned_driver_employee_id,
           v.model as assigned_vehicle_model,
           v.brand as assigned_vehicle_brand,
           v.plate_part1, v.plate_letter, v.plate_part2, v.plate_city_code
         FROM freight_announcements fa
         LEFT JOIN drivers d ON fa.assigned_driver_id = d.id
         LEFT JOIN vehicles v ON fa.assigned_vehicle_id = v.id
         WHERE fa.id = $1`,
        [announcementId]
      );
      
      const fullAnnouncement = fullAnnouncementResult.rows[0];
      if (fullAnnouncement) {
        // دریافت destinations
        const destResult = await pool.query(
          'SELECT * FROM freight_destinations WHERE freight_announcement_id = $1 ORDER BY COALESCE(sort_order, 999999) ASC, created_at ASC',
          [announcementId]
        );
        
        // آماده‌سازی داده کامل
        const notificationData = {
          id: announcementId,
          status: newStatus,
          assignmentType: nextQueue,
          announcementCode: code,
          lineType: fullAnnouncement.line_type,
          vehicleType: fullAnnouncement.vehicle_type,
          originCity: fullAnnouncement.origin_city,
          brand: fullAnnouncement.brand,
          representativeType: fullAnnouncement.representative_type,
          representativeName: fullAnnouncement.representative_name,
          cartonCount: fullAnnouncement.carton_count,
          palletCount: fullAnnouncement.pallet_count,
          loadingType: fullAnnouncement.loading_type,
          priority: fullAnnouncement.priority,
          products: fullAnnouncement.products ? (typeof fullAnnouncement.products === 'string' ? JSON.parse(fullAnnouncement.products) : fullAnnouncement.products) : [],
          platformArrivalTime: fullAnnouncement.platform_arrival_time,
          cargoValue: fullAnnouncement.cargo_value || 0,
          loadingDate: normalizeJalaliDate(fullAnnouncement.loading_date),
          deliveryDate: fullAnnouncement.delivery_date ? normalizeJalaliDate(fullAnnouncement.delivery_date) : null,
          destinations: destResult.rows.map(d => ({
            id: d.id,
            city: d.city,
            representativeName: d.representative_name,
            tonnage: d.tonnage,
            freightCost: d.freight_cost,
            unloadTime: d.unload_time,
            deliveryDate: d.delivery_date,
            representativeType: d.representative_type
          })),
          createdAt: fullAnnouncement.created_at,
          updatedAt: fullAnnouncement.updated_at
        };
        
        realtimeService.notifyAnnouncementUpdate(
          announcementId,
          'queue_changed',
          notificationData,
          userId
        );
      } else {
        // Fallback
        realtimeService.notifyAnnouncementUpdate(
          announcementId,
          'queue_changed',
          { status: newStatus, assignmentType: nextQueue },
          userId
        );
      }
    } catch (realtimeError) {
      console.error('❌ [setAssignmentQueue] Error sending realtime notification:', realtimeError);
    }
    
    return res.status(200).json({ message: 'Queue changed successfully.' });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('Queue change failed:', e);
    return res.status(500).json({ message: 'Internal server error while changing queue.' });
  } finally {
    client.release();
  }
}

async function safeDeleteByAnnouncementId(client, sql, announcementId) {
  try {
    await client.query(sql, [announcementId]);
  } catch (error) {
    if (error.code === '42P01') return;
    throw error;
  }
}

async function purgeFreightAnnouncementDependencies(client, announcementId) {
  await safeDeleteByAnnouncementId(
    client,
    'DELETE FROM freight_transactions WHERE announcement_id = $1',
    announcementId
  );
  await safeDeleteByAnnouncementId(
    client,
    'DELETE FROM dispatch_driver_opportunities WHERE freight_announcement_id = $1',
    announcementId
  );
  await safeDeleteByAnnouncementId(
    client,
    'DELETE FROM dispatch_assignments WHERE freight_announcement_id = $1',
    announcementId
  );
  await safeDeleteByAnnouncementId(
    client,
    'DELETE FROM driver_calculations WHERE announcement_id = $1',
    announcementId
  );
  await safeDeleteByAnnouncementId(
    client,
    'DELETE FROM freight_change_requests WHERE freight_announcement_id = $1',
    announcementId
  );
  await client.query(
    'DELETE FROM freight_destinations WHERE freight_announcement_id = $1',
    [announcementId]
  );
}

async function deleteFreightAnnouncement(req, res) {
  const { id } = req.params;
  const { reason } = req.body; // دلیل حذف (برای audit trail)
  const { userId, name, username } = req.user;
  const userName = name || username || 'کاربر';
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    // گرفتن اطلاعات قبل از حذف
    const { rows } = await client.query(
      'SELECT * FROM freight_announcements WHERE id = $1',
      [id]
    );
    
    if (rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Freight announcement not found.' });
    }
    
    const oldRecord = rows[0];
    const { announcement_code: code, status } = oldRecord;
    
    // ثبت تاریخچه قبل از حذف
    await logFreightHistory({
      announcementId: id,
      userId,
      userName,
      action: 'DELETED',
      oldStatus: status,
      newStatus: null,
      description: `اعلام بار #${code} توسط ${userName} حذف شد${reason ? ` - دلیل: ${reason}` : ''}`,
      ipAddress: req.ip,
      client
    });

    // ثبت در Audit Trail (اگر reason ارسال شده باشد - یعنی حذف دستی توسط admin)
    if (reason) {
      await logAdminAction(
        req,
        'delete',
        'freight_announcements',
        id,
        oldRecord,
        null,
        reason
      );
    }
    
    await purgeFreightAnnouncementDependencies(client, id);
    
    // حذف اعلام بار (تاریخچه به دلیل CASCADE خودکار حذف میشه)
    await client.query('DELETE FROM freight_announcements WHERE id = $1', [id]);
    
    await client.query('COMMIT');
    return res.status(204).send();
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Failed to delete freight announcement:', error);
    return res.status(500).json({ message: 'Internal server error while deleting freight announcement.' });
  } finally {
    client.release();
  }
}

/**
 * دریافت تاریخچه کامل یک اعلام بار
 * GET /api/freight/:id/history
 */
async function getFreightAnnouncementHistory(req, res) {
  const { id: announcementId } = req.params;
  
  try {
    // بررسی وجود اعلام بار
    const { rows: annRows } = await pool.query(
      'SELECT id, announcement_code, status FROM freight_announcements WHERE id = $1',
      [announcementId]
    );
    
    if (annRows.length === 0) {
      return res.status(404).json({ message: 'Freight announcement not found.' });
    }
    
    // دریافت تاریخچه
    const { rows: historyRows } = await pool.query(`
      SELECT 
        id,
        freight_announcement_id,
        user_id,
        user_name,
        action,
        old_status,
        new_status,
        field_changes,
        description,
        created_at
      FROM freight_announcement_history
      WHERE freight_announcement_id = $1
      ORDER BY created_at DESC
    `, [announcementId]);
    
    return res.json({
      announcementId,
      announcementCode: annRows[0].announcement_code,
      currentStatus: annRows[0].status,
      history: historyRows,
      totalEvents: historyRows.length
    });
  } catch (error) {
    console.error('Failed to get freight announcement history:', error);
    return res.status(500).json({ message: 'Internal server error while fetching history.' });
  }
}

function padJalaliYmd(raw) {
  const m = String(raw || '')
    .trim()
    .replace(/-/g, '/')
    .match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (!m) return null;
  return `${m[1]}/${String(m[2]).padStart(2, '0')}/${String(m[3]).padStart(2, '0')}`;
}

function sqlJalaliLoadingDate(alias) {
  return `REPLACE(CAST(${alias}.loading_date AS TEXT), '-', '/')`;
}

/**
 * دریافت اعلام بارهای تاریخچه شده (Finalized) با قابلیت فیلتر بر اساس تاریخ و مقصد
 * GET /api/freight-announcements/history?date=1403/10/15&loadingDate=1403/10/16&destination=تهران
 */
async function getFreightHistory(req, res) {
  try {
    await ensureFreightHelperDriverColumns(pool);
    const { date, loadingDate, destination, billOfLading, driverName, creatorName, vehicleCode, lineType, announcementCode, page = 1, limit = 50 } = req.query;
    
    // Pagination parameters
    const pageNum = parseInt(page, 10) || 1;
    const limitNum = Math.min(parseInt(limit, 10) || 50, 100); // حداکثر 100 رکورد در هر صفحه
    const offset = (pageNum - 1) * limitNum;
    
    // Get user role for filtering
    const userRole = req.user?.role || req.user?.userRole;
    const userId = req.user?.id || req.user?.userId;
    const isBranchFinance = userRole === 'finance' || userRole === 'مالی شعب';
    const skipBranchFilter = ['1', 'true', 'yes'].includes(
      String(req.query.skipBranchFilter || req.query.allBranches || '').toLowerCase()
    );
    
    // Get branch city for branch finance users
    let branchCity = null;
    if (isBranchFinance && !skipBranchFilter) {
      branchCity = req.user?.branchCity || null;
      
      // اگر branchCity در JWT نیست، از دیتابیس بگیر
      if (!branchCity && userId) {
        try {
          const userRow = await pool.query('SELECT branch_city FROM users WHERE id = $1', [userId]);
          if (userRow.rows.length > 0) {
            const user = userRow.rows[0];
            branchCity = user.branch_city;
            
            // اگر branch_city یک UUID است، از branches table نام شهر را بگیر
            if (branchCity && branchCity.match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)) {
              const branchResult = await pool.query('SELECT name FROM branches WHERE id = $1', [branchCity]);
              if (branchResult.rows.length > 0) {
                branchCity = branchResult.rows[0].name;
              }
            }
          }
        } catch (branchError) {
          console.error('❌ [getFreightHistory] Error fetching branch city:', branchError);
        }
      }
      
      if (branchCity) {
        console.log(`🏢 [getFreightHistory] Branch finance filter will be applied for city: ${branchCity}`);
      } else {
        console.warn('⚠️ [getFreightHistory] Branch finance user but no branch city found');
      }
    }
    
    const columnCheck = await pool.query(`
      SELECT column_name 
      FROM information_schema.columns 
      WHERE table_name = 'users' 
      AND column_name IN ('full_name', 'name')
    `);
    const hasFullName = columnCheck.rows.some((r) => r.column_name === 'full_name');
    const hasName = columnCheck.rows.some((r) => r.column_name === 'name');
    const nameColumn = hasFullName ? 'full_name' : hasName ? 'name' : 'username';

    let query = `
      SELECT 
        fa.*,
        fa.rejection_reason,
        fa.bill_of_lading_number,
        fa.assigned_driver_name,
        fa.carrier_name,
        u_creator.id as creator_user_id,
        COALESCE(
          NULLIF(TRIM(u_creator.${nameColumn}), ''),
          NULLIF(TRIM(creator_hist.user_name), '')
        ) as creator_full_name,
        u_creator.username as creator_username,
        COALESCE(NULLIF(TRIM(fa.assigned_driver_name), ''), NULLIF(TRIM(d.name), ''), NULLIF(TRIM(pd.name), '')) as assigned_driver_name,
        COALESCE(NULLIF(TRIM(fa.helper_driver_name), ''), NULLIF(TRIM(hd.name), '')) as helper_driver_name,
        COALESCE(NULLIF(TRIM(fa.assigned_driver_employee_id), ''), NULLIF(TRIM(d.employee_id), ''), NULLIF(TRIM(pd.driver_smart_id), '')) as assigned_driver_employee_id,
        COALESCE(NULLIF(TRIM(v.model), ''), fa.assigned_vehicle_model) as assigned_vehicle_model,
        COALESCE(NULLIF(TRIM(v.brand), ''), fa.assigned_vehicle_brand) as assigned_vehicle_brand,
        COALESCE(
          CASE WHEN v.plate_part1 IS NOT NULL
            THEN CONCAT(v.plate_part1, v.plate_letter, v.plate_part2, '-', v.plate_city_code)
            ELSE NULL
          END,
          fa.vehicle_plate
        ) as vehicle_plate,
        v.plate_part1, v.plate_letter, v.plate_part2, v.plate_city_code,
        COALESCE(fa.assignment_finalized_at, da_fin.assignment_finalized_at) as assignment_finalized_at,
        -- آخرین تخصیص موفق (شرکتی/شخصی) از تاریخچه یا ثبت نوبت
        (
          SELECT MAX(src.ts)
          FROM (
            SELECT fah.created_at AS ts
            FROM freight_announcement_history fah
            WHERE fah.freight_announcement_id = fa.id
              AND fah.action IN (
                'ASSIGNED',
                'REASSIGNED',
                'ASSIGNED_STAGE1',
                'ASSIGNED_STAGE2'
              )
            UNION ALL
            SELECT da_src.created_at AS ts
            FROM dispatch_assignments da_src
            WHERE da_src.freight_announcement_id = fa.id
              AND (da_src.is_cancelled IS NULL OR da_src.is_cancelled = FALSE)
          ) src
        ) as assigned_at
      FROM freight_announcements fa
      LEFT JOIN users u_creator ON fa.created_by_user_id = u_creator.id
      LEFT JOIN LATERAL (
        SELECT user_name
        FROM freight_announcement_history
        WHERE freight_announcement_id = fa.id AND action = 'CREATED'
        ORDER BY created_at ASC
        LIMIT 1
      ) creator_hist ON true
      LEFT JOIN drivers d ON fa.assigned_driver_id = d.id
      LEFT JOIN personal_drivers pd ON fa.assigned_driver_id = pd.id
      LEFT JOIN drivers hd ON fa.helper_driver_id = hd.id
      LEFT JOIN vehicles v ON fa.assigned_vehicle_id = v.id
      LEFT JOIN LATERAL (
        SELECT assignment_finalized_at
        FROM dispatch_assignments
        WHERE freight_announcement_id = fa.id
          AND (is_cancelled IS NULL OR is_cancelled = FALSE)
        ORDER BY assignment_finalized_at DESC NULLS LAST, created_at DESC
        LIMIT 1
      ) da_fin ON true
      WHERE fa.status IN ('Finalized', 'InTransit', 'نهایی شده', 'در حال حمل')
    `;
    const params = [];
    let paramIndex = 1;
    
    // Add branch city filter for branch finance users (unless skipBranchFilter)
    if (isBranchFinance && branchCity && !skipBranchFilter) {
      query += ` AND EXISTS (
        SELECT 1 FROM freight_destinations fd 
        WHERE fd.freight_announcement_id = fa.id 
        AND fd.city = $${paramIndex}
      )`;
      params.push(branchCity);
      paramIndex += 1;
      console.log(`🏢 [getFreightHistory] Branch finance filter applied for city: ${branchCity}`);
    }
    
    const announcementCodeRaw = String(
      announcementCode || req.query.announcement_code || req.query.code || ''
    ).trim();

    // فیلتر خط فقط وقتی جستجوی کد اعلام بار نیست تا رکورد در تب دیگر هم پیدا شود
    if (lineType && String(lineType).trim() && !announcementCodeRaw) {
      const aliases = lineTypeSqlAliases(lineType);
      if (aliases.length) {
        query += ` AND fa.line_type::text = ANY($${paramIndex}::text[])`;
        params.push(aliases);
        paramIndex += 1;
        console.log(`📦 [getFreightHistory] Filtering by lineType: ${lineType} → ${aliases.join('|')}`);
      }
    }

    if (announcementCodeRaw) {
      query += ` AND fa.announcement_code ILIKE $${paramIndex}`;
      params.push(`%${announcementCodeRaw}%`);
      paramIndex += 1;
    }
    
    // بازه dateFrom/dateTo برای خروجی اکسل: تاریخ بارگیری (نه تاریخ اعلام بار)
    const dateFromRaw = (req.query.dateFrom || req.query.date_from || '').toString().trim();
    const dateToRaw = (req.query.dateTo || req.query.date_to || '').toString().trim();
    const hasDateRange = Boolean(dateFromRaw || dateToRaw);
    const faLoadingNorm = sqlJalaliLoadingDate('fa');
    const fdLoadingNorm = sqlJalaliLoadingDate('fd');

    if (hasDateRange) {
      const fromPadded = padJalaliYmd(dateFromRaw);
      const toPadded = padJalaliYmd(dateToRaw);
      const loadingRangeClauses = [];
      let fromParamIdx = null;
      let toParamIdx = null;
      if (fromPadded) {
        fromParamIdx = paramIndex;
        loadingRangeClauses.push(`${faLoadingNorm} >= $${fromParamIdx}`);
        params.push(fromPadded);
        paramIndex += 1;
      }
      if (toPadded) {
        toParamIdx = paramIndex;
        loadingRangeClauses.push(`${faLoadingNorm} <= $${toParamIdx}`);
        params.push(toPadded);
        paramIndex += 1;
      }
      if (loadingRangeClauses.length) {
        const destParts = [];
        if (fromParamIdx != null) destParts.push(`${fdLoadingNorm} >= $${fromParamIdx}`);
        if (toParamIdx != null) destParts.push(`${fdLoadingNorm} <= $${toParamIdx}`);
        const destSql = destParts.length
          ? ` OR EXISTS (
              SELECT 1 FROM freight_destinations fd
              WHERE fd.freight_announcement_id = fa.id
                AND fd.loading_date IS NOT NULL
                AND TRIM(COALESCE(CAST(fd.loading_date AS TEXT), '')) <> ''
                AND ${destParts.join(' AND ')}
            )`
          : '';
        query += ` AND ((${loadingRangeClauses.join(' AND ')})${destSql})`;
        console.log(`📅 [getFreightHistory] loading_date range: ${fromPadded || '…'} .. ${toPadded || '…'}`);
      }
    }

    const loadingDateRaw = (loadingDate || req.query.loading_date || '').toString().trim();
    if (loadingDateRaw) {
      const loadingNorm = loadingDateRaw.replace(/-/g, '/');
      query += ` AND (
        ${faLoadingNorm} LIKE $${paramIndex}
        OR EXISTS (
          SELECT 1 FROM freight_destinations fd
          WHERE fd.freight_announcement_id = fa.id
            AND ${fdLoadingNorm} LIKE $${paramIndex}
        )
      )`;
      params.push(`%${loadingNorm}%`);
      paramIndex += 1;
      console.log(`📅 [getFreightHistory] Filtering by loadingDate: ${loadingNorm}`);
    }

    if (date && date.trim() !== '') {
      const normalizedDate = date.trim().replace(/\//g, '-');
      const dateMatch = normalizedDate.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
      if (dateMatch) {
        const [, jy, jm, jd] = dateMatch.map(Number);
        const jalaliDateStr = `${jy}-${String(jm).padStart(2, '0')}-${String(jd).padStart(2, '0')}`;
        const dayStart = parseJalaliDateString(jalaliDateStr.replace(/-/g, '/'));
        if (dayStart) {
          const dayEnd = new Date(dayStart);
          dayEnd.setDate(dayEnd.getDate() + 1);
          console.log(`📅 [getFreightHistory] Filtering by announcement date (created_at): ${date}`);
          query += ` AND fa.created_at >= $${paramIndex} AND fa.created_at < $${paramIndex + 1}`;
          params.push(dayStart, dayEnd);
          paramIndex += 2;
        }
      } else {
        console.log(`⚠️ [getFreightHistory] Invalid date format: ${date}. Expected: 1404-05-01 or 1404/05/01`);
      }
    } else if (!hasDateRange && !loadingDateRaw) {
      console.log(`📅 [getFreightHistory] No date filter - showing all Finalized announcements`);
    }
    
    // فیلتر بر اساس شماره بارنامه (در query)
    if (billOfLading && billOfLading.trim()) {
      query += ` AND fa.bill_of_lading_number ILIKE $${paramIndex}`;
      params.push(`%${billOfLading.trim()}%`);
      paramIndex += 1;
    }
    
    // فیلتر بر اساس نام راننده (در query)
    if (driverName && driverName.trim()) {
      query += ` AND (COALESCE(fa.assigned_driver_name, d.name, pd.name) ILIKE $${paramIndex})`;
      params.push(`%${driverName.trim()}%`);
      paramIndex += 1;
    }

    // فیلتر بر اساس کارمند اعلام‌کننده
    if (creatorName && creatorName.trim()) {
      const creatorPattern = `%${creatorName.trim()}%`;
      query += ` AND (
        COALESCE(
          NULLIF(TRIM(u_creator.${nameColumn}), ''),
          NULLIF(TRIM(creator_hist.user_name), '')
        ) ILIKE $${paramIndex}
        OR u_creator.username ILIKE $${paramIndex}
      )`;
      params.push(creatorPattern);
      paramIndex += 1;
    }

    const vehicleCodeRaw = String(vehicleCode || req.query.vehicle_code || '').trim();
    if (vehicleCodeRaw) {
      query += ` AND (
        COALESCE(v.vehicle_code, '') ILIKE $${paramIndex}
        OR COALESCE(v.serial_number, '') ILIKE $${paramIndex}
      )`;
      params.push(`%${vehicleCodeRaw}%`);
      paramIndex += 1;
    }
    
    // Count total records for pagination (before LIMIT/OFFSET)
    // برای فیلتر destination، باید از subquery استفاده کنیم
    // توجه: نباید به اولین FROM داخل subquery (مثل assigned_at) بچسبد
    let countQuery = query.replace(
      /SELECT[\s\S]*?FROM\s+freight_announcements\s+fa\b/i,
      'SELECT COUNT(DISTINCT fa.id) as total FROM freight_announcements fa'
    );
    const countParams = [...params];
    let countParamIndex = paramIndex;
    if (destination && destination.trim()) {
      // اگر فیلتر destination داریم، باید در count query هم لحاظ شود
      countQuery += ` AND EXISTS (
        SELECT 1 FROM freight_destinations fd 
        WHERE fd.freight_announcement_id = fa.id 
        AND fd.city ILIKE $${countParamIndex}
      )`;
      countParams.push(`%${destination.trim()}%`);
      countParamIndex += 1;
    }
    const countResult = await pool.query(countQuery, countParams);
    const totalCount = parseInt(countResult.rows[0].total, 10);
    
    // فیلتر destination در query اصلی (با EXISTS)
    if (destination && destination.trim()) {
      query += ` AND EXISTS (
        SELECT 1 FROM freight_destinations fd 
        WHERE fd.freight_announcement_id = fa.id 
        AND fd.city ILIKE $${paramIndex}
      )`;
      params.push(`%${destination.trim()}%`);
      paramIndex += 1;
    }
    
    query += ' ORDER BY fa.loading_date DESC, fa.created_at DESC';
    query += ` LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`;
    params.push(limitNum, offset);
    
    console.log(`🔍 [getFreightHistory] Query:`, query);
    console.log(`🔍 [getFreightHistory] Params:`, params);
    console.log(`📊 [getFreightHistory] Pagination: page=${pageNum}, limit=${limitNum}, offset=${offset}, total=${totalCount}`);
    
    const { rows } = await pool.query(query, params);
    
    console.log(`📊 [getFreightHistory] Found ${rows.length} Finalized/InTransit announcements (page ${pageNum})`);
    
    // Fetch destinations for each announcement and convert dates
    const filteredRows = [];
    for (let announcement of rows) {
      // جستجوی مقصد فقط اعلام‌بار را فیلتر می‌کند؛ همه تخلیه‌های همان ردیف باید دیده شوند
      const allDestRows = await pool.query(
        `SELECT * FROM freight_destinations
         WHERE freight_announcement_id = $1
         ORDER BY COALESCE(sort_order, 999999) ASC, created_at ASC`,
        [announcement.id]
      );
      announcement.destinations = allDestRows.rows;
      
      // تبدیل فرمت تاریخ از 1404-08-14 به 1404/08/14 (اگر لازم باشد)
      if (announcement.loading_date) {
        const before = announcement.loading_date;
        announcement.loading_date = normalizeJalaliDate(announcement.loading_date);
        if (before !== announcement.loading_date) {
          console.log(`📅 [getFreightHistory] ID ${announcement.id}: "${before}" → "${announcement.loading_date}"`);
        }
      }
      
      filteredRows.push(announcement);
    }
    
    console.log(`✅ [getFreightHistory] Returning ${filteredRows.length} filtered announcements`);
    
    // Return paginated response
    res.json({
      data: filteredRows,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total: totalCount,
        totalPages: Math.ceil(totalCount / limitNum)
      }
    });
  } catch (error) {
    console.error('❌ [getFreightHistory] Failed to get freight history:', error);
    res.status(500).json({ message: 'Internal server error while fetching freight history.' });
  }
}

/**
 * اتمام تخصیص - تقسیم اعلام بارها بر اساس تخصیص
 * POST /api/freight-announcements/finalize-assignments
 * Body: { announcementIds: string[], lineType: string }
 * 
 * منطق:
 * - اعلام بارهایی که تخصیص دارند (assigned_vehicle_id و assigned_driver_id) → Finalized
 * - اعلام بارهایی که تخصیص ندارند → Leftover (بار مانده) و ارجاع به کارمند سازنده
 */
async function finalizeAssignments(req, res) {
  const { announcementIds, lineType } = req.body;
  const { userId, name, username } = req.user;
  
  if (!Array.isArray(announcementIds) || announcementIds.length === 0) {
    return res.status(400).json({ message: 'announcementIds array is required.' });
  }
  
  if (!lineType) {
    return res.status(400).json({ message: 'lineType is required.' });
  }
  
  // ساخت userName به فرمت "username - name - role"
  // ابتدا باید name رو از دیتابیس بخونیم چون در JWT token نیست
  const currentUserId = req.user?.userId || req.user?.id;
  let userFullName = '';
  if (currentUserId) {
    try {
      const userCheck = await pool.query(`
        SELECT column_name 
        FROM information_schema.columns 
        WHERE table_name = 'users' 
        AND column_name IN ('full_name', 'name')
      `);
      const hasFullName = userCheck.rows.some(r => r.column_name === 'full_name');
      const hasName = userCheck.rows.some(r => r.column_name === 'name');
      const nameColumn = hasFullName ? 'full_name' : (hasName ? 'name' : 'username');
      
      const userRow = await pool.query(`SELECT ${nameColumn} as display_name, role FROM users WHERE id = $1`, [currentUserId]);
      if (userRow.rows.length > 0) {
        userFullName = userRow.rows[0].display_name || '';
      }
    } catch (e) {
      console.error('Failed to fetch user name:', e);
    }
  }
  
  const userName = (() => {
    const userUsername = req.user?.username || '';
    const userName = userFullName;
    const role = req.user?.role || '';
    
    // نقش‌های فارسی
    const roleLabels = {
      'transport_user': 'کاربر ترابری (شرکت)',
      'personal_transport_user': 'کاربر ترابری (شخصی)',
      'planner': 'کارمند برنامه‌ریزی',
      'planner_manager': 'مدیر برنامه‌ریزی',
      'transport_finance': 'مالی ترابری',
      'finance': 'مالی شعب',
      'central_finance': 'مالی ستاد',
      'admin': 'مدیر سیستم',
      'system': 'سیستم'
    };
    const roleLabel = roleLabels[role] || role || '';
    
    if (userUsername && userName && roleLabel) {
      return `${userUsername} - ${userName} - ${roleLabel}`;
    } else if (userUsername && userName) {
      return `${userUsername} - ${userName}`;
    } else if (userUsername) {
      return userUsername;
    } else if (userName) {
      return userName;
    }
    return 'کاربر';
  })();
  
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    // بررسی و اضافه کردن ستون assignment_finalized_at به freight_announcements اگر وجود ندارد
    try {
      await client.query(`
        ALTER TABLE freight_announcements 
        ADD COLUMN IF NOT EXISTS assignment_finalized_at TIMESTAMPTZ
      `);
      await client.query(`
        ALTER TABLE freight_announcements 
        ADD COLUMN IF NOT EXISTS awaiting_bill_of_lading_at TIMESTAMPTZ
      `);
      console.log('✅ [finalizeAssignments] Finalize columns exist or were added on freight_announcements');
    } catch (alterError) {
      console.warn('⚠️ [finalizeAssignments] Could not ensure finalize columns exist:', alterError.message);
    }
    
    const finalizedIds = [];
    const leftoverIds = [];
    const creatorMap = {}; // Map announcementId to creatorUserId
    
    // بررسی هر اعلام بار
    const missingBillOfLadingIds = []; // لیست اعلام بارهایی که شماره بارنامه ندارند (فقط personal)
    
    for (const annId of announcementIds) {
      const annResult = await client.query(
        `SELECT id, announcement_code, assigned_vehicle_id, assigned_driver_id, line_type, status,
                assignment_type, bill_of_lading_number, tariff_freight_cost
         FROM freight_announcements WHERE id = $1`,
        [annId]
      );
      
      if (annResult.rows.length === 0) {
        console.log(`⚠️ [finalizeAssignments] Announcement ${annId} not found`);
        continue;
      }
      
      const ann = annResult.rows[0];
      
      console.log(`🔍 [finalizeAssignments] Processing announcement ${annId}:`, {
        announcement_code: ann.announcement_code || 'N/A',
        assignment_type: ann.assignment_type,
        assigned_vehicle_id: ann.assigned_vehicle_id,
        assigned_driver_id: ann.assigned_driver_id,
        line_type: ann.line_type,
        bill_of_lading_number: ann.bill_of_lading_number,
        status: ann.status
      });
      
      // تشخیص assignment_type اگر null باشد
      // اولویت: 1) assigned_vehicle_id در vehicles (company) یا personal_vehicles (personal)
      //         2) assigned_driver_id در drivers (company) یا personal_drivers (personal)
      //         3) line_type (IceCream -> company, دیگران -> personal)
      let assignmentType = ann.assignment_type;
      if (!assignmentType) {
        // اولویت 1: از vehicle_id تشخیص بده
        if (ann.assigned_vehicle_id) {
          // ابتدا بررسی کن که آیا در vehicles (شرکتی) است
          const companyVehicleCheck = await client.query('SELECT id FROM vehicles WHERE id = $1', [ann.assigned_vehicle_id]);
          if (companyVehicleCheck.rowCount > 0) {
            assignmentType = 'company';
            console.log(`✅ [finalizeAssignments] Detected assignment_type=company for ${annId} (vehicle found in vehicles table)`);
          } else {
            // اگر در vehicles نیست، بررسی کن که آیا در personal_vehicles است
            const personalVehicleCheck = await client.query('SELECT id FROM personal_vehicles WHERE id = $1', [ann.assigned_vehicle_id]);
            if (personalVehicleCheck.rowCount > 0) {
              assignmentType = 'personal';
              console.log(`✅ [finalizeAssignments] Detected assignment_type=personal for ${annId} (vehicle found in personal_vehicles table)`);
            }
          }
        }
        
        // اولویت 2: اگر هنوز تشخیص داده نشد، از driver_id استفاده کن
        if (!assignmentType && ann.assigned_driver_id) {
          // ابتدا بررسی کن که آیا در drivers (شرکتی) است
          const companyDriverCheck = await client.query('SELECT id FROM drivers WHERE id = $1', [ann.assigned_driver_id]);
          if (companyDriverCheck.rowCount > 0) {
            assignmentType = 'company';
            console.log(`✅ [finalizeAssignments] Detected assignment_type=company for ${annId} (driver found in drivers table)`);
          } else {
            // اگر در drivers نیست، بررسی کن که آیا در personal_drivers است
            const personalDriverCheck = await client.query('SELECT id FROM personal_drivers WHERE id = $1', [ann.assigned_driver_id]);
            if (personalDriverCheck.rowCount > 0) {
              assignmentType = 'personal';
              console.log(`✅ [finalizeAssignments] Detected assignment_type=personal for ${annId} (driver found in personal_drivers table)`);
            }
          }
        }
        
        // اولویت 3: اگر هنوز تشخیص داده نشد، از line_type استفاده کن
        if (!assignmentType) {
          const iceCreamMatches = ['IceCream', 'بستنی'];
          if (iceCreamMatches.includes(ann.line_type)) {
            assignmentType = 'company';
            console.log(`⚠️ [finalizeAssignments] Detected assignment_type=company for ${annId} (inferred from line_type=${ann.line_type})`);
          } else {
            // برای Dairy و Ambient، معمولاً personal است
            assignmentType = 'personal';
            console.log(`⚠️ [finalizeAssignments] Detected assignment_type=personal for ${annId} (inferred from line_type=${ann.line_type})`);
          }
        }
      }
      
      console.log(`✅ [finalizeAssignments] Final assignment_type for ${annId}: ${assignmentType}`);
      
      // بررسی تخصیص
      const hasAssignment = ann.assigned_vehicle_id && ann.assigned_driver_id;

      // فقط وقتی تخصیص شخصی کامل وجود دارد، نبود بارنامه باید آن را به «در انتظار بارنامه» ببرد.
      // اگر اصلاً تخصیص انجام نشده باشد باید طبق روال قدیم به برنامه‌ریزی برگردد.
      if (hasAssignment && assignmentType === 'personal') {
        const billOfLadingNumber = ann.bill_of_lading_number;
        const missingBol = !billOfLadingNumber || String(billOfLadingNumber).trim() === '';
        const missingTariff =
          ann.tariff_freight_cost == null || Number(ann.tariff_freight_cost) <= 0;
        if (missingBol || missingTariff) {
          console.log(
            `⚠️ [finalizeAssignments] Personal assignment ${annId} (${ann.announcement_code || 'N/A'}) missing pending fields (BOL=${missingBol}, tariff=${missingTariff}) - SKIPPING finalization`
          );
          console.log(`   Vehicle ID: ${ann.assigned_vehicle_id}, Driver ID: ${ann.assigned_driver_id}, Line Type: ${ann.line_type}`);
          missingBillOfLadingIds.push(annId);
          try {
            await client.query(`
              ALTER TABLE freight_announcements 
              ADD COLUMN IF NOT EXISTS awaiting_bill_of_lading_at TIMESTAMPTZ
            `);
            await client.query(
              `UPDATE freight_announcements 
               SET awaiting_bill_of_lading_at = NOW(), updated_at = NOW() 
               WHERE id = $1`,
              [annId]
            );
          } catch (awaitingErr) {
            console.warn(`⚠️ [finalizeAssignments] Could not set awaiting_bill_of_lading_at for ${annId}:`, awaitingErr.message);
          }
          continue; // این اعلام بار را finalize نکن
        } else {
          console.log(
            `✅ [finalizeAssignments] Personal assignment ${annId} (${ann.announcement_code || 'N/A'}) has bill_of_lading_number and tariff_freight_cost`
          );
        }
      } else if (assignmentType === 'company') {
        console.log(`✅ [finalizeAssignments] Company assignment ${annId} (${ann.announcement_code || 'N/A'}) - no bill of lading check needed`);
      } else {
        console.log(`⚠️ [finalizeAssignments] Unknown assignment_type for ${annId} (${ann.announcement_code || 'N/A'}): ${assignmentType} - treating as company`);
        assignmentType = 'company'; // اگر assignment_type نامشخص است، به عنوان company در نظر بگیر
      }
      // برای خودروهای شرکتی نیازی به بررسی شماره بارنامه نیست - باید finalize شوند
      
      // تبدیل lineType انگلیسی به فارسی برای مقایسه
      const lineTypeMap = {
        'IceCream': 'بستنی',
        'Dairy': 'پاستوریزه',
        'Ambient': 'لبنیات-فروتلند'
      };
      const persianLineType = lineTypeMap[lineType] || lineType;
      
      // بررسی اینکه آیا اعلام بار مربوط به lineType مورد نظر است
      // بررسی هم به صورت فارسی و هم انگلیسی برای سازگاری
      if (ann.line_type !== persianLineType && ann.line_type !== lineType) {
        console.log(`⚠️ [finalizeAssignments] Line type mismatch: ${ann.line_type} !== ${lineType} (persian: ${persianLineType}) for ${annId}`);
        continue;
      }
      
      console.log(`✅ [finalizeAssignments] Line type match: ${ann.line_type} === ${lineType} (persian: ${persianLineType})`);
      
      console.log(`🔍 [finalizeAssignments] Processing ${annId}: hasAssignment=${hasAssignment}, status=${ann.status}, line_type=${ann.line_type}`);
      
      if (hasAssignment) {
        // تخصیص دارد → status را به Finalized تغییر می‌دهیم
        // این باعث می‌شود که از کارتابل برنامه‌ریزی خارج شود و به تاریخچه برود
        const oldStatus = ann.status || 'Assigned';
        const newStatus = 'Finalized';
        
        // آپدیت status اعلام بار (فقط اگر قبلاً Finalized نبود)
        // همچنین assignment_finalized_at را set می‌کنیم تا در frontend فیلتر شود
        // ابتدا بررسی می‌کنیم که آیا ستون assignment_finalized_at وجود دارد یا نه
        try {
          if (oldStatus !== 'Finalized' && oldStatus !== 'finalized') {
            // تلاش برای آپدیت با assignment_finalized_at
            try {
              await client.query(
                `UPDATE freight_announcements 
                 SET status = $1, assignment_finalized_at = NOW(), awaiting_bill_of_lading_at = NULL, updated_at = NOW() 
                 WHERE id = $2`,
                [newStatus, annId]
              );
              console.log(`✅ [finalizeAssignments] Updated freight_announcements for ${annId}: status=${newStatus}, assignment_finalized_at=NOW()`);
            } catch (colError) {
              // اگر ستون وجود ندارد، فقط status را آپدیت کن
              if (colError.code === '42703') { // column does not exist
                console.log(`⚠️ [finalizeAssignments] Column assignment_finalized_at does not exist, adding it...`);
                await client.query(
                  `ALTER TABLE freight_announcements ADD COLUMN IF NOT EXISTS assignment_finalized_at TIMESTAMPTZ`
                );
                // دوباره تلاش کن
                await client.query(
                  `UPDATE freight_announcements 
                   SET status = $1, assignment_finalized_at = NOW(), awaiting_bill_of_lading_at = NULL, updated_at = NOW() 
                   WHERE id = $2`,
                  [newStatus, annId]
                );
                console.log(`✅ [finalizeAssignments] Updated freight_announcements for ${annId}: status=${newStatus}, assignment_finalized_at=NOW()`);
              } else {
                throw colError;
              }
            }
          } else {
            // اگر status قبلاً Finalized بود، فقط assignment_finalized_at را set می‌کنیم
            try {
              await client.query(
                `UPDATE freight_announcements 
                 SET assignment_finalized_at = NOW(), updated_at = NOW() 
                 WHERE id = $1 AND assignment_finalized_at IS NULL`,
                [annId]
              );
              console.log(`✅ [finalizeAssignments] Updated assignment_finalized_at for already finalized ${annId}`);
            } catch (colError) {
              // اگر ستون وجود ندارد، آن را اضافه کن
              if (colError.code === '42703') { // column does not exist
                console.log(`⚠️ [finalizeAssignments] Column assignment_finalized_at does not exist, adding it...`);
                await client.query(
                  `ALTER TABLE freight_announcements ADD COLUMN IF NOT EXISTS assignment_finalized_at TIMESTAMPTZ`
                );
                // دوباره تلاش کن
                await client.query(
                  `UPDATE freight_announcements 
                   SET assignment_finalized_at = NOW(), updated_at = NOW() 
                   WHERE id = $1 AND assignment_finalized_at IS NULL`,
                  [annId]
                );
                console.log(`✅ [finalizeAssignments] Updated assignment_finalized_at for already finalized ${annId}`);
              } else {
                throw colError;
              }
            }
          }
        } catch (updateError) {
          console.error(`❌ [finalizeAssignments] Error updating freight_announcements for ${annId}:`, updateError);
          throw updateError;
        }
        
        // آپدیت dispatch_assignments برای ثبت زمان نهایی‌سازی
        // این مهم است که assignment_finalized_at set شود تا در frontend فیلتر شود
        // ابتدا بررسی می‌کنیم که آیا dispatch_assignments برای این اعلام بار وجود دارد یا نه
        const checkDispatch = await client.query(
          `SELECT id FROM dispatch_assignments 
           WHERE freight_announcement_id = $1 
           AND (is_cancelled IS NULL OR is_cancelled = FALSE)
           LIMIT 1`,
          [annId]
        );
        
        if (checkDispatch.rowCount > 0) {
          // اگر dispatch_assignments وجود دارد، فقط assignment_finalized_at را set می‌کنیم
          const updateResult = await client.query(
            `UPDATE dispatch_assignments 
             SET assignment_finalized_at = NOW() 
             WHERE freight_announcement_id = $1 
             AND (assignment_finalized_at IS NULL OR is_cancelled = FALSE)
             RETURNING id`,
            [annId]
          );
          console.log(`✅ [finalizeAssignments] Assignment finalized for ${annId}, status: ${oldStatus} -> ${newStatus}, assignment_finalized_at updated: ${updateResult.rowCount > 0}`);
        } else {
          // اگر dispatch_assignments وجود ندارد، یک رکورد جدید ایجاد می‌کنیم
          // این برای تخصیص‌های شخصی که ممکن است dispatch_assignments نداشته باشند
          // stage باید 'stage1' یا 'stage2' باشد - برای تخصیص شخصی از 'stage2' استفاده می‌کنیم
          // برای تخصیص‌های شخصی، vehicle_id و driver_id ممکن است به جداول personal_vehicles و personal_drivers اشاره کنند
          // پس باید آنها را null بگذاریم یا بررسی کنیم که آیا در جداول company وجود دارند یا نه
          let vehicleIdForDispatch = null;
          let driverIdForDispatch = null;
          
          // بررسی اینکه آیا vehicle_id در جدول vehicles وجود دارد
          if (ann.assigned_vehicle_id) {
            const vehicleCheck = await client.query(
              'SELECT id FROM vehicles WHERE id = $1',
              [ann.assigned_vehicle_id]
            );
            if (vehicleCheck.rowCount > 0) {
              vehicleIdForDispatch = ann.assigned_vehicle_id;
            }
          }
          
          // بررسی اینکه آیا driver_id در جدول drivers وجود دارد
          if (ann.assigned_driver_id) {
            const driverCheck = await client.query(
              'SELECT id FROM drivers WHERE id = $1',
              [ann.assigned_driver_id]
            );
            if (driverCheck.rowCount > 0) {
              driverIdForDispatch = ann.assigned_driver_id;
            }
          }
          
          const insertResult = await client.query(
            `INSERT INTO dispatch_assignments 
             (freight_announcement_id, vehicle_id, driver_id, stage, assignment_finalized_at, created_at)
             VALUES ($1, $2, $3, $4, NOW(), NOW())
             RETURNING id`,
            [annId, vehicleIdForDispatch, driverIdForDispatch, 'stage2']
          );
          console.log(`✅ [finalizeAssignments] Assignment finalized for ${annId}, status: ${oldStatus} -> ${newStatus}, dispatch_assignments created: ${insertResult.rowCount > 0}, vehicle_id: ${vehicleIdForDispatch}, driver_id: ${driverIdForDispatch}`);
        }
        
        finalizedIds.push(annId);
        
        // ثبت تاریخچه
        await logFreightHistory({
          announcementId: annId,
          userId: currentUserId,
          userName: userName,
          action: 'ASSIGNMENT_FINALIZED',
          oldStatus: oldStatus,
          newStatus: newStatus,
          description: `تخصیص نهایی شد - بار به تاریخچه منتقل شد و از کارتابل برنامه‌ریزی خارج شد`,
          ipAddress: req.ip,
          client: client
        });
      } else {
        // تخصیص ندارد → باید کارمند سازنده را پیدا کنیم
        const historyRows = await client.query(
          `SELECT user_id, user_name 
           FROM freight_announcement_history 
           WHERE freight_announcement_id = $1 AND action = 'CREATED' 
           ORDER BY created_at ASC 
           LIMIT 1`,
          [annId]
        );
        
        let creatorUserId = null;
        let creatorUserName = 'کاربر نامشخص';
        
        if (historyRows.rows.length > 0) {
          creatorUserId = historyRows.rows[0].user_id;
          creatorUserName = historyRows.rows[0].user_name || creatorUserName;
        }
        
        // تغییر وضعیت به Leftover
        const updateResult = await client.query(
          'UPDATE freight_announcements SET status = $1, assignment_type = NULL, assigned_driver_id = NULL, assigned_vehicle_id = NULL, updated_at = NOW() WHERE id = $2 RETURNING id, status',
          ['Leftover', annId]
        );
        
        console.log(`✅ [finalizeAssignments] Set as Leftover ${annId}:`, updateResult.rows[0]);
        leftoverIds.push(annId);
        creatorMap[annId] = { userId: creatorUserId, userName: creatorUserName };
        
        // ثبت تاریخچه
        await logFreightHistory({
          announcementId: annId,
          userId: currentUserId,
          userName: userName,
          action: 'RETURNED_TO_PLANNER',
          oldStatus: ann.status || 'PendingCompanyAssignment',
          newStatus: 'Leftover',
          description: `اعلام بار به عنوان بار مانده به کارمند برنامه‌ریزی (${creatorUserName}) برگردانده شد (تخصیص انجام نشده)`,
          ipAddress: req.ip,
          client: client
        });
      }
    }
    
    console.log(`📊 [finalizeAssignments] Summary: finalized=${finalizedIds.length}, leftover=${leftoverIds.length}, missingBillOfLading=${missingBillOfLadingIds.length}`);
    
    // COMMIT کردن تغییرات (حتی اگر برخی اعلام بارها finalize نشدند)
    await client.query('COMMIT');
    
    // اگر اعلام بارهایی با شماره بارنامه خالی وجود دارند، notification ارسال کن و خطا برگردان
    if (missingBillOfLadingIds.length > 0) {
      // ارسال notification برای اعلام بارهایی که شماره بارنامه ندارند
      try {
        const realtimeService = require('../services/realtimeService');
        missingBillOfLadingIds.forEach(annId => {
          console.log(`📢 [finalizeAssignments] Sending missing bill of lading notification for ${annId}`);
          realtimeService.notifyAnnouncementUpdate(
            annId,
            'finalize_error',
            { 
              status: 'Assigned', // وضعیت را تغییر نمی‌دهیم
              lineType,
              error: 'missing_bill_of_lading',
              awaitingBillOfLadingAt: new Date().toISOString(),
              message: `تعداد ${missingBillOfLadingIds.length} اعلام بار بدون شماره بارنامه یا کرایه تعرفه است. لطفاً هر دو را ثبت کنید.`
            },
            currentUserId
          );
        });
      } catch (notifError) {
        console.error('❌ [finalizeAssignments] Error sending notification:', notifError);
      }
      
      // اگر برخی finalize شدند و برخی نه، پیام مناسب برگردان
      if (finalizedIds.length > 0) {
        return res.status(200).json({
          success: true,
          partial: true,
          message: `${finalizedIds.length} اعلام بار نهایی شد. ${missingBillOfLadingIds.length} اعلام بار شخصی بدون بارنامه یا کرایه تعرفه به «در انتظار بارنامه» منتقل شد.`,
          finalizedCount: finalizedIds.length,
          finalizedIds: finalizedIds,
          missingBillOfLadingCount: missingBillOfLadingIds.length,
          missingBillOfLadingIds: missingBillOfLadingIds
        });
      } else {
        // اگر هیچ کدام finalize نشدند
        return res.status(400).json({ 
          message: `تعداد ${missingBillOfLadingIds.length} اعلام بار بدون شماره بارنامه یا کرایه تعرفه است. لطفاً هر دو را ثبت کنید.`,
          missingBillOfLadingCount: missingBillOfLadingIds.length,
          missingBillOfLadingIds: missingBillOfLadingIds
        });
      }
    }
    
    // ارسال real-time notification برای هر اعلام بار finalized شده (بعد از COMMIT)
    try {
      const realtimeService = require('../services/realtimeService');
      finalizedIds.forEach(annId => {
        console.log(`📢 [finalizeAssignments] Sending finalized notification for ${annId}`);
        realtimeService.notifyAnnouncementUpdate(
          annId,
          'finalized',
          { 
            status: 'Finalized', 
            lineType,
            assignmentFinalizedAt: new Date().toISOString() // اضافه کردن assignmentFinalizedAt
          },
          currentUserId
        );
      });
      // همچنین برای leftover ها هم notification بفرست
      leftoverIds.forEach(annId => {
        console.log(`📢 [finalizeAssignments] Sending leftover notification for ${annId}`);
        realtimeService.notifyAnnouncementUpdate(
          annId,
          'leftover',
          { status: 'Leftover', lineType },
          currentUserId
        );
      });
    } catch (realtimeError) {
      console.error('❌ [finalizeAssignments] Error sending realtime notifications:', realtimeError);
      // خطا را ignore می‌کنیم تا finalize موفق باشد
    }
    
    return res.status(200).json({
      message: 'اتمام تخصیص با موفقیت انجام شد',
      finalized: finalizedIds.length,
      leftover: leftoverIds.length,
      finalizedIds,
      leftoverIds,
      creators: creatorMap
    });
    
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Failed to finalize assignments:', error);
    res.status(500).json({ message: 'Internal server error while finalizing assignments.' });
  } finally {
    client.release();
  }
}

/**
 * GET /statistics - Get transport performance statistics
 * Query params: year, month, day, lineType, timeRange (day/month/year)
 */
async function getTransportStatistics(req, res) {
  try {
    const { year, month, day, lineType, timeRange = 'day' } = req.query;
    
    console.log('📊 [TransportStatistics] Request:', { year, month, day, lineType, timeRange });
    
    // منطق فیلتر تاریخ:
    // - اگر timeRange = 'day' و year و month داده شده: آمار روزانه یک ماه خاص (تاریخچه)
    // - اگر timeRange = 'day' و هیچ فیلتر تاریخی داده نشده: آمار روزانه زنده (امروز)
    // - اگر timeRange = 'month' یا 'year': آمار ماهانه/سالانه (تاریخچه)
    
    let dateFilter = '';
    let dateParams = [];
    let isDailyHistorical = false; // آیا آمار روزانه برای تاریخچه است (نه زنده)
    
    // برای آمار روزانه (timeRange = 'day'):
    if (timeRange === 'day' && year && month) {
      // آمار روزانه برای یک ماه خاص (تاریخچه)
      isDailyHistorical = true;
      if (day) {
        // روز خاص: فیلتر بر اساس YYYY-MM-DD یا YYYY/MM/DD
        const jalaliDate1 = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const jalaliDate2 = `${year}/${String(month).padStart(2, '0')}/${String(day).padStart(2, '0')}`;
        dateFilter = "WHERE (CAST(fa.loading_date AS TEXT) = $1 OR CAST(fa.loading_date AS TEXT) = $2)";
        dateParams = [jalaliDate1, jalaliDate2];
        console.log(`📊 [TransportStatistics] Date filter: Daily historical - Specific day (${jalaliDate1} or ${jalaliDate2})`);
      } else {
        // ماه خاص: فیلتر بر اساس YYYY-MM یا YYYY/MM (برای آمار روزانه یک ماه)
        const jalaliMonth1 = `${year}-${String(month).padStart(2, '0')}`;
        const jalaliMonth2 = `${year}/${String(month).padStart(2, '0')}`;
        dateFilter = "WHERE (CAST(fa.loading_date AS TEXT) LIKE $1 OR CAST(fa.loading_date AS TEXT) LIKE $2)";
        dateParams = [`${jalaliMonth1}-%`, `${jalaliMonth2}/%`];
        console.log(`📊 [TransportStatistics] Date filter: Daily historical - Specific month (${jalaliMonth1} or ${jalaliMonth2})`);
      }
    } else if (timeRange !== 'day') {
      // برای آمار ماهانه/سالانه
      // اگر timeRange = 'month' است، day را نادیده بگیر (فقط year و month مهم است)
      // اگر timeRange = 'year' است، month و day را نادیده بگیر (فقط year مهم است)
      if (timeRange === 'month') {
        // برای آمار ماهانه: فقط year و month را در نظر بگیر، day را نادیده بگیر
        if (year && month) {
          // ماه خاص: فیلتر بر اساس YYYY-MM یا YYYY/MM
          const jalaliMonth1 = `${year}-${String(month).padStart(2, '0')}`;
          const jalaliMonth2 = `${year}/${String(month).padStart(2, '0')}`;
          dateFilter = "WHERE (CAST(fa.loading_date AS TEXT) LIKE $1 OR CAST(fa.loading_date AS TEXT) LIKE $2)";
          dateParams = [`${jalaliMonth1}-%`, `${jalaliMonth2}/%`];
          console.log(`📊 [TransportStatistics] Date filter: Specific month (${jalaliMonth1} or ${jalaliMonth2}) - ignoring day parameter`);
        } else if (year) {
          // فقط year داده شده: همه ماه‌های سال
          dateFilter = "WHERE (CAST(fa.loading_date AS TEXT) LIKE $1 OR CAST(fa.loading_date AS TEXT) LIKE $2)";
          dateParams = [`${year}-%`, `${year}/%`];
          console.log(`📊 [TransportStatistics] Date filter: All months of year ${year}`);
        }
      } else if (timeRange === 'year') {
        // برای آمار سالانه: فقط year را در نظر بگیر، month و day را نادیده بگیر
        if (year) {
          // سال خاص: فیلتر بر اساس YYYY
          dateFilter = "WHERE (CAST(fa.loading_date AS TEXT) LIKE $1 OR CAST(fa.loading_date AS TEXT) LIKE $2)";
          dateParams = [`${year}-%`, `${year}/%`];
          console.log(`📊 [TransportStatistics] Date filter: All months of year ${year} - ignoring month and day parameters`);
        }
      } else {
        // برای سایر timeRange ها (اگر در آینده اضافه شوند): منطق قدیمی
        if (year && month && day) {
          // روز خاص: فیلتر بر اساس YYYY-MM-DD یا YYYY/MM/DD (فرمت شمسی)
          const jalaliDate1 = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          const jalaliDate2 = `${year}/${String(month).padStart(2, '0')}/${String(day).padStart(2, '0')}`;
          dateFilter = "WHERE (CAST(fa.loading_date AS TEXT) = $1 OR CAST(fa.loading_date AS TEXT) = $2)";
          dateParams = [jalaliDate1, jalaliDate2];
          console.log(`📊 [TransportStatistics] Date filter: Specific day (${jalaliDate1} or ${jalaliDate2})`);
        } else if (year && month) {
          // ماه خاص: فیلتر بر اساس YYYY-MM یا YYYY/MM
          const jalaliMonth1 = `${year}-${String(month).padStart(2, '0')}`;
          const jalaliMonth2 = `${year}/${String(month).padStart(2, '0')}`;
          dateFilter = "WHERE (CAST(fa.loading_date AS TEXT) LIKE $1 OR CAST(fa.loading_date AS TEXT) LIKE $2)";
          dateParams = [`${jalaliMonth1}-%`, `${jalaliMonth2}/%`];
          console.log(`📊 [TransportStatistics] Date filter: Specific month (${jalaliMonth1} or ${jalaliMonth2})`);
        } else if (year) {
          // سال خاص: فیلتر بر اساس YYYY
          dateFilter = "WHERE (CAST(fa.loading_date AS TEXT) LIKE $1 OR CAST(fa.loading_date AS TEXT) LIKE $2)";
          dateParams = [`${year}-%`, `${year}/%`];
          console.log(`📊 [TransportStatistics] Date filter: All months of year ${year}`);
        }
      }
    }
    
    // Build line type filter
    let lineTypeFilter = '';
    if (lineType && lineType !== 'all') {
      const lineTypeParam = dateParams.length + 1;
      lineTypeFilter = dateFilter ? ` AND fa.line_type = $${lineTypeParam}` : `WHERE fa.line_type = $${lineTypeParam}`;
      dateParams.push(lineType);
    }
    
    // فیلتر status:
    // برای آمار روزانه زنده (timeRange = 'day' و بدون فیلتر تاریخ): فقط بارهایی که الان در کارتابل هستند
    //   یعنی: PendingCompanyAssignment, PendingPersonalAssignment, Assigned, InTransit
    // برای آمار روزانه تاریخچه (timeRange = 'day' و با فیلتر تاریخ): همه بارهایی که به دست ترابری رسیده‌اند
    //   حذف فقط: Draft, PendingManagerApproval, Rejected
    // برای آمار ماهانه/سالانه (timeRange = 'month' or 'year'): 
    //   همه بارهایی که در آن بازه زمانی به دست ترابری رسیده‌اند (حتی اگر الان Finalized یا Leftover باشند)
    //   حذف فقط: Draft, PendingManagerApproval, Rejected
    // نکته: status ها در دیتابیس به انگلیسی ذخیره می‌شوند (مگر برخی که فارسی هستند)
    let statusFilter = '';
    if (timeRange === 'day' && !isDailyHistorical) {
      // برای آمار روزانه زنده: دقیقاً همان statusهایی که در TransportLive نمایش داده می‌شوند
      // یعنی: PendingCompanyAssignment, PendingPersonalAssignment, Assigned, InTransit
      // و بارهایی که هنوز finalized نشده‌اند (assignment_finalized_at IS NULL)
      // این منطق دقیقاً همان فیلتر TransportLive است (خط 575-584 و 503)
      // نکته: statusCondition خودش Finalized, Leftover, Cancelled را شامل نمی‌کند، پس نیازی به excludedStatuses نیست
      // استفاده از COALESCE برای چک کردن assignment_finalized_at از dispatch_assignments هم (همانند getFreightAnnouncements)
      const statusCondition = `fa.status IN ('PendingCompanyAssignment', 'PendingPersonalAssignment', 'Assigned', 'InTransit')`;
      const finalizedCondition = `COALESCE(fa.assignment_finalized_at, da.assignment_finalized_at) IS NULL`;
      if (dateFilter || lineTypeFilter) {
        statusFilter = ` AND ${statusCondition} AND ${finalizedCondition}`;
      } else {
        statusFilter = `WHERE ${statusCondition} AND ${finalizedCondition}`;
      }
    } else {
      // برای آمار روزانه تاریخچه یا آمار ماهانه/سالانه: حذف فقط Draft, PendingManagerApproval, Rejected
      if (dateFilter || lineTypeFilter) {
        statusFilter = ` AND fa.status NOT IN ('Draft', 'PendingManagerApproval', 'Rejected', 'در انتظار تایید مدیر', 'ChangeRequested', 'Reannounced')`;
      } else {
        statusFilter = `WHERE fa.status NOT IN ('Draft', 'PendingManagerApproval', 'Rejected', 'در انتظار تایید مدیر', 'ChangeRequested', 'Reannounced')`;
      }
    }
    
    // ترکیب تمام فیلترها
    let whereClause = dateFilter + lineTypeFilter + statusFilter;
    if (!whereClause) {
      whereClause = '';
    }
    
    console.log('📊 [TransportStatistics] Status filter:', statusFilter);
    
    // Determine grouping based on timeRange
    // برای آمار روزانه زنده (timeRange = 'day' و بدون فیلتر تاریخ): بدون گروه‌بندی (یک ردیف برای امروز)
    // برای آمار روزانه تاریخچه (timeRange = 'day' و با فیلتر تاریخ): گروه‌بندی بر اساس روز
    // برای آمار ماهانه/سالانه: گروه‌بندی بر اساس تاریخ بارگیری
    let groupBy = '';
    let dateFormat = '';
    if (timeRange === 'day' && isDailyHistorical) {
      // برای آمار روزانه تاریخچه: گروه‌بندی بر اساس روز (YYYY/MM/DD)
      // تبدیل فرمت تاریخ از YYYY-MM-DD به YYYY/MM/DD برای سازگاری با frontend
      groupBy = "REPLACE(CAST(fa.loading_date AS TEXT), '-', '/')";
      dateFormat = "REPLACE(CAST(fa.loading_date AS TEXT), '-', '/')";
      console.log(`📊 [TransportStatistics] Daily historical stats - grouping by day (format: YYYY/MM/DD)`);
    } else if (timeRange === 'day') {
      // برای آمار روزانه زنده: چون تاریخ فیلتر نمی‌شود، فقط یک ردیف برای همه بارهای کارتابل برمی‌گردانیم
      // از یک مقدار ثابت برای time_period استفاده می‌کنیم (تاریخ امروز شمسی برای نمایش)
      const today = new Date();
      const jalaliUtils = require('../utils/jalali');
      const [jy, jm, jd] = jalaliUtils.gregorianToJalali(
        today.getFullYear(), 
        today.getMonth() + 1, 
        today.getDate()
      );
      const todayJalali = `${jy}/${String(jm).padStart(2, '0')}/${String(jd).padStart(2, '0')}`;
      console.log(`📊 [TransportStatistics] Daily live stats - today gregorian: ${today.toISOString().split('T')[0]}, jalali: ${todayJalali}`);
      // فقط یک مقدار ثابت برمی‌گردانیم (بدون GROUP BY)
      groupBy = `NULL`; // برای جلوگیری از GROUP BY
      // Escape single quotes in todayJalali for SQL
      const escapedJalali = todayJalali.replace(/'/g, "''");
      dateFormat = `'${escapedJalali}'::text`;
    } else if (timeRange === 'month') {
      // برای ماه: استخراج YYYY-MM از تاریخ (7 کاراکتر اول)
      // تاریخ‌ها در دیتابیس به صورت VARCHAR ذخیره شده‌اند (1404-08-12)
      // استفاده از SUBSTRING برای استخراج 7 کاراکتر اول
      // اگر loading_date به صورت DATE ذخیره شده باشد، باید به TEXT تبدیل شود
      // اما چون ممکن است به صورت VARCHAR باشد، باید مستقیماً SUBSTRING کنیم
      groupBy = "SUBSTRING(CAST(fa.loading_date AS TEXT) FROM 1 FOR 7)";
      dateFormat = "SUBSTRING(CAST(fa.loading_date AS TEXT) FROM 1 FOR 7)";
    } else if (timeRange === 'year') {
      // برای سال: 4 کاراکتر اول را برگردان (YYYY)
      groupBy = "SUBSTRING(CAST(fa.loading_date AS TEXT) FROM 1 FOR 4)";
      dateFormat = "SUBSTRING(CAST(fa.loading_date AS TEXT) FROM 1 FOR 4)";
    }
    
    // Query for statistics
    let query = '';
    if (timeRange === 'day' && isDailyHistorical) {
      // برای آمار روزانه تاریخچه: با GROUP BY روز
      query = `
        SELECT 
          ${dateFormat} as time_period,
          COUNT(*) as total_requests,
          COUNT(CASE WHEN fa.assignment_type = 'company' AND fa.assigned_driver_id IS NOT NULL THEN 1 END) as company_assignments,
          COUNT(CASE WHEN fa.assignment_type = 'personal' AND fa.assigned_driver_id IS NOT NULL THEN 1 END) as personal_assignments,
          COUNT(CASE WHEN fa.assigned_driver_id IS NOT NULL THEN 1 END) as total_assignments
        FROM freight_announcements fa
        ${whereClause}
        GROUP BY ${groupBy}
        ORDER BY time_period ASC
      `;
    } else if (timeRange === 'day') {
      // برای آمار روزانه زنده: بدون GROUP BY، فقط یک ردیف برمی‌گردد
      // اضافه کردن LEFT JOIN LATERAL برای dispatch_assignments (همانند getFreightAnnouncements)
      // تا assignment_finalized_at از dispatch_assignments هم چک شود
      query = `
      SELECT 
          ${dateFormat} as time_period,
        COUNT(*) as total_requests,
        COUNT(CASE WHEN fa.assignment_type = 'company' AND fa.assigned_driver_id IS NOT NULL THEN 1 END) as company_assignments,
        COUNT(CASE WHEN fa.assignment_type = 'personal' AND fa.assigned_driver_id IS NOT NULL THEN 1 END) as personal_assignments,
        COUNT(CASE WHEN fa.assigned_driver_id IS NOT NULL THEN 1 END) as total_assignments
      FROM freight_announcements fa
      LEFT JOIN LATERAL (
        SELECT assignment_finalized_at
        FROM dispatch_assignments
        WHERE freight_announcement_id = fa.id 
          AND (is_cancelled IS NULL OR is_cancelled = FALSE)
        ORDER BY created_at DESC
        LIMIT 1
      ) da ON true
      ${whereClause}
      `;
    } else {
      // برای آمار ماهانه/سالانه: با GROUP BY
      query = `
        SELECT 
          ${dateFormat} as time_period,
          COUNT(*) as total_requests,
          COUNT(CASE WHEN fa.assignment_type = 'company' AND fa.assigned_driver_id IS NOT NULL THEN 1 END) as company_assignments,
          COUNT(CASE WHEN fa.assignment_type = 'personal' AND fa.assigned_driver_id IS NOT NULL THEN 1 END) as personal_assignments,
          COUNT(CASE WHEN fa.assigned_driver_id IS NOT NULL THEN 1 END) as total_assignments
        FROM freight_announcements fa
        ${whereClause}
        GROUP BY ${groupBy}
        ORDER BY time_period ASC
      `;
    }
    
    console.log('📊 [TransportStatistics] Query:', query);
    console.log('📊 [TransportStatistics] Params:', dateParams);
    
    // Debug: بررسی تعداد کل بارها با status مناسب برای این lineType
    if (lineType && lineType !== 'all') {
      let debugQuery = '';
      if (timeRange === 'day') {
        // برای آمار روزانه: فقط statusهای فعال در کارتابل
        debugQuery = `
          SELECT COUNT(*) as total_count, 
                 COUNT(CASE WHEN fa.status IN ('PendingCompanyAssignment', 'PendingPersonalAssignment', 'Assigned', 'InTransit') THEN 1 END) as status_match_count
          FROM freight_announcements fa
          WHERE fa.line_type = $1
        `;
      } else {
        // برای آمار ماهانه/سالانه: همه به جز Draft, PendingManagerApproval, Rejected
        debugQuery = `
          SELECT COUNT(*) as total_count, 
                 COUNT(CASE WHEN fa.status NOT IN ('Draft', 'PendingManagerApproval', 'Rejected', 'در انتظار تایید مدیر', 'ChangeRequested', 'Reannounced') THEN 1 END) as status_match_count
          FROM freight_announcements fa
          WHERE fa.line_type = $1
        `;
      }
      const debugResult = await pool.query(debugQuery, [lineType]);
      console.log(`📊 [TransportStatistics] Debug for ${lineType} (timeRange: ${timeRange}):`, {
        totalCount: debugResult.rows[0].total_count,
        statusMatchCount: debugResult.rows[0].status_match_count
      });
      
      // بررسی چند نمونه از تاریخ‌ها با status مناسب
      let sampleQuery = '';
      if (timeRange === 'day') {
        // برای آمار روزانه: فقط statusهای فعال در کارتابل
        sampleQuery = `
          SELECT loading_date, status, line_type
          FROM freight_announcements fa
          WHERE fa.line_type = $1 AND fa.status IN ('PendingCompanyAssignment', 'PendingPersonalAssignment', 'Assigned', 'InTransit')
          LIMIT 5
        `;
      } else {
        // برای آمار ماهانه/سالانه: همه به جز Draft, PendingManagerApproval, Rejected
        sampleQuery = `
          SELECT loading_date, status, line_type
          FROM freight_announcements fa
          WHERE fa.line_type = $1 AND fa.status NOT IN ('Draft', 'PendingManagerApproval', 'Rejected', 'در انتظار تایید مدیر', 'ChangeRequested', 'Reannounced')
          LIMIT 5
        `;
      }
      const sampleResult = await pool.query(sampleQuery, [lineType]);
      console.log(`📊 [TransportStatistics] Sample records for ${lineType} (timeRange: ${timeRange}):`, sampleResult.rows);
      
      // بررسی تمام statusهای موجود برای این lineType
      const statusQuery = `
        SELECT status, COUNT(*) as count
        FROM freight_announcements fa
        WHERE fa.line_type = $1
        GROUP BY status
        ORDER BY count DESC
      `;
      const statusResult = await pool.query(statusQuery, [lineType]);
      console.log(`📊 [TransportStatistics] All statuses for ${lineType}:`, statusResult.rows);
      
      // بررسی تمام ماه‌های موجود در دیتابیس برای این lineType و year (اگر year داده شده باشد)
      if (timeRange === 'month' && year) {
        const monthQuery = `
          SELECT DISTINCT SUBSTRING(CAST(fa.loading_date AS TEXT) FROM 1 FOR 7) as month_period
          FROM freight_announcements fa
          WHERE fa.line_type = $1 
            AND (CAST(fa.loading_date AS TEXT) LIKE $2 OR CAST(fa.loading_date AS TEXT) LIKE $3)
            AND fa.status NOT IN ('Draft', 'PendingManagerApproval', 'Rejected', 'در انتظار تایید مدیر', 'ChangeRequested', 'Reannounced')
          ORDER BY month_period ASC
        `;
        const monthResult = await pool.query(monthQuery, [lineType, `${year}-%`, `${year}/%`]);
        console.log(`📊 [TransportStatistics] All months in DB for ${lineType} and year ${year}:`, monthResult.rows.map(r => r.month_period));
      }
    }
    
    const { rows } = await pool.query(query, dateParams);
    
    console.log('📊 [TransportStatistics] Raw rows from DB:', rows.length);
    if (rows.length > 0) {
      console.log('📊 [TransportStatistics] First raw row:', rows[0]);
      console.log('📊 [TransportStatistics] All raw time_periods:', rows.map(r => r.time_period));
    } else {
      console.log('⚠️ [TransportStatistics] No rows returned from query!');
    }
    
    // برای محاسبه اطلاعات اضافی (بارهای مانده، درصد تخصیص در هر روز)
    // باید تمام بارهای مربوط به این بازه زمانی را با تاریخ تخصیص بگیریم
    const jalaliUtils = require('../utils/jalali');
    
    // کوئری برای گرفتن تمام بارها با تاریخ تخصیص (از تاریخچه)
    // فقط برای آمار تاریخچه (نه برای daily live stats)
    let detailedResult = { rows: [] };
    if (isDailyHistorical || timeRange !== 'day') {
      let detailedQuery = `
        SELECT 
          fa.id,
          CAST(fa.loading_date AS TEXT) as loading_date,
          fa.line_type,
          fa.assigned_driver_id,
          fa.status,
          (
            SELECT MIN(fah.created_at) 
            FROM freight_announcement_history fah 
            WHERE fah.freight_announcement_id = fa.id 
              AND fah.action = 'ASSIGNED'
            LIMIT 1
          ) as assigned_at
        FROM freight_announcements fa
        ${whereClause}
      `;
      
      console.log(`📊 [TransportStatistics] Detailed query:`, detailedQuery);
      console.log(`📊 [TransportStatistics] Detailed query params:`, dateParams);
      detailedResult = await pool.query(detailedQuery, dateParams);
      console.log(`📊 [TransportStatistics] Detailed records: ${detailedResult.rows.length} total`);
      if (detailedResult.rows.length > 0) {
        console.log(`📊 [TransportStatistics] First detailed record:`, detailedResult.rows[0]);
      }
    } else {
      console.log(`📊 [TransportStatistics] Skipping detailed query for daily live stats`);
    }
    
    // محاسبه اطلاعات برای هر time_period
    const periodDetailsMap = new Map(); // key: time_period, value: details
    
    // برای هر بار، محاسبه کنیم که در کدام time_period قرار دارد
    for (const record of detailedResult.rows) {
      let recordTimePeriod = null;
      
      // تعیین time_period بر اساس timeRange
      if (timeRange === 'day' && isDailyHistorical) {
        // برای آمار روزانه: time_period = loading_date
        recordTimePeriod = record.loading_date?.replace(/-/g, '/');
      } else if (timeRange === 'month') {
        // برای آمار ماهانه: time_period = YYYY/MM
        const loadingDate = record.loading_date?.replace(/-/g, '/');
        if (loadingDate) {
          recordTimePeriod = loadingDate.substring(0, 7);
        }
      } else if (timeRange === 'year') {
        // برای آمار سالانه: time_period = YYYY
        const loadingDate = record.loading_date?.replace(/-/g, '/');
        if (loadingDate) {
          recordTimePeriod = loadingDate.substring(0, 4);
        }
      }
      
      if (!recordTimePeriod) continue;
      
      // اگر این period در map نیست، ایجاد کن
      if (!periodDetailsMap.has(recordTimePeriod)) {
        periodDetailsMap.set(recordTimePeriod, {
          period: recordTimePeriod,
          totalRequests: 0,
          assignedRecords: [], // بارهایی که تخصیص دارند
          leftoverFromPrevious: 0, // بارهای مانده از قبل
          assignmentByDay: { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 0, 10: 0, '11+': 0 } // تخصیص در روز 0، 1، 2، ...
        });
      }
      
      const periodDetails = periodDetailsMap.get(recordTimePeriod);
      periodDetails.totalRequests++;
      
      // اگر تخصیص دارد، اطلاعات را محاسبه کن
      if (record.assigned_driver_id && record.assigned_at) {
        const assignedAtDate = new Date(record.assigned_at);
        const assignedAtJalali = jalaliUtils.timestampToJalaliDate(assignedAtDate);
        const loadingDateNormalized = record.loading_date?.replace(/-/g, '/');
        
        if (assignedAtJalali && loadingDateNormalized) {
          let daysDiff = jalaliUtils.daysDifferenceJalali(loadingDateNormalized, assignedAtJalali);
          
          // اگر daysDiff منفی باشد اما سال و ماه یکسان باشند، بررسی دقیق‌تر
          // اگر روزها نزدیک به هم باشند (تفاوت 1-2 روز)، احتمالاً به دلیل مشکل timezone است
          if (daysDiff < 0 && daysDiff >= -2) {
            const loadingMatch = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(loadingDateNormalized);
            const assignedMatch = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(assignedAtJalali);
            if (loadingMatch && assignedMatch) {
              const loadingYear = parseInt(loadingMatch[1], 10);
              const loadingMonth = parseInt(loadingMatch[2], 10);
              const loadingDay = parseInt(loadingMatch[3], 10);
              const assignedYear = parseInt(assignedMatch[1], 10);
              const assignedMonth = parseInt(assignedMatch[2], 10);
              const assignedDay = parseInt(assignedMatch[3], 10);
              // اگر سال و ماه یکسان باشند، احتمالاً تخصیص در همان روز یا روز بعد است
              if (loadingYear === assignedYear && loadingMonth === assignedMonth) {
                // اگر روزها یکسان باشند، daysDiff = 0
                if (loadingDay === assignedDay) {
                  daysDiff = 0;
                  console.log(`🔧 [TransportStatistics] Record ${record.id}: Fixed daysDiff to 0 (same day) - loadingDate: ${loadingDateNormalized}, assignedAt: ${assignedAtJalali}`);
                } else if (Math.abs(loadingDay - assignedDay) <= 1) {
                  // اگر تفاوت روز 1 باشد، daysDiff = 0 یا 1 بسته به اینکه کدام بزرگتر است
                  daysDiff = assignedDay > loadingDay ? 1 : 0;
                  console.log(`🔧 [TransportStatistics] Record ${record.id}: Fixed daysDiff to ${daysDiff} (same month, day diff=${Math.abs(loadingDay - assignedDay)}) - loadingDate: ${loadingDateNormalized}, assignedAt: ${assignedAtJalali}`);
                }
              }
            }
          }
          
          console.log(`📊 [TransportStatistics] Record ${record.id}: daysDiff calculation:`, {
            loadingDate: loadingDateNormalized,
            assignedAt: assignedAtJalali,
            daysDiff,
            assignedAtRaw: record.assigned_at
          });
          
          if (daysDiff !== null && daysDiff >= 0) {
            periodDetails.assignedRecords.push({
              daysDiff,
              loadingDate: loadingDateNormalized,
              assignedAt: assignedAtJalali
            });
            
            // دسته‌بندی بر اساس روز تخصیص
            if (daysDiff === 0) {
              periodDetails.assignmentByDay[0]++;
              console.log(`✅ [TransportStatistics] Record ${record.id}: Same day assignment (day 0) - loadingDate: ${loadingDateNormalized}, assignedAt: ${assignedAtJalali}`);
            } else if (daysDiff === 1) {
              periodDetails.assignmentByDay[1]++;
            } else if (daysDiff === 2) {
              periodDetails.assignmentByDay[2]++;
            } else if (daysDiff >= 3 && daysDiff <= 10) {
              periodDetails.assignmentByDay[daysDiff]++;
            } else if (daysDiff > 10) {
              periodDetails.assignmentByDay['11+']++;
            }
          } else {
            console.log(`⚠️ [TransportStatistics] Invalid daysDiff for record ${record.id}:`, {
              loadingDate: loadingDateNormalized,
              assignedAt: assignedAtJalali,
              daysDiff
            });
          }
        } else {
          console.log(`⚠️ [TransportStatistics] Missing dates for record ${record.id}:`, {
            loadingDate: loadingDateNormalized,
            assignedAt: assignedAtJalali,
            assignedAtRaw: record.assigned_at
          });
        }
      } else if (record.assigned_driver_id && !record.assigned_at) {
        // بار تخصیص دارد اما تاریخ تخصیص در تاریخچه نیست
        console.log(`⚠️ [TransportStatistics] Record ${record.id} has assigned_driver_id but no assigned_at in history`);
      }
      
      // بررسی بارهای مانده از روز قبل (برای آمار روزانه)
      // یک بار مانده است اگر loading_date آن قبل از time_period باشد
      if (timeRange === 'day' && isDailyHistorical && record.loading_date) {
        const loadingDateNormalized = record.loading_date.replace(/-/g, '/');
        // مقایسه تاریخ شمسی (فرمت YYYY/MM/DD)
        if (loadingDateNormalized && loadingDateNormalized < recordTimePeriod) {
          periodDetails.leftoverFromPrevious++;
        }
      }
    }
    
    // Calculate success rate for each period
    // همچنین باید time_period را normalize کنیم (تبدیل `-` به `/`)
    // و برای آمار ماهانه، اطمینان حاصل کنیم که فقط YYYY/MM برگردانده می‌شود (نه YYYY/MM/DD)
    const statistics = rows.map(row => {
      let timePeriod = row.time_period;
      if (typeof timePeriod === 'string') {
        // برای آمار ماهانه: اطمینان حاصل کنیم که فقط 7 کاراکتر اول را می‌گیریم (YYYY-MM یا YYYY/MM)
        if (timeRange === 'month') {
          // همیشه فقط 7 کاراکتر اول را بگیر (حتی اگر از دیتابیس بیشتر برگردانده شود)
          timePeriod = timePeriod.substring(0, 7);
          // اگر timePeriod به صورت YYYY/MM/DD است (10 کاراکتر)، فقط 7 کاراکتر اول را بگیر
          if (timePeriod.match(/^\d{4}\/\d{2}\/\d{2}$/)) {
            timePeriod = timePeriod.substring(0, 7);
          }
        }
        
        // برای آمار سالانه: اطمینان حاصل کنیم که فقط 4 کاراکتر اول را می‌گیریم (YYYY)
        if (timeRange === 'year') {
          // همیشه فقط 4 کاراکتر اول را بگیر
          timePeriod = timePeriod.substring(0, 4);
        }
        
        // تبدیل `-` به `/` (بعد از اینکه طول را محدود کردیم)
        timePeriod = timePeriod.replace(/-/g, '/');
      }
      
      // پیدا کردن اطلاعات اضافی از periodDetailsMap
      // باید قبل از normalize کردن timePeriod، با key اصلی هم چک کنیم
      let periodDetails = periodDetailsMap.get(timePeriod);
      if (!periodDetails) {
        // اگر پیدا نشد، با key قبل از normalize (با -) هم چک کن
        const timePeriodWithDash = timePeriod.replace(/\//g, '-');
        periodDetails = periodDetailsMap.get(timePeriodWithDash);
      }
      if (!periodDetails) {
        // اگر باز هم پیدا نشد، با key بعد از normalize (با /) هم چک کن
        const timePeriodWithSlash = timePeriod.replace(/-/g, '/');
        periodDetails = periodDetailsMap.get(timePeriodWithSlash);
      }
      
      if (periodDetails) {
        console.log(`✅ [TransportStatistics] Found periodDetails for ${timePeriod}:`, {
          totalRequests: periodDetails.totalRequests,
          assignedRecords: periodDetails.assignedRecords.length,
          assignmentByDay: periodDetails.assignmentByDay
        });
      } else {
        console.log(`⚠️ [TransportStatistics] No periodDetails found for ${timePeriod}. Map keys:`, Array.from(periodDetailsMap.keys()));
      }
      
      const totalRequests = parseInt(row.total_requests) || 0;
      const totalAssignments = parseInt(row.total_assignments) || 0;
      const successRate = totalRequests > 0 
        ? Math.round((totalAssignments / totalRequests) * 100)
        : 0;
      
      // محاسبه درصد تخصیص در هر روز
      const assignmentPercentagesByDay = {};
      if (periodDetails && periodDetails.assignedRecords.length > 0) {
        const totalAssigned = periodDetails.assignedRecords.length;
        for (const [day, count] of Object.entries(periodDetails.assignmentByDay)) {
          if (count > 0) {
            assignmentPercentagesByDay[day] = Math.round((count / totalAssigned) * 100);
          }
        }
        console.log(`📊 [TransportStatistics] Calculated assignmentPercentagesByDay for ${timePeriod}:`, assignmentPercentagesByDay);
      } else if (totalAssignments > 0 && periodDetails) {
        console.log(`⚠️ [TransportStatistics] totalAssignments=${totalAssignments} but assignedRecords.length=${periodDetails?.assignedRecords?.length || 0} for ${timePeriod}`);
      }
      
      const result = {
        timePeriod,
        totalRequests,
        companyAssignments: parseInt(row.company_assignments) || 0,
        personalAssignments: parseInt(row.personal_assignments) || 0,
        totalAssignments,
        successRate
      };
      
      // اضافه کردن اطلاعات اضافی اگر موجود باشد
      if (periodDetails) {
        result.leftoverFromPrevious = periodDetails.leftoverFromPrevious;
        result.assignmentByDay = periodDetails.assignmentByDay; // تعداد مطلق
        result.assignmentPercentagesByDay = assignmentPercentagesByDay; // درصد
        result.totalAssigned = periodDetails.assignedRecords.length;
      } else {
        result.leftoverFromPrevious = 0;
        result.assignmentByDay = {};
        result.assignmentPercentagesByDay = {};
        result.totalAssigned = 0;
      }
      
      return result;
    });
    
    console.log('✅ [TransportStatistics] Found', statistics.length, 'periods');
    if (statistics.length > 0) {
      console.log('📊 [TransportStatistics] Sample period:', statistics[0]);
    }
    
    res.json(statistics);
  } catch (error) {
    console.error('❌ [TransportStatistics] Error:', error);
    res.status(500).json({ message: 'Internal server error while fetching statistics.', error: error.message });
  }
}

/**
 * آمار نمایندگان بر اساس شهر و نماینده
 * برای ترابری‌ها: لیست نمایندگان با تعداد ارسال، تعداد شرکتی/شخصی، مبلغ کرایه، تعداد بارنامه‌های پرداخت نشده
 */
/**
 * گزینه‌های فیلتر آمار کرایه پخش/نماینده (استان + نوع خودرو)
 * بدون نیاز به بازه تاریخ — برای پر کردن فیلترها از ابتدا
 */
async function getRepresentativeFilterOptions(req, res) {
  try {
    let provinces = [];
    let vehicleTypes = [];

    try {
      const provinceRows = await pool.query(`
        SELECT DISTINCT TRIM(province) AS province
        FROM dispatch_routes
        WHERE province IS NOT NULL AND TRIM(province) <> ''
        ORDER BY 1
      `);
      provinces = provinceRows.rows.map((r) => r.province).filter(Boolean);
    } catch (e) {
      console.warn('⚠️ [RepresentativeFilterOptions] provinces:', e?.message);
    }

    try {
      const vtRows = await pool.query(`
        SELECT DISTINCT TRIM(vehicle_type) AS vehicle_type
        FROM freight_announcements
        WHERE vehicle_type IS NOT NULL AND TRIM(vehicle_type) <> ''
        ORDER BY 1
      `);
      vehicleTypes = vtRows.rows.map((r) => r.vehicle_type).filter(Boolean);
    } catch (e) {
      console.warn('⚠️ [RepresentativeFilterOptions] vehicleTypes:', e?.message);
    }

    // اگر از اعلام‌بار خالی بود، از vehicles هم بگیر
    if (vehicleTypes.length === 0) {
      try {
        const vtRows = await pool.query(`
          SELECT DISTINCT TRIM(COALESCE(NULLIF(vehicle_type, ''), vehicle_category)) AS vehicle_type
          FROM vehicles
          WHERE COALESCE(NULLIF(vehicle_type, ''), vehicle_category) IS NOT NULL
            AND TRIM(COALESCE(NULLIF(vehicle_type, ''), vehicle_category)) <> ''
          ORDER BY 1
        `);
        vehicleTypes = vtRows.rows.map((r) => r.vehicle_type).filter(Boolean);
      } catch (e) {
        /* ignore */
      }
    }

    return res.json({ provinces, vehicleTypes });
  } catch (error) {
    console.error('❌ [RepresentativeFilterOptions] Error:', error);
    return res.status(500).json({ message: 'خطا در دریافت گزینه‌های فیلتر' });
  }
}

/**
 * آمار کرایه بر اساس شهر (پخش/نماینده)
 * مبنا: یک تور = یک اعلام‌بار Finalized
 * کرایه هر شهر = freight_cost همان مقصد (جدا برای هر شهر)
 * ویزیت = توقف مقصد؛ کل تور بدون تکرار در meta.totalTours
 * بازه تاریخ: assignment_finalized_at (در نبود، loading_date) — هم‌تراز آمار اعزام
 */
async function getRepresentativeStatistics(req, res) {
  try {
    const {
      startDate,
      endDate,
      year,
      month,
      day,
      timeRange = 'month',
      provinces,
      representativeTypes,
      vehicleTypes,
    } = req.query;

    console.log('📊 [RepresentativeStatistics] Request:', {
      startDate,
      endDate,
      year,
      month,
      day,
      timeRange,
      provinces,
      representativeTypes,
      vehicleTypes,
    });

    const jalaliUtils = require('../utils/jalali');

    let rangeStart = null;
    let rangeEnd = null;

    if (startDate && endDate) {
      rangeStart = jalaliUtils.parseJalaliDateString(String(startDate).replace(/-/g, '/'));
      rangeEnd = jalaliUtils.parseJalaliDateString(String(endDate).replace(/-/g, '/'));
      if (rangeEnd) rangeEnd.setHours(23, 59, 59, 999);
    } else if (year) {
      const y = parseInt(year, 10);
      const m = month ? parseInt(month, 10) : null;
      const d = day ? parseInt(day, 10) : null;
      if (timeRange === 'day' && m && d) {
        rangeStart = jalaliUtils.parseJalaliDateString(`${y}/${String(m).padStart(2, '0')}/${String(d).padStart(2, '0')}`);
        rangeEnd = rangeStart ? new Date(rangeStart) : null;
        if (rangeEnd) rangeEnd.setHours(23, 59, 59, 999);
      } else if (m) {
        rangeStart = jalaliUtils.parseJalaliDateString(`${y}/${String(m).padStart(2, '0')}/01`);
        const lastDay = m <= 6 ? 31 : m <= 11 ? 30 : 29;
        rangeEnd = jalaliUtils.parseJalaliDateString(
          `${y}/${String(m).padStart(2, '0')}/${String(lastDay).padStart(2, '0')}`
        );
        if (rangeEnd) rangeEnd.setHours(23, 59, 59, 999);
      } else {
        rangeStart = jalaliUtils.parseJalaliDateString(`${y}/01/01`);
        rangeEnd = jalaliUtils.parseJalaliDateString(`${y}/12/29`);
        if (rangeEnd) rangeEnd.setHours(23, 59, 59, 999);
      }
    }

    if (!rangeStart || !rangeEnd) {
      return res.status(400).json({
        message: 'بازه تاریخ (startDate/endDate یا year/month) الزامی است.',
      });
    }

    const startJalali = jalaliUtils.formatJalali(rangeStart);
    const endJalali = jalaliUtils.formatJalali(rangeEnd);
    const startJalaliDash = startJalali.replace(/\//g, '-');
    const endJalaliDash = endJalali.replace(/\//g, '-');

    const provinceList = String(provinces || '')
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    const repTypeList = String(representativeTypes || '')
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    const vehicleTypeList = String(vehicleTypes || '')
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    let availableProvinces = [];
    const cityToProvince = new Map();
    try {
      const provinceRows = await pool.query(`
        SELECT TRIM(city) AS city, TRIM(province) AS province
        FROM dispatch_routes
        WHERE city IS NOT NULL AND TRIM(city) <> ''
          AND province IS NOT NULL AND TRIM(province) <> ''
      `);
      for (const r of provinceRows.rows) {
        if (!cityToProvince.has(r.city)) cityToProvince.set(r.city, r.province);
      }
      availableProvinces = [...new Set(provinceRows.rows.map((r) => r.province).filter(Boolean))];
    } catch (e) {
      console.warn('⚠️ [RepresentativeStatistics] Could not load provinces:', e?.message);
    }
    const provinceCache = new Map();
    const provinceOf = (city) => {
      const c = String(city || '').trim();
      if (!c) return 'نامشخص';
      if (provinceCache.has(c)) return provinceCache.get(c);
      let found = cityToProvince.get(c) || null;
      if (!found) {
        for (const [k, p] of cityToProvince) {
          if (c.startsWith(k) || k.startsWith(c)) {
            found = p;
            break;
          }
        }
      }
      const out = found || 'نامشخص';
      provinceCache.set(c, out);
      return out;
    };

    let availableVehicleTypes = [];
    try {
      const vtRows = await pool.query(`
        SELECT DISTINCT TRIM(vehicle_type) AS vehicle_type
        FROM freight_announcements
        WHERE vehicle_type IS NOT NULL AND TRIM(vehicle_type) <> ''
        ORDER BY 1
      `);
      availableVehicleTypes = vtRows.rows.map((r) => r.vehicle_type).filter(Boolean);
    } catch (e) {
      console.warn('⚠️ [RepresentativeStatistics] Could not load vehicle types:', e?.message);
    }

    const query = `
      SELECT
        fa.id AS announcement_id,
        fa.line_type,
        fa.assignment_type,
        COALESCE(NULLIF(TRIM(fa.vehicle_type), ''), 'نامشخص') AS vehicle_type,
        COALESCE(fa.total_freight_cost, 0)::float AS total_freight_cost,
        fa.assignment_finalized_at,
        CAST(fa.loading_date AS TEXT) AS loading_date,
        fd.id AS destination_id,
        fd.city,
        COALESCE(fd.freight_cost, 0)::float AS destination_freight_cost,
        COALESCE(fd.sort_order, 999999) AS sort_order,
        fd.created_at AS dest_created_at,
        LOWER(COALESCE(NULLIF(TRIM(fd.representative_type), ''), NULLIF(TRIM(fa.representative_type), ''), 'agent')) AS representative_type
      FROM freight_announcements fa
      INNER JOIN freight_destinations fd ON fd.freight_announcement_id = fa.id
      WHERE fa.status = 'Finalized'
        AND COALESCE(fa.finance_disposition, '') <> 'rejected'
        AND fa.assignment_type IS NOT NULL
        AND fd.city IS NOT NULL
        AND TRIM(fd.city) <> ''
        AND (
          (
            fa.assignment_finalized_at IS NOT NULL
            AND fa.assignment_finalized_at >= $1::timestamptz
            AND fa.assignment_finalized_at <= $2::timestamptz
          )
          OR (
            fa.assignment_finalized_at IS NULL
            AND LEFT(REPLACE(CAST(fa.loading_date AS TEXT), '-', '/'), 10) >= $3
            AND LEFT(REPLACE(CAST(fa.loading_date AS TEXT), '-', '/'), 10) <= $4
          )
        )
    `;

    const { rows } = await pool.query(query, [
      rangeStart.toISOString(),
      rangeEnd.toISOString(),
      startJalali,
      endJalali,
    ]);

    const normalizeLineKey = (lt) => {
      const s = String(lt || '');
      if (s === 'IceCream' || s === 'بستنی') return 'iceCream';
      if (s === 'Dairy' || s === 'پاستوریزه') return 'dairy';
      if (s === 'Ambient' || s === 'لبنیات-فروتلند') return 'ambient';
      return null;
    };

    const normalizeRepType = (t) => {
      const v = String(t || '').toLowerCase();
      if (v === 'distributor' || v === 'distribution' || v === 'پخش') return 'distributor';
      if (v === 'depot' || v === 'دپو') return 'depot';
      if (v === 'organizational' || v === 'سازمانی') return 'organizational';
      if (v === 'agent' || v === 'representative' || v === 'نماینده') return 'agent';
      return v || 'agent';
    };

    const isPersonal = (assignmentType) => {
      const t = String(assignmentType || '').toLowerCase();
      return t === 'personal' || t.includes('شخص');
    };

    const isAnnInDateRange = (ann) => {
      if (ann.assignment_finalized_at) {
        const d = new Date(ann.assignment_finalized_at);
        if (Number.isNaN(d.getTime())) return false;
        return d >= rangeStart && d <= rangeEnd;
      }
      const ld = String(ann.loading_date || '').trim();
      if (!ld) return false;
      return (
        (ld >= startJalali && ld <= endJalali) ||
        (ld >= startJalaliDash && ld <= endJalaliDash)
      );
    };

    const provinceSetFromData = new Set(availableProvinces);
    const vehicleTypeSetFromData = new Set(availableVehicleTypes);
    const byCity = new Map();
    const globalTourIds = new Set();

    const ensureCity = (city, province) => {
      if (!byCity.has(city)) {
        byCity.set(city, {
          city,
          province: province || 'نامشخص',
          visitCount: 0,
          announcementIds: new Set(),
          personalIds: new Set(),
          companyIds: new Set(),
          totalFreightCost: 0,
          lines: {
            iceCream: { personalIds: new Set(), companyIds: new Set(), personalFreightCost: 0 },
            dairy: { personalIds: new Set(), companyIds: new Set(), personalFreightCost: 0 },
            ambient: { personalIds: new Set(), companyIds: new Set(), personalFreightCost: 0 },
          },
        });
      }
      const agg = byCity.get(city);
      if ((!agg.province || agg.province === 'نامشخص') && province) agg.province = province;
      return agg;
    };

    // گروه‌بندی مقصدها به ازای هر اعلام‌بار
    const byAnnouncement = new Map();
    for (const row of rows) {
      const annId = row.announcement_id;
      if (!byAnnouncement.has(annId)) {
        byAnnouncement.set(annId, {
          announcement_id: annId,
          line_type: row.line_type,
          assignment_type: row.assignment_type,
          vehicle_type: row.vehicle_type,
          total_freight_cost: Number(row.total_freight_cost) || 0,
          assignment_finalized_at: row.assignment_finalized_at,
          loading_date: row.loading_date,
          destinations: [],
        });
      }
      byAnnouncement.get(annId).destinations.push({
        destination_id: row.destination_id,
        city: String(row.city || '').trim(),
        freight_cost: Number(row.destination_freight_cost) || 0,
        sort_order: Number(row.sort_order) || 999999,
        dest_created_at: row.dest_created_at ? new Date(row.dest_created_at).getTime() : 0,
        representative_type: row.representative_type,
        province: provinceOf(row.city),
      });
    }

    let globalFreightSum = 0;
    let globalVisitCount = 0;

    for (const ann of byAnnouncement.values()) {
      if (!isAnnInDateRange(ann)) continue;

      const lineKey = normalizeLineKey(ann.line_type);
      if (!lineKey) continue;

      const vehicleType = String(ann.vehicle_type || 'نامشخص').trim() || 'نامشخص';
      vehicleTypeSetFromData.add(vehicleType);
      if (vehicleTypeList.length > 0 && !vehicleTypeList.includes(vehicleType)) continue;

      const destinations = ann.destinations
        .filter((d) => d.city)
        .sort((a, b) => {
          if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
          return a.dest_created_at - b.dest_created_at;
        });
      if (destinations.length === 0) continue;

      const personal = isPersonal(ann.assignment_type);
      let countedInGlobalTour = false;

      // هر مقصد: کرایه همان شهر جدا؛ ویزیت جدا؛ تور در سطح اعلام‌بار فقط یک‌بار (در meta)
      for (const dest of destinations) {
        const repType = normalizeRepType(dest.representative_type);
        if (repTypeList.length > 0 && !repTypeList.includes(repType)) continue;

        const province = dest.province || 'نامشخص';
        provinceSetFromData.add(province);
        if (provinceList.length > 0 && !provinceList.includes(province)) continue;

        const destFreight = Number(dest.freight_cost) || 0;
        const agg = ensureCity(dest.city, province);

        agg.visitCount += 1;
        globalVisitCount += 1;
        agg.totalFreightCost += destFreight;
        globalFreightSum += destFreight;

        const alreadyOnCity = agg.announcementIds.has(ann.announcement_id);
        if (!alreadyOnCity) {
          agg.announcementIds.add(ann.announcement_id);
          if (personal) agg.personalIds.add(ann.announcement_id);
          else agg.companyIds.add(ann.announcement_id);

          const line = agg.lines[lineKey];
          if (personal) line.personalIds.add(ann.announcement_id);
          else line.companyIds.add(ann.announcement_id);
        }

        if (personal) {
          agg.lines[lineKey].personalFreightCost += destFreight;
        }

        if (!countedInGlobalTour) {
          globalTourIds.add(ann.announcement_id);
          countedInGlobalTour = true;
        }
      }
    }

    const statistics = Array.from(byCity.values())
      .map((agg) => ({
        city: agg.city,
        province: agg.province || 'نامشخص',
        visitCount: agg.visitCount,
        // تورهایی که به این شهر رفته‌اند (در جمع ستون‌ها تکراری می‌شود؛ کل بدون تکرار در meta)
        totalVehicles: agg.announcementIds.size,
        personalCount: agg.personalIds.size,
        companyCount: agg.companyIds.size,
        totalFreightCost: Math.round(agg.totalFreightCost),
        lines: {
          iceCream: {
            personalCount: agg.lines.iceCream.personalIds.size,
            personalFreightCost: Math.round(agg.lines.iceCream.personalFreightCost),
            companyCount: agg.lines.iceCream.companyIds.size,
          },
          dairy: {
            personalCount: agg.lines.dairy.personalIds.size,
            personalFreightCost: Math.round(agg.lines.dairy.personalFreightCost),
            companyCount: agg.lines.dairy.companyIds.size,
          },
          ambient: {
            personalCount: agg.lines.ambient.personalIds.size,
            personalFreightCost: Math.round(agg.lines.ambient.personalFreightCost),
            companyCount: agg.lines.ambient.companyIds.size,
          },
        },
      }))
      .filter((row) => row.visitCount > 0 || row.totalVehicles > 0)
      .sort((a, b) => a.city.localeCompare(b.city, 'fa'));

    availableProvinces = Array.from(provinceSetFromData).sort((a, b) => a.localeCompare(b, 'fa'));
    availableVehicleTypes = Array.from(vehicleTypeSetFromData).sort((a, b) => a.localeCompare(b, 'fa'));

    const globalTourCount = globalTourIds.size;

    console.log(
      '✅ [RepresentativeStatistics] Found',
      statistics.length,
      'cities, tours=',
      globalTourCount,
      'visits=',
      globalVisitCount
    );

    res.json({
      rows: statistics,
      availableProvinces,
      availableVehicleTypes,
      meta: {
        basis: 'finalized',
        unit: 'tour',
        freightBasis: 'destination_freight_cost',
        startDate: startDate || null,
        endDate: endDate || null,
        totalTours: globalTourCount,
        totalVisits: globalVisitCount,
        totalFreightCost: Math.round(globalFreightSum),
      },
    });
  } catch (error) {
    console.error('❌ [RepresentativeStatistics] Error:', error);
    res.status(500).json({
      message: 'Internal server error while fetching representative statistics.',
      error: error.message,
    });
  }
}

/**
 * جزئیات تورهای نهایی برای یک شهر
 * مبنا: اعلام‌بار Finalized؛ کرایه شهر = freight_cost مقصد؛ کرایه کل تور = total_freight_cost
 * بازه: assignment_finalized_at (در نبود، loading_date)
 */
async function getRepresentativeDetails(req, res) {
  try {
    const {
      city,
      lineType,
      startDate,
      endDate,
      year,
      month,
      day,
      timeRange = 'month',
      provinces,
      representativeTypes,
      vehicleTypes,
      representativeName, // اختیاری — سازگاری قدیمی
    } = req.query;

    if (!city) {
      return res.status(400).json({ message: 'city is required' });
    }

    console.log('📊 [RepresentativeDetails] Request:', {
      city,
      lineType,
      startDate,
      endDate,
      year,
      month,
      day,
      timeRange,
      representativeName,
      provinces,
      representativeTypes,
    });

    const jalaliUtils = require('../utils/jalali');

    let rangeStart = null;
    let rangeEnd = null;

    if (startDate && endDate) {
      rangeStart = jalaliUtils.parseJalaliDateString(String(startDate).replace(/-/g, '/'));
      rangeEnd = jalaliUtils.parseJalaliDateString(String(endDate).replace(/-/g, '/'));
      if (rangeEnd) rangeEnd.setHours(23, 59, 59, 999);
    } else if (year) {
      const y = parseInt(year, 10);
      const m = month ? parseInt(month, 10) : null;
      const d = day ? parseInt(day, 10) : null;
      if (timeRange === 'day' && m && d) {
        rangeStart = jalaliUtils.parseJalaliDateString(`${y}/${String(m).padStart(2, '0')}/${String(d).padStart(2, '0')}`);
        rangeEnd = rangeStart ? new Date(rangeStart) : null;
        if (rangeEnd) rangeEnd.setHours(23, 59, 59, 999);
      } else if (m) {
        rangeStart = jalaliUtils.parseJalaliDateString(`${y}/${String(m).padStart(2, '0')}/01`);
        const lastDay = m <= 6 ? 31 : m <= 11 ? 30 : 29;
        rangeEnd = jalaliUtils.parseJalaliDateString(
          `${y}/${String(m).padStart(2, '0')}/${String(lastDay).padStart(2, '0')}`
        );
        if (rangeEnd) rangeEnd.setHours(23, 59, 59, 999);
      } else {
        rangeStart = jalaliUtils.parseJalaliDateString(`${y}/01/01`);
        rangeEnd = jalaliUtils.parseJalaliDateString(`${y}/12/29`);
        if (rangeEnd) rangeEnd.setHours(23, 59, 59, 999);
      }
    }

    if (!rangeStart || !rangeEnd) {
      return res.status(400).json({ message: 'بازه تاریخ الزامی است.' });
    }

    const startJalali = jalaliUtils.formatJalali(rangeStart);
    const endJalali = jalaliUtils.formatJalali(rangeEnd);
    const startJalaliDash = startJalali.replace(/\//g, '-');
    const endJalaliDash = endJalali.replace(/\//g, '-');

    const params = [city];
    let paramIdx = 2;
    let lineTypeFilter = '';
    if (lineType) {
      lineTypeFilter = `AND fa.line_type = $${paramIdx}`;
      params.push(lineType);
      paramIdx += 1;
    }

    let repNameFilter = '';
    if (representativeName) {
      repNameFilter = `AND (
        COALESCE(NULLIF(fd_filter.representative_name, ''), 'پخش') = $${paramIdx}
        OR ($${paramIdx} = 'پخش' AND (fd_filter.representative_name IS NULL OR fd_filter.representative_name = ''))
      )`;
      params.push(representativeName);
      paramIdx += 1;
    }

    const query = `
      SELECT
        fa.id,
        fa.announcement_code,
        CAST(fa.loading_date AS TEXT) AS loading_date,
        fa.created_at AS announced_at,
        fa.line_type,
        fa.assignment_type,
        COALESCE(fa.total_freight_cost, 0)::float AS total_freight_cost,
        fa.assignment_finalized_at,
        COALESCE(d.id, pd.id) AS driver_id,
        COALESCE(d.name, pd.name) AS driver_name,
        COALESCE(d.employee_id, pd.driver_smart_id) AS driver_employee_id,
        COALESCE(d.mobile, d.work_phone, d.home_phone, pd.mobile) AS driver_phone,
        COALESCE(v.id, pv.id) AS vehicle_id,
        COALESCE(v.plate_part1, pv.plate_part1) AS plate_part1,
        COALESCE(v.plate_letter, pv.plate_letter) AS plate_letter,
        COALESCE(v.plate_part2, pv.plate_part2) AS plate_part2,
        COALESCE(v.plate_city_code, pv.plate_city_code) AS plate_city_code,
        COALESCE(v.brand, NULL) AS vehicle_make,
        COALESCE(v.model, pv.vehicle_type) AS vehicle_model,
        COALESCE(NULLIF(TRIM(fa.vehicle_type), ''), 'نامشخص') AS announcement_vehicle_type,
        fd.id AS destination_id,
        fd.city AS destination_city,
        COALESCE(fd.freight_cost, 0) AS freight_cost,
        COALESCE(fd.sort_order, 999999) AS sort_order,
        fd.created_at AS dest_created_at,
        LOWER(COALESCE(NULLIF(TRIM(fd_filter.representative_type), ''), NULLIF(TRIM(fa.representative_type), ''), 'agent')) AS filter_representative_type,
        fd_filter.city AS filter_city,
        (
          SELECT dr.province
          FROM dispatch_routes dr
          WHERE TRIM(dr.city) = TRIM(fd_filter.city)
          ORDER BY dr.id ASC
          LIMIT 1
        ) AS province
      FROM freight_announcements fa
      INNER JOIN freight_destinations fd_filter ON fd_filter.freight_announcement_id = fa.id
      INNER JOIN freight_destinations fd ON fd.freight_announcement_id = fa.id
      LEFT JOIN drivers d ON fa.assigned_driver_id = d.id
      LEFT JOIN vehicles v ON fa.assigned_vehicle_id = v.id
      LEFT JOIN personal_drivers pd ON fa.assigned_driver_id = pd.id
      LEFT JOIN personal_vehicles pv ON fa.assigned_vehicle_id = pv.id
      WHERE fd_filter.city = $1
        AND fa.status = 'Finalized'
        AND COALESCE(fa.finance_disposition, '') <> 'rejected'
        AND fa.assignment_type IS NOT NULL
        ${repNameFilter}
        ${lineTypeFilter}
      ORDER BY fa.id, COALESCE(fd.sort_order, 999999) ASC, fd.created_at ASC
    `;

    const { rows } = await pool.query(query, params);

    const provinceList = String(provinces || '')
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    const repTypeList = String(representativeTypes || '')
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    const vehicleTypeList = String(vehicleTypes || '')
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    const normalizeRepType = (t) => {
      const v = String(t || '').toLowerCase();
      if (v === 'distributor' || v === 'distribution' || v === 'پخش') return 'distributor';
      if (v === 'depot' || v === 'دپو') return 'depot';
      if (v === 'organizational' || v === 'سازمانی') return 'organizational';
      if (v === 'agent' || v === 'representative' || v === 'نماینده') return 'agent';
      return v || 'agent';
    };

    const isAnnInDateRange = (row) => {
      if (row.assignment_finalized_at) {
        const d = new Date(row.assignment_finalized_at);
        if (Number.isNaN(d.getTime())) return false;
        return d >= rangeStart && d <= rangeEnd;
      }
      const ld = String(row.loading_date || '').trim();
      if (!ld) return false;
      return (
        (ld >= startJalali && ld <= endJalali) ||
        (ld >= startJalaliDash && ld <= endJalaliDash)
      );
    };

    const announcementMap = new Map();

    for (const row of rows) {
      if (!isAnnInDateRange(row)) continue;

      const repType = normalizeRepType(row.filter_representative_type);
      if (repTypeList.length > 0 && !repTypeList.includes(repType)) continue;

      const vehicleType = String(row.announcement_vehicle_type || 'نامشخص').trim() || 'نامشخص';
      if (vehicleTypeList.length > 0 && !vehicleTypeList.includes(vehicleType)) continue;

      const province = row.province || 'نامشخص';
      if (provinceList.length > 0 && !provinceList.includes(province)) continue;

      const annId = row.id;
      if (!announcementMap.has(annId)) {
        let finalizedAtJalali = null;
        if (row.assignment_finalized_at) {
          try {
            finalizedAtJalali = jalaliUtils.timestampToJalaliDate(new Date(row.assignment_finalized_at));
          } catch (err) {
            console.error('❌ [RepresentativeDetails] Error converting finalized_at:', err);
          }
        }

        let announcedAtJalali = null;
        if (row.announced_at) {
          try {
            announcedAtJalali = jalaliUtils.timestampToJalaliDate(new Date(row.announced_at));
          } catch (err) {
            console.error('❌ [RepresentativeDetails] Error converting announced_at:', err);
          }
        }

        let loadingDate = null;
        try {
          loadingDate = row.loading_date ? normalizeJalaliDate(row.loading_date) : null;
        } catch (err) {
          loadingDate = row.loading_date || null;
        }

        announcementMap.set(annId, {
          id: annId,
          announcementCode: row.announcement_code,
          loadingDate,
          announcedAt: announcedAtJalali,
          lineType: row.line_type,
          assignmentType: row.assignment_type,
          totalFreightCost: Math.round(Number(row.total_freight_cost) || 0),
          destinationFreightCost: 0,
          visitCount: 0,
          assignedAt: finalizedAtJalali || loadingDate,
          driver: row.driver_id
            ? {
                id: row.driver_id,
                name: row.driver_name,
                employeeId: row.driver_employee_id,
                phone: row.driver_phone,
              }
            : null,
          vehicle: row.vehicle_id
            ? {
                id: row.vehicle_id,
                plateNumber: {
                  part1: row.plate_part1,
                  letter: row.plate_letter,
                  part2: row.plate_part2,
                  cityCode: row.plate_city_code,
                },
                make: row.vehicle_make,
                model: row.vehicle_model,
              }
            : null,
          destinations: [],
        });
      }

      const announcement = announcementMap.get(annId);
      const destCity = row.destination_city || null;
      const destCost = parseFloat(row.freight_cost) || 0;
      const existingDest = announcement.destinations.find((d) => d.id === row.destination_id);
      if (!existingDest && destCity) {
        announcement.destinations.push({
          id: row.destination_id || null,
          city: destCity,
          freightCost: destCost,
        });
        if (destCity === city) {
          announcement.destinationFreightCost += Math.round(destCost);
        }
      }
    }

    const details = Array.from(announcementMap.values()).map((detail) => {
      detail.visitCount = detail.destinations.length;
      return detail;
    });

    console.log('✅ [RepresentativeDetails] Found', details.length, 'tours');
    res.json(details);
  } catch (error) {
    console.error('❌ [RepresentativeDetails] Error:', error);
    res.status(500).json({
      message: 'Internal server error while fetching representative details.',
      error: error.message,
    });
  }
}

/**
 * آمار شهرها بر اساس شهر
 * برای ترابری‌ها: لیست شهرها با تعداد ارسال، تعداد شرکتی/شخصی، مبلغ کرایه، تعداد بارنامه‌های پرداخت نشده
 */
async function getCityStatistics(req, res) {
  try {
    const { year, month, day, timeRange = 'month' } = req.query;
    
    console.log('📊 [CityStatistics] Request:', { year, month, day, timeRange });
    
    // ساخت dateFilter بر اساس timeRange
    let dateFilter = '';
    const dateParams = [];
    let paramIdx = 1;
    
    if (timeRange === 'day' && year && month) {
      // آمار روزانه تاریخی
      if (day) {
        const dayStr = day.padStart(2, '0');
        dateFilter = `AND (CAST(fa.loading_date AS TEXT) LIKE $${paramIdx} OR CAST(fa.loading_date AS TEXT) LIKE $${paramIdx + 1})`;
        dateParams.push(`${year}-${month}-${dayStr}`);
        dateParams.push(`${year}/${month}/${dayStr}`);
        paramIdx += 2;
      } else {
        // تمام روزهای ماه
        dateFilter = `AND (CAST(fa.loading_date AS TEXT) LIKE $${paramIdx} OR CAST(fa.loading_date AS TEXT) LIKE $${paramIdx + 1})`;
        dateParams.push(`${year}-${month}-%`);
        dateParams.push(`${year}/${month}/%`);
        paramIdx += 2;
      }
    } else if (timeRange === 'month' && year) {
      if (month) {
        // ماه خاص
        const monthStr = month.padStart(2, '0');
        dateFilter = `AND (CAST(fa.loading_date AS TEXT) LIKE $${paramIdx} OR CAST(fa.loading_date AS TEXT) LIKE $${paramIdx + 1})`;
        dateParams.push(`${year}-${monthStr}-%`);
        dateParams.push(`${year}/${monthStr}/%`);
        paramIdx += 2;
      } else {
        // تمام ماه‌های سال
        dateFilter = `AND (CAST(fa.loading_date AS TEXT) LIKE $${paramIdx} OR CAST(fa.loading_date AS TEXT) LIKE $${paramIdx + 1})`;
        dateParams.push(`${year}-%`);
        dateParams.push(`${year}/%`);
        paramIdx += 2;
      }
    } else if (timeRange === 'year' && year) {
      dateFilter = `AND (CAST(fa.loading_date AS TEXT) LIKE $${paramIdx} OR CAST(fa.loading_date AS TEXT) LIKE $${paramIdx + 1})`;
      dateParams.push(`${year}-%`);
      dateParams.push(`${year}/%`);
      paramIdx += 2;
    }
    
    // فیلتر status: فقط بارهایی که تخصیص دارند یا finalized/leftover هستند
    const statusFilter = `AND fa.status NOT IN ('Draft', 'PendingManagerApproval', 'Rejected', 'در انتظار تایید مدیر')`;
    
    // کوئری اصلی: آمار بر اساس شهر - فقط تخصیص‌ها را می‌شمارد
    // منطق پرداخت نشده: اگر freight_transaction وجود دارد و is_paid = false است، یا اگر freight_transaction وجود ندارد اما freight_cost > 0 و personal است
    // برای assignment_type null: اگر assigned_driver_id دارد اما assignment_type null است، در شرکتی شمارش می‌شود
    // مهم: استفاده از fd.freight_cost (کرایه هر مقصد) به جای fa.total_freight_cost (کرایه کل)
    const query = `
      SELECT 
        fd.city,
        COALESCE(MAX(fd.representative_name), '') as representative_name,
        COUNT(DISTINCT CASE WHEN fa.assigned_driver_id IS NOT NULL THEN fa.id END) as total_freights,
        COUNT(DISTINCT CASE 
          WHEN fa.assigned_driver_id IS NOT NULL 
          AND (fa.assignment_type = 'company' OR fa.assignment_type IS NULL)
          THEN fa.id 
        END) as company_count,
        COUNT(DISTINCT CASE WHEN fa.assignment_type = 'personal' AND fa.assigned_driver_id IS NOT NULL THEN fa.id END) as personal_count,
        COALESCE(SUM(CASE WHEN fa.assignment_type = 'personal' AND fa.assigned_driver_id IS NOT NULL THEN COALESCE(fd.freight_cost, 0) ELSE 0 END), 0) as total_personal_freight_cost,
        COUNT(DISTINCT CASE 
          WHEN fa.assigned_driver_id IS NOT NULL 
          AND fa.assignment_type = 'personal'
          AND COALESCE(fd.freight_cost, 0) > 0
          AND (
            (EXISTS (SELECT 1 FROM freight_transactions ft2 WHERE ft2.announcement_id = fa.id AND ft2.is_paid = false))
            OR (NOT EXISTS (SELECT 1 FROM freight_transactions ft3 WHERE ft3.announcement_id = fa.id))
          )
          THEN fd.id 
        END) as unpaid_invoice_count,
        COALESCE(SUM(CASE 
          WHEN fa.assigned_driver_id IS NOT NULL 
          AND fa.assignment_type = 'personal'
          AND COALESCE(fd.freight_cost, 0) > 0
          AND (
            (EXISTS (SELECT 1 FROM freight_transactions ft2 WHERE ft2.announcement_id = fa.id AND ft2.is_paid = false))
            OR (NOT EXISTS (SELECT 1 FROM freight_transactions ft3 WHERE ft3.announcement_id = fa.id))
          )
          THEN COALESCE(fd.freight_cost, 0)
          ELSE 0 
        END), 0) as unpaid_amount
      FROM freight_destinations fd
      INNER JOIN freight_announcements fa ON fd.freight_announcement_id = fa.id
      WHERE fd.city IS NOT NULL AND fd.city != ''
        AND fa.assigned_driver_id IS NOT NULL
        ${dateFilter}
        ${statusFilter}
      GROUP BY fd.city
      ORDER BY total_freights DESC, fd.city ASC
    `;
    
    console.log('📊 [CityStatistics] Query:', query);
    console.log('📊 [CityStatistics] Params:', dateParams);
    
    const { rows } = await pool.query(query, dateParams);
    
    console.log('✅ [CityStatistics] Found', rows.length, 'cities');
    
    const statistics = rows.map(row => ({
      city: row.city,
      representativeName: row.representative_name || '',
      totalFreights: parseInt(row.total_freights) || 0,
      companyCount: parseInt(row.company_count) || 0,
      personalCount: parseInt(row.personal_count) || 0,
      totalPersonalFreightCost: parseFloat(row.total_personal_freight_cost) || 0,
      unpaidInvoiceCount: parseInt(row.unpaid_invoice_count) || 0,
      unpaidAmount: parseFloat(row.unpaid_amount) || 0
    }));
    
    res.json(statistics);
  } catch (error) {
    console.error('❌ [CityStatistics] Error:', error);
    res.status(500).json({ message: 'Internal server error while fetching city statistics.', error: error.message });
  }
}

/**
 * جزئیات تخصیص‌های خودرو برای یک شهر خاص
 */
async function getCityDetails(req, res) {
  try {
    const { city, year, month, day, timeRange = 'month' } = req.query;
    
    if (!city) {
      return res.status(400).json({ message: 'city is required' });
    }
    
    console.log('📊 [CityDetails] Request:', { city, year, month, day, timeRange });
    
    // ساخت dateFilter
    let dateFilter = '';
    const dateParams = [city];
    let paramIdx = 2;
    
    if (timeRange === 'day' && year && month) {
      if (day) {
        const dayStr = day.padStart(2, '0');
        dateFilter = `AND (CAST(fa.loading_date AS TEXT) LIKE $${paramIdx} OR CAST(fa.loading_date AS TEXT) LIKE $${paramIdx + 1})`;
        dateParams.push(`${year}-${month}-${dayStr}`, `${year}/${month}/${dayStr}`);
        paramIdx += 2;
      } else {
        dateFilter = `AND (CAST(fa.loading_date AS TEXT) LIKE $${paramIdx} OR CAST(fa.loading_date AS TEXT) LIKE $${paramIdx + 1})`;
        dateParams.push(`${year}-${month}-%`, `${year}/${month}/%`);
        paramIdx += 2;
      }
    } else if (timeRange === 'month' && year) {
      if (month) {
        const monthStr = month.padStart(2, '0');
        dateFilter = `AND (CAST(fa.loading_date AS TEXT) LIKE $${paramIdx} OR CAST(fa.loading_date AS TEXT) LIKE $${paramIdx + 1})`;
        dateParams.push(`${year}-${monthStr}-%`, `${year}/${monthStr}/%`);
        paramIdx += 2;
      } else {
        dateFilter = `AND (CAST(fa.loading_date AS TEXT) LIKE $${paramIdx} OR CAST(fa.loading_date AS TEXT) LIKE $${paramIdx + 1})`;
        dateParams.push(`${year}-%`, `${year}/%`);
        paramIdx += 2;
      }
    } else if (timeRange === 'year' && year) {
      dateFilter = `AND (CAST(fa.loading_date AS TEXT) LIKE $${paramIdx} OR CAST(fa.loading_date AS TEXT) LIKE $${paramIdx + 1})`;
      dateParams.push(`${year}-%`, `${year}/%`);
      paramIdx += 2;
    }
    
    const statusFilter = `AND fa.status NOT IN ('Draft', 'PendingManagerApproval', 'Rejected', 'در انتظار تایید مدیر')`;
    
    // کوئری برای گرفتن جزئیات تخصیص‌ها
    // مهم: استفاده از fd.freight_cost (کرایه هر مقصد) به جای fa.total_freight_cost (کرایه کل)
    const query = `
      SELECT 
        fa.id,
        fd.id as destination_id,
        fa.announcement_code,
        CAST(fa.loading_date AS TEXT) as loading_date,
        fa.line_type,
        fa.assignment_type,
        COALESCE(fd.freight_cost, 0) as freight_cost,
        (
          SELECT MIN(fah.created_at) 
          FROM freight_announcement_history fah 
          WHERE fah.freight_announcement_id = fa.id 
            AND fah.action = 'ASSIGNED'
          LIMIT 1
        ) as assigned_at,
        d.id as driver_id,
        d.name as driver_name,
        d.employee_id as driver_employee_id,
        COALESCE(d.mobile, d.work_phone, d.home_phone) as driver_phone,
        v.id as vehicle_id,
        v.plate_part1,
        v.plate_letter,
        v.plate_part2,
        v.plate_city_code,
        v.brand as vehicle_make,
        v.model as vehicle_model,
        fd.representative_name
      FROM freight_destinations fd
      INNER JOIN freight_announcements fa ON fd.freight_announcement_id = fa.id
      LEFT JOIN drivers d ON fa.assigned_driver_id = d.id
      LEFT JOIN vehicles v ON fa.assigned_vehicle_id = v.id
      WHERE fd.city = $1 
        AND fa.assigned_driver_id IS NOT NULL
        ${dateFilter}
        ${statusFilter}
      ORDER BY fa.loading_date DESC, fa.created_at DESC
    `;
    
    console.log('📊 [CityDetails] Query:', query);
    console.log('📊 [CityDetails] Params:', dateParams);
    
    const { rows } = await pool.query(query, dateParams);
    
    const jalaliUtils = require('../utils/jalali');
    
    const details = rows.map(row => {
      let assignedAtJalali = null;
      if (row.assigned_at) {
        try {
          const assignedAtDate = new Date(row.assigned_at);
          assignedAtJalali = jalaliUtils.timestampToJalaliDate(assignedAtDate);
        } catch (err) {
          console.error('❌ [CityDetails] Error converting assigned_at:', err);
        }
      }
      
      let loadingDate = null;
      try {
        loadingDate = row.loading_date ? normalizeJalaliDate(row.loading_date) : null;
      } catch (err) {
        console.error('❌ [CityDetails] Error normalizing loading_date:', err);
        loadingDate = row.loading_date || null;
      }
      
      return {
        id: row.id,
        destinationId: row.destination_id,
        announcementCode: row.announcement_code,
        loadingDate: loadingDate,
        lineType: row.line_type,
        assignmentType: row.assignment_type,
        totalFreightCost: parseFloat(row.freight_cost) || 0, // استفاده از کرایه مقصد خاص
        assignedAt: assignedAtJalali,
        driver: row.driver_id ? {
          id: row.driver_id,
          name: row.driver_name,
          employeeId: row.driver_employee_id,
          phone: row.driver_phone
        } : null,
        vehicle: row.vehicle_id ? {
          id: row.vehicle_id,
          plateNumber: {
            part1: row.plate_part1,
            letter: row.plate_letter,
            part2: row.plate_part2,
            cityCode: row.plate_city_code
          },
          make: row.vehicle_make,
          model: row.vehicle_model
        } : null,
        representativeName: row.representative_name || ''
      };
    });
    
    console.log('✅ [CityDetails] Found', details.length, 'assignments');
    
    res.json(details);
  } catch (error) {
    console.error('❌ [CityDetails] Error:', error);
    res.status(500).json({ message: 'Internal server error while fetching city details.', error: error.message });
  }
}

async function getLineAnalytics(req, res) {
  try {
    const supportedLineTypes = allLineTypeSqlValues();
    
    // پشتیبانی از فرمت جدید (بازه تاریخ) یا فرمت قدیمی (year/month)
    const { year, month, timeRange = 'month', startYear, startMonth, startDay, endYear, endMonth, endDay } = req.query;
    
    let parsedYear, parsedMonth, earliestStart, latestEndExclusive, periods;
    
    // اگر پارامترهای جدید موجود باشند، از آنها استفاده کن
    if (startYear && startMonth && endYear && endMonth) {
      const startY = parseInt(startYear, 10);
      const startM = parseInt(startMonth, 10);
      const startD = parseInt(startDay || '1', 10);
      const endY = parseInt(endYear, 10);
      const endM = parseInt(endMonth, 10);
      const endD = parseInt(endDay || '30', 10);
      
      if (!startY || !startM || !endY || !endM) {
        return res.status(400).json({ message: 'startYear, startMonth, endYear, endMonth are required for line analytics with date range.' });
      }
      
      earliestStart = jalaliDateToDate(startY, startM, startD);
      // آخرین روز ماه را محاسبه کن
      const lastDayOfMonth = endM <= 6 ? 31 : (endM === 12 ? 30 : 30);
      const actualEndDay = endD || lastDayOfMonth;
      const endDate = jalaliDateToDate(endY, endM, actualEndDay);
      // یک روز بعد برای endExclusive
      latestEndExclusive = new Date(endDate);
      latestEndExclusive.setDate(latestEndExclusive.getDate() + 1);
      
      parsedYear = startY;
      parsedMonth = startM;
      
      // فقط یک period برای دوره انتخابی
      periods = [{
        key: 'current',
        label: 'دوره انتخابی',
        start: earliestStart,
        endExclusive: latestEndExclusive,
        jalali: { year: startY, month: startM }
      }];
    } else {
      // فرمت قدیمی (backward compatibility)
      parsedYear = parseInt(year, 10);
      parsedMonth = parseInt(month, 10);

      if (!parsedYear || !parsedMonth) {
        return res.status(400).json({ message: 'year and month are required for line analytics (or use startYear/startMonth/endYear/endMonth).' });
      }

      const periodDefinitions = [
        { key: 'current', label: 'دوره انتخابی', offset: 0 },
        { key: 'm1', label: '۱ ماه قبل', offset: -1 },
        { key: 'm3', label: '۳ ماه قبل', offset: -3 },
        { key: 'm6', label: '۶ ماه قبل', offset: -6 },
        { key: 'm9', label: '۹ ماه قبل', offset: -9 },
        { key: 'm12', label: '۱۲ ماه قبل', offset: -12 }
      ];

      periods = periodDefinitions.map(def => {
        const range = getJalaliMonthRange(parsedYear, parsedMonth, def.offset);
        return {
          ...def,
          start: range.start,
          endExclusive: range.endExclusive,
          jalali: range.jalali
        };
      });

      earliestStart = periods.reduce((min, period) => (period.start < min ? period.start : min), periods[0].start);
      latestEndExclusive = periods[0].endExclusive;
    }

    console.log('📊 [getLineAnalytics] Periods:', periods.map(p => ({
      key: p.key,
      label: p.label,
      start: p.start.toISOString(),
      endExclusive: p.endExclusive.toISOString(),
    })));

    const analyticsQuery = `
      SELECT
        fa.id AS announcement_id,
        fa.loading_date,
        CAST(fa.loading_date AS TEXT) AS loading_date_text,
        fa.line_type,
        fa.vehicle_type,
        fa.assignment_type,
        fa.cargo_value,
        fa.carton_count,
        fd.id AS destination_id,
        fd.city,
        fd.representative_name,
        fd.freight_cost,
        fd.tonnage,
        fd.created_at AS destination_created_at
      FROM freight_destinations fd
      INNER JOIN freight_announcements fa ON fd.freight_announcement_id = fa.id
      WHERE fa.assignment_type = 'personal'
        AND fa.assigned_driver_id IS NOT NULL
        AND fa.status NOT IN ('Draft', 'PendingManagerApproval', 'Rejected', 'در انتظار تایید مدیر')
        AND fa.line_type = ANY($1)
    `;

    console.log('📊 [getLineAnalytics] Running query for line types:', supportedLineTypes);
    const { rows } = await pool.query(analyticsQuery, [supportedLineTypes]);
    console.log(`📊 [getLineAnalytics] Query returned ${rows.length} destination rows`);

    const announcements = new Map();
    let skippedOutOfRange = 0;
    let skippedNoLineType = 0;
    let skippedUnsupportedLine = 0;

    rows.forEach(row => {
      let loadingDate = null;
      let jalaliString = null;

      if (row.loading_date_text && typeof row.loading_date_text === 'string') {
        jalaliString = row.loading_date_text;
      } else if (typeof row.loading_date === 'string') {
        jalaliString = row.loading_date;
      }

      if (jalaliString) {
        const withoutTime = jalaliString.split('T')[0];
        const normalized = withoutTime.replace(/-/g, '/');
        loadingDate = parseJalaliDateString(normalized);
      }

      if (!loadingDate && row.loading_date instanceof Date) {
        // به عنوان آخرین تلاش، از تاریخ میلادی ذخیره‌شده استفاده می‌کنیم
        // اما قبل از آن آن را به شمسی تبدیل و دوباره به میلادی برمی‌گردانیم تا در بازه صحیح مقایسه شود
        const jalaliFromTimestamp = timestampToJalaliDate(row.loading_date);
        if (jalaliFromTimestamp) {
          loadingDate = parseJalaliDateString(jalaliFromTimestamp);
        }
      }

      if (!loadingDate || loadingDate < earliestStart || loadingDate >= latestEndExclusive) {
        console.log('⚠️ [getLineAnalytics] Skipping destination for out-of-range date:', {
          announcementId: row.announcement_id,
          lineType: row.line_type,
          vehicleType: row.vehicle_type,
          loadingDateRaw: row.loading_date,
          loadingDateText: row.loading_date_text,
          parsedDate: loadingDate ? loadingDate.toISOString() : null,
          earliestStart: earliestStart.toISOString(),
          latestEndExclusive: latestEndExclusive.toISOString()
        });
        skippedOutOfRange += 1;
        return;
      }

      const lineKey = normalizeFreightLineTypeKey(row.line_type);
      if (!['IceCream', 'Dairy', 'Ambient'].includes(lineKey)) {
        skippedUnsupportedLine += 1;
        return;
      }
      const lineType = formatFreightLineTypeFa(lineKey);

      const announcementId = row.announcement_id;
      let announcement = announcements.get(announcementId);
      if (!announcement) {
        announcement = {
          id: announcementId,
          lineType,
          vehicleType: row.vehicle_type || 'نامشخص',
          loadingDate,
          loadingDateRaw: row.loading_date_text || row.loading_date,
          cargoValue: row.cargo_value ? Number(row.cargo_value) : 0,
          cartonCount: row.carton_count ? Number(row.carton_count) : null,
          destinations: []
        };
        announcements.set(announcementId, announcement);
      }

      announcement.destinations.push({
        id: row.destination_id,
        city: row.city || 'نامشخص',
        representativeName: row.representative_name || null,
        freightCost: row.freight_cost ? Number(row.freight_cost) : 0,
        tonnage: row.tonnage ? Number(row.tonnage) : 0,
        createdAt: row.destination_created_at ? new Date(row.destination_created_at) : null
      });
    });

    console.log(`📊 [getLineAnalytics] Built ${announcements.size} announcements, skippedOutOfRange=${skippedOutOfRange}, skippedUnsupportedLine=${skippedUnsupportedLine}`);

    const combinations = new Map();
    let skippedNoFreight = 0;
    let skippedNoUnits = 0;

    announcements.forEach(announcement => {
      if (!announcement.destinations || announcement.destinations.length === 0) {
        return;
      }

      const sortedDestinations = [...announcement.destinations].sort((a, b) => {
        const timeA = a.createdAt ? a.createdAt.getTime() : 0;
        const timeB = b.createdAt ? b.createdAt.getTime() : 0;
        if (timeA === timeB) {
          return String(a.id).localeCompare(String(b.id));
        }
        return timeA - timeB;
      });

      const finalDestination = sortedDestinations[sortedDestinations.length - 1];
      const finalFreight = finalDestination.freightCost || 0;
      if (finalFreight <= 0) {
        skippedNoFreight += 1;
        return;
      }

      let unitType = 'ton';
      let totalUnits = 0;
      if (announcement.lineType === 'بستنی') {
        unitType = 'carton';
        totalUnits = announcement.cartonCount ? Number(announcement.cartonCount) : 0;
      } else {
        totalUnits = sortedDestinations.reduce((sum, dest) => sum + (dest.tonnage || 0), 0);
      }

      if (!totalUnits || totalUnits <= 0) {
        skippedNoUnits += 1;
        return;
      }

      const perUnitCost = finalFreight / totalUnits;
      const perCargoPercent = announcement.cargoValue ? (finalFreight / announcement.cargoValue) * 100 : null;
      const combinationKey = `${announcement.lineType}__${announcement.vehicleType || 'نامشخص'}__${finalDestination.city || 'نامشخص'}`;

      let combination = combinations.get(combinationKey);
      if (!combination) {
        combination = {
          lineType: announcement.lineType,
          vehicleType: announcement.vehicleType || 'نامشخص',
          destinationCity: finalDestination.city || 'نامشخص',
          unitType,
          records: []
        };
        combinations.set(combinationKey, combination);
      }

      combination.records.push({
        loadingDate: announcement.loadingDate,
        unitCost: perUnitCost,
        perCargoPercent,
        finalFreight,
        totalUnits,
        destinationCount: sortedDestinations.length
      });
    });

    console.log(`📊 [getLineAnalytics] Built ${combinations.size} combinations, skippedNoFreight=${skippedNoFreight}, skippedNoUnits=${skippedNoUnits}`);

    const results = [];

    combinations.forEach(combination => {
      const periodStats = {};

      periods.forEach(period => {
        const periodRecords = combination.records.filter(record => record.loadingDate >= period.start && record.loadingDate < period.endExclusive);
        if (periodRecords.length === 0) {
          periodStats[period.key] = null;
          return;
        }

        const unitCosts = periodRecords.map(r => r.unitCost).filter(Number.isFinite);
        const perCargoValues = periodRecords.map(r => r.perCargoPercent).filter(Number.isFinite);
        const destinationCounts = periodRecords.map(r => r.destinationCount).filter(Number.isFinite);
        const finalFreights = periodRecords.map(r => r.finalFreight).filter(Number.isFinite);

        const totalUnits = periodRecords.reduce((sum, r) => sum + (r.totalUnits || 0), 0);
        const totalFreight = periodRecords.reduce((sum, r) => sum + (r.finalFreight || 0), 0);
        const finalFreightMean = finalFreights.length ? finalFreights.reduce((sum, val) => sum + val, 0) / finalFreights.length : null;

        periodStats[period.key] = {
          sampleSize: periodRecords.length,
          unitCostMode: unitCosts.length ? calculateMode(unitCosts, combination.unitType === 'carton' ? 0 : 2) : null,
          perCargoMode: perCargoValues.length ? calculateMode(perCargoValues, 4) : null,
          finalFreightMode: finalFreights.length ? calculateMode(finalFreights, 0) : null,
          finalFreightMean,
          totalUnits,
          totalFreight,
          destinationCountMedian: destinationCounts.length ? calculateMedian(destinationCounts) : null
        };
      });

      const currentStats = periodStats.current;
      if (!currentStats || currentStats.sampleSize === 0 || currentStats.finalFreightMode === null) {
        return;
      }

      const comparisons = periods.slice(1).map(period => {
        const comparisonStats = periodStats[period.key];
        let changePercent = null;
        if (comparisonStats && comparisonStats.finalFreightMode && comparisonStats.finalFreightMode !== 0) {
          changePercent = ((currentStats.finalFreightMode - comparisonStats.finalFreightMode) / comparisonStats.finalFreightMode) * 100;
        }
        return {
          key: period.key,
          label: period.label,
          modeFare: comparisonStats ? roundNumber(comparisonStats.finalFreightMode, 0) : null,
          changePercent: changePercent !== null ? roundNumber(changePercent, 2) : null,
          sampleSize: comparisonStats ? comparisonStats.sampleSize : 0
        };
      });

      const chartData = periods.map(period => {
        const stats = periodStats[period.key];
        return {
          key: period.key,
          label: period.label,
          meanFare: stats ? roundNumber(stats.finalFreightMean, 0) : null,
          modeFare: stats ? roundNumber(stats.finalFreightMode, 0) : null,
          sampleSize: stats ? stats.sampleSize : 0
        };
      });

      results.push({
        lineType: combination.lineType,
        vehicleType: combination.vehicleType,
        destinationCity: combination.destinationCity,
        unitType: combination.unitType,
        unitLabel: combination.unitType === 'carton' ? 'کارتن' : 'تن',
        current: {
          modeFare: roundNumber(currentStats.finalFreightMode, 0),
          meanFare: roundNumber(currentStats.finalFreightMean, 0),
          modeUnitCost: currentStats.unitCostMode !== null ? roundNumber(currentStats.unitCostMode, 0) : null,
          modePerCargoPercent: currentStats.perCargoMode !== null ? roundNumber(currentStats.perCargoMode, 2) : null,
          totalUnits: roundNumber(currentStats.totalUnits, combination.unitType === 'carton' ? 0 : 2),
          totalFreight: roundNumber(currentStats.totalFreight, 0),
          sampleSize: currentStats.sampleSize,
          destinationCountMedian: currentStats.destinationCountMedian !== null ? roundNumber(currentStats.destinationCountMedian, 0) : null
        },
        comparisons,
        chartData
      });
    });

    results.sort((a, b) => {
      if (a.lineType !== b.lineType) {
        return a.lineType.localeCompare(b.lineType, 'fa');
      }
      if ((a.vehicleType || '') !== (b.vehicleType || '')) {
        return (a.vehicleType || '').localeCompare(b.vehicleType || '', 'fa');
      }
      return (a.destinationCity || '').localeCompare(b.destinationCity || '', 'fa');
    });

    res.json({
      meta: {
        lineTypes: supportedLineTypes,
        year: parsedYear,
        month: parsedMonth,
        timeRange: timeRange || 'month',
        periods: periods.map(period => ({
          key: period.key,
          label: period.label,
          jalali: period.jalali
        }))
      },
      data: results
    });
  } catch (error) {
    console.error('❌ [getLineAnalytics] Error:', error);
    res.status(500).json({ message: 'Internal server error while computing line analytics.', error: error.message });
  }
}

async function searchDispatchRoutes(req, res) {
  try {
    const { q, city, limit } = req.query;
    const trimmed = typeof q === 'string' ? q.trim() : '';
    const cityParam = typeof city === 'string' ? city.trim() : '';
    const maxLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 50);

    let rows;
    if (cityParam) {
      // جستجو بر اساس نام دقیق شهر (برای پیمایش مصوب — نه ILIKE فازی)
      const query = `
        SELECT id,
               province,
               city,
               round_trip_km,
               expected_days,
               approved_allowance,
               route_category,
               distance_category
        FROM dispatch_routes
        WHERE is_active = TRUE
          AND LOWER(TRIM(city)) = LOWER(TRIM($1))
        ORDER BY round_trip_km DESC
        LIMIT $2
      `;
      const { rows: result } = await pool.query(query, [cityParam, maxLimit]);
      rows = result;
    } else if (trimmed) {
      const normalized = `%${trimmed.replace(/\s+/g, '%')}%`;
      const query = `
        SELECT id,
               province,
               city,
               round_trip_km,
               expected_days,
               approved_allowance,
               route_category,
               distance_category
        FROM dispatch_routes
        WHERE is_active = TRUE
          AND city ILIKE $1
        ORDER BY
          city ASC
        LIMIT $2
      `;
      const { rows: result } = await pool.query(query, [normalized, maxLimit]);
      rows = result;
    } else {
      const query = `
        SELECT id,
               province,
               city,
               round_trip_km,
               expected_days,
               approved_allowance,
               route_category,
               distance_category
        FROM dispatch_routes
        WHERE is_active = TRUE
        ORDER BY city ASC
        LIMIT $1
      `;
      const { rows: result } = await pool.query(query, [maxLimit]);
      rows = result;
    }

    const payload = rows.map((row) => ({
      id: row.id,
      province: row.province,
      city: row.city,
      roundTripKm: row.round_trip_km,
      expectedDays: row.expected_days,
      approvedAllowance: row.approved_allowance,
      routeCategory: row.route_category,
      distanceCategory: row.distance_category,
    }));

    res.json(payload);
  } catch (error) {
    console.error('❌ [searchDispatchRoutes] Error:', error);
    res.status(500).json({ message: 'Internal server error while searching dispatch routes.' });
  }
}

/**
 * GET /assignment-statistics - آمار تفصیلی تخصیص (فقط finalized assignments)
 * Query params: startYear, startMonth, startDay, endYear, endMonth, endDay, lineType
 */
async function getAssignmentStatistics(req, res) {
  try {
    const { startYear, startMonth, startDay, endYear, endMonth, endDay, lineType } = req.query;
    
    if (!startYear || !startMonth || !startDay || !endYear || !endMonth || !endDay) {
      return res.status(400).json({ message: 'startYear, startMonth, startDay, endYear, endMonth, endDay are required' });
    }
    
    const jalaliUtils = require('../utils/jalali');
    
    // ساخت تاریخ شروع و پایان
    const startDateStr = `${startYear}/${String(startMonth).padStart(2, '0')}/${String(startDay).padStart(2, '0')}`;
    const endDateStr = `${endYear}/${String(endMonth).padStart(2, '0')}/${String(endDay).padStart(2, '0')}`;
    
    console.log('📊 [AssignmentStatistics] Request:', { startDateStr, endDateStr, lineType });
    
    // محدودیت 12 ماهه
    const startDate = jalaliUtils.jalaliDateToDate(startDateStr);
    const endDate = jalaliUtils.jalaliDateToDate(endDateStr);
    const daysDiff = Math.abs(Math.floor((endDate - startDate) / (1000 * 60 * 60 * 24)));
    const monthsDiff = Math.ceil(daysDiff / 30);
    
    if (monthsDiff > 12) {
      return res.status(400).json({ 
        message: 'بازه زمانی انتخاب شده بیش از 12 ماه است. لطفاً بازه کوچکتری انتخاب کنید.',
        maxMonths: 12,
        selectedMonths: monthsDiff
      });
    }
    
    // ساخت dateFilter برای بازه زمانی
    // استفاده از CAST به TEXT و مقایسه string برای پشتیبانی از هر دو فرمت (با / و با -)
    const startDateStrDash = startDateStr.replace(/\//g, '-');
    const endDateStrDash = endDateStr.replace(/\//g, '-');
    const dateFilter = `AND (
      (CAST(fa.loading_date AS TEXT) >= $1 AND CAST(fa.loading_date AS TEXT) <= $2) OR
      (CAST(fa.loading_date AS TEXT) >= $3 AND CAST(fa.loading_date AS TEXT) <= $4)
    )`;
    const dateParams = [
      startDateStr,
      endDateStr,
      startDateStrDash,
      endDateStrDash
    ];
    
    // فیلتر lineType
    let lineTypeFilter = '';
    let paramIdx = dateParams.length + 1;
    if (lineType && lineType !== 'all') {
      lineTypeFilter = `AND fa.line_type = $${paramIdx++}`;
      dateParams.push(lineType);
    }
    
    // LEFT JOIN LATERAL برای dispatch_assignments
    const lateralJoin = `
      LEFT JOIN LATERAL (
        SELECT assignment_finalized_at
        FROM dispatch_assignments
        WHERE freight_announcement_id = fa.id 
          AND (is_cancelled IS NULL OR is_cancelled = FALSE)
        ORDER BY created_at DESC
        LIMIT 1
      ) da ON true
    `;
    
    // فقط finalized assignments (از freight_announcements یا dispatch_assignments)
    // استفاده از EXISTS به جای COALESCE برای جلوگیری از خطای "missing FROM-clause entry for table da"
    const finalizedCondition = `AND (
      fa.assignment_finalized_at IS NOT NULL 
      OR EXISTS (
        SELECT 1 FROM dispatch_assignments da_check
        WHERE da_check.freight_announcement_id = fa.id
          AND (da_check.is_cancelled IS NULL OR da_check.is_cancelled = FALSE)
          AND da_check.assignment_finalized_at IS NOT NULL
        LIMIT 1
      )
    )`;
    
    // 1. آمار کلی (جمع کل)
    const summaryQuery = `
      SELECT 
        COUNT(*) as total_requests,
        COUNT(CASE WHEN fa.assignment_type = 'company' AND fa.assigned_driver_id IS NOT NULL THEN 1 END) as company_assignments,
        COUNT(CASE WHEN fa.assignment_type = 'personal' AND fa.assigned_driver_id IS NOT NULL THEN 1 END) as personal_assignments,
        COUNT(CASE WHEN fa.assigned_driver_id IS NOT NULL THEN 1 END) as total_assignments
      FROM freight_announcements fa
      ${lateralJoin}
      WHERE 1=1
        ${dateFilter}
        ${lineTypeFilter}
        ${finalizedCondition}
    `;
    
    const summaryResult = await pool.query(summaryQuery, dateParams);
    const summary = summaryResult.rows[0];
    
    const totalRequests = parseInt(summary.total_requests) || 0;
    const companyAssignments = parseInt(summary.company_assignments) || 0;
    const personalAssignments = parseInt(summary.personal_assignments) || 0;
    const totalAssignments = parseInt(summary.total_assignments) || 0;
    const successRate = totalRequests > 0 ? Math.round((totalAssignments / totalRequests) * 100) : 0;
    
    // 2. محاسبه مقایسه با ماه قبل
    const prevMonth = jalaliUtils.shiftJalaliMonth(parseInt(startYear), parseInt(startMonth), -1);
    const prevMonthRange = jalaliUtils.getJalaliMonthRange(prevMonth.year, prevMonth.month);
    
    const prevMonthStartDash = prevMonthRange.startDate.replace(/\//g, '-');
    const prevMonthEndDash = prevMonthRange.endDate.replace(/\//g, '-');
    let prevMonthParamIdx = 1;
    const prevMonthDateFilter = `AND (
      (CAST(fa.loading_date AS TEXT) >= $${prevMonthParamIdx++} AND CAST(fa.loading_date AS TEXT) <= $${prevMonthParamIdx++}) OR
      (CAST(fa.loading_date AS TEXT) >= $${prevMonthParamIdx++} AND CAST(fa.loading_date AS TEXT) <= $${prevMonthParamIdx++})
    )`;
    const prevMonthLineTypeFilter = lineType && lineType !== 'all' ? `AND fa.line_type = $${prevMonthParamIdx++}` : '';
    
    const prevMonthQuery = `
      SELECT 
        COUNT(*) as total_requests,
        COUNT(CASE WHEN fa.assignment_type = 'company' AND fa.assigned_driver_id IS NOT NULL THEN 1 END) as company_assignments,
        COUNT(CASE WHEN fa.assignment_type = 'personal' AND fa.assigned_driver_id IS NOT NULL THEN 1 END) as personal_assignments,
        COUNT(CASE WHEN fa.assigned_driver_id IS NOT NULL THEN 1 END) as total_assignments
      FROM freight_announcements fa
      ${lateralJoin}
      WHERE 1=1
        ${prevMonthDateFilter}
        ${prevMonthLineTypeFilter}
        ${finalizedCondition}
    `;
    
    const prevMonthParams = [
      prevMonthRange.startDate,
      prevMonthRange.endDate,
      prevMonthStartDash,
      prevMonthEndDash,
      ...(lineType && lineType !== 'all' ? [lineType] : [])
    ];
    
    const prevMonthResult = await pool.query(prevMonthQuery, prevMonthParams);
    const prevMonthData = prevMonthResult.rows[0];
    
    const prevMonthTotalRequests = parseInt(prevMonthData.total_requests) || 0;
    const prevMonthCompany = parseInt(prevMonthData.company_assignments) || 0;
    const prevMonthPersonal = parseInt(prevMonthData.personal_assignments) || 0;
    const prevMonthTotal = parseInt(prevMonthData.total_assignments) || 0;
    
    // 3. محاسبه مقایسه با همان ماه سال قبل
    const lastYearMonthRange = jalaliUtils.getJalaliMonthRange(parseInt(startYear) - 1, parseInt(startMonth));
    
    const lastYearStartDash = lastYearMonthRange.startDate.replace(/\//g, '-');
    const lastYearEndDash = lastYearMonthRange.endDate.replace(/\//g, '-');
    let lastYearParamIdx = 1;
    const lastYearDateFilter = `AND (
      (CAST(fa.loading_date AS TEXT) >= $${lastYearParamIdx++} AND CAST(fa.loading_date AS TEXT) <= $${lastYearParamIdx++}) OR
      (CAST(fa.loading_date AS TEXT) >= $${lastYearParamIdx++} AND CAST(fa.loading_date AS TEXT) <= $${lastYearParamIdx++})
    )`;
    const lastYearLineTypeFilter = lineType && lineType !== 'all' ? `AND fa.line_type = $${lastYearParamIdx++}` : '';
    
    const lastYearQuery = `
      SELECT 
        COUNT(*) as total_requests,
        COUNT(CASE WHEN fa.assignment_type = 'company' AND fa.assigned_driver_id IS NOT NULL THEN 1 END) as company_assignments,
        COUNT(CASE WHEN fa.assignment_type = 'personal' AND fa.assigned_driver_id IS NOT NULL THEN 1 END) as personal_assignments,
        COUNT(CASE WHEN fa.assigned_driver_id IS NOT NULL THEN 1 END) as total_assignments
      FROM freight_announcements fa
      ${lateralJoin}
      WHERE 1=1
        ${lastYearDateFilter}
        ${lastYearLineTypeFilter}
        ${finalizedCondition}
    `;
    
    const lastYearParams = [
      lastYearMonthRange.startDate,
      lastYearMonthRange.endDate,
      lastYearStartDash,
      lastYearEndDash,
      ...(lineType && lineType !== 'all' ? [lineType] : [])
    ];
    
    const lastYearResult = await pool.query(lastYearQuery, lastYearParams);
    const lastYearData = lastYearResult.rows[0];
    
    const lastYearTotalRequests = parseInt(lastYearData.total_requests) || 0;
    const lastYearCompany = parseInt(lastYearData.company_assignments) || 0;
    const lastYearPersonal = parseInt(lastYearData.personal_assignments) || 0;
    const lastYearTotal = parseInt(lastYearData.total_assignments) || 0;
    
    // محاسبه درصد تغییر
    const calculateChange = (current, previous) => {
      if (previous === 0) return current > 0 ? { count: current, percent: 100 } : { count: 0, percent: 0 };
      const count = current - previous;
      const percent = Math.round((count / previous) * 100);
      return { count, percent };
    };
    
    const comparisonWithPreviousMonth = {
      totalRequests: calculateChange(totalRequests, prevMonthTotalRequests),
      companyAssignments: calculateChange(companyAssignments, prevMonthCompany),
      personalAssignments: calculateChange(personalAssignments, prevMonthPersonal),
      totalAssignments: calculateChange(totalAssignments, prevMonthTotal),
      successRate: calculateChange(successRate, prevMonthTotal > 0 ? Math.round((prevMonthTotal / prevMonthTotalRequests) * 100) : 0)
    };
    
    const comparisonWithLastYear = {
      totalRequests: calculateChange(totalRequests, lastYearTotalRequests),
      companyAssignments: calculateChange(companyAssignments, lastYearCompany),
      personalAssignments: calculateChange(personalAssignments, lastYearPersonal),
      totalAssignments: calculateChange(totalAssignments, lastYearTotal),
      successRate: calculateChange(successRate, lastYearTotal > 0 ? Math.round((lastYearTotal / lastYearTotalRequests) * 100) : 0)
    };
    
    // 4. آمار تفکیک شده بر اساس زمان (روزانه/ماهانه بر اساس اندازه بازه)
    // همیشه داده‌های روزانه را هم می‌گیریم (برای نمایش در "خلاصه عملکرد روزانه")
    const dailyTimeBasedQuery = `
      SELECT 
        CAST(fa.loading_date AS TEXT) as time_period,
        COUNT(*) as total_requests,
        COUNT(CASE WHEN fa.assignment_type = 'company' AND fa.assigned_driver_id IS NOT NULL THEN 1 END) as company_assignments,
        COUNT(CASE WHEN fa.assignment_type = 'personal' AND fa.assigned_driver_id IS NOT NULL THEN 1 END) as personal_assignments,
        COUNT(CASE WHEN fa.assigned_driver_id IS NOT NULL THEN 1 END) as total_assignments
      FROM freight_announcements fa
      ${lateralJoin}
      WHERE 1=1
        ${dateFilter}
        ${lineTypeFilter}
        ${finalizedCondition}
      GROUP BY CAST(fa.loading_date AS TEXT)
      ORDER BY time_period ASC
    `;
    
    // داده‌های ماهانه (برای نمایش در "خلاصه عملکرد ماهانه" و نمودارها)
    let timeBasedQuery = '';
    let groupBy = '';
    if (monthsDiff <= 1) {
      // اگر بازه زمانی <= 1 ماه است، از داده‌های روزانه استفاده می‌کنیم
      groupBy = "CAST(fa.loading_date AS TEXT)";
      timeBasedQuery = dailyTimeBasedQuery;
    } else {
      // اگر بازه زمانی > 1 ماه است، داده‌های ماهانه را می‌گیریم
      groupBy = "SUBSTRING(CAST(fa.loading_date AS TEXT) FROM 1 FOR 7)";
      timeBasedQuery = `
        SELECT 
          SUBSTRING(CAST(fa.loading_date AS TEXT) FROM 1 FOR 7) as time_period,
          COUNT(*) as total_requests,
          COUNT(CASE WHEN fa.assignment_type = 'company' AND fa.assigned_driver_id IS NOT NULL THEN 1 END) as company_assignments,
          COUNT(CASE WHEN fa.assignment_type = 'personal' AND fa.assigned_driver_id IS NOT NULL THEN 1 END) as personal_assignments,
          COUNT(CASE WHEN fa.assigned_driver_id IS NOT NULL THEN 1 END) as total_assignments
        FROM freight_announcements fa
        ${lateralJoin}
        WHERE 1=1
          ${dateFilter}
          ${lineTypeFilter}
          ${finalizedCondition}
        GROUP BY SUBSTRING(CAST(fa.loading_date AS TEXT) FROM 1 FOR 7)
        ORDER BY time_period ASC
      `;
    }
    
    // اجرای هر دو query
    const [timeBasedResult, dailyTimeBasedResult] = await Promise.all([
      pool.query(timeBasedQuery, dateParams),
      pool.query(dailyTimeBasedQuery, dateParams)
    ]);
    
    // برای محاسبه assignmentByDay و assignmentPercentagesByDay، باید جزئیات تخصیص‌ها را بگیریم
    // Fallback: اگر assigned_at در history پیدا نشد، از da2.created_at (تاریخ تخصیص در dispatch_assignments) استفاده می‌کنیم
    // توجه: در این query از finalizedCondition استفاده نمی‌کنیم چون da وجود ندارد، فقط fa.assignment_finalized_at را چک می‌کنیم
    const detailedQueryFinalizedCondition = `AND fa.assignment_finalized_at IS NOT NULL`;
    const detailedQuery = `
      SELECT 
        fa.id,
        CAST(fa.loading_date AS TEXT) as loading_date,
        fa.assigned_driver_id,
        fa.assignment_type,
        COALESCE(
          (
            SELECT MIN(fah.created_at) 
            FROM freight_announcement_history fah 
            WHERE fah.freight_announcement_id = fa.id 
              AND fah.action = 'ASSIGNED'
            LIMIT 1
          ),
          da2.created_at,
          fa.updated_at
        ) as assigned_at
      FROM freight_announcements fa
      LEFT JOIN LATERAL (
        SELECT MIN(created_at) as created_at
        FROM dispatch_assignments
        WHERE freight_announcement_id = fa.id 
          AND (is_cancelled IS NULL OR is_cancelled = FALSE)
        LIMIT 1
      ) da2 ON true
      WHERE 1=1
        ${dateFilter}
        ${lineTypeFilter}
        ${detailedQueryFinalizedCondition}
        AND fa.assigned_driver_id IS NOT NULL
    `;
    
    const detailedResult = await pool.query(detailedQuery, dateParams);
    
    // محاسبه اطلاعات برای هر time_period (هم برای روزانه و هم برای ماهانه)
    const periodDetailsMap = new Map();
    const dailyPeriodDetailsMap = new Map(); // برای داده‌های روزانه
    
    for (const record of detailedResult.rows) {
      const loadingDateNormalized = record.loading_date?.replace(/-/g, '/');
      if (!loadingDateNormalized) continue;
      
      // همیشه برای روزانه هم محاسبه می‌کنیم
      let dailyTimePeriod = loadingDateNormalized;
      
      // برای ماهانه (اگر لازم باشد)
      let recordTimePeriod = null;
      if (monthsDiff <= 1) {
        recordTimePeriod = dailyTimePeriod;
      } else {
        recordTimePeriod = loadingDateNormalized.substring(0, 7);
      }
      
      // برای روزانه
      if (!dailyPeriodDetailsMap.has(dailyTimePeriod)) {
        dailyPeriodDetailsMap.set(dailyTimePeriod, {
          period: dailyTimePeriod,
          assignedRecords: [],
          assignmentByDay: { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 0, 10: 0, '11+': 0 },
          leftoverFromPrevious: 0
        });
      }
      
      // برای ماهانه (اگر لازم باشد)
      if (recordTimePeriod && !periodDetailsMap.has(recordTimePeriod)) {
        periodDetailsMap.set(recordTimePeriod, {
          period: recordTimePeriod,
          assignedRecords: [],
          assignmentByDay: { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 0, 10: 0, '11+': 0 },
          leftoverFromPrevious: 0
        });
      }
      
      const dailyPeriodDetails = dailyPeriodDetailsMap.get(dailyTimePeriod);
      const periodDetails = recordTimePeriod ? periodDetailsMap.get(recordTimePeriod) : null;
      
      // اگر assigned_driver_id وجود دارد، باید assigned_at را محاسبه کنیم
      if (record.assigned_driver_id) {
        // اگر assigned_at وجود ندارد، از fallback استفاده نمی‌کنیم (چون در query از COALESCE استفاده کردیم)
        // اما اگر هنوز null است، skip می‌کنیم
        if (!record.assigned_at) {
          console.warn(`⚠️ [AssignmentStatistics] No assigned_at found for announcement ${record.id}, skipping assignmentByDay calculation`);
          continue;
        }
        
        const assignedAtDate = new Date(record.assigned_at);
        const assignedAtJalali = jalaliUtils.timestampToJalaliDate(assignedAtDate);
        
        if (assignedAtJalali && loadingDateNormalized) {
          let daysDiff = jalaliUtils.daysDifferenceJalali(loadingDateNormalized, assignedAtJalali);
          
          // اگر daysDiff منفی است (تخصیص قبل از loading_date)، سعی می‌کنیم آن را اصلاح کنیم
          if (daysDiff < 0 && daysDiff >= -2) {
            const loadingMatch = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(loadingDateNormalized);
            const assignedMatch = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(assignedAtJalali);
            if (loadingMatch && assignedMatch) {
              const loadingYear = parseInt(loadingMatch[1], 10);
              const loadingMonth = parseInt(loadingMatch[2], 10);
              const loadingDay = parseInt(loadingMatch[3], 10);
              const assignedYear = parseInt(assignedMatch[1], 10);
              const assignedMonth = parseInt(assignedMatch[2], 10);
              const assignedDay = parseInt(assignedMatch[3], 10);
              if (loadingYear === assignedYear && loadingMonth === assignedMonth) {
                if (loadingDay === assignedDay) {
                  daysDiff = 0;
                } else if (Math.abs(loadingDay - assignedDay) <= 1) {
                  daysDiff = assignedDay > loadingDay ? 1 : 0;
                }
              }
            }
          }
          
          // فقط daysDiff >= 0 را در نظر می‌گیریم (تخصیص در همان روز یا بعد از loading_date)
          if (daysDiff !== null && daysDiff >= 0) {
            const recordData = {
              daysDiff,
              loadingDate: loadingDateNormalized,
              assignedAt: assignedAtJalali
            };
            
            // اضافه کردن به روزانه
            dailyPeriodDetails.assignedRecords.push(recordData);
            if (daysDiff === 0) {
              dailyPeriodDetails.assignmentByDay[0]++;
            } else if (daysDiff === 1) {
              dailyPeriodDetails.assignmentByDay[1]++;
            } else if (daysDiff === 2) {
              dailyPeriodDetails.assignmentByDay[2]++;
            } else if (daysDiff >= 3 && daysDiff <= 10) {
              dailyPeriodDetails.assignmentByDay[daysDiff]++;
            } else if (daysDiff > 10) {
              dailyPeriodDetails.assignmentByDay['11+']++;
            }
            
            // اضافه کردن به ماهانه (اگر لازم باشد)
            if (periodDetails) {
              periodDetails.assignedRecords.push(recordData);
              if (daysDiff === 0) {
                periodDetails.assignmentByDay[0]++;
              } else if (daysDiff === 1) {
                periodDetails.assignmentByDay[1]++;
              } else if (daysDiff === 2) {
                periodDetails.assignmentByDay[2]++;
              } else if (daysDiff >= 3 && daysDiff <= 10) {
                periodDetails.assignmentByDay[daysDiff]++;
              } else if (daysDiff > 10) {
                periodDetails.assignmentByDay['11+']++;
              }
            }
          }
        } else {
          console.warn(`⚠️ [AssignmentStatistics] Could not parse dates for announcement ${record.id}: loadingDate=${loadingDateNormalized}, assignedAtJalali=${assignedAtJalali}`);
        }
      }
    }
    
    // محاسبه داده‌های روزانه (همیشه)
    const dailyTimeBased = dailyTimeBasedResult.rows.map(row => {
      const timePeriod = row.time_period?.replace(/-/g, '/') || row.time_period;
      const periodDetails = dailyPeriodDetailsMap.get(timePeriod) || 
                           dailyPeriodDetailsMap.get(timePeriod.replace(/\//g, '-')) ||
                           dailyPeriodDetailsMap.get(timePeriod.replace(/-/g, '/'));
      
      const totalRequests = parseInt(row.total_requests) || 0;
      const totalAssignments = parseInt(row.total_assignments) || 0;
      const successRate = totalRequests > 0 ? Math.round((totalAssignments / totalRequests) * 100) : 0;
      
      // محاسبه درصد تخصیص در هر روز
      const assignmentPercentagesByDay = {};
      if (periodDetails && periodDetails.assignedRecords.length > 0) {
        const totalAssigned = periodDetails.assignedRecords.length;
        for (const [day, count] of Object.entries(periodDetails.assignmentByDay)) {
          if (count > 0) {
            assignmentPercentagesByDay[day] = Math.round((count / totalAssigned) * 100);
          }
        }
      }
      
      const result = {
        timePeriod,
        totalRequests,
        companyAssignments: parseInt(row.company_assignments) || 0,
        personalAssignments: parseInt(row.personal_assignments) || 0,
        totalAssignments,
        successRate
      };
      
      if (periodDetails) {
        result.leftoverFromPrevious = periodDetails.leftoverFromPrevious;
        result.assignmentByDay = periodDetails.assignmentByDay;
        result.assignmentPercentagesByDay = assignmentPercentagesByDay;
        result.totalAssigned = periodDetails.assignedRecords.length;
      } else {
        result.leftoverFromPrevious = 0;
        result.assignmentByDay = {};
        result.assignmentPercentagesByDay = {};
        result.totalAssigned = 0;
      }
      
      return result;
    });
    
    const timeBased = timeBasedResult.rows.map(row => {
      let timePeriod = row.time_period;
      if (monthsDiff > 1) {
        timePeriod = timePeriod.replace(/-/g, '/').substring(0, 7);
      } else {
        timePeriod = timePeriod.replace(/-/g, '/');
      }
      
      // پیدا کردن periodDetails - برای ماهانه باید همه روزهای آن ماه را جمع کنیم
      let periodDetails = null;
      if (monthsDiff > 1) {
        // برای ماهانه: باید همه periodDetails هایی که با این ماه شروع می‌شوند را جمع کنیم
        const monthPrefix = timePeriod; // مثلاً "1404/08" یا "1404-08"
        const monthPrefixSlash = monthPrefix.replace(/-/g, '/'); // تبدیل به "/"
        const monthPrefixDash = monthPrefix.replace(/\//g, '-'); // تبدیل به "-"
        const aggregatedDetails = {
          period: monthPrefixSlash,
          assignedRecords: [],
          assignmentByDay: { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 0, 10: 0, '11+': 0 },
          leftoverFromPrevious: 0
        };
        
        for (const [key, details] of periodDetailsMap.entries()) {
          // بررسی اینکه آیا key با monthPrefix شروع می‌شود (با هر دو فرمت / و -)
          const keyNormalized = key.replace(/-/g, '/');
          const monthPrefixNormalized = monthPrefixSlash;
          if (keyNormalized.startsWith(monthPrefixNormalized) || key.startsWith(monthPrefixDash)) {
            aggregatedDetails.assignedRecords.push(...details.assignedRecords);
            for (const [day, count] of Object.entries(details.assignmentByDay)) {
              aggregatedDetails.assignmentByDay[day] = (aggregatedDetails.assignmentByDay[day] || 0) + count;
            }
            aggregatedDetails.leftoverFromPrevious += details.leftoverFromPrevious;
          }
        }
        
        if (aggregatedDetails.assignedRecords.length > 0) {
          periodDetails = aggregatedDetails;
        }
      } else {
        // برای روزانه: پیدا کردن periodDetails به صورت مستقیم
        // تلاش با هر دو فرمت / و -
        periodDetails = periodDetailsMap.get(timePeriod) || 
                       periodDetailsMap.get(timePeriod.replace(/\//g, '-')) ||
                       periodDetailsMap.get(timePeriod.replace(/-/g, '/'));
      }
      
      const totalRequests = parseInt(row.total_requests) || 0;
      const totalAssignments = parseInt(row.total_assignments) || 0;
      const successRate = totalRequests > 0 ? Math.round((totalAssignments / totalRequests) * 100) : 0;
      
      // محاسبه درصد تخصیص در هر روز
      const assignmentPercentagesByDay = {};
      if (periodDetails && periodDetails.assignedRecords.length > 0) {
        const totalAssigned = periodDetails.assignedRecords.length;
        for (const [day, count] of Object.entries(periodDetails.assignmentByDay)) {
          if (count > 0) {
            assignmentPercentagesByDay[day] = Math.round((count / totalAssigned) * 100);
          }
        }
      }
      
      const result = {
        timePeriod,
        totalRequests,
        companyAssignments: parseInt(row.company_assignments) || 0,
        personalAssignments: parseInt(row.personal_assignments) || 0,
        totalAssignments,
        successRate
      };
      
      if (periodDetails) {
        result.leftoverFromPrevious = periodDetails.leftoverFromPrevious;
        result.assignmentByDay = periodDetails.assignmentByDay;
        result.assignmentPercentagesByDay = assignmentPercentagesByDay;
        result.totalAssigned = periodDetails.assignedRecords.length;
      } else {
        result.leftoverFromPrevious = 0;
        result.assignmentByDay = {};
        result.assignmentPercentagesByDay = {};
        result.totalAssigned = 0;
      }
      
      return result;
    });
    
    // 5. آمار تفکیک شده بر اساس شهر + پخش/نماینده + نوع خودرو
    const vehicleTypeQuery = `
      SELECT 
        fd.city,
        COALESCE(fd.representative_name, '') as representative_name,
        COALESCE(fa.vehicle_type, 'نامشخص') as vehicle_type,
        COUNT(DISTINCT CASE WHEN fa.assignment_type = 'company' AND fa.assigned_driver_id IS NOT NULL THEN fa.id END) as company_count,
        COUNT(DISTINCT CASE WHEN fa.assignment_type = 'personal' AND fa.assigned_driver_id IS NOT NULL THEN fa.id END) as personal_count,
        COUNT(DISTINCT fa.id) as total_count
      FROM freight_announcements fa
      ${lateralJoin}
      INNER JOIN freight_destinations fd ON fd.freight_announcement_id = fa.id
      WHERE 1=1
        ${dateFilter}
        ${lineTypeFilter}
        ${finalizedCondition}
        AND fd.city IS NOT NULL AND fd.city != ''
      GROUP BY fd.city, fd.representative_name, fa.vehicle_type
      ORDER BY fd.city ASC, fd.representative_name ASC, fa.vehicle_type ASC
    `;
    
    const vehicleTypeResult = await pool.query(vehicleTypeQuery, dateParams);
    const byVehicleType = vehicleTypeResult.rows.map(row => ({
      city: row.city,
      representativeName: row.representative_name || '',
      vehicleType: row.vehicle_type || 'نامشخص',
      companyCount: parseInt(row.company_count) || 0,
      personalCount: parseInt(row.personal_count) || 0,
      totalCount: parseInt(row.total_count) || 0
    }));
    
    // 5.5. آمار نوع خودرو برای ماه قبل (برای مقایسه)
    const prevMonthVehicleTypeQuery = `
      SELECT 
        COALESCE(fa.vehicle_type, 'نامشخص') as vehicle_type,
        COUNT(DISTINCT fa.id) as total_count
      FROM freight_announcements fa
      ${lateralJoin}
      WHERE 1=1
        ${prevMonthDateFilter}
        ${prevMonthLineTypeFilter}
        ${finalizedCondition}
      GROUP BY fa.vehicle_type
    `;
    
    const prevMonthVehicleTypeResult = await pool.query(prevMonthVehicleTypeQuery, prevMonthParams);
    const prevMonthByVehicleType = {};
    prevMonthVehicleTypeResult.rows.forEach(row => {
      prevMonthByVehicleType[row.vehicle_type || 'نامشخص'] = parseInt(row.total_count) || 0;
    });
    
    // 5.6. آمار نوع خودرو برای سال قبل (برای مقایسه)
    const lastYearVehicleTypeQuery = `
      SELECT 
        COALESCE(fa.vehicle_type, 'نامشخص') as vehicle_type,
        COUNT(DISTINCT fa.id) as total_count
      FROM freight_announcements fa
      ${lateralJoin}
      WHERE 1=1
        ${lastYearDateFilter}
        ${lastYearLineTypeFilter}
        ${finalizedCondition}
      GROUP BY fa.vehicle_type
    `;
    
    const lastYearVehicleTypeResult = await pool.query(lastYearVehicleTypeQuery, lastYearParams);
    const lastYearByVehicleType = {};
    lastYearVehicleTypeResult.rows.forEach(row => {
      lastYearByVehicleType[row.vehicle_type || 'نامشخص'] = parseInt(row.total_count) || 0;
    });
    
    // 5.7. محاسبه مقایسه برای هر نوع خودرو (به تفکیک company, personal, total)
    // برای کارت‌های نوع خودرو، باید تعداد اعلام‌بارها را بشماریم، نه تعداد مقاصد
    // پس یک query جداگانه می‌نویسیم که بر اساس vehicle_type و assignment_type گروه‌بندی کند
    const vehicleTypeSummaryQuery = `
      SELECT 
        COALESCE(fa.vehicle_type, 'نامشخص') as vehicle_type,
        COUNT(DISTINCT CASE WHEN fa.assignment_type = 'company' AND fa.assigned_driver_id IS NOT NULL THEN fa.id END) as company_count,
        COUNT(DISTINCT CASE WHEN fa.assignment_type = 'personal' AND fa.assigned_driver_id IS NOT NULL THEN fa.id END) as personal_count,
        COUNT(DISTINCT fa.id) as total_count
      FROM freight_announcements fa
      ${lateralJoin}
      WHERE 1=1
        ${dateFilter}
        ${lineTypeFilter}
        ${finalizedCondition}
      GROUP BY fa.vehicle_type
    `;
    
    const vehicleTypeSummaryResult = await pool.query(vehicleTypeSummaryQuery, dateParams);
    
    const currentByVehicleTypeCompany = {};
    const currentByVehicleTypePersonal = {};
    const currentByVehicleTypeTotal = {};
    
    vehicleTypeSummaryResult.rows.forEach(row => {
      const vt = row.vehicle_type || 'نامشخص';
      currentByVehicleTypeCompany[vt] = parseInt(row.company_count) || 0;
      currentByVehicleTypePersonal[vt] = parseInt(row.personal_count) || 0;
      currentByVehicleTypeTotal[vt] = parseInt(row.total_count) || 0;
    });
    
    // محاسبه آمار ماه قبل و سال قبل برای company و personal
    const prevMonthByVehicleTypeCompany = {};
    const prevMonthByVehicleTypePersonal = {};
    const lastYearByVehicleTypeCompany = {};
    const lastYearByVehicleTypePersonal = {};
    
    // Query برای ماه قبل (company و personal)
    const prevMonthVehicleTypeDetailQuery = `
      SELECT 
        COALESCE(fa.vehicle_type, 'نامشخص') as vehicle_type,
        COUNT(DISTINCT CASE WHEN fa.assignment_type = 'company' AND fa.assigned_driver_id IS NOT NULL THEN fa.id END) as company_count,
        COUNT(DISTINCT CASE WHEN fa.assignment_type = 'personal' AND fa.assigned_driver_id IS NOT NULL THEN fa.id END) as personal_count
      FROM freight_announcements fa
      ${lateralJoin}
      WHERE 1=1
        ${prevMonthDateFilter}
        ${prevMonthLineTypeFilter}
        ${finalizedCondition}
      GROUP BY fa.vehicle_type
    `;
    
    const prevMonthVehicleTypeDetailResult = await pool.query(prevMonthVehicleTypeDetailQuery, prevMonthParams);
    prevMonthVehicleTypeDetailResult.rows.forEach(row => {
      const vt = row.vehicle_type || 'نامشخص';
      prevMonthByVehicleTypeCompany[vt] = parseInt(row.company_count) || 0;
      prevMonthByVehicleTypePersonal[vt] = parseInt(row.personal_count) || 0;
    });
    
    // Query برای سال قبل (company و personal)
    const lastYearVehicleTypeDetailQuery = `
      SELECT 
        COALESCE(fa.vehicle_type, 'نامشخص') as vehicle_type,
        COUNT(DISTINCT CASE WHEN fa.assignment_type = 'company' AND fa.assigned_driver_id IS NOT NULL THEN fa.id END) as company_count,
        COUNT(DISTINCT CASE WHEN fa.assignment_type = 'personal' AND fa.assigned_driver_id IS NOT NULL THEN fa.id END) as personal_count
      FROM freight_announcements fa
      ${lateralJoin}
      WHERE 1=1
        ${lastYearDateFilter}
        ${lastYearLineTypeFilter}
        ${finalizedCondition}
      GROUP BY fa.vehicle_type
    `;
    
    const lastYearVehicleTypeDetailResult = await pool.query(lastYearVehicleTypeDetailQuery, lastYearParams);
    lastYearVehicleTypeDetailResult.rows.forEach(row => {
      const vt = row.vehicle_type || 'نامشخص';
      lastYearByVehicleTypeCompany[vt] = parseInt(row.company_count) || 0;
      lastYearByVehicleTypePersonal[vt] = parseInt(row.personal_count) || 0;
    });
    
    // ساخت vehicleTypeComparisons به تفکیک company, personal, total
    const allVehicleTypes = new Set([
      ...Object.keys(currentByVehicleTypeCompany),
      ...Object.keys(currentByVehicleTypePersonal),
      ...Object.keys(currentByVehicleTypeTotal)
    ]);
    
    const vehicleTypeComparisons = {
      company: {},
      personal: {},
      total: {}
    };
    
    allVehicleTypes.forEach(vehicleType => {
      const companyCurrent = currentByVehicleTypeCompany[vehicleType] || 0;
      const personalCurrent = currentByVehicleTypePersonal[vehicleType] || 0;
      const totalCurrent = currentByVehicleTypeTotal[vehicleType] || 0;
      
      const companyPrevMonth = prevMonthByVehicleTypeCompany[vehicleType] || 0;
      const personalPrevMonth = prevMonthByVehicleTypePersonal[vehicleType] || 0;
      const totalPrevMonth = prevMonthByVehicleType[vehicleType] || 0;
      
      const companyLastYear = lastYearByVehicleTypeCompany[vehicleType] || 0;
      const personalLastYear = lastYearByVehicleTypePersonal[vehicleType] || 0;
      const totalLastYear = lastYearByVehicleType[vehicleType] || 0;
      
      vehicleTypeComparisons.company[vehicleType] = {
        current: companyCurrent,
        comparisonWithPreviousMonth: calculateChange(companyCurrent, companyPrevMonth),
        comparisonWithLastYear: calculateChange(companyCurrent, companyLastYear)
      };
      
      vehicleTypeComparisons.personal[vehicleType] = {
        current: personalCurrent,
        comparisonWithPreviousMonth: calculateChange(personalCurrent, personalPrevMonth),
        comparisonWithLastYear: calculateChange(personalCurrent, personalLastYear)
      };
      
      vehicleTypeComparisons.total[vehicleType] = {
        current: totalCurrent,
        comparisonWithPreviousMonth: calculateChange(totalCurrent, totalPrevMonth),
        comparisonWithLastYear: calculateChange(totalCurrent, totalLastYear)
      };
    });
    
    // 6. آمار مقایسه‌ای ماهانه (برای نمودار روند)
    // فقط اگر بازه >= 2 ماه باشد
    const monthlyComparison = [];
    if (monthsDiff >= 2) {
      const monthlyQuery = `
        SELECT 
          SUBSTRING(CAST(fa.loading_date AS TEXT) FROM 1 FOR 7) as month,
          fa.vehicle_type,
          COUNT(DISTINCT CASE WHEN fa.assignment_type = 'company' AND fa.assigned_driver_id IS NOT NULL THEN fa.id END) as company_count,
          COUNT(DISTINCT CASE WHEN fa.assignment_type = 'personal' AND fa.assigned_driver_id IS NOT NULL THEN fa.id END) as personal_count,
          COUNT(DISTINCT fa.id) as total_count
        FROM freight_announcements fa
        ${lateralJoin}
        WHERE 1=1
          ${dateFilter}
          ${lineTypeFilter}
          ${finalizedCondition}
        GROUP BY SUBSTRING(CAST(fa.loading_date AS TEXT) FROM 1 FOR 7), fa.vehicle_type
        ORDER BY month ASC, fa.vehicle_type ASC
      `;
      
      const monthlyResult = await pool.query(monthlyQuery, dateParams);
      const monthlyMap = new Map();
      
      monthlyResult.rows.forEach(row => {
        const month = row.month;
        if (!monthlyMap.has(month)) {
          monthlyMap.set(month, {});
        }
        monthlyMap.get(month)[row.vehicle_type || 'نامشخص'] = {
          company: parseInt(row.company_count) || 0,
          personal: parseInt(row.personal_count) || 0,
          total: parseInt(row.total_count) || 0
        };
      });
      
      monthlyMap.forEach((vehicleTypes, month) => {
        monthlyComparison.push({
          month,
          vehicleTypes
        });
      });
    }
    
    const response = {
      summary: {
        totalRequests,
        companyAssignments,
        personalAssignments,
        totalAssignments,
        successRate,
        comparisonWithPreviousMonth,
        comparisonWithLastYear
      },
      timeBased,
      dailyTimeBased, // اضافه کردن dailyTimeBased به response
      byVehicleType,
      vehicleTypeComparisons,
      monthlyComparison,
      dateRange: {
        start: startDateStr,
        end: endDateStr,
        monthsDiff
      }
    };
    
    console.log('✅ [AssignmentStatistics] Response:', {
      summary: response.summary,
      timeBasedCount: timeBased.length,
      dailyTimeBasedCount: dailyTimeBased.length,
      vehicleTypeCount: byVehicleType.length,
      monthlyComparisonCount: monthlyComparison.length
    });
    
    res.json(response);
  } catch (error) {
    console.error('❌ [AssignmentStatistics] Error:', error);
    res.status(500).json({ message: 'Internal server error while fetching assignment statistics.', error: error.message });
  }
}

const FINANCE_EXCEPTION_TRANSPORT_ROLES = [
  'transport_finance',
  'مالی ترابری',
  'TransportationFinance',
  'admin',
  'ادمین',
];

async function ensureFinanceExceptionColumns(clientOrPool = pool) {
  await clientOrPool.query(`
    ALTER TABLE freight_announcements
    ADD COLUMN IF NOT EXISTS announcement_source VARCHAR(50) DEFAULT 'standard'
  `);
  await clientOrPool.query(`
    ALTER TABLE freight_announcements
    ADD COLUMN IF NOT EXISTS exception_reason TEXT
  `);
  await clientOrPool.query(`
    ALTER TABLE freight_announcements
    ADD COLUMN IF NOT EXISTS finance_exception_metadata_locked BOOLEAN DEFAULT FALSE
  `);
  await clientOrPool.query(`
    ALTER TABLE freight_announcements
    ADD COLUMN IF NOT EXISTS bill_of_lading_date VARCHAR(20)
  `);
}

async function ensureFinanceDispositionColumns(clientOrPool = pool) {
  if (financeDispositionSchemaReady) {
    return;
  }
  await ensureFinanceExceptionColumns(clientOrPool);
  await clientOrPool.query(`
    ALTER TABLE freight_announcements
    ADD COLUMN IF NOT EXISTS finance_disposition VARCHAR(50)
  `);
  await clientOrPool.query(`
    ALTER TABLE freight_announcements
    ADD COLUMN IF NOT EXISTS finance_reject_type VARCHAR(50)
  `);
  await clientOrPool.query(`
    ALTER TABLE freight_announcements
    ADD COLUMN IF NOT EXISTS finance_reject_note TEXT
  `);
  await clientOrPool.query(`
    ALTER TABLE freight_announcements
    ADD COLUMN IF NOT EXISTS finance_rejected_at TIMESTAMPTZ
  `);
  await clientOrPool.query(`
    ALTER TABLE freight_announcements
    ADD COLUMN IF NOT EXISTS finance_rejected_by VARCHAR(255)
  `);
  await clientOrPool.query(`
    ALTER TABLE freight_announcements
    ADD COLUMN IF NOT EXISTS related_exception_id VARCHAR(255)
  `);
  await clientOrPool.query(`
    ALTER TABLE dispatch_assignments
    ADD COLUMN IF NOT EXISTS cancellation_source VARCHAR(50)
  `);
  financeDispositionSchemaReady = true;
}

/**
 * رد مالی تور — حذف از محاسبات و آمار ترابری، ماندن در تاریخچه
 * POST /api/v1/freight-announcements/:id/finance-reject
 */
async function rejectFinanceTour(req, res) {
  const { id } = req.params;
  const rejectType = req.body?.rejectType || req.body?.reject_type;
  const note = (req.body?.note || '').toString().trim() || null;
  const userId = req.user?.userId || req.user?.id;

  if (!rejectType || !['not_executed', 'partial'].includes(rejectType)) {
    return res.status(400).json({
      message: 'نوع رد مالی الزامی است: not_executed (اجرا نشده) یا partial (ناقص).',
    });
  }

  const client = await pool.connect();
  try {
    await ensureFinanceDispositionColumns(client);
    await client.query('BEGIN');

    const existing = await client.query(
      `SELECT * FROM freight_announcements WHERE id = $1 FOR UPDATE`,
      [id]
    );
    if (!existing.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'اعلام بار یافت نشد.' });
    }

    const ann = existing.rows[0];

    if (ann.finance_disposition === 'rejected') {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'این تور قبلاً رد مالی شده است.' });
    }

    if (ann.status !== 'Finalized') {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'فقط تورهای نهایی‌شده قابل رد مالی هستند.' });
    }

    const paidCheck = await client.query(
      `SELECT id FROM driver_calculations
       WHERE announcement_id = $1 AND is_paid = TRUE
       LIMIT 1`,
      [id]
    );
    if (paidCheck.rowCount) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'تور پرداخت‌شده قابل رد مالی نیست.' });
    }

    const periodCheck = await client.query(
      `SELECT id FROM driver_calculations
       WHERE announcement_id = $1 AND period_id IS NOT NULL
       LIMIT 1`,
      [id]
    );
    if (periodCheck.rowCount) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'تور در دوره بسته‌شده قابل رد مالی نیست.' });
    }

    await client.query(
      `UPDATE freight_announcements SET
        finance_disposition = 'rejected',
        finance_reject_type = $2,
        finance_reject_note = $3,
        finance_rejected_at = NOW(),
        finance_rejected_by = $4,
        updated_at = NOW()
       WHERE id = $1`,
      [id, rejectType, note, userId || null]
    );

    await client.query(
      `UPDATE dispatch_assignments SET
        is_cancelled = TRUE,
        cancellation_source = 'finance_rejection'
       WHERE freight_announcement_id = $1
         AND (is_cancelled IS NULL OR is_cancelled = FALSE)`,
      [id]
    );

    await client.query(
      `DELETE FROM driver_calculations
       WHERE announcement_id = $1
         AND (is_paid IS NULL OR is_paid = FALSE)`,
      [id]
    );

    const rejectLabel = rejectType === 'partial' ? 'ناقص' : 'اجرا نشده';
    await logFreightHistory({
      announcementId: id,
      userId: userId || null,
      userName: req.user?.username || 'مالی ترابری',
      action: 'FINANCE_TRIP_REJECTED',
      description: `رد مالی تور (${rejectLabel})${note ? `: ${note}` : ''}`,
      ipAddress: req.ip,
      client,
    });

    await client.query('COMMIT');

    return res.json({
      message: 'تور با موفقیت رد مالی شد و از محاسبه هزینه تور حذف شد.',
      rejectType,
      suggestFinanceException: rejectType === 'partial',
      announcementId: id,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ [rejectFinanceTour]', error);
    return res.status(500).json({ message: error.message || 'خطا در رد مالی تور.' });
  } finally {
    client.release();
  }
}

function normalizeLineTypeForFinanceException(lineType) {
  const map = {
    IceCream: 'بستنی',
    Dairy: 'پاستوریزه',
    Ambient: 'لبنیات-فروتلند',
    بستنی: 'بستنی',
    پاستوریزه: 'پاستوریزه',
    'لبنیات-فروتلند': 'لبنیات-فروتلند',
  };
  return map[lineType] || lineType;
}

const FINANCE_EXCEPTION_VEHICLE_TYPES = [
  'تریلی',
  'مینی تریلی',
  'ده چرخ',
  'تک',
  'مینی تک',
  'خاور',
];

function resolveFinanceExceptionVehicleType(userVehicleType) {
  const v = (userVehicleType || '').toString().trim();
  if (!v) return null;
  if (!FINANCE_EXCEPTION_VEHICLE_TYPES.includes(v)) {
    const err = new Error(
      `نوع خودرو نامعتبر است. یکی از این موارد را انتخاب کنید: ${FINANCE_EXCEPTION_VEHICLE_TYPES.join('، ')}`
    );
    err.statusCode = 400;
    throw err;
  }
  return v;
}

function defaultLoadingDateJalali() {
  return formatJalali(new Date());
}

function destinationRowHasData(dest) {
  if (!dest || typeof dest !== 'object') return false;
  const city = (dest.city || '').toString().trim();
  const rep = (dest.representativeName || dest.representative_name || '').toString().trim();
  const tonnage = dest.tonnage != null && dest.tonnage !== '';
  const unload = (dest.unloadTime || dest.unload_time || '').toString().trim();
  const freight = dest.freightCost != null && dest.freightCost !== '' && Number(dest.freightCost) > 0;
  return Boolean(city || rep || tonnage || unload || freight);
}

async function insertFinanceExceptionDestinations(client, announcementId, destinations) {
  if (!Array.isArray(destinations)) return;
  for (const dest of destinations) {
    if (!destinationRowHasData(dest)) continue;
    const destId = crypto.randomUUID();
    const city = (dest.city || '').toString().trim() || '—';
    await client.query(
      `INSERT INTO freight_destinations (
        id, freight_announcement_id, city, representative_name, tonnage, freight_cost, unload_time, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())`,
      [
        destId,
        announcementId,
        city,
        (dest.representativeName || dest.representative_name || '').toString().trim() || null,
        dest.tonnage != null && dest.tonnage !== '' ? Number(dest.tonnage) : null,
        dest.freightCost != null && dest.freightCost !== '' ? Number(dest.freightCost) : null,
        (dest.unloadTime || dest.unload_time || '').toString().trim() || null,
      ]
    );
  }
}

async function assertCompanyDriverAndVehicle(client, driverId, vehicleId) {
  const personalDriver = await client.query('SELECT id FROM personal_drivers WHERE id = $1 LIMIT 1', [driverId]);
  if (personalDriver.rowCount > 0) {
    const err = new Error('فقط راننده شرکتی مجاز است.');
    err.statusCode = 400;
    throw err;
  }
  const driverRes = await client.query('SELECT id, name, employee_id FROM drivers WHERE id = $1', [driverId]);
  if (!driverRes.rowCount) {
    const err = new Error('راننده شرکتی یافت نشد.');
    err.statusCode = 400;
    throw err;
  }
  const personalVehicle = await client.query('SELECT id FROM personal_vehicles WHERE id = $1 LIMIT 1', [vehicleId]);
  if (personalVehicle.rowCount > 0) {
    const err = new Error('فقط خودرو شرکتی مجاز است.');
    err.statusCode = 400;
    throw err;
  }
  const vehicleRes = await client.query(
    `SELECT id, model, brand, type, current_vehicle_type,
            plate_part1, plate_letter, plate_part2, plate_city_code
     FROM vehicles WHERE id = $1`,
    [vehicleId]
  );
  if (!vehicleRes.rowCount) {
    const err = new Error('خودرو شرکتی یافت نشد.');
    err.statusCode = 400;
    throw err;
  }
  return { driver: driverRes.rows[0], vehicle: vehicleRes.rows[0] };
}

/**
 * ثبت تور استثنایی توسط مالی ترابری (حداقل اطلاعات — بقیه اختیاری)
 * POST /api/v1/freight-announcements/finance-exception
 */
async function createFinanceExceptionTour(req, res) {
  const userId = req.user?.userId || req.user?.id;
  const {
    lineType,
    driverId,
    vehicleId,
    vehicleType,
    loadingDate,
    billOfLadingNumber,
    billOfLadingDate,
    exceptionReason,
    notes,
    destinations = [],
    rejectedFromAnnouncementId,
  } = req.body || {};
  const linkRejectedAnnouncementId =
    rejectedFromAnnouncementId || req.body?.rejected_from_announcement_id || null;

  if (!lineType || !driverId || !vehicleId) {
    return res.status(400).json({ message: 'خط، راننده و خودرو الزامی است.' });
  }

  let resolvedVehicleType;
  try {
    resolvedVehicleType = resolveFinanceExceptionVehicleType(vehicleType);
  } catch (e) {
    return res.status(e.statusCode || 400).json({ message: e.message });
  }
  if (!resolvedVehicleType) {
    return res.status(400).json({
      message: 'نوع خودرو (مبنای محاسبه) الزامی است — تریلی، مینی تریلی، ده چرخ و ...',
    });
  }

  const client = await pool.connect();
  try {
    await ensureFinanceExceptionColumns(client);
    await client.query('BEGIN');

    const { driver, vehicle } = await assertCompanyDriverAndVehicle(client, driverId, vehicleId);
    const persianLineType = normalizeLineTypeForFinanceException(lineType);
    const id = crypto.randomUUID();
    const announcementCode = `EXC-${Date.now()}`;
    const loadingDateStored = loadingDate
      ? ensureJalaliDateFormat(normalizeJalaliDate(loadingDate))
      : defaultLoadingDateJalali();

    const plate =
      vehicle.plate_part1 && vehicle.plate_letter && vehicle.plate_part2
        ? `${vehicle.plate_part1}${vehicle.plate_letter}${vehicle.plate_part2}-${vehicle.plate_city_code || ''}`
        : null;

    const totalFreightCost = Array.isArray(destinations)
      ? destinations.reduce((sum, d) => sum + (Number(d.freightCost) || 0), 0)
      : 0;

    await client.query(
      `INSERT INTO freight_announcements (
        id, announcement_code, loading_date, line_type, status, cargo_value, vehicle_type,
        assignment_type, assigned_driver_id, assigned_vehicle_id, assigned_driver_name,
        vehicle_plate, bill_of_lading_number, total_freight_cost, notes,
        announcement_source, exception_reason, finance_exception_metadata_locked,
        created_by_user_id, assignment_finalized_at, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, 'Finalized', 0, $5,
        'company', $6, $7, $8,
        $9, $10, $11, $12,
        'finance_exception', $13, FALSE,
        $14, NOW(), NOW(), NOW()
      )`,
      [
        id,
        announcementCode,
        loadingDateStored,
        persianLineType,
        resolvedVehicleType,
        driverId,
        vehicleId,
        driver.name,
        plate,
        billOfLadingNumber ? String(billOfLadingNumber).trim() : null,
        totalFreightCost > 0 ? totalFreightCost : null,
        notes || null,
        exceptionReason ? String(exceptionReason).trim() : null,
        userId || null,
      ]
    );

    await insertFinanceExceptionDestinations(client, id, destinations);

    await logFreightHistory({
      announcementId: id,
      userId: userId || null,
      userName: req.user?.username || 'مالی ترابری',
      action: 'FINANCE_EXCEPTION_CREATED',
      oldStatus: null,
      newStatus: 'Finalized',
      description: `ثبت تور استثنایی مالی (${announcementCode})`,
      ipAddress: req.ip,
      client,
    });

    if (billOfLadingDate && String(billOfLadingDate).trim()) {
      await client.query(
        `UPDATE freight_announcements SET bill_of_lading_date = $1 WHERE id = $2`,
        [ensureJalaliDateFormat(String(billOfLadingDate).trim()), id]
      );
    }

    if (linkRejectedAnnouncementId) {
      const rejectedRow = await client.query(
        `SELECT id, finance_disposition FROM freight_announcements WHERE id = $1`,
        [linkRejectedAnnouncementId]
      );
      if (
        rejectedRow.rowCount &&
        rejectedRow.rows[0].finance_disposition === 'rejected'
      ) {
        await client.query(
          `UPDATE freight_announcements
           SET related_exception_id = $1, updated_at = NOW()
           WHERE id = $2`,
          [id, linkRejectedAnnouncementId]
        );
        await logFreightHistory({
          announcementId: linkRejectedAnnouncementId,
          userId: userId || null,
          userName: req.user?.username || 'مالی ترابری',
          action: 'FINANCE_EXCEPTION_LINKED',
          description: `تور استثنایی ${announcementCode} به این تور رد‌شده پیوند خورد`,
          ipAddress: req.ip,
          client,
        });
      }
    }

    await client.query('COMMIT');

    const destRows = await pool.query(
      'SELECT * FROM freight_destinations WHERE freight_announcement_id = $1 ORDER BY created_at ASC',
      [id]
    );
    const annRows = await pool.query('SELECT * FROM freight_announcements WHERE id = $1', [id]);
    const announcement = annRows.rows[0];
    announcement.destinations = destRows.rows;
    if (announcement.loading_date) {
      announcement.loading_date = normalizeJalaliDate(announcement.loading_date);
    }

    return res.status(201).json({
      message: 'تور استثنایی ثبت شد. اکنون می‌توانید «ثبت اطلاعات» محاسباتی را انجام دهید.',
      announcement,
      linkedRejectedAnnouncementId: linkRejectedAnnouncementId || null,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ [createFinanceExceptionTour]', error);
    return res.status(error.statusCode || 500).json({
      message: error.message || 'خطا در ثبت تور استثنایی.',
    });
  } finally {
    client.release();
  }
}

/**
 * ویرایش متادیتای تور استثنایی (تا قبل از قفل نهایی‌سازی)
 * PUT /api/v1/freight-announcements/:id/finance-exception
 */
async function updateFinanceExceptionTour(req, res) {
  const { id } = req.params;
  const userId = req.user?.userId || req.user?.id;
  const body = req.body || {};

  const client = await pool.connect();
  try {
    await ensureFinanceExceptionColumns(client);
    await client.query('BEGIN');

    const existing = await client.query(
      `SELECT * FROM freight_announcements WHERE id = $1 FOR UPDATE`,
      [id]
    );
    if (!existing.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'اعلام بار یافت نشد.' });
    }
    const ann = existing.rows[0];
    if (ann.announcement_source !== 'finance_exception') {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'این رکورد تور استثنایی مالی نیست.' });
    }
    if (ann.finance_exception_metadata_locked) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'اطلاعات این تور نهایی شده و قابل ویرایش نیست.' });
    }

    const driverId = body.driverId || ann.assigned_driver_id;
    const vehicleId = body.vehicleId || ann.assigned_vehicle_id;
    const { driver, vehicle } = await assertCompanyDriverAndVehicle(client, driverId, vehicleId);

    const persianLineType = body.lineType
      ? normalizeLineTypeForFinanceException(body.lineType)
      : ann.line_type;
    const loadingDateStored = body.loadingDate
      ? ensureJalaliDateFormat(normalizeJalaliDate(body.loadingDate))
      : ann.loading_date;
    let resolvedVehicleType = ann.vehicle_type;
    if (body.vehicleType !== undefined && String(body.vehicleType).trim()) {
      resolvedVehicleType = resolveFinanceExceptionVehicleType(body.vehicleType);
    } else if (body.vehicleType !== undefined && !String(body.vehicleType).trim()) {
      const err = new Error('نوع خودرو (مبنای محاسبه) نمی‌تواند خالی باشد.');
      err.statusCode = 400;
      throw err;
    }
    const plate =
      vehicle.plate_part1 && vehicle.plate_letter && vehicle.plate_part2
        ? `${vehicle.plate_part1}${vehicle.plate_letter}${vehicle.plate_part2}-${vehicle.plate_city_code || ''}`
        : ann.vehicle_plate;

    let totalFreightCost = ann.total_freight_cost;
    if (Array.isArray(body.destinations)) {
      totalFreightCost = body.destinations.reduce((sum, d) => sum + (Number(d.freightCost) || 0), 0);
    }

    await client.query(
      `UPDATE freight_announcements SET
        line_type = $1,
        loading_date = $2,
        vehicle_type = $3,
        assigned_driver_id = $4,
        assigned_vehicle_id = $5,
        assigned_driver_name = $6,
        vehicle_plate = $7,
        bill_of_lading_number = COALESCE($8, bill_of_lading_number),
        total_freight_cost = $9,
        notes = COALESCE($10, notes),
        exception_reason = $11,
        updated_at = NOW()
       WHERE id = $12`,
      [
        persianLineType,
        loadingDateStored,
        resolvedVehicleType,
        driverId,
        vehicleId,
        driver.name,
        plate,
        body.billOfLadingNumber != null ? String(body.billOfLadingNumber).trim() || null : ann.bill_of_lading_number,
        totalFreightCost > 0 ? totalFreightCost : null,
        body.notes !== undefined ? body.notes : ann.notes,
        body.exceptionReason !== undefined
          ? (body.exceptionReason ? String(body.exceptionReason).trim() : null)
          : ann.exception_reason,
        id,
      ]
    );

    if (Array.isArray(body.destinations)) {
      await client.query('DELETE FROM freight_destinations WHERE freight_announcement_id = $1', [id]);
      await insertFinanceExceptionDestinations(client, id, body.destinations);
    }

    if (body.billOfLadingDate !== undefined && String(body.billOfLadingDate).trim()) {
      await client.query(
        `UPDATE freight_announcements SET bill_of_lading_date = $1 WHERE id = $2`,
        [ensureJalaliDateFormat(String(body.billOfLadingDate).trim()), id]
      );
    }

    await logFreightHistory({
      announcementId: id,
      userId: userId || null,
      userName: req.user?.username || 'مالی ترابری',
      action: 'FINANCE_EXCEPTION_UPDATED',
      oldStatus: ann.status,
      newStatus: ann.status,
      description: 'ویرایش تور استثنایی مالی',
      ipAddress: req.ip,
      client,
    });

    await client.query('COMMIT');

    const destRows = await pool.query(
      'SELECT * FROM freight_destinations WHERE freight_announcement_id = $1 ORDER BY created_at ASC',
      [id]
    );
    const annRows = await pool.query('SELECT * FROM freight_announcements WHERE id = $1', [id]);
    const announcement = annRows.rows[0];
    announcement.destinations = destRows.rows;
    if (announcement.loading_date) {
      announcement.loading_date = normalizeJalaliDate(announcement.loading_date);
    }
    return res.json({ message: 'تور استثنایی به‌روزرسانی شد.', announcement });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ [updateFinanceExceptionTour]', error);
    return res.status(error.statusCode || 500).json({
      message: error.message || 'خطا در ویرایش تور استثنایی.',
    });
  } finally {
    client.release();
  }
}

/**
 * نهایی‌سازی اطلاعات پایه تور استثنایی (بعد از ثبت اطلاعات محاسباتی توصیه می‌شود)
 * POST /api/v1/freight-announcements/:id/finance-exception/finalize-metadata
 */
async function finalizeFinanceExceptionMetadata(req, res) {
  const { id } = req.params;
  const userId = req.user?.userId || req.user?.id;

  try {
    await ensureFinanceExceptionColumns();
    const existing = await pool.query(
      `SELECT id, announcement_source, finance_exception_metadata_locked FROM freight_announcements WHERE id = $1`,
      [id]
    );
    if (!existing.rowCount) {
      return res.status(404).json({ message: 'اعلام بار یافت نشد.' });
    }
    const ann = existing.rows[0];
    if (ann.announcement_source !== 'finance_exception') {
      return res.status(400).json({ message: 'این رکورد تور استثنایی مالی نیست.' });
    }
    if (ann.finance_exception_metadata_locked) {
      return res.json({ message: 'اطلاعات پایه قبلاً نهایی شده است.' });
    }

    await pool.query(
      `UPDATE freight_announcements
       SET finance_exception_metadata_locked = TRUE, updated_at = NOW()
       WHERE id = $1`,
      [id]
    );

    await logFreightHistory({
      announcementId: id,
      userId: userId || null,
      userName: req.user?.username || 'مالی ترابری',
      action: 'FINANCE_EXCEPTION_METADATA_FINALIZED',
      description: 'نهایی‌سازی اطلاعات پایه تور استثنایی',
      ipAddress: req.ip,
    });

    return res.json({ message: 'اطلاعات پایه تور استثنایی نهایی شد.' });
  } catch (error) {
    console.error('❌ [finalizeFinanceExceptionMetadata]', error);
    return res.status(500).json({ message: 'خطا در نهایی‌سازی.' });
  }
}

/**
 * PUT /api/freight-announcements/ice-cream-display-order
 * به‌روزرسانی ترتیب نمایش و سنجاق اعلام بار بستنی (مشترک بین برنامه‌ریزی و ترابری)
 */
async function updateIceCreamDisplayOrder(req, res) {
  const userId = req.user?.id || req.user?.userId;
  const role = req.user?.role;
  const allowedRoles = [
    'Admin',
    'ادمین',
    'PlanningEmployee',
    'PlanningManager',
    'planner',
    'planner_manager',
    'کارمند برنامه‌ریزی',
    'مدیر برنامه‌ریزی',
  ];

  if (!allowedRoles.includes(role)) {
    return res.status(403).json({ message: 'شما مجوز تغییر ترتیب نمایش بستنی را ندارید.' });
  }

  const { items } = req.body || {};
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ message: 'items array is required.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(`
      ALTER TABLE freight_announcements 
      ADD COLUMN IF NOT EXISTS display_pinned BOOLEAN DEFAULT FALSE
    `);
    await client.query(`
      ALTER TABLE freight_announcements 
      ADD COLUMN IF NOT EXISTS display_sort_order INTEGER
    `);

    const updatedIds = [];
    for (const item of items) {
      if (!item?.id) continue;
      const annCheck = await client.query(
        `SELECT id, line_type FROM freight_announcements WHERE id = $1`,
        [item.id]
      );
      if (annCheck.rowCount === 0) continue;
      const lineType = annCheck.rows[0].line_type;
      if (lineType !== 'IceCream' && lineType !== 'بستنی') continue;

      await client.query(
        `UPDATE freight_announcements
         SET display_pinned = $1, display_sort_order = $2, updated_at = NOW()
         WHERE id = $3`,
        [
          !!item.displayPinned,
          item.displaySortOrder != null ? Number(item.displaySortOrder) : null,
          item.id,
        ]
      );
      updatedIds.push(item.id);
    }

    await client.query('COMMIT');

    try {
      const realtimeService = require('../services/realtimeService');
      updatedIds.forEach((announcementId) => {
        const patch = items.find((i) => i.id === announcementId);
        realtimeService.notifyAnnouncementUpdate(
          announcementId,
          'display_order_updated',
          {
            displayPinned: !!patch?.displayPinned,
            displaySortOrder: patch?.displaySortOrder ?? null,
            lineType: 'IceCream',
          },
          userId
        );
      });
    } catch (notifErr) {
      console.warn('⚠️ [updateIceCreamDisplayOrder] SSE notify failed:', notifErr.message);
    }

    return res.status(200).json({
      message: 'ترتیب نمایش بستنی ذخیره شد.',
      updatedCount: updatedIds.length,
      updatedIds,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ [updateIceCreamDisplayOrder] Failed:', error);
    return res.status(500).json({ message: 'خطا در ذخیره ترتیب نمایش.' });
  } finally {
    client.release();
  }
}

module.exports = {
  getFreightAnnouncements,
  getFreightAnnouncementById,
  approveAnnouncement,
  rejectAnnouncement,
  returnAnnouncementToCreator,
  returnDestinationToCreator,
  assignVehicleAndDriver,
  createFreightAnnouncement,
  updateFreightAnnouncement,
  setAssignmentQueue,
  deleteFreightAnnouncement,
  getFreightAnnouncementHistory,
  getFreightHistory,
  finalizeAssignments,
  getTransportStatistics,
  getRepresentativeStatistics,
  getRepresentativeFilterOptions,
  getRepresentativeDetails,
  getCityStatistics,
  getCityDetails,
  getLineAnalytics,
  searchDispatchRoutes,
  getAssignmentStatistics,
  createFinanceExceptionTour,
  updateFinanceExceptionTour,
  finalizeFinanceExceptionMetadata,
  rejectFinanceTour,
  ensureFinanceDispositionColumns,
  updateIceCreamDisplayOrder,
  checkDuplicateBillOfLading,
  FINANCE_EXCEPTION_TRANSPORT_ROLES,
};

/**
 * لغو تخصیص یک اعلام بار و بازگرداندن آن به صف مربوطه
 * POST /api/v1/freight/:id/cancel
 */
async function cancelAssignment(req, res) {
  const { id: announcementId } = req.params;
  const userId = req.user?.userId || req.user?.id;
  const userRole = req.user?.role || '';
  const isCarrierUser = userRole === 'carrier_user';
  
  // ساخت userName به فرمت "username - name - role"
  // ابتدا باید name رو از دیتابیس بخونیم چون در JWT token نیست
  let userFullName = '';
  if (userId) {
    try {
      const userCheck = await pool.query(`
        SELECT column_name 
        FROM information_schema.columns 
        WHERE table_name = 'users' 
        AND column_name IN ('full_name', 'name')
      `);
      const hasFullName = userCheck.rows.some(r => r.column_name === 'full_name');
      const hasName = userCheck.rows.some(r => r.column_name === 'name');
      const nameColumn = hasFullName ? 'full_name' : (hasName ? 'name' : 'username');
      
      const userRow = await pool.query(`SELECT ${nameColumn} as display_name FROM users WHERE id = $1`, [userId]);
      if (userRow.rows.length > 0) {
        userFullName = userRow.rows[0].display_name || '';
      }
    } catch (e) {
      console.error('Failed to fetch user name:', e);
    }
  }
  
  const userName = (() => {
    const username = req.user?.username || '';
    const name = userFullName;
    const role = req.user?.role || '';
    
    // نقش‌های فارسی
    const roleLabels = {
      'transport_user': 'کاربر ترابری (شرکت)',
      'personal_transport_user': 'کاربر ترابری (شخصی)',
      'planner': 'کارمند برنامه‌ریزی',
      'planner_manager': 'مدیر برنامه‌ریزی',
      'transport_finance': 'مالی ترابری',
      'finance': 'مالی شعب',
      'central_finance': 'مالی ستاد',
      'admin': 'مدیر سیستم',
      'system': 'سیستم'
    };
    const roleLabel = roleLabels[role] || role || '';
    
    // همیشه سعی کن فرمت کامل رو برگردونی، حتی اگر name یا roleLabel خالی باشه
    if (username) {
      if (name && roleLabel) {
        return `${username} - ${name} - ${roleLabel}`;
      } else if (name) {
        return `${username} - ${name}`;
      } else if (roleLabel) {
        return `${username} - ${roleLabel}`;
      }
      return username;
    } else if (name) {
      if (roleLabel) {
        return `${name} - ${roleLabel}`;
      }
      return name;
    } else if (roleLabel) {
      return roleLabel;
    }
    return 'کاربر';
  })();

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // قفل رکورد اعلام بار
    const { rows } = await client.query(
      `SELECT fa.id, fa.announcement_code, fa.status, fa.assignment_type,
              fa.assigned_driver_id, fa.assigned_vehicle_id, fa.total_freight_cost,
              fa.line_type, fa.vehicle_type, fa.brand, fa.origin_city, fa.cargo_value,
              fa.carrier_name, fa.assigned_driver_name, fa.bill_of_lading_number, fa.vehicle_plate,
              fa.handoff_carrier_id, fa.handoff_status, fa.tariff_freight_cost,
              pd.name AS personal_driver_name, pd.mobile AS personal_driver_mobile
       FROM freight_announcements fa
       LEFT JOIN personal_drivers pd ON fa.assigned_driver_id = pd.id
       WHERE fa.id = $1
       FOR UPDATE OF fa`,
      [announcementId]
    );
    if (rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'اعلام بار یافت نشد.' });
    }
    const ann = rows[0];
    const oldStatus = ann.status || null;
    const oldDriverId = ann.assigned_driver_id || null;
    const oldVehicleId = ann.assigned_vehicle_id || null;
    const oldTotalFreightCost = ann.total_freight_cost || null;
    const oldTariffFreightCost = ann.tariff_freight_cost || null;

    if (isCarrierUser) {
      const { getUserCarrierId } = require('./carrierController');
      const carrierId = await getUserCarrierId(userId);
      if (!carrierId || ann.handoff_carrier_id !== carrierId || ann.handoff_status !== 'with_carrier') {
        await client.query('ROLLBACK');
        return res.status(403).json({ message: 'این بار به شما ارجاع نشده است.' });
      }
      if (!oldDriverId && !oldVehicleId) {
        await client.query('ROLLBACK');
        return res.status(400).json({ message: 'تخصیصی برای لغو وجود ندارد.' });
      }

      const newStatus = 'PendingPersonalAssignment';
      await client.query(
        `UPDATE freight_announcements
           SET assigned_driver_id = NULL,
               assigned_vehicle_id = NULL,
               assigned_driver_name = NULL,
               assigned_driver_employee_id = NULL,
               helper_driver_id = NULL,
               helper_driver_name = NULL,
               helper_driver_employee_id = NULL,
               helper_driver_contact = NULL,
               assigned_vehicle_model = NULL,
               assigned_vehicle_brand = NULL,
               vehicle_plate = NULL,
               bill_of_lading_number = NULL,
               tariff_freight_cost = NULL,
               assignment_finalized_at = NULL,
               awaiting_bill_of_lading_at = NULL,
               status = $1,
               updated_at = NOW()
         WHERE id = $2`,
        [newStatus, announcementId]
      );

      const destRowsCarrier = await client.query(
        'SELECT city FROM freight_destinations WHERE freight_announcement_id = $1 ORDER BY created_at ASC LIMIT 1',
        [announcementId]
      );
      const cityCarrier = destRowsCarrier.rows[0]?.city || 'بدون مقصد';

      await logFreightHistory({
        announcementId,
        userId: userId || null,
        userName,
        action: 'CARRIER_ASSIGNMENT_CANCELLED',
        oldStatus,
        newStatus,
        fieldChanges: {
          assigned_driver_id: { old: oldDriverId, new: null },
          assigned_vehicle_id: { old: oldVehicleId, new: null },
          bill_of_lading_number: { old: ann.bill_of_lading_number || null, new: null },
          tariff_freight_cost: { old: oldTariffFreightCost, new: null },
          status: { old: oldStatus, new: newStatus },
        },
        description: `لغو تخصیص باربری برای بار به مقصد ${cityCarrier}`,
        ipAddress: req.ip,
        client,
      });

      await client.query('COMMIT');

      try {
        const realtimeService = require('../services/realtimeService');
        realtimeService.notifyAnnouncementUpdate(
          announcementId,
          'cancelled',
          {
            id: announcementId,
            status: newStatus,
            assigned_driver_id: null,
            assigned_vehicle_id: null,
            assigned_driver_name: null,
            assigned_driver_contact: null,
            vehicle_plate: null,
            bill_of_lading_number: null,
            tariff_freight_cost: null,
            handoff_status: ann.handoff_status,
            handoff_carrier_id: ann.handoff_carrier_id,
            total_freight_cost: ann.total_freight_cost,
            carrier_name: ann.carrier_name,
          },
          userId
        );
      } catch (realtimeError) {
        console.warn('⚠️ [freight] carrier cancel realtime notify skipped:', realtimeError.message);
      }

      return res.status(200).json({
        message: 'تخصیص باربری با موفقیت لغو شد. بار همچنان نزد باربری است.',
        newStatus,
      });
    }

    const destSnapshotRows = await client.query(
      `SELECT city FROM freight_destinations
       WHERE freight_announcement_id = $1
       ORDER BY created_at ASC`,
      [announcementId]
    );
    const tonnageSnapshot = await client.query(
      `SELECT COALESCE(SUM(tonnage), 0) AS total_tonnage_kg
       FROM freight_destinations WHERE freight_announcement_id = $1`,
      [announcementId]
    );
    const baleCancelSnapshot = {
      had_assignment: Boolean(oldDriverId),
      announcement_code: ann.announcement_code,
      line_type: ann.line_type,
      vehicle_type: ann.vehicle_type,
      brand: ann.brand,
      origin_city: ann.origin_city,
      cargo_value: ann.cargo_value,
      total_freight_cost: ann.total_freight_cost,
      carrier_name: ann.carrier_name,
      assigned_driver_name: ann.assigned_driver_name,
      destination_cities: destSnapshotRows.rows.map((r) => r.city).filter(Boolean).join('، ') || '—',
      total_tonnage_kg: tonnageSnapshot.rows[0]?.total_tonnage_kg ?? 0,
    };

    const { restoreDriversFromCancelledAssignment } = require('./dispatchController');
    const queueRestoreResults = await restoreDriversFromCancelledAssignment(
      client,
      announcementId,
      userId
    );

    // تعیین وضعیت جدید برای بازگشت به صف مربوطه
    let newStatus = 'PendingCompanyAssignment';
    if (ann.assignment_type === 'personal') {
      newStatus = 'PendingPersonalAssignment';
    } else if (ann.assignment_type === 'company') {
      newStatus = 'PendingCompanyAssignment';
    }

    // حذف تخصیص راننده و خودرو و کرایه
    await client.query(
      `UPDATE freight_announcements
         SET assigned_driver_id = NULL,
             assigned_vehicle_id = NULL,
             assigned_driver_name = NULL,
             carrier_name = NULL,
             assigned_driver_employee_id = NULL,
             helper_driver_id = NULL,
             helper_driver_name = NULL,
             helper_driver_employee_id = NULL,
             helper_driver_contact = NULL,
             assigned_vehicle_model = NULL,
             assigned_vehicle_brand = NULL,
             vehicle_plate = NULL,
             bill_of_lading_number = NULL,
             total_freight_cost = NULL,
             tariff_freight_cost = NULL,
             assignment_finalized_at = NULL,
             awaiting_bill_of_lading_at = NULL,
             status = $1,
             updated_at = NOW()
       WHERE id = $2`,
      [newStatus, announcementId]
    );
    
    // حذف کرایه از تمام مقاصد
    await client.query(
      `UPDATE freight_destinations
         SET freight_cost = NULL
       WHERE freight_announcement_id = $1`,
      [announcementId]
    );

    // علامت‌گذاری تخصیص‌های مربوطه به عنوان لغو شده
    // تخصیص‌های لغو شده در ترجیحات راننده نمایش داده می‌شوند اما با علامت لغو
    // اما در آمار و تابلو اعلام بار نمایش داده نمی‌شوند
    // پاک‌کردن تاریخ اتمام تخصیص: این سفر انجام نشده و نباید در سابقه خیلی‌دور دوره بماند
    await client.query(
      `UPDATE dispatch_assignments
       SET is_cancelled = TRUE,
           assignment_finalized_at = NULL
       WHERE freight_announcement_id = $1`,
      [announcementId]
    );

    // گرفتن شهر برای نمایش در توضیحات
    const destRows = await client.query(
      'SELECT city FROM freight_destinations WHERE freight_announcement_id = $1 ORDER BY created_at ASC LIMIT 1',
      [announcementId]
    );
    const city = destRows.rows[0]?.city || 'بدون مقصد';
    
    // ثبت تاریخچه
    await logFreightHistory({
      announcementId: announcementId,
      userId: userId || null,
      userName: userName,
      action: 'CANCELLED',
      oldStatus: oldStatus,
      newStatus: newStatus,
      fieldChanges: {
        assigned_driver_id: { old: oldDriverId, new: null },
        assigned_vehicle_id: { old: oldVehicleId, new: null },
        total_freight_cost: { old: oldTotalFreightCost, new: null },
        status: { old: oldStatus, new: newStatus }
      },
      description: `لغو تخصیص برای بار به مقصد ${city}`,
      ipAddress: req.ip,
      client
    });

    await client.query('COMMIT');

    const restoredCount = queueRestoreResults.filter(r => r.restored).length;
    let message = 'تخصیص با موفقیت لغو شد';
    if (restoredCount > 0) {
      const positions = queueRestoreResults
        .filter(r => r.restored)
        .map(r => `ردیف ${r.position}`)
        .join('، ');
      message += `. ${restoredCount} راننده به صف نوبت برگشت (${positions})`;
    } else if (oldDriverId && queueRestoreResults.some(r => r.reason === 'already_in_queue')) {
      message += '. راننده از قبل در صف نوبت بود';
    } else if (oldDriverId) {
      message += '. راننده به صف نوبت برنگشت (اطلاعات نوبت قبلی موجود نبود)';
    }

    try {
      const realtimeService = require('../services/realtimeService');
      realtimeService.notifyAnnouncementUpdate(
        announcementId,
        'cancelled',
        {
          id: announcementId,
          status: newStatus,
          assigned_driver_id: null,
          assigned_vehicle_id: null,
          assigned_driver_name: null,
          assigned_driver_contact: null,
          assigned_driver_employee_id: null,
          assigned_vehicle_model: null,
          assigned_vehicle_brand: null,
          vehicle_plate: null,
          bill_of_lading_number: null,
          total_freight_cost: null,
          assignment_finalized_at: null,
          awaiting_bill_of_lading_at: null,
        },
        userId
      );
    } catch (realtimeError) {
      console.warn('⚠️ [freight] cancel realtime notify skipped:', realtimeError.message);
    }

    return res.status(200).json({
      message,
      newStatus,
      queueRestore: queueRestoreResults,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ [freight] cancelAssignment failed:', error);
    return res.status(500).json({ message: 'خطا در لغو تخصیص' });
  } finally {
    client.release();
  }
}

// extend exports with cancelAssignment
module.exports.cancelAssignment = cancelAssignment;
module.exports.rejectFinanceTour = rejectFinanceTour;
module.exports.ensureFinanceDispositionColumns = ensureFinanceDispositionColumns;

/**
 * ثبت درخواست تغییر/تقسیم برای یک اعلام بار
 * نقش‌های مجاز: transport_user, personal_transport_user
 * Body: { type: 'change' | 'split' | 'merge', targetQueue?: 'company'|'personal', description?: string, payload?: any }
 * اثر: ایجاد رکورد در freight_change_requests، تغییر وضعیت اعلان به 'ChangeRequested'، خالی کردن تخصیص‌ها (در صورت وجود)، ثبت تاریخچه.
 */
async function createChangeRequest(req, res) {
  const { id: announcementId } = req.params;
  const { type, targetQueue, description, payload } = req.body || {};
  const { id: actingUserId, name, username } = req.user || {};
  
  // ساخت userName به فرمت "username - name - role"
  // ابتدا باید name رو از دیتابیس بخونیم چون در JWT token نیست
  const currentUserId = req.user?.userId || req.user?.id;
  let userFullName = '';
  if (currentUserId) {
    try {
      const userCheck = await pool.query(`
        SELECT column_name 
        FROM information_schema.columns 
        WHERE table_name = 'users' 
        AND column_name IN ('full_name', 'name')
      `);
      const hasFullName = userCheck.rows.some(r => r.column_name === 'full_name');
      const hasName = userCheck.rows.some(r => r.column_name === 'name');
      const nameColumn = hasFullName ? 'full_name' : (hasName ? 'name' : 'username');
      
      const userRow = await pool.query(`SELECT ${nameColumn} as display_name, role FROM users WHERE id = $1`, [currentUserId]);
      if (userRow.rows.length > 0) {
        userFullName = userRow.rows[0].display_name || '';
      }
    } catch (e) {
      console.error('Failed to fetch user name:', e);
    }
  }
  
  const userName = (() => {
    const userUsername = req.user?.username || '';
    const userName = userFullName;
    const role = req.user?.role || '';
    
    // نقش‌های فارسی
    const roleLabels = {
      'transport_user': 'کاربر ترابری (شرکت)',
      'personal_transport_user': 'کاربر ترابری (شخصی)',
      'planner': 'کارمند برنامه‌ریزی',
      'planner_manager': 'مدیر برنامه‌ریزی',
      'transport_finance': 'مالی ترابری',
      'finance': 'مالی شعب',
      'central_finance': 'مالی ستاد',
      'admin': 'مدیر سیستم',
      'system': 'سیستم'
    };
    const roleLabel = roleLabels[role] || role || '';
    
    if (userUsername && userName && roleLabel) {
      return `${userUsername} - ${userName} - ${roleLabel}`;
    } else if (userUsername && userName) {
      return `${userUsername} - ${userName}`;
    } else if (userUsername) {
      return userUsername;
    } else if (userName) {
      return userName;
    }
    return 'کاربر';
  })();

  if (!type || !['change', 'split', 'merge'].includes(type)) {
    return res.status(400).json({ message: 'نوع درخواست نامعتبر است.' });
  }
  if (targetQueue && !['company', 'personal'].includes(targetQueue)) {
    return res.status(400).json({ message: 'targetQueue باید company یا personal باشد.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // قفل رکورد اعلام بار
    const { rows } = await client.query(
      `SELECT id, announcement_code, status, assignment_type, assigned_driver_id, assigned_vehicle_id
       FROM freight_announcements
       WHERE id = $1
       FOR UPDATE`,
      [announcementId]
    );
    if (rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'اعلام بار یافت نشد.' });
    }
    const ann = rows[0];
    const oldStatus = ann.status || null;
    const oldDriverId = ann.assigned_driver_id || null;
    const oldVehicleId = ann.assigned_vehicle_id || null;

    // تغییر وضعیت به درخواست تغییر و خالی کردن تخصیص‌ها
    await client.query(
      `UPDATE freight_announcements
         SET status = 'ChangeRequested',
             assigned_driver_id = NULL,
             assigned_vehicle_id = NULL,
             updated_at = NOW()
       WHERE id = $1`,
      [announcementId]
    );

    // ایجاد رکورد درخواست
    const requestId = require('crypto').randomUUID();
    // تبدیل payload به JSON string اگر object است
    const payloadJson = payload ? (typeof payload === 'string' ? payload : JSON.stringify(payload)) : null;
    
    // اطمینان از وجود جدول (با try-catch برای جلوگیری از خطا)
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS freight_change_requests (
          id VARCHAR(255) PRIMARY KEY,
          freight_announcement_id VARCHAR(255) NOT NULL,
          requester_user_id VARCHAR(255),
          requested_at TIMESTAMPTZ DEFAULT NOW(),
          type VARCHAR(50) NOT NULL,
          target_queue VARCHAR(50),
          payload JSONB,
          status VARCHAR(50) DEFAULT 'requested',
          reviewed_by VARCHAR(255),
          reviewed_at TIMESTAMPTZ,
          review_note TEXT
        );
      `);
      // اضافه کردن foreign key اگر وجود ندارد
      await client.query(`
        DO $$ 
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'freight_change_requests_freight_announcement_id_fkey'
          ) THEN
            ALTER TABLE freight_change_requests 
            ADD CONSTRAINT freight_change_requests_freight_announcement_id_fkey 
            FOREIGN KEY (freight_announcement_id) REFERENCES freight_announcements(id) ON DELETE CASCADE;
          END IF;
        END $$;
      `).catch(() => {});
    } catch (e) {
      // ignore if table exists or other errors
      console.log('⚠️ [createChangeRequest] Table creation skipped:', e.message);
    }
    
    // اگر actingUserId وجود ندارد، از req.user تلاش می‌کنیم
    let finalUserId = actingUserId || req.user?.id || null;
    
    try {
      await client.query(
        `INSERT INTO freight_change_requests
           (id, freight_announcement_id, requester_user_id, type, target_queue, payload, status)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'requested')`,
        [requestId, announcementId, finalUserId, type, targetQueue || null, payloadJson]
      );
    } catch (insertError) {
      console.error('❌ [createChangeRequest] Insert failed:', insertError);
      throw insertError;
    }

    // ثبت تاریخچه
    await logFreightHistory({
      announcementId: announcementId,
      userId: currentUserId || null,
      userName: userName,
      action: 'CHANGE_REQUESTED',
      oldStatus: oldStatus,
      newStatus: 'ChangeRequested',
      fieldChanges: {
        assigned_driver_id: oldDriverId ? { old: oldDriverId, new: null } : undefined,
        assigned_vehicle_id: oldVehicleId ? { old: oldVehicleId, new: null } : undefined,
        status: { old: oldStatus, new: 'ChangeRequested' },
        target_queue: targetQueue ? { old: ann.assignment_type || null, new: targetQueue } : undefined,
        request_type: { old: null, new: type },
      },
      description: description ? `درخواست تغییر/تقسیم توسط ترابری: ${description}` : 'درخواست تغییر/تقسیم توسط ترابری',
      ipAddress: req.ip,
      client
    });

    await client.query('COMMIT');

    try {
      const realtimeService = require('../services/realtimeService');
      const actorId = currentUserId || actingUserId || req.user?.id || null;
      realtimeService.notifyAnnouncementUpdate(
        announcementId,
        'change_requested',
        {
          status: 'ChangeRequested',
          requestId,
          requestType: type,
          targetQueue: targetQueue || null,
          assignedDriverId: null,
          assignedVehicleId: null,
        },
        actorId
      );
      realtimeService.notifyGeneralUpdate(
        'change_requested',
        { announcementId, requestId, requestType: type },
        actorId
      );
    } catch (realtimeError) {
      console.error('❌ [createChangeRequest] realtime error:', realtimeError);
    }

    return res.status(201).json({ id: requestId, status: 'requested' });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('❌ [freight] createChangeRequest failed:', e);
    return res.status(500).json({ message: 'خطا در ثبت درخواست تغییر' });
  } finally {
    client.release();
  }
}

/**
 * لیست درخواست‌های تغییر/تقسیم برای برنامه‌ریزی
 * GET /api/v1/freight-change-requests?status=requested
 * نقش‌های مجاز: planner, planner_manager
 */
async function listChangeRequests(req, res) {
  const { status } = req.query || {};
  const filterStatus = typeof status === 'string' ? status : 'requested';
  try {
    const { rows } = await pool.query(
      `
      SELECT 
        r.id,
        r.type,
        r.status,
        r.target_queue,
        r.payload,
        r.requested_at,
        ru.name as requester_name,
        r.freight_announcement_id as announcement_id,
        fa.announcement_code,
        fa.origin_city,
        fa.line_type,
        fa.status as announcement_status,
        fa.assignment_type,
        fa.loading_date,
        fa.created_at
      FROM freight_change_requests r
      LEFT JOIN freight_announcements fa ON fa.id = r.freight_announcement_id
      LEFT JOIN users ru ON ru.id = r.requester_user_id
      WHERE r.status = $1
      ORDER BY r.requested_at DESC
      `,
      [filterStatus]
    );

    for (const row of rows) {
      if (row.loading_date) {
        row.loading_date = String(row.loading_date).replace(/-/g, '/');
      }
    }
    return res.json(rows);
  } catch (e) {
    console.error('❌ [freight] listChangeRequests failed:', e);
    return res.status(500).json({ message: 'خطا در دریافت درخواست‌های تغییر' });
  }
}

/**
 * تأیید/رد درخواست تغییر/تقسیم
 * POST /api/v1/freight-change-requests/:id/approve
 * POST /api/v1/freight-change-requests/:id/reject
 * نقش‌های مجاز: planner, planner_manager
 * برای approve: body می‌تواند شامل { newAnnouncements: [...] } باشد (برای تقسیم/تجمیع)
 * برای reject: body می‌تواند شامل { reviewNote: string } باشد
 */
async function approveChangeRequest(req, res) {
  const { id: requestId } = req.params;
  const { newAnnouncements } = req.body || {};
  const { id: actingUserId, name, username } = req.user || {};
  const userName = username 
    ? (name ? `${username} - ${name}` : username)
    : (name || 'system');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // دریافت درخواست
    const { rows: reqRows } = await client.query(
      `SELECT r.*, fa.id as announcement_id, fa.announcement_code, fa.status as announcement_status
       FROM freight_change_requests r
       LEFT JOIN freight_announcements fa ON fa.id = r.freight_announcement_id
       WHERE r.id = $1 AND r.status = 'requested'
       FOR UPDATE`,
      [requestId]
    );
    if (reqRows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'درخواست یافت نشد یا قبلاً پردازش شده است.' });
    }
    const changeReq = reqRows[0];
    const originalAnnId = changeReq.freight_announcement_id;

    // اگر newAnnouncements ارسال شده (تقسیم/تجمیع)، ایجاد اعلام‌بارهای جدید
    if (Array.isArray(newAnnouncements) && newAnnouncements.length > 0) {
      // تغییر وضعیت اعلام بار اصلی به Reannounced
      await client.query(
        `UPDATE freight_announcements SET status = 'Reannounced', updated_at = NOW() WHERE id = $1`,
        [originalAnnId]
      );

      // ثبت تاریخچه برای اعلام بار اصلی
      await logFreightHistory({
        announcementId: originalAnnId,
        userId: actingUserId || null,
        userName: userName,
        action: 'REANNOUNCED',
        oldStatus: changeReq.announcement_status,
        newStatus: 'Reannounced',
        fieldChanges: {
          status: { old: changeReq.announcement_status, new: 'Reannounced' },
        },
        description: `اعلام بار به ${newAnnouncements.length} اعلام بار جدید تقسیم/تجمیع شد`,
        ipAddress: req.ip,
        client
      });

      // ایجاد اعلام‌بارهای جدید (استفاده از createFreightAnnouncement logic)
      const crypto = require('crypto');
      for (const newAnn of newAnnouncements) {
        const newId = crypto.randomUUID();
        const annCode = `ANN-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
        const assignmentType = newAnn.assignmentType || changeReq.target_queue || 'company';
        const newStatus = assignmentType === 'personal' ? 'PendingPersonalAssignment' : 'PendingCompanyAssignment';

        // گرفتن created_by_user_id از اعلام بار اصلی
        const originalAnnQuery = await client.query(
          'SELECT created_by_user_id FROM freight_announcements WHERE id = $1',
          [originalAnnId]
        );
        const originalCreatedBy = originalAnnQuery.rows[0]?.created_by_user_id || null;

        await client.query(
          `INSERT INTO freight_announcements 
           (id, announcement_code, loading_date, line_type, cargo_value, vehicle_type, notes, origin_city, brand, 
            representative_type, representative_name, carton_count, priority, products, platform_arrival_time, 
            assignment_type, status, created_at, updated_at, created_by_user_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, NOW(), NOW(), $18)`,
          [
            newId, annCode, newAnn.loadingDate, newAnn.lineType || changeReq.type, newAnn.cargoValue || 0,
            newAnn.vehicleType, newAnn.notes || null, newAnn.originCity || null, newAnn.brand || null,
            newAnn.representativeType || null, newAnn.representativeName || null, newAnn.cartonCount || null,
            newAnn.priority || 'normal', Array.isArray(newAnn.products) ? JSON.stringify(newAnn.products) : '[]',
            newAnn.platformArrivalTime || null, assignmentType, newStatus, originalCreatedBy
          ]
        );

        // افزودن مقاصد
        if (Array.isArray(newAnn.destinations)) {
          for (const dest of newAnn.destinations) {
            await client.query(
              `INSERT INTO freight_destinations (id, freight_announcement_id, city, representative_name, tonnage, freight_cost, created_at)
               VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
              [crypto.randomUUID(), newId, dest.city, dest.representativeName || null, dest.tonnage || null, dest.freightCost || null]
            );
          }
        }

        // گرفتن شهر برای نمایش در توضیحات
        const newDestRows = await client.query(
          'SELECT city FROM freight_destinations WHERE freight_announcement_id = $1 ORDER BY created_at ASC LIMIT 1',
          [newId]
        );
        const newCity = newDestRows.rows[0]?.city || 'بدون مقصد';
        
        // ثبت تاریخچه برای اعلام بار جدید
        await logFreightHistory({
          announcementId: newId,
          userId: actingUserId || null,
          userName: userName,
          action: 'DESTINATIONS_CHANGED',
          oldStatus: null,
          newStatus: newStatus,
          fieldChanges: {
            created_from: { old: null, new: originalAnnId },
            request_id: { old: null, new: requestId },
          },
          description: `اعلام بار جدید به مقصد ${newCity} از تقسیم/تجمیع ایجاد شد`,
          ipAddress: req.ip,
          client
        });
      }
    } else {
      // فقط تغییر نوع خودرو/تناژ: ویرایش اعلام بار موجود
      // این بخش را می‌توان با updateFreightAnnouncement انجام داد
      // برای سادگی، فقط وضعیت را به Pending* برمی‌گردانیم
      const assignmentType = changeReq.target_queue || 'company';
      const newStatus = assignmentType === 'personal' ? 'PendingPersonalAssignment' : 'PendingCompanyAssignment';
      
      await client.query(
        `UPDATE freight_announcements SET status = $1, updated_at = NOW() WHERE id = $2`,
        [newStatus, originalAnnId]
      );

      await logFreightHistory({
        announcementId: originalAnnId,
        userId: actingUserId || null,
        userName: userName,
        action: 'DESTINATIONS_CHANGED',
        oldStatus: 'ChangeRequested',
        newStatus: newStatus,
        fieldChanges: {
          status: { old: 'ChangeRequested', new: newStatus },
        },
        description: `درخواست تغییر تأیید شد و اعلام بار به صف ${assignmentType} بازگشت`,
        ipAddress: req.ip,
        client
      });
    }

    // به‌روزرسانی وضعیت درخواست
    await client.query(
      `UPDATE freight_change_requests 
       SET status = 'approved', reviewed_by = $1, reviewed_at = NOW()
       WHERE id = $2`,
      [actingUserId || null, requestId]
    );

    await client.query('COMMIT');
    return res.status(200).json({ message: 'درخواست با موفقیت تأیید شد' });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('❌ [freight] approveChangeRequest failed:', e);
    return res.status(500).json({ message: 'خطا در تأیید درخواست' });
  } finally {
    client.release();
  }
}

async function rejectChangeRequest(req, res) {
  const { id: requestId } = req.params;
  const { reviewNote } = req.body || {};
  const { id: actingUserId, name, username } = req.user || {};
  const userName = username 
    ? (name ? `${username} - ${name}` : username)
    : (name || 'system');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows: reqRows } = await client.query(
      `SELECT r.*, fa.id as announcement_id, fa.announcement_code, fa.status as announcement_status, 
              fa.assignment_type, fa.created_by_user_id
       FROM freight_change_requests r
       LEFT JOIN freight_announcements fa ON fa.id = r.freight_announcement_id
       WHERE r.id = $1 AND r.status = 'requested'
       FOR UPDATE`,
      [requestId]
    );
    if (reqRows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'درخواست یافت نشد یا قبلاً پردازش شده است.' });
    }
    const changeReq = reqRows[0];
    const originalAnnId = changeReq.announcement_id;

    // وقتی درخواست تغییر رد می‌شه، باید به کارمند اعلام‌کننده برگرده (Draft)
    // تا کارمند بتونه دوباره ویرایش کنه و برای تایید مجدد ارسال کنه
    const newStatus = 'Draft';

    await client.query(
      `UPDATE freight_announcements SET status = $1, updated_at = NOW() WHERE id = $2`,
      [newStatus, originalAnnId]
    );

    await logFreightHistory({
      announcementId: originalAnnId,
      userId: actingUserId || null,
      userName: userName,
      action: 'REJECTED',
      oldStatus: 'ChangeRequested',
      newStatus: newStatus,
      fieldChanges: {
        status: { old: 'ChangeRequested', new: newStatus },
      },
      description: `درخواست تغییر رد شد و به کارتابل کارمند اعلام‌کننده برگشت${reviewNote ? `: ${reviewNote}` : ''}`,
      ipAddress: req.ip,
      client
    });

    await client.query(
      `UPDATE freight_change_requests 
       SET status = 'rejected', reviewed_by = $1, reviewed_at = NOW(), review_note = $2
       WHERE id = $3`,
      [actingUserId || null, reviewNote || null, requestId]
    );

    await client.query('COMMIT');
    return res.status(200).json({ message: 'درخواست رد شد' });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('❌ [freight] rejectChangeRequest failed:', e);
    return res.status(500).json({ message: 'خطا در رد درخواست' });
  } finally {
    client.release();
  }
}

/**
 * خارج کردن درخواست تغییر از کارتابل
 * POST /api/v1/freight-announcements/change-requests/:id/archive
 * نقش‌های مجاز: planner, planner_manager
 */
async function archiveChangeRequest(req, res) {
  const { id: requestId } = req.params;
  const actingUserId = resolveActingUserId(req.user);
  const userName = resolveActingUserName(req.user);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows: reqRows } = await client.query(
      `SELECT r.*,
              fa.id AS announcement_id,
              fa.announcement_code,
              fa.status AS announcement_status,
              fa.assignment_type
       FROM freight_change_requests r
       LEFT JOIN freight_announcements fa ON fa.id = r.freight_announcement_id
       WHERE r.id = $1
         AND (
           r.status = 'requested'
           OR fa.status = ANY($2::text[])
         )
       FOR UPDATE OF r`,
      [requestId, CHANGE_REQUESTED_STATUSES]
    );
    if (reqRows.length === 0) {
      await safeRollback(client);
      return res.status(404).json({ message: 'درخواست یافت نشد یا قبلاً پردازش شده است.' });
    }

    const changeReq = reqRows[0];
    const originalAnnId = changeReq.announcement_id || changeReq.freight_announcement_id;
    if (!originalAnnId) {
      await safeRollback(client);
      return res.status(400).json({ message: 'اعلام بار مرتبط با این درخواست یافت نشد.' });
    }

    const oldStatus = changeReq.announcement_status || 'ChangeRequested';
    const newStatus = await updateAnnouncementStatusWithFallback(
      client,
      originalAnnId,
      ARCHIVED_STATUS_CANDIDATES
    );

    await logFreightHistory({
      announcementId: originalAnnId,
      userId: actingUserId,
      userName,
      action: 'ARCHIVED',
      oldStatus,
      newStatus,
      fieldChanges: {
        status: { old: oldStatus, new: newStatus },
      },
      description: 'درخواست تغییر از کارتابل خارج شد',
      ipAddress: req.ip,
      client,
    });

    await client.query(
      `UPDATE freight_change_requests
       SET status = 'archived', reviewed_by = $1, reviewed_at = NOW()
       WHERE id = $2`,
      [actingUserId, requestId]
    );

    await client.query('COMMIT');
    return res.status(200).json({ message: 'درخواست از کارتابل خارج شد', newStatus });
  } catch (e) {
    await safeRollback(client);
    console.error('❌ [freight] archiveChangeRequest failed:', e);
    const detail =
      e.code === '22P02'
        ? 'مقدار وضعیت «بایگانی» در پایگاه داده تعریف نشده است.'
        : e.message || 'خطای ناشناخته';
    return res.status(500).json({
      message: 'خطا در خارج کردن از کارتابل',
      detail,
    });
  } finally {
    client.release();
  }
}

// expose new handlers
module.exports.createChangeRequest = createChangeRequest;
module.exports.listChangeRequests = listChangeRequests;
module.exports.approveChangeRequest = approveChangeRequest;
module.exports.rejectChangeRequest = rejectChangeRequest;
module.exports.archiveChangeRequest = archiveChangeRequest;

/**
 * انتقال مقصد از یک اعلام بار به اعلام بار دیگر
 * PUT /api/v1/freight-announcements/:id/transfer-destination
 * Body: { destinationId, targetAnnouncementId, newPosition }
 */
async function transferDestination(req, res) {
  let sourceAnnouncementId = req.params.id;
  const { destinationId, targetAnnouncementId, newPosition } = req.body || {};
  const userId = req.user?.userId || req.user?.id;
  // ساخت userName به فرمت "username - name - role"
  // ابتدا باید name رو از دیتابیس بخونیم چون در JWT token نیست
  let userFullName = '';
  if (userId) {
    try {
      const userCheck = await pool.query(`
        SELECT column_name 
        FROM information_schema.columns 
        WHERE table_name = 'users' 
        AND column_name IN ('full_name', 'name')
      `);
      const hasFullName = userCheck.rows.some(r => r.column_name === 'full_name');
      const hasName = userCheck.rows.some(r => r.column_name === 'name');
      const nameColumn = hasFullName ? 'full_name' : (hasName ? 'name' : 'username');
      
      const userRow = await pool.query(`SELECT ${nameColumn} as display_name FROM users WHERE id = $1`, [userId]);
      if (userRow.rows.length > 0) {
        userFullName = userRow.rows[0].display_name || '';
      }
    } catch (e) {
      console.error('Failed to fetch user name:', e);
    }
  }
  
  const userName = (() => {
    const username = req.user?.username || '';
    const name = userFullName;
    const role = req.user?.role || '';
    
    // نقش‌های فارسی
    const roleLabels = {
      'transport_user': 'کاربر ترابری (شرکت)',
      'personal_transport_user': 'کاربر ترابری (شخصی)',
      'planner': 'کارمند برنامه‌ریزی',
      'planner_manager': 'مدیر برنامه‌ریزی',
      'transport_finance': 'مالی ترابری',
      'finance': 'مالی شعب',
      'central_finance': 'مالی ستاد',
      'admin': 'مدیر سیستم',
      'system': 'سیستم'
    };
    const roleLabel = roleLabels[role] || role || '';
    
    if (username && name && roleLabel) {
      return `${username} - ${name} - ${roleLabel}`;
    } else if (username && name) {
      return `${username} - ${name}`;
    } else if (username) {
      return username;
    } else if (name) {
      return name;
    }
    return 'کاربر';
  })();

  console.log('🔄 [transferDestination] Request received:', {
    sourceAnnouncementId,
    destinationId,
    targetAnnouncementId,
    newPosition,
    userId,
    userName
  });

  if (!destinationId || !targetAnnouncementId || !newPosition) {
    return res.status(400).json({ message: 'پارامترهای destinationId، targetAnnouncementId و newPosition الزامی است.' });
  }

  if (newPosition < 1) {
    return res.status(400).json({ message: 'موقعیت جدید باید بین 1 تا 4 باشد.' });
  }

  const client = await pool.connect();
  try {
    // DDL باید قبل از BEGIN باشد تا تراکنش ستون جدید را ببیند
    await ensureDestinationLoadingDateColumn();
    await ensureDestinationPlatformArrivalColumn();

    await client.query('BEGIN');

    // بررسی target announcement اول (ثابت است)
    const { rows: targetRows } = await client.query(
      `SELECT id, announcement_code, status, notes, platform_arrival_time, cargo_value, created_by_user_id
       FROM freight_announcements WHERE id = $1 FOR UPDATE`,
      [targetAnnouncementId]
    );
    if (targetRows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'اعلام بار هدف یافت نشد.' });
    }
    const targetAnn = targetRows[0];
    const targetLine = await client.query(
      `SELECT line_type FROM freight_announcements WHERE id = $1`,
      [targetAnnouncementId]
    );
    const dairyTarget = isDairyLineTypeValue(targetLine.rows[0]?.line_type);
    const maxPosition = dairyTarget ? 10 : 4;
    if (newPosition > maxPosition) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        message: dairyTarget
          ? 'موقعیت جدید باید بین 1 تا 10 باشد.'
          : 'موقعیت جدید باید بین 1 تا 4 باشد.',
      });
    }

    // مقصد را با id پیدا کن؛ اگر روی source درخواستی نبود، مالک فعلی را بگیر
    let effectiveSourceId = sourceAnnouncementId;
    let { rows: destRows } = await client.query(
      `SELECT id, city, representative_name, tonnage, freight_cost, freight_announcement_id
       FROM freight_destinations
       WHERE id = $1 AND freight_announcement_id = $2 FOR UPDATE`,
      [destinationId, sourceAnnouncementId]
    );

    if (destRows.length === 0) {
      const { rows: ownedRows } = await client.query(
        `SELECT id, city, representative_name, tonnage, freight_cost, freight_announcement_id
         FROM freight_destinations
         WHERE id = $1 FOR UPDATE`,
        [destinationId]
      );
      if (ownedRows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ message: 'مقصد یافت نشد.' });
      }

      if (String(ownedRows[0].freight_announcement_id) === String(targetAnnouncementId)) {
        await client.query('COMMIT');
        return res.status(200).json({
          message: 'مقصد از قبل روی اعلام‌بار هدف بود.',
          sourceAnnouncementId,
          targetAnnouncementId,
          destinationId,
          newPosition,
          alreadyOnTarget: true,
          sourceAnnouncementDeleted: false,
        });
      }

      effectiveSourceId = ownedRows[0].freight_announcement_id;
      destRows = ownedRows;
      console.log('♻️ [transferDestination] remapped stale source:', {
        requestedSource: sourceAnnouncementId,
        actualSource: effectiveSourceId,
        destinationId,
      });
    }

    const { rows: sourceRows } = await client.query(
      `SELECT id, announcement_code, status, notes, platform_arrival_time, cargo_value, created_by_user_id
       FROM freight_announcements WHERE id = $1 FOR UPDATE`,
      [effectiveSourceId]
    );
    if (sourceRows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'اعلام بار مبدا یافت نشد.' });
    }
    const sourceAnn = sourceRows[0];
    const destination = destRows[0];
    sourceAnnouncementId = effectiveSourceId;

    console.log('📋 [transferDestination] Found:', {
      sourceAnnouncement: { id: sourceAnn.id, code: sourceAnn.announcement_code },
      targetAnnouncement: { id: targetAnn.id, code: targetAnn.announcement_code },
      destination: { id: destination.id, city: destination.city },
    });

    // گرفتن مقاصد target برای تعیین موقعیت (مرتب‌سازی مثل لیست زنده: sort_order سپس created_at)
    const hasSortOrder = await ensureDestinationSortOrderColumn();
    const orderByClause = hasSortOrder
      ? 'ORDER BY COALESCE(sort_order, 999999) ASC, created_at ASC'
      : 'ORDER BY created_at ASC';
    const { rows: targetDestRows } = await client.query(
      `SELECT id, city, created_at
       FROM freight_destinations
       WHERE freight_announcement_id = $1
       ${orderByClause}`,
      [targetAnnouncementId]
    );
    if (
      dairyTarget &&
      String(effectiveSourceId) !== String(targetAnnouncementId) &&
      targetDestRows.filter((d) => String(d.id) !== String(destinationId)).length >= 10
    ) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'اعلام بار پاستوریزه حداکثر ۱۰ مقصد دارد.' });
    }

    console.log('🔍 [transferDestination] Target destinations before transfer:', {
      targetAnnouncementId,
      count: targetDestRows.length,
      destinations: targetDestRows.map((d, idx) => ({
        index: idx + 1,
        id: d.id,
        city: d.city,
        created_at: d.created_at,
        timestamp: new Date(d.created_at).getTime()
      }))
    });

    // ترتیب نهایی: مقصد در حال جابجایی را از لیست فعلی بردار و در newPosition قرار بده
    const others = targetDestRows.filter((d) => d.id !== destinationId);
    const insertIdx = Math.max(0, Math.min(Number(newPosition) - 1, others.length));
    const orderedIds = [
      ...others.slice(0, insertIdx).map((d) => d.id),
      destinationId,
      ...others.slice(insertIdx).map((d) => d.id),
    ];
    const actualPosition = insertIdx + 1;

    // created_at را هم برای سازگاری با کلاینت‌های قدیمی هم‌راستا نگه دار
    const baseTime = Date.now();
    const newCreatedAt = new Date(baseTime + insertIdx * 1000);

    console.log('📅 [transferDestination] Final position calculation:', {
      targetDestinationsCount: targetDestRows.length,
      requestedPosition: newPosition,
      actualPosition,
      orderedIds,
      newCreatedAt: newCreatedAt.toISOString(),
    });

    const isSameAnnouncementReorder = sourceAnnouncementId === targetAnnouncementId;

    // قبل از جابجایی: ارزش و تاریخ بارگیری/ساعت را روی بلوک مقصدها materialize کن
    // خود فیلدهای بلوک (cargo_value / delivery_date / loading_date / platform) هنگام UPDATE عوض نمی‌شوند
    if (!isSameAnnouncementReorder) {
      await materializeDestinationBlockFieldsFromAnnouncement(client, sourceAnnouncementId);
      await materializeDestinationBlockFieldsFromAnnouncement(client, targetAnnouncementId);
      // ارزش همین مقصدِ در حال انتقال را قطعی کن (حتی اگر قبلاً 0 بوده)
      await ensureDestinationOwnCargoValue(client, destinationId);
    }

    // انتقال/بازترتیب مقصد — فقط مالک ردیف و ترتیب؛ مشخصات بلوک دست نخورده
    await client.query(
      `UPDATE freight_destinations
       SET freight_announcement_id = $1,
           created_at = $2,
           original_created_by_user_id = COALESCE(
             original_created_by_user_id,
             (SELECT created_by_user_id FROM freight_announcements WHERE id = $4)
           )
       WHERE id = $3`,
      [targetAnnouncementId, newCreatedAt, destinationId, sourceAnnouncementId]
    );

    // شمارهٔ نمایشی همه مقصدهای هدف را یکدست کن تا Live همان ترتیب چیدمان را ببیند
    if (hasSortOrder) {
      for (let i = 0; i < orderedIds.length; i++) {
        await client.query(
          `UPDATE freight_destinations SET sort_order = $1, created_at = $2 WHERE id = $3`,
          [i, new Date(baseTime + i * 1000), orderedIds[i]]
        );
      }
    }

    console.log('✅ [transferDestination] Destination transferred:', {
      destinationId,
      from: sourceAnnouncementId,
      to: targetAnnouncementId,
      newPosition: actualPosition,
      newCreatedAt: newCreatedAt.toISOString()
    });

    // بررسی ترتیب نهایی مقاصد بعد از انتقال
    const { rows: finalDestRows } = await client.query(
      `SELECT id, city, created_at FROM freight_destinations
       WHERE freight_announcement_id = $1
       ${orderByClause}`,
      [targetAnnouncementId]
    );

    console.log('🔍 [transferDestination] Final destinations order after transfer:', {
      targetAnnouncementId,
      count: finalDestRows.length,
      destinations: finalDestRows.map((d, idx) => ({
        position: idx + 1,
        id: d.id,
        city: d.city,
        created_at: d.created_at,
        timestamp: new Date(d.created_at).getTime(),
        isTransferred: d.id === destinationId
      }))
    });

    // ثبت تاریخچه
    if (isSameAnnouncementReorder) {
      await logFreightHistory({
        announcementId: targetAnnouncementId,
        userId: userId,
        userName: userName,
        action: 'DESTINATION_REORDERED',
        oldStatus: targetAnn.status,
        newStatus: targetAnn.status,
        description: `ترتیب مقصد ${destination.city} به موقعیت ${actualPosition} تغییر کرد (توسط ${userName})`,
        ipAddress: req.ip,
        client: client
      });
    } else {
      // ثبت تاریخچه برای source announcement
      await logFreightHistory({
        announcementId: sourceAnnouncementId,
        userId: userId,
        userName: userName,
        action: 'DESTINATION_TRANSFERRED',
        oldStatus: sourceAnn.status,
        newStatus: sourceAnn.status,
        description: `مقصد ${destination.city} به اعلام بار ${targetAnn.announcement_code} منتقل شد (توسط ${userName})`,
        ipAddress: req.ip,
        client: client
      });

      // ثبت تاریخچه برای target announcement
      await logFreightHistory({
        announcementId: targetAnnouncementId,
        userId: userId,
        userName: userName,
        action: 'DESTINATION_RECEIVED',
        oldStatus: targetAnn.status,
        newStatus: targetAnn.status,
        description: `مقصد ${destination.city} از اعلام بار ${sourceAnn.announcement_code} دریافت شد (موقعیت: ${actualPosition}) (توسط ${userName})`,
        ipAddress: req.ip,
        client: client
      });
    }

    // بررسی اینکه آیا source announcement دیگر مقصدی ندارد
    const { rows: remainingDestRows } = await client.query(
      `SELECT COUNT(*) as count FROM freight_destinations WHERE freight_announcement_id = $1`,
      [sourceAnnouncementId]
    );
    const remainingDestCount = parseInt(remainingDestRows[0]?.count || '0', 10);
    
    // اگر همه مقاصد جابجا شدند، اعلام بار را حذف کن (اما مقاصد حذف نمی‌شوند - آنها به target منتقل شده‌اند)
    if (remainingDestCount === 0) {
      console.log('🗑️ [transferDestination] Source announcement has no destinations left, merging announcement:', {
        sourceAnnouncementId,
        sourceAnnouncementCode: sourceAnn.announcement_code,
        targetAnnouncementId,
        targetAnnouncementCode: targetAnn.announcement_code
      });

      // قبل از حذف مبدا: توضیحات کاربران مختلف را با " :- " روی هدف نگه دار
      const mergedNotes = joinAnnouncementNotes(targetAnn.notes, sourceAnn.notes);
      if (mergedNotes !== (targetAnn.notes || null)) {
        await client.query(
          `UPDATE freight_announcements SET notes = $1, updated_at = NOW() WHERE id = $2`,
          [mergedNotes, targetAnnouncementId]
        );
        console.log('📝 [transferDestination] Merged notes onto target:', {
          targetAnnouncementId,
          fromSource: sourceAnn.notes || null,
          mergedNotes,
        });
      }

      // قبل از حذف مبدا: ساعت حضور را روی خود مقصدها نگه داشته‌ایم؛ سطح اعلام‌بار هدف را از مبدا overwrite نکن
      // (هر مقصد ساعت/تاریخ خودش را دارد؛ کپی سطح ردیف باعث یکسان‌شدن نمایش همه مقصدها می‌شود)
      
      // 1. دریافت همه تاریخچه‌های source قبل از حذف
      const { rows: sourceHistoryRows } = await client.query(
        `SELECT id, user_id, user_name, action, old_status, new_status, field_changes, description, ip_address, created_at
         FROM freight_announcement_history
         WHERE freight_announcement_id = $1
         ORDER BY created_at ASC`,
        [sourceAnnouncementId]
      );
      
      console.log(`📚 [transferDestination] Found ${sourceHistoryRows.length} history entries to transfer from source announcement`);
      
      // 2. ثبت یک رکورد تاریخچه در target که نشان می‌دهد این اعلام بار از ادغام آمده
      await logFreightHistory({
        announcementId: targetAnnouncementId,
        userId: userId,
        userName: userName,
        action: 'ANNOUNCEMENT_MERGED',
        oldStatus: targetAnn.status,
        newStatus: targetAnn.status,
        description: `اعلام بار ${sourceAnn.announcement_code} با انتقال همه مقاصد به این اعلام بار ادغام شد. تاریخچه کامل اعلام بار ${sourceAnn.announcement_code} در ادامه آمده است. (توسط ${userName})`,
        ipAddress: req.ip,
        client: client
      });
      
      // 3. انتقال همه تاریخچه‌های source به target (با حفظ ترتیب زمانی)
      if (sourceHistoryRows.length > 0) {
        for (const historyRow of sourceHistoryRows) {
          // اضافه کردن پیشوند به description برای مشخص کردن که این تاریخچه از اعلام بار ادغام شده آمده
          const mergedDescription = `[از اعلام بار ${sourceAnn.announcement_code}]: ${historyRow.description}`;
          
          await client.query(
            `INSERT INTO freight_announcement_history 
             (freight_announcement_id, user_id, user_name, action, old_status, new_status, field_changes, description, ip_address, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [
              targetAnnouncementId, // انتقال به target
              historyRow.user_id,
              historyRow.user_name,
              historyRow.action,
              historyRow.old_status,
              historyRow.new_status,
              historyRow.field_changes,
              mergedDescription,
              historyRow.ip_address,
              historyRow.created_at // حفظ تاریخ اصلی
            ]
          );
        }
        console.log(`✅ [transferDestination] Transferred ${sourceHistoryRows.length} history entries to target announcement`);
      }
      
      // 4. حذف اعلام بار (تاریخچه‌ها قبلاً منتقل شده‌اند، پس با CASCADE حذف نمی‌شوند)
      // اما چون foreign key با ON DELETE CASCADE است، باید constraint را موقتاً غیرفعال کنیم
      // یا اینکه تاریخچه‌ها را قبلاً حذف کنیم (که ما این کار را نکردیم، بلکه منتقل کردیم)
      // پس باید constraint را موقتاً غیرفعال کنیم یا تاریخچه‌های قدیمی را حذف کنیم
      
      // حذف تاریخچه‌های قدیمی source (چون قبلاً به target منتقل شده‌اند)
      await client.query(
        `DELETE FROM freight_announcement_history WHERE freight_announcement_id = $1`,
        [sourceAnnouncementId]
      );
      
      // حالا می‌توانیم اعلام بار را حذف کنیم
      await client.query(
        `DELETE FROM freight_announcements WHERE id = $1`,
        [sourceAnnouncementId]
      );
      
      console.log('✅ [transferDestination] Source announcement deleted after transferring all history to target');
    } else if (!isSameAnnouncementReorder) {
      // مبدا هنوز مقصد دارد: ارزش بار و created_by را با مقصدهای باقی‌مانده هم‌راستا کن
      // توضیحات و ساعت حضور مبدا دست‌نخورده می‌مانند (متعلق به ردیف مبدا هستند)
      await syncAnnouncementAggregatesFromDestinations(client, sourceAnnouncementId);
    }

    if (!isSameAnnouncementReorder) {
      await syncAnnouncementAggregatesFromDestinations(client, targetAnnouncementId);
    }

    await client.query('COMMIT');
    
    console.log('✅ [transferDestination] Transfer completed successfully');

    try {
      const realtimeService = require('../services/realtimeService');
      realtimeService.notifyAnnouncementUpdate(
        targetAnnouncementId,
        'updated',
        {
          reason: 'destination_transferred',
          sourceAnnouncementId,
          destinationId,
          sourceAnnouncementDeleted: remainingDestCount === 0,
        },
        userId
      );
      if (remainingDestCount === 0) {
        realtimeService.notifyAnnouncementUpdate(
          sourceAnnouncementId,
          'cancelled',
          { reason: 'merged_into', targetAnnouncementId },
          userId
        );
      } else {
        realtimeService.notifyAnnouncementUpdate(
          sourceAnnouncementId,
          'updated',
          { reason: 'destination_transferred_out', destinationId, targetAnnouncementId },
          userId
        );
      }
      realtimeService.notifyGeneralUpdate(
        'dairy_arrangement_data_changed',
        {
          reason: 'destination_transferred',
          sourceAnnouncementId,
          targetAnnouncementId,
          destinationId,
        },
        userId
      );
    } catch (realtimeError) {
      console.error('❌ [transferDestination] realtime error:', realtimeError);
    }
    
    return res.status(200).json({ 
      message: 'انتقال مقصد با موفقیت انجام شد',
      sourceAnnouncementId,
      targetAnnouncementId,
      destinationId,
      newPosition: actualPosition,
      sourceAnnouncementDeleted: remainingDestCount === 0
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ [transferDestination] Error:', error);
    return res.status(500).json({ message: 'خطا در انتقال مقصد', details: error.message });
  } finally {
    client.release();
  }
}

module.exports.transferDestination = transferDestination;

/**
 * جدا کردن یک مقصد از اعلام‌بار فعلی و ساخت اعلام‌بار جدید فقط برای همان مقصد.
 * POST /api/v1/freight-announcements/:id/split-destination-to-new
 * body: { destinationId }
 */
async function splitDestinationToNewAnnouncement(req, res) {
  const { id: sourceAnnouncementId } = req.params;
  const { destinationId, vehicleType: requestedVehicleType } = req.body || {};
  const userId = req.user?.userId || req.user?.id;

  let userFullName = '';
  if (userId) {
    try {
      const userCheck = await pool.query(`
        SELECT column_name
        FROM information_schema.columns
        WHERE table_name = 'users'
        AND column_name IN ('full_name', 'name')
      `);
      const hasFullName = userCheck.rows.some((r) => r.column_name === 'full_name');
      const hasName = userCheck.rows.some((r) => r.column_name === 'name');
      const nameColumn = hasFullName ? 'full_name' : hasName ? 'name' : 'username';
      const userRow = await pool.query(`SELECT ${nameColumn} as display_name FROM users WHERE id = $1`, [userId]);
      if (userRow.rows.length > 0) userFullName = userRow.rows[0].display_name || '';
    } catch (e) {
      console.error('Failed to fetch user name:', e);
    }
  }

  const username = req.user?.username || '';
  const role = req.user?.role || '';
  const roleLabels = {
    transport_user: 'کاربر ترابری (شرکت)',
    personal_transport_user: 'کاربر ترابری (شخصی)',
    planner: 'کارمند برنامه‌ریزی',
    planner_manager: 'مدیر برنامه‌ریزی',
    admin: 'مدیر سیستم',
  };
  const roleLabel = roleLabels[role] || role || '';
  const userName =
    username && userFullName && roleLabel
      ? `${username} - ${userFullName} - ${roleLabel}`
      : username && userFullName
        ? `${username} - ${userFullName}`
        : username || userFullName || 'کاربر';

  if (!destinationId) {
    return res.status(400).json({ message: 'destinationId الزامی است.' });
  }

  const client = await pool.connect();
  try {
    // DDL باید قبل از BEGIN باشد تا تراکنش ستون جدید را ببیند
    const hasDestLoading = await ensureDestinationLoadingDateColumn();
    const hasDestPlatform = await ensureDestinationPlatformArrivalColumn();

    await client.query('BEGIN');

    // اول مالک واقعی مقصد را از روی destinationId پیدا کن
    // (ممکن است فرانت اشتباهاً id ردیف میزبان را بفرستد)
    const destOwnerSelectCols = [
      'id',
      'city',
      'freight_announcement_id',
      'cargo_value',
      'delivery_date',
      'original_created_by_user_id',
    ];
    if (hasDestLoading) destOwnerSelectCols.push('loading_date');
    if (hasDestPlatform) destOwnerSelectCols.push('platform_arrival_time');
    const { rows: destOwnerRows } = await client.query(
      `SELECT ${destOwnerSelectCols.join(', ')}
       FROM freight_destinations
       WHERE id = $1
       FOR UPDATE`,
      [destinationId]
    );
    if (destOwnerRows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'مقصد یافت نشد.' });
    }

    let effectiveSourceId = String(destOwnerRows[0].freight_announcement_id);
    if (String(sourceAnnouncementId) !== effectiveSourceId) {
      console.warn('⚠️ [splitDestinationToNewAnnouncement] source mismatch; using actual owner', {
        requestedSourceAnnouncementId: sourceAnnouncementId,
        actualSourceAnnouncementId: effectiveSourceId,
        destinationId,
      });
    }

    const { rows: sourceRows } = await client.query(
      `SELECT * FROM freight_announcements WHERE id = $1 FOR UPDATE`,
      [effectiveSourceId]
    );
    if (sourceRows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'اعلام بار مبدا یافت نشد.' });
    }
    const sourceAnn = sourceRows[0];
    const destination = {
      id: destOwnerRows[0].id,
      city: destOwnerRows[0].city,
      cargo_value: destOwnerRows[0].cargo_value,
      delivery_date: destOwnerRows[0].delivery_date,
      loading_date: hasDestLoading ? destOwnerRows[0].loading_date : null,
      platform_arrival_time: hasDestPlatform ? destOwnerRows[0].platform_arrival_time : null,
      original_created_by_user_id: destOwnerRows[0].original_created_by_user_id,
    };

    const { rows: countRows } = await client.query(
      `SELECT COUNT(*)::int AS count FROM freight_destinations WHERE freight_announcement_id = $1`,
      [effectiveSourceId]
    );
    if ((countRows[0]?.count || 0) <= 1) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        message: 'این مقصد تنها مقصد اعلام‌بار است؛ نیازی به جداسازی نیست.',
      });
    }

    await materializeDestinationBlockFieldsFromAnnouncement(client, effectiveSourceId);
    // ارزش همین مقصد را قبل از جداسازی قطعی کن تا ردیف جدید صفر نشود
    const ensuredCargo = await ensureDestinationOwnCargoValue(client, destinationId);
    // بعد از materialize دوباره بلوک مقصد را بخوان — مشخصات نباید از میزبان کپی شوند
    const destBlockSelectCols = [
      'cargo_value',
      'delivery_date',
      'original_created_by_user_id',
    ];
    if (hasDestLoading) destBlockSelectCols.push('loading_date');
    if (hasDestPlatform) destBlockSelectCols.push('platform_arrival_time');
    const { rows: destBlockRows } = await client.query(
      `SELECT ${destBlockSelectCols.join(', ')}
       FROM freight_destinations WHERE id = $1`,
      [destinationId]
    );
    if (destBlockRows[0]) {
      destination.cargo_value = destBlockRows[0].cargo_value;
      destination.delivery_date = destBlockRows[0].delivery_date;
      if (hasDestLoading) destination.loading_date = destBlockRows[0].loading_date;
      if (hasDestPlatform) {
        destination.platform_arrival_time = destBlockRows[0].platform_arrival_time;
      }
      destination.original_created_by_user_id = destBlockRows[0].original_created_by_user_id;
    }
    if (!(Number(destination.cargo_value) > 0) && ensuredCargo > 0) {
      destination.cargo_value = ensuredCargo;
    }

    const crypto = require('crypto');
    const newId = crypto.randomUUID();
    const annCode = `ANN-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const assignmentType = sourceAnn.assignment_type || 'company';
    const pendingStatus =
      assignmentType === 'personal' ? 'PendingPersonalAssignment' : 'PendingCompanyAssignment';
    // ردیف جدید باید دوباره قابل تخصیص باشد؛ وضعیت Assigned را از مبدا کپی نکن
    // (مبدا ممکن است Assigned باشد ولی راننده/خودرو روی اعلام‌بار جدید نمی‌آید)
    const keepPending = ['PendingPersonalAssignment', 'PendingCompanyAssignment'].includes(
      String(sourceAnn.status || '')
    );
    const newStatus = keepPending ? sourceAnn.status : pendingStatus;
    const vehicleType = requestedVehicleType || sourceAnn.vehicle_type || 'ده چرخ';
    const newCargoValue = Number(destination.cargo_value) || 0;
    const newCreatedBy =
      destination.original_created_by_user_id || sourceAnn.created_by_user_id || userId || null;
    // تاریخ بارگیری ردیف جدید = تاریخ بلوک مقصد (نه تاریخ میزبان مگر fallback)
    const newLoadingDate = destination.loading_date || sourceAnn.loading_date;
    // ساعت حضور ردیف جدید از بلوک مقصد (نه میزبان)
    const newPlatformArrival =
      destination.platform_arrival_time || null;

    // توضیحات چندکاربره: بخش مربوط به مقصد جداشونده را به ردیف جدید بده
    const { rows: remainingCreatorRows } = await client.query(
      `SELECT original_created_by_user_id
       FROM freight_destinations
       WHERE freight_announcement_id = $1 AND id <> $2`,
      [effectiveSourceId, destinationId]
    );
    const notesPartition = partitionNotesForDestinationSplit(sourceAnn.notes, {
      leavingCreatorId: newCreatedBy,
      remainingCreatorIds: remainingCreatorRows.map((r) => r.original_created_by_user_id),
    });

    await client.query(
      `INSERT INTO freight_announcements (
        id, announcement_code, loading_date, delivery_date, line_type, status, cargo_value,
        vehicle_type, assignment_type, assigned_driver_id, assigned_vehicle_id,
        total_freight_cost, platform_arrival_time, announcement_week_day, carton_count, pallet_count, loading_type,
        created_at, updated_at,
        origin_city, brand, representative_type, representative_name, priority, products, notes,
        created_by_user_id
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        $8, $9, NULL, NULL,
        $10, $11, $12, $13, $14, $15, NOW(), NOW(),
        $16, $17, $18, $19, $20, $21, $22, $23
      )`,
      [
        newId,
        annCode,
        newLoadingDate,
        null, // تاریخ تحویل اعلام‌بار از بلوک مقصدهاست؛ از میزبان کپی نکن
        sourceAnn.line_type,
        newStatus,
        newCargoValue,
        vehicleType,
        assignmentType,
        null, // کرایه کل میزبان را کپی نکن
        newPlatformArrival,
        sourceAnn.announcement_week_day || null,
        sourceAnn.carton_count || null,
        sourceAnn.pallet_count || null,
        sourceAnn.loading_type || null,
        sourceAnn.origin_city || null,
        sourceAnn.brand || null,
        sourceAnn.representative_type || null,
        sourceAnn.representative_name || null,
        sourceAnn.priority || null,
        sourceAnn.products || '[]',
        notesPartition.splitNotes,
        newCreatedBy,
      ]
    );

    // به‌روزرسانی توضیحات میزبان بعد از جداسازی
    if ((sourceAnn.notes || null) !== (notesPartition.hostNotes || null)) {
      await client.query(
        `UPDATE freight_announcements SET notes = $1, updated_at = NOW() WHERE id = $2`,
        [notesPartition.hostNotes, effectiveSourceId]
      );
    }

    const hasSortOrderOnSplit = await ensureDestinationSortOrderColumn();
    if (hasSortOrderOnSplit) {
      await client.query(
        `UPDATE freight_destinations
         SET freight_announcement_id = $1,
             original_created_by_user_id = COALESCE(original_created_by_user_id, $3),
             created_at = NOW(),
             sort_order = 0
         WHERE id = $2`,
        [newId, destinationId, newCreatedBy]
      );
    } else {
      await client.query(
        `UPDATE freight_destinations
         SET freight_announcement_id = $1,
             original_created_by_user_id = COALESCE(original_created_by_user_id, $3),
             created_at = NOW()
         WHERE id = $2`,
        [newId, destinationId, newCreatedBy]
      );
    }

    await syncAnnouncementAggregatesFromDestinations(client, effectiveSourceId);
    await syncAnnouncementAggregatesFromDestinations(client, newId);

    await logFreightHistory({
      announcementId: effectiveSourceId,
      userId: userId || null,
      userName,
      action: 'DESTINATION_SPLIT_OUT',
      oldStatus: sourceAnn.status,
      newStatus: sourceAnn.status,
      description: `مقصد ${destination.city} به اعلام‌بار جدید ${annCode} جدا شد (توسط ${userName})`,
      ipAddress: req.ip,
      client,
    });

    await logFreightHistory({
      announcementId: newId,
      userId: userId || null,
      userName,
      action: 'ANNOUNCEMENT_SPLIT_CREATED',
      oldStatus: null,
      newStatus,
      fieldChanges: {
        created_from: { old: null, new: effectiveSourceId },
        destination_id: { old: null, new: destinationId },
      },
      description: `اعلام‌بار جدید از جداسازی مقصد ${destination.city} از ${sourceAnn.announcement_code} ایجاد شد (توسط ${userName})`,
      ipAddress: req.ip,
      client,
    });

    await client.query('COMMIT');

    try {
      const realtimeService = require('../services/realtimeService');
      realtimeService.notifyAnnouncementUpdate(
        newId,
        'created',
        { reason: 'destination_split', sourceAnnouncementId: effectiveSourceId, destinationId },
        userId
      );
      realtimeService.notifyAnnouncementUpdate(
        effectiveSourceId,
        'updated',
        { reason: 'destination_split_out', destinationId, newAnnouncementId: newId },
        userId
      );
      realtimeService.notifyGeneralUpdate(
        'dairy_arrangement_data_changed',
        {
          reason: 'destination_split',
          sourceAnnouncementId: effectiveSourceId,
          newAnnouncementId: newId,
          destinationId,
        },
        userId
      );
    } catch (realtimeError) {
      console.error('❌ [splitDestinationToNewAnnouncement] realtime error:', realtimeError);
    }

    return res.status(200).json({
      message: 'مقصد به اعلام‌بار جدید منتقل شد',
      sourceAnnouncementId: effectiveSourceId,
      requestedSourceAnnouncementId: sourceAnnouncementId,
      newAnnouncementId: newId,
      newAnnouncementCode: annCode,
      destinationId,
      vehicleType,
      status: newStatus,
      notes: notesPartition.splitNotes,
      sourceNotes: notesPartition.hostNotes,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ [splitDestinationToNewAnnouncement]', error);
    return res.status(500).json({ message: 'خطا در جداسازی مقصد به اعلام‌بار جدید', details: error.message });
  } finally {
    client.release();
  }
}

module.exports.splitDestinationToNewAnnouncement = splitDestinationToNewAnnouncement;

/**
 * دریافت لیست انواع خودروهای موجود
 * GET /api/v1/freight-announcements/vehicle-types
 */
async function getVehicleTypes(req, res) {
  try {
    const { rows } = await pool.query(
      `SELECT DISTINCT vehicle_type, vehicle_category
       FROM vehicles
       WHERE vehicle_type IS NOT NULL AND vehicle_type != ''
       ORDER BY vehicle_type ASC`
    );
    
    // اگر vehicle_type خالی بود، از vehicle_category استفاده می‌کنیم
    const types = rows
      .map(r => r.vehicle_type || r.vehicle_category)
      .filter(t => t && t.trim() !== '')
      .filter((value, index, self) => self.indexOf(value) === index) // حذف تکراری‌ها
      .sort();
    
    console.log('📋 [getVehicleTypes] Found vehicle types:', types);
    
    return res.json({ vehicleTypes: types });
  } catch (error) {
    console.error('❌ [getVehicleTypes] Error:', error);
    return res.status(500).json({ message: 'خطا در دریافت لیست انواع خودرو', details: error.message });
  }
}

/**
 * تغییر نوع خودرو یک اعلام بار
 * PUT /api/v1/freight-announcements/:id/vehicle-type
 * Body: { vehicleType }
 */
async function changeVehicleType(req, res) {
  const { id: announcementId } = req.params;
  const { vehicleType } = req.body || {};
  const { id: userId, name, username, role } = req.user || {};
  const roleNorm = String(role || '').toLowerCase();
  if (roleNorm === 'carrier_user' || roleNorm === 'viewer' || roleNorm === 'inspector') {
    return res.status(403).json({ message: 'شما مجاز به تغییر نوع خودرو نیستید.' });
  }
  const userName = username 
    ? (name ? `${username} - ${name}` : username)
    : (name || 'کاربر');

  console.log('🔄 [changeVehicleType] Request received:', {
    announcementId,
    vehicleType,
    userId,
    userName
  });

  if (!vehicleType || vehicleType.trim() === '') {
    return res.status(400).json({ message: 'نوع خودرو الزامی است.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // بررسی اعلام بار
    const { rows: annRows } = await client.query(
      `SELECT id, announcement_code, status, vehicle_type, line_type
       FROM freight_announcements
       WHERE id = $1 FOR UPDATE`,
      [announcementId]
    );
    if (annRows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'اعلام بار یافت نشد.' });
    }
    const announcement = annRows[0];

    // پاستوریزه و لبنیات-فروتلند (فارسی یا انگلیسی)
    if (!isDairyOrAmbientLineType(announcement.line_type)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'تغییر نوع خودرو فقط برای پاستوریزه و لبنیات-فروتلند مجاز است.' });
    }

    const oldVehicleType = announcement.vehicle_type;

    // تغییر نوع خودرو
    await client.query(
      `UPDATE freight_announcements
       SET vehicle_type = $1, updated_at = NOW()
       WHERE id = $2`,
      [vehicleType, announcementId]
    );

    console.log('✅ [changeVehicleType] Vehicle type changed:', {
      announcementId,
      oldVehicleType,
      newVehicleType: vehicleType
    });

    // ثبت تاریخچه
    await logFreightHistory({
      announcementId: announcementId,
      userId: userId,
      userName: userName,
      action: 'VEHICLE_TYPE_CHANGED',
      oldStatus: announcement.status,
      newStatus: announcement.status,
      fieldChanges: {
        vehicle_type: {
          old: oldVehicleType,
          new: vehicleType
        }
      },
      description: `نوع خودرو از "${oldVehicleType}" به "${vehicleType}" تغییر یافت (توسط ${userName})`,
      ipAddress: req.ip,
      client: client
    });

    await client.query('COMMIT');
    
    console.log('✅ [changeVehicleType] Change completed successfully');
    
    return res.status(200).json({ 
      message: 'نوع خودرو با موفقیت تغییر یافت',
      announcementId,
      oldVehicleType,
      newVehicleType: vehicleType
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ [changeVehicleType] Error:', error);
    return res.status(500).json({ message: 'خطا در تغییر نوع خودرو', details: error.message });
  } finally {
    client.release();
  }
}

module.exports.getVehicleTypes = getVehicleTypes;
module.exports.changeVehicleType = changeVehicleType;

/**
 * دریافت لیست تراکنش‌های مالی حمل
 * GET /api/v1/freight-transactions
 */
async function getFreightTransactions(req, res) {
  try {
    // بررسی وجود فیلد bill_of_lading_number
    const columnCheck = await pool.query(`
      SELECT column_name 
      FROM information_schema.columns 
      WHERE table_name = 'freight_transactions' 
      AND column_name = 'bill_of_lading_number'
    `);
    const hasBillOfLadingNumber = columnCheck.rows.length > 0;

    const billOfLadingColumn = hasBillOfLadingNumber ? 'ft.bill_of_lading_number,' : 'NULL as bill_of_lading_number,';
    
    // بررسی وجود فیلدهای referral
    const referralCheck = await pool.query(`
      SELECT column_name 
      FROM information_schema.columns 
      WHERE table_name = 'freight_transactions' 
      AND column_name = 'referral_status'
    `);
    const hasReferralFields = referralCheck.rows.length > 0;
    
    // بررسی وجود فیلد central_finance_rejection_notes و destination_id
    const rejectionNotesCheck = await pool.query(`
      SELECT column_name 
      FROM information_schema.columns 
      WHERE table_name = 'freight_transactions' 
      AND column_name IN ('central_finance_rejection_notes', 'destination_id')
    `);
    const hasRejectionNotesField = rejectionNotesCheck.rows.some(r => r.column_name === 'central_finance_rejection_notes');
    const hasDestinationId = rejectionNotesCheck.rows.some(r => r.column_name === 'destination_id');
    
    const destinationIdColumn = hasDestinationId ? 'ft.destination_id,' : 'NULL as destination_id,';
    const referralColumns = hasReferralFields 
      ? `ft.referral_status, ft.referral_notes, ft.referred_at, ft.referred_by,${hasRejectionNotesField ? ' ft.central_finance_rejection_notes,' : ' NULL as central_finance_rejection_notes,'}`
      : 'NULL as referral_status, NULL as referral_notes, NULL as referred_at, NULL as referred_by, NULL as central_finance_rejection_notes,';
    
    const { rows } = await pool.query(`
      SELECT 
        ft.id,
        ft.announcement_id,
        ${destinationIdColumn}
        ft.amount,
        ft.transaction_date,
        ${billOfLadingColumn}
        ${referralColumns}
        ft.is_paid,
        ft.notes,
        ft.invoice_image_path,
        ft.receipt_image_path,
        ft.extra_document_image_path,
        ft.created_at,
        ft.updated_at,
        fa.announcement_code,
        fa.loading_date,
        fa.assignment_type,
        fa.assigned_driver_id,
        fa.assigned_vehicle_id
      FROM freight_transactions ft
      LEFT JOIN freight_announcements fa ON ft.announcement_id = fa.id
      ORDER BY ft.created_at DESC
    `);

    // تبدیل تاریخ‌ها و normalize کردن
    const transactions = rows.map(row => ({
      id: row.id,
      announcementId: row.announcement_id,
      destinationId: row.destination_id || null,
      amount: parseFloat(row.amount) || 0,
      transactionDate: row.transaction_date ? new Date(row.transaction_date) : new Date(),
      billOfLadingNumber: row.bill_of_lading_number || null,
      referralStatus: row.referral_status || null,
      referralNotes: row.referral_notes || null,
      centralFinanceRejectionNotes: row.central_finance_rejection_notes || null,
      referredAt: row.referred_at ? new Date(row.referred_at) : null,
      referredBy: row.referred_by || null,
      isPaid: row.is_paid || false,
      notes: row.notes || null,
      invoiceImage: row.invoice_image_path || null,
      receiptImage: row.receipt_image_path || null,
      extraDocumentImage: row.extra_document_image_path || null,
    }));

    res.json(transactions);
  } catch (error) {
    console.error('❌ [getFreightTransactions] Error:', error);
    res.status(500).json({ message: 'خطا در دریافت تراکنش‌های مالی حمل', details: error.message });
  }
}

/**
 * ایجاد تراکنش مالی جدید
 * POST /api/v1/freight-transactions
 * Body: { announcementId, amount, transactionDate, notes?, isPaid?, invoiceImage?, receiptImage?, extraDocumentImage? }
 */
async function createFreightTransaction(req, res) {
  try {
    const { announcementId, destinationId, amount, transactionDate, billOfLadingNumber, notes, isPaid, invoiceImage, receiptImage, extraDocumentImage } = req.body;
    
    // تبدیل isPaid به boolean - اگر undefined یا null باشد، false می‌شود
    const finalIsPaid = isPaid === true || isPaid === 'true' || isPaid === 1;
    const { id: userId } = req.user || {};

    if (!announcementId || !amount || !transactionDate) {
      return res.status(400).json({ message: 'پارامترهای announcementId، amount و transactionDate الزامی است.' });
    }

    // بررسی وجود اعلام بار
    const annCheck = await pool.query('SELECT id FROM freight_announcements WHERE id = $1', [announcementId]);
    if (annCheck.rows.length === 0) {
      return res.status(404).json({ message: 'اعلام بار یافت نشد.' });
    }

    // ایجاد ID منحصر به فرد
    const transactionId = `FT-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

    // تبدیل transactionDate به Date object اگر string است
    let transDate;
    if (typeof transactionDate === 'string') {
      transDate = new Date(transactionDate);
    } else {
      transDate = transactionDate;
    }

    // ذخیره فایل‌ها - مسیر فایل‌ها در دیتابیس ذخیره می‌شود
    // invoiceImage, receiptImage, extraDocumentImage باید مسیر فایل‌های آپلود شده باشند

    // بررسی وجود فیلدهای bill_of_lading_number و destination_id
    const columnCheck = await pool.query(`
      SELECT column_name 
      FROM information_schema.columns 
      WHERE table_name = 'freight_transactions' 
      AND column_name IN ('bill_of_lading_number', 'destination_id')
    `);
    const hasBillOfLadingNumber = columnCheck.rows.some(r => r.column_name === 'bill_of_lading_number');
    const hasDestinationId = columnCheck.rows.some(r => r.column_name === 'destination_id');

    // بررسی وجود transaction موجود برای این announcement و destination
    // اگر destinationId وجود دارد و فیلد در دیتابیس هم وجود دارد، بر اساس آن جستجو کن
    let existingTransactionCheck;
    if (destinationId && hasDestinationId) {
      existingTransactionCheck = await pool.query(
        'SELECT id FROM freight_transactions WHERE announcement_id = $1 AND destination_id = $2 ORDER BY created_at DESC LIMIT 1',
        [announcementId, destinationId]
      );
    } else if (hasDestinationId) {
      // اگر فیلد وجود دارد اما destinationId نداریم
      existingTransactionCheck = await pool.query(
        'SELECT id FROM freight_transactions WHERE announcement_id = $1 AND destination_id IS NULL ORDER BY created_at DESC LIMIT 1',
        [announcementId]
      );
    } else {
      // اگر فیلد destination_id وجود ندارد، فقط بر اساس announcement_id جستجو کن
      existingTransactionCheck = await pool.query(
        'SELECT id FROM freight_transactions WHERE announcement_id = $1 ORDER BY created_at DESC LIMIT 1',
        [announcementId]
      );
    }
    const hasExistingTransaction = existingTransactionCheck.rows.length > 0;
    const existingTransactionId = hasExistingTransaction ? existingTransactionCheck.rows[0].id : null;

    // اگر فیلد در دیتابیس وجود دارد، billOfLadingNumber هم الزامی است
    if (hasBillOfLadingNumber && !billOfLadingNumber) {
      return res.status(400).json({ message: 'پارامتر billOfLadingNumber الزامی است.' });
    }

    let insertQuery, insertValues, updateQuery, updateValues;
    if (hasBillOfLadingNumber && hasDestinationId) {
      // اگر هر دو فیلد وجود دارند
      insertQuery = `
        INSERT INTO freight_transactions (
          id,
          announcement_id,
          destination_id,
          amount,
          transaction_date,
          bill_of_lading_number,
          is_paid,
          notes,
          invoice_image_path,
          receipt_image_path,
          extra_document_image_path,
          created_at,
          updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW(), NOW())
        RETURNING *
      `;
      insertValues = [
        transactionId,
        announcementId,
        destinationId || null,
        parseFloat(amount),
        transDate,
        billOfLadingNumber.trim(),
        finalIsPaid,
        notes || null,
        invoiceImage || null,
        receiptImage || null,
        extraDocumentImage || null
      ];
    } else if (hasBillOfLadingNumber && !hasDestinationId) {
      // اگر فقط bill_of_lading_number وجود دارد
      insertQuery = `
        INSERT INTO freight_transactions (
          id,
          announcement_id,
          amount,
          transaction_date,
          bill_of_lading_number,
          is_paid,
          notes,
          invoice_image_path,
          receipt_image_path,
          extra_document_image_path,
          created_at,
          updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW(), NOW())
        RETURNING *
      `;
      insertValues = [
        transactionId,
        announcementId,
        parseFloat(amount),
        transDate,
        billOfLadingNumber.trim(),
        finalIsPaid,
        notes || null,
        invoiceImage || null,
        receiptImage || null,
        extraDocumentImage || null
      ];
    } else {
      // اگر فیلد وجود ندارد، بدون آن insert کن
      insertQuery = `
        INSERT INTO freight_transactions (
          id,
          announcement_id,
          amount,
          transaction_date,
          is_paid,
          notes,
          invoice_image_path,
          receipt_image_path,
          extra_document_image_path,
          created_at,
          updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW())
        RETURNING *
      `;
      insertValues = [
        transactionId,
        announcementId,
        parseFloat(amount),
        transDate,
        finalIsPaid,
        notes || null,
        invoiceImage || null,
        receiptImage || null,
        extraDocumentImage || null
      ];
    }

    let rows;
    if (hasExistingTransaction && existingTransactionId) {
      // Update transaction موجود
      if (hasBillOfLadingNumber && hasDestinationId) {
        updateQuery = `
          UPDATE freight_transactions 
          SET amount = $1,
              transaction_date = $2,
              destination_id = $3,
              bill_of_lading_number = $4,
              is_paid = $5,
              notes = $6,
              invoice_image_path = COALESCE($7, invoice_image_path),
              receipt_image_path = COALESCE($8, receipt_image_path),
              extra_document_image_path = COALESCE($9, extra_document_image_path),
              updated_at = NOW()
          WHERE id = $10
          RETURNING *
        `;
        updateValues = [
          parseFloat(amount),
          transDate,
          destinationId || null,
          billOfLadingNumber.trim(),
          finalIsPaid,
          notes || null,
          invoiceImage || null,
          receiptImage || null,
          extraDocumentImage || null,
          existingTransactionId
        ];
      } else if (hasBillOfLadingNumber) {
        updateQuery = `
          UPDATE freight_transactions 
          SET amount = $1,
              transaction_date = $2,
              bill_of_lading_number = $3,
              is_paid = $4,
              notes = $5,
              invoice_image_path = COALESCE($6, invoice_image_path),
              receipt_image_path = COALESCE($7, receipt_image_path),
              extra_document_image_path = COALESCE($8, extra_document_image_path),
              updated_at = NOW()
          WHERE id = $9
          RETURNING *
        `;
        updateValues = [
          parseFloat(amount),
          transDate,
          billOfLadingNumber.trim(),
          finalIsPaid,
          notes || null,
          invoiceImage || null,
          receiptImage || null,
          extraDocumentImage || null,
          existingTransactionId
        ];
      } else {
        updateQuery = `
          UPDATE freight_transactions 
          SET amount = $1,
              transaction_date = $2,
              is_paid = $3,
              notes = $4,
              invoice_image_path = COALESCE($5, invoice_image_path),
              receipt_image_path = COALESCE($6, receipt_image_path),
              extra_document_image_path = COALESCE($7, extra_document_image_path),
              updated_at = NOW()
          WHERE id = $8
          RETURNING *
        `;
        updateValues = [
          parseFloat(amount),
          transDate,
          finalIsPaid,
          notes || null,
          invoiceImage || null,
          receiptImage || null,
          extraDocumentImage || null,
          existingTransactionId
        ];
      }
      const updateResult = await pool.query(updateQuery, updateValues);
      rows = updateResult.rows;
      console.log('✅ [createFreightTransaction] Transaction updated:', existingTransactionId);
    } else {
      // ایجاد transaction جدید
      const insertResult = await pool.query(insertQuery, insertValues);
      rows = insertResult.rows;
      console.log('✅ [createFreightTransaction] Transaction created:', transactionId);
    }

    const transaction = {
      ...rows[0],
      transactionDate: rows[0].transaction_date,
      announcementId: rows[0].announcement_id,
      destinationId: rows[0].destination_id || null,
      billOfLadingNumber: rows[0].bill_of_lading_number || null,
      isPaid: rows[0].is_paid || false,
      invoiceImage: rows[0].invoice_image_path || null,
      receiptImage: rows[0].receipt_image_path || null,
      extraDocumentImage: rows[0].extra_document_image_path || null,
    };

    res.status(hasExistingTransaction ? 200 : 201).json(transaction);
  } catch (error) {
    console.error('❌ [createFreightTransaction] Error:', error);
    res.status(500).json({ message: 'خطا در ایجاد تراکنش مالی', details: error.message });
  }
}

/**
 * ارجاع تراکنش به ستاد مالی
 * POST /api/v1/freight-transactions/:announcementId/refer
 */
async function referTransactionToHeadquarters(req, res) {
  try {
    const { announcementId } = req.params;
    const { destinationId, notes } = req.body;
    const { id: userId } = req.user || {};

    if (!announcementId) {
      return res.status(400).json({ message: 'شناسه اعلام بار الزامی است.' });
    }

    // بررسی وجود فیلد destination_id
    const destinationIdCheck = await pool.query(`
      SELECT column_name 
      FROM information_schema.columns 
      WHERE table_name = 'freight_transactions' 
      AND column_name = 'destination_id'
    `);
    const hasDestinationId = destinationIdCheck.rows.length > 0;

    // پیدا کردن تراکنش مربوط به این announcement و destination
    // اگر destinationId وجود دارد و فیلد در دیتابیس هم وجود دارد، بر اساس آن جستجو کن
    let transactionResult;
    if (destinationId && hasDestinationId) {
      transactionResult = await pool.query(
        'SELECT id, referred_by FROM freight_transactions WHERE announcement_id = $1 AND destination_id = $2 ORDER BY created_at DESC LIMIT 1',
        [announcementId, destinationId]
      );
    } else if (hasDestinationId) {
      // اگر فیلد وجود دارد اما destinationId نداریم
      transactionResult = await pool.query(
        'SELECT id, referred_by FROM freight_transactions WHERE announcement_id = $1 AND (destination_id IS NULL OR destination_id = \'\') ORDER BY created_at DESC LIMIT 1',
        [announcementId]
      );
    } else {
      // اگر فیلد destination_id وجود ندارد، فقط بر اساس announcement_id جستجو کن
      transactionResult = await pool.query(
        'SELECT id, referred_by FROM freight_transactions WHERE announcement_id = $1 ORDER BY created_at DESC LIMIT 1',
        [announcementId]
      );
    }

    if (transactionResult.rows.length === 0) {
      return res.status(404).json({ message: 'تراکنش یافت نشد. ابتدا تراکنش را ثبت کنید.' });
    }

    const transactionId = transactionResult.rows[0].id;

    // بررسی وجود فیلد referral_status
    const columnCheck = await pool.query(`
      SELECT column_name 
      FROM information_schema.columns 
      WHERE table_name = 'freight_transactions' 
      AND column_name = 'referral_status'
    `);
    const hasReferralFields = columnCheck.rows.length > 0;

    if (hasReferralFields) {
      // آپدیت وضعیت ارجاع
      await pool.query(`
        UPDATE freight_transactions 
        SET referral_status = 'referred',
            referral_notes = $1,
            referred_at = NOW(),
            referred_by = $2,
            updated_at = NOW()
        WHERE id = $3
      `, [notes || 'ارجاع به ستاد مالی', userId, transactionId]);
    } else {
      // اگر فیلد وجود ندارد، فقط لاگ کن
      console.log('⚠️ [referTransactionToHeadquarters] Referral fields not found in database. Please run migration.');
    }

    console.log('✅ [referTransactionToHeadquarters] Transaction referred:', transactionId);
    res.json({ 
      success: true, 
      message: 'تراکنش با موفقیت به ستاد مالی ارجاع شد',
      transactionId 
    });
  } catch (error) {
    console.error('❌ [referTransactionToHeadquarters] Error:', error);
    res.status(500).json({ message: 'خطا در ارجاع تراکنش', details: error.message });
  }
}

/**
 * تأیید تراکنش توسط ستاد مالی
 * POST /api/v1/freight-transactions/:announcementId/approve
 */
async function approveTransaction(req, res) {
  try {
    const { announcementId } = req.params;
    const { id: userId } = req.user || {};

    if (!announcementId) {
      return res.status(400).json({ message: 'شناسه اعلام بار الزامی است.' });
    }

    // پیدا کردن تراکنش مربوط به این announcement
    const transactionResult = await pool.query(
      'SELECT id FROM freight_transactions WHERE announcement_id = $1 ORDER BY created_at DESC LIMIT 1',
      [announcementId]
    );

    if (transactionResult.rows.length === 0) {
      return res.status(404).json({ message: 'تراکنش یافت نشد.' });
    }

    const transactionId = transactionResult.rows[0].id;

    // بررسی وجود فیلد referral_status
    const columnCheck = await pool.query(`
      SELECT column_name 
      FROM information_schema.columns 
      WHERE table_name = 'freight_transactions' 
      AND column_name = 'referral_status'
    `);
    const hasReferralFields = columnCheck.rows.length > 0;

    if (hasReferralFields) {
      // آپدیت وضعیت به approved
      await pool.query(`
        UPDATE freight_transactions 
        SET referral_status = 'approved',
            updated_at = NOW()
        WHERE id = $1
      `, [transactionId]);
    }

    console.log('✅ [approveTransaction] Transaction approved:', transactionId);
    res.json({ 
      success: true, 
      message: 'تراکنش با موفقیت تأیید شد.'
    });
  } catch (error) {
    console.error('❌ [approveTransaction] Error:', error);
    res.status(500).json({ message: 'خطا در تأیید تراکنش', details: error.message });
  }
}

/**
 * رد تراکنش توسط ستاد مالی و ارجاع به شعبه
 * POST /api/v1/freight-transactions/:announcementId/reject
 */
async function rejectTransaction(req, res) {
  try {
    const { announcementId } = req.params;
    const { destinationId, notes } = req.body;
    const { id: userId } = req.user || {};

    if (!announcementId) {
      return res.status(400).json({ message: 'شناسه اعلام بار الزامی است.' });
    }

    if (!notes || !notes.trim()) {
      return res.status(400).json({ message: 'توضیحات رد الزامی است.' });
    }

    // بررسی وجود فیلد destination_id
    const destinationIdCheck = await pool.query(`
      SELECT column_name 
      FROM information_schema.columns 
      WHERE table_name = 'freight_transactions' 
      AND column_name = 'destination_id'
    `);
    const hasDestinationId = destinationIdCheck.rows.length > 0;

    // پیدا کردن تراکنش مربوط به این announcement و destination
    let transactionResult;
    if (destinationId && hasDestinationId) {
      transactionResult = await pool.query(
        'SELECT id, referred_by FROM freight_transactions WHERE announcement_id = $1 AND destination_id = $2 ORDER BY created_at DESC LIMIT 1',
        [announcementId, destinationId]
      );
    } else if (hasDestinationId) {
      transactionResult = await pool.query(
        'SELECT id, referred_by FROM freight_transactions WHERE announcement_id = $1 AND (destination_id IS NULL OR destination_id = \'\') ORDER BY created_at DESC LIMIT 1',
        [announcementId]
      );
    } else {
      transactionResult = await pool.query(
        'SELECT id, referred_by FROM freight_transactions WHERE announcement_id = $1 ORDER BY created_at DESC LIMIT 1',
        [announcementId]
      );
    }

    if (transactionResult.rows.length === 0) {
      return res.status(404).json({ message: 'تراکنش یافت نشد.' });
    }

    const transactionId = transactionResult.rows[0].id;
    const referredBy = transactionResult.rows[0].referred_by; // کاربری که ارجاع داده

    // بررسی وجود فیلد referral_status
    const columnCheck = await pool.query(`
      SELECT column_name 
      FROM information_schema.columns 
      WHERE table_name = 'freight_transactions' 
      AND column_name = 'referral_status'
    `);
    const hasReferralFields = columnCheck.rows.length > 0;

    if (hasReferralFields) {
      // بررسی وجود فیلد central_finance_rejection_notes
      const rejectionNotesCheck = await pool.query(`
        SELECT column_name 
        FROM information_schema.columns 
        WHERE table_name = 'freight_transactions' 
        AND column_name = 'central_finance_rejection_notes'
      `);
      const hasRejectionNotesField = rejectionNotesCheck.rows.length > 0;

      if (hasRejectionNotesField) {
        // آپدیت وضعیت به rejected و ذخیره توضیحات رد
        await pool.query(`
          UPDATE freight_transactions 
          SET referral_status = 'rejected',
              central_finance_rejection_notes = $1,
              updated_at = NOW()
          WHERE id = $2
        `, [notes.trim(), transactionId]);
      } else {
        // اگر فیلد وجود ندارد، از referral_notes استفاده کن
        await pool.query(`
          UPDATE freight_transactions 
          SET referral_status = 'rejected',
              referral_notes = $1,
              updated_at = NOW()
          WHERE id = $2
        `, [notes.trim(), transactionId]);
      }
    }

    console.log('✅ [rejectTransaction] Transaction rejected:', transactionId, 'Referred by:', referredBy);
    res.json({ 
      success: true, 
      message: 'تراکنش رد شد و به شعبه ارجاع داده شد.'
    });
  } catch (error) {
    console.error('❌ [rejectTransaction] Error:', error);
    res.status(500).json({ message: 'خطا در رد تراکنش', details: error.message });
  }
}

module.exports.getFreightTransactions = getFreightTransactions;
module.exports.createFreightTransaction = createFreightTransaction;
module.exports.referTransactionToHeadquarters = referTransactionToHeadquarters;
module.exports.approveTransaction = approveTransaction;
module.exports.rejectTransaction = rejectTransaction;