import React, { useState, useEffect, useCallback, Suspense } from 'react';
import { View, UserRole, User, Branch, Driver } from './types';
import { getApiUrl, handleAuthError, isDashboardShareLocation } from './utils/apiConfig';
import { performanceMonitor } from './utils/performanceMonitor';

/**
 * تابع برای decode کردن توکن JWT و بررسی انقضا
 */
const isTokenExpired = (token: string): boolean => {
    try {
        const payload = JSON.parse(atob(token.split('.')[1]));
        const exp = payload.exp * 1000; // تبدیل به میلی‌ثانیه
        const now = Date.now();
        const bufferTime = 5 * 60 * 1000; // 5 دقیقه buffer
        return now >= (exp - bufferTime);
    } catch (e) {
        console.error('❌ [Auth] Failed to decode token:', e);
        return true; // اگر decode نشد، منقضی فرض کن
    }
};
// Lazy Loading برای بهبود عملکرد - فقط کامپوننت‌های مورد نیاز لود می‌شوند
import Header from './components/Header'; // Header همیشه نیاز است
import Login, { LoginAuthFlags } from './components/Login'; // Login همیشه نیاز است
import ChangePasswordDialog, { ForcePasswordReason } from './components/ChangePasswordDialog';
import { isInspectionRole } from './utils/roleAccess';

// Lazy load همه کامپوننت‌های دیگر
const Dashboard = React.lazy(() => import('./components/Dashboard'));
const RepairOrderView = React.lazy(() => import('./components/RepairOrderView'));
const VehicleReport = React.lazy(() => import('./components/VehicleReport'));
const VehicleDocumentsManagement = React.lazy(() => import('./components/VehicleDocumentsManagement'));
const VehiclesPage = React.lazy(() => import('./components/VehiclesPage'));
const PurchasingPage = React.lazy(() => import('./components/PurchasingPage'));
const InsuranceManagement = React.lazy(() => import('./components/InsuranceManagement'));
const TechnicianManagement = React.lazy(() => import('./components/TechnicianManagement'));
const SupplierManagement = React.lazy(() => import('./components/SupplierManagement'));
const InventoryManagement = React.lazy(() => import('./components/InventoryManagement'));
const OutsourcingManagement = React.lazy(() => import('./components/OutsourcingManagement'));
const ContractManagement = React.lazy(() => import('./components/ContractManagement'));
const InvoiceManagement = React.lazy(() => import('./components/InvoiceManagement'));
const InvoiceForm = React.lazy(() => import('./components/InvoiceForm'));
const AlertsView = React.lazy(() => import('./components/AlertsView'));
const SupportTicketsContainer = React.lazy(() => import('./components/SupportTicketsContainer'));
const VehicleAllocationManagement = React.lazy(() => import('./components/VehicleAllocationManagement'));
const TransportLive = React.lazy(() => import('./components/TransportLive'));
const TransportLiveContainer = React.lazy(() => import('./components/TransportLiveContainer'));
const DispatchQueueManager = React.lazy(() => import('./components/DispatchQueueManager'));
const DispatchAssignmentManager = React.lazy(() => import('./components/DispatchAssignmentManager'));
const DispatchBoardView = React.lazy(() => import('./components/DispatchBoardView'));
const BaleDispatchSession = React.lazy(() => import('./components/BaleDispatchSession'));
const BaleAdminSettings = React.lazy(() => import('./components/BaleAdminSettings'));
const AmbientBaleNotifySettings = React.lazy(() => import('./components/AmbientBaleNotifySettings'));
const MetabaseReports = React.lazy(() => import('./components/MetabaseReports'));
const FreightHistoryContainer = React.lazy(() => import('./components/FreightHistoryContainer'));
const TransportDashboardContainer = React.lazy(() => import('./components/TransportDashboardContainer'));
const FreightDashboard = React.lazy(() => import('./components/FreightDashboard'));
const FreightFinanceContainer = React.lazy(() => import('./components/FreightFinanceContainer'));
const CentralFinanceContainer = React.lazy(() => import('./components/CentralFinanceContainer'));
const FreightPlanningContainer = React.lazy(() => import('./components/FreightPlanningContainer'));
const TransportFinanceContainer = React.lazy(() => import('./components/TransportFinanceContainer'));
const AuditTrailView = React.lazy(() => import('./components/AuditTrailView'));
const UserManagement = React.lazy(() => import('./components/UserManagement'));
const CustomerManagement = React.lazy(() => import('./components/CustomerManagement'));
const CarrierManagement = React.lazy(() => import('./components/CarrierManagement'));
const FreightManagement = React.lazy(() => import('./components/FreightManagement'));
const AdminResourceManagement = React.lazy(() => import('./components/AdminResourceManagement'));
const GpsResourceManagement = React.lazy(() => import('./components/GpsResourceManagement'));
const InspectionWorkbench = React.lazy(() => import('./components/InspectionWorkbench'));
const CityManagement = React.lazy(() => import('./components/CityManagement'));
const FinalizePermissionManagement = React.lazy(() => import('./components/FinalizePermissionManagement'));
const PlanningManagerApprovalPermissionManagement = React.lazy(() => import('./components/PlanningManagerApprovalPermissionManagement'));
const DebugDriverCalculations = React.lazy(() => import('./components/DebugDriverCalculations'));
const ViewerPortal = React.lazy(() => import('./viewer/ViewerPortal'));
const TransportUpcomingFreight = React.lazy(() => import('./transport/TransportUpcomingFreight'));
const WarehouseManagement = React.lazy(() => import('./components/WarehouseManagement'));
const DashboardShareAdmin = React.lazy(() => import('./components/DashboardShareAdmin'));
const DriverAppAdmin = React.lazy(() => import('./components/DriverAppAdmin'));
const DriverAppPublicPage = React.lazy(() => import('./components/DriverAppPublicPage'));
const SharedTransportDashboard = React.lazy(() => import('./components/SharedTransportDashboard'));

