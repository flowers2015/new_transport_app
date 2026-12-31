import React, { useEffect, useState, useCallback, useRef } from 'react';
import TransportLive from './TransportLive';
import { Driver, FreightAnnouncement, FreightAnnouncementStatus, User, Vehicle, PersonalDriver, PersonalVehicle, FreightLineType, UserRole } from '../types';
import FreightHistoryDialog from './FreightHistoryDialog';
import { getApiUrl } from '../utils/apiConfig';
import { cachedFetch } from '../utils/apiCache';
import { useRealtimeUpdates } from '../hooks/useRealtimeUpdates';
import { OptimisticUpdateManager, applyOptimisticUpdate, applyDestinationTransferToAnnouncements, applySplitDestinationToAnnouncements, TransferDestinationResult, SplitDestinationResult } from '../utils/optimisticUpdates';
import {
    fetchFreightIntakeLocks,
    setFreightIntakeLock,
} from '../utils/freightIntakeLock';
import {
    pickAssignmentFieldsFromApi,
    mergeAssignmentDisplayFields,
    clearAssignmentFromAnnouncement,
    isPendingAssignmentStatus,
    hasDriverAndVehicleAssigned,
    TransportLiveTab,
    lineTypeToBackend,
    isPendingBillOfLadingTab,
    isPersonalAssignmentType,
    hasBillOfLadingNumber,
    normalizeTonnageKg,
    PENDING_BILL_OF_LADING_TAB,
    isWithCarrierHandoff,
    isReturnedFromCarrier,
    buildFreightReferSummary,
    formatPersianGroupedNumber,
    matchesFreightLine,
    isPendingBillOfLading,
} from '../utils/freightDisplay';
import { isIceCreamOpenLoadingRow } from '../utils/transportLiveViewUtils';
import { isInspectionRole, isFreightViewOnlyRole } from '../utils/roleAccess';
import { confirmBillOfLadingNotDuplicate } from '../utils/billOfLadingDuplicate';

const dedupeAnnouncementsById = (items: FreightAnnouncement[]): FreightAnnouncement[] => {
    const seen = new Set<string>();
    const result: FreightAnnouncement[] = [];
    for (const ann of items) {
        const id = String(ann?.id || '');
        if (!id || seen.has(id)) continue;
        seen.add(id);
        result.push(ann);
    }
    return result;
};

