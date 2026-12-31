// This is a new file: components/TransportLive.tsx
import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { FreightAnnouncement, Vehicle, Driver, FreightAnnouncementStatus, FreightLineType, Destination, UserRole, User, View, PersonalDriver, PersonalVehicle } from '../types';
import { formatJalaliDateTime, formatJalali, formatPlateNumber, compareByCreatedAtDesc } from '../utils/jalali';
import IranianPlateInput, {
    DEFAULT_PLATE_LETTER,
    formatIranianPlateString,
    parseIranianPlateString,
    type IranianPlateParts,
} from './IranianPlateInput';
import {
    getDestinationCitiesLabel,
    getAnnouncementCreatorLabel,
    getAnnouncementRepDisplayLabel,
    getAssignedDriverDisplayName,
    getHelperDriverDisplayName,
    getAssignedDriverContact,
    getAssignedVehiclePlate,
    formatCompanyVehiclePlate,
    checkVehicleMatchesAnnouncement,
    getVehicleOperationalType,
    PENDING_BILL_OF_LADING_TAB,
    TransportLiveTab,
    isPendingBillOfLadingTab,
    isPendingBillOfLading,
    hasBillOfLadingNumber,
    matchesFreightLine,
    lineTypeFromAnnouncement,
    isDairyAmbientPersonalIsolatedAssignment,
    isDairyOrAmbientLineType,
    hasRealPersonalDriverAssignment,
    hasDriverAndVehicleAssigned,
    getCarrierName,
    getPendingBillAgeDays,
    isWithCarrierHandoff,
    isReturnedFromCarrier,
    isCarrierDoneHandoff,
    buildFreightReferSummary,
    DAIRY_AMBIENT_PLACEHOLDER_MOBILE,
    DAIRY_AMBIENT_PLACEHOLDER_PLATE,
    parseNumericField,
    sanitizeNumericInputString,
    formatNumericInputDisplay,
    formatTonnageKg,
    formatTotalTonnageFromDestinations,
    sumDestinationTonnageKg,
    formatPersianGroupedNumber,
    formatRepresentativeType,
    localizeExcelValue,
    formatCompactDestinationsForExcel,
    formatDairyCompactDestinationsText,
    formatDairyDestinationFreightCostsText,
    insertDairyCompactFreightExcelColumn,
    DAIRY_DEST_FREIGHT_EXCEL_HEADER,
    FULL_DESTINATION_ORDINALS,
    fullDestinationSlotCount,
    appendWarehouseLoadingExcelHeaders,
    isWarehouseLoadingExcelHeader,
    warehouseLoadingExcelValues,
    iceCreamWarehouseLoadingExcelValues,
    formatAssignmentDestinationFreightCaption,
    formatDestinationRepCompactSegment,
    resolveDestinationRepTypeLabel,
    formatDestinationBrandLabel,
    formatDestinationProductsLabel,
    formatAnnouncementDestinationProductsLabel,
    formatTonnageKgFromRaw,
    sortByIceCreamDisplayOrder,
    isFreightDestinationDetailHeader,
    buildTariffFreightColumns,
    canPersonalCancelCarrierRefer,
    isPersonalTransportViewerRole,
    ANNOUNCEMENT_WEEK_DAYS,
    ANNOUNCEMENT_WEEK_DAY_UNASSIGNED,
    getAnnouncementWeekDay,
    dairyWeekDayTabLabel,
    type DairyWeekDayTab,
} from '../utils/freightDisplay';
import {
    shouldShowVehicleCodeColumn,
    getAssignedVehicleCode,
    isTransportRole,
    canTransportForward,
    isAssignedToOtherTransport as checkIsAssignedToOtherTransport,
    applyTransportLiveDisplayOrder,
    type IceCreamTransportViewMode,
    isReannouncement,
    isIceCreamOpenLoadingRow,
} from '../utils/transportLiveViewUtils';
import {
    applyTransportLiveFilters,
    applyTransportLiveSort,
    countActiveFilters,
    loadTransportLiveFilterPrefs,
    saveTransportLiveFilterPrefs,
    transportLiveFilterStorageKey,
    loadTransportLiveHiddenColumns,
    saveTransportLiveHiddenColumns,
    transportLiveColumnStorageKey,
    type ColumnFiltersState,
    type SortDirection,
} from '../utils/transportLiveFilters';
import { isShahrLabaniatOrigin } from '../utils/transportLiveSummary';
import {
    displayLoadingStatus,
    isDoubleIceCreamLoading,
    isIceCreamAnnouncement,
    parseOriginPlaces,
    warehouseMatchesPlace,
} from '../utils/warehouseLoadingPlaces';
import { getApiUrl } from '../utils/apiConfig';
import {
    buildExcelFileName,
    DAIRY_FULL_EXCEL_STYLE,
    downloadStyledExcel,
    type ExcelCellValue,
} from '../utils/excelExport';
import { TruckIcon } from './icons/CarIcon';
import { SwitchHorizontalIcon } from './icons/SwitchHorizontalIcon';
import { CheckCircleIcon } from './icons/CheckCircleIcon';
import { PencilIcon } from './icons/PencilIcon';
import { HistoryIcon } from './icons/HistoryIcon';
import { BookOpenIcon } from './icons/BookOpenIcon';
import {
    buildCompanyBaleReportRows,
    selectCompanyBaleReportAnnouncements,
} from '../utils/baleCompanyReport';
import { isDairyAnnouncementForArrangement } from '../utils/dairyRouteArrangement';
import { isFreightViewOnlyRole, isInspectionRole } from '../utils/roleAccess';

/** دیالوگ‌ها و Excel فقط هنگام نیاز لود شوند تا ورود اول سبک‌تر شود */
const DestinationTransferDialog = React.lazy(() => import('./DestinationTransferDialog'));
const WorkflowRules = React.lazy(() => import('./WorkflowRules'));
const BaleReportDialog = React.lazy(() => import('./BaleReportDialog'));
const DairyRouteArrangementDialog = React.lazy(() => import('./DairyRouteArrangementDialog'));
const TransportLiveSummaryDialog = React.lazy(() => import('./TransportLiveSummaryDialog'));
const WarehouseLisCodeDialog = React.lazy(() => import('./WarehouseLisCodeDialog'));
const WarehouseIceCreamRemittanceDialog = React.lazy(() => import('./WarehouseIceCreamRemittanceDialog'));
const RemittanceReceiverManageDialog = React.lazy(() => import('./RemittanceReceiverManageDialog'));

const ReannounceBadge: React.FC = () => (
    <span
        className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-orange-200 text-orange-900 leading-tight text-center"
        title="کارمند برنامه‌ریزی این بار را پس از «بار مانده» مجدداً برای تایید مدیر ارسال کرده"
    >
        اعلام مجدد
    </span>
);

const withReannounceBadge = (ann: FreightAnnouncement, content: React.ReactNode) => (
    <div className="flex flex-col items-center gap-0.5">
        {isReannouncement(ann) && <ReannounceBadge />}
        {content}
    </div>
);

const renderDairyCompactText = (content: React.ReactNode) => (
    <span className="dairy-compact-cell block w-full text-[10px] sm:text-xs leading-snug text-center">{content}</span>
);

const renderDairyAmbientDestinationChips = (ann: FreightAnnouncement) =>
    ann.destinations.map((d, idx) => {
        const destRepType = resolveDestinationRepTypeLabel(ann, d);
        const tonnage = d.tonnage ? formatTonnageKgFromRaw(d.tonnage) : '';
        const destLoading = String((d as Destination).loadingDate || '').trim();
        const loadingDateLabel = destLoading
            ? destLoading.includes('/')
                ? destLoading
                : formatJalali(destLoading as any)
            : ann.loadingDate
              ? formatJalali(ann.loadingDate)
              : '';
        const loadingTimeLabel = String(
            (d as Destination).platformArrivalTime || ann.platformArrivalTime || ''
        ).trim();
        const unloadTime = d.unloadTime;
        return (
            <span key={d.id || idx} className="inline-block">
                {destRepType ? `(${destRepType}) ` : ''}
                <span className="font-bold text-blue-700">{d.city}</span>
                {tonnage ? ` (${tonnage})` : ''}
                {loadingDateLabel && (
                    <span className="text-green-600 mr-1">
                        📅{loadingDateLabel}
                        {loadingTimeLabel ? ` (ساعت ${loadingTimeLabel})` : ''}
                    </span>
                )}
                {unloadTime && <span className="text-orange-600 mr-1">🕐{unloadTime}</span>}
                {Number(d.freightCost) > 0 && (
                    <span className="text-violet-700 mr-1">
                        کرایه {Number(d.freightCost).toLocaleString('fa-IR')}
                    </span>
                )}
                {idx < ann.destinations.length - 1 && '، '}
            </span>
        );
    });

/** ستون مقاصد فشرده پاستوریزه — شامل تاریخ/ساعت بارگیری هر مقصد */
const DAIRY_DESTINATIONS_HEADER = 'مقاصد و تایم بارگیری';

/** رنگ ردیف مطابق کارتابل انباردار: تمام‌شده / در حال بارگیری / شروع‌نشده */
function warehouseLoadingRowStyle(loadingStatus?: string | null): { className: string; sticky: string } {
    if (loadingStatus === 'completed') {
        return { className: 'bg-slate-300 hover:bg-slate-400', sticky: '#cbd5e1' };
    }
    if (loadingStatus === 'in_progress') {
        return { className: 'bg-yellow-200 hover:bg-yellow-300', sticky: '#fef08a' };
    }
    return { className: 'bg-white hover:bg-slate-50', sticky: '#ffffff' };
}

const isDairyDestinationsColumn = (header: string) =>
    header === DAIRY_DESTINATIONS_HEADER || header === 'مقاصد';

const DAIRY_COMPACT_COLUMN_CLASSES: Record<string, string> = {
    ردیف: 'col-row',
    'کارمند اعلام‌کننده': 'col-creator',
    'نوع خودرو': 'col-vehicle-type',
    'مبدا بارگیری': 'col-origin',
    'کل تناژ (کیلوگرم)': 'col-tonnage',
    [DAIRY_DESTINATIONS_HEADER]: 'col-destinations',
    مقاصد: 'col-destinations',
    'ارزش بار (ریال)': 'col-cargo-value',
    'تاریخ تحویل': 'col-platform-time',
    'تاریخ اعلام بار': 'col-created-at',
};

const renderDairyDeliveryDatesCell = (ann: FreightAnnouncement) => {
    const dates = (ann.destinations || [])
        .map((d) => String(d.deliveryDate || '').trim())
        .filter(Boolean);
    const unique = Array.from(new Set(dates));
    if (unique.length === 0) return <span>-</span>;
    return (
        <div className="flex flex-col items-center gap-0.5 leading-tight">
            {unique.map((date) => (
                <span key={date} className="text-green-700 font-medium">{date}</span>
            ))}
        </div>
    );
};

const renderDairyCompactDestinations = (ann: FreightAnnouncement) => {
    if (!ann.destinations?.length) return <span>-</span>;
    const annLoadingFallback = ann.loadingDate ? formatJalali(ann.loadingDate) : '';
    return (
        <div className="dest-compact-list text-[11px] sm:text-xs leading-normal text-right w-full min-w-0">
            {ann.destinations.map((d, idx) => {
                // تاریخ بارگیری و ساعت حضور از بلوک مقصد؛ با جابجایی عوض نمی‌شود
                const destLoading = String((d as Destination).loadingDate || '').trim();
                const loadingDateLabel = destLoading
                    ? destLoading.includes('/')
                        ? destLoading
                        : formatJalali(destLoading as any)
                    : annLoadingFallback;
                const loadingTimeLabel = String(
                    (d as Destination).platformArrivalTime || ann.platformArrivalTime || ''
                ).trim();
                const loadingPart = [loadingDateLabel, loadingTimeLabel ? `(ساعت ${loadingTimeLabel})` : '']
                    .filter(Boolean)
                    .join(' ');
                return (
                    <div key={d.id || idx} className="dest-compact-line">
                        <span className="dest-compact-num">{idx + 1}</span>
                        <div className="dest-compact-body">
                            <span className="dest-compact-city">{(d.city || '').trim() || '-'}</span>
                            {d.tonnage ? (
                                <span className="dest-compact-tonnage">({formatTonnageKgFromRaw(d.tonnage)})</span>
                            ) : null}
                            <span className="dest-compact-dot">·</span>
                            <span className="dest-compact-rep">{formatDestinationRepCompactSegment(ann, d)}</span>
                            <span className="dest-compact-dot">·</span>
                            <span className="dest-compact-brand">{formatDestinationBrandLabel(d)}</span>
                            <span className="dest-compact-dot">·</span>
                            <span className="dest-compact-lis">{d.lisCode?.trim() || '-'}</span>
                            {loadingPart ? (
                                <>
                                    <span className="dest-compact-dot">·</span>
                                    <span className="dest-compact-date">{loadingPart}</span>
                                </>
                            ) : null}
                        </div>
                    </div>
                );
            })}
        </div>
    );
};

interface TransportLiveProps {
    announcements: FreightAnnouncement[];
    iceCreamOpenLoadingAnnouncements?: FreightAnnouncement[];
    vehicles: Vehicle[];
    drivers: Driver[];
    personalDrivers: PersonalDriver[];
    personalVehicles: PersonalVehicle[];
    onUpdateAssignment: (announcementId: string, assignment: { 
        assignmentType: 'company' | 'personal';
        driverId?: string; 
        vehicleId?: string; 
        billOfLadingNumber?: string;
        totalFreightCost?: number;
        tariffFreightCost?: number;
        // Personal driver info
        nationalId?: string;
        driverName?: string;
        driverContact?: string;
        vehicleType?: string;
        vehiclePlate?: string;
        destinations?: Destination[];
        assignedDriverName?: string;
        assignedDriverContact?: string;
        assignedVehiclePlate?: string;
    }) => void | boolean | Promise<void | boolean>;
    onFinalize: (announcementIds: string[], lineTypeForBackend?: string) => void | Promise<void>;
    finalizePermissions?: Record<string, boolean>;
    intakeLocks?: Record<string, boolean>;
    intakeLockBusy?: boolean;
    onToggleIntakeLock?: (lineType: FreightLineType) => void | Promise<void>;
    onTransferDestination: (
        sourceAnnouncementId: string,
        destinationId: string,
        targetAnnouncementId: string,
        newPosition: number,
        options?: { silent?: boolean }
    ) => Promise<import('../utils/optimisticUpdates').TransferDestinationResult>;
    onSplitDestinationToNew?: (
        sourceAnnouncementId: string,
        destinationId: string,
        options?: { vehicleType?: string; silent?: boolean }
    ) => Promise<import('../utils/optimisticUpdates').SplitDestinationResult>;
    onReturnToCreator?: (announcementId: string, reason: string) => Promise<boolean>;
    onReturnDestinationToCreator?: (
        sourceAnnouncementId: string,
        destinationId: string,
        reason: string
    ) => Promise<{
        ok: boolean;
        mode?: 'whole' | 'split';
        sourceAnnouncementId?: string;
        returnedAnnouncementId?: string;
        destinationId?: string;
    }>;
    onForward: (announcementId: string | string[]) => void | Promise<void>;
    onReferToCarrier?: (
        announcementId: string,
        carrierId: string,
        totalFreightCost: number,
        destinationFreightCosts?: { destinationId: string; freightCost: number }[]
    ) => Promise<{ ok: boolean; message?: string } | void> | void;
    onReferToCarrierBulk?: (
        carrierId: string,
        items: {
            announcementId: string;
            totalFreightCost: number;
            destinationFreightCosts?: { destinationId: string; freightCost: number }[];
        }[]
    ) => void | Promise<void>;
    onCancelCarrierRefer?: (announcementId: string, options?: { skipConfirm?: boolean }) => void | Promise<void>;
    onCarrierReturn?: (announcementId: string, reason?: string) => void | Promise<void>;
    onCarrierComplete?: (announcementId: string) => void | Promise<void>;
    onCarrierCompleteBulk?: (announcementIds: string[]) => void | Promise<void>;
    carriers?: Array<{ id: string; name: string; active?: boolean; hasLoginUser?: boolean }>;
    onCancel: (announcementId: string) => void;
    onChangeRequest: (announcementId: string, body: { type: 'change' | 'split' | 'merge', targetQueue?: 'company' | 'personal', description?: string, payload?: any }) => void;
    onChangeVehicleType: (announcementId: string, vehicleType: string) => Promise<boolean>;
    onOpenHistory?: (announcementId: string, announcementCode: string) => void;
    onOpenAssignmentDialog?: (announcement: FreightAnnouncement) => void;
    currentUser: User;
    activeLine: TransportLiveTab;
    setActiveLine: (line: TransportLiveTab) => void;
    pendingSubLine: FreightLineType;
    setPendingSubLine: (line: FreightLineType) => void;
    pendingDayOffset: number;
    setPendingDayOffset: (day: number) => void;
}

// Move helper functions inside component to ensure proper re-rendering
const formatCurrency = (amount?: number | string | null) => {
    if (amount === null || amount === undefined || amount === '') {
        return '-';
    }
    // تبدیل به number اگر string است
    const numAmount = typeof amount === 'string' ? parseFloat(amount.replace(/,/g, '')) : Number(amount);
    if (isNaN(numAmount)) {
        return '-';
    }
    // استفاده از Intl.NumberFormat برای فرمت فارسی با جداکننده
    return new Intl.NumberFormat('fa-IR', {
        maximumFractionDigits: 0,
        useGrouping: true
    }).format(numAmount) + ' تومان';
};

const TOTAL_FREIGHT_HEADER = 'کرایه کل (ریال)';

/** عدد کرایه — واحد فقط در هدر ستون */
const formatFreightAmount = (amount?: number | string | null): string => {
    const numAmount = parseNumericField(amount);
    if (numAmount <= 0) return '-';
    return formatPersianGroupedNumber(Math.round(numAmount), 0);
};

const formatTotalFreightCost = formatFreightAmount;
const formatDestinationFreightCost = formatFreightAmount;

const isToday = (someDate: any) => {
    if (!someDate) return false;
    const d = typeof someDate === 'string' ? new Date(someDate) : someDate;
    if (!(d instanceof Date) || isNaN(d.getTime())) return false;
    const today = new Date();
    return d.getDate() === today.getDate() &&
        d.getMonth() === today.getMonth() &&
        d.getFullYear() === today.getFullYear();
}

// Helper function to convert Persian digits to English
const toEnglishDigits = (str: string | number | null | undefined): string => {
    if (str === null || str === undefined) return '';
    const persianDigits = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
    const arabicDigits = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
    let result = String(str);
    for (let i = 0; i < 10; i++) {
        result = result.replace(new RegExp(persianDigits[i], 'g'), String(i));
        result = result.replace(new RegExp(arabicDigits[i], 'g'), String(i));
    }
    return result;
};

// Helper function to escape CSV values
const escapeCSV = (value: string | number | null | undefined): string => {
    if (value === null || value === undefined) return '';
    const str = String(value);
    if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
};

const statusStyles: { [key in FreightAnnouncementStatus]: string } = {
    [FreightAnnouncementStatus.Draft]: 'bg-gray-100 text-gray-800',
    [FreightAnnouncementStatus.PendingManagerApproval]: 'bg-yellow-100 text-yellow-800',
    [FreightAnnouncementStatus.Rejected]: 'bg-red-100 text-red-800',
    [FreightAnnouncementStatus.PendingPersonalAssignment]: 'bg-orange-100 text-orange-800',
    [FreightAnnouncementStatus.PendingCompanyAssignment]: 'bg-orange-100 text-orange-800',
    [FreightAnnouncementStatus.Assigned]: 'bg-green-100 text-green-800',
    [FreightAnnouncementStatus.InTransit]: 'bg-purple-100 text-purple-800',
    [FreightAnnouncementStatus.Finalized]: 'bg-teal-100 text-teal-800',
    [FreightAnnouncementStatus.Cancelled]: 'bg-slate-100 text-slate-800',
    [FreightAnnouncementStatus.ReAnnounced]: 'bg-gray-400 text-white',
    [FreightAnnouncementStatus.Leftover]: 'bg-red-200 text-red-900',
    [FreightAnnouncementStatus.ReturnedToCreator]: 'bg-amber-100 text-amber-900',
    [FreightAnnouncementStatus.ChangeRequested]: 'bg-orange-200 text-orange-900',
    [FreightAnnouncementStatus.Archived]: 'bg-slate-300 text-slate-800',
};



const VEHICLE_TYPES = ['تریلی', 'مینی تریلی', 'ده چرخ', 'تک', 'مینی تک', 'خاور'];

