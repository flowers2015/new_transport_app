const express = require('express');
const router = express.Router();
const { authenticateToken, authorizeRole } = require('../middleware/authMiddleware');
const { authenticateTokenOrDashboardShare } = require('../middleware/dashboardShareAuth');
const dashShare = (tabs) => authenticateTokenOrDashboardShare(tabs);
const {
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
  getAssignmentStatistics,
  getRepresentativeStatistics,
  getRepresentativeFilterOptions,
  getRepresentativeDetails,
  getCityStatistics,
  getCityDetails,
  getLineAnalytics,
  cancelAssignment,
  createFinanceExceptionTour,
  updateFinanceExceptionTour,
  finalizeFinanceExceptionMetadata,
  rejectFinanceTour,
  FINANCE_EXCEPTION_TRANSPORT_ROLES,
  searchDispatchRoutes,
  createChangeRequest,
  listChangeRequests,
  approveChangeRequest,
  rejectChangeRequest,
  archiveChangeRequest,
  transferDestination,
  splitDestinationToNewAnnouncement,
  getVehicleTypes,
  changeVehicleType,
  updateIceCreamDisplayOrder,
  checkDuplicateBillOfLading,
} = require('../controllers/freightController');
const {
  referToCarrier,
  cancelCarrierReferral,
  carrierReturnToPersonal,
  carrierCompleteHandoff,
} = require('../controllers/carrierHandoffController');
const { getDairyRouteSuggestions } = require('../controllers/dairyRouteSuggestionController');
const {
  getDairyArrangement,
  saveDairyArrangement,
  updateDairyArrangementLock,
} = require('../controllers/dairyArrangementController');

const { getPerformanceIndex, getPersonalPerformanceIndex, getCompanyDriverPerformance, getDispatchLineStats } = require('../controllers/performanceIndexController');
const { getFreightOpsDashboard, listOpsPeriods, compareOpsPeriods } = require('../controllers/freightOpsDashboardController');

const PLANNER_ROLES = [
  'planner',
  'planner_manager',
  'sales_expert',
  'admin',
  'کارمند برنامه‌ریزی',
  'مدیر برنامه‌ریزی',
  'کارشناس فروش',
  'ادمین',
  'PlanningEmployee',
  'PlanningManager',
  'SalesExpert',
  'planning_employee',
  'planning_manager',
];

// Note: The roles 'PlanningManager' and 'Transportation Users' are placeholders.
// You should replace them with the actual roles defined in your user_role_enum.
// For example, 'Admin', 'LogisticsCoordinator', etc.

// GET routes for fetching freight announcements
router.get('/', authenticateToken, getFreightAnnouncements);

// Get freight history (Finalized announcements) with filters
router.get('/history', authenticateToken, getFreightHistory);

// تکراری بودن شماره بارنامه در سه ماه اخیر (شامل آرشیو)
router.get('/bill-of-lading-duplicates', authenticateToken, checkDuplicateBillOfLading);

// Get transport statistics for dashboard
router.get('/statistics', dashShare(['daily', 'lines']), getTransportStatistics);

// Get assignment statistics (detailed statistics for finalized assignments)
router.get('/assignment-statistics', dashShare(['lines']), getAssignmentStatistics);

// Get performance index (شاخص عملکرد)
router.get('/performance-index', dashShare(['performance']), getPerformanceIndex);
router.get('/personal-performance-index', dashShare(['performance']), getPersonalPerformanceIndex);
router.get('/company-driver-performance', dashShare(['performance']), getCompanyDriverPerformance);
router.get('/dispatch-line-stats', dashShare(['performance']), getDispatchLineStats);
router.get('/freight-ops-dashboard', dashShare(['freightOps']), getFreightOpsDashboard);
router.get('/freight-ops-dashboard/periods', dashShare(['freightOps']), listOpsPeriods);
router.get('/freight-ops-dashboard/compare', dashShare(['freightOps']), compareOpsPeriods);

// Get representative statistics (for transport dashboard)
router.get('/representative-statistics', dashShare(['representatives']), getRepresentativeStatistics);
router.get('/representative-filter-options', dashShare(['representatives']), getRepresentativeFilterOptions);

// Get representative details (vehicle assignments for a specific representative)
router.get('/representative-details', dashShare(['representatives']), getRepresentativeDetails);

// Get line analytics (per line/vehicle/destination medians)
router.get('/line-analytics', dashShare(['analytics']), getLineAnalytics);

router.get(
  '/routes/search',
  authenticateToken,
  authorizeRole([
    ...PLANNER_ROLES,
    'transport_user',
    'personal_transport_user',
    'transport_finance',
    'finance',
    'کاربر ترابری (شرکت)',
    'کاربر ترابری (شخصی)',
    'مالی ترابری',
    'مالی شعب',
  ]),
  searchDispatchRoutes
);