const getDefaultViewForRole = (role?: UserRole | null): View => {
    switch (role) {
        case UserRole.PlanningEmployee:
        case UserRole.SalesExpert:
        case UserRole.PlanningManager:
            return View.FreightPlanning; // برنامه ریزی ارسال بار
        case UserRole.TransportationUser:
        case UserRole.Transportation_Personal_Vehicle_User:
            return View.TransportLive; // پیگیری اعلام بار زنده
        case UserRole.CarrierUser:
            return View.TransportLive;
        case UserRole.BranchFinance:
            return View.FreightFinance; // مالی حمل
        case UserRole.CentralFinance:
            return View.CentralFinance; // کارتابل مالی ستاد
        case UserRole.TransportationFinance:
            return View.TransportFinanceCalculation; // محاسبه هزینه تور
        case UserRole.Viewer:
            return View.TransportLive;
        case UserRole.Inspection:
            return View.InspectionWorkbench;
        case UserRole.WarehouseKeeper:
            return View.TransportLive;
        case UserRole.BranchFinanceManager:
            return View.UserManagement;
        case UserRole.Auditor:
            return View.MonthlyCommissionCalculation;
        default:
            return View.Dashboard;
    }
};

const App: React.FC = () => {
    const [currentUser, setCurrentUser] = useState<User | null>(null);
    const [currentView, setCurrentView] = useState<View>(View.Login);
    const [forcePasswordChange, setForcePasswordChange] = useState(false);
    const [forcePasswordReason, setForcePasswordReason] = useState<ForcePasswordReason>('must_change');
    const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
    const [selectedInvoiceId, setSelectedInvoiceId] = useState<string | null>(null);
    const [branches, setBranches] = useState<Branch[]>([]);
    const [drivers, setDrivers] = useState<Driver[]>([]);
    // Remove other state variables that held mock data

    // Performance Monitoring
    useEffect(() => {
        performanceMonitor.startMetric('app-init');
        performanceMonitor.setEnabled(true);
        
        return () => {
            performanceMonitor.endMetric('app-init');
        };
    }, []);

    // Log performance summary when view changes
    useEffect(() => {
        if (currentView !== View.Login) {
            setTimeout(() => {
                performanceMonitor.logSummary();
            }, 2000); // بعد از 2 ثانیه خلاصه را نمایش بده
        }
    }, [currentView]);

    const mapBackendRoleToUserRole = (role: string): UserRole | null => {
        switch ((role || '').toLowerCase()) {
            case 'admin': return UserRole.Admin;
            case 'planner': return UserRole.PlanningEmployee;
            case 'planner_manager': return UserRole.PlanningManager;
            case 'sales_expert': return UserRole.SalesExpert;
            case 'transport_user': return UserRole.TransportationUser;
            case 'personal_transport_user': return UserRole.Transportation_Personal_Vehicle_User;
            case 'finance': return UserRole.BranchFinance;
            case 'central_finance': return UserRole.CentralFinance;
            case 'transport_finance': return UserRole.TransportationFinance;
            case 'workshop': return UserRole.Workshop;
            case 'transport': return UserRole.Transportation;
            case 'warehouse': return UserRole.Warehouse;
            case 'merchant': return UserRole.Merchant;
            case 'docs': return UserRole.VehicleDocumentsExpert;
            case 'accident': return UserRole.AccidentExpert;
            case 'allocation': return UserRole.VehicleAllocationExpert;
            case 'insurance': return UserRole.InsuranceExpert;
            case 'viewer': return UserRole.Viewer;
            case 'inspector': return UserRole.Inspection;
            case 'warehouse_keeper': return UserRole.WarehouseKeeper;
            case 'carrier_user': return UserRole.CarrierUser;
            case 'branch_finance_manager': return UserRole.BranchFinanceManager;
            case 'auditor': return UserRole.Auditor;
            default: return null;
        }
    };

    const normalizeUser = (raw: any): User | null => {
        if (!raw) return null;
        const mappedRole = mapBackendRoleToUserRole(raw.role || raw.userRole || '');
        console.log('🔍 [App] normalizeUser:', {
            rawRole: raw.role || raw.userRole,
            mappedRole,
            username: raw.username
        });
        if (!mappedRole) return null;
        // اگر fullName وجود داره و با username متفاوته، از fullName استفاده کن
        // در غیر این صورت، اگر name وجود داره و با username متفاوته، از name استفاده کن
        // در غیر این صورت، فقط username رو استفاده کن (نه username رو به عنوان name)
        const fullName = raw.fullName || raw.name || null;
        const displayName = (fullName && fullName !== raw.username) ? fullName : null;
        
        return {
            id: raw.id || raw.userId || '',
            username: raw.username || '',
            name: displayName || raw.username || 'کاربر', // اگر fullName وجود نداشت، از username استفاده کن
            role: mappedRole,
            employeeId: raw.employeeId || undefined,
            branchCity: raw.branchCity || undefined,
            carrierId: raw.carrierId || undefined,
        };
    };

    // تابع logout که در چند جا استفاده می‌شود
    const performLogout = useCallback(() => {
        setCurrentUser(null);
        setForcePasswordChange(false);
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        localStorage.removeItem('forcePasswordChange');
        localStorage.removeItem('forcePasswordReason');
        setCurrentView(View.Login);
    }, []);

    const applyAuthFlags = useCallback((flags?: LoginAuthFlags, role?: UserRole | null) => {
        if (role === UserRole.Viewer) {
            localStorage.removeItem('forcePasswordChange');
            localStorage.removeItem('forcePasswordReason');
            setForcePasswordChange(false);
            return;
        }
        const force = !!(flags?.forcePasswordChange || flags?.mustChangePassword || flags?.passwordExpired);
        if (force) {
            const reason: ForcePasswordReason =
                flags?.passwordExpired && !flags?.mustChangePassword ? 'expired' : 'must_change';
            localStorage.setItem('forcePasswordChange', '1');
            localStorage.setItem('forcePasswordReason', reason);
            setForcePasswordChange(true);
            setForcePasswordReason(reason);
        } else {
            localStorage.removeItem('forcePasswordChange');
            localStorage.removeItem('forcePasswordReason');
            setForcePasswordChange(false);
        }
    }, []);

    const handleForcedPasswordChangeSuccess = useCallback(() => {
        localStorage.removeItem('forcePasswordChange');
        localStorage.removeItem('forcePasswordReason');
        setForcePasswordChange(false);
    }, []);

    useEffect(() => {
        // On initial load, check for a stored token and user information
        const token = localStorage.getItem('token');
        const userJson = localStorage.getItem('user');

        if (token && userJson) {
            // بررسی انقضای توکن
            if (isTokenExpired(token)) {
                console.warn('⚠️ [Auth] Token expired on load. Logging out...');
                localStorage.removeItem('token');
                localStorage.removeItem('user');
                return;
            }

            try {
                const rawUser = JSON.parse(userJson);
                const normalized = normalizeUser(rawUser);
                if (normalized) {
                    setCurrentUser(normalized);
                    setCurrentView(getDefaultViewForRole(normalized.role));
                    if (normalized.role === UserRole.Viewer) {
                        localStorage.removeItem('forcePasswordChange');
                        localStorage.removeItem('forcePasswordReason');
                        setForcePasswordChange(false);
                    } else if (localStorage.getItem('forcePasswordChange') === '1') {
                        const reason = localStorage.getItem('forcePasswordReason');
                        setForcePasswordReason(reason === 'expired' ? 'expired' : 'must_change');
                        setForcePasswordChange(true);
                    }
                } else {
                    // role mismatch → clear storage
                    localStorage.removeItem('token');
                    localStorage.removeItem('user');
                }
            } catch (error) {
                // If there's an error parsing the stored user, clear storage
                localStorage.removeItem('token');
                localStorage.removeItem('user');
            }
        }
    }, []);

    // بررسی دوره‌ای انقضای توکن (هر 5 دقیقه)
    useEffect(() => {
        const checkTokenInterval = setInterval(() => {
            const token = localStorage.getItem('token');
            if (token && isTokenExpired(token)) {
                console.warn('⚠️ [Auth] Token expired. Logging out...');
                alert('نشست شما منقضی شده است. لطفاً دوباره وارد شوید.');
                performLogout();
            }
        }, 5 * 60 * 1000); // هر 5 دقیقه

        return () => clearInterval(checkTokenInterval);
    }, [performLogout]);

    const handleLogin = (user: any, token: string, authFlags?: LoginAuthFlags) => {
        const normalized = normalizeUser(user);
        if (!normalized) {
            // fallback: store raw for debugging
            console.warn('Unrecognized role from backend:', user?.role);
            return;
        }
        setCurrentUser(normalized);
        localStorage.setItem('token', token);
        localStorage.setItem('user', JSON.stringify(normalized));
        applyAuthFlags(authFlags, normalized.role);
        setCurrentView(getDefaultViewForRole(normalized.role));
    };

    const handleLogout = () => {
        performLogout();
    };

    // Branch management functions
    const fetchBranches = async () => {
        try {
            const token = localStorage.getItem('token');
            const response = await fetch(getApiUrl('branches'), {
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json',
                },
            });
            if (response.ok) {
                const data = await response.json();
                setBranches(data);
            }
        } catch (error) {
            console.error('Failed to fetch branches:', error);
        }
    };

    const handleAddBranch = async (branch: Omit<Branch, 'id'>) => {
        try {
            const token = localStorage.getItem('token');
            const response = await fetch(getApiUrl('branches'), {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(branch),
            });
            if (response.ok) {
                await fetchBranches();
            } else {
                alert('خطا در افزودن شعبه');
            }
        } catch (error) {
            console.error('Failed to add branch:', error);
            alert('خطا در افزودن شعبه');
        }
    };

    const handleUpdateBranch = async (id: string, branch: Omit<Branch, 'id'>) => {
        try {
            const token = localStorage.getItem('token');
            const response = await fetch(getApiUrl(`branches/${id}`), {
                method: 'PUT',
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(branch),
            });
            if (response.ok) {
                await fetchBranches();
            } else {
                alert('خطا در ویرایش شعبه');
            }
        } catch (error) {
            console.error('Failed to update branch:', error);
            alert('خطا در ویرایش شعبه');
        }
    };

    const handleDeleteBranch = async (id: string) => {
        try {
            const token = localStorage.getItem('token');
            if (!token) {
                alert('لطفاً دوباره وارد شوید');
                return;
            }
            console.log('Deleting branch with id:', id);
            const url = getApiUrl(`branches/${id}`);
            console.log('Delete URL:', url);
            const response = await fetch(url, {
                method: 'DELETE',
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json',
                },
            });
            console.log('Delete response status:', response.status);
            if (response.ok) {
                const result = await response.json().catch(() => ({}));
                console.log('Delete success:', result);
                await fetchBranches();
                // alert('شعبه با موفقیت حذف شد'); // Remove alert for better UX
            } else {
                const errorText = await response.text();
                console.error('Delete branch error:', response.status, errorText);
                let errorData;
                try {
                    errorData = JSON.parse(errorText);
                } catch (e) {
                    errorData = { message: errorText || 'خطای نامشخص' };
                }
                alert(errorData.message || `خطا در حذف شعبه (کد: ${response.status})`);
            }
        } catch (error: any) {
            console.error('Failed to delete branch:', error);
            alert(error?.message || 'خطا در حذف شعبه - لطفاً دوباره تلاش کنید');
        }
    };

    // Driver management functions
    const fetchDrivers = async () => {
        try {
            const token = localStorage.getItem('token');
            const response = await fetch(getApiUrl('drivers'), {
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json',
                },
            });
            if (response.ok) {
                const data = await response.json();
                setDrivers(data);
            }
        } catch (error) {
            console.error('Failed to fetch drivers:', error);
        }
    };

    const handleAddDriver = async (driver: Omit<Driver, 'id'>) => {
        try {
            const token = localStorage.getItem('token');
            const response = await fetch(getApiUrl('drivers'), {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(driver),
            });
            if (response.ok) {
                await fetchDrivers();
            } else {
                alert('خطا در افزودن راننده');
            }
        } catch (error) {
            console.error('Failed to add driver:', error);
            alert('خطا در افزودن راننده');
        }
    };

    const handleUpdateDriver = async (id: string, driver: Omit<Driver, 'id'>) => {
        try {
            const token = localStorage.getItem('token');
            const response = await fetch(getApiUrl(`drivers/${id}`), {
                method: 'PUT',
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(driver),
            });
            if (response.ok) {
                await fetchDrivers();
            } else {
                alert('خطا در ویرایش راننده');
            }
        } catch (error) {
            console.error('Failed to update driver:', error);
            alert('خطا در ویرایش راننده');
        }
    };

    const handleDeleteDriver = async (id: string) => {
        try {
            const token = localStorage.getItem('token');
            const response = await fetch(getApiUrl(`drivers/${id}`), {
                method: 'DELETE',
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json',
                },
            });
            if (response.ok) {
                await fetchDrivers();
            } else {
                alert('خطا در حذف راننده');
            }
        } catch (error) {
            console.error('Failed to delete driver:', error);
            alert('خطا در حذف راننده');
        }
    };

    const handleNavigate = (view: View) => {
        if (forcePasswordChange) return;
        setCurrentView(view);
        setSelectedOrderId(null); // Reset selections when navigating away
        setSelectedInvoiceId(null);
        
        // Fetch data when navigating to specific views
        if (view === View.Branches) {
            fetchBranches();
        } else if (view === View.Drivers) {
            fetchDrivers();
        }
    };

    const handleSelectOrder = (orderId: string) => {
        setSelectedOrderId(orderId);
        setCurrentView(View.RepairOrder);
    };

    const handleSelectInvoice = (invoiceId: string) => {
        setSelectedInvoiceId(invoiceId);
        setCurrentView(View.InvoiceDetail);
    };

    const hasAccess = (allowedRoles: UserRole[]): boolean => {
        if (!currentUser) return false;
        return allowedRoles.includes(currentUser.role);
    };

    const Placeholder: React.FC<{ title: string }> = ({ title }) => (
        <div className="bg-white p-8 rounded-xl shadow text-center">
            <h2 className="text-xl font-bold text-slate-800 mb-2">{title}</h2>
            <p className="text-slate-600">این صفحه هنوز پیاده‌سازی نشده است.</p>
        </div>
    );

    const renderView = () => {
        if (!currentUser) {
            // Pass a modified onLogin that also expects the user object from the API response
            return <Login onLogin={handleLogin} />;
        }

        // Performance monitoring for view rendering
        performanceMonitor.startMetric(`view-render-${currentView}`);
        setTimeout(() => {
            performanceMonitor.endMetric(`view-render-${currentView}`);
        }, 0);

        switch (currentView) {
            case View.Dashboard:
                return <Dashboard 
                            onSelectOrder={handleSelectOrder} 
                            onSelectInvoice={handleSelectInvoice}
                            onNavigate={handleNavigate}
                            hasAccess={hasAccess}
                            currentUser={currentUser}
                        />;
            case View.RepairOrder:
                if (selectedOrderId) {
                    return <RepairOrderView 
                                orderId={selectedOrderId} 
                                onBack={() => setCurrentView(View.Dashboard)}
                                currentUserRole={currentUser.role}
                            />;
                }
                return <div>No repair order selected. Return to <button onClick={() => setCurrentView(View.Dashboard)}>Dashboard</button>.</div>;
            case View.Branches:
                console.log('[App] Render view:', View.Branches);
                return <ContractManagement 
                    branches={branches} 
                    onAddBranch={handleAddBranch}
                    onUpdateBranch={handleUpdateBranch}
                    onDeleteBranch={handleDeleteBranch}
                />;
            case View.Vehicles:
                console.log('[App] Render view:', View.Vehicles);
                return <VehiclesPage />;
            case View.VehicleDocuments:
                console.log('[App] Render view:', View.VehicleDocuments);
                return (
                    <VehicleDocumentsManagement
                        vehicles={[]}
                        branches={[]}
                        fuelCardRequests={[]}
                        trafficFines={[]}
                        vehiclePermits={[]}
                        onAddFuelCardRequest={() => {}}
                        onAddVehiclePermit={() => {}}
                    />
                );
            case View.Insurance:
                console.log('[App] Render view:', View.Insurance);
                return (
                    <InsuranceManagement
                        vehicles={[]}
                        drivers={[]}
                        branches={[]}
                        insurancePolicies={[]}
                        accidentReports={[]}
                        onAddPolicy={() => {}}
                        onAddAccidentReport={() => {}}
                        onUpdateAccidentReport={() => {}}
                        onUpdateAccidentWorkshopStatus={() => {}}
                    />
                );
            case View.Drivers:
                console.log('[App] Render view:', View.Drivers);
                return <CustomerManagement 
                    drivers={drivers} 
                    onAddDriver={handleAddDriver}
                    onUpdateDriver={handleUpdateDriver}
                    onDeleteDriver={handleDeleteDriver}
                />;
            case View.VehicleAllocation:
                console.log('[App] Render view:', View.VehicleAllocation);
                return (
                    <VehicleAllocationManagement
                        vehicles={[]}
                        drivers={[]}
                        branches={[]}
                        allocations={[]}
                        currentUser={currentUser}
                        onAddAllocation={() => {}}
                        onUpdateAllocationStatus={() => {}}
                    />
                );
            case View.Technicians:
                console.log('[App] Render view:', View.Technicians);
                return <TechnicianManagement technicians={[]} onAddTechnician={() => {}} />;
            case View.Suppliers:
                console.log('[App] Render view:', View.Suppliers);
                return <SupplierManagement suppliers={[]} onAddSupplier={() => {}} />;
            case View.Inventory:
                console.log('[App] Render view:', View.Inventory);
                return <InventoryManagement parts={[]} onAddPart={() => {}} />;
            case View.Purchasing:
                console.log('[App] Render view:', View.Purchasing);
                return <PurchasingPage />;
            case View.Outsourcing:
                console.log('[App] Render view:', View.Outsourcing);
                return <OutsourcingManagement />;
            case View.Invoices:
                console.log('[App] Render view:', View.Invoices);
                return <InvoiceManagement invoices={[]} vehicles={[]} onSelectInvoice={handleSelectInvoice} />;
            case View.NewInvoice:
                console.log('[App] Render view:', View.NewInvoice);
                return <InvoiceForm vehicles={[]} inventory={[]} onCreateInvoice={() => {}} onCancel={() => setCurrentView(View.Invoices)} />;
            case View.Alerts:
                console.log('[App] Render view:', View.Alerts);
                return <AlertsView alerts={[]} parts={[]} vehicles={[]} />;
            case View.PartUsageReport:
                console.log('[App] Render view:', View.PartUsageReport);
                return <VehicleReport partUsages={[]} parts={[]} branches={[]} vehicles={[]} />;
            case View.CostReport:
                console.log('[App] Render view:', View.CostReport);
                return <Placeholder title="گزارش هزینه‌های شعب" />;
            case View.SupportTickets:
                if (!currentUser) return <div>لطفاً ابتدا وارد شوید</div>;
                return <SupportTicketsContainer currentUser={currentUser} />;
            case View.AdminSupportTickets:
                if (!currentUser) return <div>لطفاً ابتدا وارد شوید</div>;
                return <SupportTicketsContainer currentUser={currentUser} />;
            case View.TransportLive:
                console.log('[App] Render view:', View.TransportLive);
                return <TransportLiveContainer currentUser={currentUser} />;
            case View.TransportDispatchQueue:
                console.log('[App] Render view:', View.TransportDispatchQueue);
                if (!currentUser) return <div>لطفاً ابتدا وارد شوید</div>;
                return <DispatchQueueManager currentUser={currentUser} />;
            case View.TransportDispatchAssignment:
                console.log('[App] Render view:', View.TransportDispatchAssignment);
                return <DispatchAssignmentManager />;
            case View.TransportDispatchBoard:
                console.log('[App] Render view:', View.TransportDispatchBoard);
                if (!currentUser) return <div>لطفاً ابتدا وارد شوید</div>;
                return <DispatchBoardView />;
            case View.TransportBaleSession:
                if (!currentUser) return <div>لطفاً ابتدا وارد شوید</div>;
                return <BaleDispatchSession currentUser={currentUser} />;
            case View.BaleAdminSettings:
                if (!currentUser) return <div>لطفاً ابتدا وارد شوید</div>;
                return <BaleAdminSettings currentUser={currentUser} />;
            case View.AmbientBaleNotifySettings:
                if (!currentUser) return <div>لطفاً ابتدا وارد شوید</div>;
                return <AmbientBaleNotifySettings currentUser={currentUser} />;
            case View.TransportReports:
                if (!currentUser) return <div>لطفاً ابتدا وارد شوید</div>;
                return <MetabaseReports currentUser={currentUser} />;
            case View.TransportUpcomingFreight:
                if (!currentUser) return <div>لطفاً ابتدا وارد شوید</div>;
                return <TransportUpcomingFreight />;
            case View.FreightPlanning:
                console.log('[App] Render view:', View.FreightPlanning);
                return (
                    <FreightPlanningContainer currentUser={currentUser} />
                );
            case View.FreightFinance:
                console.log('[App] Render view:', View.FreightFinance);
                return <FreightFinanceContainer currentUser={currentUser} />;
            case View.CentralFinance:
                console.log('[App] Render view:', View.CentralFinance);
                return <CentralFinanceContainer currentUser={currentUser} />;
            case View.TransportFinance:
                console.log('[App] Render view:', View.TransportFinance);
                return <TransportFinanceContainer currentUser={currentUser} onNavigate={handleNavigate} />;
            case View.TransportFinanceCalculation:
                console.log('[App] Render view:', View.TransportFinanceCalculation);
                return <TransportFinanceContainer currentUser={currentUser} currentView={View.TransportFinanceCalculation} onNavigate={handleNavigate} />;
            case View.MonthlyCommissionCalculation:
                console.log('[App] Render view:', View.MonthlyCommissionCalculation);
                if (
                    currentUser?.role === UserRole.Auditor ||
                    currentUser?.role === UserRole.TransportationFinance ||
                    currentUser?.role === UserRole.Admin ||
                    currentUser?.role === UserRole.TransportationUser ||
                    currentUser?.role === UserRole.Inspection
                ) {
                    return <TransportFinanceContainer currentUser={currentUser} currentView={View.MonthlyCommissionCalculation} onNavigate={handleNavigate} />;
                }
                return <div className="p-8 text-center text-red-600">دسترسی به این بخش ندارید.</div>;
            case View.AllowanceRegulation:
                console.log('[App] Render view:', View.AllowanceRegulation);
                return <TransportFinanceContainer currentUser={currentUser} currentView={View.AllowanceRegulation} onNavigate={handleNavigate} />;
            case View.TransportFinancePaymentList:
                console.log('[App] Render view:', View.TransportFinancePaymentList);
                return <TransportFinanceContainer currentUser={currentUser} currentView={View.TransportFinancePaymentList} onNavigate={handleNavigate} />;
            case View.TransportFinancePaidInvoices:
                console.log('[App] Render view:', View.TransportFinancePaidInvoices);
                return <TransportFinanceContainer currentUser={currentUser} currentView={View.TransportFinancePaidInvoices} onNavigate={handleNavigate} />;
            case View.DebugDriverCalculations:
                console.log('[App] Render view:', View.DebugDriverCalculations);
                return <TransportFinanceContainer currentUser={currentUser} currentView={View.DebugDriverCalculations} onNavigate={handleNavigate} />;
            case View.FreightHistory:
                console.log('[App] Render view:', View.FreightHistory);
                return <FreightHistoryContainer currentUser={currentUser} />;
            case View.TransportDashboard:
                console.log('[App] Render view:', View.TransportDashboard);
                if (
                    !hasAccess([
                        UserRole.Admin,
                        UserRole.TransportationUser,
                        UserRole.Transportation_Personal_Vehicle_User,
                        UserRole.Inspection,
                    ])
                ) {
                    return (
                        <div className="p-8 text-center text-red-600">
                            دسترسی به داشبورد ترابری ندارید.
                        </div>
                    );
                }
                return <TransportDashboardContainer currentUser={currentUser} />;
            case View.DashboardShareAdmin:
                if (!currentUser) return <div>لطفاً ابتدا وارد شوید</div>;
                if (currentUser.role !== UserRole.Admin) {
                    return <div className="p-8 text-center text-red-600">فقط ادمین سامانه.</div>;
                }
                return <DashboardShareAdmin />;
            case View.DriverAppAdmin:
                if (!currentUser) return <div>لطفاً ابتدا وارد شوید</div>;
                if (currentUser.role !== UserRole.Admin) {
                    return <div className="p-8 text-center text-red-600">فقط ادمین سامانه.</div>;
                }
                return <DriverAppAdmin />;
            case View.AuditTrail:
                console.log('[App] Render view:', View.AuditTrail);
                return <AuditTrailView />;
            case View.UserManagement:
                console.log('[App] Render view:', View.UserManagement);
                if (!currentUser) return <div>لطفاً ابتدا وارد شوید</div>;
                if (currentUser.role !== UserRole.Admin && currentUser.role !== UserRole.BranchFinanceManager) {
                    return <div className="p-8 text-center text-red-600">دسترسی به مدیریت کاربران ندارید.</div>;
                }
                return (
                    <UserManagement
                        currentUser={currentUser}
                        restrictedToFinance={currentUser.role === UserRole.BranchFinanceManager}
                    />
                );
            case View.CarrierManagement:
                if (!currentUser) return <div>لطفاً ابتدا وارد شوید</div>;
                return <CarrierManagement currentUser={currentUser} />;
            case View.FreightManagement:
                console.log('[App] Render view:', View.FreightManagement);
                if (!currentUser) return <div>لطفاً ابتدا وارد شوید</div>;
                return <FreightManagement currentUser={currentUser} />;
            
            case View.AdminResourceManagement:
                console.log('[App] Render view:', View.AdminResourceManagement);
                if (!currentUser) return <div>لطفاً ابتدا وارد شوید</div>;
                return <AdminResourceManagement />;
            case View.GpsResourceManagement:
                console.log('[App] Render view:', View.GpsResourceManagement);
                if (!currentUser) return <div>لطفاً ابتدا وارد شوید</div>;
                if (!hasAccess([UserRole.Admin, UserRole.Inspection])) {
                    return <div className="p-8 text-center text-red-600">دسترسی به منابع GPS ندارید.</div>;
                }
                return <GpsResourceManagement />;
            case View.InspectionWorkbench:
                console.log('[App] Render view:', View.InspectionWorkbench);
                if (!currentUser) return <div>لطفاً ابتدا وارد شوید</div>;
                if (!hasAccess([UserRole.Admin, UserRole.Inspection])) {
                    return <div className="p-8 text-center text-red-600">دسترسی به کارتابل بازرسی ندارید.</div>;
                }
                return <InspectionWorkbench currentUser={currentUser} />;
            case View.CityManagement:
                console.log('[App] Render view:', View.CityManagement);
                if (!currentUser) return <div>لطفاً ابتدا وارد شوید</div>;
                return <CityManagement />;
            
            case View.FinalizePermissionManagement:
                console.log('[App] Render view:', View.FinalizePermissionManagement);
                if (!currentUser) return <div>لطفاً ابتدا وارد شوید</div>;
                return <FinalizePermissionManagement currentUser={currentUser} />;
            case View.PlanningManagerApprovalPermissionManagement:
                console.log('[App] Render view:', View.PlanningManagerApprovalPermissionManagement);
                if (!currentUser) return <div>لطفاً ابتدا وارد شوید</div>;
                return <PlanningManagerApprovalPermissionManagement />;
            
            // Add cases for other views here as they are implemented
            case View.WarehouseManagement:
                console.log('[App] Render view:', View.WarehouseManagement);
                if (!currentUser) return <div>لطفاً ابتدا وارد شوید</div>;
                return <WarehouseManagement />;
            // e.g., case View.InvoiceDetail: ...

            default:
                // Default to the main dashboard
                return <Dashboard 
                            onSelectOrder={handleSelectOrder} 
                            onSelectInvoice={handleSelectInvoice}
                            onNavigate={handleNavigate}
                            hasAccess={hasAccess}
                            currentUser={currentUser}
                        />;
        }
    };

    const defaultDashboardView = getDefaultViewForRole(currentUser?.role);

    if (typeof window !== 'undefined' && window.location.pathname.startsWith('/driver-app')) {
        const path = window.location.pathname.replace(/\/+$/, '') || '/driver-app';
        if (path === '/driver-app/download' || path.endsWith('.apk')) {
            window.location.replace('/api/v1/driver-app/download');
            return (
                <div dir="rtl" className="flex items-center justify-center h-screen text-lg">
                    در حال دانلود فایل نصب...
                </div>
            );
        }
        return (
            <Suspense
                fallback={
                    <div dir="rtl" className="flex items-center justify-center h-screen text-lg">
                        در حال بارگذاری صفحه دانلود...
                    </div>
                }
            >
                <DriverAppPublicPage />
            </Suspense>
        );
    }

    if (isDashboardShareLocation()) {
        return (
            <Suspense
                fallback={
                    <div dir="rtl" className="flex items-center justify-center h-screen text-lg">
                        در حال بارگذاری داشبورد...
                    </div>
                }
            >
                <SharedTransportDashboard />
            </Suspense>
        );
    }

    if (currentUser?.role === UserRole.Viewer) {
        return (
            <div dir="rtl" className="bg-slate-50 min-h-screen font-vazirmatn">
                <Suspense
                    fallback={
                        <div className="flex items-center justify-center h-screen text-lg">
                            در حال بارگذاری...
                        </div>
                    }
                >
                    <ViewerPortal currentUser={currentUser} onLogout={handleLogout} />
                </Suspense>
                {forcePasswordChange && (
                    <ChangePasswordDialog
                        isOpen
                        forced
                        forceReason={forcePasswordReason}
                        onClose={() => {}}
                        onSuccess={handleForcedPasswordChangeSuccess}
                    />
                )}
            </div>
        );
    }
 
    return (
        <div dir="rtl" className="bg-slate-50 min-h-screen font-vazirmatn">
            {currentUser && (
                 <Header 
                     onNavigate={handleNavigate}
                     alertsCount={0}
                     currentUser={currentUser}
                     onLogout={handleLogout}
                     defaultDashboardView={defaultDashboardView}
                     blockNavigation={forcePasswordChange}
                 />
             )}
            <main className={`p-4 sm:p-6 lg:p-8 ${forcePasswordChange ? 'pointer-events-none select-none opacity-40' : ''}`}>
                <Suspense fallback={<div className="flex items-center justify-center h-screen text-lg">در حال بارگذاری...</div>}>
                    {renderView()}
                </Suspense>
            </main>
            {currentUser && forcePasswordChange && (
                <ChangePasswordDialog
                    isOpen
                    forced
                    forceReason={forcePasswordReason}
                    onClose={() => {}}
                    onSuccess={handleForcedPasswordChangeSuccess}
                />
            )}
        </div>
    );
};

export default App;