const TransportLive: React.FC<TransportLiveProps> = (props) => {
    const { announcements, iceCreamOpenLoadingAnnouncements = [], vehicles, drivers, personalDrivers, personalVehicles, onUpdateAssignment, onFinalize, currentUser, onCancel, onForward, onReferToCarrier, onReferToCarrierBulk, onCancelCarrierRefer, onCarrierReturn, onCarrierComplete, onCarrierCompleteBulk, carriers = [], onTransferDestination, onSplitDestinationToNew, onReturnToCreator, onReturnDestinationToCreator, onChangeRequest, onChangeVehicleType, onOpenHistory, onOpenAssignmentDialog, onRefresh, activeLine, setActiveLine, pendingSubLine, setPendingSubLine, pendingDayOffset, setPendingDayOffset, finalizePermissions = {}, intakeLocks = {}, intakeLockBusy = false, onToggleIntakeLock } = props;
    
    // Debug logging for re-renders
    // console.log('🔄 [TransportLive] Component re-rendered with:', {
    //     announcementsCount: announcements.length,
    //     driversCount: drivers.length,
    //     vehiclesCount: vehicles.length,
    //     timestamp: new Date().toISOString()
    // });
    const [viewMode, setViewMode] = useState<'compact' | 'full'>('compact');
    const [hiddenColumnHeaders, setHiddenColumnHeaders] = useState<Set<string>>(() => new Set());
    const [columnPickerOpen, setColumnPickerOpen] = useState(false);
    const columnPickerRef = useRef<HTMLDivElement>(null);
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>({});
    const [quickSearch, setQuickSearch] = useState('');
    const [iceCreamViewMode, setIceCreamViewMode] = useState<IceCreamTransportViewMode>('my');
    const [iceCreamOpenLoadingPane, setIceCreamOpenLoadingPane] = useState(false);
    useEffect(() => {
        if (activeLine !== FreightLineType.IceCream) setIceCreamOpenLoadingPane(false);
    }, [activeLine]);
    const [hideReferred, setHideReferred] = useState(false);
    const [sortColumn, setSortColumn] = useState<string | null>(null);
    const [sortDirection, setSortDirection] = useState<SortDirection>('asc');
    const [baleReportOpen, setBaleReportOpen] = useState(false);
    const [dairyArrangementOpen, setDairyArrangementOpen] = useState(false);
    const [dairyWeekDayTab, setDairyWeekDayTab] = useState<DairyWeekDayTab | null>(null);
    const isTransportUser = isTransportRole(currentUser.role);
    const isCompanyTransportUser =
        currentUser.role === UserRole.TransportationUser || currentUser.role === 'transport_user';

    const filterStorageKey = useMemo(
        () => transportLiveFilterStorageKey(currentUser.id, activeLine, viewMode),
        [currentUser.id, activeLine, viewMode]
    );

    const columnStorageKey = useMemo(
        () =>
            transportLiveColumnStorageKey(
                currentUser.id,
                activeLine,
                viewMode,
                isPendingBillOfLadingTab(activeLine) ? pendingSubLine : undefined
            ),
        [currentUser.id, activeLine, viewMode, pendingSubLine]
    );

    const isDairyCompactTable =
        (viewMode === 'compact' &&
            activeLine === FreightLineType.Dairy &&
            !isPendingBillOfLadingTab(activeLine)) ||
        (isPendingBillOfLadingTab(activeLine) && pendingSubLine === FreightLineType.Dairy);

    const isDairyOrAmbientTab =
        activeLine === FreightLineType.Dairy || activeLine === FreightLineType.Ambient;
    const canToggleTableColumns =
        isDairyCompactTable ||
        isDairyOrAmbientTab ||
        activeLine === FreightLineType.IceCream;

    useEffect(() => {
        if (!canToggleTableColumns) {
            setHiddenColumnHeaders(new Set());
            setColumnPickerOpen(false);
            return;
        }
        const stored = loadTransportLiveHiddenColumns(columnStorageKey);
        // مهاجرت نام قدیمی ستون مقاصد
        if (stored.has('مقاصد')) {
            stored.delete('مقاصد');
            stored.add(DAIRY_DESTINATIONS_HEADER);
        }
        // اگر کاربر هنوز چیزی ذخیره نکرده، «تاریخ اعلام بار» پیش‌فرض مخفی باشد
        if (stored.size === 0 && (isDairyCompactTable || isDairyOrAmbientTab)) {
            stored.add('تاریخ اعلام بار');
        }
        setHiddenColumnHeaders(stored);
        setColumnPickerOpen(false);
    }, [columnStorageKey, canToggleTableColumns, isDairyCompactTable, isDairyOrAmbientTab]);

    useEffect(() => {
        if (!canToggleTableColumns) return;
        saveTransportLiveHiddenColumns(columnStorageKey, hiddenColumnHeaders);
    }, [columnStorageKey, hiddenColumnHeaders, canToggleTableColumns]);

    useEffect(() => {
        if (!columnPickerOpen) return;
        const onDocClick = (e: MouseEvent) => {
            if (columnPickerRef.current && !columnPickerRef.current.contains(e.target as Node)) {
                setColumnPickerOpen(false);
            }
        };
        document.addEventListener('mousedown', onDocClick);
        return () => document.removeEventListener('mousedown', onDocClick);
    }, [columnPickerOpen]);

    useEffect(() => {
        const prefs = loadTransportLiveFilterPrefs(filterStorageKey);
        setColumnFilters(prefs.columnFilters);
        setQuickSearch(prefs.quickSearch);
        if (isTransportUser && prefs.iceCreamViewMode) {
            setIceCreamViewMode(prefs.iceCreamViewMode);
        }
        if (isTransportUser && prefs.hideReferred != null) {
            setHideReferred(prefs.hideReferred);
        }
        setSortColumn(prefs.sortColumn ?? null);
        setSortDirection(prefs.sortDirection ?? 'asc');
    }, [filterStorageKey, isTransportUser]);

    useEffect(() => {
        saveTransportLiveFilterPrefs(filterStorageKey, {
            columnFilters,
            quickSearch,
            iceCreamViewMode: isTransportUser ? iceCreamViewMode : undefined,
            hideReferred: isTransportUser ? hideReferred : undefined,
            sortColumn,
            sortDirection,
        });
    }, [filterStorageKey, columnFilters, quickSearch, iceCreamViewMode, hideReferred, isTransportUser, sortColumn, sortDirection]);
    // حذف dateView - همه اعلام‌بارها نمایش داده می‌شوند
    const [isRulesOpen, setIsRulesOpen] = useState(false);
    const [isSummaryOpen, setIsSummaryOpen] = useState(false);
    const [editingVehicleTypeId, setEditingVehicleTypeId] = useState<string | null>(null);
    
    const [dialog, setDialog] = useState<'assign' | 'transfer' | 'change' | 'vehicle-type' | null>(null);
    const [referDialogAnns, setReferDialogAnns] = useState<FreightAnnouncement[] | null>(null);
    
    // Helper functions memoized with useCallback for performance
    const getDriverName = useCallback((id: string | undefined, drivers: Driver[], personalDrivers: any[] = []) => {
        if (!id) return '-';
        // First search in company drivers
        let driver = drivers.find(d => d.id === id);
        // If not found, search in personal drivers
        if (!driver) {
            driver = personalDrivers.find(d => d.id === id);
        }
        return driver?.name || '-';
    }, [drivers, personalDrivers]);
    
    const getDriverContact = useCallback((id: string | undefined, drivers: Driver[], personalDrivers: any[] = []) => {
        if (!id) return '-';
        // First search in company drivers
        let driver = drivers.find(d => d.id === id);
        // If not found, search in personal drivers
        if (!driver) {
            driver = personalDrivers.find(d => d.id === id);
        }
        return driver?.mobile || '-';
    }, [drivers, personalDrivers]);
    
    const getVehicleIdentifier = useCallback((id: string | undefined, vehicles: Vehicle[], personalVehicles: any[] = []) => {
        if (!id) return '-';
        // First search in company vehicles
        let v = vehicles.find(v => v.id === id);
        // If not found, search in personal vehicles
        if (!v) {
            const personalV = personalVehicles.find(v => v.id === id);
            if (personalV) {
                // Format personal vehicle plate
                const plate = `${personalV.platePart1}${personalV.plateLetter}${personalV.platePart2}-${personalV.plateCityCode}`;
                return plate;
            }
        }
        
        if (!v) return 'نامشخص';
        
        const result = v.plateNumber ? formatPlateNumber(v.plateNumber) : v.serialNumber || 'نامشخص';
        return result;
    }, [vehicles, personalVehicles]);

    // Helper functions for personal drivers and vehicles
    const getPersonalDriverName = useCallback((driverId: string | undefined, personalDrivers: PersonalDriver[]) => {
        if (!driverId) return '-';
        const driver = personalDrivers.find(d => d.id === driverId);
        return driver?.name || '-';
    }, [personalDrivers]);
    
    const getPersonalDriverContact = useCallback((driverId: string | undefined, personalDrivers: PersonalDriver[]) => {
        if (!driverId) return '-';
        const driver = personalDrivers.find(d => d.id === driverId);
        return driver?.mobile || '-';
    }, [personalDrivers]);
    
    const getPersonalVehicleIdentifier = useCallback((vehicleId: string | undefined, personalVehicles: PersonalVehicle[]) => {
        if (!vehicleId) return '-';
        const v = personalVehicles.find(v => v.id === vehicleId);
        if (!v) return 'نامشخص';
        
        const result = v.formattedPlate || 'نامشخص';
        return result;
    }, [personalVehicles]);
    
    const hasAccess = useCallback((allowedRoles: UserRole[]): boolean => {
        if (currentUser.role === UserRole.Admin) return true;
        return allowedRoles.includes(currentUser.role);
    }, [currentUser.role]);

    const isCarrierUser = currentUser.role === UserRole.CarrierUser;
    const isViewOnlyFreight = isFreightViewOnlyRole(currentUser.role);
    const isPersonalTransportUser = isPersonalTransportViewerRole(currentUser.role);
    const personalTariffColumns = useMemo(
        () => (isPersonalTransportUser ? buildTariffFreightColumns() : []),
        [isPersonalTransportUser]
    );
    const isAmbientPersonalReferTab =
        isPersonalTransportUser &&
        (activeLine === FreightLineType.Ambient || activeLine === 'لبنیات-فروتلند' || activeLine === 'Ambient');

    const canPerformActions = useMemo(
        () =>
            !iceCreamOpenLoadingPane &&
            !isViewOnlyFreight &&
            (isCarrierUser ||
                hasAccess([
                    UserRole.Transportation,
                    UserRole.TransportationUser,
                    UserRole.Transportation_Personal_Vehicle_User,
                ])),
        [hasAccess, isCarrierUser, isViewOnlyFreight, iceCreamOpenLoadingPane]
    );

    // Warehouse Keeper loading operations
    const isWarehouseKeeper = currentUser.role === 'warehouse_keeper' || currentUser.role === UserRole.WarehouseKeeper;
        const [loadingAnnId, setLoadingAnnId] = useState<string | null>(null);
    const [myWarehouses, setMyWarehouses] = useState<Array<{line_type: string; city: string; name: string}>>([]);
    // Fetch warehouse keeper assignments
    useEffect(() => {
        if (!isWarehouseKeeper) return;
        const tk = localStorage.getItem('token');
        fetch(getApiUrl('warehouses/my'), { headers: { Authorization: 'Bearer ' + tk } })
            .then(r => r.ok ? r.json() : [])
            .then(d => setMyWarehouses(Array.isArray(d) ? d : []))
            .catch(() => setMyWarehouses([]));
    }, [isWarehouseKeeper]);
    const [timerTick, setTimerTick] = useState(0);
    // Timer tick every second for in-progress loading
    const hasInProgress = announcements.some(a => a.loadingStatus === 'in_progress' || a.loadingStatus2 === 'in_progress')
        || iceCreamOpenLoadingAnnouncements.some(a => a.loadingStatus === 'in_progress' || a.loadingStatus2 === 'in_progress');
    useEffect(() => {
        if (!hasInProgress) return;
        const iv = setInterval(() => setTimerTick(t => t + 1), 1000);
        return () => clearInterval(iv);
    }, [hasInProgress]);
    
    // Check if announcement matches any of the keeper warehouses
    const warehouseCityKey = (s?: string | null) =>
        String(s || '').replace(/\s+/g, '').replace(/ي/g, 'ی').replace(/ك/g, 'ک');

    const canLoadAnnouncement = useCallback((ann: FreightAnnouncement): boolean => {
        if (!isWarehouseKeeper || !myWarehouses.length) return false;
        const lineTypeMap: Record<string, string> = {
            بستنی: 'Basteni',
            پاستوریزه: 'Pasturized',
            Dairy: 'Pasturized',
            'لبنیات-فروتلند': 'Ambient',
            Ambient: 'Ambient',
            IceCream: 'Basteni',
        };
        const annLineEn = lineTypeMap[ann.lineType] || lineTypeMap[String(ann.lineType)] || ann.lineType;
        const origin = warehouseCityKey(ann.originCity);
        const places = parseOriginPlaces(ann.originCity, ann.loadingType);
        return myWarehouses.some((wh) => {
            const lineOk = warehouseCityKey(wh.line_type) === warehouseCityKey(String(annLineEn))
                || String(wh.line_type) === String(ann.lineType)
                || String(wh.line_type) === annLineEn;
            if (!lineOk) return false;
            const whCity = warehouseCityKey(wh.city);
            const whName = warehouseCityKey(wh.name);
            if (!origin && !places.length) return false;
            if (
                isShahrLabaniatOrigin(ann.originCity) &&
                (isShahrLabaniatOrigin(wh.city) || isShahrLabaniatOrigin(wh.name))
            ) {
                return true;
            }
            if (places.some((p) => warehouseMatchesPlace(wh, p))) return true;
            return origin === whCity || origin === whName
                || (whCity && origin.includes(whCity))
                || (whName && origin.includes(whName))
                || (whCity && whCity.includes(origin))
                || (whName && whName.includes(origin));
        });
    }, [isWarehouseKeeper, myWarehouses]);

    const canEditWarehouseLis = useCallback((ann: FreightAnnouncement): boolean => {
        if (!isWarehouseKeeper || !canLoadAnnouncement(ann)) return false;
        const line = String(ann.lineType || '');
        if (ann.lineType !== FreightLineType.Dairy && line !== 'Dairy' && line !== 'پاستوریزه') return false;
        if (ann.assignmentFinalizedAt) return false;
        const locked = new Set([
            FreightAnnouncementStatus.Finalized,
            FreightAnnouncementStatus.InTransit,
            FreightAnnouncementStatus.Cancelled,
            'Finalized',
            'InTransit',
            'Cancelled',
            'نهایی شده',
            'در حال حمل',
            'لغو شده',
        ]);
        if (locked.has(ann.status as any) || locked.has(String(ann.status))) return false;
        const lisWindow = new Set([
            FreightAnnouncementStatus.PendingManagerApproval,
            FreightAnnouncementStatus.PendingPersonalAssignment,
            FreightAnnouncementStatus.PendingCompanyAssignment,
            FreightAnnouncementStatus.Assigned,
            'PendingManagerApproval',
            'PendingPersonalAssignment',
            'PendingCompanyAssignment',
            'Assigned',
            'در انتظار تایید مدیر',
            'در انتظار تخصیص (شخصی)',
            'در انتظار تخصیص (شرکت)',
            'تخصیص یافته',
        ]);
        return lisWindow.has(ann.status as any) || lisWindow.has(String(ann.status));
    }, [isWarehouseKeeper, canLoadAnnouncement]);

    const canEditIceCreamRemittance = useCallback((ann: FreightAnnouncement): boolean => {
        if (!isWarehouseKeeper || !canLoadAnnouncement(ann)) return false;
        const line = String(ann.lineType || '');
        if (
            ann.lineType !== FreightLineType.IceCream &&
            line !== 'IceCream' &&
            line !== 'Basteni' &&
            line !== 'بستنی'
        ) {
            return false;
        }
        if (isIceCreamOpenLoadingRow(ann)) return true;
        if (ann.assignmentFinalizedAt) return false;
        const locked = new Set([
            FreightAnnouncementStatus.Finalized,
            FreightAnnouncementStatus.InTransit,
            FreightAnnouncementStatus.Cancelled,
            'Finalized',
            'InTransit',
            'Cancelled',
            'نهایی شده',
            'در حال حمل',
            'لغو شده',
        ]);
        if (locked.has(ann.status as any) || locked.has(String(ann.status))) return false;
        const remittanceWindow = new Set([
            FreightAnnouncementStatus.PendingManagerApproval,
            FreightAnnouncementStatus.PendingPersonalAssignment,
            FreightAnnouncementStatus.PendingCompanyAssignment,
            FreightAnnouncementStatus.Assigned,
            'PendingManagerApproval',
            'PendingPersonalAssignment',
            'PendingCompanyAssignment',
            'Assigned',
            'در انتظار تایید مدیر',
            'در انتظار تخصیص (شخصی)',
            'در انتظار تخصیص (شرکت)',
            'تخصیص یافته',
        ]);
        return remittanceWindow.has(ann.status as any) || remittanceWindow.has(String(ann.status));
    }, [isWarehouseKeeper, canLoadAnnouncement]);

    const [lisDialogAnn, setLisDialogAnn] = useState<FreightAnnouncement | null>(null);
    const [iceCreamRemittanceAnn, setIceCreamRemittanceAnn] = useState<FreightAnnouncement | null>(null);
    const [receiverManageOpen, setReceiverManageOpen] = useState(false);

    const handleStartLoading = useCallback(async (ann: FreightAnnouncement, placeIndex?: number) => {
        if (!window.confirm('بارگیری این اعلام بار شروع شود؟')) return;
        setLoadingAnnId(ann.id);
        try {
            const tk = localStorage.getItem('token');
            const r = await fetch(getApiUrl('warehouses/' + ann.id + '/start-loading'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tk },
                body: JSON.stringify(placeIndex ? { placeIndex } : {}),
            });
            if (!r.ok) { const e = await r.json().catch(()=>({})); alert(e.message || 'خطا'); return; }
            onRefresh && onRefresh();
        } catch(e: any) { alert(e.message || 'خطا'); }
        finally { setLoadingAnnId(null); }
    }, [onRefresh]);

    const handleEndLoading = useCallback(async (ann: FreightAnnouncement, placeIndex?: number) => {
        if (!window.confirm('بارگیری این اعلام بار تمام شود؟')) return;
        setLoadingAnnId(ann.id);
        try {
            const tk = localStorage.getItem('token');
            const r = await fetch(getApiUrl('warehouses/' + ann.id + '/end-loading'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tk },
                body: JSON.stringify(placeIndex ? { placeIndex } : {}),
            });
            if (!r.ok) { const e = await r.json().catch(()=>({})); alert(e.message || 'خطا'); return; }
            window.dispatchEvent(new CustomEvent('announcements-updated'));
            onRefresh && onRefresh();
        } catch(e: any) { alert(e.message || 'خطا'); }
        finally { setLoadingAnnId(null); }
    }, [onRefresh]);

    const postLoadingAction = useCallback(async (ann: FreightAnnouncement, path: string, confirmText: string, placeIndex?: number) => {
        if (!window.confirm(confirmText)) return;
        setLoadingAnnId(ann.id);
        try {
            const tk = localStorage.getItem('token');
            const r = await fetch(getApiUrl('warehouses/' + ann.id + '/' + path), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tk },
                body: JSON.stringify(placeIndex ? { placeIndex } : {}),
            });
            if (!r.ok) { const e = await r.json().catch(()=>({})); alert(e.message || 'خطا'); return; }
            window.dispatchEvent(new CustomEvent('announcements-updated'));
            onRefresh && onRefresh();
        } catch(e: any) { alert(e.message || 'خطا'); }
        finally { setLoadingAnnId(null); }
    }, [onRefresh]);

    const formatLoadingClock = (iso?: string | null) => {
        if (!iso) return '';
        const d = new Date(iso);
        if (isNaN(d.getTime())) return '';
        return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    };
    const formatLoadingElapsed = (start?: string | null, end?: string | null) => {
        if (!start) return '';
        const s = new Date(start).getTime();
        if (isNaN(s)) return '';
        const e = end ? new Date(end).getTime() : Date.now();
        const d = Math.max(0, Math.floor(((isNaN(e) ? Date.now() : e) - s) / 1000));
        const h = Math.floor(d / 3600);
        const m = Math.floor((d % 3600) / 60);
        const sec = d % 60;
        return h > 0
            ? h + ':' + String(m).padStart(2, '0') + ':' + String(sec).padStart(2, '0')
            : m + ':' + String(sec).padStart(2, '0');
    };

    const renderWarehouseLisButton = (ann: FreightAnnouncement) => {
        if (!canEditWarehouseLis(ann)) return null;
        return (
            <button
                type="button"
                onClick={() => setLisDialogAnn(ann)}
                className="w-full px-2 py-1 rounded-md text-[11px] font-medium bg-teal-600 text-white hover:bg-teal-700"
                title="پس از ارجاع به ترابری فقط ثبت یا ویرایش کد LIS مقاصد"
            >
                ثبت کد LIS
            </button>
        );
    };

    const renderIceCreamRemittanceButton = (ann: FreightAnnouncement) => {
        if (!canEditIceCreamRemittance(ann)) return null;
        return (
            <button
                type="button"
                onClick={() => setIceCreamRemittanceAnn(ann)}
                className="w-full px-2 py-1 rounded-md text-[11px] font-medium bg-teal-600 text-white hover:bg-teal-700"
                title="ثبت سکو، حواله‌گیر و ارجاع به بارچین"
            >
                حواله
            </button>
        );
    };

    const renderWarehouseOps = (ann: FreightAnnouncement) => {
        const lisBtn = renderWarehouseLisButton(ann);
        const remittanceBtn = renderIceCreamRemittanceButton(ann);
        const loading = renderWarehouseLoadingActions(ann);
        if (!lisBtn && !remittanceBtn && !loading) return null;
        return (
            <div className="flex flex-col items-stretch gap-1 min-w-[7.5rem]">
                {lisBtn}
                {remittanceBtn}
                {loading}
            </div>
        );
    };

    const keeperOwnsPlace = (ann: FreightAnnouncement, place: string) =>
        myWarehouses.some((wh) => warehouseMatchesPlace(wh, place));

    const renderSlotLoadingActions = (
        ann: FreightAnnouncement,
        slot: 1 | 2,
        placeLabel: string,
        canOperate: boolean
    ) => {
        const status = slot === 2 ? ann.loadingStatus2 : ann.loadingStatus;
        const startedAt = slot === 2 ? ann.loadingStartedAt2 : ann.loadingStartedAt;
        const endedAt = slot === 2 ? ann.loadingEndedAt2 : ann.loadingEndedAt;
        const busy = loadingAnnId === ann.id;
        const solid = 'w-full px-2 py-1 rounded-md text-[11px] font-medium text-white';
        const ghost = 'w-full px-2 py-1 rounded-md text-[11px] font-medium border';
        const title = placeLabel ? (
            <span className="text-[10px] text-slate-500 leading-tight">{placeLabel}</span>
        ) : null;
        if (!canOperate) {
            const label =
                status === 'completed' ? 'اتمام' : status === 'in_progress' ? 'در حال بارگیری' : 'شروع‌نشده';
            return (
                <div className="flex flex-col items-stretch gap-0.5 min-w-[7.5rem] opacity-70">
                    {title}
                    <span className="text-[11px] text-slate-500">{label}</span>
                </div>
            );
        }
        if (!hasDriverAndVehicleAssigned(ann) && getAssignedDriverDisplayName(ann, drivers, personalDrivers) === '-' && status !== 'in_progress' && status !== 'completed') {
            return title;
        }
        if (status === 'in_progress') {
            const elapsed = formatLoadingElapsed(startedAt);
            const clock = formatLoadingClock(startedAt);
            return (
                <div className="flex flex-col items-stretch gap-1 min-w-[7.5rem]">
                    {title}
                    <span className="text-[11px] text-slate-600 bg-slate-100 px-2 py-1 rounded font-mono">
                        {elapsed}{clock ? ` (${clock})` : ''}
                    </span>
                    <button disabled={busy} onClick={() => handleEndLoading(ann, slot)} className={`${solid} ${busy ? 'bg-emerald-300' : 'bg-green-600 hover:bg-green-700'}`}>{busy ? '...' : 'پایان بارگیری'}</button>
                    <button disabled={busy} onClick={() => postLoadingAction(ann, 'cancel-loading', 'شروع بارگیری لغو شود؟ زمان شروع پاک می‌شود.', slot)} className={`${ghost} border-slate-300 text-slate-700 hover:bg-slate-50`}>لغو شروع</button>
                </div>
            );
        }
        if (status === 'completed') {
            const dur = formatLoadingElapsed(startedAt, endedAt);
            return (
                <div className="flex flex-col items-stretch gap-1 min-w-[7.5rem]">
                    {title}
                    <span className="text-green-700 text-[11px] font-medium">اتمام{dur ? ` (${dur})` : ''}</span>
                    <button disabled={busy} onClick={() => postLoadingAction(ann, 'reopen-loading', 'از اتمام برگردیم به در حال بارگیری؟', slot)} className={`${ghost} border-amber-400 text-amber-800 bg-amber-50 hover:bg-amber-100`}>برگشت از اتمام</button>
                    <button disabled={busy} onClick={() => postLoadingAction(ann, 'reset-loading', 'ریست کامل بارگیری انجام شود؟ شروع و پایان پاک می‌شود.', slot)} className={`${ghost} border-red-300 text-red-700 hover:bg-red-50`}>ریست بارگیری</button>
                </div>
            );
        }
        return (
            <div className="flex flex-col items-stretch gap-1 min-w-[7.5rem]">
                {title}
                <button disabled={busy} onClick={() => handleStartLoading(ann, slot)} className={`${solid} ${busy ? 'bg-amber-300' : 'bg-red-500 hover:bg-red-600'}`}>{busy ? '...' : 'شروع بارگیری'}</button>
            </div>
        );
    };

    const renderWarehouseLoadingActions = (ann: FreightAnnouncement) => {
        if (!isWarehouseKeeper) return null;
        if (isIceCreamAnnouncement(ann) && isDoubleIceCreamLoading(ann)) {
            const places = parseOriginPlaces(ann.originCity, ann.loadingType);
            return (
                <div className="flex flex-col gap-2 min-w-[7.5rem]">
                    {places.map((place, idx) => (
                        <div key={`${ann.id}-${place}-${idx}`}>
                            {renderSlotLoadingActions(ann, (idx + 1) as 1 | 2, place, keeperOwnsPlace(ann, place))}
                        </div>
                    ))}
                </div>
            );
        }
        if (isIceCreamAnnouncement(ann)) {
            const places = parseOriginPlaces(ann.originCity, ann.loadingType);
            const place = places[0] || ann.originCity || '';
            const owns = canLoadAnnouncement(ann);
            if (!owns) {
                return renderSlotLoadingActions(ann, 1, place, false);
            }
            return renderSlotLoadingActions(ann, 1, '', true);
        }
        if (!canLoadAnnouncement(ann)) return null;
        if (!hasDriverAndVehicleAssigned(ann) && getAssignedDriverDisplayName(ann, drivers, personalDrivers) === '-' && ann.loadingStatus !== 'in_progress' && ann.loadingStatus !== 'completed') {
            return null;
        }
        const busy = loadingAnnId === ann.id;
        const solid = 'w-full px-2 py-1 rounded-md text-[11px] font-medium text-white';
        const ghost = 'w-full px-2 py-1 rounded-md text-[11px] font-medium border';
        if (ann.loadingStatus === 'in_progress') {
            const elapsed = formatLoadingElapsed(ann.loadingStartedAt);
            const clock = formatLoadingClock(ann.loadingStartedAt);
            return (
                <div className="flex flex-col items-stretch gap-1 min-w-[7.5rem]">
                    <span className="text-[11px] text-slate-600 bg-slate-100 px-2 py-1 rounded font-mono">
                        {elapsed}{clock ? ` (${clock})` : ''}
                    </span>
                    <button disabled={busy} onClick={() => handleEndLoading(ann)} className={`${solid} ${busy ? 'bg-emerald-300' : 'bg-green-600 hover:bg-green-700'}`}>{busy ? '...' : 'پایان بارگیری'}</button>
                    <button disabled={busy} onClick={() => postLoadingAction(ann, 'cancel-loading', 'شروع بارگیری لغو شود؟ زمان شروع پاک می‌شود.')} className={`${ghost} border-slate-300 text-slate-700 hover:bg-slate-50`}>لغو شروع</button>
                </div>
            );
        }
        if (ann.loadingStatus === 'completed') {
            const dur = formatLoadingElapsed(ann.loadingStartedAt, ann.loadingEndedAt);
            return (
                <div className="flex flex-col items-stretch gap-1 min-w-[7.5rem]">
                    <span className="text-green-700 text-[11px] font-medium">اتمام{dur ? ` (${dur})` : ''}</span>
                    <button disabled={busy} onClick={() => postLoadingAction(ann, 'reopen-loading', 'از اتمام برگردیم به در حال بارگیری؟')} className={`${ghost} border-amber-400 text-amber-800 bg-amber-50 hover:bg-amber-100`}>برگشت از اتمام</button>
                    <button disabled={busy} onClick={() => postLoadingAction(ann, 'reset-loading', 'ریست کامل بارگیری انجام شود؟ شروع و پایان پاک می‌شود.')} className={`${ghost} border-red-300 text-red-700 hover:bg-red-50`}>ریست بارگیری</button>
                </div>
            );
        }
        return (
            <button disabled={busy} onClick={() => handleStartLoading(ann)} className={`${solid} ${busy ? 'bg-amber-300' : 'bg-red-500 hover:bg-red-600'}`}>{busy ? '...' : 'شروع بارگیری'}</button>
        );
    };

    // Helper function to check if user can edit announcement - memoized
    const canEditAnnouncement = useCallback((ann: FreightAnnouncement): { canEdit: boolean; canTakeAction: boolean; isAssignedByOther: boolean } => {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const loadingDate = new Date(ann.loadingDate);
        loadingDate.setHours(0, 0, 0, 0);
        const isAnnLeftover = loadingDate < today;

        let canTakeAction = false;
        const isCompanyAssigned = ann.assignmentType === 'company' || ann.assignmentType === 'شرکتی' || ann.status === FreightAnnouncementStatus.PendingCompanyAssignment;
        const isPersonalAssigned = ann.assignmentType === 'personal' || ann.assignmentType === 'شخصی' || ann.status === FreightAnnouncementStatus.PendingPersonalAssignment;

        if (currentUser.role === UserRole.TransportationUser) {
            if (ann.lineType === FreightLineType.IceCream || ann.lineType === 'IceCream' || ann.lineType === 'بستنی') {
                canTakeAction = !isAnnLeftover && isCompanyAssigned;
            } else if ((ann.lineType === FreightLineType.Dairy || ann.lineType === 'Dairy' || ann.lineType === 'پاستوریزه') || (ann.lineType === FreightLineType.Ambient || ann.lineType === 'Ambient' || ann.lineType === 'لبنیات-فروتلند')) {
                canTakeAction = !isAnnLeftover && isCompanyAssigned;
            }
        } else if (currentUser.role === UserRole.Transportation_Personal_Vehicle_User) {
            if ((ann.lineType === FreightLineType.Dairy || ann.lineType === 'Dairy' || ann.lineType === 'پاستوریزه') || (ann.lineType === FreightLineType.Ambient || ann.lineType === 'Ambient' || ann.lineType === 'لبنیات-فروتلند')) {
                canTakeAction = !isAnnLeftover && isPersonalAssigned;
            } else if (ann.lineType === FreightLineType.IceCream || ann.lineType === 'IceCream' || ann.lineType === 'بستنی') {
                canTakeAction = !isAnnLeftover && isPersonalAssigned;
            }
        } else {
            canTakeAction = !isAnnLeftover;
        }

        const isAssignedToOtherTransport = 
            (currentUser.role === UserRole.TransportationUser && isPersonalAssigned) ||
            (currentUser.role === UserRole.Transportation_Personal_Vehicle_User && isCompanyAssigned);
        
        const isAssignedByOther = isAssignedToOtherTransport;
        const canEdit = canPerformActions && canTakeAction && !isAssignedByOther;

        return { canEdit, canTakeAction, isAssignedByOther };
    }, [currentUser.role, canPerformActions]);

    const isDairyOrAmbientLine = useCallback((ann: FreightAnnouncement) => (
        ann.lineType === FreightLineType.Dairy || ann.lineType === FreightLineType.Ambient ||
        ann.lineType === 'پاستوریزه' || ann.lineType === 'لبنیات-فروتلند' ||
        ann.lineType === 'Dairy' || ann.lineType === 'Ambient'
    ), []);

    const renderVehicleTypeCell = useCallback((ann: FreightAnnouncement) => {
        // فقط ترابری مجاز به تغییر نوع خودرو است؛ بیننده و نقش‌های مشاهده‌ای فقط متن می‌بینند
        if (isCarrierUser || !canPerformActions || isViewOnlyFreight) {
            return <span>{ann.vehicleType || '-'}</span>;
        }
        if (!isDairyOrAmbientLine(ann)) {
            return <span>{ann.vehicleType || '-'}</span>;
        }
        const isEditing = editingVehicleTypeId === ann.id;
        if (isEditing) {
            return (
                <select
                    value={ann.vehicleType || ''}
                    onChange={(e) => {
                        if (e.target.value && e.target.value !== ann.vehicleType) {
                            onChangeVehicleType(ann.id, e.target.value);
                            setEditingVehicleTypeId(null);
                        }
                    }}
                    onBlur={() => setEditingVehicleTypeId(null)}
                    autoFocus
                    className="px-2 py-1 text-sm border border-sky-500 rounded-md bg-white focus:outline-none focus:ring-1 focus:ring-sky-500 focus:border-sky-500 cursor-pointer"
                    autoComplete="off"
                >
                    <option value="">-- انتخاب --</option>
                    {VEHICLE_TYPES.map(vt => (
                        <option key={vt} value={vt}>{vt}</option>
                    ))}
                </select>
            );
        }
        const useCompactVehicleStyle = activeLine === FreightLineType.Dairy;
        return (
            <span
                onClick={() => setEditingVehicleTypeId(ann.id)}
                className={
                    useCompactVehicleStyle
                        ? 'dairy-compact-cell block w-full text-center text-[10px] sm:text-xs leading-snug cursor-pointer hover:bg-slate-50 rounded'
                        : 'px-2 py-1 text-sm border border-transparent rounded-md hover:border-slate-300 hover:bg-slate-50 cursor-pointer transition-colors min-w-[80px]'
                }
                title={useCompactVehicleStyle ? `${ann.vehicleType || '-'} — کلیک برای تغییر` : 'کلیک برای تغییر نوع خودرو'}
            >
                {ann.vehicleType || '-'}
            </span>
        );
    }, [isCarrierUser, canPerformActions, currentUser.role, isDairyOrAmbientLine, editingVehicleTypeId, onChangeVehicleType, activeLine]);
    
    // Memoize columnsConfig to prevent unnecessary recalculations
    const columnsConfig = useCallback((viewMode: 'compact' | 'full') => {
        const { drivers, vehicles, personalDrivers, personalVehicles } = props;
        let columns = [
            // Common Columns
            { header: 'ردیف', align: 'center', display: () => viewMode === 'full', render: (_: any, idx: number) => idx + 1 },
            { header: 'کد اعلام بار', align: 'center', display: () => true, render: (ann: FreightAnnouncement) => ann.announcementCode },
            // { header: 'وضعیت', display: () => true, render: (ann: FreightAnnouncement) => <span className={`px-2 py-1 rounded-full text-xs font-semibold whitespace-nowrap ${statusStyles[ann.status]}`}>{ann.status}</span> },
            { header: 'کارمند اعلام‌کننده', display: () => true, render: (ann: any) => <span className="text-slate-700">{(getAnnouncementCreatorLabel(ann))}</span> },
            { header: 'تاریخ بارگیری', display: () => true, render: (ann: FreightAnnouncement) => <span>{formatJalali(ann.loadingDate)}</span> },
            { header: 'مبدا بارگیری', display: () => true, render: (ann: FreightAnnouncement) => ann.originCity || '-' },
            { header: 'برند', display: () => true, render: (ann: FreightAnnouncement) => ann.brand || '-' },
            { header: 'نوع خودرو', display: () => true, render: (ann: FreightAnnouncement) => renderVehicleTypeCell(ann) },
            
            // Destinations Summary (for all compact views)
            { header: 'مقاصد', display: () => viewMode === 'compact', render: (ann: FreightAnnouncement) =>
                renderDairyAmbientDestinationChips(ann) },

            // Assignment Info (for all views)
            { header: 'باربری', display: () => activeLine === FreightLineType.Dairy || activeLine === FreightLineType.Ambient || isPendingBillOfLadingTab(activeLine), render: (ann: FreightAnnouncement) => getCarrierName(ann, props.personalDrivers) },
            { header: 'نام راننده', display: () => true, render: (ann: FreightAnnouncement) => {
                const result = getAssignedDriverDisplayName(ann, drivers, props.personalDrivers);
                // console.log('🔍 [Render] Driver name for', ann.id, ':', result);
                return result;
            }},
            { header: 'نام راننده کمکی', display: () => true, render: (ann: FreightAnnouncement) =>
                getHelperDriverDisplayName(ann, drivers) },
            { header: 'تماس راننده', display: () => viewMode === 'full' || viewMode === 'compact', render: (ann: FreightAnnouncement) => {
                const result = getAssignedDriverContact(ann, drivers, props.personalDrivers);
                return <span className="font-mono">{result}</span>;
            }},
            { header: 'پلاک خودرو', display: () => true, render: (ann: FreightAnnouncement) => {
                const result = getAssignedVehiclePlate(ann, vehicles, props.personalVehicles);
                // console.log('🔍 [Render] Vehicle plate for', ann.id, ':', result);
                return <span className="font-mono">{result}</span>;
            }},
            { header: 'شماره بارنامه', display: () => true, render: (ann: FreightAnnouncement) => {
                const result = ann.billOfLadingNumber || '-';
                // console.log('🔍 [Render] Bill of lading for', ann.id, ':', result);
                return result;
            }},
            { header: TOTAL_FREIGHT_HEADER, display: () => true, render: (ann: FreightAnnouncement) => formatTotalFreightCost(ann.totalFreightCost) },
            ...personalTariffColumns.map((col) => ({ ...col, display: () => true })),
            
            // Ice Cream (فشرده و کامل)
            { header: 'نوع نماینده', display: (lt:any) => lt === FreightLineType.IceCream, render: (ann: FreightAnnouncement) => formatRepresentativeType(ann.representativeType) },
            { header: 'کارتن', align: 'center', display: (lt:any) => lt === FreightLineType.IceCream, render: (ann: FreightAnnouncement) => ann.cartonCount ?? '-' },
            { header: 'پالت', align: 'center', display: (lt:any) => lt === FreightLineType.IceCream, render: (ann: FreightAnnouncement) => ann.palletCount ?? '-' },
            { header: 'محصولات', display: (lt:any) => lt === FreightLineType.IceCream, render: (ann: FreightAnnouncement) => ann.products?.join(', ') || '-' },
            // Full View Specific - Dairy/Ambient
            { header: 'ساعت حضور', display: (lt: any) => viewMode === 'full' && [FreightLineType.Dairy, FreightLineType.Ambient].includes(lt), render: (ann: FreightAnnouncement) => ann.platformArrivalTime },
            { header: 'ارزش بار', align: 'center', display: () => viewMode === 'full', render: (ann: FreightAnnouncement) => (ann.cargoValue || 0).toLocaleString('fa-IR') },
            
            // Operations Column
            { header: isWarehouseKeeper ? 'عملیات بارگیری' : 'عملیات', display: () => true, render: (ann: FreightAnnouncement) => {
                const { canEdit, canTakeAction, isAssignedByOther } = canEditAnnouncement(ann);
                const disabledClasses = (!canTakeAction || isAssignedByOther) ? 'opacity-50 cursor-not-allowed' : '';
                return (
                    <div className="flex gap-1 flex-wrap items-center">
                        {canPerformActions && <button disabled={!canTakeAction || isAssignedByOther} onClick={() => handleOpenDialog('assign', ann)} className={`flex items-center gap-1 px-3 py-1 bg-slate-600 text-white rounded-md text-xs hover:bg-slate-700 ${disabledClasses}`}><PencilIcon className="w-3 h-3"/>{[FreightAnnouncementStatus.PendingCompanyAssignment, FreightAnnouncementStatus.PendingPersonalAssignment].includes(ann.status) ? 'تخصیص' : 'ویرایش'}</button>}
                        {canPerformActions && (ann.lineType === FreightLineType.Ambient || ann.lineType === 'Ambient' || ann.lineType === 'لبنیات-فروتلند') && ann.destinations.length >= 1 && <button disabled={!canTakeAction || isAssignedByOther} onClick={() => handleOpenDialog('transfer', ann)} title="جابجایی مقصد" className={`p-1 bg-yellow-500 text-white rounded-md text-xs hover:bg-yellow-600 ${disabledClasses}`}><SwitchHorizontalIcon className="w-4 h-4"/></button>}
                        {renderWarehouseOps(ann)}
                    </div>
                );
            } },
        ];

        return columns;
    }, [editingVehicleTypeId, canEditAnnouncement, canPerformActions, currentUser.role, activeLine, onChangeVehicleType, renderVehicleTypeCell, getDriverName, getPersonalDriverName, getDriverContact, getPersonalDriverContact, getVehicleIdentifier, getPersonalVehicleIdentifier, drivers, vehicles, personalDrivers, personalVehicles, props, isWarehouseKeeper, canLoadAnnouncement, canEditWarehouseLis, canEditIceCreamRemittance, handleStartLoading, handleEndLoading, loadingAnnId, timerTick, postLoadingAction]);
    
    const [selectedAnnouncement, setSelectedAnnouncement] = useState<FreightAnnouncement | null>(null);

    const handleOpenDialog = useCallback((type: 'assign' | 'transfer' | 'change', ann: FreightAnnouncement) => {
        setSelectedAnnouncement(ann);
        setDialog(type);
        // اگر dialog assignment باز می‌شود، personal resources را لود کن (اگر نیاز باشد)
        if (type === 'assign' && onOpenAssignmentDialog) {
            onOpenAssignmentDialog(ann);
        }
    }, [onOpenAssignmentDialog]);
    
    const handleCloseDialog = useCallback(() => {
        setSelectedAnnouncement(null);
        setDialog(null);
    }, []);

    useEffect(() => {
        if (dialog !== 'assign' || !selectedAnnouncement) return;
        const fresh = announcements.find((a) => a.id === selectedAnnouncement.id);
        if (fresh) setSelectedAnnouncement(fresh);
    }, [announcements, dialog, selectedAnnouncement?.id]);

    const liveAnnouncements = useMemo(() => {
        const filtered = announcements.filter(a => {
            // همه اعلام‌بارها نمایش داده می‌شوند (فیلتر تاریخ حذف شد)
            // توجه: راننده و خودرو تا زمانی که مجدد در نوبت قرار بگیرند در تابلو اعلام بار می‌مانند
            // (نه تا اتمام تخصیص)

            if (currentUser.role === UserRole.TransportationUser) {
                // ترابری شرکت: بر اساس قانون ارجاع خودکار
                // بستنی: ابتدا به ترابری شرکت، در صورت عدم پوشش به ترابری شخصی
                // پاستوریزه و لبنیات: ابتدا به ترابری شخصی، در صورت عدم پوشش به ترابری شرکت
                
                // Exclude cancelled freight
                if (a.status === FreightAnnouncementStatus.Cancelled) {
                    return false;
                }
                
                // Exclude finalized freight (که تخصیص نهایی شده)
                if (a.status === FreightAnnouncementStatus.Finalized) {
                    return false;
                }
                
                const allowedStatuses = [
                    FreightAnnouncementStatus.PendingCompanyAssignment,
                    FreightAnnouncementStatus.PendingPersonalAssignment,
                    FreightAnnouncementStatus.Assigned,
                    FreightAnnouncementStatus.InTransit,
                ];
                // Also check for English status values (for backward compatibility)
                const englishStatuses = ['Assigned', 'InTransit'];
                const isAllowed = allowedStatuses.includes(a.status) || englishStatuses.includes(a.status);
                
                // قانون ارجاع خودکار: ترابری شرکت باید بستنی را ببیند و بتواند روی آن عمل کند
                if (isAllowed && (a.lineType === FreightLineType.IceCream || a.lineType === 'IceCream' || a.lineType === 'بستنی')) {
                    // بستنی: ترابری شرکت اولویت دارد - همیشه نمایش داده می‌شود
                    return true;
                } else if (isAllowed && ((a.lineType === FreightLineType.Dairy || a.lineType === 'Dairy' || a.lineType === 'پاستوریزه') || (a.lineType === FreightLineType.Ambient || a.lineType === 'Ambient' || a.lineType === 'لبنیات-فروتلند'))) {
                    // پاستوریزه و لبنیات: ترابری شرکت باید ببیند اما عملیات غیرفعال باشد تا زمانی که ارجاع داده شود
                    return true; // همیشه نمایش داده می‌شود
                }
                
                // همچنین اعلام‌بارهای در انتظار تایید هم باید نمایش داده شوند (برای مشاهده)
                if (a.status === FreightAnnouncementStatus.PendingApproval) {
                    return (a.lineType === FreightLineType.IceCream || a.lineType === 'IceCream' || a.lineType === 'بستنی') ||
                           (a.lineType === FreightLineType.Dairy || a.lineType === 'Dairy' || a.lineType === 'پاستوریزه') ||
                           (a.lineType === FreightLineType.Ambient || a.lineType === 'Ambient' || a.lineType === 'لبنیات-فروتلند');
                }
                
                return false;
            }
            if (isPersonalTransportViewerRole(currentUser.role)) {
                // ترابری شخصی: بر اساس قانون ارجاع خودکار
                // پاستوریزه و لبنیات: ابتدا به ترابری شخصی، در صورت عدم پوشش به ترابری شرکت
                // بستنی: ابتدا به ترابری شرکت، در صورت عدم پوشش به ترابری شخصی
                
                const allowedStatuses = [
                    FreightAnnouncementStatus.PendingCompanyAssignment,
                    FreightAnnouncementStatus.PendingPersonalAssignment,
                    FreightAnnouncementStatus.Assigned,
                    FreightAnnouncementStatus.InTransit,
                    FreightAnnouncementStatus.Finalized,
                ];
                // Also check for English status values (for backward compatibility)
                const englishStatuses = ['Assigned', 'InTransit', 'Finalized'];
                const isAllowed = allowedStatuses.includes(a.status) || englishStatuses.includes(a.status);
                
                // Exclude cancelled freight
                if (a.status === FreightAnnouncementStatus.Cancelled) {
                    return false;
                }
                
                // قانون ارجاع خودکار: ترابری شخصی باید پاستوریزه و لبنیات را ببیند و بتواند روی آن عمل کند
                if (isAllowed && ((a.lineType === FreightLineType.Dairy || a.lineType === 'Dairy' || a.lineType === 'پاستوریزه') || (a.lineType === FreightLineType.Ambient || a.lineType === 'Ambient' || a.lineType === 'لبنیات-فروتلند'))) {
                    // پاستوریزه و لبنیات: ترابری شخصی اولویت دارد - همیشه نمایش داده می‌شود
                    return true;
                } else if (isAllowed && (a.lineType === FreightLineType.IceCream || a.lineType === 'IceCream' || a.lineType === 'بستنی')) {
                    // بستنی: ترابری شخصی باید ببیند اما عملیات غیرفعال باشد تا زمانی که ارجاع داده شود
                    return true; // همیشه نمایش داده می‌شود
                }
                
                return false;
            }
            // Other roles (شامل مالی حمل): اعلام‌بارهای زنده بدون فیلتر شعبه
            const liveStatuses = [
                FreightAnnouncementStatus.PendingCompanyAssignment, 
                FreightAnnouncementStatus.PendingPersonalAssignment, 
                FreightAnnouncementStatus.Assigned,
                FreightAnnouncementStatus.InTransit
            ];
            return liveStatuses.includes(a.status) && 
                   a.status !== FreightAnnouncementStatus.Finalized && 
                   a.status !== FreightAnnouncementStatus.Leftover &&
                   a.status !== FreightAnnouncementStatus.Cancelled;
        });
        
        return filtered.sort(compareByCreatedAtDesc);
    }, [announcements, currentUser]);

    const companyBaleReportRows = useMemo(() => {
        const candidates = selectCompanyBaleReportAnnouncements(liveAnnouncements);
        return buildCompanyBaleReportRows(candidates, { drivers, personalDrivers, vehicles });
    }, [liveAnnouncements, drivers, personalDrivers, vehicles]);

    const tabCounts = useMemo(() => {
        const pendingBill = liveAnnouncements.filter(isPendingBillOfLading).length;
        const byLine = Object.values(FreightLineType).reduce(
            (acc, line) => {
                acc[line] = liveAnnouncements.filter(
                    (a) => matchesFreightLine(a, line) && !isPendingBillOfLading(a)
                ).length;
                return acc;
            },
            {} as Record<FreightLineType, number>
        );
        return { pendingBill, byLine };
    }, [liveAnnouncements]);

    const pendingBolAnnouncements = useMemo(
        () => liveAnnouncements.filter(isPendingBillOfLading),
        [liveAnnouncements]
    );

    const pendingLineCounts = useMemo(() => {
        return Object.values(FreightLineType).reduce(
            (acc, line) => {
                acc[line] = pendingBolAnnouncements.filter((a) => matchesFreightLine(a, line)).length;
                return acc;
            },
            {} as Record<FreightLineType, number>
        );
    }, [pendingBolAnnouncements]);

    const pendingForSubLine = useMemo(
        () => pendingBolAnnouncements.filter((a) => matchesFreightLine(a, pendingSubLine)),
        [pendingBolAnnouncements, pendingSubLine]
    );

    const pendingDayTabs = useMemo(() => {
        const days = new Set<number>();
        pendingForSubLine.forEach((ann) => {
            const age = getPendingBillAgeDays(ann);
            if (age !== null && age >= 0) days.add(age);
        });
        return Array.from(days).sort((a, b) => a - b);
    }, [pendingForSubLine]);

    const handlePendingSubLineClick = useCallback(
        (line: FreightLineType) => {
            setPendingSubLine(line);
        },
        [setPendingSubLine]
    );

    useEffect(() => {
        if (!isPendingBillOfLadingTab(activeLine)) return;
        if (pendingDayTabs.length === 0) return;
        if (!pendingDayTabs.includes(pendingDayOffset)) {
            setPendingDayOffset(pendingDayTabs[0]);
        }
    }, [activeLine, pendingSubLine, pendingDayTabs, pendingDayOffset]);

    const filteredAnnouncements = useMemo(() => {
        let list: FreightAnnouncement[];
        if (isPendingBillOfLadingTab(activeLine)) {
            list = pendingBolAnnouncements.filter((a) => matchesFreightLine(a, pendingSubLine));
            if (pendingDayTabs.length > 0) {
                list = list.filter((a) => getPendingBillAgeDays(a) === pendingDayOffset);
            }
        } else if (
            activeLine === FreightLineType.IceCream &&
            iceCreamOpenLoadingPane
        ) {
            list = iceCreamOpenLoadingAnnouncements.filter((a) => isIceCreamOpenLoadingRow(a));
        } else {
            list = liveAnnouncements.filter(
                (a) => matchesFreightLine(a, activeLine as FreightLineType) && !isPendingBillOfLading(a)
            );
        }
        if (activeLine === FreightLineType.IceCream && !isPendingBillOfLadingTab(activeLine)) {
            list = sortByIceCreamDisplayOrder(list);
        }
        return list;
    }, [liveAnnouncements, iceCreamOpenLoadingAnnouncements, iceCreamOpenLoadingPane, activeLine, pendingBolAnnouncements, pendingSubLine, pendingDayOffset, pendingDayTabs]);

    const dairyWeekDayTabs = useMemo(() => {
        if (activeLine !== FreightLineType.Dairy || isPendingBillOfLadingTab(activeLine)) {
            return [] as DairyWeekDayTab[];
        }
        const dairyList = liveAnnouncements.filter(
            (a) => matchesFreightLine(a, FreightLineType.Dairy) && !isPendingBillOfLading(a)
        );
        const present = new Set<DairyWeekDayTab>();
        let hasUnassigned = false;
        dairyList.forEach((ann) => {
            const day = getAnnouncementWeekDay(ann);
            if (day) present.add(day);
            else hasUnassigned = true;
        });
        const ordered = ANNOUNCEMENT_WEEK_DAYS.filter((d) => present.has(d));
        if (hasUnassigned) ordered.push(ANNOUNCEMENT_WEEK_DAY_UNASSIGNED);
        return ordered;
    }, [liveAnnouncements, activeLine]);

    const dairyWeekDayCounts = useMemo(() => {
        const counts = {} as Record<string, number>;
        if (activeLine !== FreightLineType.Dairy || isPendingBillOfLadingTab(activeLine)) return counts;
        liveAnnouncements
            .filter((a) => matchesFreightLine(a, FreightLineType.Dairy) && !isPendingBillOfLading(a))
            .forEach((ann) => {
                const day = getAnnouncementWeekDay(ann) || ANNOUNCEMENT_WEEK_DAY_UNASSIGNED;
                counts[day] = (counts[day] || 0) + 1;
            });
        return counts;
    }, [liveAnnouncements, activeLine]);

    useEffect(() => {
        if (activeLine !== FreightLineType.Dairy || isPendingBillOfLadingTab(activeLine)) {
            setDairyWeekDayTab(null);
            return;
        }
        if (dairyWeekDayTabs.length === 0) {
            setDairyWeekDayTab(null);
            return;
        }
        if (!dairyWeekDayTab || !dairyWeekDayTabs.includes(dairyWeekDayTab)) {
            setDairyWeekDayTab(dairyWeekDayTabs[0]);
        }
    }, [activeLine, dairyWeekDayTabs, dairyWeekDayTab]);

    const dairyDayFilteredAnnouncements = useMemo(() => {
        if (activeLine !== FreightLineType.Dairy || isPendingBillOfLadingTab(activeLine)) {
            return filteredAnnouncements;
        }
        if (!dairyWeekDayTab || dairyWeekDayTabs.length === 0) {
            return filteredAnnouncements;
        }
        return filteredAnnouncements.filter((ann) => {
            const day = getAnnouncementWeekDay(ann);
            if (dairyWeekDayTab === ANNOUNCEMENT_WEEK_DAY_UNASSIGNED) return !day;
            return day === dairyWeekDayTab;
        });
    }, [filteredAnnouncements, activeLine, dairyWeekDayTab, dairyWeekDayTabs]);

    const dairyArrangementAnnouncements = useMemo(() => {
        if (activeLine !== FreightLineType.Dairy || isPendingBillOfLadingTab(activeLine)) {
            return [];
        }
        return dairyDayFilteredAnnouncements.filter(isDairyAnnouncementForArrangement);
    }, [activeLine, dairyDayFilteredAnnouncements]);

    const canFinalizeCurrentTab = useMemo(() => {
        if (currentUser.role === 'ادمین' || currentUser.role === 'Admin') return true;
        if (isPendingBillOfLadingTab(activeLine)) {
            return Object.values(finalizePermissions).some(Boolean);
        }
        return Boolean(finalizePermissions[activeLine as FreightLineType]);
    }, [activeLine, currentUser.role, finalizePermissions]);

    const handleFinalizeClick = useCallback(
        (idsToFinalize: string[]) => {
            if (idsToFinalize.length === 0) {
                alert('اعلام باری برای اتمام تخصیص انتخاب نشده است.');
                return;
            }
            const groups = new Map<string, string[]>();
            for (const id of idsToFinalize) {
                const ann = announcements.find((a) => a.id === id);
                if (!ann) continue;
                const backendLine = lineTypeFromAnnouncement(ann);
                if (!groups.has(backendLine)) groups.set(backendLine, []);
                groups.get(backendLine)!.push(id);
            }
            if (groups.size <= 1) {
                const onlyLine = groups.keys().next().value;
                onFinalize(idsToFinalize, onlyLine);
                setSelectedIds(new Set());
                return;
            }
            void (async () => {
                for (const [backendLine, ids] of groups) {
                    await onFinalize(ids, backendLine);
                }
                setSelectedIds(new Set());
            })();
        },
        [announcements, onFinalize]
    );
    
    const handleSelectRow = (id: string) => {
        setSelectedIds(prev => {
            const newSet = new Set(prev);
            if (newSet.has(id)) newSet.delete(id);
            else newSet.add(id);
            return newSet;
        });
    };

    const buildVisibleColumns = useCallback((columnMode: 'compact' | 'full') => {
        const lineForColumns = isPendingBillOfLadingTab(activeLine)
            ? FreightLineType.Dairy
            : (activeLine as FreightLineType);

        // Extra transport columns (for both modes, position differs)
        const showVehicleCode = shouldShowVehicleCodeColumn(activeLine);
        const showCarrierColumn =
            isPendingBillOfLadingTab(activeLine) ||
            activeLine === FreightLineType.Dairy ||
            activeLine === FreightLineType.Ambient;
        const extraCols = [
            ...(showCarrierColumn
                ? [{ header: 'باربری', render: (ann: FreightAnnouncement) => getCarrierName(ann, props.personalDrivers) }]
                : []),
            { header: 'نام راننده', render: (ann: FreightAnnouncement) => getAssignedDriverDisplayName(ann, props.drivers, props.personalDrivers) },
            { header: 'نام راننده کمکی', render: (ann: FreightAnnouncement) => getHelperDriverDisplayName(ann, props.drivers) },
            { header: 'تماس راننده', render: (ann: FreightAnnouncement) => <span className="font-mono">{getAssignedDriverContact(ann, props.drivers, props.personalDrivers)}</span> },
            ...(showVehicleCode
                ? [{
                    header: 'کد خودرو',
                    render: (ann: FreightAnnouncement) => (
                        <span className="font-mono">
                            {getAssignedVehicleCode(ann, props.vehicles)}
                        </span>
                    ),
                }]
                : []),
            { header: 'پلاک خودرو', render: (ann: FreightAnnouncement) => <span className="font-mono">{getAssignedVehiclePlate(ann, props.vehicles, props.personalVehicles)}</span> },
            { header: 'شماره بارنامه', render: (ann: FreightAnnouncement) => (ann.billOfLadingNumber || '').trim() || '-' },
            { header: TOTAL_FREIGHT_HEADER, render: (ann: FreightAnnouncement) => formatTotalFreightCost(ann.totalFreightCost) },
            ...personalTariffColumns,
            { header: 'توضیحات', render: (ann: FreightAnnouncement) => ann.notes || '-' },

        ];

        // تب «در انتظار بارنامه»: ستون‌ها مطابق همان تب در پیگیری زنده (+ ستون‌های تخصیص)
        if (isPendingBillOfLadingTab(activeLine)) {
            if (pendingSubLine === FreightLineType.IceCream) {
                const base = [
                    { header: 'ردیف', render: (_: any, idx: number) => idx + 1 },
                    { header: 'کارمند اعلام‌کننده', render: (ann: any) => <span className="text-slate-700">{(getAnnouncementCreatorLabel(ann))}</span> },
                    { header: 'نوع خودرو', render: (ann: FreightAnnouncement) => ann.vehicleType },
                    { header: 'نوع نماینده', render: (ann: FreightAnnouncement) => formatRepresentativeType(ann.representativeType) },
                    { header: 'مقصد', render: (ann: FreightAnnouncement) =>
                        withReannounceBadge(
                            ann,
                            <span className="text-blue-600 font-semibold">{getDestinationCitiesLabel(ann)}</span>
                        ) },
                    { header: 'نام نماینده', render: (ann: FreightAnnouncement) => getAnnouncementRepDisplayLabel(ann) },
                    { header: 'مبدا', render: (ann: FreightAnnouncement) => ann.originCity || '-' },
                    { header: 'برند', render: (ann: FreightAnnouncement) => ann.brand || '-' },
                    { header: 'محصولات', render: (ann: FreightAnnouncement) => ann.products?.join(', ') || '-' },
                    { header: 'کارتن', render: (ann: FreightAnnouncement) => ann.cartonCount ?? '-' },
                    { header: 'پالت', render: (ann: FreightAnnouncement) => ann.palletCount ?? '-' },
                    { header: 'ارزش بار (ریال)', render: (ann: FreightAnnouncement) => (ann.cargoValue || 0).toLocaleString('fa-IR') },
                    { header: 'اولویت', render: (ann: FreightAnnouncement) => ({ low: 'کم اهمیت', normal: 'عادی', high: 'فوری' } as any)[ann.priority || 'normal'] },
                    { header: 'تاریخ اعلام بار', render: (ann: FreightAnnouncement) => <span>{formatJalaliDateTime(ann.createdAt)}</span> },
                    { header: 'تاریخ تحویل بار', render: (ann: FreightAnnouncement) => <span className="text-green-600">{(ann as any).deliveryDate || '-'}</span> },
                ];
                return [...base, ...extraCols];
            }

            if (pendingSubLine === FreightLineType.Dairy) {
                const base = [
                    { header: 'ردیف', render: (_: any, idx: number) => idx + 1 },
                    { header: 'کارمند اعلام‌کننده', render: (ann: any) =>
                        renderDairyCompactText((getAnnouncementCreatorLabel(ann))) },
                    { header: 'نوع خودرو', render: (ann: FreightAnnouncement) => renderVehicleTypeCell(ann) },
                    { header: 'مبدا بارگیری', render: (ann: FreightAnnouncement) =>
                        renderDairyCompactText(ann.originCity || '-') },
                    { header: 'کل تناژ (کیلوگرم)', render: (ann: FreightAnnouncement) => formatTotalTonnageFromDestinations(ann.destinations) },
                    { header: DAIRY_DESTINATIONS_HEADER, render: (ann: FreightAnnouncement) =>
                        withReannounceBadge(ann, renderDairyCompactDestinations(ann)) },
                    {
                        header: DAIRY_DEST_FREIGHT_EXCEL_HEADER,
                        excelOnly: true,
                        render: (ann: FreightAnnouncement) => formatDairyDestinationFreightCostsText(ann),
                    },
                    { header: 'ارزش بار (ریال)', render: (ann: FreightAnnouncement) => (ann.cargoValue || 0).toLocaleString('fa-IR') },
                    { header: 'تاریخ تحویل', render: (ann: FreightAnnouncement) => renderDairyDeliveryDatesCell(ann) },
                    { header: 'تاریخ اعلام بار', render: (ann: FreightAnnouncement) => <span>{formatJalaliDateTime(ann.createdAt)}</span> },
                ];
                return [...base, ...extraCols];
            }

            if (pendingSubLine === FreightLineType.Ambient) {
                const base = [
                    { header: 'ردیف', render: (_: any, idx: number) => idx + 1 },
                    { header: 'کارمند اعلام‌کننده', render: (ann: any) => <span className="text-slate-700">{(getAnnouncementCreatorLabel(ann))}</span> },
                    {
                        header: 'محصولات',
                        render: (ann: FreightAnnouncement) => (
                            <span className="text-xs text-slate-700 whitespace-normal">
                                {formatAnnouncementDestinationProductsLabel(ann)}
                            </span>
                        ),
                    },
                    { header: 'نوع خودرو', render: (ann: FreightAnnouncement) => renderVehicleTypeCell(ann) },
                    { header: 'مبدا بارگیری', render: (ann: FreightAnnouncement) => ann.originCity || '-' },
                    { header: 'برند', render: (ann: FreightAnnouncement) => ann.brand || '-' },
                    { header: 'کل تناژ (کیلوگرم)', render: (ann: FreightAnnouncement) => formatTotalTonnageFromDestinations(ann.destinations) },
                    { header: 'مقاصد', render: (ann: FreightAnnouncement) =>
                        withReannounceBadge(ann, renderDairyAmbientDestinationChips(ann)) },
                    {
                        header: DAIRY_DEST_FREIGHT_EXCEL_HEADER,
                        excelOnly: true,
                        render: (ann: FreightAnnouncement) => formatDairyDestinationFreightCostsText(ann),
                    },
                    { header: 'ارزش بار (ریال)', render: (ann: FreightAnnouncement) => (ann.cargoValue || 0).toLocaleString('fa-IR') },
                    { header: 'ساعت حضور', render: (ann: FreightAnnouncement) => ann.platformArrivalTime || '-' },
                    { header: 'تاریخ اعلام بار', render: (ann: FreightAnnouncement) => <span>{formatJalaliDateTime(ann.createdAt)}</span> },
                ];
                return [...base, ...extraCols];
            }

            const pendingBase = [
                { header: 'ردیف', render: (_: any, idx: number) => idx + 1 },
                { header: 'کارمند اعلام‌کننده', render: (ann: any) => <span className="text-slate-700">{(getAnnouncementCreatorLabel(ann))}</span> },
                { header: 'نوع خودرو', render: (ann: FreightAnnouncement) => ann.vehicleType },
                { header: 'کل تناژ (کیلوگرم)', render: (ann: FreightAnnouncement) => formatTotalTonnageFromDestinations(ann.destinations) },
                { header: 'مبدا بارگیری', render: (ann: FreightAnnouncement) => ann.originCity || '-' },
                {
                    header: 'مقاصد',
                    render: (ann: FreightAnnouncement) => (
                        <div className="flex flex-col text-xs space-y-1">
                            {ann.destinations.map((d, i) => (
                                <div key={d.id || i} className="flex items-center justify-center gap-2 flex-wrap">
                                    <span className="bg-slate-200 text-slate-700 rounded-full w-4 h-4 flex items-center justify-center text-[10px] font-bold">{i + 1}</span>
                                    <span className="font-semibold text-slate-800">{d.city}</span>
                                </div>
                            ))}
                        </div>
                    ),
                },
                { header: 'ارزش بار (ریال)', render: (ann: FreightAnnouncement) => (ann.cargoValue || 0).toLocaleString('fa-IR') },
                { header: 'تاریخ بارگیری', render: (ann: FreightAnnouncement) => <span>{formatJalali(ann.loadingDate)}</span> },
            ];
            return [...pendingBase, ...extraCols];
        }

        // Ice Cream: mirror planner order, then extras
        if (activeLine === FreightLineType.IceCream) {
            const base = [
                { header: 'ردیف', render: (_: any, idx: number) => idx + 1 },
                { header: 'کارمند اعلام‌کننده', render: (ann: any) => <span className="text-slate-700">{(getAnnouncementCreatorLabel(ann))}</span> },
                { header: 'نوع خودرو', render: (ann: FreightAnnouncement) => ann.vehicleType },
                { header: 'نوع نماینده', render: (ann: FreightAnnouncement) => formatRepresentativeType(ann.representativeType) },
                { header: 'مقصد', render: (ann: FreightAnnouncement) =>
                    withReannounceBadge(
                        ann,
                        <span className="text-blue-600 font-semibold">{getDestinationCitiesLabel(ann)}</span>
                    ) },
                { header: 'نام نماینده', render: (ann: FreightAnnouncement) => getAnnouncementRepDisplayLabel(ann) },
                { header: 'مبدا', render: (ann: FreightAnnouncement) => ann.originCity || '-' },
                { header: 'برند', render: (ann: FreightAnnouncement) => ann.brand || '-' },
                { header: 'محصولات', render: (ann: FreightAnnouncement) => ann.products?.join(', ') || '-' },
                { header: 'کارتن', render: (ann: FreightAnnouncement) => ann.cartonCount ?? '-' },
                { header: 'پالت', render: (ann: FreightAnnouncement) => ann.palletCount ?? '-' },
                { header: 'ارزش بار (ریال)', render: (ann: FreightAnnouncement) => (ann.cargoValue || 0).toLocaleString('fa-IR') },
                { header: 'اولویت', render: (ann: FreightAnnouncement) => ({ low: 'کم اهمیت', normal: 'عادی', high: 'فوری' } as any)[ann.priority || 'normal'] },
                { header: 'تاریخ اعلام بار', render: (ann: FreightAnnouncement) => <span>{formatJalaliDateTime(ann.createdAt)}</span> },
                { header: 'تاریخ تحویل بار', render: (ann: FreightAnnouncement) => <span className="text-green-600">{(ann as any).deliveryDate || '-'}</span> },
            ];
            return [...base, ...extraCols];
        }

        // Dairy compact: mirror planner (kg), then extras
        if (lineForColumns === FreightLineType.Dairy && columnMode === 'compact' && activeLine === FreightLineType.Dairy) {
            const base = [
                { header: 'ردیف', render: (_: any, idx: number) => idx + 1 },
                { header: 'کارمند اعلام‌کننده', render: (ann: any) =>
                    renderDairyCompactText((getAnnouncementCreatorLabel(ann))) },
                { header: 'نوع خودرو', render: (ann: FreightAnnouncement) => renderVehicleTypeCell(ann) },
                { header: 'مبدا بارگیری', render: (ann: FreightAnnouncement) =>
                    renderDairyCompactText(ann.originCity || '-') },
                { header: 'کل تناژ (کیلوگرم)', render: (ann: FreightAnnouncement) => formatTotalTonnageFromDestinations(ann.destinations) },
                { header: DAIRY_DESTINATIONS_HEADER, render: (ann: FreightAnnouncement) =>
                    withReannounceBadge(ann, renderDairyCompactDestinations(ann)) },
                {
                    header: DAIRY_DEST_FREIGHT_EXCEL_HEADER,
                    excelOnly: true,
                    render: (ann: FreightAnnouncement) => formatDairyDestinationFreightCostsText(ann),
                },
                { header: 'ارزش بار (ریال)', render: (ann: FreightAnnouncement) => (ann.cargoValue || 0).toLocaleString('fa-IR') },
                { header: 'تاریخ تحویل', render: (ann: FreightAnnouncement) => renderDairyDeliveryDatesCell(ann) },
                { header: 'تاریخ اعلام بار', render: (ann: FreightAnnouncement) => <span>{formatJalaliDateTime(ann.createdAt)}</span> },
                // { header: 'وضعیت', render: (ann: FreightAnnouncement) => <span className={`px-2 py-1 rounded-full text-xs font-semibold whitespace-nowrap ${statusStyles[ann.status]}`}>{ann.status}</span> },
                            ];
            return [...base, ...extraCols];
        }

        // Ambient compact: mirror Dairy compact order, then extras
        if (activeLine === FreightLineType.Ambient && columnMode === 'compact') {
            const base = [
                { header: 'ردیف', render: (_: any, idx: number) => idx + 1 },
                { header: 'کارمند اعلام‌کننده', render: (ann: any) => <span className="text-slate-700">{(getAnnouncementCreatorLabel(ann))}</span> },
                {
                    header: 'محصولات',
                    render: (ann: FreightAnnouncement) => (
                        <span className="text-xs text-slate-700 whitespace-normal">
                            {formatAnnouncementDestinationProductsLabel(ann)}
                        </span>
                    ),
                },
                { header: 'نوع خودرو', render: (ann: FreightAnnouncement) => renderVehicleTypeCell(ann) },
                { header: 'مبدا بارگیری', render: (ann: FreightAnnouncement) => ann.originCity || '-' },
                { header: 'برند', render: (ann: FreightAnnouncement) => ann.brand || '-' },
                { header: 'کل تناژ (کیلوگرم)', render: (ann: FreightAnnouncement) => formatTotalTonnageFromDestinations(ann.destinations) },
                { header: 'مقاصد', render: (ann: FreightAnnouncement) =>
                    withReannounceBadge(ann, renderDairyAmbientDestinationChips(ann)) },
                {
                    header: DAIRY_DEST_FREIGHT_EXCEL_HEADER,
                    excelOnly: true,
                    render: (ann: FreightAnnouncement) => formatDairyDestinationFreightCostsText(ann),
                },
                { header: 'ارزش بار (ریال)', render: (ann: FreightAnnouncement) => (ann.cargoValue || 0).toLocaleString('fa-IR') },
                { header: 'تاریخ تحویل', render: (ann: FreightAnnouncement) => renderDairyDeliveryDatesCell(ann) },
                { header: 'تاریخ اعلام بار', render: (ann: FreightAnnouncement) => <span>{formatJalaliDateTime(ann.createdAt)}</span> },
                // { header: 'وضعیت', render: (ann: FreightAnnouncement) => <span className={`px-2 py-1 rounded-full text-xs font-semibold whitespace-nowrap ${statusStyles[ann.status]}`}>{ann.status}</span> },
            ];
            return [...base, ...extraCols];
        }

        // Dairy full: common columns order then extras; destinations are rendered separately
        if (activeLine === FreightLineType.Dairy && columnMode === 'full') {
            const base = [
                { header: 'ردیف', render: (_: any, idx: number) => idx + 1 },
                { header: 'کارمند اعلام‌کننده', render: (ann: any) => <span className="text-slate-700">{(getAnnouncementCreatorLabel(ann))}</span> },
                { header: 'نوع خودرو', render: (ann: FreightAnnouncement) => renderVehicleTypeCell(ann) },
                { header: 'مبدا بارگیری', render: (ann: FreightAnnouncement) => ann.originCity || '-' },
                { header: 'کل تناژ (کیلوگرم)', render: (ann: FreightAnnouncement) => formatTotalTonnageFromDestinations(ann.destinations) },
                { header: 'ارزش بار (ریال)', render: (ann: FreightAnnouncement) => (ann.cargoValue || 0).toLocaleString('fa-IR') },
                { header: 'تاریخ تحویل', render: (ann: FreightAnnouncement) => renderDairyDeliveryDatesCell(ann) },
                { header: 'تاریخ اعلام بار', render: (ann: FreightAnnouncement) => <span>{formatJalaliDateTime(ann.createdAt)}</span> },
                // { header: 'وضعیت', render: (ann: FreightAnnouncement) => <span className={`px-2 py-1 rounded-full text-xs font-semibold whitespace-nowrap ${statusStyles[ann.status]}`}>{ann.status}</span> },
            ];
            return [...base, ...extraCols];
        }

        // Ambient full: mirror Dairy full
        if (activeLine === FreightLineType.Ambient && columnMode === 'full') {
            const base = [
                { header: 'ردیف', render: (_: any, idx: number) => idx + 1 },
                { header: 'کارمند اعلام‌کننده', render: (ann: any) => <span className="text-slate-700">{(getAnnouncementCreatorLabel(ann))}</span> },
                {
                    header: 'محصولات',
                    render: (ann: FreightAnnouncement) => (
                        <span className="text-xs text-slate-700 whitespace-normal">
                            {formatAnnouncementDestinationProductsLabel(ann)}
                        </span>
                    ),
                },
                { header: 'نوع خودرو', render: (ann: FreightAnnouncement) => renderVehicleTypeCell(ann) },
                { header: 'مبدا بارگیری', render: (ann: FreightAnnouncement) => ann.originCity || '-' },
                { header: 'برند', render: (ann: FreightAnnouncement) => ann.brand || '-' },
                { header: 'کل تناژ (کیلوگرم)', render: (ann: FreightAnnouncement) => formatTotalTonnageFromDestinations(ann.destinations) },
                { header: 'ارزش بار (ریال)', render: (ann: FreightAnnouncement) => (ann.cargoValue || 0).toLocaleString('fa-IR') },
                { header: 'تاریخ تحویل', render: (ann: FreightAnnouncement) => renderDairyDeliveryDatesCell(ann) },
                { header: 'تاریخ اعلام بار', render: (ann: FreightAnnouncement) => <span>{formatJalaliDateTime(ann.createdAt)}</span> },
                // { header: 'وضعیت', render: (ann: FreightAnnouncement) => <span className={`px-2 py-1 rounded-full text-xs font-semibold whitespace-nowrap ${statusStyles[ann.status]}`}>{ann.status}</span> },
            ];
            return [...base, ...extraCols];
        }

        // Default fallback
        const colsAll = columnsConfig(columnMode);
        const cols = colsAll.filter(c => c.display(lineForColumns)).filter(c => c.header !== 'کد اعلام بار');
        return [...cols, ...extraCols];
    }, [activeLine, pendingSubLine, columnsConfig, renderVehicleTypeCell, personalTariffColumns, props]);

    const allColumns = useMemo(() => buildVisibleColumns(viewMode), [buildVisibleColumns, viewMode]);

    const visibleColumns = useMemo(
        () =>
            canToggleTableColumns
                ? allColumns.filter((col: any) => !hiddenColumnHeaders.has(col.header) && !col.excelOnly)
                : allColumns.filter((col: any) => !col.excelOnly),
        [allColumns, hiddenColumnHeaders, canToggleTableColumns]
    );

    const toggleColumnVisibility = useCallback((header: string) => {
        setHiddenColumnHeaders((prev) => {
            const next = new Set(prev);
            if (next.has(header)) next.delete(header);
            else next.add(header);
            return next;
        });
    }, []);

    const resetColumnVisibility = useCallback(() => {
        setHiddenColumnHeaders(new Set());
    }, []);

    const getColumnCellClass = useCallback(
        (header: string) => (isDairyCompactTable ? DAIRY_COMPACT_COLUMN_CLASSES[header] || '' : ''),
        [isDairyCompactTable]
    );

    const displayAnnouncements = useMemo(() => {
        const ordered = applyTransportLiveDisplayOrder(dairyDayFilteredAnnouncements, {
            activeLine,
            role: currentUser.role,
            iceCreamViewMode: iceCreamOpenLoadingPane ? 'planning' : (isTransportUser ? iceCreamViewMode : 'planning'),
            hideReferred: iceCreamOpenLoadingPane ? false : (isTransportUser ? hideReferred : false),
        });
        const filtered = applyTransportLiveFilters(ordered, {
            columnFilters,
            quickSearch,
            columns: visibleColumns,
        });
        return applyTransportLiveSort(filtered, {
            sortColumn,
            sortDirection,
            columns: visibleColumns,
        });
    }, [
        dairyDayFilteredAnnouncements,
        activeLine,
        currentUser.role,
        isTransportUser,
        iceCreamViewMode,
        iceCreamOpenLoadingPane,
        hideReferred,
        columnFilters,
        quickSearch,
        visibleColumns,
        sortColumn,
        sortDirection,
    ]);

    /** بستنی + نمای من + پنهان ارجاع‌شده: اکسل همان ردیف‌های visible جدول */
    const excelExportAnnouncements = useMemo(() => {
        const matchVisibleMyView =
            activeLine === FreightLineType.IceCream &&
            !isPendingBillOfLadingTab(activeLine) &&
            isTransportUser &&
            iceCreamViewMode === 'my' &&
            hideReferred;
        return matchVisibleMyView ? displayAnnouncements : dairyDayFilteredAnnouncements;
    }, [
        activeLine,
        isTransportUser,
        iceCreamViewMode,
        hideReferred,
        displayAnnouncements,
        dairyDayFilteredAnnouncements,
    ]);

    const handleSort = useCallback((header: string) => {
        if (header === 'عملیات') return;
        setSortColumn((prev) => {
            if (prev === header) {
                setSortDirection((d) => (d === 'asc' ? 'desc' : 'asc'));
                return header;
            }
            setSortDirection('asc');
            return header;
        });
    }, []);

    const renderSortableHeader = useCallback(
        (header: string) => (
            <button
                type="button"
                onClick={() => handleSort(header)}
                className="inline-flex items-center justify-center gap-0.5 w-full hover:text-sky-700 focus:outline-none focus:text-sky-700"
                title="مرتب‌سازی"
            >
                <span>{header}</span>
                {sortColumn === header ? (
                    <span className="text-sky-600 text-[10px]">{sortDirection === 'asc' ? '▲' : '▼'}</span>
                ) : (
                    <span className="text-slate-300 text-[10px]">⇅</span>
                )}
            </button>
        ),
        [handleSort, sortColumn, sortDirection]
    );

    const activeFilterCount = useMemo(
        () => countActiveFilters({ columnFilters, quickSearch }),
        [columnFilters, quickSearch]
    );

    const clearAllFilters = useCallback(() => {
        setColumnFilters({});
        setQuickSearch('');
        setSortColumn(null);
        setSortDirection('asc');
    }, []);

    const handleBulkForward = useCallback(async () => {
        if (selectedIds.size === 0) {
            alert('حداقل یک ردیف را انتخاب کنید.');
            return;
        }

        const isCarrierBulk =
            isAmbientPersonalReferTab && onReferToCarrier && (onReferToCarrierBulk || onReferToCarrier);

        const eligible = displayAnnouncements.filter((a) => {
            if (!selectedIds.has(a.id)) return false;
            if (isCarrierBulk) {
                return (
                    canTransportForward(a, currentUser.role) &&
                    !isWithCarrierHandoff(a) &&
                    !a.assignedDriverId
                );
            }
            return canTransportForward(a, currentUser.role);
        });

        if (eligible.length === 0) {
            alert('هیچ‌کدام از ردیف‌های انتخاب‌شده واجد شرایط ارجاع نیستند.');
            return;
        }
        const skipped = selectedIds.size - eligible.length;
        const msg =
            skipped > 0
                ? `${eligible.length} بار ارجاع شود؟ (${skipped} مورد واجد شرایط نبود)`
                : `${eligible.length} بار ارجاع شود؟`;
        if (!confirm(msg)) return;

        if (isCarrierBulk) {
            setReferDialogAnns(eligible);
            setSelectedIds(new Set());
            return;
        }

        await onForward(eligible.map((a) => a.id));
        setSelectedIds(new Set());
    }, [
        selectedIds,
        displayAnnouncements,
        currentUser.role,
        onForward,
        isAmbientPersonalReferTab,
        onReferToCarrier,
        onReferToCarrierBulk,
    ]);

    const handleBulkCarrierComplete = useCallback(async () => {
        if (!onCarrierComplete && !onCarrierCompleteBulk) return;
        if (selectedIds.size === 0) {
            alert('حداقل یک ردیف را انتخاب کنید.');
            return;
        }

        const eligible = displayAnnouncements.filter(
            (a) =>
                selectedIds.has(a.id) &&
                isWithCarrierHandoff(a) &&
                a.status === FreightAnnouncementStatus.Assigned &&
                hasDriverAndVehicleAssigned(a)
        );

        if (eligible.length === 0) {
            alert('هیچ‌کدام از ردیف‌های انتخاب‌شده واجد شرایط اتمام نیستند (باید تخصیص‌شده باشند).');
            return;
        }

        const skipped = selectedIds.size - eligible.length;
        const msg =
            skipped > 0
                ? `${eligible.length.toLocaleString('fa-IR')} بار اتمام شود؟ (${skipped.toLocaleString('fa-IR')} مورد واجد شرایط نبود)`
                : `${eligible.length.toLocaleString('fa-IR')} بار اتمام و برگشت به ترابری شخصی شود؟`;
        if (!confirm(msg)) return;

        const ids = eligible.map((a) => a.id);
        if (onCarrierCompleteBulk) {
            await onCarrierCompleteBulk(ids);
        } else if (onCarrierComplete) {
            for (const id of ids) {
                await onCarrierComplete(id);
            }
        }
        setSelectedIds(new Set());
    }, [selectedIds, displayAnnouncements, onCarrierComplete, onCarrierCompleteBulk]);

    const handleBulkCancelCarrierRefer = useCallback(async () => {
        if (!onCancelCarrierRefer) return;
        if (selectedIds.size === 0) {
            alert('حداقل یک ردیف را انتخاب کنید.');
            return;
        }

        const eligible = displayAnnouncements.filter(
            (a) =>
                selectedIds.has(a.id) &&
                isAmbientPersonalReferTab &&
                canPersonalCancelCarrierRefer(a)
        );

        if (eligible.length === 0) {
            alert('هیچ‌کدام از ردیف‌های انتخاب‌شده واجد شرایط لغو ارجاع نیستند.');
            return;
        }

        const skipped = selectedIds.size - eligible.length;
        const msg =
            skipped > 0
                ? `ارجاع ${eligible.length} بار لغو شود؟ (${skipped} مورد واجد شرایط نبود)`
                : `ارجاع ${eligible.length} بار به باربری لغو شود؟`;
        if (!confirm(msg)) return;

        let successCount = 0;
        for (const ann of eligible) {
            try {
                await onCancelCarrierRefer(ann.id, { skipConfirm: true });
                successCount += 1;
            } catch {
                /* alert shown in handler */
            }
        }
        setSelectedIds(new Set());
        if (successCount === eligible.length) {
            alert(`${successCount.toLocaleString('fa-IR')} ارجاع لغو شد.`);
        } else if (successCount > 0) {
            alert(`${successCount.toLocaleString('fa-IR')} مورد لغو شد؛ بقیه ناموفق بودند.`);
        }
    }, [selectedIds, displayAnnouncements, onCancelCarrierRefer, isAmbientPersonalReferTab]);

    const isFullDairyAmbient =
        viewMode === 'full' &&
        !isPendingBillOfLadingTab(activeLine) &&
        [FreightLineType.Dairy, FreightLineType.Ambient].includes(activeLine as FreightLineType);
    const isFullDairy = isFullDairyAmbient && activeLine === FreightLineType.Dairy;
    const fullDestSubColCount = isFullDairy ? 9 : 6;
    const fullDestSubHeaders = isFullDairy
        ? ['نوع برند', 'کد LIS', 'محصولات', 'نماینده', 'مقصد', 'تناژ', 'تاریخ تحویل', 'ساعت تخلیه', 'کرایه (ریال)']
        : ['نماینده', 'مقصد', 'تناژ', 'تاریخ تحویل', 'ساعت تخلیه', 'کرایه (ریال)'];
    const fullDestSlotCount = fullDestinationSlotCount(isFullDairy);
    const fullDestTotalCols = fullDestSubColCount * fullDestSlotCount;
    const commonCols = useMemo(() => visibleColumns, [visibleColumns]);

    const resolveExportColumns = useCallback(
        (mode: 'compact' | 'full') => buildVisibleColumns(mode),
        [buildVisibleColumns]
    );

    /** اکسل کامل پاستوریزه — فقط ستون‌های توافق‌شده + استایل نمونه */
    const buildDairyFullExcelPayload = () => {
        const headers: string[] = [];
        for (let i = 1; i <= 10; i++) {
            headers.push(
                `مقصد ${i} - نماینده`,
                `مقصد ${i} - شهر`,
                `مقصد ${i} - تناژ`,
                `مقصد ${i} - کرایه`,
                `مقصد ${i} - نوع برند`,
                `مقصد ${i} - کد LIS`
            );
        }
        headers.push(
            'پلاک خودرو',
            'کد خودرو',
            'شماره بارنامه',
            'تماس راننده',
            'نام راننده',
            'نام راننده کمکی',
            'نوع خودرو',
            'کل تناژ (کیلوگرم)',
            'تاریخ اعلام بار',
            'ارزش بار (ریال)',
            'کرایه کل (ریال)',
            'کرایه تعرفه (ریال)',
            'توضیحات',
            'کارمند اعلام‌کننده'
        );
        appendWarehouseLoadingExcelHeaders(headers);

        const dash = (v: string) => {
            const t = (v || '').trim();
            return !t || t === '—' || t === '-' ? '' : t;
        };

        const rows: ExcelCellValue[][] = excelExportAnnouncements.map((ann) => {
            const row: ExcelCellValue[] = [];
            for (let i = 0; i < 10; i++) {
                const dest = ann.destinations?.[i];
                if (dest) {
                    const tonnage =
                        dest.tonnage != null && dest.tonnage !== ''
                            ? Number(dest.tonnage)
                            : '';
                    const freightCost =
                        dest.freightCost != null && Number(dest.freightCost) > 0
                            ? Number(dest.freightCost)
                            : '';
                    row.push(
                        resolveDestinationRepTypeLabel(ann, dest),
                        dest.city || '',
                        Number.isFinite(tonnage as number) ? (tonnage as number) : '',
                        freightCost,
                        formatDestinationBrandLabel(dest),
                        dest.lisCode || ''
                    );
                } else {
                    row.push('', '', '', '', '', '');
                }
            }
            const tonnageSum = sumDestinationTonnageKg(ann.destinations);
            row.push(
                dash(getAssignedVehiclePlate(ann, vehicles, props.personalVehicles)),
                dash(getAssignedVehicleCode(ann, vehicles)),
                dash((ann.billOfLadingNumber || '').toString()),
                dash(getAssignedDriverContact(ann, drivers, props.personalDrivers)),
                dash(getAssignedDriverDisplayName(ann, drivers, props.personalDrivers)),
                dash(getHelperDriverDisplayName(ann, drivers)),
                dash((ann.vehicleType || '').toString()),
                tonnageSum > 0 ? tonnageSum : '',
                formatJalaliDateTime(ann.createdAt) || '',
                Number(ann.cargoValue) > 0 ? Number(ann.cargoValue) : '',
                Number(ann.totalFreightCost) > 0 ? Number(ann.totalFreightCost) : '',
                Number(ann.tariffFreightCost) > 0 ? Number(ann.tariffFreightCost) : '',
                ann.notes || '',
                getAnnouncementCreatorLabel(ann) || ''
            );
            row.push(...warehouseLoadingExcelValues(ann));
            return row;
        });

        return { headers, rows };
    };

    // Function to generate Excel export - دقیقاً مطابق جدول frontend با فرمت
    const generateExcelExport = (mode: 'compact' | 'full', XLSX: typeof import('xlsx')) => {
        // پاستوریزه کامل: همان ستون‌های ثابت خروجی استایل‌دار
        if (
            mode === 'full' &&
            activeLine === FreightLineType.Dairy &&
            !isPendingBillOfLadingTab(activeLine)
        ) {
            const { headers: dairyHeaders, rows: dairyRows } = buildDairyFullExcelPayload();
            const headers = ['ردیف', ...dairyHeaders];
            const wsData: any[][] = [
                headers,
                ...dairyRows.map((row, idx) => [idx + 1, ...row]),
            ];
            const wb = XLSX.utils.book_new();
            const ws = XLSX.utils.aoa_to_sheet(wsData);
            ws['!cols'] = headers.map((header) => ({
                wch: Math.min(Math.max(header.length + 2, 10), 50),
            }));
            XLSX.utils.book_append_sheet(wb, ws, 'اعلام بار');
            return wb;
        }

        const applyDairyHiddenColumns =
            mode === 'compact' &&
            ((activeLine === FreightLineType.Dairy && !isPendingBillOfLadingTab(activeLine)) ||
                (isPendingBillOfLadingTab(activeLine) && pendingSubLine === FreightLineType.Dairy));
        const isDairyCompactExcel =
            mode === 'compact' &&
            ((activeLine === FreightLineType.Dairy && !isPendingBillOfLadingTab(activeLine)) ||
                (isPendingBillOfLadingTab(activeLine) && pendingSubLine === FreightLineType.Dairy));
        const hiddenForMode = applyDairyHiddenColumns
            ? mode === viewMode
                ? hiddenColumnHeaders
                : loadTransportLiveHiddenColumns(
                      transportLiveColumnStorageKey(
                          currentUser.id,
                          activeLine,
                          mode,
                          isPendingBillOfLadingTab(activeLine) ? pendingSubLine : undefined
                      )
                  )
            : new Set<string>();
        const visibleCols = resolveExportColumns(mode).filter((col) => !hiddenForMode.has(col.header));
        const isFullDairyAmbientMode =
            mode === 'full' &&
            !isPendingBillOfLadingTab(activeLine) &&
            [FreightLineType.Dairy, FreightLineType.Ambient].includes(activeLine as FreightLineType);
        
        // Get headers - دقیقاً همان ترتیب frontend
        const headers: string[] = [];
        if (canPerformActions) {
            headers.push('انتخاب');
        }
        
        // اضافه کردن headers به ترتیب دقیق frontend
        visibleCols.forEach(col => {
            if (col.header !== 'عملیات') {
                headers.push(col.header);
            }
        });
        
        // برای Full Dairy/Ambient، headers مقاصد را اضافه می‌کنیم (پاستوریزه: برند/LIS/محصولات هم)
        if (isFullDairyAmbientMode) {
            const isFullDairyExport = activeLine === FreightLineType.Dairy;
            for (let i = 1; i <= (isFullDairyExport ? 10 : 4); i++) {
                if (isFullDairyExport) {
                    headers.push(
                        `مقصد ${i} - نوع برند`,
                        `مقصد ${i} - کد LIS`,
                        `مقصد ${i} - محصولات`,
                        `مقصد ${i} - نماینده`,
                        `مقصد ${i} - شهر`,
                        `مقصد ${i} - تناژ`,
                        `مقصد ${i} - تاریخ تحویل`,
                        `مقصد ${i} - ساعت تخلیه`,
                        `مقصد ${i} - کرایه`
                    );
                } else {
                    headers.push(
                        `مقصد ${i} - نماینده`,
                        `مقصد ${i} - شهر`,
                        `مقصد ${i} - تناژ`,
                        `مقصد ${i} - تاریخ تحویل`,
                        `مقصد ${i} - ساعت تخلیه`,
                        `مقصد ${i} - کرایه`
                    );
                }
            }
        }
        
        if (isDairyCompactExcel) {
            const nextHeaders = insertDairyCompactFreightExcelColumn(headers);
            headers.splice(0, headers.length, ...nextHeaders);
        }

        const includeWarehouseLoadingExcel =
            (isDairyCompactExcel || (mode === 'full' && activeLine === FreightLineType.Dairy && !isPendingBillOfLadingTab(activeLine))) ||
            (mode === 'full' && isPendingBillOfLadingTab(activeLine) && pendingSubLine === FreightLineType.Dairy) ||
            (activeLine === FreightLineType.IceCream && !isPendingBillOfLadingTab(activeLine)) ||
            (isPendingBillOfLadingTab(activeLine) && pendingSubLine === FreightLineType.IceCream);
        if (includeWarehouseLoadingExcel) {
            appendWarehouseLoadingExcelHeaders(headers);
        }
        
        // ایجاد workbook و worksheet
        const wb = XLSX.utils.book_new();
        const wsData: any[][] = [];
        
        // اضافه کردن headers
        wsData.push(headers);
        
        // Generate rows - دقیقاً همان ترتیب و محتوای frontend
        excelExportAnnouncements.forEach((ann, idx) => {
            const row: any[] = [];
            
            if (canPerformActions) {
                row.push(''); // Checkbox column
            }
            
            // استفاده از render functions برای استخراج دقیق داده‌ها
            visibleCols.forEach(col => {
                if (col.header !== 'عملیات') {
                    let value: any = '';
                    
                    // بررسی اینکه آیا این ستون عددی است (مثل تناژ، کرایه، ارزش بار)
                    const numericHeaders = ['کرایه', 'ارزش بار', 'کرایه کل', 'تعداد کارتن', 'تعداد پالت', 'مبلغ کرایه', 'کارتن', 'پالت'];
                    const isNumericColumn = numericHeaders.some(h => col.header.includes(h)) && col.header !== DAIRY_DEST_FREIGHT_EXCEL_HEADER;

                    if (col.header === 'کل تناژ (کیلوگرم)' || col.header.includes('کل تناژ')) {
                        const sum = sumDestinationTonnageKg(ann.destinations);
                        row.push(sum > 0 ? sum : '');
                        return;
                    }

                    if (isDairyDestinationsColumn(col.header)) {
                        value =
                            (activeLine === FreightLineType.Dairy ||
                                (isPendingBillOfLadingTab(activeLine) &&
                                    pendingSubLine === FreightLineType.Dairy)) &&
                            mode === 'compact'
                                ? formatDairyCompactDestinationsText(ann)
                                : formatCompactDestinationsForExcel(ann);
                        row.push(value);
                        return;
                    }
                    if (col.header === 'مقصد') {
                        value = getDestinationCitiesLabel(ann);
                        row.push(value);
                        return;
                    }
                    if (col.header === 'توضیحات') {
                        row.push(ann.notes || '');
                        return;
                    }
                    
                    if (col.render) {
                        const rendered = col.render(ann, idx);
                        if (typeof rendered === 'string') {
                            value = rendered;
                        } else if (typeof rendered === 'number') {
                            value = rendered; // عدد را به صورت عدد نگه دار
                        } else if (React.isValidElement(rendered)) {
                            // Extract text from React element - دقیق‌تر
                            value = extractTextFromElement(rendered);
                            // حذف emojis و کاراکترهای خاص
                            value = value.replace(/[📅🕐]/g, '').trim();
                        } else if (Array.isArray(rendered)) {
                            // Handle array of elements (like destinations)
                            value = rendered.map((item: any) => {
                                if (React.isValidElement(item)) {
                                    let text = extractTextFromElement(item);
                                    text = text.replace(/[📅🕐]/g, '').trim();
                                    return text;
                                }
                                return String(item || '');
                            }).join('، ');
                        } else {
                            value = String(rendered || '');
                        }
                    } else {
                        value = (ann as any)[col.header] || '';
                    }
                    
                    // Clean up: فقط HTML tags و emojis را حذف کن
                    if (typeof value === 'string') {
                        value = value.replace(/<[^>]*>/g, '').trim();
                    }
                    
                    // برای ستون‌های عددی، مقدار عددی را استخراج کن
                    if (isNumericColumn) {
                        if (typeof value === 'number') {
                            // اگر قبلاً عدد است، نگه دار
                            value = value;
                        } else if (typeof value === 'string') {
                            // حذف واحدها (تومان، ریال) و جداکننده‌ها و کاراکترهای فارسی
                            // همچنین حذف جداکننده‌های فارسی (،) و انگلیسی (,)
                            const cleaned = value.replace(/[^\d]/g, '');
                            const numValue = parseFloat(cleaned);
                            if (!isNaN(numValue) && numValue > 0) {
                                // مقدار عددی را نگه دار (Excel خودش فرمت می‌کند)
                                value = numValue;
                            } else {
                                value = '';
                            }
                        } else {
                            value = '';
                        }
                    }
                    
                    row.push(value);
                }
            });

            if (isDairyCompactExcel) {
                const freightAlreadyInRow = visibleCols.some((col: any) => col.header === DAIRY_DEST_FREIGHT_EXCEL_HEADER);
                if (!freightAlreadyInRow) {
                    const insertAt = headers.indexOf(DAIRY_DEST_FREIGHT_EXCEL_HEADER);
                    if (insertAt >= 0) {
                        row.splice(insertAt, 0, formatDairyDestinationFreightCostsText(ann));
                    }
                }
            }
            
            // برای Full Dairy/Ambient، مقاصد را اضافه می‌کنیم
            if (isFullDairyAmbientMode) {
                const isFullDairyExport = activeLine === FreightLineType.Dairy;
                for (let i = 0; i < (isFullDairyExport ? 10 : 4); i++) {
                    const dest = ann.destinations[i];
                    if (dest) {
                        const repType = resolveDestinationRepTypeLabel(ann, dest);
                        const tonnage = dest.tonnage != null && dest.tonnage !== ''
                            ? Number(dest.tonnage)
                            : '';
                        const deliveryDate = (dest as any).deliveryDate || '';
                        const unloadTime = dest.unloadTime || '';
                        const freightCost = dest.freightCost ? Number(dest.freightCost) : '';
                        if (isFullDairyExport) {
                            row.push(
                                formatDestinationBrandLabel(dest),
                                dest.lisCode || '',
                                formatDestinationProductsLabel(dest),
                                repType,
                                dest.city || '',
                                tonnage,
                                deliveryDate,
                                unloadTime,
                                freightCost
                            );
                        } else {
                            row.push(
                                repType,
                                dest.city || '',
                                tonnage,
                                deliveryDate,
                                unloadTime,
                                freightCost
                            );
                        }
                    } else {
                        row.push(...Array(isFullDairyExport ? 9 : 6).fill(''));
                    }
                }
            }

            if (includeWarehouseLoadingExcel) {
                row.push(
                    ...(activeLine === FreightLineType.IceCream ||
                    (isPendingBillOfLadingTab(activeLine) && pendingSubLine === FreightLineType.IceCream)
                        ? iceCreamWarehouseLoadingExcelValues(ann)
                        : warehouseLoadingExcelValues(ann))
                );
            }
            
            wsData.push(row);
        });
        
        // ایجاد worksheet از data
        const ws = XLSX.utils.aoa_to_sheet(wsData);
        
        // تنظیم عرض ستون‌ها
        const colWidths = headers.map((header, idx) => {
            // محاسبه عرض بر اساس طول header و محتوای ستون
            let maxLength = header.length;
            wsData.forEach((row, rowIdx) => {
                if (rowIdx > 0 && row[idx] !== undefined) {
                    const cellValue = String(row[idx] || '');
                    maxLength = Math.max(maxLength, cellValue.length);
                }
            });
            return { wch: Math.min(Math.max(maxLength + 2, 10), 50) }; // حداقل 10، حداکثر 50
        });
        ws['!cols'] = colWidths;
        
        // xlsx استایل‌های محدودی دارد، اما می‌توانیم فرمت اعداد را حفظ کنیم
        // تنظیم فرمت اعداد برای ستون‌های عددی
        const headerRange = XLSX.utils.decode_range(ws['!ref'] || 'A1');
        headers.forEach((header, colIdx) => {
            const isNumericColumn = ['تناژ', 'کرایه', 'ارزش بار', 'کرایه کل', 'تعداد کارتن', 'تعداد پالت', 'مبلغ کرایه', 'کارتن', 'پالت'].some(h => header.includes(h)) && header !== DAIRY_DEST_FREIGHT_EXCEL_HEADER;
            if (isNumericColumn) {
                // برای تمام ردیف‌های داده، فرمت عددی تنظیم می‌کنیم
                for (let row = 1; row <= excelExportAnnouncements.length; row++) {
                    const cellAddress = XLSX.utils.encode_cell({ r: row, c: colIdx });
                    if (ws[cellAddress] && ws[cellAddress].v) {
                        // اگر مقدار عددی است، به صورت عدد نگه دار (Excel خودش فرمت می‌کند)
                        const cellValue = ws[cellAddress].v;
                        if (typeof cellValue === 'string' && /^[\d,]+$/.test(cellValue.replace(/,/g, ''))) {
                            const numValue = parseFloat(cellValue.replace(/,/g, ''));
                            if (!isNaN(numValue)) {
                                ws[cellAddress].v = numValue;
                                ws[cellAddress].t = 'n'; // number type
                                // فرمت عددی با جداکننده هزارگان
                                ws[cellAddress].z = '#,##0';
                            }
                        }
                    }
                }
            }
        });
        
        // اضافه کردن worksheet به workbook
        XLSX.utils.book_append_sheet(wb, ws, 'اعلام بار');
        
        return wb;
    };

    // Helper function to extract text from React element - بهبود یافته برای استخراج دقیق
    const extractTextFromElement = (element: React.ReactElement | React.ReactNode): string => {
        if (typeof element === 'string') return element;
        if (typeof element === 'number') return String(element);
        if (element === null || element === undefined) return '';
        if (!React.isValidElement(element)) return String(element || '');
        
        // اگر element یک span یا div است، children را استخراج کن
        if (element.props && element.props.children !== undefined) {
            const children = element.props.children;
            
            if (typeof children === 'string') {
                return children;
            }
            if (typeof children === 'number') {
                return String(children);
            }
            if (Array.isArray(children)) {
                return children.map((child: any) => extractTextFromElement(child)).join('').trim();
            }
            // اگر children یک element دیگر است، بازگشتی استخراج کن
            return extractTextFromElement(children);
        }
        
        // اگر props.value وجود دارد (مثل input)
        if (element.props && element.props.value !== undefined) {
            return String(element.props.value || '');
        }
        
        return '';
    };

    // Function to download Excel with styling
    const downloadExcel = async (mode: 'compact' | 'full') => {
        const lineTypeName = isPendingBillOfLadingTab(activeLine)
            ? 'در_انتظار_بارنامه'
            : activeLine === FreightLineType.IceCream
              ? 'بستنی'
              : activeLine === FreightLineType.Dairy
                ? 'پاستوریزه'
                : 'لبنیات-فروتلند';
        const modeName = mode === 'compact' ? 'فشرده' : 'کامل';
        const fileName = buildExcelFileName('پیگیری_اعلام_بار', lineTypeName, modeName);

        // پاستوریزه + اکسل کامل: ستون‌های ثابت و استایل نمونه
        if (
            mode === 'full' &&
            activeLine === FreightLineType.Dairy &&
            !isPendingBillOfLadingTab(activeLine)
        ) {
            try {
                const { headers, rows } = buildDairyFullExcelPayload();
                await downloadStyledExcel({
                    sheetName: 'اعلام بار',
                    fileName,
                    headers,
                    rows,
                    includeRowNumber: true,
                    ...DAIRY_FULL_EXCEL_STYLE,
                    numericColumnMatchers: ['تناژ', 'کرایه', 'ارزش', 'ریال', 'کیلو'],
                });
                return;
            } catch (error) {
                console.error('Error creating Dairy full Excel:', error);
            }
        }
        
        // Excel فقط هنگام دانلود لود می‌شود (نه در ورود اول صفحه)
        try {
            const ExcelJS = (await import('exceljs')).default;
            const workbook = new ExcelJS.Workbook();
            const worksheet = workbook.addWorksheet('اعلام بار');
            
            // Get headers and data - استفاده از همان منطق generateExcelExport
            const visibleCols = resolveExportColumns(mode);
            const isFullDairyAmbientMode =
                mode === 'full' &&
                !isPendingBillOfLadingTab(activeLine) &&
                [FreightLineType.Dairy, FreightLineType.Ambient].includes(activeLine as FreightLineType);
            
            const headers: string[] = [];
            if (canPerformActions) {
                headers.push('انتخاب');
            }
            
            visibleCols.forEach((col: any) => {
                if (col.header !== 'عملیات') {
                    headers.push(col.header);
                }
            });
            
            if (isFullDairyAmbientMode) {
                const isFullDairyExport = activeLine === FreightLineType.Dairy;
                for (let i = 1; i <= (isFullDairyExport ? 10 : 4); i++) {
                    if (isFullDairyExport) {
                        headers.push(
                            `مقصد ${i} - نوع برند`,
                            `مقصد ${i} - کد LIS`,
                            `مقصد ${i} - محصولات`,
                            `مقصد ${i} - نماینده`,
                            `مقصد ${i} - شهر`,
                            `مقصد ${i} - تناژ`,
                            `مقصد ${i} - تاریخ تحویل`,
                            `مقصد ${i} - ساعت تخلیه`,
                            `مقصد ${i} - کرایه`
                        );
                    } else {
                        headers.push(
                            `مقصد ${i} - نماینده`,
                            `مقصد ${i} - شهر`,
                            `مقصد ${i} - تناژ`,
                            `مقصد ${i} - تاریخ تحویل`,
                            `مقصد ${i} - ساعت تخلیه`,
                            `مقصد ${i} - کرایه`
                        );
                    }
                }
            }

            const isDairyCompactExcelDownload =
                mode === 'compact' &&
                ((activeLine === FreightLineType.Dairy && !isPendingBillOfLadingTab(activeLine)) ||
                    (isPendingBillOfLadingTab(activeLine) && pendingSubLine === FreightLineType.Dairy));
            if (isDairyCompactExcelDownload) {
                const nextHeaders = insertDairyCompactFreightExcelColumn(headers);
                headers.splice(0, headers.length, ...nextHeaders);
            }

            const includeWarehouseLoadingExcelDownload =
                isDairyCompactExcelDownload ||
                (mode === 'full' &&
                    ((activeLine === FreightLineType.Dairy && !isPendingBillOfLadingTab(activeLine)) ||
                        (isPendingBillOfLadingTab(activeLine) && pendingSubLine === FreightLineType.Dairy))) ||
                (activeLine === FreightLineType.IceCream && !isPendingBillOfLadingTab(activeLine)) ||
            (isPendingBillOfLadingTab(activeLine) && pendingSubLine === FreightLineType.IceCream);
            if (includeWarehouseLoadingExcelDownload) {
                appendWarehouseLoadingExcelHeaders(headers);
            }

            if (!headers.includes('ردیف')) {
                headers.unshift('ردیف');
            }
            
            // Add headers with styling
            const headerRow = worksheet.addRow(headers);
            headerRow.eachCell((cell: any, colNumber: number) => {
                cell.fill = {
                    type: 'pattern',
                    pattern: 'solid',
                    fgColor: { argb: 'FF4472C4' } // آبی تیره
                };
                cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
                cell.alignment = { horizontal: 'center', vertical: 'middle' };
                cell.border = {
                    top: { style: 'thin', color: { argb: 'FF000000' } },
                    bottom: { style: 'thin', color: { argb: 'FF000000' } },
                    left: { style: 'thin', color: { argb: 'FF000000' } },
                    right: { style: 'thin', color: { argb: 'FF000000' } }
                };
            });
            
            // Helper to get value for header - استفاده از همان منطق generateExcelExport
            const getValueForHeader = (header: string, ann: FreightAnnouncement, idx: number): any => {
                const numericHeaders = ['کرایه', 'ارزش بار', 'کرایه کل', 'تعداد کارتن', 'تعداد پالت', 'مبلغ کرایه', 'کارتن', 'پالت'];
                const isNumericColumn = numericHeaders.some(h => header.includes(h)) && header !== DAIRY_DEST_FREIGHT_EXCEL_HEADER;

                if (header === DAIRY_DEST_FREIGHT_EXCEL_HEADER) {
                    return formatDairyDestinationFreightCostsText(ann);
                }
                
                if (header === 'انتخاب') {
                    return '';
                }

                if (header === 'کل تناژ (کیلوگرم)' || header.includes('کل تناژ')) {
                    const sum = sumDestinationTonnageKg(ann.destinations);
                    return sum > 0 ? sum : '';
                }
                
                // Handle special columns directly - اولویت با اینهاست
                if (header === TOTAL_FREIGHT_HEADER || header === 'کرایه کل') {
                    const value = ann.totalFreightCost || 0;
                    if (typeof value === 'number') {
                        return value;
                    }
                    // اگر string است، باید به عدد تبدیل شود بدون استفاده از parseFloat که ممکن است به صورت علمی تبدیل کند
                    const strValue = String(value).replace(/[^\d]/g, '');
                    if (strValue === '') return 0;
                    // استفاده از parseInt برای اعداد بزرگ یا Number برای اطمینان
                    const numValue = Number(strValue);
                    return isNaN(numValue) ? 0 : numValue;
                }
                if (header.includes('کرایه تعرفه')) {
                    return ann.tariffFreightCost || 0;
                }
                if (header.includes('اختلاف کرایه')) {
                    const reg = Number(ann.totalFreightCost) || 0;
                    const tar = Number(ann.tariffFreightCost) || 0;
                    if (reg <= 0 && tar <= 0) return '';
                    return reg - tar;
                }
                if (header === 'ارزش بار' || header === 'ارزش بار (ریال)') {
                    const value = ann.cargoValue || 0;
                    return typeof value === 'number' ? value : parseFloat(String(value).replace(/[^\d]/g, '')) || 0;
                }
                if (isDairyDestinationsColumn(header)) {
                    return (activeLine === FreightLineType.Dairy ||
                        (isPendingBillOfLadingTab(activeLine) &&
                            pendingSubLine === FreightLineType.Dairy)) &&
                        mode === 'compact'
                        ? formatDairyCompactDestinationsText(ann)
                        : formatCompactDestinationsForExcel(ann);
                }
                if (header === 'مقصد') {
                    return getDestinationCitiesLabel(ann);
                }
                if (header === 'توضیحات') {
                    return ann.notes || '';
                }
                
                const col = visibleCols.find((c: any) => c.header === header);
                if (!col) return '';
                
                let value: any = '';
                if (col.render) {
                    const rendered = col.render(ann, idx);
                    if (typeof rendered === 'string') {
                        value = rendered;
                    } else if (typeof rendered === 'number') {
                        value = rendered;
                    } else if (React.isValidElement(rendered)) {
                        value = extractTextFromElement(rendered);
                        value = value.replace(/[📅🕐]/g, '').trim();
                    } else if (Array.isArray(rendered)) {
                        value = rendered.map((item: any) => {
                            if (React.isValidElement(item)) {
                                let text = extractTextFromElement(item);
                                text = text.replace(/[📅🕐]/g, '').trim();
                                return text;
                            }
                            return String(item || '');
                        }).join('\n');
                    } else {
                        value = String(rendered || '');
                    }
                } else {
                    value = (ann as any)[col.header] || '';
                }
                
                if (typeof value === 'string') {
                    value = value.replace(/<[^>]*>/g, '').trim();
                    value = localizeExcelValue(value);
                }
                
                if (isNumericColumn && typeof value === 'string') {
                    const cleaned = value.replace(/[^\d]/g, '');
                    const numValue = parseFloat(cleaned);
                    if (!isNaN(numValue) && numValue > 0) {
                        value = numValue;
                    } else {
                        value = '';
                    }
                }
                
                return value;
            };
            
            // Add data rows with zebra striping
            excelExportAnnouncements.forEach((ann, idx) => {
                const rowData: any[] = [];
                headers.forEach((header) => {
                    if (isFreightDestinationDetailHeader(header) || isWarehouseLoadingExcelHeader(header)) return;
                    if (header === 'ردیف') {
                        rowData.push(idx + 1);
                    } else if (header === 'انتخاب') {
                        rowData.push('');
                    } else {
                        rowData.push(getValueForHeader(header, ann, idx));
                    }
                });
                
                if (isFullDairyAmbientMode) {
                    const isFullDairyExport = activeLine === FreightLineType.Dairy;
                    for (let i = 0; i < (isFullDairyExport ? 10 : 4); i++) {
                    const dest = ann.destinations[i];
                        if (dest) {
                            const repType = resolveDestinationRepTypeLabel(ann, dest);
                            const tonnage =
                                dest.tonnage != null && dest.tonnage !== ''
                                    ? Number(dest.tonnage)
                                    : '';
                            const deliveryDate = (dest as any).deliveryDate || '';
                            const unloadTime = dest.unloadTime || '';
                            const freightCost = dest.freightCost ? Number(dest.freightCost) : '';
                            if (isFullDairyExport) {
                                rowData.push(
                                    formatDestinationBrandLabel(dest),
                                    dest.lisCode || '',
                                    formatDestinationProductsLabel(dest),
                                    repType,
                                    dest.city || '',
                                    tonnage,
                                    deliveryDate,
                                    unloadTime,
                                    freightCost
                                );
                            } else {
                                rowData.push(repType, dest.city || '', tonnage, deliveryDate, unloadTime, freightCost);
                            }
                        } else {
                            rowData.push(...Array(isFullDairyExport ? 9 : 6).fill(''));
                        }
                    }
                }

                if (includeWarehouseLoadingExcelDownload) {
                    rowData.push(
                        ...(activeLine === FreightLineType.IceCream ||
                        (isPendingBillOfLadingTab(activeLine) && pendingSubLine === FreightLineType.IceCream)
                            ? iceCreamWarehouseLoadingExcelValues(ann)
                            : warehouseLoadingExcelValues(ann))
                    );
                }
                
                const row = worksheet.addRow(rowData);
                const isEvenRow = (idx + 1) % 2 === 0;
                const rowColor = isEvenRow ? 'FFF2F2F2' : 'FFFFFFFF';
                const destCount = Math.max(1, (ann.destinations || []).length);
                
                row.eachCell((cell: any, colNumber: number) => {
                    cell.fill = {
                        type: 'pattern',
                        pattern: 'solid',
                        fgColor: { argb: rowColor }
                    };
                    cell.border = {
                        top: { style: 'thin', color: { argb: 'FFD0D0D0' } },
                        bottom: { style: 'thin', color: { argb: 'FFD0D0D0' } },
                        left: { style: 'thin', color: { argb: 'FFD0D0D0' } },
                        right: { style: 'thin', color: { argb: 'FFD0D0D0' } }
                    };
                    const header = headers[colNumber - 1];
                    const isDestCol = isDairyDestinationsColumn(header) || header === 'مقصد' || header === DAIRY_DEST_FREIGHT_EXCEL_HEADER;
                    cell.alignment = {
                        horizontal: 'right',
                        vertical: isDestCol ? 'top' : 'middle',
                        wrapText: isDestCol || String(cell.value || '').includes('\n'),
                    };
                    
                    // Format numbers
                    const isNumericColumn = ['تناژ', 'کرایه', 'ارزش بار', 'کرایه کل', 'تعداد کارتن', 'تعداد پالت', 'مبلغ کرایه', 'کارتن', 'پالت'].some(h => header?.includes(h)) && header !== DAIRY_DEST_FREIGHT_EXCEL_HEADER;
                    if (isNumericColumn && typeof cell.value === 'number') {
                        // برای اطمینان از نمایش صحیح اعداد بزرگ بدون نماد علمی
                        // استفاده از فرمت عددی با جداکننده هزارگان
                        cell.numFmt = '#,##0';
                        // برای اطمینان از اینکه Excel عدد را به صورت علمی نمایش نمی‌دهد
                        if (Math.abs(cell.value) >= 1e15) {
                            // برای اعداد خیلی بزرگ، از فرمت رشته استفاده می‌کنیم
                            cell.value = cell.value.toString();
                            cell.numFmt = '@'; // Text format
                        }
                    }
                });

                if (mode === 'compact' && destCount > 1) {
                    row.height = Math.min(18 + destCount * 14, 90);
                }
            });
            
            // Set column widths
            headers.forEach((header, idx) => {
                let maxLength = header.length;
                if (isDairyDestinationsColumn(header)) {
                    worksheet.getColumn(idx + 1).width = 55;
                    return;
                }
                if (header === DAIRY_DEST_FREIGHT_EXCEL_HEADER) {
                    worksheet.getColumn(idx + 1).width = 22;
                    return;
                }
                excelExportAnnouncements.forEach(ann => {
                    const value = getValueForHeader(header, ann, 0);
                    const cellValue = String(value || '').split('\n')[0] || '';
                    maxLength = Math.max(maxLength, cellValue.length);
                });
                worksheet.getColumn(idx + 1).width = Math.min(Math.max(maxLength + 2, 10), 50);
            });            
            // Set page setup for right-to-left
            worksheet.views = [{
                rightToLeft: true
            }];
            
            // Download
            const buffer = await workbook.xlsx.writeBuffer();
            const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
            const url = window.URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = fileName;
            link.click();
            window.URL.revokeObjectURL(url);
            return;
        } catch (error) {
            console.error('Error creating Excel with ExcelJS:', error);
            // Fallback to basic xlsx
        }
        
        // Fallback: استفاده از xlsx بدون استایل
        const XLSX = await import('xlsx');
        const wb = generateExcelExport(mode, XLSX);
        XLSX.writeFile(wb, fileName);
    };

    return (
        <div className="w-full max-w-full min-w-0 space-y-4">
            <div className="bg-white p-3 sm:p-4 rounded-xl shadow-md w-full max-w-full min-w-0 overflow-hidden">
                {/* هدر ثابت: مشترک‌ها در ردیف‌های رزرو‌شده؛ مختص تب جدا تا پرش افقی/عمودی کم شود */}
                <div className="mb-3 space-y-2">
                    {/* ردیف ۱ — عنوان و اکشن‌های ثابت بالای صفحه */}
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <h2 className="text-xl font-bold text-slate-800 flex items-center whitespace-nowrap shrink-0">
                            <TruckIcon className="w-6 h-6 ml-2 text-sky-600" />
                            پیگیری اعلام بار زنده و تخصیص
                        </h2>
                        {onRefresh && (
                            <button
                                onClick={() => onRefresh()}
                                className="flex items-center gap-2 px-3 py-1.5 bg-slate-600 text-white rounded-md text-xs hover:bg-slate-700 transition-colors shrink-0"
                                title="به‌روزرسانی دستی اطلاعات"
                            >
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                                </svg>
                                به‌روزرسانی
                            </button>
                        )}
                        {isCompanyTransportUser && (
                            <button
                                type="button"
                                onClick={() => setBaleReportOpen(true)}
                                className="flex items-center gap-2 px-3 py-1.5 bg-teal-600 text-white rounded-md text-xs hover:bg-teal-700 transition-colors shrink-0"
                                title="ارسال گزارش تخصیص‌های شرکتی به بله"
                            >
                                ارسال به بله
                                {companyBaleReportRows.length > 0 && (
                                    <span className="bg-white/20 rounded px-1.5">
                                        {companyBaleReportRows.length.toLocaleString('fa-IR')}
                                    </span>
                                )}
                            </button>
                        )}
                    </div>

                    {/* ردیف ۲ — تب خطوط + قفل (جای قفل/هشدار همیشه رزرو) */}
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 min-h-[40px]">
                        <div className="flex items-center p-1 bg-slate-100 rounded-lg flex-nowrap gap-1 overflow-x-auto min-w-0">
                            {!isCarrierUser && (
                            <button
                                key={PENDING_BILL_OF_LADING_TAB}
                                onClick={() => setActiveLine(PENDING_BILL_OF_LADING_TAB)}
                                className={`shrink-0 px-3 py-1 rounded-md text-sm font-semibold transition-colors whitespace-nowrap ${activeLine === PENDING_BILL_OF_LADING_TAB ? 'bg-amber-600 text-white shadow' : 'text-slate-600 hover:bg-slate-200'}`}
                            >
                                در انتظار بارنامه ({tabCounts.pendingBill.toLocaleString('fa-IR')})
                            </button>
                            )}
                            {(isCarrierUser ? [FreightLineType.Ambient] : Object.values(FreightLineType)).map(lt => (
                                <button
                                    key={lt}
                                    onClick={() => setActiveLine(lt)}
                                    className={`shrink-0 px-2.5 py-1 rounded-md text-sm font-semibold transition-colors whitespace-nowrap ${activeLine === lt ? 'bg-sky-600 text-white shadow' : 'text-slate-600 hover:bg-slate-200'}`}
                                >
                                    {lt} ({tabCounts.byLine[lt].toLocaleString('fa-IR')})
                                    {Boolean(intakeLocks[lt]) && (
                                        <span className="mr-1 text-[10px] font-black">·قفل</span>
                                    )}
                                </button>
                            ))}
                        </div>
                        <div className="flex items-center gap-2 justify-end min-w-[13.5rem] shrink-0 min-h-[32px]">
                            {isTransportUser &&
                                !isCarrierUser &&
                                !isPendingBillOfLadingTab(activeLine) &&
                                onToggleIntakeLock && (
                                <button
                                    type="button"
                                    disabled={intakeLockBusy}
                                    onClick={() => onToggleIntakeLock(activeLine as FreightLineType)}
                                    className={`shrink-0 px-2.5 py-1 rounded-md text-xs font-black border transition-colors whitespace-nowrap disabled:opacity-50 ${
                                        Boolean(intakeLocks[activeLine as FreightLineType])
                                            ? 'bg-red-50 text-red-700 border-red-500 hover:bg-red-100'
                                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                                    }`}
                                    title={
                                        Boolean(intakeLocks[activeLine as FreightLineType])
                                            ? 'پذیرش اعلام‌بار جدید برای این تب بسته است'
                                            : 'پذیرش اعلام‌بار جدید برای این تب باز است'
                                    }
                                >
                                    {Boolean(intakeLocks[activeLine as FreightLineType])
                                        ? 'باز کردن اعلام‌بار جدید'
                                        : 'قفل اعلام‌بار جدید'}
                                </button>
                            )}
                            {Boolean(intakeLocks[activeLine as FreightLineType]) &&
                                !isPendingBillOfLadingTab(activeLine) && (
                                <span className="shrink-0 text-[11px] font-bold text-red-700 bg-red-50 border border-red-300 rounded px-2 py-1">
                                    پذیرش اعلام‌بار جدید این تب بسته است
                                </span>
                            )}
                        </div>
                    </div>

                    {/* ردیف ۳ — زیر‌تب مختص خط (جای خالی ثابت تا بقیه نپرد) */}
                    <div className="min-h-[44px] flex flex-col justify-center gap-2">
                        {isPendingBillOfLadingTab(activeLine) && (
                            <div className="flex flex-col gap-2 w-full">
                                <div className="flex items-center p-1 bg-amber-50 rounded-lg flex-nowrap gap-1 overflow-x-auto min-w-0 border border-amber-200">
                                    {Object.values(FreightLineType).map((line) => (
                                        <button
                                            key={`pending-line-${line}`}
                                            type="button"
                                            aria-pressed={pendingSubLine === line}
                                            onClick={() => handlePendingSubLineClick(line)}
                                            className={`shrink-0 px-2.5 py-1 rounded-md text-sm font-semibold transition-colors whitespace-nowrap ${
                                                pendingSubLine === line
                                                    ? 'bg-amber-600 text-white shadow'
                                                    : 'text-amber-900 hover:bg-amber-100'
                                            }`}
                                        >
                                            {line} ({pendingLineCounts[line].toLocaleString('fa-IR')})
                                        </button>
                                    ))}
                                </div>
                                {pendingDayTabs.length > 0 && (
                                    <div className="flex items-center p-1 bg-slate-50 rounded-lg flex-nowrap gap-1 overflow-x-auto min-w-0 border border-slate-200">
                                        {pendingDayTabs.map((day) => (
                                            <button
                                                key={`pending-day-${day}`}
                                                type="button"
                                                onClick={() => setPendingDayOffset(day)}
                                                className={`shrink-0 min-w-[2rem] px-2.5 py-1 rounded-md text-sm font-bold transition-colors ${
                                                    pendingDayOffset === day
                                                        ? 'bg-slate-700 text-white shadow'
                                                        : 'text-slate-700 hover:bg-slate-200'
                                                }`}
                                                title={`${day.toLocaleString('fa-IR')} روز از اتمام تخصیص`}
                                            >
                                                {day.toLocaleString('fa-IR')}
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}
                        {activeLine === FreightLineType.IceCream && !isPendingBillOfLadingTab(activeLine) && (
                            <div className="flex items-center p-1 bg-sky-50 rounded-lg flex-nowrap gap-1 overflow-x-auto min-w-0 border border-sky-200 w-full">
                                <button
                                    type="button"
                                    aria-pressed={!iceCreamOpenLoadingPane}
                                    onClick={() => setIceCreamOpenLoadingPane(false)}
                                    className={`shrink-0 px-2.5 py-1 rounded-md text-sm font-semibold transition-colors whitespace-nowrap ${
                                        !iceCreamOpenLoadingPane
                                            ? 'bg-sky-700 text-white shadow'
                                            : 'text-sky-900 hover:bg-sky-100'
                                    }`}
                                >
                                    بستنی ({tabCounts.byLine[FreightLineType.IceCream].toLocaleString('fa-IR')})
                                </button>
                                <button
                                    type="button"
                                    aria-pressed={iceCreamOpenLoadingPane}
                                    onClick={() => setIceCreamOpenLoadingPane(true)}
                                    className={`shrink-0 px-2.5 py-1 rounded-md text-sm font-semibold transition-colors whitespace-nowrap ${
                                        iceCreamOpenLoadingPane
                                            ? 'bg-sky-700 text-white shadow'
                                            : 'text-sky-900 hover:bg-sky-100'
                                    }`}
                                >
                                    تخصیص تمام، بارگیری باز ({iceCreamOpenLoadingAnnouncements.filter((a) => isIceCreamOpenLoadingRow(a)).length.toLocaleString('fa-IR')})
                                </button>
                            </div>
                        )}
                        {activeLine === FreightLineType.Dairy &&
                            !isPendingBillOfLadingTab(activeLine) &&
                            dairyWeekDayTabs.length > 0 && (
                            <div className="flex items-center p-1 bg-sky-50 rounded-lg flex-nowrap gap-1 overflow-x-auto min-w-0 border border-sky-200 w-full">
                                {dairyWeekDayTabs.map((day) => (
                                    <button
                                        key={`dairy-week-${day}`}
                                        type="button"
                                        aria-pressed={dairyWeekDayTab === day}
                                        onClick={() => setDairyWeekDayTab(day)}
                                        className={`shrink-0 px-2.5 py-1 rounded-md text-sm font-semibold transition-colors whitespace-nowrap ${
                                            dairyWeekDayTab === day
                                                ? 'bg-sky-700 text-white shadow'
                                                : 'text-sky-900 hover:bg-sky-100'
                                        }`}
                                        title={`اعلام بار روز ${dairyWeekDayTabLabel(day)}`}
                                    >
                                        {dairyWeekDayTabLabel(day)} (
                                        {(dairyWeekDayCounts[day] || 0).toLocaleString('fa-IR')})
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* ردیف ۴ — ابزار مشترک جدول (همیشه در یک جای ثابت) */}
                    <div className="flex flex-wrap items-center gap-2 min-h-[36px]">
                        <button onClick={() => setIsRulesOpen(true)} className="p-2 rounded-md hover:bg-slate-100" title="قوانین">
                            <BookOpenIcon className="w-5 h-5 text-slate-600"/>
                        </button>
                        {(activeLine === FreightLineType.Dairy || activeLine === FreightLineType.IceCream) && !isPendingBillOfLadingTab(activeLine) && (
                            <div className="flex items-center gap-2 text-[10px] text-slate-600">
                                <span className="inline-flex items-center gap-1">
                                    <span className="inline-block w-3 h-3 rounded border border-slate-300 bg-white" />
                                    شروع‌نشده
                                </span>
                                <span className="inline-flex items-center gap-1">
                                    <span className="inline-block w-3 h-3 rounded border border-yellow-400 bg-yellow-200" />
                                    در حال بارگیری
                                </span>
                                <span className="inline-flex items-center gap-1">
                                    <span className="inline-block w-3 h-3 rounded border border-slate-400 bg-slate-300" />
                                    بارگیری‌شده
                                </span>
                            </div>
                        )}
                        <div className="flex items-center gap-1">
                            <button 
                                onClick={() => downloadExcel('compact')} 
                                className="flex items-center gap-1 px-2 py-1 bg-green-600 text-white rounded-md text-xs hover:bg-green-700 transition-colors"
                                title="خروجی اکسل - حالت فشرده"
                            >
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                </svg>
                                اکسل فشرده
                            </button>
                            <button 
                                onClick={() => downloadExcel('full')} 
                                className="flex items-center gap-1 px-2 py-1 bg-green-600 text-white rounded-md text-xs hover:bg-green-700 transition-colors"
                                title="خروجی اکسل - حالت کامل"
                            >
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                </svg>
                                اکسل کامل
                            </button>
                        </div>
                        <div className="relative min-w-[5.5rem] min-h-[28px]" ref={columnPickerRef}>
                            {canToggleTableColumns && (
                                <>
                                    <button
                                        type="button"
                                        onClick={() => setColumnPickerOpen((o) => !o)}
                                        className={`flex items-center gap-1 px-2 py-1 text-xs rounded-md border ${
                                            hiddenColumnHeaders.size > 0
                                                ? 'border-sky-400 bg-sky-50 text-sky-800'
                                                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                                        }`}
                                        title="نمایش یا پنهان کردن ستون‌ها — تنظیمات در مرورگر ذخیره می‌شود"
                                    >
                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                                        </svg>
                                        ستون‌ها
                                        {hiddenColumnHeaders.size > 0 && (
                                            <span className="bg-sky-600 text-white rounded-full px-1 min-w-[1rem] text-[10px]">
                                                {hiddenColumnHeaders.size.toLocaleString('fa-IR')}
                                            </span>
                                        )}
                                    </button>
                                    {columnPickerOpen && (
                                        <div className="absolute left-0 top-full mt-1 z-50 w-56 max-h-72 overflow-y-auto bg-white border border-slate-200 rounded-lg shadow-lg p-2 text-right">
                                            <div className="flex items-center justify-between gap-2 mb-2 pb-2 border-b border-slate-100">
                                                <span className="text-xs font-semibold text-slate-700">ستون‌های جدول</span>
                                                <button
                                                    type="button"
                                                    onClick={resetColumnVisibility}
                                                    className="text-[10px] text-sky-700 hover:underline"
                                                >
                                                    همه
                                                </button>
                                            </div>
                                            {allColumns.filter((col: any) => !col.excelOnly).map((col) => (
                                                <label
                                                    key={col.header}
                                                    className="flex items-center gap-2 py-1 px-1 rounded hover:bg-slate-50 cursor-pointer text-xs text-slate-700"
                                                >
                                                    <input
                                                        type="checkbox"
                                                        checked={!hiddenColumnHeaders.has(col.header)}
                                                        onChange={() => toggleColumnVisibility(col.header)}
                                                    />
                                                    <span>{col.header}</span>
                                                </label>
                                            ))}
                                            <p className="text-[10px] text-slate-400 mt-2 pt-2 border-t border-slate-100">
                                                انتخاب شما برای این تب و حالت نمایش ذخیره می‌شود.
                                            </p>
                                        </div>
                                    )}
                                </>
                            )}
                        </div>
                        <button
                            type="button"
                            onClick={() => setIsSummaryOpen(true)}
                            className="flex items-center gap-1 px-2.5 py-1 text-xs rounded-md border border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                            title="خلاصه تعداد اعلام‌بار / تخصیص بر اساس ردیف‌های قابل‌مشاهده"
                        >
                            خلاصه
                        </button>
                        <div className="flex items-center p-1 bg-slate-200 rounded-lg">
                            <button onClick={()=>setViewMode('compact')} className={`px-2 py-1 text-xs rounded ${viewMode==='compact'?'bg-white shadow':''}`}>فشرده</button>
                            <button onClick={()=>setViewMode('full')} className={`px-2 py-1 text-xs rounded ${viewMode==='full'?'bg-white shadow':''}`}>کامل</button>
                        </div>
                    </div>

                    {/* ردیف ۵ — اکشن‌های مختص تب / انتخاب‌ها */}
                    <div className="flex flex-wrap items-center gap-2 min-h-[36px]">
                        {isWarehouseKeeper &&
                            (activeLine === FreightLineType.Dairy || activeLine === FreightLineType.IceCream) &&
                            !isPendingBillOfLadingTab(activeLine) &&
                            myWarehouses.some(
                                (w) =>
                                    w.line_type === 'Pasturized' ||
                                    w.line_type === 'پاستوریزه' ||
                                    w.line_type === 'Dairy' ||
                                    w.line_type === 'Basteni' ||
                                    w.line_type === 'بستنی' ||
                                    w.line_type === 'IceCream'
                            ) && (
                            <button
                                type="button"
                                onClick={() => setReceiverManageOpen(true)}
                                className="flex items-center gap-1 px-3 py-1.5 bg-teal-600 text-white rounded-md text-xs hover:bg-teal-700 transition-colors shrink-0"
                                title="تعریف حواله‌گیر"
                            >
                                تعریف حواله‌گیر
                            </button>
                        )}
                        {canPerformActions && !isCarrierUser && activeLine === FreightLineType.Dairy && !isPendingBillOfLadingTab(activeLine) && (
                            <button
                                type="button"
                                onClick={() => setDairyArrangementOpen(true)}
                                className="flex items-center gap-2 px-3 py-1.5 bg-indigo-600 text-white rounded-md text-xs hover:bg-indigo-700 transition-colors shrink-0"
                                title="چیدمان مسیر پاستوریزه — نمای تمام‌صفحه برای گروه‌بندی مقاصد و مسیرها"
                            >
                                چیدمان مسیر
                                {dairyArrangementAnnouncements.length > 0 && (
                                    <span className="bg-white/20 rounded px-1.5">
                                        {dairyArrangementAnnouncements.length.toLocaleString('fa-IR')}
                                    </span>
                                )}
                            </button>
                        )}
                        {canPerformActions && !isCarrierUser && selectedIds.size > 0 && (
                            <button
                                onClick={() => void handleBulkForward()}
                                className="flex items-center gap-1 px-3 py-1 bg-purple-600 text-white rounded-md text-xs hover:bg-purple-700"
                                title={isAmbientPersonalReferTab ? 'ارجاع گروهی به باربری / ترابری شرکت' : 'ارجاع گروهی ردیف‌های انتخاب‌شده'}
                            >
                                ارجاع ({selectedIds.size})
                            </button>
                        )}
                        {isPersonalTransportUser && isAmbientPersonalReferTab && selectedIds.size > 0 && onCancelCarrierRefer && (
                            <button
                                onClick={() => void handleBulkCancelCarrierRefer()}
                                className="flex items-center gap-1 px-3 py-1 bg-amber-500 text-white rounded-md text-xs hover:bg-amber-600"
                                title="لغو ارجاع گروهی به باربری"
                            >
                                لغو ارجاع ({selectedIds.size})
                            </button>
                        )}
                        {canPerformActions && isCarrierUser && selectedIds.size > 0 && (onCarrierComplete || onCarrierCompleteBulk) && (
                            <button
                                onClick={() => void handleBulkCarrierComplete()}
                                className="flex items-center gap-1 px-3 py-1 bg-green-600 text-white rounded-md text-xs hover:bg-green-700"
                                title="اتمام گروهی واگذاری و برگشت به ترابری شخصی"
                            >
                                اتمام ({selectedIds.size})
                            </button>
                        )}
                        {canPerformActions && dairyDayFilteredAnnouncements.length > 0 && canFinalizeCurrentTab && (
                            <button 
                                onClick={() => {
                                    let idsToFinalize: string[];
                                    
                                    if (selectedIds.size > 0) {
                                        const filteredIds = dairyDayFilteredAnnouncements
                                            .filter(a => selectedIds.has(a.id))
                                            .map(a => a.id);
                                        
                                        if (filteredIds.length === 0) {
                                            alert('هیچ اعلام باری از تب فعلی انتخاب نشده است');
                                            return;
                                        }
                                        
                                        idsToFinalize = filteredIds;
                                    } else {
                                        idsToFinalize = dairyDayFilteredAnnouncements.map(a => a.id);
                                    }
                                    
                                    handleFinalizeClick(idsToFinalize);
                                }} 
                                className="flex items-center gap-1 px-3 py-1 bg-blue-500 text-white rounded-md text-xs hover:bg-blue-600"
                                title={
                                    selectedIds.size > 0 
                                        ? `اتمام تخصیص برای ${selectedIds.size} اعلام بار انتخاب شده`
                                        : `اتمام تخصیص برای تمام ${dairyDayFilteredAnnouncements.length} اعلام بار این تب`
                                }
                            >
                                <CheckCircleIcon className="w-4 h-4" />
                                اتمام تخصیص {selectedIds.size > 0 ? `(${selectedIds.size} انتخاب شده)` : `(${dairyDayFilteredAnnouncements.length})`}
                            </button>
                        )}
                        {isTransportUser && activeLine === FreightLineType.IceCream && !isPendingBillOfLadingTab(activeLine) && (
                            <>
                                <div className="flex items-center p-0.5 bg-slate-100 rounded-lg text-xs">
                                    <button
                                        type="button"
                                        onClick={() => setIceCreamViewMode('my')}
                                        className={`px-2.5 py-1 rounded-md ${iceCreamViewMode === 'my' ? 'bg-white shadow font-semibold' : 'text-slate-600'}`}
                                    >
                                        نمای من
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setIceCreamViewMode('planning')}
                                        className={`px-2.5 py-1 rounded-md ${iceCreamViewMode === 'planning' ? 'bg-white shadow font-semibold' : 'text-slate-600'}`}
                                    >
                                        نمای برنامه‌ریزی
                                    </button>
                                </div>
                                {iceCreamViewMode === 'my' && (
                                    <label className="flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
                                        <input
                                            type="checkbox"
                                            checked={hideReferred}
                                            onChange={(e) => setHideReferred(e.target.checked)}
                                        />
                                        پنهان کردن ارجاع‌شده‌ها
                                    </label>
                                )}
                            </>
                        )}
                    </div>

                    {/* ردیف ۶ — جستجو و فیلتر (ثابت) */}
                    <div className="flex flex-wrap items-center gap-2 px-1">
                        <input
                            type="search"
                            value={quickSearch}
                            onChange={(e) => setQuickSearch(e.target.value)}
                            placeholder="جستجوی سریع در همه ستون‌ها..."
                            className="border border-slate-300 rounded-md px-3 py-1.5 text-sm min-w-[220px] flex-1 max-w-md"
                        />
                        {activeFilterCount > 0 && (
                            <button
                                type="button"
                                onClick={clearAllFilters}
                                className="px-3 py-1.5 text-xs rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700"
                            >
                                پاک کردن فیلترها ({activeFilterCount.toLocaleString('fa-IR')})
                            </button>
                        )}
                        <span className="text-xs text-slate-500 mr-auto">
                            {displayAnnouncements.length.toLocaleString('fa-IR')} / {dairyDayFilteredAnnouncements.length.toLocaleString('fa-IR')} ردیف
                        </span>
                    </div>
                </div>

                <div
                    className={`w-full max-w-full min-w-0 border border-slate-200 rounded-lg freight-sticky-table-wrap${isDairyCompactTable ? ' transport-live-dairy-compact-wrap' : ''}${isWarehouseKeeper ? ' warehouse-keeper-ops' : ''}`}
                    data-sticky-rows={isFullDairyAmbient ? 'full' : 'compact'}
                    style={{ WebkitOverflowScrolling: 'touch' }}
                >
                    <table
                        className={`text-[10px] sm:text-xs text-center border-collapse ${
                            isDairyCompactTable
                                ? '[&_th]:px-1 [&_th]:py-0.5 [&_td]:px-1 [&_td]:py-1'
                                : '[&_th]:px-1 [&_th]:py-1 [&_td]:px-1 [&_td]:py-1.5'
                        } ${
                            isFullDairyAmbient
                                ? `table-auto w-max ${isFullDairy ? 'min-w-[6200px]' : 'min-w-[2800px]'}`
                                : `w-full table-fixed transport-live-fit-table${isDairyCompactTable ? ' transport-live-dairy-compact' : ''}`
                        }`}
                    >
                         <thead className="text-xs uppercase bg-gray-50">
                             {isFullDairyAmbient ? (
                                <>
                                    <tr>
                                        {canPerformActions && <th rowSpan={2} className="p-2 text-center align-middle sticky left-0 bg-gray-50 freight-sticky-corner col-checkbox"><input type="checkbox" onChange={e => setSelectedIds(e.target.checked ? new Set(displayAnnouncements.map(a=>a.id)) : new Set())}/></th>}
                                        {commonCols.map(col => (
                                            <th key={col.header} rowSpan={2} className="p-2 text-center align-top">
                                                <div className="mb-1">{renderSortableHeader(col.header)}</div>
                                                <input
                                                    type="search"
                                                    value={columnFilters[col.header] || ''}
                                                    onChange={(e) =>
                                                        setColumnFilters((prev) => ({
                                                            ...prev,
                                                            [col.header]: e.target.value,
                                                        }))
                                                    }
                                                    placeholder="فیلتر..."
                                                    className="w-full min-w-[72px] max-w-[120px] px-1 py-0.5 text-[10px] border border-slate-300 rounded bg-white font-normal"
                                                />
                                            </th>
                                        ))}
                                        {FULL_DESTINATION_ORDINALS.slice(0, fullDestSlotCount).map((label) => (
                                        <th key={label} colSpan={fullDestSubColCount} className="p-2 text-center border-x">مقصد {label}</th>
                                        ))}
                                        <th rowSpan={2} className="p-2 text-center align-middle sticky -left-px bg-gray-50 freight-sticky-corner col-operations" style={{width: '180px'}}>{isWarehouseKeeper ? 'عملیات بارگیری' : 'عملیات'}</th>
                                    </tr>
                                    <tr>
                                        {Array.from({ length: fullDestSlotCount }, (_, idx) => idx + 1).map(i => (
                                            <React.Fragment key={i}>
                                                {fullDestSubHeaders.map((sub) => {
                                                    const key = `مقصد${i}-${sub}`;
                                                    return (
                                                        <th key={key} className="p-1 text-center font-normal border align-top">
                                                            <div className="text-[10px] mb-0.5">{sub}</div>
                                                            <input
                                                                type="search"
                                                                value={columnFilters[key] || ''}
                                                                onChange={(e) =>
                                                                    setColumnFilters((prev) => ({
                                                                        ...prev,
                                                                        [key]: e.target.value,
                                                                    }))
                                                                }
                                                                placeholder="..."
                                                                className="w-full min-w-[52px] px-1 py-0.5 text-[10px] border border-slate-300 rounded bg-white"
                                                            />
                                                        </th>
                                                    );
                                                })}
                                            </React.Fragment>
                                        ))}
                                    </tr>
                                </>
                             ) : (
                                <>
                                <tr>
                                    {canPerformActions && <th className="p-1.5 text-center align-middle sticky left-0 bg-gray-50 freight-sticky-corner col-checkbox"><input type="checkbox" onChange={e => setSelectedIds(e.target.checked ? new Set(displayAnnouncements.map(a=>a.id)) : new Set())}/></th>}
                                    {visibleColumns.map(col => (
                                        <th key={col.header} className={`p-1 text-center align-bottom whitespace-normal leading-tight font-semibold break-words ${getColumnCellClass(col.header)}`}>
                                            {renderSortableHeader(col.header)}
                                        </th>
                                    ))}
                                    <th className="p-1.5 text-center align-middle sticky -left-px bg-gray-50 freight-sticky-corner col-operations whitespace-normal leading-tight">{isWarehouseKeeper ? 'عملیات بارگیری' : 'عملیات'}</th>
                                </tr>
                                <tr className="bg-slate-100/80">
                                    {canPerformActions && <th className="p-1 sticky left-0 bg-slate-100 freight-sticky-corner col-checkbox" />}
                                    {visibleColumns.map(col => (
                                        <th key={`filter-${col.header}`} className={`p-1 font-normal ${getColumnCellClass(col.header)}`}>
                                            <input
                                                type="search"
                                                value={columnFilters[col.header] || ''}
                                                onChange={(e) =>
                                                    setColumnFilters((prev) => ({
                                                        ...prev,
                                                        [col.header]: e.target.value,
                                                    }))
                                                }
                                                placeholder="فیلتر..."
                                                className="w-full min-w-0 px-1 py-0.5 text-[10px] border border-slate-300 rounded bg-white"
                                            />
                                        </th>
                                    ))}
                                    <th className="p-1 sticky -left-px bg-slate-100 freight-sticky-corner col-operations" />
                                </tr>
                                </>
                             )}
                        </thead>
                        <tbody>
                            {displayAnnouncements.length === 0 ? (
                                <tr>
                                    <td
                                        colSpan={
                                            isFullDairyAmbient
                                                ? (canPerformActions ? 1 : 0) + commonCols.length + fullDestTotalCols + 1
                                                : (canPerformActions ? 1 : 0) + visibleColumns.length + 1
                                        }
                                        className="p-8 text-center text-slate-500"
                                    >
                                        {dairyDayFilteredAnnouncements.length === 0
                                            ? isPendingBillOfLadingTab(activeLine)
                                                ? `موردی برای «${pendingSubLine}» در انتظار بارنامه نیست.`
                                                : activeLine === FreightLineType.Dairy && dairyWeekDayTab
                                                  ? `موردی برای اعلام بار «${dairyWeekDayTabLabel(dairyWeekDayTab)}» نیست.`
                                                  : 'موردی یافت نشد.'
                                            : 'هیچ ردیفی با فیلترهای فعلی مطابقت ندارد.'}
                                    </td>
                                </tr>
                            ) : (
                            displayAnnouncements.map((ann, idx) => {
                                const today = new Date();
                                today.setHours(0, 0, 0, 0);
                                const loadingDate = new Date(ann.loadingDate);
                                loadingDate.setHours(0, 0, 0, 0);
                                
                                // یک اعلام بار "leftover" است اگر:
                                // 1. تاریخ بارگیری آن قبل از امروز باشد
                                // 2. وضعیت آن PendingCompanyAssignment یا PendingPersonalAssignment باشد
                                // موقتاً leftover check را غیرفعال می‌کنیم تا ببینیم آیا مشکل حل می‌شود
                                const isAnnLeftover = false; // loadingDate < today && [FreightAnnouncementStatus.PendingCompanyAssignment, FreightAnnouncementStatus.PendingPersonalAssignment].includes(ann.status);
                                const isTransportRole = hasAccess([UserRole.TransportationUser, UserRole.Transportation_Personal_Vehicle_User]);
                                // ========================================================================
                                // قواعد فعال/غیرفعال بودن عملیات (تخصیص و ارجاع) - قانون ارجاع خودکار
                                // ========================================================================
                                // 
                                // ترابری شرکت (TransportationUser):
                                //   - بستنی: فعال است وقتی assignmentType = 'company' باشد (در صف شرکت)
                                //   - پاستوریزه/لبنیات: فعال است وقتی assignmentType = 'company' باشد (ارجاع شده از شخصی)
                                // 
                                // ترابری شخصی (Transportation_Personal_Vehicle_User):
                                //   - پاستوریزه/لبنیات: فعال است وقتی assignmentType = 'personal' باشد (در صف شخصی)
                                //   - بستنی: فعال است وقتی assignmentType = 'personal' باشد (ارجاع شده از شرکت)
                                // 
                                // مهم: دکمه‌های "تخصیص" و "ارجاع" باید همیشه با هم فعال یا غیرفعال باشند
                                // ========================================================================
                                let canTakeAction = false;
                                
                                // Check action permissions
                                
                                // Normalize assignmentType - هم English و هم Farsi را بررسی می‌کند
                                const isCompanyAssigned = ann.assignmentType === 'company' || ann.assignmentType === 'شرکتی' || ann.status === FreightAnnouncementStatus.PendingCompanyAssignment;
                                const isPersonalAssigned = ann.assignmentType === 'personal' || ann.assignmentType === 'شخصی' || ann.status === FreightAnnouncementStatus.PendingPersonalAssignment;
                                
                                if (currentUser.role === UserRole.TransportationUser) {
                                    // ترابری شرکت
                                    if (ann.lineType === FreightLineType.IceCream || ann.lineType === 'IceCream' || ann.lineType === 'بستنی') {
                                        // بستنی: فعال است اگر assignmentType = 'company' باشد (در صف شرکت)
                                        canTakeAction = !isAnnLeftover && isCompanyAssigned;
                                    } else if ((ann.lineType === FreightLineType.Dairy || ann.lineType === 'Dairy' || ann.lineType === 'پاستوریزه') || (ann.lineType === FreightLineType.Ambient || ann.lineType === 'Ambient' || ann.lineType === 'لبنیات-فروتلند')) {
                                        // پاستوریزه/لبنیات: فعال است اگر assignmentType = 'company' باشد (ارجاع شده از ترابری شخصی به شرکت)
                                        // در غیر این صورت (assignmentType = 'personal') فقط مشاهده می‌شود، عملیات غیرفعال است
                                        canTakeAction = !isAnnLeftover && isCompanyAssigned;
                                    }
                                } else if (isPersonalTransportUser) {
                                    // ترابری شخصی
                                    if ((ann.lineType === FreightLineType.Dairy || ann.lineType === 'Dairy' || ann.lineType === 'پاستوریزه') || (ann.lineType === FreightLineType.Ambient || ann.lineType === 'Ambient' || ann.lineType === 'لبنیات-فروتلند')) {
                                        // پاستوریزه/لبنیات: فعال است اگر assignmentType = 'personal' باشد (در صف شخصی)
                                        canTakeAction = !isAnnLeftover && isPersonalAssigned;
                                    } else if (ann.lineType === FreightLineType.IceCream || ann.lineType === 'IceCream' || ann.lineType === 'بستنی') {
                                        // بستنی: فعال است اگر assignmentType = 'personal' باشد (ارجاع شده از ترابری شرکت به شخصی)
                                        // در غیر این صورت (assignmentType = 'company') فقط مشاهده می‌شود، عملیات غیرفعال است
                                        canTakeAction = !isAnnLeftover && isPersonalAssigned;
                                    }
                                } else {
                                    // سایر نقش‌ها
                                    canTakeAction = !isAnnLeftover;
                                }

                                const isHandoffAtCarrier = isWithCarrierHandoff(ann);

                                // بررسی اینکه آیا بار به ترابری دیگر ارجاع شده است
                                // این باید برای همه status‌ها کار کند (PendingPersonalAssignment, PendingCompanyAssignment, Assigned, InTransit)
                                const isAssignedToOtherTransport = 
                                    (currentUser.role === UserRole.TransportationUser && isPersonalAssigned) ||
                                    (isPersonalTransportUser && isCompanyAssigned);
                                
                                // برای backward compatibility
                                const isAssignedByOther = isAssignedToOtherTransport;
                                
                                const disabledClasses = "disabled:opacity-50 disabled:cursor-not-allowed disabled:bg-slate-400";

                                // دکمه ارجاع: باید همیشه با دکمه تخصیص همگام باشد
                                // اگر کاربر می‌تواند تخصیص دهد و اعلام بار در وضعیت Pending است، می‌تواند ارجاع هم دهد
                                let canForward = false;
                                
                                // ارجاع فقط برای اعلام بارهایی که هنوز تخصیص داده نشده‌اند (Pending) امکان‌پذیر است
                                const isPendingStatus = [
                                    FreightAnnouncementStatus.PendingCompanyAssignment,
                                    FreightAnnouncementStatus.PendingPersonalAssignment,
                                ].includes(ann.status);
                                
                                // دکمه ارجاع باید دقیقاً همان منطق دکمه تخصیص را داشته باشد
                                // یعنی اگر canTakeAction فعال است و وضعیت Pending است، ارجاع هم فعال است
                                // قانون: دکمه‌های تخصیص و ارجاع باید همیشه با هم فعال یا غیرفعال باشند
                                if (currentUser.role === UserRole.TransportationUser) {
                                    // ترابری شرکت: 
                                    // - برای بستنی: اگر در صف شرکت باشد (canTakeAction فعال) و Pending باشد، می‌تواند ارجاع دهد
                                    // - برای پاستوریزه/لبنیات: اگر در صف شرکت باشد (ارجاع شده از شخصی) و Pending باشد، می‌تواند ارجاع دهد
                                    canForward = canTakeAction && isPendingStatus;
                                } else if (isPersonalTransportUser) {
                                    // ترابری شخصی:
                                    // - برای پاستوریزه/لبنیات: اگر در صف شخصی باشد (canTakeAction فعال) و Pending باشد، می‌تواند ارجاع دهد
                                    // - برای بستنی: اگر در صف شخصی باشد (ارجاع شده از شرکت) و Pending باشد، می‌تواند ارجاع دهد
                                    canForward = canTakeAction && isPendingStatus;
                                } else {
                                    // سایر نقش‌ها: اگر canTakeAction فعال است و Pending است، می‌تواند ارجاع دهد
                                    canForward = canTakeAction && isPendingStatus;
                                }

                                if (
                                    isPersonalTransportUser &&
                                    isHandoffAtCarrier
                                ) {
                                    canTakeAction = false;
                                    const isAmbientPersonalLine =
                                        ann.lineType === FreightLineType.Ambient ||
                                        ann.lineType === 'Ambient' ||
                                        ann.lineType === 'لبنیات-فروتلند';
                                    const canSwitchCarrierRefer =
                                        isAmbientPersonalLine &&
                                        !ann.assignedDriverId &&
                                        !ann.assignedVehicleId &&
                                        Boolean(onReferToCarrier);
                                    canForward = canSwitchCarrierRefer;
                                }

                                const isAssigned = ann.status === FreightAnnouncementStatus.Assigned || ann.status === 'Assigned';
                                const referredRow =
                                    isTransportUser &&
                                    iceCreamViewMode === 'my' &&
                                    activeLine === FreightLineType.IceCream &&
                                    checkIsAssignedToOtherTransport(ann, currentUser.role);
                                const pendingBillRow = isPendingBillOfLadingTab(activeLine);
                                const bolRegistered = hasBillOfLadingNumber(ann);
                                const returnedFromCarrier = isReturnedFromCarrier(ann);
                                const loadingStyle = warehouseLoadingRowStyle(displayLoadingStatus(ann));
                                const isDairyLiveTab =
                                    !pendingBillRow &&
                                    (activeLine === FreightLineType.Dairy ||
                                        activeLine === 'پاستوریزه' ||
                                        activeLine === 'Dairy');
                                const isIceCreamLiveTab =
                                    !pendingBillRow &&
                                    (activeLine === FreightLineType.IceCream ||
                                        activeLine === 'بستنی' ||
                                        activeLine === 'IceCream');
                                const useLoadingRowColors = isDairyLiveTab || isIceCreamLiveTab;
                                const rowColorClass = useLoadingRowColors
                                    ? loadingStyle.className
                                    : pendingBillRow
                                    ? bolRegistered
                                        ? 'bg-green-100 hover:bg-green-200'
                                        : 'bg-red-50 hover:bg-red-100'
                                    : isHandoffAtCarrier && isPersonalTransportUser
                                      ? 'bg-purple-50/90 text-slate-600 hover:bg-purple-100'
                                      : returnedFromCarrier
                                        ? 'bg-orange-50 hover:bg-orange-100'
                                    : referredRow
                                      ? 'bg-slate-100/80 text-slate-500 hover:bg-slate-100'
                                      : isAssigned
                                        ? 'bg-green-50 hover:bg-green-100'
                                        : 'bg-yellow-50 hover:bg-yellow-100';
                                const rowStickyBg = useLoadingRowColors
                                    ? loadingStyle.sticky
                                    : selectedIds.has(ann.id)
                                    ? '#f0f9ff'
                                    : pendingBillRow
                                      ? bolRegistered
                                          ? '#dcfce7'
                                          : '#fef2f2'
                                      : isHandoffAtCarrier && isPersonalTransportUser
                                        ? '#faf5ff'
                                        : returnedFromCarrier
                                          ? '#fff7ed'
                                      : referredRow
                                        ? '#f1f5f9'
                                        : isAssigned
                                          ? '#f0fdf4'
                                          : '#fefce8';

                                return (
                                <tr key={ann.id} className={`border-b ${selectedIds.has(ann.id) ? 'bg-sky-50' : rowColorClass}`}>
                                    {canPerformActions && <td className="p-2 text-center align-middle sticky left-0 z-10 col-checkbox" style={{backgroundColor: rowStickyBg}}><input type="checkbox" checked={selectedIds.has(ann.id)} onChange={() => handleSelectRow(ann.id)}/></td>}
                                    
                                     {isFullDairyAmbient ? (
                                        <>
                                            {commonCols.map(col => (
                                                <td key={col.header} className="p-1.5 text-center align-middle whitespace-normal leading-tight break-words">
                                                    {col.render(ann, idx, props)}
                                                </td>
                                            ))}
                                            {Array.from({ length: fullDestSlotCount }, (_, i) => i).map(i => {
                                                const dest = ann.destinations[i];
                                                if (isFullDairy) {
                                                    return (
                                                        <React.Fragment key={i}>
                                                            <td className="p-2 text-center border text-[11px] sm:text-xs">{formatDestinationBrandLabel(dest)}</td>
                                                            <td className="p-2 text-center border text-[11px] sm:text-xs">{dest?.lisCode || '-'}</td>
                                                            <td className="p-2 text-center border text-[11px] sm:text-xs">{formatDestinationProductsLabel(dest)}</td>
                                                            <td className="p-2 text-center border text-[11px] sm:text-xs">{dest ? resolveDestinationRepTypeLabel(ann, dest) : '-'}</td>
                                                            <td className="p-2 text-center border text-[11px] sm:text-xs">{dest?.city || '-'}</td>
                                                            <td className="p-2 text-center border text-[11px] sm:text-xs">{dest?.tonnage != null ? formatTonnageKg(parseNumericField(dest.tonnage)) : '-'}</td>
                                                            <td className="p-2 text-center border text-[11px] sm:text-xs">{(dest as any)?.deliveryDate || '-'}</td>
                                                            <td className="p-2 text-center border text-[11px] sm:text-xs">{dest?.unloadTime || '-'}</td>
                                                            <td className="p-2 text-center border text-[11px] sm:text-xs">{formatDestinationFreightCost(dest?.freightCost)}</td>
                                                        </React.Fragment>
                                                    );
                                                }
                                                return (
                                                    <React.Fragment key={i}>
                                                        <td className="p-2 text-center border">{dest ? resolveDestinationRepTypeLabel(ann, dest) : '-'}</td>
                                                        <td className="p-2 text-center border">{dest?.city || '-'}</td>
                                                        <td className="p-2 text-center border">{dest?.tonnage != null ? formatTonnageKg(parseNumericField(dest.tonnage)) : '-'}</td>
                                                        <td className="p-2 text-center border">{(dest as any)?.deliveryDate || '-'}</td>
                                                        <td className="p-2 text-center border">{dest?.unloadTime || '-'}</td>
                                                        <td className="p-2 text-center border">{formatDestinationFreightCost(dest?.freightCost)}</td>
                                                    </React.Fragment>
                                                );
                                            })}
                                        </>
                                    ) : (
                                        visibleColumns.map(col => (
                                            <td
                                                key={col.header}
                                                className={`text-center align-middle whitespace-normal leading-tight break-words ${getColumnCellClass(col.header)}`}
                                            >
                                                {col.render(ann, idx, props)}
                                            </td>
                                        ))
                                    )}

                                    <td className="p-1 text-center align-middle sticky -left-px z-10 col-operations overflow-visible" style={{ backgroundColor: rowStickyBg }}>
                                        <div className="flex gap-1 flex-wrap justify-center">
                                            {isPersonalTransportUser && isHandoffAtCarrier && (
                                                <div className="w-full text-[10px] text-purple-800 leading-tight mb-1 px-1">
                                                    <div>نزد باربری: {ann.carrierName || '—'}</div>
                                                    {(ann.assignedDriverName || ann.assignedVehiclePlate) && (
                                                        <div className="text-slate-600">
                                                            {[ann.assignedDriverName, ann.assignedVehiclePlate].filter(Boolean).join(' | ')}
                                                        </div>
                                                    )}
                                                </div>
                                            )}
                                            {canPerformActions && !isCarrierUser && <button disabled={!canTakeAction || isAssignedByOther} onClick={() => handleOpenDialog('assign', ann)} className={`flex items-center gap-1 px-3 py-1 bg-slate-600 text-white rounded-md text-xs hover:bg-slate-700 ${disabledClasses}`}><PencilIcon className="w-3 h-3"/>{[FreightAnnouncementStatus.PendingCompanyAssignment, FreightAnnouncementStatus.PendingPersonalAssignment].includes(ann.status) ? 'تخصیص' : 'ویرایش'}</button>}
                                            {canPerformActions && (ann.lineType === FreightLineType.Ambient || ann.lineType === 'Ambient' || ann.lineType === 'لبنیات-فروتلند') && ann.destinations.length >= 1 && <button disabled={!canTakeAction || isAssignedByOther} onClick={() => handleOpenDialog('transfer', ann)} title="جابجایی مقصد" className={`p-1 bg-yellow-500 text-white rounded-md text-xs hover:bg-yellow-600 ${disabledClasses}`}><SwitchHorizontalIcon className="w-4 h-4"/></button>}
                                            {canPerformActions && !isCarrierUser && <button disabled={!canForward} onClick={() => {
                                                const isAmbientPersonal =
                                                    isPersonalTransportUser &&
                                                    (ann.lineType === FreightLineType.Ambient || ann.lineType === 'Ambient' || ann.lineType === 'لبنیات-فروتلند');
                                                if (isAmbientPersonal && onReferToCarrier) {
                                                    setReferDialogAnns([ann]);
                                                } else {
                                                    onForward(ann.id);
                                                }
                                            }} title="ارجاع" className={`px-3 py-1 bg-purple-500 text-white rounded-md text-xs hover:bg-purple-600 disabled:opacity-50 disabled:cursor-not-allowed`}>ارجاع</button>}
                                            {isCarrierUser && isWithCarrierHandoff(ann) && (
                                                <>
                                                    <button
                                                        onClick={() => handleOpenDialog('assign', ann)}
                                                        className="px-3 py-1 bg-slate-600 text-white rounded-md text-xs hover:bg-slate-700"
                                                    >
                                                        {ann.status === FreightAnnouncementStatus.Assigned ? 'ویرایش' : 'تخصیص'}
                                                    </button>
                                                    <button
                                                        onClick={() => {
                                                            const reason = window.prompt('دلیل برگشت (اختیاری):') || '';
                                                            onCarrierReturn?.(ann.id, reason);
                                                        }}
                                                        className="px-3 py-1 bg-amber-600 text-white rounded-md text-xs hover:bg-amber-700"
                                                    >
                                                        برگشت
                                                    </button>
                                                    {ann.status === FreightAnnouncementStatus.Assigned && (
                                                        <button
                                                            onClick={() => onCarrierComplete?.(ann.id)}
                                                            className="px-3 py-1 bg-green-600 text-white rounded-md text-xs hover:bg-green-700"
                                                        >
                                                            اتمام
                                                        </button>
                                                    )}
                                                </>
                                            )}
                                            {canPerformActions && ann.status !== FreightAnnouncementStatus.Cancelled && ann.status !== FreightAnnouncementStatus.Finalized && <button disabled={!canTakeAction || isAssignedByOther} onClick={() => onCancel(ann.id)} title="لغو تخصیص (راننده و خودرو پاک می‌شود)" className={`px-3 py-1 bg-red-500 text-white rounded-md text-xs hover:bg-red-600 ${disabledClasses}`}>لغو</button>}
                                            {canPerformActions && !isCarrierUser && <button disabled={isAssignedToOtherTransport} onClick={() => handleOpenDialog('change', ann)} title="درخواست تغییر/تقسیم" className={`px-3 py-1 bg-sky-600 text-white rounded-md text-xs hover:bg-sky-700 ${disabledClasses}`}>درخواست تغییر</button>}
                                            {isPersonalTransportUser &&
                                                isAmbientPersonalReferTab &&
                                                canPersonalCancelCarrierRefer(ann) &&
                                                onCancelCarrierRefer && (
                                                <button
                                                    onClick={() => onCancelCarrierRefer(ann.id)}
                                                    className="px-2 py-1 bg-amber-500 text-white rounded-md text-xs hover:bg-amber-600"
                                                    title="لغو ارجاع به باربری"
                                                >
                                                    لغو ارجاع
                                                </button>
                                            )}
                                            {onOpenHistory && !isCarrierUser && <button onClick={() => onOpenHistory(ann.id, ann.announcementCode)} title="مشاهده تاریخچه تغییرات" className="flex items-center gap-1 px-2 py-1 bg-sky-100 text-sky-700 rounded-md text-xs hover:bg-sky-200"><HistoryIcon className="w-4 h-4"/><span>تاریخچه</span></button>}
                                            {renderWarehouseOps(ann)}
                                        </div>
                                    </td>
                                </tr>
                                );
                            })
                            )}
                        </tbody>
                    </table>
                </div>
            </div>
             {selectedAnnouncement && dialog === 'assign' && <AssignmentDialog announcement={selectedAnnouncement} drivers={drivers} vehicles={vehicles} personalDrivers={personalDrivers} personalVehicles={personalVehicles} onUpdateAssignment={onUpdateAssignment} currentUser={currentUser} onChangeRequest={onChangeRequest} onChangeVehicleType={onChangeVehicleType} onOpenHistory={onOpenHistory} onOpenAssignmentDialog={onOpenAssignmentDialog} activeLine={activeLine} setActiveLine={setActiveLine} finalizePermissions={finalizePermissions} onClose={handleCloseDialog} />}
             <React.Suspense fallback={null}>
             {selectedAnnouncement && dialog === 'transfer' && <DestinationTransferDialog allAnnouncements={liveAnnouncements} sourceAnnouncement={selectedAnnouncement} onClose={handleCloseDialog} onSave={props.onTransferDestination} />}
             </React.Suspense>
             {selectedAnnouncement && dialog === 'change' && <ChangeRequestDialog announcement={selectedAnnouncement} onClose={handleCloseDialog} onSubmit={props.onChangeRequest} />}
             {lisDialogAnn && (
             <React.Suspense fallback={null}>
                <WarehouseLisCodeDialog
                    announcement={lisDialogAnn}
                    onClose={() => setLisDialogAnn(null)}
                    onSaved={() => {
                        window.dispatchEvent(new CustomEvent('announcements-updated'));
                        onRefresh && onRefresh();
                    }}
                />
             </React.Suspense>
             )}
             {iceCreamRemittanceAnn && (
             <React.Suspense fallback={null}>
                <WarehouseIceCreamRemittanceDialog
                    announcement={iceCreamRemittanceAnn}
                    onClose={() => setIceCreamRemittanceAnn(null)}
                    onSaved={() => {
                        window.dispatchEvent(new CustomEvent('announcements-updated'));
                        onRefresh && onRefresh();
                    }}
                />
             </React.Suspense>
             )}
             {receiverManageOpen && (
             <React.Suspense fallback={null}>
                <RemittanceReceiverManageDialog onClose={() => setReceiverManageOpen(false)} />
             </React.Suspense>
             )}
             {referDialogAnns && referDialogAnns.length > 0 && onReferToCarrier && (
                <CarrierReferDialog
                    announcements={referDialogAnns}
                    carriers={carriers}
                    onClose={() => setReferDialogAnns(null)}
                    onRefer={async (carrierId, items) => {
                        if (items.length === 1) {
                            const result = await onReferToCarrier(
                                items[0].announcementId,
                                carrierId,
                                items[0].totalFreightCost,
                                items[0].destinationFreightCosts
                            );
                            if (result && 'ok' in result) {
                                alert(
                                    result.ok
                                        ? result.message || 'ارجاع به باربری انجام شد.'
                                        : result.message || 'خطا در ارجاع به باربری'
                                );
                            }
                        } else if (onReferToCarrierBulk) {
                            await onReferToCarrierBulk(carrierId, items);
                        } else {
                            for (const item of items) {
                                await onReferToCarrier(
                                    item.announcementId,
                                    carrierId,
                                    item.totalFreightCost,
                                    item.destinationFreightCosts
                                );
                            }
                        }
                        setReferDialogAnns(null);
                    }}
                    onReferToCompany={
                        referDialogAnns.length === 1
                            ? () => {
                                  onForward(referDialogAnns[0].id);
                                  setReferDialogAnns(null);
                              }
                            : undefined
                    }
                />
             )}
             <React.Suspense fallback={null}>
             {baleReportOpen && (
             <BaleReportDialog
                open={baleReportOpen}
                onClose={() => setBaleReportOpen(false)}
                rows={companyBaleReportRows}
             />
             )}
             {dairyArrangementOpen && (
             <DairyRouteArrangementDialog
                key={`dairy-arr-${dairyWeekDayTab || 'none'}`}
                isOpen={dairyArrangementOpen}
                onClose={() => setDairyArrangementOpen(false)}
                announcements={dairyArrangementAnnouncements}
                arrangementWeekDay={dairyWeekDayTab}
                userId={currentUser.id}
                userName={
                    currentUser.username && currentUser.name
                        ? `${currentUser.username} - ${currentUser.name}`
                        : currentUser.username || currentUser.name
                }
                onTransferDestination={onTransferDestination}
                onSplitDestinationToNew={onSplitDestinationToNew}
                onReturnToCreator={
                    currentUser.role === UserRole.Transportation_Personal_Vehicle_User || currentUser.role === UserRole.Admin
                        ? onReturnToCreator
                        : undefined
                }
                onReturnDestinationToCreator={
                    currentUser.role === UserRole.Transportation_Personal_Vehicle_User || currentUser.role === UserRole.Admin
                        ? onReturnDestinationToCreator
                        : undefined
                }
                onChangeVehicleType={onChangeVehicleType}
                onRefresh={onRefresh}
             />
             )}
             {isSummaryOpen && (
             <TransportLiveSummaryDialog
                open={isSummaryOpen}
                onClose={() => setIsSummaryOpen(false)}
                announcements={displayAnnouncements}
                activeLine={activeLine}
                pendingSubLine={pendingSubLine}
                personalDrivers={personalDrivers}
             />
             )}
             </React.Suspense>
             {isRulesOpen && (
                <div className="fixed inset-0 bg-black bg-opacity-50 flex justify-center items-center z-50" onClick={() => setIsRulesOpen(false)}>
                    <div className="bg-white rounded-xl shadow-2xl w-full max-w-2xl p-4" onClick={e => e.stopPropagation()}>
                        <React.Suspense fallback={<div className="text-sm text-slate-500 p-4">در حال بارگذاری...</div>}>
                            <WorkflowRules view={View.TransportLive} userRole={currentUser.role} />
                        </React.Suspense>
                         <button onClick={() => setIsRulesOpen(false)} className="mt-4 px-4 py-2 bg-slate-200 rounded-md text-sm">بستن</button>
                    </div>
                </div>
             )}
             <style>{`
                .input-style { display: block; width:100%; padding: 0.5rem 0.75rem; background-color: white; border: 1px solid #cbd5e1; border-radius: 0.375rem; font-size: 0.875rem; box-shadow: 0 1px 2px 0 rgb(0 0 0 / 0.05); } .input-style:focus { outline: none; border-color: #0ea5e9; box-shadow: 0 0 0 1px #0ea5e9; } .input-style:disabled { background-color: #f1f5f9; color: #64748b; } .input-compact { display: block; width: 11rem; max-width: 100%; padding: 0.4rem 0.6rem; background-color: white; border: 1px solid #cbd5e1; border-radius: 0.375rem; font-size: 0.875rem; box-shadow: 0 1px 2px 0 rgb(0 0 0 / 0.05); } .input-compact:focus { outline: none; border-color: #0ea5e9; box-shadow: 0 0 0 1px #0ea5e9; } .input-compact-w36 { width: 9rem; } .input-compact-w32 { width: 8rem; } .input-compact-w28 { width: 7rem; }
                .transport-live-fit-table th,
                .transport-live-fit-table td {
                    white-space: normal;
                    word-break: break-word;
                    overflow-wrap: anywhere;
                    line-height: 1.25;
                    vertical-align: middle;
                }
                .transport-live-fit-table td .font-mono,
                .transport-live-fit-table td span {
                    white-space: normal;
                    word-break: break-word;
                }
                .transport-live-fit-table .col-checkbox { width: 2rem; }
                .transport-live-fit-table .col-operations { width: 10.5rem; }
                .warehouse-keeper-ops .transport-live-fit-table .col-operations { width: 9.5rem; }
                .transport-live-fit-table th input { min-width: 0; width: 100%; max-width: 100%; }
                .transport-live-dairy-compact-wrap[data-sticky-rows='compact'] {
                    overflow-x: hidden;
                }
                .transport-live-dairy-compact {
                    table-layout: fixed;
                    width: 100%;
                }
                .transport-live-dairy-compact th,
                .transport-live-dairy-compact td {
                    white-space: normal;
                    word-break: break-word;
                    overflow-wrap: break-word;
                    line-height: 1.25;
                    vertical-align: middle;
                    overflow: hidden;
                    border: 1px solid #e2e8f0;
                }
                .transport-live-dairy-compact .col-destinations {
                    overflow: visible;
                    vertical-align: top;
                    font-size: 0.6875rem;
                    line-height: 1.4;
                }
                @media (min-width: 640px) {
                    .transport-live-dairy-compact .col-destinations {
                        font-size: 0.75rem;
                    }
                }
                .transport-live-dairy-compact .dairy-compact-cell {
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    min-height: 1.35rem;
                }
                .transport-live-dairy-compact .col-checkbox { width: 1.75rem; }
                .transport-live-dairy-compact .col-operations { width: 9%; min-width: 0; vertical-align: middle; overflow: visible; }
                .warehouse-keeper-ops .transport-live-dairy-compact .col-operations { width: 14%; min-width: 8rem; overflow: visible; }
                .transport-live-dairy-compact .col-row { width: 2%; white-space: nowrap; vertical-align: middle; }
                .transport-live-dairy-compact .col-creator { width: 6%; vertical-align: middle; }
                .transport-live-dairy-compact .col-vehicle-type { width: 4%; white-space: nowrap; vertical-align: middle; }
                .transport-live-dairy-compact .col-origin { width: 5.5%; vertical-align: middle; }
                .transport-live-dairy-compact .col-tonnage { width: 4.5%; white-space: nowrap; vertical-align: middle; }
                .transport-live-dairy-compact .col-destinations { width: 26%; min-width: 12rem; }
                .transport-live-dairy-compact .col-cargo-value { width: 5%; white-space: nowrap; vertical-align: middle; }
                .transport-live-dairy-compact .col-platform-time { width: 7%; white-space: nowrap; vertical-align: middle; }
                .transport-live-dairy-compact .col-created-at { width: 6%; white-space: nowrap; vertical-align: middle; }
                .transport-live-dairy-compact thead th {
                    background: #f8fafc;
                    font-size: 0.65rem;
                    line-height: 1.25;
                    vertical-align: bottom;
                }
                .dest-compact-list { display: flex; flex-direction: column; gap: 0.25rem; width: 100%; min-width: 0; }
                .dest-compact-line {
                    display: flex;
                    gap: 0.22rem;
                    align-items: flex-start;
                    padding-bottom: 0.22rem;
                    border-bottom: 1px solid #f1f5f9;
                }
                .dest-compact-line:last-child { border-bottom: none; padding-bottom: 0; }
                .dest-compact-num {
                    flex-shrink: 0;
                    width: 1rem;
                    height: 1rem;
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    border-radius: 9999px;
                    background: #e2e8f0;
                    color: #475569;
                    font-size: 0.6rem;
                    font-weight: 700;
                    margin-top: 0.08rem;
                }
                .dest-compact-body {
                    flex: 1;
                    min-width: 0;
                    display: flex;
                    flex-wrap: wrap;
                    gap: 0.1rem 0.15rem;
                    align-items: baseline;
                    justify-content: flex-start;
                    text-align: right;
                }
                .dest-compact-city { font-weight: 600; color: #1e40af; }
                .dest-compact-tonnage { color: #64748b; font-size: 0.95em; }
                .dest-compact-dot { color: #cbd5e1; user-select: none; }
                .dest-compact-rep { color: #7e22ce; }
                .dest-compact-brand { color: #334155; }
                .dest-compact-lis { color: #4338ca; font-family: ui-monospace, monospace; font-size: 0.98em; font-weight: 700; }
                .dest-compact-products { color: #047857; }
                .dest-compact-date { color: #15803d; white-space: nowrap; }
             `}</style>
        </div>
    );
};

// --- Dialog Components ---
const AssignmentDialog: React.FC<Omit<TransportLiveProps, 'announcements' | 'onFinalize' | 'onTransferDestination' | 'onForward' | 'onCancel'> & { announcement: FreightAnnouncement, onClose: () => void }> =
(props) => {
    const { announcement, drivers, vehicles, personalDrivers, personalVehicles, onClose, onUpdateAssignment, currentUser, onChangeRequest, onChangeVehicleType } = props;
    
    // Helper function for vehicle identifier
    const getVehicleIdentifier = (id: string | undefined, vehicles: Vehicle[]) => {
        if (!id) return '-';
        const v = vehicles.find(v => v.id === id);
        if (!v) return 'نامشخص';
        
        const result = v.plateNumber ? formatPlateNumber(v.plateNumber) : v.serialNumber || 'نامشخص';
        return result;
    };

    // --- Company User State ---
    const [driverEmployeeId, setDriverEmployeeId] = useState('');
    const [foundCompanyDriver, setFoundCompanyDriver] = useState<Driver | null>(null);
    const [vehicleInternalId, setVehicleInternalId] = useState('');
    const [foundVehicle, setFoundVehicle] = useState<Vehicle | null>(null);
    
    // --- Personal User State ---
    const [nationalId, setNationalId] = useState('');
    const [foundPersonalDriver, setFoundPersonalDriver] = useState<any | null | 'not_found'>(null);
    const [personalDriverDetails, setPersonalDriverDetails] = useState({ name: '', mobile: '', driverSmartId: '' });
    const [personalVehicleDetails, setPersonalVehicleDetails] = useState({ type: '', plate: '', truckSmartId: '' });
    const [plateParts, setPlateParts] = useState<IranianPlateParts>({
        part1: '',
        letter: DEFAULT_PLATE_LETTER,
        part2: '',
        cityCode: '',
    });

    const isIceCreamAnnouncement =
        announcement.lineType === FreightLineType.IceCream ||
        announcement.lineType === 'IceCream' ||
        announcement.lineType === 'بستنی';

    const isCarrierAssignmentUser = currentUser.role === UserRole.CarrierUser;
    const isPersonalAssignmentUser = currentUser.role === UserRole.Transportation_Personal_Vehicle_User;
    const isTariffFreightRequired =
        isCarrierAssignmentUser ||
        (isPersonalAssignmentUser && isPendingBillOfLading(announcement));

    const isDairyAmbientIsolated = isCarrierAssignmentUser
        ? false
        : isDairyAmbientPersonalIsolatedAssignment(announcement);
    const isAmbientIsolatedLine =
        isDairyAmbientIsolated && matchesFreightLine(announcement, FreightLineType.Ambient);
    const isDairyIsolatedLine =
        isDairyAmbientIsolated && matchesFreightLine(announcement, FreightLineType.Dairy);
    /** فقط لبنیات-فروتلند: فاز نام باربری با تماس/پلاک پیش‌فرض ۱۱ — قبل از هر تخصیص واقعی */
    const isAmbientCarrierPhase =
        isAmbientIsolatedLine &&
        !isPendingBillOfLading(announcement) &&
        !hasRealPersonalDriverAssignment(announcement);
    const isPendingBolEdit = isDairyAmbientIsolated && isPendingBillOfLading(announcement);
    const displayCarrierName = getCarrierName(announcement, personalDrivers);

    const handlePlatePartsChange = (next: IranianPlateParts) => {
        setPlateParts(next);
        setPersonalVehicleDetails((s) => ({ ...s, plate: formatIranianPlateString(next) }));
    };
    const [foundPersonalVehicle, setFoundPersonalVehicle] = useState<any | null | 'not_found'>(null);
    const [personalFormMode, setPersonalFormMode] = useState<'simple' | 'detailed'>('simple');
    const [destinations, setDestinations] = useState<Destination[]>([]);
    const [costMode, setCostMode] = useState<'manual' | 'auto'>('manual');
    const [autoTotalCost, setAutoTotalCost] = useState(''); // فقط string با فرمت (مثل "1,234,567")
    const [displayFreightCosts, setDisplayFreightCosts] = useState<{ [key: string]: string }>({});
    
    // States for search results
    const [searchDriverResults, setSearchDriverResults] = useState<any[]>([]);
    const [searchVehicleResults, setSearchVehicleResults] = useState<any[]>([]);
    const [showDriverDropdown, setShowDriverDropdown] = useState(false);
    const [showVehicleDropdown, setShowVehicleDropdown] = useState(false);
    
    // States for company driver search results
    const [searchCompanyDriverResults, setSearchCompanyDriverResults] = useState<any[]>([]);
    const [showCompanyDriverDropdown, setShowCompanyDriverDropdown] = useState(false);
    const [companyDriverSearching, setCompanyDriverSearching] = useState(false);
    const [helperEmployeeId, setHelperEmployeeId] = useState('');
    const [foundHelperDriver, setFoundHelperDriver] = useState<Driver | null>(null);
    const [searchHelperDriverResults, setSearchHelperDriverResults] = useState<any[]>([]);
    const [showHelperDriverDropdown, setShowHelperDriverDropdown] = useState(false);
    const [helperDriverSearching, setHelperDriverSearching] = useState(false);
    
    // --- Common State ---
    const [blNumber, setBlNumber] = useState(announcement.billOfLadingNumber || '');
    const [tariffFreightInput, setTariffFreightInput] = useState(() => {
        const n = parseNumericField(announcement.tariffFreightCost);
        return n > 0 ? formatPersianGroupedNumber(n) : '';
    });
    const [notes, setNotes] = useState(announcement.notes || '');
    const lastHydratedAnnouncementIdRef = useRef<string | null>(null);

    useEffect(() => {
        if (lastHydratedAnnouncementIdRef.current === announcement.id) return;
        lastHydratedAnnouncementIdRef.current = announcement.id;

        if (announcement.assignmentType === 'company') {
            const driver = drivers.find(d => d.id === announcement.assignedDriverId);
            const vehicle = vehicles.find(v => v.id === announcement.assignedVehicleId);
            if (driver) { setDriverEmployeeId(driver.employeeId); setFoundCompanyDriver(driver); }
            if (vehicle) { 
                // استفاده از vehicleCode اگر موجود باشد، وگرنه id
                setVehicleInternalId(vehicle.vehicleCode || vehicle.id); 
                setFoundVehicle(vehicle); 
            }
            const helper =
                drivers.find((d) => d.id === announcement.helperDriverId) ||
                (announcement.helperDriverId
                    ? ({
                          id: announcement.helperDriverId,
                          name: announcement.helperDriverName || '',
                          employeeId: announcement.helperDriverEmployeeId || '',
                          mobile: announcement.helperDriverContact || '',
                      } as Driver)
                    : null);
            if (helper) {
                setHelperEmployeeId(helper.employeeId || helper.name || '');
                setFoundHelperDriver(helper);
            }
        } else if (announcement.assignmentType === 'personal') {
            if (isDairyAmbientPersonalIsolatedAssignment(announcement)) {
                setFoundPersonalDriver(null);
                setFoundPersonalVehicle(null);
                setPersonalFormMode('simple');
                setNationalId('');

                const pendingBol = isPendingBillOfLading(announcement);
                const annName = (announcement.assignedDriverName || '').trim();
                const annContact = (announcement.assignedDriverContact || '').trim();
                const annPlate = (announcement.assignedVehiclePlate || '').trim();
                const resolvedPlate = (() => {
                    const fromState = getAssignedVehiclePlate(announcement, vehicles, personalVehicles);
                    if (fromState && fromState !== '-') return fromState.trim();
                    return annPlate;
                })();
                const vehicleType = announcement.vehicleType || '';

                if (pendingBol) {
                    const driverFromPd = announcement.assignedDriverId
                        ? personalDrivers.find((d) => d.id === announcement.assignedDriverId)
                        : undefined;
                    const driverNameFromPd = driverFromPd?.name?.trim() || '';
                    const contactFromPd = driverFromPd?.mobile?.trim() || '';
                    const hadRealContact =
                        Boolean(annContact) && annContact !== DAIRY_AMBIENT_PLACEHOLDER_MOBILE;
                    const hadRealPlate =
                        Boolean(resolvedPlate) &&
                        resolvedPlate !== DAIRY_AMBIENT_PLACEHOLDER_PLATE;
                    const driverNameForForm = annName || driverNameFromPd;
                    const contactForForm = hadRealContact
                        ? annContact
                        : contactFromPd && contactFromPd !== DAIRY_AMBIENT_PLACEHOLDER_MOBILE
                          ? contactFromPd
                          : '';
                    const plateForForm = hadRealPlate
                        ? resolvedPlate
                        : isAmbientIsolatedLine
                          ? DAIRY_AMBIENT_PLACEHOLDER_PLATE
                          : '';

                    setPersonalDriverDetails({
                        name: driverNameForForm,
                        mobile: contactForForm,
                        driverSmartId: '',
                    });
                    const platePartsForForm = parseIranianPlateString(plateForForm);
                    setPlateParts(platePartsForForm);
                    setPersonalVehicleDetails({
                        type: vehicleType,
                        plate: formatIranianPlateString(platePartsForForm),
                        truckSmartId: '',
                    });
                } else if (isAmbientIsolatedLine && !hasRealPersonalDriverAssignment(announcement)) {
                    const carrierLabel = getCarrierName(announcement, personalDrivers);
                    const placeholderPlateParts = parseIranianPlateString(DAIRY_AMBIENT_PLACEHOLDER_PLATE);
                    setPersonalDriverDetails({
                        name: carrierLabel !== '-' ? carrierLabel : '',
                        mobile: DAIRY_AMBIENT_PLACEHOLDER_MOBILE,
                        driverSmartId: '',
                    });
                    setPlateParts(placeholderPlateParts);
                    setPersonalVehicleDetails({
                        type: vehicleType,
                        plate: DAIRY_AMBIENT_PLACEHOLDER_PLATE,
                        truckSmartId: '',
                    });
                } else {
                    const driverNameFromPd =
                        announcement.assignedDriverId
                            ? personalDrivers.find((d) => d.id === announcement.assignedDriverId)?.name?.trim() || ''
                            : '';
                    const driverNameForForm = annName || driverNameFromPd;
                    const hadRealContact =
                        Boolean(annContact) && annContact !== DAIRY_AMBIENT_PLACEHOLDER_MOBILE;
                    const hadRealPlate =
                        Boolean(resolvedPlate) &&
                        resolvedPlate !== DAIRY_AMBIENT_PLACEHOLDER_PLATE;
                    const platePartsForDairy = hadRealPlate
                        ? parseIranianPlateString(resolvedPlate)
                        : {
                              part1: '',
                              letter: DEFAULT_PLATE_LETTER,
                              part2: '',
                              cityCode: '',
                          };
                    setPersonalDriverDetails({
                        name: driverNameForForm,
                        mobile: hadRealContact ? annContact : '',
                        driverSmartId: '',
                    });
                    setPlateParts(platePartsForDairy);
                    setPersonalVehicleDetails({
                        type: vehicleType,
                        plate: hadRealPlate ? formatIranianPlateString(platePartsForDairy) : '',
                        truckSmartId: '',
                    });
                }
            } else {
            const driver = personalDrivers.find(d => d.id === announcement.assignedDriverId);
            if(driver) {
                setNationalId(driver.nationalId);
                setFoundPersonalDriver(driver);
                setPersonalDriverDetails({ name: driver.name, mobile: driver.mobile, driverSmartId: driver.driverSmartId || '' });
                // پیش‌فرض ویرایش: فرم ساده (کاربر در صورت نیاز تفصیلی را انتخاب می‌کند)
                setPersonalFormMode('simple');
            } else if (announcement.vehicleType) {
                setPersonalVehicleDetails(s => ({
                    ...s,
                    type: s.type || announcement.vehicleType || '',
                }));
            }
            
            // Set vehicle details if assigned
            if (announcement.assignedVehicleId) {
                const vehicle = personalVehicles.find(v => v.id === announcement.assignedVehicleId);
                if(vehicle) {
                    setPersonalVehicleDetails({ 
                        truckSmartId: vehicle.truckSmartId,
                        type: vehicle.vehicleType, 
                        plate: `${vehicle.platePart1}${vehicle.plateLetter}${vehicle.platePart2}-${vehicle.plateCityCode}`
                    });
                    setPlateParts({
                        part1: vehicle.platePart1 || '',
                        letter: vehicle.plateLetter || 'ع',
                        part2: vehicle.platePart2 || '',
                        cityCode: vehicle.plateCityCode || ''
                    });
                    setFoundPersonalVehicle(vehicle);
                }
            }
            }
        }
        const destsCopy = JSON.parse(JSON.stringify(announcement.destinations)); // Deep copy
        setDestinations(destsCopy);
        setBlNumber(announcement.billOfLadingNumber || '');
        {
            const tariffN = parseNumericField(announcement.tariffFreightCost);
            setTariffFreightInput(tariffN > 0 ? formatPersianGroupedNumber(tariffN) : '');
        }
        setNotes(announcement.notes || '');
        
        // مقداردهی اولیه displayFreightCosts با فرمت (کاما مثل فیلد کرایه کل)
        const initialDisplayCosts: { [key: string]: string } = {};
        destsCopy.forEach((dest: any) => {
            if (dest.freightCost && dest.freightCost > 0) {
                const value = String(dest.freightCost);
                initialDisplayCosts[dest.id] = value.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
            }
        });
        setDisplayFreightCosts(initialDisplayCosts);
        
        // اگر تخصیص شخصی است، کرایه‌ها را مدیریت کن
        if (announcement.assignmentType === 'personal' && destsCopy.length > 0) {
            const existingTotalCost = destsCopy.reduce((sum: number, d: any) => sum + (Number(d.freightCost) || 0), 0);
            const totalTonnage = sumDestinationTonnageKg(destsCopy);
            
            if (isCarrierAssignmentUser) {
                const locked = parseNumericField(announcement.totalFreightCost);
                if (locked > 0) {
                    const formatted = formatNumericInputDisplay(String(Math.round(locked)));
                    setAutoTotalCost(formatted);
                    setCostMode('auto');
                } else if (announcement.freightCostLockedAt) {
                    setCostMode('auto');
                    setAutoTotalCost('');
                } else {
                    setCostMode('auto');
                    setAutoTotalCost('');
                }
            } else if (existingTotalCost > 0) {
                const formatted = formatNumericInputDisplay(String(Math.round(existingTotalCost)));
                setAutoTotalCost(formatted);
                setCostMode('manual');
            } else {
                const fromAnnouncementTotal = parseNumericField(announcement.totalFreightCost);
                if (fromAnnouncementTotal > 0) {
                    setAutoTotalCost(
                        formatNumericInputDisplay(String(Math.round(fromAnnouncementTotal)))
                    );
                    setCostMode('manual');
                } else {
                    setCostMode('manual');
                    setAutoTotalCost('');
                    const updatedDests = destsCopy.map((dest: any) => ({ ...dest, freightCost: 0 }));
                    setDestinations(updatedDests);
                }
            }
        } else if (announcement.assignmentType !== 'personal') {
            // برای تخصیص شرکت، حالت دستی را فعال کن
            setCostMode('manual');
            setAutoTotalCost('');
        }
    }, [announcement.id, announcement.totalFreightCost, announcement.freightCostLockedAt, drivers, vehicles, personalVehicles]);
    
    // محاسبه خودکار کرایه هر مقصد بر اساس کرایه کل و تناژ (در حالت auto)
    useEffect(() => {
        if(costMode === 'auto' && destinations.length > 0 && autoTotalCost) {
            const totalCost = parseNumericField(autoTotalCost);
            if(totalCost > 0) {
                const totalTonnage = sumDestinationTonnageKg(destinations);
                if(totalTonnage > 0) {
                    // محاسبه کرایه هر مقصد بر اساس نسبت تناژ
                    setDestinations(prevDests => {
                        // بررسی اینکه آیا کرایه‌ها قبلاً محاسبه شده‌اند یا نه (برای جلوگیری از حلقه)
                        const currentTotal = prevDests.reduce((sum, d) => sum + (Number(d.freightCost) || 0), 0);
                        const expectedTotal = totalCost;
                        // اگر تفاوت کمتر از 1 ریال است، نیازی به محاسبه مجدد نیست
                        if(Math.abs(currentTotal - expectedTotal) < 1) {
                            return prevDests;
                        }
                        
                        const updatedDests = prevDests.map(dest => {
                            const tonnageRatio = parseNumericField(dest.tonnage) / totalTonnage;
                            return {...dest, freightCost: Math.round(totalCost * tonnageRatio)};
                        });
                        
                        // به‌روزرسانی displayFreightCosts با فرمت کاما (مثل فیلد کرایه کل)
                        const newDisplayCosts: { [key: string]: string } = {};
                        updatedDests.forEach((dest: any) => {
                            if (dest.freightCost && dest.freightCost > 0) {
                                const value = String(dest.freightCost);
                                newDisplayCosts[dest.id] = value.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
                            } else {
                                newDisplayCosts[dest.id] = '';
                            }
                        });
                        setDisplayFreightCosts(newDisplayCosts);
                        return updatedDests;
                    });
                }
            }
        }
    }, [autoTotalCost, costMode]);

    // محاسبه مجموع کرایه‌های مقاصد (برای استفاده در حالت دستی)
    const manualTotalCost = useMemo(() => {
        if(costMode === 'manual' && destinations.length > 0) {
            return destinations.reduce((sum, d) => sum + (Number(d.freightCost) || 0), 0);
        }
        return 0;
    }, [destinations, costMode]);

    // به‌روزرسانی کرایه کل وقتی در حالت دستی کرایه‌های مقاصد تغییر می‌کنند
    useEffect(() => {
        if(costMode === 'manual' && destinations.length > 0) {
            if(manualTotalCost > 0) {
                const formatted = formatNumericInputDisplay(String(Math.round(manualTotalCost)));
                const currentFormatted = String(parseNumericField(autoTotalCost));
                if(currentFormatted !== String(manualTotalCost)) {
                    setAutoTotalCost(formatted);
                }
            } else {
                setAutoTotalCost('');
            }
        }
    }, [manualTotalCost, costMode]);

    const handleCompanyDriverLookup = async () => {
        const query = driverEmployeeId.trim();
        if (query.length < 2) {
            alert('لطفاً حداقل 2 کاراکتر وارد کنید.');
            return;
        }
        
        setCompanyDriverSearching(true);
        try {
            const token = localStorage.getItem('token');
            const response = await fetch(getApiUrl(`dispatch/search/drivers?q=${encodeURIComponent(query)}`), {
                headers: token ? { 'Authorization': `Bearer ${token}` } : {}
            });
            
            if (response.ok) {
                const drivers = await response.json();
                setSearchCompanyDriverResults(drivers);
                
                if (drivers.length === 0) {
                    setFoundCompanyDriver(null);
                    setShowCompanyDriverDropdown(false);
                    alert('راننده با این کد پرسنلی یا نام یافت نشد.');
                } else {
                    // همیشه dropdown نمایش بده تا کاربر انتخاب کند
                    setShowCompanyDriverDropdown(true);
                    setFoundCompanyDriver(null);
                }
            } else {
                setFoundCompanyDriver(null);
                setShowCompanyDriverDropdown(false);
                alert('خطا در جستجوی راننده.');
            }
        } catch (error) {
            console.error('Error searching company driver:', error);
            setFoundCompanyDriver(null);
            setShowCompanyDriverDropdown(false);
            alert('خطا در جستجوی راننده.');
        } finally {
            setCompanyDriverSearching(false);
        }
    };
    
    const handleCompanyDriverSelection = (driver: any) => {
        setDriverEmployeeId(driver.employeeId || driver.name || '');
        setFoundCompanyDriver(driver);
        setShowCompanyDriverDropdown(false);
        setSearchCompanyDriverResults([]);
    };

    const handleHelperDriverLookup = async () => {
        const query = helperEmployeeId.trim();
        if (query.length < 2) {
            alert('لطفاً حداقل 2 کاراکتر وارد کنید.');
            return;
        }
        setHelperDriverSearching(true);
        try {
            const token = localStorage.getItem('token');
            const response = await fetch(getApiUrl(`dispatch/search/drivers?q=${encodeURIComponent(query)}`), {
                headers: token ? { 'Authorization': `Bearer ${token}` } : {}
            });
            if (response.ok) {
                const found = await response.json();
                setSearchHelperDriverResults(found);
                if (found.length === 0) {
                    setFoundHelperDriver(null);
                    setShowHelperDriverDropdown(false);
                    alert('راننده با این کد پرسنلی یا نام یافت نشد.');
                } else {
                    setShowHelperDriverDropdown(true);
                    setFoundHelperDriver(null);
                }
            } else {
                setFoundHelperDriver(null);
                setShowHelperDriverDropdown(false);
                alert('خطا در جستجوی راننده.');
            }
        } catch (error) {
            console.error('Error searching helper driver:', error);
            setFoundHelperDriver(null);
            setShowHelperDriverDropdown(false);
            alert('خطا در جستجوی راننده.');
        } finally {
            setHelperDriverSearching(false);
        }
    };

    const handleHelperDriverSelection = (driver: any) => {
        setHelperEmployeeId(driver.employeeId || driver.name || '');
        setFoundHelperDriver(driver);
        setShowHelperDriverDropdown(false);
        setSearchHelperDriverResults([]);
    };

    const handleVehicleLookup = () => {
        // Search by vehicleCode first, then by id
        const vehicle = vehicles.find(v => 
            (v.vehicleCode && v.vehicleCode.toLowerCase() === vehicleInternalId.toLowerCase()) ||
            v.id.toLowerCase() === vehicleInternalId.toLowerCase()
        );
        setFoundVehicle(vehicle || null);
        if (!vehicle) alert('خودرو با این کد یافت نشد.');
    };
    
    const handlePersonalDriverLookup = async () => {
        try {
            const token = localStorage.getItem('token');
            // console.log('🔍 [handlePersonalDriverLookup] Token:', token ? 'exists' : 'missing');
            // console.log('🔍 [handlePersonalDriverLookup] Searching for nationalId:', nationalId);
            
            const response = await fetch(getApiUrl(`personal-drivers/search?query=${nationalId}`), {
                headers: token ? { 'Authorization': `Bearer ${token}` } : {}
            });
            
            // console.log('🔍 [handlePersonalDriverLookup] Response status:', response.status);
            
            if (response.ok) {
                const drivers = await response.json();
                // console.log('🔍 [handlePersonalDriverLookup] Found drivers:', drivers);
                setSearchDriverResults(drivers);
                
                if (drivers.length === 0) {
                    // console.log('🔍 [handlePersonalDriverLookup] No drivers found');
            setFoundPersonalDriver('not_found');
                    setPersonalDriverDetails({ name: '', mobile: '', driverSmartId: '' });
                    setPersonalVehicleDetails({ type: '', plate: '', truckSmartId: '' });
                    setShowDriverDropdown(false);
            alert('راننده با این کدملی یافت نشد. لطفاً اطلاعات راننده جدید را وارد نمایید.');
                } else {
                    // همیشه dropdown نمایش بده تا کاربر انتخاب کند
                    // console.log('🔍 [handlePersonalDriverLookup] Drivers found, showing dropdown');
                    setShowDriverDropdown(true);
                    setFoundPersonalDriver(null);
                }
            } else {
                setFoundPersonalDriver('not_found');
                setPersonalDriverDetails({ name: '', mobile: '', driverSmartId: '' });
                setPersonalVehicleDetails({ type: '', plate: '', truckSmartId: '' });
                setShowDriverDropdown(false);
                alert('خطا در جستجوی راننده.');
            }
        } catch (error) {
            console.error('Error searching personal driver:', error);
            setFoundPersonalDriver('not_found');
            setPersonalDriverDetails({ name: '', mobile: '', driverSmartId: '' });
            setPersonalVehicleDetails({ type: '', plate: '', truckSmartId: '' });
            setShowDriverDropdown(false);
            alert('خطا در جستجوی راننده.');
        }
    };

    const handleDriverSelection = (driver: any) => {
        // console.log('🔍 [handleDriverSelection] Selected driver:', driver);
        setNationalId(driver.nationalId); // Update nationalId with the selected driver's actual national ID
        setFoundPersonalDriver(driver);
        setPersonalDriverDetails({ 
            name: driver.name, 
            mobile: driver.mobile || '', // اگر خالی بود، فیلد editable می‌شود
            driverSmartId: driver.driverSmartId || '' // اگر خالی بود، فیلد editable می‌شود
        });
        setShowDriverDropdown(false);
    };

    const handleVehicleSelection = (vehicle: any) => {
        // console.log('🔍 [handleVehicleSelection] Selected vehicle:', vehicle);
        setPersonalVehicleDetails(prev => ({
            ...prev,
            truckSmartId: vehicle.truckSmartId,
            type: vehicle.vehicleType,
            plate: `${vehicle.platePart1}${vehicle.plateLetter}${vehicle.platePart2}-${vehicle.plateCityCode}`
        }));
        setPlateParts({
            part1: vehicle.platePart1 || '',
            letter: vehicle.plateLetter || 'ع',
            part2: vehicle.platePart2 || '',
            cityCode: vehicle.plateCityCode || ''
        });
        setFoundPersonalVehicle(vehicle);
        setShowVehicleDropdown(false);
    };

    const handlePersonalVehicleLookup = async () => {
        try {
            const token = localStorage.getItem('token');
            // console.log('🔍 [handlePersonalVehicleLookup] Token:', token ? 'exists' : 'missing');
            // console.log('🔍 [handlePersonalVehicleLookup] Searching for truckSmartId:', personalVehicleDetails.truckSmartId);
            
            const response = await fetch(getApiUrl(`personal-vehicles/search?query=${personalVehicleDetails.truckSmartId}`), {
                headers: token ? { 'Authorization': `Bearer ${token}` } : {}
            });
            
            // console.log('🔍 [handlePersonalVehicleLookup] Response status:', response.status);
            
            if (response.ok) {
                const vehicles = await response.json();
                // console.log('🔍 [handlePersonalVehicleLookup] Found vehicles:', vehicles);
                setSearchVehicleResults(vehicles);
                
                if (vehicles.length === 0) {
                    // console.log('🔍 [handlePersonalVehicleLookup] No vehicles found');
                    setFoundPersonalVehicle('not_found');
                    setPersonalVehicleDetails(prev => ({ ...prev, type: '', plate: '' }));
                    setShowVehicleDropdown(false);
                    alert('خودرو با این هوشمند کامیون یافت نشد. لطفاً اطلاعات خودرو جدید را وارد نمایید.');
                } else if (vehicles.length === 1) {
                    // اگر فقط یک نتیجه باشد، مستقیماً انتخاب کن
                    const vehicle = vehicles[0];
                    // console.log('🔍 [handlePersonalVehicleLookup] Auto-selecting single vehicle:', vehicle);
                    setFoundPersonalVehicle(vehicle);
                    setPersonalVehicleDetails(prev => ({
                        ...prev,
                        type: vehicle.vehicleType,
                        plate: `${vehicle.platePart1}${vehicle.plateLetter}${vehicle.platePart2}-${vehicle.plateCityCode}`
                    }));
                    setShowVehicleDropdown(false);
                } else {
                    // اگر چندین نتیجه باشد، dropdown نمایش بده
                    // console.log('🔍 [handlePersonalVehicleLookup] Multiple vehicles found, showing dropdown');
                    setShowVehicleDropdown(true);
                    setFoundPersonalVehicle(null);
                }
            } else {
                setFoundPersonalVehicle('not_found');
                setPersonalVehicleDetails(prev => ({ ...prev, type: '', plate: '' }));
                alert('خطا در جستجوی خودرو.');
            }
        } catch (error) {
            console.error('Error searching personal vehicle:', error);
            alert('خطا در جستجوی خودرو.');
        }
    };
    
    const totalPersonalCost = useMemo(() => {
        const total = destinations.reduce((sum, d) => {
            const cost = typeof d.freightCost === 'string' ? Number(d.freightCost) : (d.freightCost || 0);
            return sum + cost;
        }, 0);
        return total;
    }, [destinations]);

    const handleSave = async () => {
        if (currentUser.role === UserRole.TransportationUser) {
            if (!foundCompanyDriver || !foundVehicle) { alert('لطفا راننده و خودروی شرکتی را با جستجو مشخص کنید.'); return; }
            const vehicleCheck = checkVehicleMatchesAnnouncement(announcement.vehicleType, foundVehicle as any);
            if (!vehicleCheck.ok) {
                alert(vehicleCheck.message);
                return;
            }
            const bl = blNumber.trim();
            if (foundHelperDriver && foundHelperDriver.id === foundCompanyDriver.id) {
                alert('راننده کمکی نمی‌تواند همان راننده اصلی باشد.');
                return;
            }
            const saved = await onUpdateAssignment(announcement.id, {
                driverId: foundCompanyDriver.id, 
                vehicleId: foundVehicle.id, 
                billOfLadingNumber: bl || undefined, 
                assignmentType: 'company',
                totalFreightCost: null, // برای شرکت کرایه نداریم - null می‌فرستیم تا backend آن را ignore کند
                destinations: destinations.length > 0 ? destinations : undefined,
                notes: notes,
                assignedDriverName: foundCompanyDriver.name,
                assignedDriverContact: foundCompanyDriver.mobile,
                assignedVehiclePlate: formatCompanyVehiclePlate(foundVehicle),
                helperDriverId: foundHelperDriver?.id || null,
                helperDriverName: foundHelperDriver?.name,
                helperDriverContact: foundHelperDriver?.mobile,
                helperDriverEmployeeId: foundHelperDriver?.employeeId,
            });
            if (saved === false) return;
        } else if (
            currentUser.role === UserRole.Transportation_Personal_Vehicle_User ||
            currentUser.role === UserRole.CarrierUser
        ) {
            if (isCarrierAssignmentUser && !blNumber.trim()) {
                alert('شماره بارنامه الزامی است.');
                return;
            }
            const formattedPlatePreview = formatIranianPlateString(plateParts);
            const userProvidedRealContact =
                Boolean(personalDriverDetails.mobile?.trim()) &&
                personalDriverDetails.mobile.trim() !== DAIRY_AMBIENT_PLACEHOLDER_MOBILE;
            const userProvidedRealPlate =
                Boolean(formattedPlatePreview) &&
                !formattedPlatePreview.includes('11ع111');
            const isSavingCarrierNameOnly =
                isAmbientCarrierPhase && !userProvidedRealContact && !userProvidedRealPlate;

            const saveMobile = isSavingCarrierNameOnly
                ? DAIRY_AMBIENT_PLACEHOLDER_MOBILE
                : personalDriverDetails.mobile?.trim();
            const savePlateParts = isSavingCarrierNameOnly
                ? parseIranianPlateString(DAIRY_AMBIENT_PLACEHOLDER_PLATE)
                : plateParts;
            const saveVehicleType = isCarrierAssignmentUser
                ? (announcement.vehicleType || '').trim()
                : (announcement.vehicleType || personalVehicleDetails.type || '').trim();

            if (isSavingCarrierNameOnly) {
                if (!personalDriverDetails.name?.trim()) {
                    alert('نام باربری الزامی است.');
                    return;
                }
            } else if (!personalDriverDetails.name?.trim() || !saveMobile || !saveVehicleType) {
                alert('نام راننده، شماره تماس و نوع خودرو الزامی است.');
                return;
            }
            if (!isDairyAmbientIsolated && personalFormMode === 'detailed') {
                if (!nationalId?.trim() || !personalDriverDetails.driverSmartId?.trim() || !personalVehicleDetails.truckSmartId?.trim()) {
                    alert('در فرم تفصیلی، کد ملی، هوشمند راننده و هوشمند کامیون الزامی است.');
                    return;
                }
            }
            
            // اگر راننده پیدا شده بود و موبایل یا کد هوشمند تغییر کرده، در دیتابیس به‌روزرسانی کن (فقط فرم تفصیلی)
            if (
                !isDairyAmbientIsolated &&
                personalFormMode === 'detailed' &&
                foundPersonalDriver && foundPersonalDriver.id && typeof foundPersonalDriver === 'object' && foundPersonalDriver !== 'not_found'
            ) {
                const originalDriver = foundPersonalDriver;
                const mobileChanged = originalDriver.mobile !== personalDriverDetails.mobile;
                const driverSmartIdChanged = originalDriver.driverSmartId !== personalDriverDetails.driverSmartId;
                
                if (mobileChanged || driverSmartIdChanged) {
                    try {
                        const token = localStorage.getItem('token');
                        const updateResponse = await fetch(getApiUrl(`personal-drivers/${foundPersonalDriver.id}`), {
                            method: 'PUT',
                            headers: {
                                'Content-Type': 'application/json',
                                'Authorization': `Bearer ${token}`
                            },
                            body: JSON.stringify({
                                mobile: personalDriverDetails.mobile,
                                driverSmartId: personalDriverDetails.driverSmartId
                            })
                        });
                        
                        if (!updateResponse.ok) {
                            const errorData = await updateResponse.json();
                            alert(`خطا در به‌روزرسانی اطلاعات راننده: ${errorData.message || 'خطای نامشخص'}`);
                            return;
                        }
                    } catch (error) {
                        console.error('Error updating personal driver:', error);
                        alert('خطا در به‌روزرسانی اطلاعات راننده');
                        return;
                    }
                }
            }
            
            // Format plate number for backend (ensure Iranian format)
            // Build plate from parts: 12ع345-67 (two digits, Persian letter, three digits, dash, two digits)
            const formattedPlate = formatIranianPlateString(savePlateParts);
            
            // Validate plate (فقط لبنیات-فروتلند فاز باربری: پلاک ۱۱ در پس‌زمینه)
            if (!isSavingCarrierNameOnly) {
                if (
                    !savePlateParts.part1 ||
                    savePlateParts.part1.length !== 2 ||
                    !savePlateParts.letter ||
                    !savePlateParts.part2 ||
                    savePlateParts.part2.length !== 3 ||
                    !savePlateParts.cityCode ||
                    savePlateParts.cityCode.length !== 2
                ) {
                    alert(
                        'لطفاً تمام قسمت‌های پلاک خودرو را به درستی وارد کنید (دو رقم - حرف - سه رقم - دو رقم)'
                    );
                    return;
                }
            }
            
            // محاسبه totalFreightCost برای personal user
            let personalTotalCost = 0;
            if (isCarrierAssignmentUser) {
                personalTotalCost = parseNumericField(announcement.totalFreightCost);
            } else if (costMode === 'auto' && autoTotalCost) {
                personalTotalCost = parseNumericField(autoTotalCost);
            } else {
                personalTotalCost = totalPersonalCost;
            }

            if (isCarrierAssignmentUser && personalTotalCost <= 0) {
                alert('کرایه از ترابری شخصی ثبت نشده است. امکان تخصیص نیست.');
                return;
            }
            if (!isCarrierAssignmentUser && personalTotalCost <= 0) {
                alert('لطفاً کرایه را وارد کنید.');
                return;
            }

            const tariffAmount = parseNumericField(tariffFreightInput);
            if (isTariffFreightRequired && tariffAmount <= 0) {
                alert('کرایه تعرفه الزامی است.');
                return;
            }

            const saved = await onUpdateAssignment(announcement.id, {
                driverId: isDairyAmbientIsolated ? undefined : foundPersonalDriver?.id,
                vehicleId: isDairyAmbientIsolated ? undefined : foundPersonalVehicle?.id,
                assignmentFormMode: isDairyAmbientIsolated ? 'simple' : personalFormMode,
                nationalId: !isDairyAmbientIsolated && personalFormMode === 'detailed' ? nationalId : undefined,
                driverName: personalDriverDetails.name.trim(),
                driverContact: saveMobile,
                driverSmartId: !isDairyAmbientIsolated && personalFormMode === 'detailed' ? personalDriverDetails.driverSmartId : undefined,
                vehicleType: saveVehicleType,
                vehiclePlate: formattedPlate,
                truckSmartId: !isDairyAmbientIsolated && personalFormMode === 'detailed' ? personalVehicleDetails.truckSmartId : undefined,
                destinations,
                totalFreightCost: personalTotalCost,
                tariffFreightCost: tariffAmount > 0 ? tariffAmount : undefined,
                billOfLadingNumber: blNumber.trim() || undefined,
                assignmentType: 'personal',
                notes: notes,
                assignedDriverName: personalDriverDetails.name.trim(),
                assignedDriverContact: saveMobile,
                assignedVehiclePlate: formattedPlate,
                carrierName: isSavingCarrierNameOnly
                    ? personalDriverDetails.name.trim()
                    : isAmbientIsolatedLine
                      ? displayCarrierName !== '-'
                          ? displayCarrierName
                          : announcement.carrierName
                      : undefined,
            });
            if (saved === false) return;
        }
        onClose();
    };

    const isCompanyUser = currentUser.role === UserRole.TransportationUser;
    const isPersonalUser =
        currentUser.role === UserRole.Transportation_Personal_Vehicle_User ||
        currentUser.role === UserRole.CarrierUser;
    
    const [isRulesDialogOpen, setIsRulesDialogOpen] = useState(false);

    return (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex justify-center items-center z-50 p-4" onClick={onClose}>
            <div className="bg-white rounded-xl shadow-2xl w-full max-w-4xl max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
                <div className="p-4 border-b flex items-center justify-between">
                    <h3 className="text-lg font-bold">تخصیص به اعلام بار #{announcement.announcementCode}</h3>
                    <button 
                        onClick={() => setIsRulesDialogOpen(true)}
                        className="flex items-center gap-2 px-3 py-1.5 bg-blue-50 text-blue-700 rounded-md text-sm hover:bg-blue-100 transition-colors"
                    >
                        <BookOpenIcon className="w-5 h-5" />
                        <span>قوانین تخصیص</span>
                    </button>
                </div>
                
                {/* دیالوگ قوانین */}
                {isRulesDialogOpen && (
                    <div className="fixed inset-0 bg-black bg-opacity-50 flex justify-center items-center z-[60] p-4" onClick={() => setIsRulesDialogOpen(false)}>
                        <div className="bg-white rounded-xl shadow-2xl w-full max-w-3xl max-h-[80vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
                            <div className="p-4 border-b flex items-center justify-between">
                                <div className="flex items-center gap-2">
                                    <BookOpenIcon className="w-5 h-5 text-blue-600" />
                                    <h4 className="text-lg font-bold text-blue-800">قوانین تخصیص</h4>
                                </div>
                                <button 
                                    onClick={() => setIsRulesDialogOpen(false)}
                                    className="text-gray-500 hover:text-gray-700 text-xl font-bold"
                                >
                                    ×
                                </button>
                            </div>
                            <div className="p-6 space-y-4 text-sm text-slate-700">
                                {isCompanyUser ? (
                                    <>
                                        <div>
                                            <strong className="text-slate-800">فیلدهای اجباری:</strong>
                                            <ul className="list-disc list-inside mr-4 mt-2 space-y-1">
                                                <li>راننده شرکتی: باید از طریق جستجو انتخاب شود</li>
                                                <li>خودرو شرکتی: باید از طریق جستجو انتخاب شود</li>
                                            </ul>
                                        </div>
                                        <div>
                                            <strong className="text-slate-800">فیلدهای اختیاری:</strong>
                                            <ul className="list-disc list-inside mr-4 mt-2 space-y-1">
                                                <li>شماره بارنامه</li>
                                                <li>توضیحات</li>
                                            </ul>
                                        </div>
                                        <div>
                                            <strong className="text-slate-800">نکات مهم:</strong>
                                            <ul className="list-disc list-inside mr-4 mt-2 space-y-1">
                                                <li>برای بارهای شرکت، کرایه ثبت نمی‌شود (محاسبه توسط سیستم انجام می‌شود)</li>
                                                <li>پس از ذخیره، تخصیص به‌صورت خودکار در سیستم ثبت می‌شود</li>
                                            </ul>
                                        </div>
                                    </>
                                ) : (
                                    <>
                                        <div>
                                            <strong className="text-slate-800">فرم ساده (پیش‌فرض):</strong>
                                            <ul className="list-disc list-inside mr-4 mt-2 space-y-1">
                                                <li>نام و نام خانوادگی، شماره تماس، نوع خودرو، پلاک</li>
                                                <li>کرایه (اجباری) — شماره بارنامه و توضیحات اختیاری</li>
                                            </ul>
                                        </div>
                                        <div>
                                            <strong className="text-slate-800">فرم تفصیلی:</strong>
                                            <ul className="list-disc list-inside mr-4 mt-2 space-y-1">
                                                <li>همه فیلدهای فرم ساده به‌علاوه کد ملی، هوشمند راننده و هوشمند کامیون</li>
                                                <li>جستجو بر اساس کد ملی / هوشمند و نمایش وضعیت راننده/خودرو در سیستم</li>
                                            </ul>
                                        </div>
                                        <div>
                                            <strong className="text-slate-800">نکات مهم:</strong>
                                            <ul className="list-disc list-inside mr-4 mt-2 space-y-1">
                                                <li>در فرم ساده، در صورت تکراری بودن موبایل یا پلاک، رکورد موجود به‌روزرسانی می‌شود</li>
                                                <li>کرایه می‌تواند «خودکار» (یک مبلغ کل) یا «دستی» (برای هر مقصد) باشد</li>
                                            </ul>
                                        </div>
                                    </>
                                )}
                                <div className="pt-3 border-t border-blue-200">
                                    <strong className="text-slate-800">قوانین اتمام تخصیص:</strong>
                                    <ul className="list-disc list-inside mr-4 mt-2 space-y-1">
                                        <li>عمل می‌کند: پس از تخصیص موفق همه بارها، می‌توانید با انتخاب چندین بار از دکمه «اتمام تخصیص» استفاده کنید</li>
                                        <li>عمل نمی‌کند: در صورت عدم تخصیص کامل یا وجود خطا در اطلاعات وارد شده</li>
                                        <li>پس از اتمام تخصیص، بارها به مرحله «در حال حمل» منتقل می‌شوند</li>
                                    </ul>
                                </div>
                            </div>
                            <div className="p-4 bg-slate-50 border-t flex justify-end">
                                <button 
                                    onClick={() => setIsRulesDialogOpen(false)}
                                    className="px-4 py-2 bg-blue-600 text-white rounded-md text-sm hover:bg-blue-700"
                                >
                                    بستن
                                </button>
                            </div>
                        </div>
                    </div>
                )}
                
                {isCompanyUser && (
                    <div className="p-6 space-y-4">
                        <div className="p-2 border rounded-md bg-slate-50 relative">
                            <label className="text-sm font-medium">راننده شرکتی*</label>
                            <div className="flex items-end gap-2 mt-1">
                                <input 
                                    placeholder="کد پرسنلی یا نام راننده..." 
                                    value={driverEmployeeId} 
                                    onChange={e => {
                                        setDriverEmployeeId(e.target.value);
                                        if (e.target.value !== driverEmployeeId) {
                                            setFoundCompanyDriver(null);
                                            setShowCompanyDriverDropdown(false);
                                        }
                                    }}
                                    className="input-style flex-grow"
                                />
                                <button 
                                    onClick={handleCompanyDriverLookup} 
                                    disabled={companyDriverSearching}
                                    className="px-3 py-2 bg-slate-600 text-white rounded-md text-xs hover:bg-slate-700 disabled:opacity-60"
                                >
                                    {companyDriverSearching ? 'در حال جستجو...' : 'جستجو'}
                                </button>
                            </div>
                            
                            {/* Dropdown for multiple driver results */}
                            {showCompanyDriverDropdown && searchCompanyDriverResults.length > 0 && (
                                <div className="mt-2 p-3 border rounded-lg bg-white shadow-lg max-h-48 overflow-y-auto absolute z-10 w-full">
                                    <div className="text-sm font-medium text-gray-700 mb-2">
                                        {searchCompanyDriverResults.length} راننده یافت شد. یکی را انتخاب کنید:
                                    </div>
                                    {searchCompanyDriverResults.map((driver) => (
                                        <div 
                                            key={driver.id}
                                            onClick={() => handleCompanyDriverSelection(driver)}
                                            className="p-2 hover:bg-blue-50 cursor-pointer border-b border-gray-100 last:border-b-0"
                                        >
                                            <div className="font-medium text-gray-900">{driver.name || 'راننده'}</div>
                                            <div className="text-sm text-gray-600">
                                                {driver.employeeId ? `کد پرسنلی: ${driver.employeeId}` : ''}
                                                {driver.employeeId && driver.mobile ? ' | ' : ''}
                                                {driver.mobile ? `تماس: ${driver.mobile}` : ''}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                            
                            {foundCompanyDriver && (
                                <div className="mt-2 p-2 bg-green-50 text-green-800 text-sm rounded">
                                    <strong>راننده:</strong> {foundCompanyDriver.name} | <strong>تماس:</strong> {foundCompanyDriver.mobile || 'ندارد'}
                                </div>
                            )}
                        </div>
                        {(isIceCreamAnnouncement ||
                            announcement.lineType === FreightLineType.Dairy ||
                            announcement.lineType === 'Dairy' ||
                            announcement.lineType === 'پاستوریزه') && (
                        <div className="p-2 border rounded-md bg-slate-50 relative">
                            <label className="text-sm font-medium">راننده کمکی</label>
                            <div className="flex items-end gap-2 mt-1">
                                <input
                                    placeholder="کد پرسنلی یا نام راننده..."
                                    value={helperEmployeeId}
                                    onChange={e => {
                                        setHelperEmployeeId(e.target.value);
                                        if (e.target.value !== helperEmployeeId) {
                                            setFoundHelperDriver(null);
                                            setShowHelperDriverDropdown(false);
                                        }
                                    }}
                                    className="input-style flex-grow"
                                />
                                <button
                                    type="button"
                                    onClick={handleHelperDriverLookup}
                                    disabled={helperDriverSearching}
                                    className="px-3 py-2 bg-slate-600 text-white rounded-md text-xs hover:bg-slate-700 disabled:opacity-60"
                                >
                                    {helperDriverSearching ? 'در حال جستجو...' : 'جستجو'}
                                </button>
                                {foundHelperDriver && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setFoundHelperDriver(null);
                                            setHelperEmployeeId('');
                                            setSearchHelperDriverResults([]);
                                            setShowHelperDriverDropdown(false);
                                        }}
                                        className="px-3 py-2 bg-slate-200 text-slate-700 rounded-md text-xs hover:bg-slate-300"
                                    >
                                        حذف
                                    </button>
                                )}
                            </div>
                            {showHelperDriverDropdown && searchHelperDriverResults.length > 0 && (
                                <div className="mt-2 p-3 border rounded-lg bg-white shadow-lg max-h-48 overflow-y-auto absolute z-10 w-full">
                                    <div className="text-sm font-medium text-gray-700 mb-2">
                                        {searchHelperDriverResults.length} راننده یافت شد. یکی را انتخاب کنید:
                                    </div>
                                    {searchHelperDriverResults.map((driver) => (
                                        <div
                                            key={driver.id}
                                            onClick={() => handleHelperDriverSelection(driver)}
                                            className="p-2 hover:bg-blue-50 cursor-pointer border-b border-gray-100 last:border-b-0"
                                        >
                                            <div className="font-medium text-gray-900">{driver.name || 'راننده'}</div>
                                            <div className="text-sm text-gray-600">
                                                {driver.employeeId ? `کد پرسنلی: ${driver.employeeId}` : ''}
                                                {driver.employeeId && driver.mobile ? ' | ' : ''}
                                                {driver.mobile ? `تماس: ${driver.mobile}` : ''}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                            {foundHelperDriver && (
                                <div className="mt-2 p-2 bg-green-50 text-green-800 text-sm rounded">
                                    <strong>راننده کمکی:</strong> {foundHelperDriver.name} | <strong>تماس:</strong> {foundHelperDriver.mobile || 'ندارد'}
                                </div>
                            )}
                        </div>
                        )}
                        <div className="p-2 border rounded-md bg-slate-50">
                            <label className="text-sm font-medium">خودرو شرکتی*</label>
                            <div className="flex items-end gap-2 mt-1">
                                <input placeholder="کد خودرو یا شناسه خودرو..." value={vehicleInternalId} onChange={e => setVehicleInternalId(e.target.value)} className="input-style flex-grow"/>
                                <button onClick={handleVehicleLookup} className="px-3 py-2 bg-slate-600 text-white rounded-md text-xs hover:bg-slate-700">جستجو</button>
                            </div>
                            {foundVehicle && (() => {
                                const opType = getVehicleOperationalType(foundVehicle as any);
                                const compat = checkVehicleMatchesAnnouncement(announcement.vehicleType, foundVehicle as any);
                                return (
                                    <div className={`mt-2 p-2 text-sm rounded ${compat.ok ? 'bg-green-50 text-green-800' : 'bg-amber-50 text-amber-900 border border-amber-200'}`}>
                                        <strong>خودرو:</strong> {getVehicleIdentifier(foundVehicle.id, vehicles)} | <strong>کد:</strong> {foundVehicle.vehicleCode || 'ندارد'} | <strong>نوع عملیاتی:</strong> {opType || foundVehicle.type || 'نامشخص'}
                                        {!compat.ok && <p className="mt-1 text-xs font-medium">{compat.message}</p>}
                                    </div>
                                );
                            })()}
                        </div>
                        {/* برای کاربر ترابری شرکت، فیلد کرایه نمایش داده نمی‌شود */}
                         <div><label className="text-sm">شماره بارنامه</label><input value={blNumber} onChange={e => setBlNumber(e.target.value)} className="input-style mt-1" /></div>
                         <div><label className="text-sm">توضیحات</label><textarea value={notes} onChange={e => setNotes(e.target.value)} className="input-style mt-1 min-h-[80px]" placeholder="توضیحات اختیاری..." /></div>
                    </div>
                )}

                {isPersonalUser && (
                     <div className="p-6 space-y-4 max-h-[70vh] overflow-y-auto">
                        {!isDairyAmbientIsolated && (
                        <div className="flex flex-wrap items-center gap-4 p-3 rounded-lg border border-slate-200 bg-slate-50">
                            <span className="text-sm font-semibold text-slate-700">نوع فرم:</span>
                            <label className="flex items-center gap-1.5 text-sm cursor-pointer">
                                <input
                                    type="radio"
                                    name="personalFormMode"
                                    checked={personalFormMode === 'simple'}
                                    onChange={() => setPersonalFormMode('simple')}
                                />
                                فرم ساده
                            </label>
                            <label className="flex items-center gap-1.5 text-sm cursor-pointer">
                                <input
                                    type="radio"
                                    name="personalFormMode"
                                    checked={personalFormMode === 'detailed'}
                                    onChange={() => setPersonalFormMode('detailed')}
                                />
                                فرم تفصیلی
                            </label>
                        </div>
                        )}
                        {isAmbientCarrierPhase && (
                            <p className="text-xs text-sky-800 bg-sky-50 border border-sky-200 rounded-md p-3">
                                نام باربری را وارد کنید. تماس و پلاک پیش‌فرض (۱۱) ثبت می‌شود؛ پس از
                                اتمام تخصیص در تب «در انتظار بارنامه» اطلاعات واقعی راننده را ثبت
                                کنید.
                            </p>
                        )}
                        {isDairyIsolatedLine && !isPendingBillOfLading(announcement) && (
                            <p className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-md p-3">
                                نام راننده، تماس، پلاک و کرایه را وارد کنید. در پاستوریزه از باربری
                                استفاده نمی‌شود.
                            </p>
                        )}
                        {isDairyAmbientIsolated && isPendingBillOfLading(announcement) && (
                            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md p-3">
                                اطلاعات واقعی راننده، تماس، پلاک و بارنامه را وارد کنید. جستجو از بانک رانندگان انجام نمی‌شود.
                            </p>
                        )}
                        {isPendingBolEdit && isAmbientIsolatedLine && displayCarrierName !== '-' && (
                            <div className="mb-2">
                                <label className="text-xs block mb-0.5">نام باربری</label>
                                <input
                                    value={displayCarrierName}
                                    readOnly
                                    disabled
                                    className="input-style bg-slate-100 text-slate-800"
                                />
                            </div>
                        )}
                        <fieldset className="p-3 border rounded-lg bg-slate-50 space-y-2">
                             <legend className="font-semibold px-1 text-sm">۱. اطلاعات راننده و خودرو</legend>
                             {!isDairyAmbientIsolated && personalFormMode === 'detailed' && (
                             <>
                             <div className="flex items-end gap-2">
                                <div className="flex-grow"><label className="text-xs">کد ملی راننده*</label><input placeholder="کدملی..." value={nationalId} onChange={e => {setNationalId(e.target.value); if(e.target.value !== nationalId) {setFoundPersonalDriver(null); setShowDriverDropdown(false);}}} className="input-style"/></div>
                                <button onClick={handlePersonalDriverLookup} className="px-3 py-2 bg-slate-600 text-white rounded-md text-xs hover:bg-slate-700">جستجو</button>
                            </div>
                            
                            {/* Dropdown for multiple driver results */}
                            {showDriverDropdown && searchDriverResults.length > 0 && (
                                <div className="mt-2 p-3 border rounded-lg bg-white shadow-lg max-h-48 overflow-y-auto">
                                    <div className="text-sm font-medium text-gray-700 mb-2">
                                        {searchDriverResults.length} راننده یافت شد. یکی را انتخاب کنید:
                                    </div>
                                    {searchDriverResults.map((driver, index) => (
                                        <div 
                                            key={driver.id}
                                            onClick={() => handleDriverSelection(driver)}
                                            className="p-2 hover:bg-blue-50 cursor-pointer border-b border-gray-100 last:border-b-0"
                                        >
                                            <div className="font-medium text-gray-900">{driver.name}</div>
                                            <div className="text-sm text-gray-600">
                                                کد ملی: {driver.nationalId} | تماس: {driver.mobile} | هوشمند: {driver.driverSmartId}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                            
                            {/* Status and Info Box for Driver */}
                            {foundPersonalDriver && (
                                <div className="mt-2 space-y-2">
                                    {foundPersonalDriver === 'not_found' ? (
                                        <div className="p-3 border-2 border-blue-300 rounded-lg bg-blue-50">
                                            <div className="flex items-center gap-2 mb-2">
                                                <span className="text-lg">🆕</span>
                                                <span className="font-semibold text-blue-900">وضعیت: راننده جدید</span>
                                            </div>
                                            <div className="text-sm text-blue-800 space-y-1">
                                                <div className="font-medium">📋 اطلاعات راننده (الزامی):</div>
                                                <div className="text-xs mt-1">💡 توجه: پس از ذخیره، راننده جدید به‌صورت خودکار در سیستم ثبت می‌شود.</div>
                                            </div>
                                        </div>
                                    ) : typeof foundPersonalDriver === 'object' && foundPersonalDriver !== null ? (
                                        (() => {
                                            const hasName = foundPersonalDriver.name && foundPersonalDriver.name.trim() !== '';
                                            const hasMobile = foundPersonalDriver.mobile && foundPersonalDriver.mobile.trim() !== '';
                                            const hasSmartId = foundPersonalDriver.driverSmartId && foundPersonalDriver.driverSmartId.trim() !== '';
                                            const isComplete = hasName && hasMobile && hasSmartId;
                                            
                                            return isComplete ? (
                                                <div className="p-3 border-2 border-green-300 rounded-lg bg-green-50">
                                                    <div className="flex items-center gap-2 mb-2">
                                                        <span className="text-lg">✅</span>
                                                        <span className="font-semibold text-green-900">وضعیت: راننده موجود (کامل)</span>
                                                    </div>
                                                    <div className="text-sm text-green-800 space-y-1">
                                                        <div className="font-medium">📊 اطلاعات راننده:</div>
                                                        <div className="text-xs space-y-0.5">
                                                            <div>• نام: {foundPersonalDriver.name}</div>
                                                            <div>• موبایل: {foundPersonalDriver.mobile}</div>
                                                            <div>• هوشمند: {foundPersonalDriver.driverSmartId}</div>
                                                        </div>
                                                        <div className="text-xs mt-2 text-green-700">💡 اطلاعات کامل است. می‌توانید اطلاعات را ویرایش کنید یا برای ادامه به قسمت خودرو بروید.</div>
                                                    </div>
                                                </div>
                                            ) : (
                                                <div className="p-3 border-2 border-amber-300 rounded-lg bg-amber-50">
                                                    <div className="flex items-center gap-2 mb-2">
                                                        <span className="text-lg">✅</span>
                                                        <span className="font-semibold text-amber-900">وضعیت: راننده موجود (اطلاعات ناقص)</span>
                                                    </div>
                                                    <div className="text-sm text-amber-800 space-y-1">
                                                        <div className="font-medium">📊 اطلاعات موجود:</div>
                                                        <div className="text-xs space-y-0.5">
                                                            <div>• نام: {hasName ? foundPersonalDriver.name : '❌ ندارد'}</div>
                                                            <div>• موبایل: {hasMobile ? foundPersonalDriver.mobile : '❌ ندارد'}</div>
                                                            <div>• هوشمند: {hasSmartId ? foundPersonalDriver.driverSmartId : '❌ ندارد'}</div>
                                                        </div>
                                                        <div className="font-medium mt-2">📝 تکمیل/ویرایش اطلاعات:</div>
                                                        <div className="text-xs mt-1 text-amber-700">💡 توجه: پس از ذخیره، اطلاعات راننده به‌روزرسانی می‌شود.</div>
                                                    </div>
                                                </div>
                                            );
                                        })()
                                    ) : null}
                                </div>
                            )}
                            </>
                            )}
                            {(!isDairyAmbientIsolated && personalFormMode === 'simple') && (
                                <p className="text-xs text-slate-600 pb-1">
                                    ثبت سریع: نام، تماس، نوع خودرو و پلاک کافی است. کد ملی و کدهای هوشمند در پس‌زمینه ساخته می‌شوند.
                                </p>
                            )}
                            <div className="flex flex-wrap items-end gap-x-4 gap-y-3 pt-2">
                                <div className="w-fit max-w-full">
                                    <label className="text-xs block mb-0.5">{isAmbientCarrierPhase ? 'نام باربری*' : 'نام و نام خانوادگی*'}</label>
                                    <input
                                        value={personalDriverDetails.name || ''}
                                        onChange={(e) => setPersonalDriverDetails((s) => ({ ...s, name: e.target.value }))}
                                        className="input-compact"
                                    />
                                </div>
                                <div className="w-fit max-w-full">
                                    <label className="text-xs block mb-0.5">شماره تماس*</label>
                                    <input
                                        value={personalDriverDetails.mobile || ''}
                                        onChange={(e) => setPersonalDriverDetails((s) => ({ ...s, mobile: e.target.value }))}
                                        className="input-compact input-compact-w36"
                                        dir="ltr"
                                        readOnly={isAmbientCarrierPhase}
                                        disabled={isAmbientCarrierPhase}
                                    />
                                </div>
                                {!isDairyAmbientIsolated && personalFormMode === 'detailed' && (
                                    <div className="w-fit max-w-full">
                                        <label className="text-xs block mb-0.5">هوشمند راننده*</label>
                                        <input
                                            placeholder="DRV001"
                                            value={personalDriverDetails.driverSmartId || ''}
                                            onChange={(e) => setPersonalDriverDetails((s) => ({ ...s, driverSmartId: e.target.value }))}
                                            className="input-compact input-compact-w32"
                                            dir="ltr"
                                        />
                                    </div>
                                )}
                            </div>
                            {!isDairyAmbientIsolated && personalFormMode === 'detailed' && (
                            <div className="flex flex-wrap items-end gap-2 mt-3">
                                <div className="w-fit max-w-full">
                                    <label className="text-xs block mb-0.5">هوشمند کامیون*</label>
                                    <input
                                        placeholder="TRK001"
                                        value={personalVehicleDetails.truckSmartId}
                                        onChange={(e) => setPersonalVehicleDetails((s) => ({ ...s, truckSmartId: e.target.value }))}
                                        className="input-compact input-compact-w36"
                                        dir="ltr"
                                    />
                                </div>
                                <button onClick={handlePersonalVehicleLookup} className="px-3 py-2 bg-slate-600 text-white rounded-md text-xs hover:bg-slate-700 shrink-0">جستجو</button>
                            </div>
                            )}
                            
                            {!isDairyAmbientIsolated && personalFormMode === 'detailed' && (
                            <>
                            {/* Dropdown for multiple vehicle results */}
                            {showVehicleDropdown && searchVehicleResults.length > 0 && (
                                <div className="mt-2 p-3 border rounded-lg bg-white shadow-lg max-h-48 overflow-y-auto">
                                    <div className="text-sm font-medium text-gray-700 mb-2">
                                        {searchVehicleResults.length} خودرو یافت شد. یکی را انتخاب کنید:
                                    </div>
                                    {searchVehicleResults.map((vehicle, index) => (
                                        <div 
                                            key={vehicle.id}
                                            onClick={() => handleVehicleSelection(vehicle)}
                                            className="p-2 hover:bg-blue-50 cursor-pointer border-b border-gray-100 last:border-b-0"
                                        >
                                            <div className="font-medium text-gray-900">{vehicle.vehicleType}</div>
                                            <div className="text-sm text-gray-600">
                                                هوشمند: {vehicle.truckSmartId} | پلاک: {vehicle.platePart1} {vehicle.plateLetter} {vehicle.platePart2} - {vehicle.plateCityCode}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                            
                            {/* Status and Info Box for Vehicle */}
                            {foundPersonalVehicle && (
                                <div className="mt-2 space-y-2">
                                    {foundPersonalVehicle === 'not_found' ? (
                                        <div className="p-3 border-2 border-blue-300 rounded-lg bg-blue-50">
                                            <div className="flex items-center gap-2 mb-2">
                                                <span className="text-lg">🆕</span>
                                                <span className="font-semibold text-blue-900">وضعیت: خودرو جدید</span>
                                            </div>
                                            <div className="text-sm text-blue-800 space-y-1">
                                                <div className="font-medium">📋 اطلاعات خودرو (الزامی):</div>
                                                <div className="text-xs mt-1">💡 توجه: پس از ذخیره، خودرو جدید به‌صورت خودکار در سیستم ثبت می‌شود.</div>
                                            </div>
                                        </div>
                                    ) : typeof foundPersonalVehicle === 'object' && foundPersonalVehicle !== null ? (
                                        (() => {
                                            const vehicleType = foundPersonalVehicle.vehicleType || '';
                                            const platePart1 = foundPersonalVehicle.platePart1 || '';
                                            const plateLetter = foundPersonalVehicle.plateLetter || '';
                                            const platePart2 = foundPersonalVehicle.platePart2 || '';
                                            const plateCityCode = foundPersonalVehicle.plateCityCode || '';
                                            const hasType = vehicleType && vehicleType.trim() !== '';
                                            const hasPlate = platePart1 && plateLetter && platePart2 && plateCityCode;
                                            const isComplete = hasType && hasPlate;
                                            const formattedPlate = hasPlate ? `${platePart1}${plateLetter}${platePart2}-${plateCityCode}` : '';
                                            
                                            return isComplete ? (
                                                <div className="p-3 border-2 border-green-300 rounded-lg bg-green-50">
                                                    <div className="flex items-center gap-2 mb-2">
                                                        <span className="text-lg">✅</span>
                                                        <span className="font-semibold text-green-900">وضعیت: خودرو موجود (کامل)</span>
                                                    </div>
                                                    <div className="text-sm text-green-800 space-y-1">
                                                        <div className="font-medium">📊 اطلاعات خودرو:</div>
                                                        <div className="text-xs space-y-0.5">
                                                            <div>• نوع خودرو: {vehicleType}</div>
                                                            <div>• پلاک: {formattedPlate}</div>
                                                        </div>
                                                        <div className="text-xs mt-2 text-green-700">💡 اطلاعات کامل است. می‌توانید اطلاعات را ویرایش کنید یا برای ادامه به قسمت کرایه بروید.</div>
                                                    </div>
                                                </div>
                                            ) : (
                                                <div className="p-3 border-2 border-amber-300 rounded-lg bg-amber-50">
                                                    <div className="flex items-center gap-2 mb-2">
                                                        <span className="text-lg">✅</span>
                                                        <span className="font-semibold text-amber-900">وضعیت: خودرو موجود (اطلاعات ناقص)</span>
                                                    </div>
                                                    <div className="text-sm text-amber-800 space-y-1">
                                                        <div className="font-medium">📊 اطلاعات موجود:</div>
                                                        <div className="text-xs space-y-0.5">
                                                            <div>• نوع خودرو: {hasType ? vehicleType : '❌ ندارد'}</div>
                                                            <div>• پلاک: {hasPlate ? formattedPlate : '❌ ندارد'}</div>
                                                        </div>
                                                        <div className="font-medium mt-2">📝 تکمیل/ویرایش اطلاعات:</div>
                                                        <div className="text-xs mt-1 text-amber-700">💡 توجه: پس از ذخیره، اطلاعات خودرو به‌روزرسانی می‌شود.</div>
                                                    </div>
                                                </div>
                                            );
                                        })()
                                    ) : null}
                                </div>
                            )}
                            </>
                            )}
                            <div className="flex flex-wrap items-end gap-x-4 gap-y-3 pt-1">
                                <div className="w-fit max-w-full">
                                    <label className="text-xs block mb-0.5">نوع خودرو*</label>
                                    <input
                                        type="text"
                                        value={personalVehicleDetails.type}
                                        onChange={(e) => setPersonalVehicleDetails((s) => ({ ...s, type: e.target.value }))}
                                        className="input-compact input-compact-w28"
                                        autoComplete="off"
                                        placeholder={announcement.vehicleType || ''}
                                        readOnly={isDairyAmbientIsolated || isCarrierAssignmentUser}
                                        disabled={isDairyAmbientIsolated || isCarrierAssignmentUser}
                                    />
                                </div>
                                <div className="w-fit max-w-full">
                                    <label className="text-xs block mb-0.5">شماره پلاک*</label>
                                    <IranianPlateInput
                                        value={plateParts}
                                        onChange={handlePlatePartsChange}
                                        disabled={isAmbientCarrierPhase}
                                    />
                                </div>
                            </div>
                        </fieldset>
                        <fieldset className="p-3 border rounded-lg bg-slate-50 space-y-2">
                            <legend className="font-semibold px-1 text-sm">۲. تخصیص کرایه</legend>
                            {isCarrierAssignmentUser && parseNumericField(announcement.totalFreightCost) > 0 && (
                                <p className="text-sm text-purple-800 bg-purple-50 border border-purple-200 rounded-md px-3 py-2">
                                    کرایه قفل‌شده از ترابری شخصی:{' '}
                                    <strong dir="ltr">{formatPersianGroupedNumber(parseNumericField(announcement.totalFreightCost))}</strong>{' '}
                                    ریال
                                </p>
                            )}
                            {!isCarrierAssignmentUser && (
                            <div className="flex items-center gap-4"><label><input type="radio" value="manual" checked={costMode==='manual'} onChange={e=>setCostMode(e.target.value as any)}/> دستی</label><label><input type="radio" value="auto" checked={costMode==='auto'} onChange={e=>setCostMode(e.target.value as any)}/> خودکار</label></div>
                            )}
                            {costMode === 'auto' && <div className="flex items-center gap-2"><label className="text-sm">کرایه کل (ریال):</label><input 
                                type="text" 
                                value={autoTotalCost || ''}
                                disabled={isCarrierAssignmentUser}
                                readOnly={isCarrierAssignmentUser}
                                onChange={e => {
                                    // فقط اعداد و کاما را بپذیر (مثل فیلد ارزش بار)
                                    let value = e.target.value.replace(/[^\d,]/g, '');
                                    // حذف کاماها برای محاسبه
                                    const numValue = value.replace(/,/g, '');
                                    // اگر خالی است، مقدار خالی بگذار
                                    if (numValue === '') {
                                        setAutoTotalCost('');
                                        return;
                                    }
                                    // اگر عدد معتبر است، فرمت سه رقم سه رقم اعمال کن
                                    if (/^\d+$/.test(numValue)) {
                                        const formatted = numValue.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
                                        setAutoTotalCost(formatted);
                                    }
                                }}
                                onKeyPress={e => {
                                    // فقط اعداد را بپذیر
                                    if (!/[0-9]/.test(e.key) && e.key !== 'Backspace' && e.key !== 'Delete' && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') {
                                        e.preventDefault();
                                    }
                                }}
                                className="input-style flex-grow" 
                                autoComplete="off" 
                                dir="ltr"
                                placeholder="1,000,000"
                            /></div>}
                            <div className="space-y-2">
                                {destinations.map((dest, i) => (
                                    <div key={dest.id} className="grid grid-cols-5 gap-2 items-center text-sm p-1">
                                        <div className="col-span-2">
                                            {isIceCreamAnnouncement ? (
                                                <>
                                                    <strong>مقصد {i + 1}:</strong> {dest.city}{' '}
                                                    (
                                                    {[
                                                        announcement.cartonCount != null ? `${Number(announcement.cartonCount).toLocaleString('fa-IR')} کارتن` : null,
                                                        announcement.palletCount != null ? `${Number(announcement.palletCount).toLocaleString('fa-IR')} پالت` : null,
                                                    ].filter(Boolean).join(' / ') || '-'}
                                                    )
                                                </>
                                            ) : (
                                                <span>{formatAssignmentDestinationFreightCaption(announcement, dest, i)}</span>
                                            )}
                                        </div>
                                        <div className="col-span-3 flex items-center gap-2"><label>کرایه:</label><input 
                                            type="text" 
                                            value={(() => {
                                                // اگر displayFreightCosts مقدار دارد (یعنی در حال تایپ یا focus شده)، همان را نشان بده
                                                if (displayFreightCosts[dest.id] !== undefined) {
                                                    return displayFreightCosts[dest.id];
                                                }
                                                // در غیر این صورت، مقدار از destinations را بگیر
                                                const currentDest = destinations.find(d => d.id === dest.id);
                                                if (currentDest?.freightCost && currentDest.freightCost > 0) {
                                                    // فرمت با کاما (مثل فیلد کرایه کل)
                                                    const value = String(currentDest.freightCost);
                                                    if (/^\d+$/.test(value)) {
                                                        return value.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
                                                    }
                                                    return value;
                                                }
                                                return '';
                                            })()} 
                                            onChange={e => {
                                                // فقط اعداد و کاما را بپذیر (مثل فیلد کرایه کل)
                                                let value = e.target.value.replace(/[^\d,]/g, '');
                                                const numValue = value.replace(/,/g, '');
                                                if (numValue === '') {
                                                    setDestinations(dests => dests.map(d => d.id === dest.id ? {...d, freightCost: 0}: d));
                                                    setDisplayFreightCosts(prev => ({ ...prev, [dest.id]: '' }));
                                                    return;
                                                }
                                                if (/^\d+$/.test(numValue)) {
                                                    const num = Number(numValue);
                                                    setDestinations(dests => dests.map(d => d.id === dest.id ? {...d, freightCost: num}: d));
                                                    const formatted = numValue.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
                                                    setDisplayFreightCosts(prev => ({ ...prev, [dest.id]: formatted }));
                                                }
                                            }}
                                            onKeyPress={e => {
                                                if (!/[0-9]/.test(e.key) && e.key !== 'Backspace' && e.key !== 'Delete' && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') {
                                                    e.preventDefault();
                                                }
                                            }} 
                                            className="input-style" 
                                            autoComplete="off" 
                                            dir="ltr"
                                            readOnly={isCarrierAssignmentUser}
                                            disabled={isCarrierAssignmentUser}
                                        /><span className="text-xs">ریال</span></div>
                                    </div>
                                ))}
                            </div>
                             <div className="text-right font-bold pt-2 border-t">کرایه کل: {typeof totalPersonalCost === 'number' ? totalPersonalCost.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',') : String(totalPersonalCost)} ریال</div>
                        </fieldset>
                        <div><label className="text-sm">شماره بارنامه</label><input value={blNumber} onChange={e => setBlNumber(e.target.value)} className="input-style mt-1" /></div>
                        {(isCarrierAssignmentUser || isPersonalAssignmentUser) && (
                        <div>
                            <label className="text-sm">
                                کرایه تعرفه (ریال){isTariffFreightRequired ? '*' : ''}
                            </label>
                            <input
                                type="text"
                                value={tariffFreightInput}
                                onChange={(e) => {
                                    let value = e.target.value.replace(/[^\d,]/g, '');
                                    const numValue = value.replace(/,/g, '');
                                    if (numValue === '') {
                                        setTariffFreightInput('');
                                        return;
                                    }
                                    if (/^\d+$/.test(numValue)) {
                                        setTariffFreightInput(numValue.replace(/\B(?=(\d{3})+(?!\d))/g, ','));
                                    }
                                }}
                                className="input-style mt-1"
                                dir="ltr"
                                autoComplete="off"
                                placeholder="مثلاً ۵۰,۰۰۰,۰۰۰"
                            />
                        </div>
                        )}
                        <div><label className="text-sm">توضیحات</label><textarea value={notes} onChange={e => setNotes(e.target.value)} className="input-style mt-1 min-h-[80px]" placeholder="توضیحات اختیاری..." /></div>
                    </div>
                )}
                
                <div className="p-4 bg-slate-50 border-t flex justify-end gap-2">
                    <button type="button" onClick={onClose} className="px-4 py-2 bg-slate-200 rounded-md text-sm">انصراف</button>
                    <button onClick={handleSave} className="px-4 py-2 bg-sky-600 text-white rounded-md text-sm">ذخیره</button>
                </div>
            </div>
        </div>
    );
};


const VehicleTypeChangeDialog: React.FC<{ announcement: FreightAnnouncement, onClose: ()=>void, onSave: TransportLiveProps['onChangeVehicleType'] }> = ({ announcement, onClose, onSave }) => {
    const [vehicleType, setVehicleType] = useState(announcement.vehicleType || '');
    const [vehicleTypes, setVehicleTypes] = useState<string[]>([]);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        const fetchVehicleTypes = async () => {
            try {
                const token = localStorage.getItem('token');
                const res = await fetch(getApiUrl('freight-announcements/vehicle-types'), {
                    headers: { 'Authorization': `Bearer ${token}` }
                });
                if (res.ok) {
                    const data = await res.json();
                    setVehicleTypes(data.vehicleTypes || []);
                }
            } catch (error) {
                console.error('Failed to fetch vehicle types:', error);
            } finally {
                setLoading(false);
            }
        };
        fetchVehicleTypes();
    }, []);

    const handleSave = async () => {
        if (!vehicleType || vehicleType.trim() === '') {
            alert('لطفا نوع خودرو را انتخاب کنید.');
            return;
        }
        if (vehicleType === announcement.vehicleType) {
            alert('نوع خودرو تغییر نکرده است.');
            return;
        }
        const ok = await onSave(announcement.id, vehicleType);
        if (ok) onClose();
    };

    return (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex justify-center items-center z-50 p-4" onClick={onClose}>
            <div className="bg-white rounded-xl shadow-2xl w-full max-w-md" onClick={e=>e.stopPropagation()}>
                <div className="p-4 border-b">
                    <h3 className="text-lg font-bold">تغییر نوع خودرو - بار #{announcement.announcementCode}</h3>
                </div>
                <div className="p-6 space-y-4">
                    <div>
                        <label className="text-sm font-medium mb-2 block">نوع خودرو فعلی</label>
                        <div className="p-2 bg-slate-100 rounded-md text-slate-700">{announcement.vehicleType || '-'}</div>
                    </div>
                    <div>
                        <label className="text-sm font-medium mb-2 block">نوع خودرو جدید</label>
                        {loading ? (
                            <div className="p-2 bg-slate-100 rounded-md text-slate-500">در حال بارگذاری...</div>
                        ) : (
                            <select 
                                value={vehicleType} 
                                onChange={e=>setVehicleType(e.target.value)} 
                                className="input-style mt-1"
                                autoComplete="off"
                            >
                                <option value="">-- انتخاب نوع خودرو --</option>
                                {vehicleTypes.map(vt => (
                                    <option key={vt} value={vt}>{vt}</option>
                                ))}
                            </select>
                        )}
                    </div>
                </div>
                <div className="p-4 bg-slate-50 border-t flex justify-end gap-2">
                    <button type="button" onClick={onClose} className="px-4 py-2 bg-slate-200 rounded-md text-sm">انصراف</button>
                    <button onClick={handleSave} disabled={loading || !vehicleType || vehicleType === announcement.vehicleType} className="px-4 py-2 bg-indigo-600 text-white rounded-md text-sm disabled:opacity-50 disabled:cursor-not-allowed">ذخیره</button>
                </div>
            </div>
        </div>
    );
};

const ChangeRequestDialog: React.FC<{ announcement: FreightAnnouncement, onClose: ()=>void, onSubmit: TransportLiveProps['onChangeRequest'] }> = ({ announcement, onClose, onSubmit }) => {
    const [type, setType] = useState<'change' | 'split' | 'merge'>('change');
    const [targetQueue, setTargetQueue] = useState<'company' | 'personal' | ''>('');
    const [description, setDescription] = useState('');

    const handleSubmit = () => {
        if (!description.trim()) { alert('توضیحات برای کارشناس الزامی است.'); return; }
        onSubmit(announcement.id, {
            type,
            targetQueue: (targetQueue || undefined) as any,
            description,
            payload: { description }
        });
        onClose();
    };

    return (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex justify-end items-stretch z-50" onClick={onClose}>
            <div className="bg-white h-full w-full max-w-md shadow-2xl" onClick={e => e.stopPropagation()}>
                <div className="p-4 border-b"><h3 className="text-lg font-bold">درخواست تغییر/تقسیم برای #{announcement.announcementCode}</h3></div>
                <div className="p-4 space-y-4">
                    <div>
                        <label className="text-sm font-medium">نوع درخواست</label>
                        <div className="mt-2 flex flex-col gap-2">
                            <label className="flex items-center gap-2 text-sm"><input type="radio" checked={type==='change'} onChange={()=>setType('change')}/> تغییر نوع خودرو (مثلاً: تریلی → مینی‌تریلی یا تغییر تناژ/ارزش بار)</label>
                            <label className="flex items-center gap-2 text-sm"><input type="radio" checked={type==='split'} onChange={()=>setType('split')}/> تقسیم (تبدیل یک بار به چند بار)</label>
                            <label className="flex items-center gap-2 text-sm"><input type="radio" checked={type==='merge'} onChange={()=>setType('merge')}/> تجمیع (ادغام با بار دیگر)</label>
                        </div>
                    </div>
                    <div>
                        <label className="text-sm font-medium">صف مقصد پس از اعمال تغییر (اختیاری)</label>
                        <select className="input-style mt-1" value={targetQueue} onChange={e=>setTargetQueue(e.target.value as any)}>
                            <option value="">— انتخاب نشده —</option>
                            <option value="company">شرکتی</option>
                            <option value="personal">شخصی</option>
                        </select>
                    </div>
                    <div>
                        <label className="text-sm font-medium">توضیحات برای کارشناس (اجباری)</label>
                        <textarea className="input-style mt-1" rows={6} placeholder="مثلاً: تریلی → ۳ مینی‌تریلی، هرکدام ~۶t؛ لطفاً اعلام‌بار جدید ساخته شود. یا: نوع خودرو را به ده‌چرخ تغییر دهید." value={description} onChange={e=>setDescription(e.target.value)} />
                    </div>
                </div>
                <div className="p-4 bg-slate-50 border-t flex justify-end gap-2">
                    <button type="button" onClick={onClose} className="px-4 py-2 bg-slate-200 rounded-md text-sm">انصراف</button>
                    <button onClick={handleSubmit} className="px-4 py-2 bg-sky-600 text-white rounded-md text-sm">ثبت درخواست</button>
                </div>
            </div>
        </div>
    );
};


const destFreightKey = (annId: string, destId: string) => `${annId}:${destId}`;

const CarrierReferDialog: React.FC<{
    announcements: FreightAnnouncement[];
    carriers: Array<{ id: string; name: string; hasLoginUser?: boolean }>;
    onClose: () => void;
    onRefer: (
        carrierId: string,
        items: {
            announcementId: string;
            totalFreightCost: number;
            destinationFreightCosts: { destinationId: string; freightCost: number }[];
        }[]
    ) => void | Promise<void>;
    onReferToCompany?: () => void;
}> = ({ announcements, carriers, onClose, onRefer, onReferToCompany }) => {
    const isBulk = announcements.length > 1;
    const [carrierId, setCarrierId] = useState('');
    const [destCosts, setDestCosts] = useState<Record<string, string>>(() => {
        const init: Record<string, string> = {};
        announcements.forEach((ann) => {
            const dests = ann.destinations || [];
            dests.forEach((dest) => {
                const existing = parseNumericField(dest.freightCost);
                init[destFreightKey(ann.id, dest.id)] =
                    existing > 0 ? formatNumericInputDisplay(String(Math.round(existing))) : '';
            });
            if (dests.length === 1 && !init[destFreightKey(ann.id, dests[0].id)]) {
                const total = parseNumericField(ann.totalFreightCost);
                if (total > 0) {
                    init[destFreightKey(ann.id, dests[0].id)] = formatNumericInputDisplay(
                        String(Math.round(total))
                    );
                }
            }
        });
        return init;
    });

    const handleDestCostChange = (annId: string, destId: string, raw: string) => {
        const digits = sanitizeNumericInputString(raw);
        setDestCosts((prev) => ({
            ...prev,
            [destFreightKey(annId, destId)]: digits ? formatNumericInputDisplay(digits) : '',
        }));
    };

    const announcementTotal = (ann: FreightAnnouncement) =>
        (ann.destinations || []).reduce(
            (sum, dest) => sum + parseNumericField(destCosts[destFreightKey(ann.id, dest.id)] || ''),
            0
        );

    const handleSubmit = async () => {
        if (!carrierId) {
            alert('باربری را انتخاب کنید.');
            return;
        }
        const items: {
            announcementId: string;
            totalFreightCost: number;
            destinationFreightCosts: { destinationId: string; freightCost: number }[];
        }[] = [];
        for (const ann of announcements) {
            const dests = ann.destinations || [];
            if (dests.length === 0) {
                alert(`بار ${ann.announcementCode} مقصد ندارد.`);
                return;
            }
            const destinationFreightCosts: { destinationId: string; freightCost: number }[] = [];
            for (const dest of dests) {
                const cost = parseNumericField(destCosts[destFreightKey(ann.id, dest.id)] || '');
                if (!Number.isFinite(cost) || cost <= 0) {
                    alert(
                        `کرایه معتبر برای مقصد «${dest.city || dest.id}» در بار ${ann.announcementCode} وارد کنید.`
                    );
                    return;
                }
                destinationFreightCosts.push({ destinationId: dest.id, freightCost: cost });
            }
            items.push({
                announcementId: ann.id,
                totalFreightCost: destinationFreightCosts.reduce((s, d) => s + d.freightCost, 0),
                destinationFreightCosts,
            });
        }
        await onRefer(carrierId, items);
    };

    return (
        <div className="fixed inset-0 bg-black/50 flex justify-center items-center z-50 p-4" onClick={onClose}>
            <div
                className="bg-white rounded-xl shadow-2xl w-full max-w-3xl max-h-[90vh] flex flex-col"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="p-5 border-b shrink-0">
                    <h3 className="text-lg font-bold">
                        {isBulk
                            ? `ارجاع گروهی به باربری (${announcements.length.toLocaleString('fa-IR')} بار)`
                            : 'ارجاع به باربری'}
                    </h3>
                    <p className="text-xs text-slate-500 mt-1">
                        برای هر مقصد کرایه جدا ثبت کنید. کرایه کل از جمع مقاصد به‌دست می‌آید.
                    </p>
                </div>
                <div className="p-5 overflow-y-auto flex-1 space-y-3">
                    {announcements.map((ann) => {
                        const dests = ann.destinations || [];
                        const total = announcementTotal(ann);
                        return (
                        <div
                            key={ann.id}
                            className="border border-slate-200 rounded-lg p-3 bg-slate-50 space-y-2"
                        >
                            <div>
                                <p className="text-xs text-slate-500 mb-1">کد: {ann.announcementCode}</p>
                                <p className="text-sm font-medium text-slate-800 leading-relaxed">
                                    {buildFreightReferSummary(ann)}
                                </p>
                            </div>
                            <div className="space-y-2">
                                {dests.map((dest, idx) => (
                                    <div
                                        key={dest.id || idx}
                                        className="grid grid-cols-1 sm:grid-cols-[1fr_10rem] gap-2 items-center"
                                    >
                                        <label className="text-xs text-slate-600">
                                            کرایه مقصد {idx + 1}
                                            {dest.city ? ` — ${dest.city}` : ''} (ریال) *
                                        </label>
                                        <input
                                            className="input-style w-full"
                                            value={destCosts[destFreightKey(ann.id, dest.id)] || ''}
                                            onChange={(e) =>
                                                handleDestCostChange(ann.id, dest.id, e.target.value)
                                            }
                                            placeholder="مثلاً 20000000"
                                            inputMode="numeric"
                                            dir="ltr"
                                            autoComplete="off"
                                        />
                                    </div>
                                ))}
                            </div>
                            <p className="text-xs text-slate-600">
                                کرایه کل:{' '}
                                <span className="font-medium">
                                    {total > 0 ? total.toLocaleString('fa-IR') : '—'}
                                </span>{' '}
                                ریال
                            </p>
                        </div>
                        );
                    })}
                    <div>
                        <label className="text-sm block mb-1">باربری *</label>
                        <select
                            className="input-style w-full"
                            value={carrierId}
                            onChange={(e) => setCarrierId(e.target.value)}
                        >
                            <option value="">— انتخاب باربری —</option>
                            {carriers.map((c) => (
                                <option key={c.id} value={c.id}>
                                    {c.name}
                                    {c.hasLoginUser === false ? ' (بدون کاربر ورود)' : ''}
                                </option>
                            ))}
                        </select>
                    </div>
                </div>
                <div className="p-5 border-t shrink-0 flex flex-col gap-2">
                    <button
                        onClick={handleSubmit}
                        className="w-full py-2 bg-purple-600 text-white rounded-lg text-sm hover:bg-purple-700"
                    >
                        {isBulk ? 'تأیید و ارجاع گروهی' : 'ارجاع به باربری'}
                    </button>
                    {!isBulk && onReferToCompany && (
                        <button
                            onClick={onReferToCompany}
                            className="w-full py-2 bg-slate-500 text-white rounded-lg text-sm hover:bg-slate-600"
                        >
                            ارجاع به ترابری شرکت
                        </button>
                    )}
                    <button onClick={onClose} className="w-full py-2 bg-slate-200 rounded-lg text-sm">
                        انصراف
                    </button>
                </div>
            </div>
        </div>
    );
};


// Memoize the component to prevent unnecessary re-renders
export default React.memo(TransportLive);