const TransportLiveContainer: React.FC<{ currentUser: User }> = ({ currentUser }) => {
    console.log('🔄 [TransportLiveContainer] Component rendering', { 
        userId: currentUser?.id, 
        role: currentUser?.role,
        timestamp: new Date().toISOString()
    });
    
    const [announcements, setAnnouncements] = useState<FreightAnnouncement[]>([]);
    const [iceCreamOpenLoadingAnnouncements, setIceCreamOpenLoadingAnnouncements] = useState<FreightAnnouncement[]>([]);
    const announcementsRef = useRef<FreightAnnouncement[]>([]);
    useEffect(() => {
        announcementsRef.current = announcements;
    }, [announcements]);
    const [vehicles, setVehicles] = useState<Vehicle[]>([]);
    const [drivers, setDrivers] = useState<Driver[]>([]);
    const [personalDrivers, setPersonalDrivers] = useState<PersonalDriver[]>([]);
    const [personalVehicles, setPersonalVehicles] = useState<PersonalVehicle[]>([]);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [activeLine, setActiveLine] = useState<TransportLiveTab>(
        currentUser?.role === UserRole.CarrierUser ? FreightLineType.Ambient : FreightLineType.IceCream
    );
    const [pendingSubLine, setPendingSubLine] = useState<FreightLineType>(FreightLineType.Dairy);
    const [pendingDayOffset, setPendingDayOffset] = useState(0);
    const pendingSubLineUserPickedRef = useRef(false);
    const prevActiveLineRef = useRef<TransportLiveTab | null>(null);
    const [carriers, setCarriers] = useState<Array<{ id: string; name: string; active: boolean; hasLoginUser?: boolean }>>([]);
    const [finalizePermissions, setFinalizePermissions] = useState<Record<string, boolean>>({});
    const [intakeLocks, setIntakeLocks] = useState<Record<string, boolean>>({});
    const [intakeLockBusy, setIntakeLockBusy] = useState(false);
    const [sseConnected, setSseConnected] = useState(false);

    // بررسی دسترسی اتمام تخصیص (با Cache برای جلوگیری از درخواست‌های تکراری)
    const checkFinalizePermission = useCallback(async (lineType: FreightLineType): Promise<boolean> => {
        console.log('🔍 [checkFinalizePermission] Called', { lineType, userId: currentUser?.id });
        // اگر کاربر وجود ندارد، false برگردان
        if (!currentUser || !currentUser.id) {
            return false;
        }
        
        // ادمین همیشه دسترسی دارد
        if (currentUser.role === 'ادمین' || currentUser.role === 'Admin') {
            return true;
        }
        
        try {
            const token = localStorage.getItem('token');
            if (!token) {
                return false;
            }
            
            const headers = { 'Authorization': `Bearer ${token}` } as any;
            
            // تبدیل lineType به فرمت backend
            let lineTypeForBackend = '';
            if (lineType === FreightLineType.IceCream || lineType === 'بستنی') {
                lineTypeForBackend = 'IceCream';
            } else if (lineType === FreightLineType.Dairy || lineType === 'پاستوریزه') {
                lineTypeForBackend = 'Dairy';
            } else if (lineType === FreightLineType.Ambient || lineType === 'لبنیات-فروتلند') {
                lineTypeForBackend = 'Ambient';
            } else {
                lineTypeForBackend = lineType;
            }
            
            // استفاده از cachedFetch برای جلوگیری از درخواست‌های تکراری
            // Cache برای 5 دقیقه (permissions معمولاً تغییر نمی‌کنند)
            const cacheKey = `finalize-permissions/check?userId=${currentUser.id}&lineType=${lineTypeForBackend}`;
            const data = await cachedFetch(getApiUrl(cacheKey), { headers }, 5 * 60 * 1000); // 5 minutes cache
            
            return data?.hasPermission || false;
        } catch (error) {
            console.error('Error checking finalize permission:', error);
            return false;
        }
    }, [currentUser]);

    const fetchData = useCallback(async (silent: boolean = false, includePersonal: boolean = false, forceRefresh: boolean = false) => {
            if (!silent) {
                if (hasLoadedOnce) {
                    setRefreshing(true);
                } else {
                    setLoading(true);
                }
                setError(null);
            }
            try {
                const token = localStorage.getItem('token');
                const headers = { 'Authorization': `Bearer ${token}` } as any;
                
                const shouldLoadPersonal = includePersonal || 
                    currentUser?.role === 'Transportation_Personal_Vehicle_User' || 
                    currentUser?.role === 'کاربر ترابری (خودرو شخصی)';
                
                // فقط با دکمه «بروزرسانی» کش پاک شود — نه در هر بار ورود به صفحه
                if (forceRefresh) {
                    const transportLiveCacheKeys = [
                        `GET:${getApiUrl('freight-announcements')}`,
                        `GET:${getApiUrl('freight-announcements?openIceCreamLoading=1')}`,
                        `GET:${getApiUrl('vehicles')}`,
                        `GET:${getApiUrl('drivers')}`,
                        `GET:${getApiUrl('personal-drivers?page=1&limit=500')}`,
                        `GET:${getApiUrl('personal-vehicles?page=1&limit=500')}`,
                    ];
                    try {
                        const { apiCache } = await import('../utils/apiCache');
                        for (const cacheKey of transportLiveCacheKeys) {
                            apiCache.invalidate(cacheKey);
                        }
                    } catch {
                        /* ignore */
                    }
                }

                const fetchJson = async (url: string) => {
                    const response = await fetch(url, { headers });
                    if (!response.ok) {
                        throw new Error(`HTTP error! status: ${response.status}`);
                    }
                    return response.json();
                };

                const loadData = (url: string, ttl: number) =>
                    forceRefresh ? fetchJson(url) : cachedFetch(url, { headers }, ttl);

                // مرحله ۱: داده‌های اصلی (اعلام بار + راننده + خودرو) — بدون انتظار برای personal
                const [faRes, openLoadRes, vRes, dRes] = await Promise.all([
                    loadData(getApiUrl('freight-announcements'), 30 * 1000),
                    loadData(getApiUrl('freight-announcements?openIceCreamLoading=1'), 30 * 1000).catch(() => []),
                    loadData(getApiUrl('vehicles'), 10 * 60 * 1000),
                    loadData(getApiUrl('drivers'), 10 * 60 * 1000),
                ]);
                
                // console.log('📊 [TransportLive] API Response Status:', {
                //     freight: faRes.status,
                //     vehicles: vRes.status,
                //     drivers: dRes.status,
                //     personalDrivers: pdRes.status,
                //     personalVehicles: pvRes.status
                // });
                
                // Handle paginated response for personal resources (مرحله ۲ — غیرمسدودکننده)
                let personalDriversData: PersonalDriver[] = [];
                let personalVehiclesData: PersonalVehicle[] = [];
                if (shouldLoadPersonal) {
                    const [pdRes, pvRes] = await Promise.all([
                        loadData(getApiUrl('personal-drivers?page=1&limit=500'), 10 * 60 * 1000),
                        loadData(getApiUrl('personal-vehicles?page=1&limit=500'), 10 * 60 * 1000),
                    ]);
                    personalDriversData = (pdRes && typeof pdRes === 'object' && 'data' in pdRes)
                        ? pdRes.data
                        : (Array.isArray(pdRes) ? pdRes : []);
                    personalVehiclesData = (pvRes && typeof pvRes === 'object' && 'data' in pvRes)
                        ? pvRes.data
                        : (Array.isArray(pvRes) ? pvRes : []);
                }
                
                const announcementsRaw = faRes;
                const vehiclesData = vRes;
                const driversData = dRes;
                
                // console.log('📋 [TransportLive] Raw Data Received:', {
                //     announcements: announcementsRaw,
                //     vehicles: vehiclesData,
                //     drivers: driversData,
                //     personalDrivers: personalDriversData,
                //     personalVehicles: personalVehiclesData
                // });
                
                // console.log('📈 [TransportLive] Data Summary:', {
                //     announcementsCount: announcementsRaw?.length || 0,
                //     vehiclesCount: vehiclesData?.length || 0,
                //     driversCount: driversData?.length || 0,
                //     personalDriversCount: personalDriversData?.length || 0,
                //     personalVehiclesCount: personalVehiclesData?.length || 0,
                //     announcementStatuses: announcementsRaw?.map((a: any) => a.status) || [],
                //     vehicleTypes: vehiclesData?.map((v: any) => v.vehicleCategory) || []
                // });

                const statusMap: Record<string, FreightAnnouncementStatus> = {
                    Draft: FreightAnnouncementStatus.Draft,
                    PendingManagerApproval: FreightAnnouncementStatus.PendingManagerApproval,
                    Rejected: FreightAnnouncementStatus.Rejected,
                    PendingPersonalAssignment: FreightAnnouncementStatus.PendingPersonalAssignment,
                    PendingCompanyAssignment: FreightAnnouncementStatus.PendingCompanyAssignment,
                    Assigned: FreightAnnouncementStatus.Assigned,
                    InTransit: FreightAnnouncementStatus.InTransit,
                    Finalized: FreightAnnouncementStatus.Finalized,
                    Cancelled: FreightAnnouncementStatus.Cancelled,
                    ReAnnounced: FreightAnnouncementStatus.ReAnnounced,
                    Leftover: FreightAnnouncementStatus.Leftover,
                    ReturnedToCreator: FreightAnnouncementStatus.ReturnedToCreator,
                    ChangeRequested: FreightAnnouncementStatus.ChangeRequested,
                };

                const normalize = (a: any): FreightAnnouncement => {
                    return {
                        id: a.id,
                        announcementCode: a.announcement_code || a.announcementCode,
                        createdAt: new Date(a.created_at || a.createdAt || a.loading_date || Date.now()),
                        // اگر loading_date یک رشته شمسی است (فرمت YYYY/MM/DD یا YYYY-MM-DD)، همان را نگه دار و `-` را به `/` تبدیل کن
                        loadingDate: (typeof a.loading_date === 'string' && /^\d{4}[\/-]\d{1,2}[\/-]\d{1,2}$/.test(a.loading_date)) 
                            ? (a.loading_date.replace(/-/g, '/') as any)  // تاریخ شمسی به صورت رشته - تبدیل `-` به `/`
                            : new Date(a.loading_date || a.loadingDate || Date.now()),
                        lineType: a.line_type || a.lineType,
                        status: statusMap[a.status] || a.status,
                        cargoValue: Number(a.cargo_value ?? a.cargoValue ?? 0),
                        vehicleType: a.vehicle_type || a.vehicleType || '',
                        notes: a.notes,
                        ...pickAssignmentFieldsFromApi(a),
                        originCity: a.origin_city || a.originCity,
                        brand: a.brand,
                        representativeType: a.representative_type || a.representativeType || null,
                        representativeName: a.representative_name || a.representativeName,
                        cartonCount: a.carton_count ?? a.cartonCount,
                        palletCount: a.pallet_count ?? a.palletCount,
                        loadingType: a.loading_type || a.loadingType,
                        displayPinned: !!(a.display_pinned ?? a.displayPinned),
                        displaySortOrder:
                            a.display_sort_order != null
                                ? Number(a.display_sort_order)
                                : a.displaySortOrder != null
                                  ? Number(a.displaySortOrder)
                                  : null,
                        priority: a.priority,
                        products: Array.isArray(a.products) ? a.products : [],
                        loadingStatus: a.loading_status || a.loadingStatus || null,
                        loadingStartedAt: a.loading_started_at || a.loadingStartedAt || null,
                        loadingEndedAt: a.loading_ended_at || a.loadingEndedAt || null,
                        loadingStatus2: a.loading_status_2 || a.loadingStatus2 || null,
                        loadingStartedAt2: a.loading_started_at_2 || a.loadingStartedAt2 || null,
                        loadingEndedAt2: a.loading_ended_at_2 || a.loadingEndedAt2 || null,
                        dockNumber:
                            a.dock_number != null
                                ? Number(a.dock_number)
                                : a.dockNumber != null
                                  ? Number(a.dockNumber)
                                  : null,
                        remittanceReceiverId: a.remittance_receiver_id || a.remittanceReceiverId || null,
                        remittanceReceiverName: a.remittance_receiver_name || a.remittanceReceiverName || null,
                        remittanceReferredToPicker: !!(
                            a.remittance_referred_to_picker ?? a.remittanceReferredToPicker
                        ),
                        platformArrivalTime: a.platform_arrival_time || a.platformArrivalTime,
                        announcementWeekDay: a.announcement_week_day || a.announcementWeekDay || undefined,
                        deliveryDate: a.delivery_date || a.deliveryDate,
                        destinations: Array.isArray(a.destinations) ? a.destinations.map((d: any) => ({
                            id: d.id,
                            city: d.city,
                            representativeName: d.representative_name || d.representativeName,
                            tonnage: d.tonnage != null && d.tonnage !== '' ? normalizeTonnageKg(d.tonnage) : undefined,
                            unloadTime: d.unload_time || d.unloadTime,
                            freightCost: d.freight_cost ?? d.freightCost,
                            cargoValue: Number(d.cargo_value ?? d.cargoValue ?? 0) || 0,
                            deliveryDate: d.delivery_date || d.deliveryDate,
                            loadingDate: d.loading_date || d.loadingDate || undefined,
                            platformArrivalTime:
                                d.platform_arrival_time || d.platformArrivalTime || undefined,
                            representativeType: d.representative_type || d.representativeType,
                            lisCode: d.lis_code || d.lisCode,
                            brandType: d.brand_type || d.brandType,
                            brand: d.brand,
                            brand2: d.brand2,
                            products: Array.isArray(d.products)
                                ? d.products
                                : typeof d.products === 'string'
                                  ? (() => {
                                        try {
                                            return JSON.parse(d.products);
                                        } catch {
                                            return [];
                                        }
                                    })()
                                  : [],
                            originalCreatedByUserId:
                                d.original_created_by_user_id ||
                                d.originalCreatedByUserId ||
                                d.original_creator_user_id ||
                                null,
                            originalCreatorFullName:
                                d.original_creator_full_name || d.originalCreatorFullName || null,
                            originalCreatorUsername:
                                d.original_creator_username || d.originalCreatorUsername || null,
                        })) : [],
                        history: a.history || [],
                        isReannouncement: !!(a.is_reannouncement ?? a.isReannouncement),
                        assignmentFinalizedAt: a.assignment_finalized_at || a.assignmentFinalizedAt,
                        awaitingBillOfLadingAt: a.awaiting_bill_of_lading_at || a.awaitingBillOfLadingAt,
                        carrierName: a.carrier_name || a.carrierName,
                        handoffStatus: a.handoff_status || a.handoffStatus || null,
                        handoffCarrierId: a.handoff_carrier_id || a.handoffCarrierId,
                        handoffCarrierName: a.handoff_carrier_name || a.handoffCarrierName,
                        freightCostLockedAt: a.freight_cost_locked_at || a.freightCostLockedAt,
                        // اطلاعات کارمند اعلام‌کننده
                        creator_full_name: a.creator_full_name || a.creatorFullName,
                        creator_username: a.creator_username || a.creatorUsername,
                        creator_user_id: a.creator_user_id || a.creatorUserId,
                        destination_creator_names: a.destination_creator_names || a.destinationCreatorNames,
                    };
                };

                const announcementsData: FreightAnnouncement[] = Array.isArray(announcementsRaw) ? announcementsRaw.map(normalize) : [];
                // فیلتر کردن ChangeRequested و Finalized از TransportLive
                // همچنین فیلتر کردن اعلام‌بارهایی که assignment_finalized_at دارند (دیگر در کارتابل نیستند)
                const filteredAnnouncements = announcementsData.filter(a => {
                    // حذف ChangeRequested (فقط برای planner نمایش داده می‌شود)
                    if (a.status === FreightAnnouncementStatus.ChangeRequested || a.status === 'ChangeRequested') {
                        return false;
                    }
                    // حذف Finalized (دیگر در کارتابل نیست)
                    if (a.status === FreightAnnouncementStatus.Finalized || a.status === 'Finalized') {
                        return false;
                    }
                    // حذف اعلام‌بارهایی که assignment_finalized_at دارند (تخصیص نهایی شده)
                    if (a.assignmentFinalizedAt) {
                        return false;
                    }
                    return true;
                });
                // Log breakdown قبل از فیلتر
                const beforeFilterBreakdown = {
                    PendingPersonalAssignment: announcementsData.filter(a => a.status === FreightAnnouncementStatus.PendingPersonalAssignment || a.status === 'PendingPersonalAssignment').length,
                    PendingCompanyAssignment: announcementsData.filter(a => a.status === FreightAnnouncementStatus.PendingCompanyAssignment || a.status === 'PendingCompanyAssignment').length,
                    Assigned: announcementsData.filter(a => a.status === FreightAnnouncementStatus.Assigned || a.status === 'Assigned').length,
                    InTransit: announcementsData.filter(a => a.status === FreightAnnouncementStatus.InTransit || a.status === 'InTransit').length,
                    Finalized: announcementsData.filter(a => a.status === FreightAnnouncementStatus.Finalized || a.status === 'Finalized').length,
                    ChangeRequested: announcementsData.filter(a => a.status === FreightAnnouncementStatus.ChangeRequested || a.status === 'ChangeRequested').length,
                    withAssignmentFinalizedAt: announcementsData.filter(a => a.assignmentFinalizedAt).length,
                };
                
                console.log('🧭 [TransportLive] Filtered Announcements:', {
                    total: announcementsData.length,
                    filtered: filteredAnnouncements.length,
                    removed: announcementsData.length - filteredAnnouncements.length,
                    beforeFilter: beforeFilterBreakdown,
                    afterFilter: {
                        PendingPersonalAssignment: filteredAnnouncements.filter(a => a.status === FreightAnnouncementStatus.PendingPersonalAssignment || a.status === 'PendingPersonalAssignment').length,
                        PendingCompanyAssignment: filteredAnnouncements.filter(a => a.status === FreightAnnouncementStatus.PendingCompanyAssignment || a.status === 'PendingCompanyAssignment').length,
                        Assigned: filteredAnnouncements.filter(a => a.status === FreightAnnouncementStatus.Assigned || a.status === 'Assigned').length,
                        InTransit: filteredAnnouncements.filter(a => a.status === FreightAnnouncementStatus.InTransit || a.status === 'InTransit').length,
                    },
                    lineTypeBreakdown: {
                        Dairy: filteredAnnouncements.filter(a => a.lineType === FreightLineType.Dairy || a.lineType === 'Dairy' || a.lineType === 'پاستوریزه').length,
                        Ambient: filteredAnnouncements.filter(a => a.lineType === FreightLineType.Ambient || a.lineType === 'Ambient' || a.lineType === 'لبنیات-فروتلند').length,
                        IceCream: filteredAnnouncements.filter(a => a.lineType === FreightLineType.IceCream || a.lineType === 'IceCream' || a.lineType === 'بستنی').length,
                    },
                    userRole: currentUser?.role,
                    userId: currentUser?.id
                });

                setAnnouncements((prev) => {
                    const next = filteredAnnouncements.map((ann) =>
                        mergeAssignmentDisplayFields(ann, prev.find((p) => p.id === ann.id))
                    );
                    return dedupeAnnouncementsById(next);
                });
                const openLoadingData: FreightAnnouncement[] = Array.isArray(openLoadRes)
                    ? openLoadRes.map(normalize).filter((ann) => isIceCreamOpenLoadingRow(ann))
                    : [];
                setIceCreamOpenLoadingAnnouncements(dedupeAnnouncementsById(openLoadingData));
                setVehicles(Array.isArray(vehiclesData) ? vehiclesData : []);
                setDrivers(Array.isArray(driversData) ? driversData : []);

                // نمایش سریع جدول — قبل از لود personal (برای اکثر کاربران ترابری)
                if (!silent) {
                    setLoading(false);
                    setRefreshing(false);
                    setHasLoadedOnce(true);
                }

                if (shouldLoadPersonal) {
                    setPersonalDrivers(Array.isArray(personalDriversData) ? personalDriversData : []);
                    setPersonalVehicles(Array.isArray(personalVehiclesData) ? personalVehiclesData : []);
                }
                
                // console.log('✅ [TransportLive] Data successfully loaded and set in state');
            } catch (e: any) {
                console.error('❌ [TransportLive] Error fetching data:', e);
                if (!silent) {
                    setError(e.message);
                }
            } finally {
                if (!silent) {
                    setLoading(false);
                    setRefreshing(false);
                    setHasLoadedOnce(true);
                }
            }
        }, [currentUser, hasLoadedOnce]);

    // State برای track کردن اینکه آیا personal resources نیاز است یا نه
    const [needsPersonalResources, setNeedsPersonalResources] = useState(false);
    
    // Auto-refresh refs (باید قبل از useEffect ها باشند)
    const refreshIntervalRef = useRef<NodeJS.Timeout | null>(null);
    const fetchDataRef = useRef(fetchData);
    const needsPersonalResourcesRef = useRef(needsPersonalResources);
    
    console.log('🔄 [TransportLiveContainer] Hooks initialized', {
        needsPersonalResources,
        fetchDataExists: !!fetchData,
        timestamp: new Date().toISOString()
    });
    
    // به‌روزرسانی ref ها
    useEffect(() => {
        console.log('🔄 [useEffect] Updating refs', { 
            fetchDataExists: !!fetchData,
            needsPersonalResources 
        });
        fetchDataRef.current = fetchData;
        needsPersonalResourcesRef.current = needsPersonalResources;
    }, [fetchData, needsPersonalResources]);
    
    // بررسی اینکه آیا personal resources نیاز است
    useEffect(() => {
        const hasPersonalAssignment = announcements.some(ann => 
            ann.assignmentType === 'personal' || 
            ann.assignmentType === 'شخصی' ||
            ann.status === FreightAnnouncementStatus.PendingPersonalAssignment
        );
        const isPersonalUser = currentUser?.role === UserRole.Transportation_Personal_Vehicle_User || 
            currentUser?.role === 'کاربر ترابری (خودرو شخصی)';
        const isCarrierUser = currentUser?.role === UserRole.CarrierUser;
        
        if (hasPersonalAssignment || isPersonalUser || isCarrierUser) {
            setNeedsPersonalResources(true);
        }
    }, [announcements, currentUser]);
    
    // Lazy load personal resources وقتی که نیاز است
    useEffect(() => {
        console.log('🔄 [useEffect] Lazy load check', { 
            needsPersonalResources, 
            personalDriversLength: personalDrivers.length,
            personalVehiclesLength: personalVehicles.length
        });
        if (needsPersonalResources && personalDrivers.length === 0 && personalVehicles.length === 0) {
            console.log('🔄 [TransportLive] Lazy loading personal resources...');
            fetchDataRef.current(true, true); // استفاده از ref به جای مستقیم
        }
    }, [needsPersonalResources, personalDrivers.length, personalVehicles.length]);
    
    // بارگذاری اولیه: داده تازه بدون کش قدیمی
    useEffect(() => {
        fetchDataRef.current(false, false, true);
    }, [currentUser?.id]);
    
    // Auto-refresh به عنوان fallback (همیشه فعال برای اطمینان از دریافت اعلام بارهای جدید)
    useEffect(() => {
        // کاهش interval برای به‌روزرسانی سریع‌تر
        // اگر SSE متصل است، 10 ثانیه برای fallback
        // اگر SSE قطع است، 5 ثانیه برای fallback قوی‌تر
        const interval = sseConnected ? 10000 : 5000; // 10s if SSE connected, 5s if disconnected
        
        if (refreshIntervalRef.current) {
            clearInterval(refreshIntervalRef.current);
        }
        
        refreshIntervalRef.current = setInterval(() => {
            // فقط اگر صفحه visible است
            if (!document.hidden) {
                fetchDataRef.current(true, needsPersonalResourcesRef.current);
            }
        }, interval);
        
        return () => {
            if (refreshIntervalRef.current) {
                clearInterval(refreshIntervalRef.current);
                refreshIntervalRef.current = null;
            }
        };
    }, [sseConnected]);

    // بررسی دسترسی‌ها برای همه تب‌ها (با Promise.all برای parallel requests)
    useEffect(() => {
        const checkAllPermissions = async () => {
            console.log('🔍 [checkAllPermissions] Checking permissions for all lineTypes');
            const lineTypes = Object.values(FreightLineType);
            // استفاده از Promise.all برای parallel requests (با cache، درخواست‌های تکراری deduplicate می‌شوند)
            const permissionPromises = lineTypes.map(lineType => 
                checkFinalizePermission(lineType).then(hasPermission => ({ lineType, hasPermission }))
            );
            const results = await Promise.all(permissionPromises);
            const permissions: Record<string, boolean> = {};
            results.forEach(({ lineType, hasPermission }) => {
                permissions[lineType] = hasPermission;
            });
            console.log('✅ [checkAllPermissions] Permissions checked:', permissions);
            setFinalizePermissions(permissions);
        };
        
        if (currentUser) {
            checkAllPermissions();
            void fetchFreightIntakeLocks().then(setIntakeLocks).catch(() => {});
        }
    }, [checkFinalizePermission, currentUser]);

    const onToggleIntakeLock = useCallback(
        async (lineType: FreightLineType) => {
            if (intakeLockBusy) return;
            const currentlyLocked = Boolean(intakeLocks[lineType] || intakeLocks[lineTypeToBackend(lineType)]);
            const nextLocked = !currentlyLocked;
            const label = nextLocked ? 'قفل کردن اعلام‌بار جدید' : 'باز کردن اعلام‌بار جدید';
            if (!window.confirm(`${label} برای تب «${lineType}»؟`)) return;

            setIntakeLockBusy(true);
            // optimistic
            setIntakeLocks((prev) => ({
                ...prev,
                [lineType]: nextLocked,
                [lineTypeToBackend(lineType)]: nextLocked,
            }));
            try {
                const result = await setFreightIntakeLock(lineType, nextLocked);
                if (!result.ok) {
                    setIntakeLocks((prev) => ({
                        ...prev,
                        [lineType]: currentlyLocked,
                        [lineTypeToBackend(lineType)]: currentlyLocked,
                    }));
                    alert(result.message || 'خطا در تغییر قفل اعلام‌بار');
                    return;
                }
            } catch (e: any) {
                setIntakeLocks((prev) => ({
                    ...prev,
                    [lineType]: currentlyLocked,
                    [lineTypeToBackend(lineType)]: currentlyLocked,
                }));
                alert(e?.message || 'خطا در تغییر قفل اعلام‌بار');
            } finally {
                setIntakeLockBusy(false);
            }
        },
        [intakeLockBusy, intakeLocks]
    );

    useEffect(() => {
        const prev = prevActiveLineRef.current;
        prevActiveLineRef.current = activeLine;

        const enteredPending =
            isPendingBillOfLadingTab(activeLine) &&
            (prev == null || !isPendingBillOfLadingTab(prev));

        if (!enteredPending) return;

        pendingSubLineUserPickedRef.current = false;
        const pending = announcements.filter(isPendingBillOfLading);
        const firstLineWithData = Object.values(FreightLineType).find(
            (line) => pending.filter((a) => matchesFreightLine(a, line)).length > 0
        );
        setPendingSubLine(firstLineWithData ?? FreightLineType.Dairy);
        setPendingDayOffset(0);
    }, [activeLine, announcements]);

    const handlePendingSubLineChange = useCallback((line: FreightLineType) => {
        pendingSubLineUserPickedRef.current = true;
        setPendingSubLine(line);
        setPendingDayOffset(0);
    }, []);

    // اتصال به Real-Time Updates (SSE)
    useRealtimeUpdates({
        onMessage: (message) => {
            if (message.type === 'general_update' && message.updateType === 'freight_intake_lock_changed') {
                const data = message.data || {};
                const lineType = data.lineType as string | undefined;
                if (!lineType) return;
                const locked = Boolean(data.isLocked);
                setIntakeLocks((prev) => {
                    const next = { ...prev, [lineType]: locked };
                    if (lineType === 'IceCream') next[FreightLineType.IceCream] = locked;
                    if (lineType === 'Dairy') next[FreightLineType.Dairy] = locked;
                    if (lineType === 'Ambient') next[FreightLineType.Ambient] = locked;
                    return next;
                });
                return;
            }
            if (message.type === 'announcement_update') {
                // به‌روزرسانی اعلام بار
                const { announcementId, updateType, data } = message;
                
                console.log('📨 [TransportLiveContainer] Processing update', { announcementId, updateType, data });
                
                // اگر finalized است، فوراً از لیست حذف کن (دیگر در کارتابل نیست)
                if (updateType === 'finalized' || data.status === 'Finalized' || data.status === 'finalized' || data.assignmentFinalizedAt) {
                    setAnnouncements(prev => prev.filter(a => a.id !== announcementId));
                    return;
                }

                if (updateType === 'leftover' || data.status === 'Leftover' || data.status === 'بار مانده') {
                    setAnnouncements(prev => prev.filter(a => a.id !== announcementId));
                    return;
                }

                if (
                    updateType === 'returned_to_creator' ||
                    data.status === 'ReturnedToCreator' ||
                    data.status === 'برگشت به اعلام‌کننده'
                ) {
                    setAnnouncements(prev => prev.filter(a => a.id !== announcementId));
                    return;
                }

                if (updateType === 'destination_returned_out' && data?.destinationId) {
                    setAnnouncements((prev) =>
                        prev
                            .map((a) =>
                                a.id === announcementId
                                    ? {
                                          ...a,
                                          destinations: (a.destinations || []).filter(
                                              (d) => d.id !== data.destinationId
                                          ),
                                      }
                                    : a
                            )
                            .filter((a) => (a.destinations || []).length > 0)
                    );
                    return;
                }

                if (updateType === 'display_order_updated') {
                    setAnnouncements((prev) =>
                        prev.map((a) =>
                            a.id === announcementId
                                ? {
                                      ...a,
                                      displayPinned: !!(data.displayPinned ?? data.display_pinned ?? a.displayPinned),
                                      displaySortOrder:
                                          data.displaySortOrder != null
                                              ? Number(data.displaySortOrder)
                                              : data.display_sort_order != null
                                                ? Number(data.display_sort_order)
                                                : a.displaySortOrder ?? null,
                                  }
                                : a
                        )
                    );
                    return;
                }
                
                // اعمال optimistic update - فوری اضافه کردن/حذف بدون تاخیر
                setAnnouncements(prev => {
                    const index = prev.findIndex(a => a.id === announcementId);
                    if (index === -1) {
                        // اگر اعلام بار جدید است (approved, created)
                        if (data && data.id && data.status && (updateType === 'created' || updateType === 'approved' || updateType === 'queue_changed')) {
                            try {
                                // Normalize data برای اضافه کردن به state
                                const statusMap: Record<string, FreightAnnouncementStatus> = {
                                    Draft: FreightAnnouncementStatus.Draft,
                                    PendingManagerApproval: FreightAnnouncementStatus.PendingManagerApproval,
                                    Rejected: FreightAnnouncementStatus.Rejected,
                                    PendingPersonalAssignment: FreightAnnouncementStatus.PendingPersonalAssignment,
                                    PendingCompanyAssignment: FreightAnnouncementStatus.PendingCompanyAssignment,
                                    Assigned: FreightAnnouncementStatus.Assigned,
                                    InTransit: FreightAnnouncementStatus.InTransit,
                                    Finalized: FreightAnnouncementStatus.Finalized,
                                    Cancelled: FreightAnnouncementStatus.Cancelled,
                                    ReAnnounced: FreightAnnouncementStatus.ReAnnounced,
                                    Leftover: FreightAnnouncementStatus.Leftover,
                                    ReturnedToCreator: FreightAnnouncementStatus.ReturnedToCreator,
                                    ChangeRequested: FreightAnnouncementStatus.ChangeRequested,
                                };
                                
                                const normalizedAnnouncement: FreightAnnouncement = {
                                    id: data.id || announcementId,
                                    announcementCode: data.announcementCode || data.announcement_code || `ANN-${Date.now()}`,
                                    createdAt: data.createdAt ? new Date(data.createdAt) : new Date(data.created_at || Date.now()),
                                    loadingDate: (typeof data.loadingDate === 'string' && /^\d{4}[\/-]\d{1,2}[\/-]\d{1,2}$/.test(data.loadingDate))
                                        ? (data.loadingDate.replace(/-/g, '/') as any)
                                        : (data.loading_date ? (typeof data.loading_date === 'string' && /^\d{4}[\/-]\d{1,2}[\/-]\d{1,2}$/.test(data.loading_date) ? data.loading_date.replace(/-/g, '/') as any : new Date(data.loading_date)) : new Date()),
                                    lineType: data.lineType || data.line_type,
                                    status: statusMap[data.status] || data.status,
                                    cargoValue: Number(data.cargoValue ?? data.cargo_value ?? 0),
                                    vehicleType: data.vehicleType || data.vehicle_type || '',
                                    notes: data.notes || null,
                                    ...pickAssignmentFieldsFromApi(data),
                                    originCity: data.originCity || data.origin_city || null,
                                    brand: data.brand || null,
                                    representativeType: data.representativeType || data.representative_type || null,
                                    representativeName: data.representativeName || data.representative_name || null,
                                    cartonCount: data.cartonCount ?? data.carton_count ?? null,
                                    palletCount: data.palletCount ?? data.pallet_count ?? null,
                                    loadingType: data.loadingType || data.loading_type || null,
                                    displayPinned: !!(data.displayPinned ?? data.display_pinned),
                                    displaySortOrder:
                                        data.displaySortOrder != null
                                            ? Number(data.displaySortOrder)
                                            : data.display_sort_order != null
                                              ? Number(data.display_sort_order)
                                              : null,
                                    priority: data.priority || null,
                                    products: Array.isArray(data.products) ? data.products : (data.products ? [data.products] : []),
                                    platformArrivalTime: data.platformArrivalTime || data.platform_arrival_time || null,
                                    announcementWeekDay:
                                        data.announcementWeekDay || data.announcement_week_day || undefined,
                                    deliveryDate: data.deliveryDate || data.delivery_date || null,
                                    destinations: Array.isArray(data.destinations) ? data.destinations.map((d: any) => ({
                                        id: d.id,
                                        city: d.city,
                                        representativeName: d.representativeName || d.representative_name,
                                        tonnage: d.tonnage != null && d.tonnage !== '' ? normalizeTonnageKg(d.tonnage) : undefined,
                                        unloadTime: d.unloadTime || d.unload_time,
                                        freightCost: d.freightCost ?? d.freight_cost,
                                        cargoValue: Number(d.cargo_value ?? d.cargoValue ?? 0) || 0,
                                        deliveryDate: d.deliveryDate || d.delivery_date,
                                        loadingDate: d.loadingDate || d.loading_date || undefined,
                                        platformArrivalTime:
                                            d.platformArrivalTime || d.platform_arrival_time || undefined,
                                        representativeType: d.representativeType || d.representative_type,
                                        lisCode: d.lis_code || d.lisCode,
                                        brandType: d.brand_type || d.brandType,
                                        brand: d.brand,
                                        brand2: d.brand2,
                                        products: Array.isArray(d.products)
                                            ? d.products
                                            : typeof d.products === 'string'
                                              ? (() => {
                                                    try {
                                                        return JSON.parse(d.products);
                                                    } catch {
                                                        return [];
                                                    }
                                                })()
                                              : [],
                                    })) : [],
                                    history: [],
                                    isReannouncement: !!(data.is_reannouncement ?? data.isReannouncement),
                                    assignmentFinalizedAt: data.assignmentFinalizedAt || data.assignment_finalized_at || null,
                                    creator_full_name: data.creator_full_name || data.creatorFullName || null,
                                    creator_username: data.creator_username || data.creatorUsername || null,
                                    creator_user_id: data.creator_user_id || data.creatorUserId || null,
                                };
                                
                                // بررسی اینکه آیا باید در کارتابل نمایش داده شود
                                const shouldShow = !(
                                    normalizedAnnouncement.status === FreightAnnouncementStatus.ChangeRequested ||
                                    normalizedAnnouncement.status === FreightAnnouncementStatus.Finalized ||
                                    normalizedAnnouncement.status === 'ChangeRequested' ||
                                    normalizedAnnouncement.status === 'Finalized' ||
                                    normalizedAnnouncement.assignmentFinalizedAt
                                );
                                
                                if (shouldShow) {
                                    // اضافه کردن فوری به ابتدای لیست - بدون تاخیر
                                    return dedupeAnnouncementsById([normalizedAnnouncement, ...prev]);
                                }
                            } catch (normalizeError) {
                                // Silent fail - اگر normalize نشد، fetch می‌کنیم
                            }
                        }
                        
                        // Fallback: اگر داده کامل نبود یا normalize نشد، fetch کن
                        // Invalidate cache و fetch با تاخیر کم
                        import('../utils/apiCache').then(({ apiCache }) => {
                            const cacheKey = `GET:${getApiUrl('freight-announcements')}`;
                            apiCache.invalidate(cacheKey);
                        }).catch(() => {});
                        
                        // Fetch فوری (50ms delay) برای sync با backend
                        setTimeout(() => {
                            fetchDataRef.current(true, needsPersonalResourcesRef.current);
                        }, 50);
                        
                        return prev;
                    }
                    
                    // به‌روزرسانی اعلام بار موجود
                    // اگر assignmentFinalizedAt set شده، فوراً از لیست حذف کن
                    if (data.assignmentFinalizedAt) {
                        return prev.filter(a => a.id !== announcementId);
                    }

                    // درخواست تغییر: از کارتابل ترابری خارج شود (فقط برای برنامه‌ریزی می‌ماند)
                    const statusFromPayload =
                        (data.status as string) ||
                        (data as { status?: string }).status ||
                        '';
                    if (
                        updateType === 'change_requested' ||
                        statusFromPayload === FreightAnnouncementStatus.ChangeRequested ||
                        statusFromPayload === 'ChangeRequested' ||
                        statusFromPayload === 'درخواست تغییر'
                    ) {
                        return prev.filter((a) => a.id !== announcementId);
                    }
                    
                    const existing = prev.find((a) => a.id === announcementId);
                    const assignmentPatch = pickAssignmentFieldsFromApi(data as Record<string, unknown>);
                    const awaitingFromFinalizeError =
                        updateType === 'finalize_error' &&
                        (data as { error?: string }).error === 'missing_bill_of_lading';

                    const statusFromEvent =
                        (data.status as FreightAnnouncementStatus) || existing?.status;

                    const mapRealtimeDestinations = (raw: any[]): FreightAnnouncement['destinations'] =>
                        raw.map((d: any) => ({
                            id: d.id,
                            city: d.city,
                            representativeName: d.representativeName || d.representative_name,
                            tonnage:
                                d.tonnage != null && d.tonnage !== ''
                                    ? normalizeTonnageKg(d.tonnage)
                                    : undefined,
                            unloadTime: d.unloadTime || d.unload_time,
                            freightCost: d.freightCost ?? d.freight_cost,
                            cargoValue: Number(d.cargo_value ?? d.cargoValue ?? 0) || 0,
                            deliveryDate: d.deliveryDate || d.delivery_date,
                            loadingDate: d.loadingDate || d.loading_date || undefined,
                            platformArrivalTime:
                                d.platformArrivalTime || d.platform_arrival_time || undefined,
                            representativeType: d.representativeType || d.representative_type,
                            lisCode: d.lis_code || d.lisCode,
                            brandType: d.brand_type || d.brandType,
                            brand: d.brand,
                            brand2: d.brand2,
                            products: Array.isArray(d.products)
                                ? d.products
                                : typeof d.products === 'string'
                                  ? (() => {
                                        try {
                                            return JSON.parse(d.products);
                                        } catch {
                                            return [];
                                        }
                                    })()
                                  : [],
                        }));

                    const destinationsFromEvent = Array.isArray((data as any).destinations)
                        ? mapRealtimeDestinations((data as any).destinations)
                        : undefined;

                    const cancelledOrUnassigned =
                        updateType === 'cancelled' ||
                        updateType === 'unassigned' ||
                        (updateType === 'queue_changed' &&
                            isPendingAssignmentStatus(statusFromEvent) &&
                            existing &&
                            Boolean(existing.assignedDriverId || existing.assignedVehicleId) &&
                            !assignmentPatch.assignedDriverId &&
                            !assignmentPatch.assignedVehicleId);

                    if (cancelledOrUnassigned && existing) {
                        const cleared = clearAssignmentFromAnnouncement(existing, {
                            status: statusFromEvent || existing.status,
                            ...(awaitingFromFinalizeError
                                ? {
                                      awaitingBillOfLadingAt:
                                          (data as { awaitingBillOfLadingAt?: string })
                                              .awaitingBillOfLadingAt || new Date().toISOString(),
                                  }
                                : {}),
                        });
                        return prev.map((ann) => (ann.id === announcementId ? cleared : ann));
                    }

                    const updated = applyOptimisticUpdate(prev, announcementId, {
                        status: statusFromEvent,
                        ...assignmentPatch,
                        ...(awaitingFromFinalizeError
                            ? {
                                  awaitingBillOfLadingAt:
                                      (data as { awaitingBillOfLadingAt?: string }).awaitingBillOfLadingAt ||
                                      new Date().toISOString(),
                              }
                            : {}),
                        ...(destinationsFromEvent ? { destinations: destinationsFromEvent } : {}),
                    });
                    return updated.map((ann) =>
                        ann.id === announcementId
                            ? mergeAssignmentDisplayFields(ann, existing || null)
                            : ann
                    );
                });
            }
        },
        onConnect: () => {
            setSseConnected(true);
        },
        onDisconnect: () => {
            setSseConnected(false);
        },
        onError: () => {
            // Silent error handling
        },
        enabled: !!currentUser?.id
    });

    const onUpdateAssignment = async (announcementId: string, assignment: any) => {
        if (isFreightViewOnlyRole(currentUser?.role)) {
            alert('نقش مالی حمل فقط مجاز به مشاهده پیگیری اعلام بار است.');
            return false;
        }
        const bolNumber = String(assignment?.billOfLadingNumber || '').trim();
        if (bolNumber) {
            const allowed = await confirmBillOfLadingNotDuplicate(bolNumber, announcementId);
            if (!allowed) return false;
        }

        // Optimistic Update: فوراً UI را به‌روزرسانی کن
        const originalAnnouncements = [...announcements];
        setAnnouncements(prev => applyOptimisticUpdate(prev, announcementId, {
            status: FreightAnnouncementStatus.Assigned,
            assignmentType: assignment.assignmentType,
            assignedDriverId: assignment.driverId,
            assignedVehicleId: assignment.vehicleId,
            assignedDriverName: assignment.assignedDriverName,
            assignedDriverContact: assignment.assignedDriverContact,
            assignedVehiclePlate: assignment.assignedVehiclePlate,
            helperDriverId: assignment.helperDriverId || undefined,
            helperDriverName: assignment.helperDriverName,
            helperDriverContact: assignment.helperDriverContact,
            helperDriverEmployeeId: assignment.helperDriverEmployeeId,
            totalFreightCost: assignment.totalFreightCost,
            tariffFreightCost: assignment.tariffFreightCost,
            billOfLadingNumber: assignment.billOfLadingNumber,
            carrierName: assignment.carrierName,
            notes: assignment.notes
        }));

        try {
            const token = localStorage.getItem('token');
            const res = await fetch(getApiUrl(`freight-announcements/${announcementId}/assignment`), {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify(assignment),
            });
            
            if (!res.ok) {
                // Rollback optimistic update در صورت خطا
                setAnnouncements(originalAnnouncements);
                const errorData = await res.text();
                console.error('❌ [TransportLive] Assignment failed:', errorData);
                throw new Error(errorData || 'ثبت تخصیص ناموفق بود');
            }
            
            const responseData = await res.json();
            console.log('✅ [TransportLive] Assignment successful:', responseData);

            const fromApi = responseData?.announcement
                ? pickAssignmentFieldsFromApi(responseData.announcement as Record<string, unknown>)
                : {};

            // تثبیت نمایش در state قبل از refresh
            setAnnouncements((prev) =>
                prev.map((ann) => {
                    if (ann.id !== announcementId) return ann;
                    const merged = mergeAssignmentDisplayFields(
                        {
                            ...ann,
                            status: FreightAnnouncementStatus.Assigned,
                            assignmentType: assignment.assignmentType,
                            assignedDriverId: assignment.driverId || ann.assignedDriverId,
                            assignedVehicleId: assignment.vehicleId || ann.assignedVehicleId,
                            assignedDriverName: assignment.assignedDriverName,
                            assignedDriverContact: assignment.assignedDriverContact,
                            assignedVehiclePlate: assignment.assignedVehiclePlate,
                            billOfLadingNumber: assignment.billOfLadingNumber,
                            carrierName: assignment.carrierName,
                            totalFreightCost: assignment.totalFreightCost,
                            notes: assignment.notes,
                            ...fromApi,
                            awaitingBillOfLadingAt:
                                ann.awaitingBillOfLadingAt ??
                                (fromApi as { awaitingBillOfLadingAt?: string }).awaitingBillOfLadingAt,
                        },
                        ann
                    );
                    return merged;
                })
            );
            
            // بعد از تخصیص موفق، داده‌ها را refresh کن تا تغییرات در UI نمایش داده شود
            // این برای اطمینان از نمایش صحیح در جدول و تابلو اعلام بار است
            console.log('🔄 [TransportLive] Refreshing data after assignment...');
            // اگر assignment شخصی است، personal resources را هم refresh کن
            const shouldIncludePersonal = assignment.assignmentType === 'personal' || 
                currentUser?.role === 'Transportation_Personal_Vehicle_User' || 
                currentUser?.role === 'personal_transport_user' ||
                currentUser?.role === 'کاربر ترابری (خودرو شخصی)';
            
            try {
                const { apiCache } = await import('../utils/apiCache');
                apiCache.invalidate(`GET:${getApiUrl('freight-announcements')}`);
                apiCache.invalidate(`GET:${getApiUrl('freight-announcements?openIceCreamLoading=1')}`);
                if (shouldIncludePersonal) {
                    apiCache.invalidate(`GET:${getApiUrl('personal-drivers?page=1&limit=500')}`);
                    apiCache.invalidate(`GET:${getApiUrl('personal-vehicles?page=1&limit=500')}`);
                }
                console.log('🗑️ [onUpdateAssignment] Cache invalidated after assignment');
            } catch (err) {
                console.warn('⚠️ [onUpdateAssignment] Failed to invalidate cache:', err);
            }

            // forceRefresh تا کش قدیمی تخصیص را پاک نکند
            fetchDataRef.current(true, shouldIncludePersonal, true);

            if (assignment.assignmentType === 'company') {
                window.dispatchEvent(new CustomEvent('dispatch-board:update'));
            }
            return true;
        } catch (e) { 
            console.error('❌ [TransportLive] Assignment error:', e);
            // در صورت خطا، rollback انجام شده است
            return false;
        }
    };

    const onFinalize = async (announcementIds: string[], lineTypeOverride?: string) => {
        console.log('🏁 [TransportLive] Finalize Request:', {
            announcementIds,
            count: announcementIds.length,
            activeLine,
            lineTypeOverride,
            timestamp: new Date().toISOString()
        });

        const syncAfterFinalize = async () => {
            try {
                const { apiCache } = await import('../utils/apiCache');
                const transportLiveCacheKeys = [
                    `GET:${getApiUrl('freight-announcements')}`,
                    `GET:${getApiUrl('freight-announcements?openIceCreamLoading=1')}`,
                    `GET:${getApiUrl('vehicles')}`,
                    `GET:${getApiUrl('drivers')}`,
                    `GET:${getApiUrl('personal-drivers?page=1&limit=500')}`,
                    `GET:${getApiUrl('personal-vehicles?page=1&limit=500')}`,
                ];
                for (const cacheKey of transportLiveCacheKeys) {
                    apiCache.invalidate(cacheKey);
                }
            } catch (err) {
                console.warn('⚠️ [TransportLiveContainer] Failed to invalidate cache:', err);
            }
            // silent=true — جدول ناپدید نشود؛ forceRefresh=true — داده تازه از سرور
            await fetchDataRef.current(true, needsPersonalResourcesRef.current, true);
        };

        const moveToPendingTabIfNeeded = (missingIds: string[]) => {
            if (missingIds.length > 0) {
                setActiveLine(PENDING_BILL_OF_LADING_TAB);
            }
        };
        
        if (announcementIds.length === 0) {
            console.warn('⚠️ [TransportLive] No announcements selected for finalize');
            return;
        }
        
        let lineTypeForBackend = lineTypeOverride || '';
        if (!lineTypeForBackend) {
            if (isPendingBillOfLadingTab(activeLine)) {
                console.warn('⚠️ [TransportLive] Finalize on pending tab requires lineTypeOverride');
                return;
            }
            lineTypeForBackend = lineTypeToBackend(activeLine as FreightLineType);
        }
        
        // Optimistic: فقط مواردی که احتمالاً finalize می‌شوند از لیست حذف شوند
        // (شخصی بدون بارنامه تا پاسخ سرور در تب خط می‌ماند)
        const originalAnnouncements = [...announcements];
        const idsForOptimisticRemove = announcementIds.filter((id) => {
            const ann = announcements.find((a) => a.id === id);
            if (!ann) return true;
            if (
                hasDriverAndVehicleAssigned(ann) &&
                isPersonalAssignmentType(ann.assignmentType) &&
                !hasBillOfLadingNumber(ann)
            ) {
                return false;
            }
            return true;
        });
        setAnnouncements((prev) => {
            const filtered = prev.filter((a) => !idsForOptimisticRemove.includes(a.id));
            console.log('🗑️ [TransportLiveContainer] Optimistic: Removing finalized announcements', {
                before: prev.length,
                after: filtered.length,
                removedIds: idsForOptimisticRemove,
                skippedPersonalNoBill: announcementIds.filter((id) => !idsForOptimisticRemove.includes(id)),
            });
            return filtered;
        });
        
        try {
            const token = localStorage.getItem('token');
            const response = await fetch(getApiUrl('freight-announcements/finalize-assignments'), {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({
                    announcementIds,
                    lineType: lineTypeForBackend
                })
            });
            
            // خواندن response body قبل از بررسی status
            let result;
            try {
                result = await response.json();
            } catch (parseError) {
                console.error('❌ [TransportLiveContainer] Failed to parse finalize response:', parseError);
                // Rollback
                setAnnouncements(originalAnnouncements);
                alert('خطا در پردازش پاسخ سرور. لطفاً دوباره تلاش کنید.');
                return;
            }
            
            console.log('✅ [TransportLive] Finalize result:', result);
            
            if (!response.ok) {
                // Rollback در صورت خطا (فقط اگر هیچ کدام finalize نشدند)
                if (!result.partial) {
                    const failedIds = (result.missingBillOfLadingIds || []) as string[];
                    if (failedIds.length > 0) {
                        const nowIso = new Date().toISOString();
                        console.log(
                            '⚠️ [TransportLiveContainer] Finalize blocked: missing bill of lading — move to pending tab',
                            { failedIds }
                        );
                        setAnnouncements(
                            originalAnnouncements.map((a) =>
                                failedIds.includes(a.id)
                                    ? { ...a, awaitingBillOfLadingAt: nowIso }
                                    : a
                            )
                        );
                        try {
                            await syncAfterFinalize();
                        } catch (refreshErr) {
                            console.warn('⚠️ [TransportLiveContainer] Post-finalize refresh failed:', refreshErr);
                        }
                        moveToPendingTabIfNeeded(failedIds);
                        alert(result.message || 'شماره بارنامه برای برخی اعلام بارهای شخصی ثبت نشده است.');
                        return;
                    } else {
                        console.log('❌ [TransportLiveContainer] Finalize failed completely, rolling back optimistic update');
                        setAnnouncements(originalAnnouncements);
                    }
                } else {
                    // اگر برخی finalize شدند، فقط آنهایی که finalize نشدند را برگردان
                    console.log('⚠️ [TransportLiveContainer] Partial finalize - some succeeded, some failed');
                    if (result.missingBillOfLadingIds && result.missingBillOfLadingIds.length > 0) {
                        const failedIds = result.missingBillOfLadingIds as string[];
                        const nowIso = new Date().toISOString();
                        setAnnouncements((prev) => {
                            const restored = originalAnnouncements
                                .filter((a) => failedIds.includes(a.id))
                                .map((a) => ({ ...a, awaitingBillOfLadingAt: nowIso }));
                            const merged = [...prev];
                            for (const r of restored) {
                                if (!merged.some((m) => m.id === r.id)) merged.push(r);
                            }
                            return merged.map((a) =>
                                failedIds.includes(a.id)
                                    ? { ...a, awaitingBillOfLadingAt: a.awaitingBillOfLadingAt || nowIso }
                                    : a
                            );
                        });
                    }
                }
                throw new Error(result.message || 'خطا در اتمام تخصیص');
            }
            
            if (result.missingBillOfLadingIds && result.missingBillOfLadingIds.length > 0) {
                const failedIds = result.missingBillOfLadingIds as string[];
                const nowIso = new Date().toISOString();
                setAnnouncements((prev) =>
                    prev.map((a) =>
                        failedIds.includes(a.id)
                            ? { ...a, awaitingBillOfLadingAt: a.awaitingBillOfLadingAt || nowIso }
                            : a
                    )
                );
            }

            const finalizedIdsFromServer: string[] = Array.isArray(result.finalizedIds)
                ? result.finalizedIds
                : announcementIds;
            const leftoverIdsFromServer: string[] = Array.isArray(result.leftoverIds) ? result.leftoverIds : [];

            setAnnouncements((prev) =>
                prev.filter(
                    (a) =>
                        !finalizedIdsFromServer.includes(a.id) && !leftoverIdsFromServer.includes(a.id)
                )
            );

            const missingIds = (result.missingBillOfLadingIds || []) as string[];

            try {
                await syncAfterFinalize();
            } catch (refreshErr) {
                console.warn('⚠️ [TransportLiveContainer] Post-finalize refresh failed:', refreshErr);
            }
            moveToPendingTabIfNeeded(missingIds);

            // نمایش پیام — بعد از به‌روزرسانی جدول
            if (result.partial) {
                alert(
                    result.message ||
                        `${result.finalizedCount || 0} اعلام بار نهایی شد. ${result.missingBillOfLadingCount || 0} اعلام بار شخصی بدون شماره بارنامه به تب «در انتظار بارنامه» منتقل شد.`
                );
            } else {
                alert(`اتمام تخصیص انجام شد:\n${result.finalizedCount || result.finalized || 0} مورد نهایی شد${result.leftover ? `\n${result.leftover} مورد به بارهای مانده برگشت` : ''}`);
            }
        } catch (error: any) {
            console.error('❌ [TransportLive] Finalize error:', error);
            alert(error.message || 'خطا در اتمام تخصیص');
        }
    };

    const onTransferDestination = async (
        sourceAnnouncementId: string,
        destinationId: string,
        targetAnnouncementId: string,
        newPosition: number,
        options?: { silent?: boolean }
    ): Promise<TransferDestinationResult> => {
        console.log('🔄 [TransportLive] Destination Transfer Request:', {
            sourceAnnouncementId,
            destinationId,
            targetAnnouncementId,
            newPosition,
            timestamp: new Date().toISOString()
        });
        
        try {
            const token = localStorage.getItem('token');
            if (!token) {
                console.error('❌ [TransportLive] No token found');
                alert('لطفا دوباره وارد شوید');
                return { ok: false };
            }
            
            // پیدا کردن source و target announcements برای لاگ
            const sourceAnn = announcements.find(a => a.id === sourceAnnouncementId);
            const targetAnn = announcements.find(a => a.id === targetAnnouncementId);
            const selectedDest = sourceAnn?.destinations.find(d => d.id === destinationId);
            
            console.log('📋 [TransportLive] Transfer details BEFORE:', {
                sourceAnnouncement: sourceAnn ? {
                    id: sourceAnn.id,
                    code: sourceAnn.announcementCode,
                    destinations: sourceAnn.destinations.map((d, idx) => ({
                        position: idx + 1,
                        id: d.id,
                        city: d.city
                    }))
                } : null,
                targetAnnouncement: targetAnn ? {
                    id: targetAnn.id,
                    code: targetAnn.announcementCode,
                    destinations: targetAnn.destinations.map((d, idx) => ({
                        position: idx + 1,
                        id: d.id,
                        city: d.city
                    })),
                    destinationsCount: targetAnn.destinations.length
                } : null,
                selectedDestination: selectedDest,
                requestedPosition: newPosition,
                expectedFinalPosition: newPosition
            });
            
            const res = await fetch(getApiUrl(`freight-announcements/${sourceAnnouncementId}/transfer-destination`), {
                method: 'PUT',
                headers: { 
                    'Content-Type': 'application/json', 
                    'Authorization': `Bearer ${token}` 
                },
                body: JSON.stringify({
                    destinationId,
                    targetAnnouncementId,
                    newPosition
                })
            });
            
            console.log('📡 [TransportLive] Transfer API Response:', {
                status: res.status,
                statusText: res.statusText,
                ok: res.ok
            });
            
            if (!res.ok) {
                const errorText = await res.text();
                console.error('❌ [TransportLive] Transfer API error:', {
                    status: res.status,
                    statusText: res.statusText,
                    errorText
                });
                let message = 'خطا در انتقال مقصد';
                try {
                    message = JSON.parse(errorText || '').message || message;
                } catch {
                    if (errorText) message = errorText;
                }
                if (!options?.silent) {
                    alert(message);
                }
                return { ok: false, status: res.status, message };
            }
            
            const result = await res.json();
            console.log('✅ [TransportLive] Transfer API response:', result);

            if (result.alreadyOnTarget) {
                void fetchData(true, needsPersonalResourcesRef.current, true);
                if (!options?.silent) {
                    alert(result.message || 'مقصد از قبل روی اعلام‌بار هدف بود.');
                }
                return { ok: true, announcements: announcementsRef.current };
            }

            const effectiveSourceId = result.sourceAnnouncementId || sourceAnnouncementId;
            const nextAnnouncements = applyDestinationTransferToAnnouncements(
                announcementsRef.current,
                effectiveSourceId,
                destinationId,
                targetAnnouncementId,
                newPosition,
                Boolean(result.sourceAnnouncementDeleted)
            );
            announcementsRef.current = nextAnnouncements;
            setAnnouncements(nextAnnouncements);

            // حتی در حالت silent هم لیست زنده را از سرور همگام کن
            void fetchData(true, needsPersonalResourcesRef.current, true);
            if (!options?.silent) {
                alert(result.message || 'انتقال مقصد با موفقیت انجام شد.');
            }
            return { ok: true, announcements: nextAnnouncements };
        } catch (error: any) {
            console.error('❌ [TransportLive] Transfer destination error:', error);
            let message = 'خطا در انتقال مقصد';
            try {
                message = JSON.parse(error?.message || '').message || message;
            } catch {
                if (error?.message) message = error.message;
            }
            if (!options?.silent) {
                alert(message);
            }
            return { ok: false, message };
        }
    };

    const onReturnToCreator = async (announcementId: string, reason: string): Promise<boolean> => {
        try {
            const token = localStorage.getItem('token');
            if (!token) {
                alert('لطفا دوباره وارد شوید');
                return false;
            }
            const res = await fetch(getApiUrl(`freight-announcements/${announcementId}/return-to-creator`), {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ reason }),
            });
            if (!res.ok) {
                const errorText = await res.text();
                let message = 'خطا در برگشت اعلام بار';
                try {
                    message = JSON.parse(errorText).message || message;
                } catch {
                    if (errorText) message = errorText;
                }
                alert(message);
                return false;
            }
            setAnnouncements((prev) => prev.filter((a) => a.id !== announcementId));
            return true;
        } catch (error: any) {
            console.error('❌ [TransportLive] Return to creator error:', error);
            alert(error?.message || 'خطا در برگشت اعلام بار به اعلام‌کننده');
            return false;
        }
    };

    /** برگشت فقط یک مقصد — در صورت چندمقصدی، بقیه در صف می‌مانند */
    const onReturnDestinationToCreator = async (
        sourceAnnouncementId: string,
        destinationId: string,
        reason: string
    ): Promise<{
        ok: boolean;
        mode?: 'whole' | 'split';
        sourceAnnouncementId?: string;
        returnedAnnouncementId?: string;
        destinationId?: string;
    }> => {
        try {
            const token = localStorage.getItem('token');
            if (!token) {
                alert('لطفا دوباره وارد شوید');
                return { ok: false };
            }
            const res = await fetch(
                getApiUrl(`freight-announcements/${sourceAnnouncementId}/return-destination-to-creator`),
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${token}`,
                    },
                    body: JSON.stringify({ destinationId, reason }),
                }
            );
            if (!res.ok) {
                const errorText = await res.text();
                let message = 'خطا در برگشت مقصد';
                try {
                    message = JSON.parse(errorText).message || message;
                } catch {
                    if (errorText) message = errorText;
                }
                alert(message);
                return { ok: false };
            }
            const result = await res.json();
            const effectiveSourceId = result.sourceAnnouncementId || sourceAnnouncementId;
            const returnedId = result.returnedAnnouncementId || effectiveSourceId;

            if (result.mode === 'whole' || returnedId === effectiveSourceId) {
                const next = announcementsRef.current.filter((a) => a.id !== effectiveSourceId);
                announcementsRef.current = next;
                setAnnouncements(next);
            } else {
                const next = announcementsRef.current
                    .map((a) => {
                        if (a.id !== effectiveSourceId) return a;
                        const remaining = (a.destinations || []).filter((d) => d.id !== destinationId);
                        const remainingCargo = remaining.reduce(
                            (sum, d) => sum + (Number(d.cargoValue) || 0),
                            0
                        );
                        return {
                            ...a,
                            destinations: remaining,
                            cargoValue:
                                remainingCargo > 0
                                    ? remainingCargo
                                    : Math.max(0, Number(a.cargoValue || 0)),
                        };
                    })
                    .filter((a) => (a.destinations || []).length > 0);
                announcementsRef.current = next;
                setAnnouncements(next);
            }

            return {
                ok: true,
                mode: result.mode,
                sourceAnnouncementId: effectiveSourceId,
                returnedAnnouncementId: returnedId,
                destinationId,
            };
        } catch (error: any) {
            console.error('❌ [TransportLive] Return destination error:', error);
            alert(error?.message || 'خطا در برگشت مقصد به اعلام‌کننده');
            return { ok: false };
        }
    };

    const onSplitDestinationToNew = async (
        sourceAnnouncementId: string,
        destinationId: string,
        options?: { vehicleType?: string; silent?: boolean }
    ): Promise<SplitDestinationResult> => {
        try {
            const token = localStorage.getItem('token');
            if (!token) {
                alert('لطفا دوباره وارد شوید');
                return { ok: false };
            }

            const res = await fetch(
                getApiUrl(`freight-announcements/${sourceAnnouncementId}/split-destination-to-new`),
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${token}`,
                    },
                    body: JSON.stringify({
                        destinationId,
                        vehicleType: options?.vehicleType,
                    }),
                }
            );

            if (!res.ok) {
                const errorText = await res.text();
                throw new Error(errorText || 'خطا در جداسازی مقصد');
            }

            const result = await res.json();
            const effectiveSourceId = result.sourceAnnouncementId || sourceAnnouncementId;
            const nextAnnouncements = applySplitDestinationToAnnouncements(
                announcementsRef.current,
                effectiveSourceId,
                destinationId,
                result.newAnnouncementId,
                result.newAnnouncementCode,
                {
                    vehicleType: result.vehicleType,
                    status: result.status,
                    notes: result.notes,
                    sourceNotes: result.sourceNotes,
                }
            );
            announcementsRef.current = nextAnnouncements;
            setAnnouncements(nextAnnouncements);

            if (!options?.silent) {
                void fetchData(true, needsPersonalResourcesRef.current, true);
                alert(result.message || 'مقصد به ردیف جدید منتقل شد.');
            }

            return {
                ok: true,
                announcements: nextAnnouncements,
                newAnnouncementId: result.newAnnouncementId,
                newAnnouncementCode: result.newAnnouncementCode,
            };
        } catch (error: any) {
            console.error('❌ [TransportLive] Split destination error:', error);
            let message = 'خطا در جداسازی مقصد به ردیف جدید';
            try {
                message = JSON.parse(error?.message || '').message || message;
            } catch {
                if (error?.message) message = error.message;
            }
            alert(message);
            return { ok: false };
        }
    };

    const onForward = async (announcementId: string | string[]) => {
        if (isFreightViewOnlyRole(currentUser?.role)) {
            alert('نقش مالی حمل فقط مجاز به مشاهده پیگیری اعلام بار است.');
            return;
        }
        const ids = Array.isArray(announcementId) ? announcementId : [announcementId];
        try {
            const token = localStorage.getItem('token');
            let successCount = 0;
            let lastError: string | null = null;

            for (const id of ids) {
                const current = announcements.find(a => a.id === id);
                if (!current) {
                    console.warn('⚠️ [TransportLive] Announcement not found:', id);
                    continue;
                }

                const nextQueue = current.assignmentType === 'company' ? 'personal' : 'company';
                const res = await fetch(getApiUrl(`freight-announcements/${id}/assignment-queue`), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                    body: JSON.stringify({ nextQueue })
                });

                if (!res.ok) {
                    const errorText = await res.text();
                    lastError = errorText || 'خطا در ارجاع';
                    console.error('❌ [TransportLive] Forward API error:', id, errorText);
                    continue;
                }
                successCount += 1;
            }

            if (successCount === 0) {
                throw new Error(lastError || 'خطا در ارجاع');
            }

            if (successCount < ids.length) {
                alert(`${successCount.toLocaleString('fa-IR')} مورد ارجاع شد؛ ${(ids.length - successCount).toLocaleString('fa-IR')} مورد ناموفق بود.`);
            }

            await fetchData(false, needsPersonalResources, true);
        } catch (err) {
            console.error('❌ [TransportLive] Forward failed:', err);
            alert(err instanceof Error ? err.message : 'خطا در ارجاع');
        }
    };

    const onReferToCarrier = async (
        announcementId: string,
        carrierId: string,
        totalFreightCost: number,
        destinationFreightCosts?: { destinationId: string; freightCost: number }[]
    ) => {
        try {
            const token = localStorage.getItem('token');
            const res = await fetch(getApiUrl(`freight-announcements/${announcementId}/carrier-refer`), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ carrierId, totalFreightCost, destinationFreightCosts }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.message || 'خطا در ارجاع به باربری');
            const carrierName =
                carriers.find((c) => c.id === carrierId)?.name || data.carrierName || undefined;
            const destCostMap = new Map(
                (destinationFreightCosts || []).map((d) => [String(d.destinationId), d.freightCost])
            );
            setAnnouncements((prev) =>
                prev.map((ann) =>
                    ann.id === announcementId
                        ? {
                              ...ann,
                              handoffStatus: 'with_carrier' as const,
                              handoffCarrierId: carrierId,
                              handoffCarrierName: carrierName,
                              totalFreightCost,
                              freightCostLockedAt: new Date().toISOString(),
                              carrierName: carrierName ?? ann.carrierName,
                              destinations: (ann.destinations || []).map((dest) => ({
                                  ...dest,
                                  freightCost: destCostMap.has(String(dest.id))
                                      ? destCostMap.get(String(dest.id))
                                      : dest.freightCost,
                              })),
                          }
                        : ann
                )
            );
            await fetchData(true, needsPersonalResourcesRef.current, true);
            return { ok: true, message: data.message };
        } catch (e: any) {
            return { ok: false, message: e?.message || 'خطا در ارجاع به باربری' };
        }
    };

    const onReferToCarrierBulk = async (
        carrierId: string,
        items: {
            announcementId: string;
            totalFreightCost: number;
            destinationFreightCosts?: { destinationId: string; freightCost: number }[];
        }[]
    ) => {
        let successCount = 0;
        let lastError: string | null = null;
        for (const item of items) {
            const result = await onReferToCarrier(
                item.announcementId,
                carrierId,
                item.totalFreightCost,
                item.destinationFreightCosts
            );
            if (result?.ok) successCount += 1;
            else lastError = result?.message || 'خطا';
        }
        if (successCount === 0) {
            alert(lastError || 'خطا در ارجاع گروهی به باربری');
            return;
        }
        if (successCount < items.length) {
            alert(
                `${successCount.toLocaleString('fa-IR')} مورد ارجاع شد؛ ${(items.length - successCount).toLocaleString('fa-IR')} مورد ناموفق بود.`
            );
        } else {
            alert(`${successCount.toLocaleString('fa-IR')} بار با موفقیت به باربری ارجاع شد.`);
        }
        await fetchData(true, needsPersonalResourcesRef.current, true);
    };

    const onCancelCarrierRefer = async (announcementId: string, options?: { skipConfirm?: boolean }) => {
        if (!options?.skipConfirm && !window.confirm('ارجاع به باربری لغو شود؟')) return;
        try {
            const token = localStorage.getItem('token');
            const res = await fetch(getApiUrl(`freight-announcements/${announcementId}/carrier-cancel-refer`), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.message || 'خطا');
            setAnnouncements((prev) =>
                prev.map((ann) =>
                    ann.id === announcementId
                        ? {
                              ...ann,
                              handoffStatus: null,
                              handoffCarrierId: undefined,
                              handoffCarrierName: undefined,
                              freightCostLockedAt: undefined,
                              carrierName: undefined,
                              totalFreightCost: undefined,
                          }
                        : ann
                )
            );
            await fetchData(true, needsPersonalResourcesRef.current, true);
        } catch (e: any) {
            alert(e?.message || 'خطا در لغو ارجاع');
            throw e;
        }
    };

    const onCarrierReturn = async (announcementId: string, reason?: string) => {
        try {
            const token = localStorage.getItem('token');
            const res = await fetch(getApiUrl(`freight-announcements/${announcementId}/carrier-return`), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ reason: reason || '' }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.message || 'خطا در برگشت');
            alert(data.message || 'بار به ترابری شخصی برگشت.');
            await fetchData(true, true, true);
        } catch (e: any) {
            alert(e?.message || 'خطا در برگشت');
        }
    };

    const onCarrierComplete = async (announcementId: string, skipConfirm = false) => {
        if (!skipConfirm && !window.confirm('اتمام واگذاری و برگشت بار به ترابری شخصی؟')) return false;
        try {
            const token = localStorage.getItem('token');
            const res = await fetch(getApiUrl(`freight-announcements/${announcementId}/carrier-complete`), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.message || 'خطا در اتمام');
            return { ok: true, message: data.message };
        } catch (e: any) {
            return { ok: false, message: e?.message || 'خطا در اتمام واگذاری' };
        }
    };

    const onCarrierCompleteHandler = async (announcementId: string) => {
        const result = await onCarrierComplete(announcementId, false);
        if (result?.ok) {
            alert(result.message || 'واگذاری اتمام یافت.');
            await fetchData(true, true, true);
        } else if (result) {
            alert(result.message || 'خطا در اتمام واگذاری');
        }
    };

    const onCarrierCompleteBulk = async (announcementIds: string[]) => {
        let successCount = 0;
        let lastError: string | null = null;
        for (const id of announcementIds) {
            const result = await onCarrierComplete(id, true);
            if (result?.ok) successCount += 1;
            else lastError = result?.message || 'خطا';
        }
        if (successCount === 0) {
            alert(lastError || 'خطا در اتمام گروهی');
            return;
        }
        if (successCount < announcementIds.length) {
            alert(
                `${successCount.toLocaleString('fa-IR')} مورد اتمام شد؛ ${(announcementIds.length - successCount).toLocaleString('fa-IR')} مورد ناموفق بود.`
            );
        } else {
            alert(`${successCount.toLocaleString('fa-IR')} بار با موفقیت اتمام یافت و به ترابری شخصی برگشت.`);
        }
        await fetchData(true, true, true);
    };

    const onCancel = async (announcementId: string) => {
        if (isFreightViewOnlyRole(currentUser?.role)) {
            alert('نقش مالی حمل فقط مجاز به مشاهده پیگیری اعلام بار است.');
            return;
        }
        const ann = announcements.find((a) => a.id === announcementId);
        const code = ann?.announcementCode || announcementId;
        if (
            !window.confirm(
                `آیا از لغو تخصیص اعلام بار «${code}» مطمئن هستید؟\nراننده، خودرو و کرایه پاک می‌شود و بار به صف تخصیص برمی‌گردد.`
            )
        ) {
            return;
        }

        const originalAnnouncements = [...announcements];
        const optimisticStatus =
            ann?.assignmentType === 'personal' ||
            ann?.status === FreightAnnouncementStatus.PendingPersonalAssignment
                ? FreightAnnouncementStatus.PendingPersonalAssignment
                : FreightAnnouncementStatus.PendingCompanyAssignment;

        setAnnouncements((prev) =>
            prev.map((row) =>
                row.id === announcementId
                    ? clearAssignmentFromAnnouncement(row, { status: optimisticStatus })
                    : row
            )
        );

        try {
            const token = localStorage.getItem('token');
            const res = await fetch(getApiUrl(`freight-announcements/${encodeURIComponent(announcementId)}/cancel`), {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                }
            });
            let payload: { message?: string; newStatus?: string } = {};
            try {
                payload = await res.json();
            } catch {
                payload = {};
            }
            if (!res.ok) {
                setAnnouncements(originalAnnouncements);
                throw new Error(payload.message || 'خطا در لغو تخصیص');
            }

            const resolvedStatus =
                payload.newStatus === 'PendingPersonalAssignment'
                    ? FreightAnnouncementStatus.PendingPersonalAssignment
                    : payload.newStatus === 'PendingCompanyAssignment'
                      ? FreightAnnouncementStatus.PendingCompanyAssignment
                      : optimisticStatus;

            setAnnouncements((prev) =>
                prev.map((row) =>
                    row.id === announcementId
                        ? clearAssignmentFromAnnouncement(row, { status: resolvedStatus })
                        : row
                )
            );

            try {
                const { apiCache } = await import('../utils/apiCache');
                apiCache.invalidate(`GET:${getApiUrl('freight-announcements')}`);
                apiCache.invalidate(`GET:${getApiUrl('freight-announcements?openIceCreamLoading=1')}`);
            } catch {
                /* ignore */
            }

            alert(payload.message || 'تخصیص با موفقیت لغو شد.');
            window.dispatchEvent(new CustomEvent('dispatch-board:update'));
            await fetchData(true);
        } catch (e: any) {
            setAnnouncements(originalAnnouncements);
            console.error('❌ [TransportLive] Cancel error:', e);
            alert(e?.message || 'خطا در لغو تخصیص');
        }
    };

    const onChangeVehicleType = async (announcementId: string, vehicleType: string): Promise<boolean> => {
        if (isFreightViewOnlyRole(currentUser?.role)) {
            alert('نقش مشاهده‌گر مجاز به تغییر نوع خودرو نیست.');
            return false;
        }
        console.log('🔄 [TransportLive] Change Vehicle Type Request:', {
            announcementId,
            vehicleType,
            timestamp: new Date().toISOString()
        });
        
        try {
            const token = localStorage.getItem('token');
            if (!token) {
                console.error('❌ [TransportLive] No token found');
                alert('لطفا دوباره وارد شوید');
                return false;
            }
            
            const res = await fetch(getApiUrl(`freight-announcements/${announcementId}/vehicle-type`), {
                method: 'PUT',
                headers: { 
                    'Content-Type': 'application/json', 
                    'Authorization': `Bearer ${token}` 
                },
                body: JSON.stringify({ vehicleType })
            });
            
            console.log('📡 [TransportLive] Change Vehicle Type API Response:', {
                status: res.status,
                statusText: res.statusText,
                ok: res.ok
            });
            
            if (!res.ok) {
                const errorText = await res.text();
                console.error('❌ [TransportLive] Change Vehicle Type API error:', {
                    status: res.status,
                    statusText: res.statusText,
                    errorText
                });
                throw new Error(errorText || 'خطا در تغییر نوع خودرو');
            }
            
            await res.json();

            setAnnouncements(prev =>
                prev.map(ann => (ann.id === announcementId ? { ...ann, vehicleType } : ann))
            );

            void fetchData(true, needsPersonalResourcesRef.current, true);
            return true;
        } catch (error: any) {
            console.error('❌ [TransportLive] Change vehicle type error:', error);
            alert(error?.message || 'خطا در تغییر نوع خودرو');
            return false;
        }
    };

    const onChangeRequest = async (announcementId: string, body: { type: 'change' | 'split' | 'merge', targetQueue?: 'company' | 'personal', description?: string, payload?: any }) => {
        // فوراً از کارتابل ترابری بردار؛ منتظر SSE/کش نمان
        const previous = announcementsRef.current;
        setAnnouncements((prev) => prev.filter((a) => a.id !== announcementId));
        announcementsRef.current = previous.filter((a) => a.id !== announcementId);

        try {
            const token = localStorage.getItem('token');
            const res = await fetch(getApiUrl(`freight-announcements/${encodeURIComponent(announcementId)}/change-request`), {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify(body || {})
            });
            if (!res.ok) {
                const text = await res.text();
                console.error('❌ [TransportLive] ChangeRequest API error:', text);
                // برگرداندن به لیست در صورت خطا
                setAnnouncements(previous);
                announcementsRef.current = previous;
                throw new Error(JSON.parse(text)?.message || 'خطا در ثبت درخواست تغییر');
            }
            // بدون کش؛ تا وضعیت ChangeRequested از سرور همگام شود
            await fetchData(true, needsPersonalResourcesRef.current, true);
        } catch (e: any) {
            console.error('❌ [TransportLive] Change request error:', e);
            alert(e?.message || 'خطا در ثبت درخواست تغییر');
        }
    };

    // همه hooks باید قبل از early returns باشند
    const [historyDialog, setHistoryDialog] = React.useState<{ isOpen: boolean; announcementId: string; announcementCode: string } | null>(null);

    // Callback برای لود کردن personal resources وقتی که dialog assignment باز می‌شود
    const onOpenAssignmentDialog = useCallback((announcement: FreightAnnouncement) => {
        // اگر assignmentType === 'personal' است، personal resources را لود کن
        if (announcement.assignmentType === 'personal' || announcement.assignmentType === 'شخصی' || 
            announcement.status === FreightAnnouncementStatus.PendingPersonalAssignment) {
            if (personalDrivers.length === 0 || personalVehicles.length === 0) {
                console.log('🔄 [TransportLive] Loading personal resources for assignment dialog...');
                fetchDataRef.current(true, true); // استفاده از ref
            }
        }
    }, [personalDrivers.length, personalVehicles.length]);

    const onOpenHistory = useCallback((announcementId: string, announcementCode: string) => {
        setHistoryDialog({ isOpen: true, announcementId, announcementCode });
    }, []);

    const onCloseHistory = useCallback(() => {
        setHistoryDialog(null);
    }, []);

    useEffect(() => {
        if (currentUser.role !== UserRole.Transportation_Personal_Vehicle_User) return;
        const loadCarriers = async () => {
            try {
                const token = localStorage.getItem('token');
                const res = await fetch(getApiUrl('carriers?line=Ambient&activeOnly=true'), {
                    headers: { Authorization: `Bearer ${token}` },
                });
                if (res.ok) {
                    const data = await res.json();
                    setCarriers(data.carriers || []);
                }
            } catch {
                /* ignore */
            }
        };
        loadCarriers();
    }, [currentUser.role]);

    // Early returns بعد از همه hooks
    if (loading && !hasLoadedOnce) return <div className="text-center p-8">در حال بارگذاری...</div>;
    if (error && !hasLoadedOnce) return <div className="text-center p-8 text-red-500">{error}</div>;

    return (
        <>
            {isInspectionRole(currentUser.role) && (
                <div className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-4">
                    نقش بازرسی — پیگیری اعلام بار فقط مشاهده است؛ مدیریت منابع GPS از منوی «منابع GPS».
                </div>
            )}
            {refreshing && (
                <div className="fixed inset-x-0 top-0 z-50 flex justify-center pointer-events-none">
                    <div className="mt-2 px-4 py-2 rounded-lg bg-sky-700 text-white text-sm shadow-lg">
                        در حال به‌روزرسانی...
                    </div>
                </div>
            )}
            <TransportLive
                announcements={announcements}
                iceCreamOpenLoadingAnnouncements={iceCreamOpenLoadingAnnouncements}
                vehicles={vehicles}
                drivers={drivers}
                personalDrivers={personalDrivers}
                personalVehicles={personalVehicles}
                onUpdateAssignment={onUpdateAssignment}
                onFinalize={onFinalize}
                onTransferDestination={onTransferDestination}
                onSplitDestinationToNew={onSplitDestinationToNew}
                onReturnToCreator={onReturnToCreator}
                onReturnDestinationToCreator={onReturnDestinationToCreator}
                onForward={onForward}
                onReferToCarrier={onReferToCarrier}
                onReferToCarrierBulk={onReferToCarrierBulk}
                onCancelCarrierRefer={onCancelCarrierRefer}
                onCarrierReturn={onCarrierReturn}
                onCarrierComplete={onCarrierCompleteHandler}
                onCarrierCompleteBulk={onCarrierCompleteBulk}
                carriers={carriers}
                onCancel={onCancel}
                onChangeRequest={onChangeRequest}
                onChangeVehicleType={onChangeVehicleType}
                onOpenHistory={onOpenHistory}
                onOpenAssignmentDialog={onOpenAssignmentDialog}
                onRefresh={() => fetchData(true, needsPersonalResources, true)}
                currentUser={currentUser}
                activeLine={activeLine}
                setActiveLine={setActiveLine}
                pendingSubLine={pendingSubLine}
                setPendingSubLine={handlePendingSubLineChange}
                pendingDayOffset={pendingDayOffset}
                setPendingDayOffset={setPendingDayOffset}
                finalizePermissions={finalizePermissions}
                intakeLocks={intakeLocks}
                intakeLockBusy={intakeLockBusy}
                onToggleIntakeLock={onToggleIntakeLock}
            />
            {historyDialog && (
                <FreightHistoryDialog
                    isOpen={historyDialog.isOpen}
                    onClose={onCloseHistory}
                    announcementId={historyDialog.announcementId}
                    announcementCode={historyDialog.announcementCode}
                />
            )}
        </>
    );
};

export default TransportLiveContainer;


