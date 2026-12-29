import React, { useState, useRef, useEffect } from 'react';
import { View, UserRole, User } from '../types';
import { WrenchScrewdriverIcon } from './icons/WrenchScrewdriverIcon';
import { ChevronDownIcon } from './icons/ChevronDownIcon';
import ChangePasswordDialog from './ChangePasswordDialog';

interface HeaderProps {
    onNavigate: (view: View) => void;
    alertsCount: number;
    currentUser?: User; // currentUser may be undefined before login
    onLogout: () => void;
    defaultDashboardView: View;
    /** وقتی تغییر رمز اجباری است، منوهای هدر غیرفعال می‌شوند */
    blockNavigation?: boolean;
}

const Header: React.FC<HeaderProps> = ({
    onNavigate,
    alertsCount,
    currentUser,
    onLogout,
    defaultDashboardView,
    blockNavigation = false,
}) => {
    const [isMgmtDropdownOpen, setMgmtDropdownOpen] = useState(false);
    const [isAdminDropdownOpen, setAdminDropdownOpen] = useState(false);
    const [showChangePasswordDialog, setShowChangePasswordDialog] = useState(false);
    const mgmtDropdownRef = useRef<HTMLDivElement>(null);
    const adminDropdownRef = useRef<HTMLDivElement>(null);

    const useOutsideAlerter = (ref: React.RefObject<HTMLDivElement>, close: () => void) => {
        useEffect(() => {
            function handleClickOutside(event: MouseEvent) {
                if (ref.current && !ref.current.contains(event.target as Node)) {
                    close();
                }
            }
            document.addEventListener("mousedown", handleClickOutside);
            return () => document.removeEventListener("mousedown", handleClickOutside);
        }, [ref, close]);
    };

    useOutsideAlerter(mgmtDropdownRef, () => setMgmtDropdownOpen(false));
    useOutsideAlerter(adminDropdownRef, () => setAdminDropdownOpen(false));

    const handleNavigate = (view: View) => {
        // Debug navigation
        console.log('[Header] Navigating to view:', view);
        setMgmtDropdownOpen(false);
        setAdminDropdownOpen(false);
        onNavigate(view);
    };
    
    const hasAccess = (allowedRoles: UserRole[]): boolean => {
        if (!currentUser) return false;
        if (currentUser.role === UserRole.Admin) return true;
        return allowedRoles.includes(currentUser.role);
    };

    const isAdmin = !!currentUser && currentUser.role === UserRole.Admin;
    
    // Debug: بررسی نقش کاربر
    React.useEffect(() => {
        if (currentUser) {
            console.log('🔍 [Header] Current user role:', currentUser.role, 'Is Admin?', isAdmin);
            console.log('🔍 [Header] UserManagement access:', hasAccess([UserRole.Admin]));
        }
    }, [currentUser, isAdmin]);
    const isTransportDefault = defaultDashboardView === View.TransportDashboard;
    const isTransportRole =
        currentUser?.role === UserRole.TransportationUser ||
        currentUser?.role === UserRole.Transportation_Personal_Vehicle_User;

    const transportMenuOrder: View[] = [
        View.TransportDispatchQueue,
        View.TransportUpcomingFreight,
        View.TransportLive,
        View.TransportBaleSession,
        View.TransportDispatchBoard,
        View.FreightHistory,
        View.TransportReports,
        View.TransportDashboard,
        View.SupportTickets,
    ];

    const sortNavItemsForRole = <T extends { view?: View; type?: string }>(items: T[]): T[] => {
        if (!isTransportRole) return items;
        return [...items].sort((a, b) => {
            const aIndex = a.view ? transportMenuOrder.indexOf(a.view) : -1;
            const bIndex = b.view ? transportMenuOrder.indexOf(b.view) : -1;
            return (aIndex === -1 ? 999 : aIndex) - (bIndex === -1 ? 999 : bIndex);
        });
    };

    const navItems = [
      // Transport Finance Section - منوهای مالی ترابری
      { view: View.TransportFinance, label: 'داشبورد', roles: [UserRole.TransportationFinance] },
      { view: View.TransportFinanceCalculation, label: 'محاسبه هزینه تور', roles: [UserRole.TransportationFinance] },
      { view: View.MonthlyCommissionCalculation, label: 'محاسبه پورسانت', roles: [UserRole.TransportationFinance] },
      { view: View.MonthlyCommissionCalculation, label: 'بایگانی پورسانت', roles: [UserRole.Auditor] },
      { view: View.MonthlyCommissionCalculation, label: 'بایگانی دوره‌های مالی', roles: [UserRole.TransportationUser, UserRole.Inspection] },
      { view: View.UserManagement, label: 'تعریف مالی شعب', roles: [UserRole.BranchFinanceManager] },
      { view: View.TransportFinancePaymentList, label: 'لیست پرداخت', roles: [UserRole.TransportationFinance] },
      { view: View.TransportFinancePaidInvoices, label: 'صورتحساب‌های پرداخت شده', roles: [UserRole.TransportationFinance] },
      { view: View.AllowanceRegulation, label: 'بخشنامه', roles: [UserRole.TransportationFinance] },
      { type: 'divider', roles: [UserRole.TransportationFinance] },
      // Planning Section - برنامه ریزی (اولین برای PlanningEmployee)
      { view: View.FreightPlanning, label: 'برنامه ریزی ارسال بار', roles: [UserRole.PlanningEmployee, UserRole.SalesExpert, UserRole.PlanningManager] },
      // Freight Management Section - اعلام بار
      { view: View.TransportLive, label: 'پیگیری اعلام بار زنده', roles: [UserRole.PlanningEmployee, UserRole.SalesExpert, UserRole.PlanningManager, UserRole.TransportationUser, UserRole.Transportation_Personal_Vehicle_User, UserRole.CarrierUser, UserRole.BranchFinance, UserRole.HQFinance, UserRole.CentralFinance, UserRole.TransportationFinance, UserRole.Inspection, UserRole.WarehouseKeeper, UserRole.BranchFinanceManager, UserRole.Auditor], special: 'blinking' },
      { view: View.InspectionWorkbench, label: 'کارتابل بازرسی', roles: [UserRole.Inspection] },
      { view: View.GpsResourceManagement, label: 'منابع GPS', roles: [UserRole.Inspection] },
      { view: View.CarrierManagement, label: 'تعریف باربری', roles: [UserRole.Transportation_Personal_Vehicle_User] },
      { view: View.AmbientBaleNotifySettings, label: 'اعلان بله فروتلند', roles: [UserRole.Transportation_Personal_Vehicle_User, UserRole.Admin] },
      { view: View.FreightHistory, label: 'آرشیو اعلام بار', roles: [UserRole.PlanningEmployee, UserRole.SalesExpert, UserRole.PlanningManager, UserRole.TransportationUser, UserRole.Transportation_Personal_Vehicle_User, UserRole.BranchFinance, UserRole.HQFinance, UserRole.CentralFinance, UserRole.TransportationFinance, UserRole.BranchFinanceManager, UserRole.Auditor, UserRole.Inspection, UserRole.WarehouseKeeper] },
      // داشبورد برای PlanningEmployee (بعد از تاریخچه اعلام بار)
      { view: View.Dashboard, label: 'داشبورد', roles: [UserRole.PlanningEmployee, UserRole.SalesExpert, UserRole.PlanningManager] },
      { type: 'divider', roles: [UserRole.TransportationFinance] },
      // سایر منوها
      { view: View.FreightFinance, label: 'مالی حمل', roles: [UserRole.BranchFinance, UserRole.HQFinance] },
      { view: View.CentralFinance, label: 'کارتابل مالی ستاد', roles: [UserRole.CentralFinance] },
      {
        view: View.TransportDashboard,
        label: 'داشبورد ترابری',
        roles: [
          UserRole.TransportationUser,
          UserRole.Transportation_Personal_Vehicle_User,
          UserRole.Admin,
          UserRole.Inspection,
        ],
      },
      { view: View.TransportDispatchQueue, label: 'ثبت نوبت', roles: [UserRole.TransportationUser] },
      { view: View.TransportUpcomingFreight, label: 'اعلام بار بعدی', roles: [UserRole.TransportationUser, UserRole.Transportation_Personal_Vehicle_User] },
      { view: View.TransportDispatchBoard, label: 'تابلو اعلام بار', roles: [UserRole.TransportationUser] },
      { view: View.TransportBaleSession, label: 'اعلام بار بله', roles: [UserRole.TransportationUser] },
      { view: View.TransportReports, label: 'گزارش BI', roles: [UserRole.TransportationUser, UserRole.Transportation_Personal_Vehicle_User, UserRole.TransportationFinance] },
      { type: 'divider', roles: Object.values(UserRole) },
      // Workshop & Fleet Management
      { view: View.Branches, label: 'مدیریت شعب', roles: [UserRole.Transportation, UserRole.VehicleAllocationExpert] },
      { view: View.Vehicles, label: 'مدیریت خودروها', roles: [UserRole.Transportation, UserRole.VehicleDocumentsExpert, UserRole.AccidentExpert, UserRole.VehicleAllocationExpert, UserRole.InsuranceExpert] },
      { view: View.VehicleDocuments, label: 'مدیریت مدارک خودرو', roles: [UserRole.Transportation, UserRole.VehicleDocumentsExpert] },
      { view: View.Insurance, label: 'مدیریت بیمه', roles: [UserRole.Transportation, UserRole.Admin, UserRole.AccidentExpert, UserRole.InsuranceExpert] },
      { type: 'divider', roles: [UserRole.Transportation, UserRole.Workshop, UserRole.Merchant, UserRole.VehicleAllocationExpert] },
      { view: View.Drivers, label: 'مدیریت رانندگان', roles: [UserRole.Transportation, UserRole.VehicleAllocationExpert] },
      { view: View.VehicleAllocation, label: 'مدیریت تخصیص خودرو', roles: [UserRole.VehicleAllocationExpert] },
      { view: View.Technicians, label: 'مدیریت تعمیرکاران', roles: [UserRole.Workshop] },
      { view: View.Suppliers, label: 'مدیریت تامین کنندگان', roles: [UserRole.Merchant] },
      { type: 'divider', roles: [UserRole.Merchant, UserRole.Warehouse, UserRole.BranchFinance, UserRole.HQFinance] },
      { view: View.Inventory, label: 'انبار قطعات', roles: [UserRole.Warehouse, UserRole.Merchant] },
      { view: View.Purchasing, label: 'خرید و تدارکات', roles: [UserRole.Warehouse, UserRole.Merchant] },
      { view: View.Outsourcing, label: 'برون سپاری', roles: [UserRole.Workshop] },
      { type: 'divider', roles: [UserRole.BranchFinance, UserRole.HQFinance, UserRole.Workshop] },
      { view: View.NewInvoice, label: 'ثبت فاکتور', roles: [] },
      { view: View.Invoices, label: 'لیست فاکتور ها', roles: [] },
      { type: 'divider', roles: [UserRole.Workshop] },
      { view: View.Alerts, label: 'هشدارها', roles: [UserRole.Workshop] },
      { view: View.PartUsageReport, label: 'گزارش مصرف قطعات', roles: [UserRole.Workshop, UserRole.HQFinance] },
      { view: View.CostReport, label: 'گزارش هزینه‌های شعب', roles: [] },
      { type: 'divider', roles: Object.values(UserRole) },
      { view: View.SupportTickets, label: 'تیکت پشتیبانی', roles: [
        UserRole.Workshop, UserRole.Warehouse, UserRole.PlanningEmployee, UserRole.SalesExpert, UserRole.PlanningManager,
        UserRole.BranchFinance, UserRole.HQFinance, UserRole.CentralFinance, UserRole.TransportationFinance,
        UserRole.TransportationUser, UserRole.Transportation_Personal_Vehicle_User, UserRole.VehicleAllocationExpert,
        UserRole.Transportation, UserRole.Merchant,
      ] },
    ];

    // آیتم‌های منوی ادمین - جداگانه
    const adminItems = [
      { view: View.UserManagement, label: 'مدیریت کاربران', icon: '👥' },
      { view: View.CarrierManagement, label: 'تعریف باربری', icon: '🚛' },
      { view: View.FreightManagement, label: 'مدیریت اعلام بار', icon: '📦' },
      { view: View.AdminResourceManagement, label: 'مدیریت منابع', icon: '🚛' },
      { view: View.InspectionWorkbench, label: 'کارتابل بازرسی', icon: '🛡️' },
      { view: View.GpsResourceManagement, label: 'منابع GPS', icon: '📡' },
      { view: View.CityManagement, label: 'مدیریت شهرها', icon: '🏙️' },
      { view: View.FinalizePermissionManagement, label: 'مدیریت دسترسی اتمام تخصیص', icon: '🔐' },
      { view: View.PlanningManagerApprovalPermissionManagement, label: 'مجوز تاییدیه مدیران برنامه‌ریزی', icon: '✅' },
      { view: View.AuditTrail, label: 'تاریخچه تراکنش‌ها', icon: '📋' },
      { view: View.BaleAdminSettings, label: 'تنظیمات بله', icon: '🤖' },
      { view: View.WarehouseManagement, label: 'مدیریت انبارها', icon: '📦' },
      { view: View.TransportReports, label: 'گزارش‌ها (Metabase)', icon: '📊' },
      { view: View.DashboardShareAdmin, label: 'لینک داشبورد FMS', icon: '🔗' },
      { view: View.DriverAppAdmin, label: 'دانلود تأیید دریافت بار', icon: '📲' },
      { view: View.SupportTickets, label: 'مدیریت تیکت‌ها', icon: '🎫' },
    ];


    return (
        <header className="bg-white text-slate-700 shadow-md print:hidden border-b border-slate-200">
            <div className="container mx-auto px-4 sm:px-6 lg:px-8">
                <div className="flex items-center justify-between h-16">
                    <div className="flex items-center">
                         <div className="flex items-center cursor-pointer" onClick={() => onNavigate(defaultDashboardView)}>
                            <WrenchScrewdriverIcon className="h-8 w-8 text-sky-600" />
                            <h1 className="text-xl font-bold mr-3 text-slate-800">مدیریت ناوگان</h1>
                        </div>
                        <div className="mr-6 border-r border-slate-200 pr-6">
                            <p className="font-semibold text-sm text-slate-800">
                                {currentUser 
                                    ? (currentUser.name && currentUser.name !== currentUser.username 
                                        ? `${currentUser.username} - ${currentUser.name}` 
                                        : currentUser.username)
                                    : 'کاربر مهمان'}
                            </p>
                            <p className="text-xs text-slate-500">
                                {currentUser?.role ? `${currentUser.role}` : ''}
                            </p>
                        </div>
                    </div>
                    <div className="flex items-center">
                        <nav className="hidden md:flex items-center flex-wrap gap-x-2 gap-y-1">
                            {!isTransportDefault && !isTransportRole && currentUser?.role !== UserRole.BranchFinance && currentUser?.role !== UserRole.PlanningEmployee && currentUser?.role !== UserRole.SalesExpert && currentUser?.role !== UserRole.PlanningManager && currentUser?.role !== UserRole.TransportationFinance && currentUser?.role !== UserRole.Inspection && currentUser?.role !== UserRole.BranchFinanceManager && currentUser?.role !== UserRole.Auditor && (
                                <button onClick={() => onNavigate(defaultDashboardView)} className="px-3 py-2 rounded-md text-sm font-medium hover:bg-slate-100 transition">داشبورد</button>
                            )}
                            
                            {isAdmin ? (
                                <>
                                {/* منوی عمومی */}
                                <div className="relative" ref={mgmtDropdownRef}>
                                    <button onClick={() => setMgmtDropdownOpen(!isMgmtDropdownOpen)} className="px-3 py-2 rounded-md text-sm font-medium hover:bg-slate-100 transition flex items-center">
                                       <span>منوها</span>
                                       <ChevronDownIcon className={`w-4 h-4 mr-1 transition-transform ${isMgmtDropdownOpen ? 'rotate-180' : ''}`} />
                                    </button>
                                    {isMgmtDropdownOpen && (
                                        <div className="absolute left-0 z-20 mt-2 w-56 rounded-md shadow-lg bg-white ring-1 ring-black ring-opacity-5 focus:outline-none py-1">
                                           {(() => {
                                                const visibleNavItems = navItems.filter(
                                                    item => item.type === 'divider' || hasAccess(item.roles)
                                                );
                                                const orderedNavItems = sortNavItemsForRole(visibleNavItems);
                                                return orderedNavItems.map((item, index) => {
                                                if (item.type === 'divider') {
                                                    const prevItem = index > 0 ? orderedNavItems[index - 1] : null;
                                                    const nextItem = index < orderedNavItems.length - 1 ? orderedNavItems[index + 1] : null;
                                                    const hasVisibleNeighbor = (prevItem && prevItem.type !== 'divider') && (nextItem && nextItem.type !== 'divider');
                                                    
                                                    if (!hasVisibleNeighbor) return null;

                                                    return <div key={`div-${index}`} className="border-t my-1 border-slate-100"></div>;
                                                }
                                                
                                                const isAlerts = item.view === View.Alerts;
                                                const hasBlinking = (item as any).special === 'blinking';

                                                return (
                                                    <a key={`${item.view}-${item.label}`} onClick={() => handleNavigate(item.view!)} className="cursor-pointer text-slate-700 block px-4 py-2 text-sm hover:bg-slate-100 flex justify-between items-center">
                                                        <span className="flex items-center gap-2">
                                                            {item.label}
                                                            {hasBlinking && <span className="blinking-dot !w-2 !h-2"></span>}
                                                        </span>
                                                        {isAlerts && alertsCount > 0 && <span className="bg-red-500 text-white text-xs font-bold rounded-full h-5 w-5 flex items-center justify-center">{alertsCount}</span>}
                                                    </a>
                                                );
                                           });
                                           })()}
                                        </div>
                                    )}
                                </div>
                                
                                {/* منوی ادمین - جداگانه */}
                                <div className="relative" ref={adminDropdownRef}>
                                    <button 
                                        onClick={() => setAdminDropdownOpen(!isAdminDropdownOpen)} 
                                        className="px-3 py-2 rounded-md text-sm font-medium bg-amber-50 text-amber-700 hover:bg-amber-100 transition flex items-center border border-amber-200"
                                    >
                                       <span>🔧 پنل ادمین</span>
                                       <ChevronDownIcon className={`w-4 h-4 mr-1 transition-transform ${isAdminDropdownOpen ? 'rotate-180' : ''}`} />
                                    </button>
                                    {isAdminDropdownOpen && (
                                        <div className="absolute left-0 z-20 mt-2 w-56 rounded-md shadow-lg bg-white ring-1 ring-amber-200 focus:outline-none py-1">
                                           <div className="px-4 py-2 text-xs font-medium text-amber-600 bg-amber-50 border-b border-amber-100">
                                             ابزارهای مدیریت سیستم
                                           </div>
                                           {adminItems.map((item) => (
                                                <a 
                                                    key={item.view} 
                                                    onClick={() => handleNavigate(item.view)} 
                                                    className="cursor-pointer text-slate-700 block px-4 py-2 text-sm hover:bg-amber-50 flex items-center gap-2"
                                                >
                                                    <span>{item.icon}</span>
                                                    <span>{item.label}</span>
                                                </a>
                                           ))}
                                        </div>
                                    )}
                                </div>
                                </>
                            ) : (
                                <>
                                {sortNavItemsForRole(
                                    navItems.filter(item => item.type !== 'divider' && hasAccess(item.roles))
                                ).map(item => (
                                    <button key={`${item.view}-${item.label}`} onClick={() => handleNavigate(item.view!)} className="px-3 py-2 rounded-md text-sm font-medium hover:bg-slate-100 transition flex items-center gap-2 whitespace-nowrap">
                                        <span>{item.label}</span>
                                        {(item as any).special === 'blinking' && <span className="blinking-dot"></span>}
                                        {item.view === View.Alerts && alertsCount > 0 && <span className="bg-red-500 text-white text-xs font-bold rounded-full h-5 w-5 flex items-center justify-center">{alertsCount}</span>}
                                    </button>
                                ))}
                                </>
                            )}

                            {hasAccess([UserRole.Transportation, UserRole.Workshop]) && (
                               <button onClick={() => onNavigate(View.NewRepairOrder)} className="px-3 py-2 rounded-md text-sm font-medium hover:bg-slate-100 transition">ثبت سفارش تعمیر</button>
                            )}
                        </nav>
                        {currentUser && !blockNavigation && (
                            <button 
                                onClick={() => setShowChangePasswordDialog(true)} 
                                className="mr-4 px-3 py-2 rounded-md text-sm font-medium bg-blue-50 hover:bg-blue-100 text-blue-700 transition"
                            >
                                تغییر رمز عبور
                            </button>
                        )}
                        <button onClick={onLogout} className="mr-4 px-3 py-2 rounded-md text-sm font-medium bg-red-50 hover:bg-red-100 text-red-700 transition">خروج</button>
                    </div>
                </div>
            </div>
            <ChangePasswordDialog 
                isOpen={showChangePasswordDialog} 
                onClose={() => setShowChangePasswordDialog(false)}
            />
        </header>
    );
};

export default Header;