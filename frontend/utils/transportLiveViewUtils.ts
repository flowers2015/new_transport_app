import {
    FreightAnnouncement,
    FreightAnnouncementStatus,
    FreightLineType,
    UserRole,
    Vehicle,
} from '../types';
import {
    PENDING_BILL_OF_LADING_TAB,
    TransportLiveTab,
    isPendingBillOfLadingTab,
    matchesFreightLine,
    sortByIceCreamDisplayOrder,
} from './freightDisplay';

/** ستون کد خودرو: بستنی و پاستوریزه — نه لبنیات-فروتلند */
export function shouldShowVehicleCodeColumn(activeLine: TransportLiveTab): boolean {
    if (isPendingBillOfLadingTab(activeLine)) return true;
    return activeLine === FreightLineType.IceCream || activeLine === FreightLineType.Dairy;
}

/** کد خودرو شرکتی — تخصیص شخصی کد ندارد */
export function getAssignedVehicleCode(
    ann: Pick<FreightAnnouncement, 'assignedVehicleId' | 'assignmentType'>,
    vehicles: Array<Pick<Vehicle, 'id' | 'vehicleCode' | 'serialNumber'>> = []
): string {
    const assignmentType = String(ann.assignmentType || '').toLowerCase();
    if (assignmentType === 'personal' || assignmentType === 'شخصی') return '—';
    const id = ann.assignedVehicleId;
    if (!id) return '—';
    const vehicle = vehicles.find((v) => v.id === id);
    if (!vehicle) return '—';
    const code = (vehicle.vehicleCode || vehicle.serialNumber || '').trim();
    return code || '—';
}

function tehranDateKey(value: string | Date): string {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Tehran',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(date);
}

/** بستنی نهایی‌شدهٔ امروز که بارگیری‌اش هنوز تمام نشده — وضعیت اعلام بار عوض نمی‌شود */
export function isIceCreamOpenLoadingRow(ann: FreightAnnouncement, now: Date = new Date()): boolean {
    const line = String(ann.lineType || '');
    if (line !== FreightLineType.IceCream && line !== 'IceCream' && line !== 'بستنی' && line !== 'Basteni') {
        return false;
    }
    const status = String(ann.status || '');
    if (status !== FreightAnnouncementStatus.Finalized && status !== 'Finalized' && status !== 'نهایی شده') {
        return false;
    }
    if (!ann.assignedDriverId || !ann.assignedVehicleId) return false;
    if (!ann.assignmentFinalizedAt || tehranDateKey(ann.assignmentFinalizedAt) !== tehranDateKey(now)) {
        return false;
    }
    const places = String(ann.originCity || '').split(/\s+و\s+/).filter(Boolean);
    const double = ann.loadingType === 'double' || places.length >= 2;
    if (double) {
        return ann.loadingStatus !== 'completed' || ann.loadingStatus2 !== 'completed';
    }
    return ann.loadingStatus !== 'completed';
}

export function isCompanyAssignedAnn(ann: FreightAnnouncement): boolean {
    return (
        ann.assignmentType === 'company' ||
        ann.assignmentType === 'شرکتی' ||
        ann.status === FreightAnnouncementStatus.PendingCompanyAssignment
    );
}

export function isPersonalAssignedAnn(ann: FreightAnnouncement): boolean {
    return (
        ann.assignmentType === 'personal' ||
        ann.assignmentType === 'شخصی' ||
        ann.status === FreightAnnouncementStatus.PendingPersonalAssignment
    );
}

export function isTransportRole(role: string): boolean {
    return (
        role === UserRole.TransportationUser ||
        role === UserRole.Transportation_Personal_Vehicle_User ||
        role === UserRole.Transportation
    );
}