router.post(
  '/dairy-route-suggestions',
  authenticateToken,
  authorizeRole(['transport_user', 'personal_transport_user', 'planner', 'planner_manager', 'admin']),
  getDairyRouteSuggestions
);

const DAIRY_ARRANGEMENT_ROLES = [
  'transport_user',
  'personal_transport_user',
  'planner',
  'planner_manager',
  'sales_expert',
  'admin',
];

router.get(
  '/dairy-arrangement',
  authenticateToken,
  authorizeRole(DAIRY_ARRANGEMENT_ROLES),
  getDairyArrangement
);
router.put(
  '/dairy-arrangement',
  authenticateToken,
  authorizeRole(DAIRY_ARRANGEMENT_ROLES),
  saveDairyArrangement
);
router.post(
  '/dairy-arrangement/locks',
  authenticateToken,
  authorizeRole(DAIRY_ARRANGEMENT_ROLES),
  updateDairyArrangementLock
);

// Get city statistics (for transport dashboard)
router.get('/city-statistics', dashShare(['daily', 'representatives', 'analytics']), getCityStatistics);

// Get city details (vehicle assignments for a specific city)
router.get('/city-details', dashShare(['daily', 'representatives', 'analytics']), getCityDetails);

// Finalize assignments - اتمام تخصیص
router.post(
  '/finalize-assignments',
  authenticateToken,
  authorizeRole(['transport_user', 'personal_transport_user', 'planner_manager', 'transport_finance', 'admin']),
  finalizeAssignments
);

// ترتیب نمایش اعلام بار بستنی (سنجاق / جابجایی)
router.put(
  '/ice-cream-display-order',
  authenticateToken,
  authorizeRole(PLANNER_ROLES),
  updateIceCreamDisplayOrder
);

// Get history for a specific announcement (must be before /:id route)
router.get(
  '/:id/history',
  authenticateToken,
  authorizeRole(['planner', 'planner_manager', 'sales_expert', 'transport_user', 'personal_transport_user', 'finance', 'central_finance', 'transport_finance', 'viewer', 'inspector', 'warehouse_keeper', 'branch_finance_manager', 'auditor', 'admin']),
  getFreightAnnouncementHistory
);

// List change requests for planners (must be before /:id route)
router.get(
  '/change-requests',
  authenticateToken,
  authorizeRole(PLANNER_ROLES),
  listChangeRequests
);

// تور استثنایی مالی ترابری (قبل از /:id)
router.post(
  '/finance-exception',
  authenticateToken,
  authorizeRole(FINANCE_EXCEPTION_TRANSPORT_ROLES),
  createFinanceExceptionTour
);
router.put(
  '/:id/finance-exception',
  authenticateToken,
  authorizeRole(FINANCE_EXCEPTION_TRANSPORT_ROLES),
  updateFinanceExceptionTour
);
router.post(
  '/:id/finance-exception/finalize-metadata',
  authenticateToken,
  authorizeRole(FINANCE_EXCEPTION_TRANSPORT_ROLES),
  finalizeFinanceExceptionMetadata
);
router.post(
  '/:id/finance-reject',
  authenticateToken,
  authorizeRole(FINANCE_EXCEPTION_TRANSPORT_ROLES),
  rejectFinanceTour
);

router.get('/:id', authenticateToken, getFreightAnnouncementById);

// Create a new freight announcement
router.post(
  '/',
  authenticateToken,
  authorizeRole(['planner', 'planner_manager', 'sales_expert', 'admin']),
  createFreightAnnouncement
);

// Update an announcement (editable by planner before assignment, manager for status changes)
router.put(
  '/:id',
  authenticateToken,
  authorizeRole(['planner', 'planner_manager', 'sales_expert', 'warehouse_keeper', 'admin']),
  updateFreightAnnouncement
);

const MANAGER_APPROVE_ROLES = [
  'planner_manager',
  'planning_manager',
  'PlanningManager',
  'مدیر برنامه‌ریزی',
  'admin',
  'ادمین',
];

// Route to approve a freight announcement — فقط مدیر برنامه‌ریزی
router.post(
  '/:id/approve',
  authenticateToken,
  authorizeRole(MANAGER_APPROVE_ROLES),
  approveAnnouncement
);

// Route to reject a freight announcement
// Accessible only by users with the 'PlanningManager' role.
router.post(
  '/:id/reject',
  authenticateToken,
  authorizeRole(['planner_manager', 'admin']),
  rejectAnnouncement
);

// برگشت اعلام‌بار از ترابری شخصی به اعلام‌کننده (کارشناس فروش / کارمند برنامه‌ریزی)
router.post(
  '/:id/return-to-creator',
  authenticateToken,
  authorizeRole(['personal_transport_user', 'admin']),
  returnAnnouncementToCreator
);

