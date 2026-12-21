// Role-based Access Control Configuration
// تعریف سطح دسترسی‌ها برای هر نقش

const rolePermissions = {
  // نقش ادمین - دسترسی کامل به تمام بخش‌ها
  admin: {
    menus: [
      'dashboard',
      'freight_planning',
      'freight_tracking',
      'support_tickets',
      'invoice_management',
      'invoice_list',
      'branch_expense_report',
      'technician_management',
      'outsourcing',
      'alerts',
      'parts_consumption_report',
      'repair_order_registration',
      'branch_management',
      'vehicle_management',
      'vehicle_documents',
      'insurance_management',
      'driver_management',
      'supplier_management',
      'parts_warehouse',
      'purchase_procurement',
      'vehicle_allocation'
    ],
    description: 'مدیر سیستم - دسترسی کامل'
  },

  // کارمند برنامه‌ریزی
  planner: {
    menus: [
      'freight_planning',
      'freight_tracking',
      'support_tickets'
    ],
    description: 'کارمند برنامه‌ریزی'
  },

  // کارشناس فروش — اعلام بار مستقیم به ترابری (بدون تایید مدیر)
  sales_expert: {
    menus: [
      'freight_planning',
      'freight_tracking',
      'support_tickets'
    ],
    description: 'کارشناس فروش'
  },

  // مدیر برنامه‌ریزی
  planner_manager: {
    menus: [
      'freight_planning',
      'freight_tracking',
      'support_tickets'
    ],
    description: 'مدیر برنامه‌ریزی'
  },

  // کاربر ترابری (شرکت)
  transport_user: {
    menus: [
      'freight_tracking',
      'upcoming_freight',
      'commission_archive'
    ],
    description: 'کاربر ترابری (شرکت) — بایگانی دوره‌های مالی فقط رویت'
  },

  // کاربر ترابری (خودرو شخصی)
  personal_transport_user: {
    menus: [
      'freight_tracking',
      'upcoming_freight'
    ],
    description: 'کاربر ترابری (خودرو شخصی)'
  },

  // کاربر باربری
  carrier_user: {
    menus: [
      'freight_tracking',
    ],
    description: 'کاربر باربری'
  },

  // مالی شعب
  finance: {
    menus: [
      'freight_tracking',
      'freight_finance',
      'invoice_registration',
      'invoice_list',
      'branch_expense_report',
      'support_tickets'
    ],
    description: 'مالی شعب'
  },

  // مالی مرکزی
  central_finance: {
    menus: [
      'freight_tracking',
      'freight_finance'
    ],
    description: 'مالی مرکزی'
  },

  // مالی ترابری
  transport_finance: {
    menus: [
      'freight_tracking',
      'freight_finance'
    ],
    description: 'مالی ترابری'
  },

  // تعمیرگاه
  workshop: {
    menus: [
      'technician_management',
      'outsourcing',
      'alerts',
      'parts_consumption_report',
      'support_tickets',
      'repair_order_registration'
    ],
    description: 'تعمیرگاه'
  },

  // ترابری (مدیریت ناوگان)
  transport: {
    menus: [
      'branch_management',
      'vehicle_management',
      'vehicle_documents',
      'insurance_management',
      'driver_management',
      'support_tickets',
      'repair_order_registration'
    ],
    description: 'ترابری (مدیریت ناوگان)'
  },

  // انبار
  warehouse: {
    menus: [
      'parts_warehouse',
      'purchase_procurement',
      'support_tickets'
    ],
    description: 'انبار'
  },

  // بازرگان (تدارکات)
  merchant: {
    menus: [
      'supplier_management',
      'parts_warehouse',
      'purchase_procurement'
    ],
    description: 'بازرگان (تدارکات)'
  },

  // کارشناس مدارک خودرو
  docs: {
    menus: [
      'vehicle_management',
      'vehicle_documents'
    ],
    description: 'کارشناس مدارک خودرو'
  },

  // کارشناس تصادفات
  accident: {
    menus: [
      'vehicle_management',
      'insurance_management'
    ],
    description: 'کارشناس تصادفات'
  },

  // کارشناس تغییر و تحول
  allocation: {
    menus: [
      'branch_management',
      'vehicle_management',
      'driver_management',
      'vehicle_allocation',
      'support_tickets'
    ],
    description: 'کارشناس تغییر و تحول'
  },

  // کارشناس بیمه
  insurance: {
    menus: [
      'vehicle_management',
      'insurance_management'
    ],
    description: 'کارشناس بیمه'
  },

  // بیننده — فقط مشاهده اعلام بار (بدون ویرایش)
  viewer: {
    menus: [
      'freight_tracking',
      'freight_archive'
    ],
    description: 'بیننده — مشاهده پیگیری زنده و آرشیو اعلام بار'
  },

  // بازرسی — کارتابل اعمال محدودیت + پیگیری زنده + منابع GPS
  inspector: {
    menus: [
      'inspection_workbench',
      'freight_tracking',
      'freight_archive',
      'gps_resources',
      'commission_archive'
    ],
    description: 'بازرسی — کارتابل، پیگیری زنده، آرشیو اعلام بار، منابع GPS و بایگانی دوره‌های مالی (فقط رویت)'
  },

  warehouse_keeper: {
    menus: [
      'freight_tracking',
      'freight_archive'
    ],
    description: 'انباردار — پیگیری زنده و آرشیو اعلام بار (صفحه مستقل؛ بدون داشبورد ترابری)'
  },

  branch_finance_manager: {
    menus: [
      'freight_tracking',
      'freight_archive',
      'branch_finance_users'
    ],
    description: 'مدیر مالی شعب — تعریف کاربران مالی شعب + پیگیری و آرشیو اعلام بار'
  },

  auditor: {
    menus: [
      'freight_tracking',
      'freight_archive',
      'commission_archive'
    ],
    description: 'حسابرس — بایگانی پورسانت + پیگیری و آرشیو اعلام بار'
  }
};

// تابع برای بررسی دسترسی منو
function hasMenuAccess(userRole, menuName) {
  if (!rolePermissions[userRole]) {
    return false;
  }
  return rolePermissions[userRole].menus.includes(menuName);
}

// تابع برای دریافت منوهای قابل دسترسی برای یک نقش
function getAccessibleMenus(userRole) {
  if (!rolePermissions[userRole]) {
    return [];
  }
  return rolePermissions[userRole].menus;
}

// تابع برای دریافت اطلاعات نقش
function getRoleInfo(userRole) {
  return rolePermissions[userRole] || null;
}

// تابع برای دریافت تمام نقش‌ها
function getAllRoles() {
  return Object.keys(rolePermissions);
}

module.exports = {
  rolePermissions,
  hasMenuAccess,
  getAccessibleMenus,
  getRoleInfo,
  getAllRoles
};











