/** آیا این ترابری می‌تواند روی این بار عمل کند (صف خودش) */
export function canTransportTakeAction(ann: FreightAnnouncement, role: string): boolean {
    const isCompanyAssigned = isCompanyAssignedAnn(ann);
    const isPersonalAssigned = isPersonalAssignedAnn(ann);

    if (role === UserRole.TransportationUser) {
        if (
            ann.lineType === FreightLineType.IceCream ||
            ann.lineType === 'IceCream' ||
            ann.lineType === 'بستنی'
        ) {
            return isCompanyAssigned;
        }
        if (
            matchesFreightLine(ann, FreightLineType.Dairy) ||
            matchesFreightLine(ann, FreightLineType.Ambient)
        ) {
            return isCompanyAssigned;
        }
        return false;
    }

    if (role === UserRole.Transportation_Personal_Vehicle_User) {
        if (matchesFreightLine(ann, FreightLineType.Dairy) || matchesFreightLine(ann, FreightLineType.Ambient)) {
            return isPersonalAssigned;
        }
        if (
            ann.lineType === FreightLineType.IceCream ||
            ann.lineType === 'IceCream' ||
            ann.lineType === 'بستنی'
        ) {
            return isPersonalAssigned;
        }
        return false;
    }

    return true;
}

export function isAssignedToOtherTransport(ann: FreightAnnouncement, role: string): boolean {
    return (
        (role === UserRole.TransportationUser && isPersonalAssignedAnn(ann)) ||
        (role === UserRole.Transportation_Personal_Vehicle_User && isCompanyAssignedAnn(ann))
    );
}

export function canTransportForward(ann: FreightAnnouncement, role: string): boolean {
    const isPending = [
        FreightAnnouncementStatus.PendingCompanyAssignment,
        FreightAnnouncementStatus.PendingPersonalAssignment,
    ].includes(ann.status);
    return canTransportTakeAction(ann, role) && isPending;
}

export type IceCreamTransportViewMode = 'my' | 'planning';

/** اعلام مجدد از «بار مانده» — کارمند برنامه‌ریزی دوباره برای تایید مدیر ارسال کرده */
export function isReannouncement(ann: FreightAnnouncement): boolean {
    if (ann.isReannouncement === true) {
        return true;
    }
    const status = String(ann.status || '');
    return (
        status === FreightAnnouncementStatus.ReAnnounced ||
        status === 'ReAnnounced' ||
        status === 'اعلام مجدد شده' ||
        status === 'Reannounced'
    );
}

/** @deprecated use isReannouncement */
export const isReannouncedFromLeftover = isReannouncement;

/**
 * ترتیب ردیف‌ها مطابق رنگ بارگیری در جدول:
 * سفید (راننده تخصیص شده ولی انبار بارگیری را شروع نکرده) بالا،
 * زرد (در حال بارگیری) وسط، خاکستری (تمام‌شده) پایین.
 */
const LOADING_STATUS_DISPLAY_RANK: Record<string, number> = {
    in_progress: 1,
    completed: 2,
};

export function loadingStatusDisplayRank(loadingStatus?: string | null): number {
    return LOADING_STATUS_DISPLAY_RANK[String(loadingStatus || '')] ?? 0;
}

/** مرتب‌سازی پایدار — ترتیب قبلی داخل هر گروه دست‌نخورده می‌ماند */
export function sortByLoadingStatus(items: FreightAnnouncement[]): FreightAnnouncement[] {
    return [...items].sort(
        (a, b) => loadingStatusDisplayRank(a.loadingStatus) - loadingStatusDisplayRank(b.loadingStatus)
    );
}

export function applyTransportLiveDisplayOrder(
    items: FreightAnnouncement[],
    options: {
        activeLine: TransportLiveTab;
        role: string;
        iceCreamViewMode: IceCreamTransportViewMode;
        hideReferred: boolean;
    }
): FreightAnnouncement[] {
    let list = [...items];

    if (options.activeLine === FreightLineType.IceCream && !isPendingBillOfLadingTab(options.activeLine)) {
        list = sortByIceCreamDisplayOrder(list);
    }

    if (options.activeLine === FreightLineType.Dairy && !isPendingBillOfLadingTab(options.activeLine)) {
        list = sortByLoadingStatus(list);
    }

    const useMyView =
        isTransportRole(options.role) &&
        options.activeLine === FreightLineType.IceCream &&
        !isPendingBillOfLadingTab(options.activeLine) &&
        options.iceCreamViewMode === 'my';

    if (!useMyView) {
        return list;
    }

    const mine: FreightAnnouncement[] = [];
    const referred: FreightAnnouncement[] = [];
    for (const ann of list) {
        if (canTransportTakeAction(ann, options.role)) {
            mine.push(ann);
        } else {
            referred.push(ann);
        }
    }

    if (options.hideReferred) {
        return mine;
    }
    return [...mine, ...referred];
}