// برگشت فقط یک مقصد به اعلام‌کننده (جداسازی در صورت چندمقصدی)
router.post(
  '/:id/return-destination-to-creator',
  authenticateToken,
  authorizeRole(['personal_transport_user', 'admin']),
  returnDestinationToCreator
);

// Route to assign a vehicle and driver to a freight announcement
// Accessible by 'Transportation Users'.
router.put(
  '/:id/assignment',
  authenticateToken,
  authorizeRole(['transport_user', 'personal_transport_user', 'planner_manager', 'admin', 'carrier_user']),
  assignVehicleAndDriver
);

// Cancel an assignment on an announcement (returns it to its queue)
const transportCancelRoles = [
  'transport_user',
  'personal_transport_user',
  'carrier_user',
  'کاربر ترابری (شرکت)',
  'کاربر ترابری شرکت',
  'کاربر ترابری (خودرو شخصی)',
  'کاربر ترابری شخصی',
  'کاربر ترابری (شخصی)',
  'planner_manager',
  'مدیر برنامه‌ریزی',
  'admin',
  'ادمین',
];
router.post(
  '/:id/cancel',
  authenticateToken,
  authorizeRole(transportCancelRoles),
  cancelAssignment
);

// Create change/split/merge request by transport
router.post(
  '/:id/change-request',
  authenticateToken,
  authorizeRole(['transport_user', 'personal_transport_user']),
  createChangeRequest
);

// Approve/Reject change requests
router.post(
  '/change-requests/:id/approve',
  authenticateToken,
  authorizeRole(PLANNER_ROLES),
  approveChangeRequest
);

router.post(
  '/change-requests/:id/reject',
  authenticateToken,
  authorizeRole(PLANNER_ROLES),
  rejectChangeRequest
);

// Archive change request (remove from queue)
router.post(
  '/change-requests/:id/archive',
  authenticateToken,
  authorizeRole(PLANNER_ROLES),
  archiveChangeRequest
);

// Switch assignment queue between company/personal
router.post(
  '/:id/assignment-queue',
  authenticateToken,
  authorizeRole(['planner', 'transport_user', 'personal_transport_user', 'planner_manager', 'admin']),
  setAssignmentQueue
);

// Get available vehicle types
router.get(
  '/vehicle-types',
  authenticateToken,
  authorizeRole(['transport_user', 'personal_transport_user', 'planner', 'planner_manager', 'admin']),
  getVehicleTypes
);

// Transfer destination from one announcement to another
router.put(
  '/:id/transfer-destination',
  authenticateToken,
  authorizeRole(['transport_user', 'personal_transport_user', 'planner', 'planner_manager', 'admin']),
  transferDestination
);

// Split one destination out into a brand-new announcement (own row)
router.post(
  '/:id/split-destination-to-new',
  authenticateToken,
  authorizeRole(['transport_user', 'personal_transport_user', 'planner', 'planner_manager', 'admin']),
  splitDestinationToNewAnnouncement
);

// Change vehicle type for an announcement
router.put(
  '/:id/vehicle-type',
  authenticateToken,
  authorizeRole([
    'transport_user',
    'personal_transport_user',
    'planner',
    'planner_manager',
    'admin',
    'ادمین',
    'کاربر ترابری (شرکت)',
    'کاربر ترابری (شخصی)',
    'کاربر ترابری شخصی',
    'کارمند برنامه‌ریزی',
    'مدیر برنامه‌ریزی',
  ]),
  changeVehicleType
);

// ارجاع به باربری (لبنیات-فروتلند)
router.post(
  '/:id/carrier-refer',
  authenticateToken,
  authorizeRole([
    'personal_transport_user',
    'کاربر ترابری (خودرو شخصی)',
    'کاربر ترابری شخصی',
    'کاربر ترابری (شخصی)',
    'Transportation_Personal_Vehicle_User',
    'admin',
    'ادمین',
  ]),
  referToCarrier
);

router.post(
  '/:id/carrier-cancel-refer',
  authenticateToken,
  authorizeRole([
    'personal_transport_user',
    'کاربر ترابری (خودرو شخصی)',
    'کاربر ترابری شخصی',
    'کاربر ترابری (شخصی)',
    'Transportation_Personal_Vehicle_User',
    'admin',
    'ادمین',
  ]),
  cancelCarrierReferral
);

router.post(
  '/:id/carrier-return',
  authenticateToken,
  authorizeRole(['carrier_user']),
  carrierReturnToPersonal
);

router.post(
  '/:id/carrier-complete',
  authenticateToken,
  authorizeRole(['carrier_user']),
  carrierCompleteHandoff
);

// Delete an announcement (allowed for planner/manager/admin when not finalized)
router.delete(
  '/:id',
  authenticateToken,
  authorizeRole(['planner', 'planner_manager', 'sales_expert', 'admin']),
  deleteFreightAnnouncement
);

module.exports = router;
