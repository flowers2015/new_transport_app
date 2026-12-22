import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
    Bar,
    CartesianGrid,
    Cell,
    ComposedChart,
    Legend,
    Line,
    Pie,
    PieChart,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
} from 'recharts';
import { getApiUrl, getAuthHeaders, getDashboardShareKey } from '../utils/apiConfig';

type FleetPeriodRow = {
    periodId: string;
    periodName: string;
    startDate?: string;
    endDate?: string;
    driverCount: number;
    tours: number;
    helperTours: number;
    returnTours: number;
    returnPercent: number;
    kilometers: number;
    kmPerTour: number;
    kmQ1: number | null;
    kmMedian: number | null;
    kmQ3: number | null;
    fmsAdmissionCount?: number;
    fmsPartsCost?: number;
    fmsLaborCost?: number;
    missionCost?: number;
    bolSheetCostRial?: number;
    companyGrossPayRial?: number;
    fleetTotalCost?: number;
    incomeFromRentRial?: number;
    netPerformanceRial?: number | null;
    travelBreakdown?: TravelBreakdown;
};

type TravelBreakdown = {
    food: number;
    fuel: number;
    toll: number;
    loading: number;
    billOfLading: number;
    returnCargo: number;
    returnInterBranch: number;
    returnBill: number;
    multiUnload: number;
    excessMission: number;
    helper: number;
    helperAllowance?: number;
    helperFood?: number;
    helperExcess?: number;
    fixedAllowance: number;
    total: number;
};

type CostShareSource = {
    missionCost?: number;
    fmsRepairCost?: number | null;
    fmsPartsCost?: number;
    fmsLaborCost?: number;
    companyGrossPayRial?: number | null;
};

const COST_SLICE_COLORS = {
    travel: '#0ea5e9',
    repair: '#f59e0b',
    payroll: '#6366f1',
} as const;

function repairCostAmount(row: CostShareSource): number {
    if (row.fmsRepairCost != null) return Number(row.fmsRepairCost) || 0;
    return (Number(row.fmsPartsCost) || 0) + (Number(row.fmsLaborCost) || 0);
}

function buildCostShareSlices(row: CostShareSource) {
    const travel = Number(row.missionCost) || 0;
    const repair = repairCostAmount(row);
    const payroll = row.companyGrossPayRial == null ? 0 : Number(row.companyGrossPayRial) || 0;
    const slices = [
        { key: 'travel', name: 'هزینه سفر', value: travel, color: COST_SLICE_COLORS.travel },
        { key: 'repair', name: 'تعمیر (قطعه + اجرت)', value: repair, color: COST_SLICE_COLORS.repair },
        {
            key: 'payroll',
            name: 'ناخالص پرداختی شرکت',
            value: payroll,
            color: COST_SLICE_COLORS.payroll,
        },
    ].filter((s) => s.value > 0);
    const total = travel + repair + payroll;
    return { slices, total, travel, repair, payroll };
}

const TRAVEL_LINES: { key: keyof TravelBreakdown; label: string }[] = [
    { key: 'food', label: 'غذا' },
    { key: 'fuel', label: 'سوخت' },
    { key: 'toll', label: 'عوارض' },
    { key: 'loading', label: 'بارگیری' },
    { key: 'billOfLading', label: 'بارنامه' },
    { key: 'returnCargo', label: 'بار برگشتی' },
    { key: 'returnInterBranch', label: 'بار برگشتی بین شعب' },
    { key: 'returnBill', label: 'بارنامه برگشتی' },
    { key: 'multiUnload', label: 'چندجا تخلیه' },
    { key: 'excessMission', label: 'ماموریت مازاد' },
    { key: 'fixedAllowance', label: 'اجرت ثابت' },
    { key: 'helperAllowance', label: 'اجرت کمکی' },
    { key: 'helperFood', label: 'غذای کمکی' },
    { key: 'helperExcess', label: 'ماموریت مازاد کمکی' },
];

type FleetViews = {
    all: FleetPeriodRow[];
    trailer: FleetPeriodRow[];
    ten: FleetPeriodRow[];
};

type Period = {
    id: string;
    periodName: string;
    startDate: string;
    endDate: string;
    status: string;
};

type DriverOpt = { employeeId: string; driverName: string };

type PeriodRow = {
    periodId: string;
    periodName: string;
    startDate: string;
    endDate: string;
    employeeId?: string;
    driverName?: string;
    dominantCategory: string;
    isMixedCategory: boolean;
    tourCount: number;
    tourCountPercentOfRange: number;
    helperTourCount: number;
    helperTourPercent: number;
    kilometers: number;
    kmPercentOfRange: number;
    helperKilometers: number;
    kmPerTour: number;
    returnTourCount: number;
    returnTourPercent: number;
    paidToDriverRial: number;
    plateCount: number;
    plates: string;
    eventOverspeedCount: number;
    eventOffrouteCount: number;
    peerCount: number;
    percentile: number | null;
    band: string | null;
    rankEligible: boolean;
    fmsAdmissionCount: number | null;
    vehicleOdometer?: number | null;
    fmsRepairCost: number | null;
    fmsIncidentCount: number | null;
    foodCost?: number;
    excessMissionCost?: number;
    missionCost?: number;
    companyGrossPayRial?: number | null;
    incomeFromRentRial?: number | null;
    netPerformanceRial?: number | null;
    totalCostRial?: number;
    costPerKmRial?: number | null;
    costToIncomePercent?: number | null;
    travelBreakdown?: TravelBreakdown;
};

type RosterSortKey =
    | 'driverName'
    | 'employeeId'
    | 'periodName'
    | 'dominantCategory'
    | 'tourCount'
    | 'kilometers'
    | 'kmPerTour'
    | 'returnTourCount'
    | 'helperTourCount'
    | 'band'
    | 'eventOverspeedCount'
    | 'eventOffrouteCount'
    | 'fmsIncidentCount'
    | 'fmsAdmissionCount'
    | 'vehicleOdometer'
    | 'fmsRepairCost'
    | 'missionCost'
    | 'companyGrossPayRial'
    | 'incomeFromRentRial'
    | 'netPerformanceRial'
    | 'costPerKmRial'
    | 'costToIncomePercent';

const BAND_SORT: Record<string, number> = { عالی: 0, خوب: 1, متوسط: 2, ضعیف: 3 };

function comparePeriodRows(a: PeriodRow, b: PeriodRow, key: RosterSortKey): number {
    if (key === 'periodName') {
        return String(b.startDate || '').localeCompare(String(a.startDate || ''));
    }
    if (key === 'band') {
        return (
            (BAND_SORT[a.band || ''] ?? 9) - (BAND_SORT[b.band || ''] ?? 9) ||
            (Number(b.kilometers) || 0) - (Number(a.kilometers) || 0)
        );
    }
    if (key === 'driverName' || key === 'employeeId' || key === 'dominantCategory') {
        const av = key === 'dominantCategory' ? a.dominantCategory : key === 'driverName' ? a.driverName : a.employeeId;
        const bv = key === 'dominantCategory' ? b.dominantCategory : key === 'driverName' ? b.driverName : b.employeeId;
        return String(av || '').localeCompare(String(bv || ''), 'fa');
    }
    const av = Number((a as Record<string, unknown>)[key]);
    const bv = Number((b as Record<string, unknown>)[key]);
    return (Number.isFinite(av) ? av : -1) - (Number.isFinite(bv) ? bv : -1);
}

type Profile = {
    employeeId: string;
    driverName: string;
    rows: PeriodRow[];
    lastPeriod: PeriodRow | null;
    bandCounts: Record<string, number>;
    totals: {
        periods: number;
        tours: number;
        helperTours: number;
        kilometers: number;
        helperKilometers: number;
        returnTours: number;
        returnPercent: number;
        paidToDriverRial: number;
        overspeed: number;
        offroute: number;
    };
    plates: {
        plate: string;
        periodId: string;
        periodName?: string;
        tourCount: number;
        kilometers: number;
        vehicleCode?: string | null;
        vehicleType?: string | null;
        isReefer?: boolean;
    }[];
    vehicleCosts: Array<Record<string, unknown>>;
    vehicleResources?: Record<
        string,
        { vehicleCode?: string | null; vehicleType?: string | null; isReefer?: boolean; plate?: string | null }
    >;
    incidents?: Array<Record<string, unknown>>;
    incidentsSinceBaseline?: {
        baselinePeriodName: string | null;
        hasIncident: boolean;
        count: number;
        items: Array<Record<string, unknown>>;
    };
    downtimeDays?: number;
};

const fa = (n: number | null | undefined) =>
    n == null ? '—' : Number(n).toLocaleString('fa-IR');

function plateDigits(raw: unknown) {
    return String(raw || '').replace(/[^0-9]/g, '');
}

function plateDigitVariants(raw: unknown) {
    const d = plateDigits(raw);
    const m = d.match(/^(\d{2})(\d{3})(\d{2})$/);
    if (!m) return d ? [d] : [];
    return [...new Set([d, `${m[3]}${m[2]}${m[1]}`])];
}

function platesMatch(a: unknown, b: unknown) {
    const vb = new Set(plateDigitVariants(b));
    return plateDigitVariants(a).some((x) => vb.has(x));
}

/** نمایش یکسان پلاک منابع: 43ع616-78 */
function displayPlate(raw: unknown) {
    const s = String(raw || '').replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/\s/g, '');
    const m = s.match(/^(\d{2,3})[-/]?([آ-یA-Za-z])[-/]?(\d{3})[-/](\d{2})$/);
    if (m) return `${m[1]}${m[2]}${m[3]}-${m[4]}`;
    return s;
}

function receiverLabel(c: Record<string, unknown>) {
    return `${String(c.receiver_full_name || '')} ${String(c.receiver_personnel_code || '')}`.trim();
}

function personnelNorm(v: unknown) {
    const s = String(v || '').replace(/^0+/, '').trim();
    return s;
}

function receiverIsDriver(c: Record<string, unknown>, employeeId: string) {
    const e = personnelNorm(employeeId);
    if (!e) return false;
    return personnelNorm(c.receiver_personnel_code) === e;
}

const PAGE_SIZE = 20;

/** عدد یک خط؛ اگر جا نشد داخل همان سلول بریده شود نه ستون بغلی */
const CLIP_TABLE =
    '[&_th]:overflow-hidden [&_th]:whitespace-nowrap [&_th]:px-1 [&_th]:align-middle [&_td]:overflow-hidden [&_td]:whitespace-nowrap [&_td]:px-1 [&_td]:align-middle';

function TablePager({
    page,
    pages,
    total,
    onPage,
}: {
    page: number;
    pages: number;
    total: number;
    onPage: (p: number) => void;
}) {
    if (total <= PAGE_SIZE) return null;
    return (
        <div className="flex items-center justify-between px-2 py-1 text-[11px] bg-slate-50 border-t">
            <span>
                {fa(total)} ردیف — صفحه {fa(page + 1)} از {fa(pages)}
            </span>
            <div className="flex gap-1">
                <button
                    type="button"
                    className="px-2 py-0.5 border rounded bg-white disabled:opacity-40"
                    disabled={page <= 0}
                    onClick={() => onPage(page - 1)}
                >
                    قبلی
                </button>
                <button
                    type="button"
                    className="px-2 py-0.5 border rounded bg-white disabled:opacity-40"
                    disabled={page >= pages - 1}
                    onClick={() => onPage(page + 1)}
                >
                    بعدی
                </button>
            </div>
        </div>
    );
}

function money(v: unknown) {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
}

function admissionNo(c: Record<string, unknown>) {
    const n = Number(c.repair_center_admission_id);
    return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
}

function RankLegend() {
    return (
        <div className="text-[11px] bg-white border rounded-lg p-3 leading-6 text-slate-700">
            <div className="font-bold text-slate-800 mb-1">معنی جایگاه: عالی / خوب / متوسط / ضعیف</div>
            <p>
                رتبه فقط از <b>کیلومتر پیمایش همان دوره</b> نسبت به راننده‌های <b>همان دسته</b> است
                (تریلی با تریلی، ده‌چرخ با ده‌چرخ) — مبلغ پورسانت و تعمیر در رتبه دخیل نیست.
                اگر در آن دوره کمتر از ۸ راننده هم‌دسته باشد، رتبه داده نمی‌شود.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-1 mt-2">
                <div className="bg-emerald-100 text-emerald-900 rounded px-2 py-1">
                    <b>عالی</b> — ۲۵٪ بالای جدول (پیمایش از چارک سوم به بالا)
                </div>
                <div className="bg-sky-100 text-sky-900 rounded px-2 py-1">
                    <b>خوب</b> — از میانه تا چارک سوم
                </div>
                <div className="bg-amber-100 text-amber-950 rounded px-2 py-1">
                    <b>متوسط</b> — از چارک اول تا میانه
                </div>
                <div className="bg-rose-100 text-rose-900 rounded px-2 py-1">
                    <b>ضعیف</b> — ۲۵٪ پایین جدول (پیمایش کمتر از چارک اول)
                </div>
            </div>
        </div>
    );
}

function bandClass(band: string | null) {
    if (band === 'ضعیف') return 'bg-rose-100 text-rose-800 font-bold';
    if (band === 'عالی') return 'bg-emerald-100 text-emerald-800';
    if (band === 'خوب') return 'bg-sky-100 text-sky-800';
    if (band === 'متوسط') return 'bg-amber-100 text-amber-900';
    return 'bg-slate-100 text-slate-600';
}

function authHeaders(): HeadersInit {
    return getAuthHeaders();
}

const HeavyFleetPerformanceTab: React.FC = () => {
    const [periods, setPeriods] = useState<Period[]>([]);
    const [drivers, setDrivers] = useState<DriverOpt[]>([]);
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    const [initialized, setInitialized] = useState(false);
    const [employeeId, setEmployeeId] = useState('');
    const [compareId, setCompareId] = useState('');
    const [mode, setMode] = useState<'one' | 'compare'>('one');
    const [profile, setProfile] = useState<Profile | null>(null);
    const [compare, setCompare] = useState<{
        left: { employeeId: string; driverName: string; rows: PeriodRow[]; bandCounts: Record<string, number> };
        right: { employeeId: string; driverName: string; rows: PeriodRow[]; bandCounts: Record<string, number> };
    } | null>(null);
    const [fleet, setFleet] = useState<{ views: FleetViews } | null>(null);
    const [fleetView, setFleetView] = useState<'all' | 'trailer' | 'ten'>('all');
    const [fleetZoom, setFleetZoom] = useState(false);
    const [syncMsg, setSyncMsg] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [dialog, setDialog] = useState<{
        title: string;
        tours: Record<string, unknown>[];
        paid: number;
        row?: PeriodRow;
    } | null>(null);
    const [travelDialog, setTravelDialog] = useState<{
        title: string;
        breakdown?: TravelBreakdown;
    } | null>(null);
    const [costShareDialog, setCostShareDialog] = useState<{
        title: string;
        source: CostShareSource;
    } | null>(null);
    const [periodMenuOpen, setPeriodMenuOpen] = useState(false);
    const [profileOpen, setProfileOpen] = useState(false);
    const [rosterRows, setRosterRows] = useState<PeriodRow[]>([]);
    const [rosterBandCounts, setRosterBandCounts] = useState<Record<string, number>>({});
    const [rosterLoading, setRosterLoading] = useState(false);
    const [driverSearch, setDriverSearch] = useState('');
    const [rosterSortKey, setRosterSortKey] = useState<RosterSortKey>('driverName');
    const [rosterSortAsc, setRosterSortAsc] = useState(true);
    const [bolIncomeDialog, setBolIncomeDialog] = useState<{
        title: string;
        lines: {
            bolNumber: string;
            driverName?: string;
            bolDate: string;
            originCity: string;
            destCity: string;
            baseFreightRial: number;
            totalCostsRial: number;
            incomeFromRentRial: number;
            viaTourBol?: boolean;
        }[];
        totalIncome: number;
    } | null>(null);

    const qs = useMemo(
        () => (selectedIds.length ? `periodIds=${encodeURIComponent(selectedIds.join(','))}` : ''),
        [selectedIds]
    );

    useEffect(() => {
        (async () => {
            try {
                const res = await fetch(getApiUrl('heavy-performance/meta'), { headers: authHeaders() });
                if (!res.ok) throw new Error('meta');
                const data = await res.json();
                const list: Period[] = data.periods || [];
                setPeriods(list);
                setDrivers(data.drivers || []);
                setSelectedIds((prev) => {
                    const allowed = new Set(list.map((p) => p.id));
                    const kept = prev.filter((id) => allowed.has(id));
                    if (!initialized || kept.length === 0) {
                        return list.map((p) => p.id);
                    }
                    return kept;
                });
                if (!initialized) setInitialized(true);
            } catch {
                setError('فهرست دوره‌ها در دسترس نیست. ابتدا جداول عملکرد سنگین باید ساخته شوند.');
            }
        })();
    }, [initialized]);

    const loadFleet = useCallback(async () => {
        if (!qs && selectedIds.length === 0 && initialized) return;
        const res = await fetch(getApiUrl(`heavy-performance/fleet?${qs}`), { headers: authHeaders() });
        if (res.ok) {
            const data = await res.json();
            setFleet({
                views: {
                    all: data.views?.all || [],
                    trailer: data.views?.trailer || [],
                    ten: data.views?.ten || [],
                },
            });
        }
    }, [qs, selectedIds.length, initialized]);

    useEffect(() => {
        if (initialized) loadFleet().catch(() => undefined);
    }, [initialized, loadFleet]);

    const loadRoster = useCallback(async () => {
        if (!initialized) return;
        if (!qs && selectedIds.length === 0) {
            setRosterRows([]);
            return;
        }
        setRosterLoading(true);
        try {
            const res = await fetch(getApiUrl(`heavy-performance/roster?${qs}`), { headers: authHeaders() });
            if (!res.ok) throw new Error('roster');
            const data = await res.json();
            setRosterRows(data.rows || []);
            setRosterBandCounts(data.bandCounts || {});
        } catch {
            setRosterRows([]);
            setRosterBandCounts({});
        } finally {
            setRosterLoading(false);
        }
    }, [initialized, qs, selectedIds.length]);

    useEffect(() => {
        if (initialized) loadRoster().catch(() => undefined);
    }, [initialized, loadRoster]);

    const filteredRoster = useMemo(() => {
        const q = driverSearch.trim().toLowerCase().replace(/\s+/g, '');
        let list = rosterRows;
        if (q) {
            list = list.filter((r) => {
                const name = String(r.driverName || '')
                    .toLowerCase()
                    .replace(/\s+/g, '');
                const emp = String(r.employeeId || '');
                return name.includes(q) || emp.includes(q);
            });
        }
        if (!q) {
            const seen = new Set<string>();
            list = list.filter((r) => {
                const id = String(r.employeeId || '');
                if (!id || seen.has(id)) return false;
                seen.add(id);
                return true;
            });
        }
        const sorted = [...list].sort((a, b) => {
            const cmp = comparePeriodRows(a, b, rosterSortKey);
            return rosterSortAsc ? cmp : -cmp;
        });
        return sorted;
    }, [rosterRows, driverSearch, rosterSortKey, rosterSortAsc]);

    const togglePeriod = (id: string) => {
        setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    };

    const selectDefault12 = () => setSelectedIds(periods.slice(0, 12).map((p) => p.id));
    const selectAll = () => setSelectedIds(periods.map((p) => p.id));

    const loadProfileFor = async (empOverride?: string) => {
        const emp = (empOverride ?? employeeId).trim();
        if (!emp) return;
        if (empOverride) setEmployeeId(empOverride);
        setLoading(true);
        setError(null);
        try {
            if (mode === 'compare' && compareId.trim() && !empOverride) {
                const res = await fetch(
                    getApiUrl(
                        `heavy-performance/compare?a=${encodeURIComponent(emp)}&b=${encodeURIComponent(compareId.trim())}&${qs}`
                    ),
                    { headers: authHeaders() }
                );
                if (!res.ok) throw new Error('compare');
                setCompare(await res.json());
                setProfile(null);
            } else {
                setProfile(null);
                setProfileOpen(true);
                const res = await fetch(
                    getApiUrl(`heavy-performance/drivers/${encodeURIComponent(emp)}?${qs}`),
                    { headers: authHeaders() }
                );
                if (!res.ok) throw new Error('profile');
                setProfile(await res.json());
                setCompare(null);
            }
        } catch {
            setError('خواندن عملکرد از جداول بایگانی ناموفق بود.');
        } finally {
            setLoading(false);
        }
    };

    const loadProfile = () => loadProfileFor();

    const openBolIncomeDialog = async (emp: string, row: PeriodRow, driverLabel?: string) => {
        try {
            const res = await fetch(
                getApiUrl(`heavy-performance/drivers/${encodeURIComponent(emp)}/periods/${row.periodId}/bol-details`),
                { headers: authHeaders() }
            );
            if (!res.ok) throw new Error('خطا در دریافت ریز بارنامه');
            const data = await res.json();
            setBolIncomeDialog({
                title: `درآمد از کرایه — ${row.periodName} — ${driverLabel || row.driverName || emp}`,
                lines: data.lines || [],
                totalIncome: Number(data.totalIncomeFromRentRial) || 0,
            });
        } catch {
            setBolIncomeDialog({
                title: `درآمد از کرایه — ${row.periodName}`,
                lines: [],
                totalIncome: 0,
            });
        }
    };

    const openPeriodDialog = async (emp: string, row: PeriodRow) => {
        const res = await fetch(
            getApiUrl(`heavy-performance/drivers/${encodeURIComponent(emp)}/periods/${row.periodId}/tours`),
            { headers: authHeaders() }
        );
        if (!res.ok) return;
        const data = await res.json();
        setDialog({
            title: `${row.periodName} — ${emp}`,
            tours: data.tours || [],
            paid: data.travelCostRial || data.paidToDriverRial || 0,
            row,
        });
    };

    const last = profile?.lastPeriod;
    const allPeriodsSelected = periods.length > 0 && selectedIds.length === periods.length;
    const searching = Boolean(driverSearch.trim());

    const driversTable = (
        <div className="border-2 border-emerald-300 rounded-xl p-3 bg-emerald-50/30 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-bold text-emerald-900">جدول رانندگان</div>
                <label className="flex items-center gap-2 text-xs">
                    جستجو (نام یا کد پرسنلی)
                    <input
                        className="border rounded px-2 py-1 min-w-[14rem]"
                        value={driverSearch}
                        onChange={(e) => setDriverSearch(e.target.value)}
                        placeholder="مثلاً رادان یا ۱۰۰۶۵"
                    />
                </label>
            </div>
            <p className="text-[11px] text-slate-600">
                بدون جستجو: هر راننده یک ردیف (آخرین دورهٔ انتخاب‌شده). با جستجو: همهٔ دوره‌های تیک‌خوردهٔ همان راننده. کلیک روی
                نام → پروفایل کامل در دیالوگ.
            </p>
            {rosterLoading ? (
                <div className="text-xs text-slate-500 py-4 text-center">در حال بارگذاری رانندگان…</div>
            ) : (
                <DriverPerfTable
                    rows={filteredRoster}
                    showDriver
                    showPeriod={searching || selectedIds.length !== 1}
                    bandCounts={rosterBandCounts}
                    sortKey={rosterSortKey}
                    sortAsc={rosterSortAsc}
                    onSort={(key) => {
                        if (rosterSortKey === key) setRosterSortAsc((v) => !v);
                        else {
                            setRosterSortKey(key);
                            setRosterSortAsc(key === 'driverName' || key === 'employeeId');
                        }
                    }}
                    onOpen={(row) => {
                        const emp = row.employeeId || '';
                        if (emp) openPeriodDialog(emp, row);
                    }}
                    onTravel={(row) => {
                        const name = row.driverName || row.employeeId || '';
                        setTravelDialog({
                            title: `هزینه سفر ${row.periodName} — ${name}`,
                            breakdown: row.travelBreakdown,
                        });
                    }}
                    onCostShare={(row) => {
                        const name = row.driverName || row.employeeId || '';
                        setCostShareDialog({
                            title: `ترکیب هزینه‌ها — ${row.periodName} — ${name}`,
                            source: row,
                        });
                    }}
                    onBolIncome={(row) => {
                        const emp = row.employeeId || '';
                        if (emp) openBolIncomeDialog(emp, row, row.driverName);
                    }}
                    onOpenProfile={(row) => {
                        const emp = row.employeeId || '';
                        if (!emp) return;
                        setMode('one');
                        loadProfileFor(emp);
                    }}
                />
            )}
        </div>
    );

    return (
        <div className="space-y-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-bold text-slate-800">عملکرد ترابری سنگین</h2>
                <p className="text-xs text-slate-500">فقط دورهٔ بستهٔ بایگانی پورسانت — اعلام‌بار زنده دخالت ندارد</p>
            </div>
            <RankLegend />

            <div className="border rounded-lg p-3 bg-slate-50">
                <div className="flex flex-wrap gap-2 items-center">
                    <div className="relative">
                        <button
                            type="button"
                            className="px-3 py-1.5 text-xs bg-white border rounded min-w-[12rem] text-right"
                            onClick={() => setPeriodMenuOpen((v) => !v)}
                        >
                            {allPeriodsSelected
                                ? `همه دوره‌ها (${fa(periods.length)})`
                                : `${fa(selectedIds.length)} دوره انتخاب‌شده`}{' '}
                            ▾
                        </button>
                        {periodMenuOpen && (
                            <div className="absolute right-0 mt-1 z-30 w-80 max-h-72 overflow-auto bg-white border shadow-lg rounded p-2 space-y-1">
                                <label className="flex items-center gap-2 text-xs font-medium border-b pb-1">
                                    <input
                                        type="checkbox"
                                        checked={allPeriodsSelected}
                                        onChange={() => (allPeriodsSelected ? setSelectedIds([]) : selectAll())}
                                    />
                                    انتخاب همه
                                </label>
                                {periods.map((p) => (
                                    <label key={p.id} className="flex items-center gap-2 text-xs py-0.5">
                                        <input
                                            type="checkbox"
                                            checked={selectedIds.includes(p.id)}
                                            onChange={() => togglePeriod(p.id)}
                                        />
                                        {p.periodName}
                                    </label>
                                ))}
                            </div>
                        )}
                    </div>
                    <button type="button" onClick={selectDefault12} className="px-2 py-1 text-xs bg-white border rounded">
                        ۱۲ دورهٔ آخر
                    </button>
                    <button type="button" onClick={selectAll} className="px-2 py-1 text-xs bg-white border rounded">
                        همه
                    </button>
                    {!getDashboardShareKey() && (
                    <button
                        type="button"
                        className="px-2 py-1 text-xs bg-amber-600 text-white rounded"
                        onClick={async () => {
                            setSyncMsg('در حال همگام‌سازی ناوگان...');
                            try {
                                const res = await fetch(getApiUrl('heavy-performance/sync-fms'), {
                                    method: 'POST',
                                    headers: authHeaders(),
                                    body: JSON.stringify({ periodIds: selectedIds }),
                                });
                                const data = await res.json().catch(() => ({}));
                                if (res.status === 403) {
                                    setSyncMsg('همگام‌سازی فقط برای ادمین است.');
                                    return;
                                }
                                if (!res.ok) {
                                    setSyncMsg(data.message || 'همگام‌سازی ناموفق');
                                    return;
                                }
                                const parts = (data.stats?.results || []).map(
                                    (r: {
                                        periodName?: string;
                                        costs?: number;
                                        incidents?: number;
                                        calls?: number;
                                        skipped?: string;
                                        error?: string;
                                        incomplete?: boolean;
                                    }) => {
                                        const name = r.periodName || '';
                                        if (r.skipped === 'already') return `${name}: کامل بود`;
                                        if (r.skipped === 'quota') return `${name}: سقف فراخوان`;
                                        if (r.error) return `${name}: ${r.error}`;
                                        if (r.incomplete) {
                                            return `${name}: ناقص — تعمیر ${fa(r.costs)} · حادثه ${fa(r.incidents)} · ادامه در همگام‌سازی بعد`;
                                        }
                                        return `${name}: کامل — تعمیر ${fa(r.costs)} · حادثه ${fa(r.incidents)} · فراخوان ${fa(r.calls)}`;
                                    }
                                );
                                setSyncMsg(
                                    parts.length
                                        ? `${data.message || 'انجام شد'} — ${parts.join(' | ')}`
                                        : data.message || 'انجام شد'
                                );
                                await loadFleet();
                                await loadRoster();
                                if (profileOpen && employeeId.trim()) await loadProfile();
                            } catch {
                                setSyncMsg('ارتباط با سرور برای FMS برقرار نشد.');
                            }
                        }}
                    >
                        همگام‌سازی تعمیرات و حوادث
                    </button>
                    )}
                    <span className="text-xs text-slate-500 self-center">
                        داده از {fa(selectedIds.length)} دورهٔ تیک‌خورده
                    </span>
                </div>
                {syncMsg && <div className="text-xs text-amber-800 mt-1">{syncMsg}</div>}
            </div>

            {error && <div className="text-rose-700 bg-rose-50 border border-rose-200 rounded px-3 py-2">{error}</div>}

            {fleet?.views && (
                <FleetBoard
                    views={fleet.views}
                    active={fleetView}
                    onActive={setFleetView}
                    zoomed={fleetZoom}
                    onZoom={setFleetZoom}
                    middle={driversTable}
                    onTravel={(row, label) =>
                        setTravelDialog({
                            title: `هزینه سفر ${row.periodName} — ${label}`,
                            breakdown: row.travelBreakdown,
                        })
                    }
                    onCostShare={(row, label) =>
                        setCostShareDialog({
                            title: `ترکیب هزینه‌ها — ${row.periodName} (${label})`,
                            source: row,
                        })
                    }
                />
            )}
            {!fleet?.views && driversTable}

            {profileOpen && loading && !profile && (
                <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-lg px-6 py-4 text-sm">در حال بارگذاری پروفایل…</div>
                </div>
            )}

            {profileOpen && profile && last && (
                <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-0.5" onClick={() => setProfileOpen(false)}>
                    <div
                        className="bg-white rounded-xl w-[calc(100vw-8px)] max-w-none max-h-[98vh] overflow-y-auto overflow-x-hidden p-2 space-y-3"
                        onClick={(e) => e.stopPropagation()}
                    >
                    <div className="flex justify-between items-center border-b border-indigo-200 pb-2">
                        <div className="text-sm font-bold text-indigo-900">پروفایل راننده</div>
                        <button type="button" className="text-sm" onClick={() => setProfileOpen(false)}>
                            بستن
                        </button>
                    </div>
                    <div className="bg-indigo-50/40 rounded-lg p-3 border border-indigo-100">
                    <div className="bg-white rounded-lg p-3 border border-indigo-100">
                    <div className="flex justify-between gap-2 mb-2">
                        <div>
                            <div className="font-bold">{profile.driverName}</div>
                            <div className="text-xs text-slate-500">کد پرسنلی {profile.employeeId}</div>
                        </div>
                        <span className={`px-2 py-1 rounded text-xs ${bandClass(last.band)}`}>
                            دورهٔ آخر: {last.periodName} — {last.band || 'بدون رتبه'}
                        </span>
                    </div>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">
                        <Stat label="تور دورهٔ آخر" value={`${fa(last.tourCount)} (${fa(last.tourCountPercentOfRange)}٪ از بازه)`} />
                        <Stat label="پیمایش" value={`${fa(last.kilometers)} (${fa(last.kmPercentOfRange)}٪)`} />
                        <Stat
                            label="برگشتی"
                            value={`${fa(last.returnTourCount)} (${fa(last.returnTourPercent)}٪)`}
                        />
                        <Stat
                            label="کمکی"
                            value={`${fa(last.helperTourCount)} (${fa(last.helperTourPercent)}٪) / ${fa(last.helperKilometers)} کمکی‌کیلومتر`}
                        />
                    </div>
                    <div className="mt-2 text-xs">
                        از {fa(profile.totals.periods)} دورهٔ رتبه‌دار:{' '}
                        <b className="text-emerald-700">{fa(profile.bandCounts['عالی'] || 0)} عالی</b>
                        {' · '}
                        {fa(profile.bandCounts['خوب'] || 0)} خوب
                        {' · '}
                        {fa(profile.bandCounts['متوسط'] || 0)} متوسط
                        {' · '}
                        <b className="text-rose-700">{fa(profile.bandCounts['ضعیف'] || 0)} ضعیف</b>
                        {' · '}
                        سرعت غیرمجاز {fa(profile.totals.overspeed)} · خروج از مسیر {fa(profile.totals.offroute)}
                        {' · '}
                        خواب تعمیر {fa(profile.downtimeDays)} روز
                    </div>
                    {profile.incidentsSinceBaseline && (
                        <div className="mt-2 text-xs border rounded p-2 bg-rose-50/60">
                            از دورهٔ مبنای {profile.incidentsSinceBaseline.baselinePeriodName || 'انتخاب‌شده'} به بعد:{' '}
                            {profile.incidentsSinceBaseline.hasIncident ? (
                                <b className="text-rose-800">
                                    {fa(profile.incidentsSinceBaseline.count)} حادثه ثبت شده
                                </b>
                            ) : (
                                <b className="text-emerald-800">حادثه‌ای ثبت نشده</b>
                            )}
                            {(profile.incidents || []).length > 0 && (
                                <div className="mt-1">در دوره‌های تیک‌خورده: {fa(profile.incidents.length)} مورد</div>
                            )}
                        </div>
                    )}
                    {(profile.incidentsSinceBaseline?.items || []).length > 0 && (
                        <div className="mt-2 overflow-x-hidden">
                            <table className={`w-full text-[11px] text-center table-fixed ${CLIP_TABLE}`}>
                                <thead>
                                    <tr className="bg-rose-100">
                                        <th className="p-1 border">زمان</th>
                                        <th className="p-1 border">دوره</th>
                                        <th className="p-1 border">پلاک</th>
                                        <th className="p-1 border">محل</th>
                                        <th className="p-1 border">وضعیت خسارت</th>
                                        <th className="p-1 border">وضعیت حادثه</th>
                                        <th className="p-1 border">راننده FMS</th>
                                        <th className="p-1 border">کد پرسنلی</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {profile.incidentsSinceBaseline.items.map((i, idx) => (
                                        <tr key={idx}>
                                            <td className="p-1 border">{String(i.incident_time || '')}</td>
                                            <td className="p-1 border">{String(i.period_name || '')}</td>
                                            <td className="p-1 border font-mono">{String(i.plate || '')}</td>
                                            <td className="p-1 border">
                                                {String(i.province_name || '')} {String(i.city_name || '')}
                                            </td>
                                            <td className="p-1 border">{String(i.damage_status_title || '')}</td>
                                            <td className="p-1 border">{String(i.incident_status_title || '')}</td>
                                            <td className="p-1 border">{String(i.driver_full_name || '')}</td>
                                            <td className="p-1 border">{String(i.driver_personnel_code || '')}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                    </div>
                    <DriverPerfTable
                        rows={profile.rows}
                        showDriver={false}
                        showPeriod
                        fitWidth
                        bandCounts={profile.bandCounts}
                        onOpen={(row) => openPeriodDialog(profile.employeeId, row)}
                        onTravel={(row) =>
                            setTravelDialog({
                                title: `هزینه سفر ${row.periodName} — ${profile.driverName}`,
                                breakdown: row.travelBreakdown,
                            })
                        }
                        onCostShare={(row) =>
                            setCostShareDialog({
                                title: `ترکیب هزینه‌ها — ${row.periodName} — ${profile.driverName}`,
                                source: row,
                            })
                        }
                        onBolIncome={(row) => openBolIncomeDialog(profile.employeeId, row, profile.driverName)}
                        onSummary={() =>
                            profile.lastPeriod && openPeriodDialog(profile.employeeId, profile.lastPeriod)
                        }
                    />
                    {(profile.plates.length > 0 || (profile.vehicleCosts || []).length > 0) && (
                        <RepairCostTable
                            employeeId={profile.employeeId}
                            plates={profile.plates}
                            costs={profile.vehicleCosts || []}
                            resources={profile.vehicleResources || {}}
                        />
                    )}
                    </div>
                    </div>
                </div>
            )}

            {compare && (
                <div className="overflow-auto border rounded-lg">
                    <table className="w-full text-xs text-center">
                        <thead>
                            <tr className="bg-slate-100">
                                <th className="p-1 border">دوره</th>
                                <th className="p-1 border" colSpan={4}>
                                    {compare.left.driverName} ({compare.left.employeeId})
                                </th>
                                <th className="p-1 border" colSpan={4}>
                                    {compare.right.driverName} ({compare.right.employeeId})
                                </th>
                            </tr>
                            <tr className="bg-slate-50">
                                <th className="p-1 border" />
                                <th className="p-1 border">تور</th>
                                <th className="p-1 border">پیمایش</th>
                                <th className="p-1 border">جایگاه</th>
                                <th className="p-1 border">ضعیف؟</th>
                                <th className="p-1 border">تور</th>
                                <th className="p-1 border">پیمایش</th>
                                <th className="p-1 border">جایگاه</th>
                                <th className="p-1 border">ضعیف؟</th>
                            </tr>
                        </thead>
                        <tbody>
                            {(compare.left.rows.length >= compare.right.rows.length
                                ? compare.left.rows
                                : compare.right.rows
                            ).map((_, idx) => {
                                const L = compare.left.rows[idx];
                                const R = compare.right.rows[idx];
                                return (
                                    <tr key={idx} className={L?.band === 'ضعیف' || R?.band === 'ضعیف' ? 'bg-rose-50' : ''}>
                                        <td className="p-1 border">{L?.periodName || R?.periodName}</td>
                                        <td className="p-1 border">{L ? fa(L.tourCount) : '—'}</td>
                                        <td className="p-1 border">{L ? fa(L.kilometers) : '—'}</td>
                                        <td className={`p-1 border ${bandClass(L?.band || null)}`}>{L?.band || '—'}</td>
                                        <td className="p-1 border">{L?.band === 'ضعیف' ? 'بله' : ''}</td>
                                        <td className="p-1 border">{R ? fa(R.tourCount) : '—'}</td>
                                        <td className="p-1 border">{R ? fa(R.kilometers) : '—'}</td>
                                        <td className={`p-1 border ${bandClass(R?.band || null)}`}>{R?.band || '—'}</td>
                                        <td className="p-1 border">{R?.band === 'ضعیف' ? 'بله' : ''}</td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                    <div className="p-2 text-xs">
                        ضعیف {compare.left.driverName}: {fa(compare.left.bandCounts['ضعیف'] || 0)} ·{' '}
                        {compare.right.driverName}: {fa(compare.right.bandCounts['ضعیف'] || 0)}
                    </div>
                </div>
            )}

            {travelDialog && (
                <TravelCostDialog
                    title={travelDialog.title}
                    breakdown={travelDialog.breakdown}
                    onClose={() => setTravelDialog(null)}
                />
            )}

            {costShareDialog && (
                <CostShareDialog
                    title={costShareDialog.title}
                    source={costShareDialog.source}
                    onClose={() => setCostShareDialog(null)}
                />
            )}

            {bolIncomeDialog && (
                <BolIncomeDialog {...bolIncomeDialog} onClose={() => setBolIncomeDialog(null)} />
            )}

            {dialog && (
                <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => setDialog(null)}>
                    <div
                        className="bg-white rounded-lg max-w-4xl w-full max-h-[85vh] overflow-auto p-4"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="flex justify-between mb-2">
                            <h3 className="font-bold">{dialog.title}</h3>
                            <button type="button" onClick={() => setDialog(null)} className="text-sm">
                                بستن
                            </button>
                        </div>
                        {dialog.row && (
                            <div className="text-xs mb-2 space-y-1">
                                <div>
                                    جایگاه: {dialog.row.band || '—'} · سرعت غیرمجاز {fa(dialog.row.eventOverspeedCount)} · خروج مسیر{' '}
                                    {fa(dialog.row.eventOffrouteCount)}
                                </div>
                                <div>
                                    جمع هزینه سفر این دوره (ریز تورها): {fa(dialog.paid)} ریال — همان بایگانی غذا/سوخت/عوارض/…
                                    بدون اکسل بارنامه (اکسل روی جمع ستون دوره اضافه می‌شود)
                                </div>
                            </div>
                        )}
                        <table className="w-full text-[11px] text-center">
                            <thead>
                                <tr className="bg-slate-100">
                                    <th className="p-1 border">نقش</th>
                                    <th className="p-1 border">بارنامه</th>
                                    <th className="p-1 border">مقصد</th>
                                    <th className="p-1 border">پلاک</th>
                                    <th className="p-1 border">کیلومتر</th>
                                    <th className="p-1 border">برگشتی</th>
                                    <th className="p-1 border">هزینه سفر</th>
                                    <th className="p-1 border">سرعت</th>
                                    <th className="p-1 border">خروج مسیر</th>
                                </tr>
                            </thead>
                            <tbody>
                                {dialog.tours.map((t) => (
                                    <tr key={String(t.id)}>
                                        <td className="p-1 border">{t.role === 'helper' ? 'کمکی' : 'اصلی'}</td>
                                        <td className="p-1 border">{String(t.bill_of_lading_date || '')}</td>
                                        <td className="p-1 border text-right">{String(t.destinations || '')}</td>
                                        <td className="p-1 border font-mono">{String(t.vehicle_plate || '')}</td>
                                        <td className="p-1 border">{fa(Number(t.kilometers || 0))}</td>
                                        <td className="p-1 border">{t.has_return ? 'بله' : ''}</td>
                                        <td className="p-1 border">
                                            {t.role === 'helper'
                                                ? '—'
                                                : fa(Number(t.travelCostRial ?? t.paid_to_driver_rial ?? 0))}
                                        </td>
                                        <td className="p-1 border">{fa(Number(t.event_overspeed_count || 0))}</td>
                                        <td className="p-1 border">{fa(Number(t.event_offroute_count || 0))}</td>
                                    </tr>
                                ))}
                            </tbody>
                            <tfoot>
                                <tr className="bg-slate-100 font-semibold">
                                    <td className="p-1 border text-right" colSpan={6}>
                                        جمع هزینه سفر (تورهای اصلی)
                                    </td>
                                    <td className="p-1 border">{fa(dialog.paid)}</td>
                                    <td className="p-1 border" colSpan={2} />
                                </tr>
                            </tfoot>
                        </table>
                    </div>
                </div>
            )}
        </div>
    );
};

const VIEW_META: { key: 'all' | 'trailer' | 'ten'; label: string; head: string; body: string; edge: string }[] = [
    { key: 'all', label: 'کل', head: 'bg-slate-700 text-white', body: 'bg-slate-50', edge: 'border-l-4 border-l-slate-600' },
    { key: 'trailer', label: 'تریلی', head: 'bg-sky-800 text-white', body: 'bg-sky-50', edge: 'border-l-4 border-l-sky-600' },
    { key: 'ten', label: 'ده چرخ', head: 'bg-amber-800 text-white', body: 'bg-amber-50', edge: 'border-l-4 border-l-amber-600' },
];

const FLEET_PAIR_META = VIEW_META.filter((v) => v.key === 'trailer' || v.key === 'ten');
const FLEET_GROUP_COLS = 15;

function CostDetailButtons({
    onTravel,
    onCostShare,
}: {
    onTravel: () => void;
    onCostShare: () => void;
}) {
    const btn = 'px-1.5 py-0.5 text-[10px] border rounded bg-white whitespace-nowrap';
    return (
        <div className="flex flex-wrap gap-0.5 justify-center" onClick={(e) => e.stopPropagation()}>
            <button type="button" className={btn} onClick={onTravel}>
                سفر
            </button>
            <button type="button" className={`${btn} bg-indigo-50 border-indigo-200`} onClick={onCostShare}>
                کل هزینه
            </button>
        </div>
    );
}

function CostShareDialog({
    title,
    source,
    onClose,
}: {
    title: string;
    source: CostShareSource;
    onClose: () => void;
}) {
    const { slices, total, travel, repair, payroll } = buildCostShareSlices(source);
    const pct = (v: number) => (total > 0 ? Math.round((v / total) * 1000) / 10 : 0);

    return (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={onClose}>
            <div
                className="bg-white rounded-lg max-w-lg w-full max-h-[90vh] overflow-auto p-4"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="flex justify-between mb-2">
                    <h3 className="font-bold text-sm">{title}</h3>
                    <button type="button" onClick={onClose} className="text-sm">
                        بستن
                    </button>
                </div>
                <p className="text-[11px] text-slate-500 mb-3">
                    سهم هر بخش از جمع «سفر + تعمیر (قطعه و اجرت) + ناخالص پرداختی شرکت». پورسانت/فیش جدا از بایگانی سفر
                    نیست و در حقوق لحاظ شده است.
                </p>
                {total <= 0 ? (
                    <p className="text-sm text-slate-600 text-center py-6">برای این ردیف مبلغی برای نمایش نیست.</p>
                ) : (
                    <>
                        <div className="h-56 w-full min-w-0" dir="ltr">
                            <ResponsiveContainer width="100%" height={224}>
                                <PieChart>
                                    <Pie
                                        data={slices}
                                        dataKey="value"
                                        nameKey="name"
                                        cx="50%"
                                        cy="50%"
                                        outerRadius={82}
                                        labelLine={false}
                                        label={({ percent }) =>
                                            percent && percent > 0.04
                                                ? `${Math.round(percent * 1000) / 10}٪`
                                                : ''
                                        }
                                    >
                                        {slices.map((s) => (
                                            <Cell key={s.key} fill={s.color} />
                                        ))}
                                    </Pie>
                                    <Tooltip
                                        formatter={(value: number) => `${fa(value)} ریال`}
                                        contentStyle={{ fontSize: 12, direction: 'rtl', textAlign: 'right' }}
                                    />
                                    <Legend wrapperStyle={{ fontSize: 11, direction: 'rtl' }} />
                                </PieChart>
                            </ResponsiveContainer>
                        </div>
                        <table className="w-full text-xs text-center mt-2">
                            <thead>
                                <tr className="bg-slate-100">
                                    <th className="p-1 border text-right">شرح</th>
                                    <th className="p-1 border">مبلغ (ریال)</th>
                                    <th className="p-1 border">سهم</th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr>
                                    <td className="p-1 border text-right">هزینه سفر</td>
                                    <td className="p-1 border">{fa(travel)}</td>
                                    <td className="p-1 border">{fa(pct(travel))}٪</td>
                                </tr>
                                <tr>
                                    <td className="p-1 border text-right">تعمیر (قطعه + اجرت)</td>
                                    <td className="p-1 border">{fa(repair)}</td>
                                    <td className="p-1 border">{fa(pct(repair))}٪</td>
                                </tr>
                                <tr>
                                    <td className="p-1 border text-right">ناخالص پرداختی شرکت</td>
                                    <td className="p-1 border">{fa(payroll)}</td>
                                    <td className="p-1 border">{fa(pct(payroll))}٪</td>
                                </tr>
                            </tbody>
                            <tfoot>
                                <tr className="bg-slate-200 font-bold">
                                    <td className="p-1 border text-right">جمع کل</td>
                                    <td className="p-1 border">{fa(total)}</td>
                                    <td className="p-1 border">۱۰۰٪</td>
                                </tr>
                            </tfoot>
                        </table>
                    </>
                )}
            </div>
        </div>
    );
}

function BolIncomeDialog({
    title,
    lines,
    totalIncome,
    onClose,
}: {
    title: string;
    lines: {
        bolNumber: string;
        driverName?: string;
        bolDate: string;
        originCity: string;
        destCity: string;
        baseFreightRial: number;
        totalCostsRial: number;
        incomeFromRentRial: number;
        viaTourBol?: boolean;
    }[];
    totalIncome: number;
    onClose: () => void;
}) {
    return (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={onClose}>
            <div
                className="bg-white rounded-lg max-w-3xl w-full max-h-[90vh] overflow-auto p-4"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="flex justify-between mb-2">
                    <h3 className="font-bold text-sm">{title}</h3>
                    <button type="button" onClick={onClose} className="text-sm">
                        بستن
                    </button>
                </div>
                <p className="text-[11px] text-slate-500 mb-2">
                    تطبیق با شماره بارنامه تور + بارهای همان نام راننده در بازهٔ دوره (مثلاً برگشتی بدون شماره در تور).
                </p>
                {!lines.length ? (
                    <p className="text-sm text-center py-6 text-slate-600">ردیفی برای نمایش نیست.</p>
                ) : (
                    <table className="w-full text-xs text-center">
                        <thead>
                            <tr className="bg-slate-100">
                                <th className="p-1 border">شماره بارنامه</th>
                                <th className="p-1 border">نام راننده (اکسل)</th>
                                <th className="p-1 border">تاریخ</th>
                                <th className="p-1 border">مسیر</th>
                                <th className="p-1 border">کرایه پایه</th>
                                <th className="p-1 border">جمع هزینه‌ها</th>
                                <th className="p-1 border">کرایه پایه + جمع هزینه</th>
                                <th className="p-1 border">منبع</th>
                            </tr>
                        </thead>
                        <tbody>
                            {lines.map((l, idx) => (
                                <tr key={`${l.bolNumber}-${idx}`}>
                                    <td className="p-1 border font-mono">{l.bolNumber}</td>
                                    <td className="p-1 border text-right">{l.driverName || '—'}</td>
                                    <td className="p-1 border">{l.bolDate || '—'}</td>
                                    <td className="p-1 border text-right">
                                        {l.originCity || '—'} ← {l.destCity || '—'}
                                    </td>
                                    <td className="p-1 border">{fa(l.baseFreightRial)}</td>
                                    <td className="p-1 border">{fa(l.totalCostsRial)}</td>
                                    <td className="p-1 border font-semibold">{fa(l.incomeFromRentRial)}</td>
                                    <td className="p-1 border text-[10px]">
                                        {l.viaTourBol === false ? 'نام راننده' : 'بارنامه تور'}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                        <tfoot>
                            <tr className="bg-slate-200 font-bold">
                                <td className="p-1 border" colSpan={7}>
                                    جمع درآمد از کرایه
                                </td>
                                <td className="p-1 border">{fa(totalIncome)}</td>
                            </tr>
                        </tfoot>
                    </table>
                )}
            </div>
        </div>
    );
}

function TravelCostDialog({
    title,
    breakdown,
    onClose,
}: {
    title: string;
    breakdown?: TravelBreakdown;
    onClose: () => void;
}) {
    const b = breakdown;
    return (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={onClose}>
            <div
                className="bg-white rounded-lg max-w-md w-full max-h-[85vh] overflow-auto p-4"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="flex justify-between mb-2">
                    <h3 className="font-bold text-sm">{title}</h3>
                    <button type="button" onClick={onClose} className="text-sm">
                        بستن
                    </button>
                </div>
                <p className="text-[11px] text-slate-500 mb-2">
                    مالی جدا می‌پردازد: غذا، سوخت، عوارض، اجرت ثابت، اجرت کمکی و بقیهٔ سفر. پورسانت راننده اصلی با فیش
                    حقوقی است و اینجاست نیست.
                </p>
                <table className="w-full text-xs text-center">
                    <thead>
                        <tr className="bg-slate-100">
                            <th className="p-1 border">شرح</th>
                            <th className="p-1 border">مبلغ (ریال)</th>
                        </tr>
                    </thead>
                    <tbody>
                        {[...TRAVEL_LINES]
                            .sort((a, bLine) => (b?.[bLine.key] || 0) - (b?.[a.key] || 0))
                            .map((line) => {
                                const amt = b?.[line.key] || 0;
                                const pct =
                                    b && b.total > 0 ? Math.round((amt / b.total) * 1000) / 10 : 0;
                                return (
                                    <tr key={line.key}>
                                        <td className="p-1 border text-right">{line.label}</td>
                                        <td className="p-1 border">
                                            {fa(amt)}
                                            <span className="text-slate-500"> ({fa(pct)}٪)</span>
                                        </td>
                                    </tr>
                                );
                            })}
                    </tbody>
                    <tfoot>
                        <tr className="bg-slate-200 font-bold">
                            <td className="p-1 border">جمع سفر</td>
                            <td className="p-1 border">{fa(b?.total || 0)}</td>
                        </tr>
                    </tfoot>
                </table>
            </div>
        </div>
    );
}

function FleetSliceTable({
    rows,
    compact,
    onTravel,
    onCostShare,
}: {
    rows: FleetPeriodRow[];
    compact?: boolean;
    onTravel?: (row: FleetPeriodRow) => void;
    onCostShare?: (row: FleetPeriodRow) => void;
}) {
    const cell = compact ? 'p-0.5 border' : 'p-1.5 border';
    return (
        <div className="overflow-auto border rounded-lg">
            <table className={`w-full text-center ${compact ? 'text-[10px]' : 'text-xs'}`}>
                <thead>
                    <tr className="bg-slate-100">
                        <th className={cell}>دوره</th>
                        <th className={cell}>راننده</th>
                        <th className={cell}>تور</th>
                        <th className={cell}>برگشتی</th>
                        <th className={cell}>پیمایش</th>
                        <th className={cell}>پیمایش/سفر</th>
                        <th className={cell}>۲۵٪ پایین</th>
                        <th className={cell}>میانه</th>
                        <th className={cell}>۲۵٪ بالا</th>
                        <th className={cell}>پذیرش</th>
                        <th className={cell}>قطعه</th>
                        <th className={cell}>اجرت</th>
                        <th className={cell}>سفر</th>
                        <th className={cell} title="جمع حقوق و مزایا + ۲۳٪ بیمه کارفرما (رانندگان بایگانی با تطبیق کد پرسنلی)">
                            ناخالص پرداختی شرکت
                        </th>
                        <th className={cell}>جمع هزینه</th>
                        <th className={cell} title="جمع هزینه‌ها + کرایه پایه (اکسل بارنامه، فیلتر تاریخ دوره)">
                            درآمد از کرایه
                        </th>
                        <th
                            className={cell}
                            title="درآمد کرایه − (قطعه + اجرت + سفر + ناخالص حقوق)"
                        >
                            خالص کارکرد
                        </th>
                        <th className={cell}>جزئیات</th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map((r) => (
                        <tr key={r.periodId}>
                            <td className={cell}>{r.periodName}</td>
                            <td className={cell}>{fa(r.driverCount)}</td>
                            <td className={cell}>{fa(r.tours)}</td>
                            <td className={cell}>
                                {fa(r.returnTours)} ({fa(r.returnPercent)}٪)
                            </td>
                            <td className={cell}>{fa(r.kilometers)}</td>
                            <td className={cell}>{fa(r.kmPerTour)}</td>
                            <td className={cell}>{fa(r.kmQ1)}</td>
                            <td className={cell}>{fa(r.kmMedian)}</td>
                            <td className={`${cell} bg-emerald-50 font-semibold`}>{fa(r.kmQ3)}</td>
                            <td className={cell}>{fa(r.fmsAdmissionCount || 0)}</td>
                            <td className={cell}>{fa(r.fmsPartsCost || 0)}</td>
                            <td className={cell}>{fa(r.fmsLaborCost || 0)}</td>
                            <td className={cell}>{fa(r.missionCost || 0)}</td>
                            <td className={cell}>{fa(r.companyGrossPayRial || 0)}</td>
                            <td className={`${cell} font-semibold`}>{fa(r.fleetTotalCost || 0)}</td>
                            <td className={cell}>{fa(r.incomeFromRentRial || 0)}</td>
                            <td className={cell}>{r.netPerformanceRial == null ? '—' : fa(r.netPerformanceRial)}</td>
                            <td className={cell}>
                                <CostDetailButtons
                                    onTravel={() => onTravel?.(r)}
                                    onCostShare={() => onCostShare?.(r)}
                                />
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

function FleetSliceChart({ rows }: { rows: FleetPeriodRow[] }) {
    const data = [...rows].reverse().map((r) => ({
        name: r.periodName,
        km: r.kilometers,
        tours: r.tours,
        kmPerTour: r.kmPerTour,
        q3: r.kmQ3,
        median: r.kmMedian,
    }));
    return (
        <div className="h-56 min-h-[224px] w-full min-w-0" dir="ltr">
            <ResponsiveContainer width="100%" height={224}>
                <ComposedChart data={data} margin={{ top: 8, right: 8, left: 8, bottom: 8 }}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                    <YAxis yAxisId="km" tick={{ fontSize: 10 }} />
                    <YAxis yAxisId="tour" orientation="right" tick={{ fontSize: 10 }} />
                    <Tooltip />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Bar yAxisId="km" dataKey="km" name="پیمایش" fill="#7dd3fc" />
                    <Line yAxisId="tour" type="monotone" dataKey="tours" name="تور" stroke="#0369a1" strokeWidth={2} />
                    <Line yAxisId="km" type="monotone" dataKey="q3" name="آستانه ۲۵٪ بالا" stroke="#059669" strokeDasharray="4 3" />
                    <Line yAxisId="km" type="monotone" dataKey="median" name="میانه راننده" stroke="#d97706" strokeDasharray="3 3" />
                </ComposedChart>
            </ResponsiveContainer>
        </div>
    );
}

function FleetBoard({
    views,
    active,
    onActive,
    zoomed,
    onZoom,
    middle,
    onTravel,
    onCostShare,
}: {
    views: FleetViews;
    active: 'all' | 'trailer' | 'ten';
    onActive: (k: 'all' | 'trailer' | 'ten') => void;
    zoomed: boolean;
    onZoom: (v: boolean) => void;
    middle?: React.ReactNode;
    onTravel: (row: FleetPeriodRow, label: string) => void;
    onCostShare: (row: FleetPeriodRow, label: string) => void;
}) {
    const rows = views[active] || [];
    const panel = (
        <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex gap-1">
                    {VIEW_META.map((v) => (
                        <button
                            key={v.key}
                            type="button"
                            onClick={() => onActive(v.key)}
                            className={`px-3 py-1 text-xs rounded border ${
                                active === v.key ? 'bg-sky-600 text-white border-sky-600' : 'bg-white'
                            }`}
                        >
                            {v.label}
                        </button>
                    ))}
                </div>
                <button type="button" className="text-xs border rounded px-2 py-1 bg-white" onClick={() => onZoom(!zoomed)}>
                    {zoomed ? 'بستن بزرگنمایی' : 'بزرگنمایی جدول + نمودار'}
                </button>
            </div>
            <p className="text-[11px] text-slate-500">
                ستون «۲۵٪ بالا» آستانهٔ چارک سوم پیمایش است. پذیرش/قطعه/اجرت از تعمیرگاه ناوگان است (شامل تریلر). ستون سفر =
                ستون سفر شامل هزینهٔ تجمیعی «جمع هزینه‌ها» اکسل بارنامه (بر اساس تاریخ دوره) است. «درآمد از کرایه» =
                جمع هزینه‌ها + کرایه پایه همان دوره در اکسل. «جمع هزینه» = سفر + قطعه + اجرت + ناخالص حقوق.
            </p>
            <FleetSliceTable
                rows={rows}
                compact={zoomed}
                onTravel={(row) => onTravel(row, VIEW_META.find((v) => v.key === active)?.label || '')}
                onCostShare={(row) => onCostShare(row, VIEW_META.find((v) => v.key === active)?.label || '')}
            />
            <FleetSliceChart rows={rows} />
        </div>
    );

    return (
        <div className="border-2 border-slate-300 rounded-xl p-3 bg-white space-y-4">
            {panel}
            {middle}
            <div>
                <div className="text-xs font-semibold mb-1">تریلی و ده‌چرخ کنار هم (جدول بالا «کل» را دارد)</div>
                <div className="overflow-auto border-2 border-slate-300 rounded-lg">
                    <table className="w-full text-[10px] text-center border-separate border-spacing-0">
                        <thead>
                            <tr>
                                <th className="p-1 border bg-white sticky right-0 z-10" rowSpan={2}>
                                    دوره
                                </th>
                                {FLEET_PAIR_META.map((v) => (
                                    <th key={v.key} className={`p-1.5 border ${v.head} ${v.edge}`} colSpan={FLEET_GROUP_COLS}>
                                        {v.label}
                                    </th>
                                ))}
                            </tr>
                            <tr>
                                {FLEET_PAIR_META.map((v) => (
                                    <React.Fragment key={v.key}>
                                        <th className={`p-1 border ${v.body} ${v.edge}`}>راننده</th>
                                        <th className={`p-1 border ${v.body}`}>تور</th>
                                        <th className={`p-1 border ${v.body}`}>برگشتی</th>
                                        <th className={`p-1 border ${v.body}`}>پیمایش</th>
                                        <th className={`p-1 border ${v.body}`}>پیمایش/سفر</th>
                                        <th className={`p-1 border ${v.body}`}>۲۵٪ پایین</th>
                                        <th className={`p-1 border ${v.body}`}>میانه</th>
                                        <th className={`p-1 border ${v.body} bg-emerald-100`}>۲۵٪ بالا</th>
                                        <th className={`p-1 border ${v.body}`}>پذیرش</th>
                                        <th className={`p-1 border ${v.body}`}>قطعه</th>
                                        <th className={`p-1 border ${v.body}`}>اجرت</th>
                                        <th className={`p-1 border ${v.body}`}>سفر</th>
                                        <th className={`p-1 border ${v.body}`} title="جمع حقوق + بیمه کارفرما">
                                            ناخالص حقوق
                                        </th>
                                        <th className={`p-1 border ${v.body} font-semibold`}>جمع هزینه</th>
                                        <th className={`p-1 border ${v.body}`}>جزئیات</th>
                                    </React.Fragment>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {(views.trailer || []).map((trailRow) => {
                                const byKey = {
                                    trailer: trailRow,
                                    ten: views.ten.find((x) => x.periodId === trailRow.periodId),
                                };
                                return (
                                    <tr key={trailRow.periodId}>
                                        <td className="p-1 border bg-white font-medium sticky right-0">{trailRow.periodName}</td>
                                        {FLEET_PAIR_META.map((v) => {
                                            const r = byKey[v.key as 'trailer' | 'ten'];
                                            const td = `p-1 border ${v.body}`;
                                            return (
                                                <React.Fragment key={v.key}>
                                                    <td className={`${td} ${v.edge}`}>{fa(r?.driverCount)}</td>
                                                    <td className={td}>{fa(r?.tours)}</td>
                                                    <td className={td}>
                                                        {fa(r?.returnTours)} ({fa(r?.returnPercent)}٪)
                                                    </td>
                                                    <td className={td}>{fa(r?.kilometers)}</td>
                                                    <td className={`${td} font-semibold`}>{fa(r?.kmPerTour)}</td>
                                                    <td className={td}>{fa(r?.kmQ1)}</td>
                                                    <td className={td}>{fa(r?.kmMedian)}</td>
                                                    <td className={`${td} bg-emerald-50 font-semibold`}>{fa(r?.kmQ3)}</td>
                                                    <td className={td}>{fa(r?.fmsAdmissionCount || 0)}</td>
                                                    <td className={td}>{fa(r?.fmsPartsCost || 0)}</td>
                                                    <td className={td}>{fa(r?.fmsLaborCost || 0)}</td>
                                                    <td className={td}>{fa(r?.missionCost || 0)}</td>
                                                    <td className={td}>{fa(r?.companyGrossPayRial || 0)}</td>
                                                    <td className={`${td} font-semibold`}>{fa(r?.fleetTotalCost || 0)}</td>
                                                    <td className={td}>
                                                        {r ? (
                                                            <CostDetailButtons
                                                                onTravel={() => onTravel(r, v.label)}
                                                                onCostShare={() => onCostShare(r, v.label)}
                                                            />
                                                        ) : (
                                                            '—'
                                                        )}
                                                    </td>
                                                </React.Fragment>
                                            );
                                        })}
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </div>
            {zoomed && (
                <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-3" onClick={() => onZoom(false)}>
                    <div
                        className="bg-white rounded-xl w-full max-w-6xl max-h-[92vh] overflow-auto p-4"
                        onClick={(e) => e.stopPropagation()}
                    >
                        {panel}
                    </div>
                </div>
            )}
        </div>
    );
}

function RepairCostTable({
    employeeId,
    plates,
    costs,
    resources,
}: {
    employeeId: string;
    plates: Profile['plates'];
    costs: Array<Record<string, unknown>>;
    resources: NonNullable<Profile['vehicleResources']>;
}) {
    const used = new Set<number>();
    const [page, setPage] = useState(0);
    const groups: Array<{
        key: string;
        periodName: string;
        vehicleCode: string;
        plate: string;
        kind: string;
        admissions: string;
        receivers: string;
        tourCount: number | null;
        kilometers: number | null;
        parts: number;
        labor: number;
        downtime: number;
        visits: number;
        ownMachine: boolean;
    }> = [];

    const metaFor = (digits: string, fallback?: Record<string, unknown>, plateRow?: Profile['plates'][number]) => {
        const res =
            plateDigitVariants(digits).reduce(
                (found, k) => found || resources[k],
                undefined as (typeof resources)[string] | undefined
            ) || {};
        const isReefer = Boolean(res.isReefer || fallback?.is_reefer || plateRow?.isReefer);
        const code = String(res.vehicleCode || fallback?.vehicle_code || plateRow?.vehicleCode || '').trim();
        const type = String(res.vehicleType || fallback?.vehicle_type || plateRow?.vehicleType || '').trim();
        return {
            vehicleCode: code,
            kind: isReefer ? 'یخچال' : type || '—',
            plate: displayPlate(res.plate || fallback?.plate || plateRow?.plate || ''),
        };
    };

    const summarizeCosts = (list: Record<string, unknown>[]) => {
        const sorted = [...list].sort((a, b) => admissionNo(a) - admissionNo(b));
        const ads = sorted
            .map((c) => String(c.repair_center_admission_id || '').trim())
            .filter(Boolean);
        const recs = [...new Set(sorted.map(receiverLabel).filter(Boolean))];
        return {
            admissions: ads.join('–'),
            receivers: recs.join('؛ '),
            parts: sorted.reduce((s, c) => s + money(c.parts_cost), 0),
            labor: sorted.reduce((s, c) => s + money(c.activities_cost), 0),
            downtime: sorted.reduce((s, c) => s + money(c.downtime_days), 0),
            visits: sorted.length,
            first: sorted[0],
        };
    };

    plates.forEach((p) => {
        const d = plateDigits(p.plate);
        const matches = costs
            .map((c, idx) => ({ c, idx }))
            .filter(({ c, idx }) => {
                const samePeriod = !c.period_id || String(c.period_id) === String(p.periodId);
                const ok =
                    samePeriod && platesMatch(c.plate, p.plate) && receiverIsDriver(c, employeeId);
                if (ok) used.add(idx);
                return ok;
            })
            .map(({ c }) => c);
        const sum = summarizeCosts(matches);
        const meta = metaFor(d, sum.first, p);
        groups.push({
            key: `${p.plate}-${p.periodId}`,
            periodName: String(sum.first?.period_name || p.periodName || ''),
            vehicleCode: meta.vehicleCode || '—',
            plate: meta.plate || displayPlate(p.plate),
            kind: meta.kind,
            admissions: sum.admissions,
            receivers: sum.receivers,
            tourCount: p.tourCount,
            kilometers: p.kilometers,
            parts: sum.parts,
            labor: sum.labor,
            downtime: sum.downtime,
            visits: sum.visits,
            ownMachine: matches.length > 0,
        });
    });

    const extraByPlate = new Map<string, Record<string, unknown>[]>();
    costs.forEach((c, idx) => {
        if (used.has(idx) || !receiverIsDriver(c, employeeId)) return;
        const d = `${String(c.period_id || '')}|${plateDigitVariants(c.plate)[0] || String(c.plate || idx)}`;
        const list = extraByPlate.get(d) || [];
        list.push(c);
        extraByPlate.set(d, list);
    });
    extraByPlate.forEach((list, d) => {
        const sum = summarizeCosts(list);
        const meta = metaFor(plateDigits(sum.first?.plate), sum.first);
        groups.push({
            key: `extra-${d}`,
            periodName: String(sum.first?.period_name || ''),
            vehicleCode: meta.vehicleCode || '—',
            plate: meta.plate || displayPlate(sum.first?.plate || ''),
            kind: meta.kind,
            admissions: sum.admissions,
            receivers: sum.receivers,
            tourCount: null,
            kilometers: null,
            parts: sum.parts,
            labor: sum.labor,
            downtime: sum.downtime,
            visits: sum.visits,
            ownMachine: list.some((c) => receiverIsDriver(c, employeeId)),
        });
    });

    return (
        <div className="border-2 border-amber-400 rounded-xl overflow-hidden mt-2">
            <div className="px-3 py-2 text-sm font-bold bg-amber-100 text-amber-950">
                جزئیات خودرو در همان دوره‌های جدول بالا
            </div>
            <p className="px-3 py-1 text-[11px] text-amber-900 bg-amber-50 border-b">
                هزینه فقط وقتی «ماشین خودش» است که تحویل‌گیرنده FMS همان راننده باشد. تور روی پلاک دیگری مالکیت تعمیرگاه نیست و به عملکرد وصل نمی‌شود.
            </p>
            <div className="overflow-x-hidden">
                <table className={`w-full text-[11px] text-center table-fixed ${CLIP_TABLE}`}>
                    <thead>
                        <tr className="bg-amber-50">
                            <th className="p-1 border">دوره</th>
                            <th className="p-1 border">انتساب</th>
                            <th className="p-1 border">کد خودرو</th>
                            <th className="p-1 border">پلاک</th>
                            <th className="p-1 border">نوع</th>
                            <th className="p-1 border">شماره‌های پذیرش</th>
                            <th className="p-1 border">تحویل‌گیرنده</th>
                            <th className="p-1 border">تور</th>
                            <th className="p-1 border">پیمایش</th>
                            <th className="p-1 border">قطعه</th>
                            <th className="p-1 border">اجرت</th>
                            <th className="p-1 border">جمع هزینه</th>
                            <th className="p-1 border">خواب (روز)</th>
                            <th className="p-1 border">تعداد مراجعه</th>
                        </tr>
                    </thead>
                    <tbody>
                        {(() => {
                            const pages = Math.max(1, Math.ceil(groups.length / PAGE_SIZE));
                            const safe = Math.min(page, pages - 1);
                            return groups.slice(safe * PAGE_SIZE, safe * PAGE_SIZE + PAGE_SIZE).map((g) => (
                            <tr
                                key={g.key}
                                className={
                                    !g.ownMachine
                                        ? 'bg-slate-100 text-slate-600'
                                        : g.kind === 'یخچال'
                                          ? 'bg-cyan-50'
                                          : g.visits === 0
                                            ? 'bg-slate-50 text-slate-500'
                                            : ''
                                }
                            >
                                <td className="p-1 border">{g.periodName || '—'}</td>
                                <td className="p-1 border">{g.ownMachine ? 'ماشین خودش' : 'خودروی دیگران'}</td>
                                <td className="p-1 border font-mono font-semibold">{g.vehicleCode}</td>
                                <td className="p-1 border font-mono">{g.plate}</td>
                                <td className="p-1 border">{g.kind}</td>
                                <td className="p-1 border font-mono">
                                    {g.visits ? g.admissions : 'بدون پذیرش'}
                                </td>
                                <td className="p-1 border">{g.visits ? g.receivers || '—' : '—'}</td>
                                <td className="p-1 border">
                                    {g.tourCount == null ? '—' : fa(g.tourCount)}
                                </td>
                                <td className="p-1 border">
                                    {g.kilometers == null ? '—' : fa(g.kilometers)}
                                </td>
                                <td className="p-1 border">{g.visits ? fa(g.parts) : '—'}</td>
                                <td className="p-1 border">{g.visits ? fa(g.labor) : '—'}</td>
                                <td className="p-1 border font-semibold">{g.visits ? fa(g.parts + g.labor) : '—'}</td>
                                <td className="p-1 border">{g.visits ? fa(Math.round(g.downtime * 100) / 100) : '—'}</td>
                                <td className="p-1 border">{g.visits ? fa(g.visits) : '۰'}</td>
                            </tr>
                            ));
                        })()}
                    </tbody>
                    <tfoot>
                        <tr className="bg-amber-200 font-bold">
                            <td className="p-1 border" colSpan={9}>
                                جمع ماشین خودش (می‌رود روی جدول دوره)
                            </td>
                            <td className="p-1 border">
                                {fa(groups.filter((g) => g.ownMachine).reduce((s, g) => s + g.parts, 0))}
                            </td>
                            <td className="p-1 border">
                                {fa(groups.filter((g) => g.ownMachine).reduce((s, g) => s + g.labor, 0))}
                            </td>
                            <td className="p-1 border">
                                {fa(groups.filter((g) => g.ownMachine).reduce((s, g) => s + g.parts + g.labor, 0))}
                            </td>
                            <td className="p-1 border">
                                {fa(
                                    Math.round(
                                        groups.filter((g) => g.ownMachine).reduce((s, g) => s + g.downtime, 0) * 100
                                    ) / 100
                                )}
                            </td>
                            <td className="p-1 border">
                                {fa(groups.filter((g) => g.ownMachine).reduce((s, g) => s + g.visits, 0))}
                            </td>
                        </tr>
                        <tr className="bg-slate-200 text-slate-700">
                            <td className="p-1 border" colSpan={9}>
                                جمع خودروی دیگران (به راننده وصل نمی‌شود)
                            </td>
                            <td className="p-1 border">
                                {fa(groups.filter((g) => !g.ownMachine).reduce((s, g) => s + g.parts, 0))}
                            </td>
                            <td className="p-1 border">
                                {fa(groups.filter((g) => !g.ownMachine).reduce((s, g) => s + g.labor, 0))}
                            </td>
                            <td className="p-1 border">
                                {fa(groups.filter((g) => !g.ownMachine).reduce((s, g) => s + g.parts + g.labor, 0))}
                            </td>
                            <td className="p-1 border">
                                {fa(
                                    Math.round(
                                        groups.filter((g) => !g.ownMachine).reduce((s, g) => s + g.downtime, 0) * 100
                                    ) / 100
                                )}
                            </td>
                            <td className="p-1 border">
                                {fa(groups.filter((g) => !g.ownMachine).reduce((s, g) => s + g.visits, 0))}
                            </td>
                        </tr>
                    </tfoot>
                </table>
            </div>
            <TablePager
                page={Math.min(page, Math.max(0, Math.ceil(groups.length / PAGE_SIZE) - 1))}
                pages={Math.max(1, Math.ceil(groups.length / PAGE_SIZE))}
                total={groups.length}
                onPage={setPage}
            />
        </div>
    );
}

function Stat({ label, value }: { label: string; value: string }) {
    return (
        <div className="border rounded p-2 bg-white">
            <div className="text-[11px] text-slate-500">{label}</div>
            <div className="font-semibold">{value}</div>
        </div>
    );
}

function SortTh({
    label,
    sortKey,
    activeKey,
    asc,
    onSort,
    title,
}: {
    label: string;
    sortKey?: RosterSortKey;
    activeKey?: RosterSortKey;
    asc?: boolean;
    onSort?: (k: RosterSortKey) => void;
    title?: string;
}) {
    if (!sortKey || !onSort) {
        return (
            <th className="p-1 border" title={title}>
                {label}
            </th>
        );
    }
    const active = activeKey === sortKey;
    return (
        <th className="p-1 border cursor-pointer select-none hover:bg-slate-200" title={title} onClick={() => onSort(sortKey)}>
            {label}
            {active ? (asc ? ' ↑' : ' ↓') : ''}
        </th>
    );
}

function DriverPerfTable({
    rows,
    showDriver,
    showPeriod,
    onOpen,
    onTravel,
    onCostShare,
    onBolIncome,
    onSummary,
    onOpenProfile,
    bandCounts,
    sortKey,
    sortAsc,
    onSort,
    fitWidth,
}: {
    rows: PeriodRow[];
    showDriver: boolean;
    showPeriod: boolean;
    onOpen: (row: PeriodRow) => void;
    onTravel: (row: PeriodRow) => void;
    onCostShare: (row: PeriodRow) => void;
    onBolIncome: (row: PeriodRow) => void;
    onSummary?: () => void;
    onOpenProfile?: (row: PeriodRow) => void;
    bandCounts: Record<string, number>;
    sortKey?: RosterSortKey;
    sortAsc?: boolean;
    onSort?: (k: RosterSortKey) => void;
    fitWidth?: boolean;
}) {
    const [page, setPage] = useState(0);
    const [innerKey, setInnerKey] = useState<RosterSortKey>('periodName');
    const [innerAsc, setInnerAsc] = useState(false);
    const activeKey = onSort ? sortKey : innerKey;
    const activeAsc = onSort ? sortAsc : innerAsc;
    const handleSort =
        onSort ||
        ((k: RosterSortKey) => {
            if (innerKey === k) setInnerAsc((v) => !v);
            else {
                setInnerKey(k);
                setInnerAsc(false);
            }
        });
    const ordered = useMemo(() => {
        if (onSort) return rows;
        return [...rows].sort((a, b) => {
            const cmp = comparePeriodRows(a, b, innerKey);
            return innerAsc ? cmp : -cmp;
        });
    }, [rows, onSort, innerKey, innerAsc]);
    const pages = Math.max(1, Math.ceil(ordered.length / PAGE_SIZE));
    const safe = Math.min(page, pages - 1);
    const slice = ordered.slice(safe * PAGE_SIZE, safe * PAGE_SIZE + PAGE_SIZE);
    const repairSum = rows.reduce((s, r) => s + (r.fmsRepairCost || 0), 0);
    const missionSum = rows.reduce((s, r) => s + (r.missionCost || 0), 0);
    const payrollSum = rows.reduce((s, r) => s + (r.companyGrossPayRial || 0), 0);
    const incomeSum = rows.reduce((s, r) => s + (r.incomeFromRentRial || 0), 0);
    const netSum = rows.reduce((s, r) => s + (r.netPerformanceRial || 0), 0);
    const admSum = rows.reduce((s, r) => s + (r.fmsAdmissionCount || 0), 0);
    const rowKey = (r: PeriodRow) => `${r.periodId}::${r.employeeId || ''}`;
    const metaCols = (showDriver ? 2 : 0) + (showPeriod ? 1 : 0);
    const leadingSpan = metaCols + 7;
    return (
        <div className={`${fitWidth ? 'overflow-x-hidden' : 'overflow-auto'} border rounded-lg bg-white`}>
            <table
                className={`w-full text-xs text-center ${
                    fitWidth ? `table-fixed ${CLIP_TABLE}` : 'min-w-[1100px]'
                }`}
            >
                {fitWidth && (
                    <colgroup>
                        {showDriver && (
                            <>
                                <col style={{ width: '7%' }} />
                                <col style={{ width: '5%' }} />
                            </>
                        )}
                        {showPeriod && <col style={{ width: '5.2%' }} />}
                        <col style={{ width: '3.2%' }} />
                        <col style={{ width: '4.4%' }} />
                        <col style={{ width: '5%' }} />
                        <col style={{ width: '3.4%' }} />
                        <col style={{ width: '3.8%' }} />
                        <col style={{ width: '3.4%' }} />
                        <col style={{ width: '3.2%' }} />
                        <col style={{ width: '2.4%' }} />
                        <col style={{ width: '3%' }} />
                        <col style={{ width: '2.4%' }} />
                        <col style={{ width: '2.4%' }} />
                        <col style={{ width: '5.2%' }} />
                        <col style={{ width: '8.2%' }} />
                        <col style={{ width: '8.2%' }} />
                        <col style={{ width: '8.6%' }} />
                        <col style={{ width: '8.6%' }} />
                        <col style={{ width: '8.2%' }} />
                        <col style={{ width: '5%' }} />
                        <col style={{ width: '3.8%' }} />
                        <col style={{ width: '4.6%' }} />
                    </colgroup>
                )}
                <thead>
                    <tr className="bg-slate-100">
                        {showDriver && (
                            <>
                                <SortTh
                                    label="راننده"
                                    sortKey="driverName"
                                    activeKey={activeKey}
                                    asc={activeAsc}
                                    onSort={handleSort}
                                />
                                <SortTh
                                    label="کد پرسنلی"
                                    sortKey="employeeId"
                                    activeKey={activeKey}
                                    asc={activeAsc}
                                    onSort={handleSort}
                                />
                            </>
                        )}
                        {showPeriod && (
                            <SortTh
                                label="دوره"
                                sortKey="periodName"
                                activeKey={activeKey}
                                asc={activeAsc}
                                onSort={handleSort}
                            />
                        )}
                        <SortTh
                            label="دسته"
                            sortKey="dominantCategory"
                            activeKey={activeKey}
                            asc={activeAsc}
                            onSort={handleSort}
                        />
                        <SortTh
                            label="تور"
                            sortKey="tourCount"
                            activeKey={activeKey}
                            asc={activeAsc}
                            onSort={handleSort}
                        />
                        <SortTh
                            label="پیمایش"
                            sortKey="kilometers"
                            activeKey={activeKey}
                            asc={activeAsc}
                            onSort={handleSort}
                        />
                        <SortTh
                            label="پیمایش/سفر"
                            sortKey="kmPerTour"
                            activeKey={activeKey}
                            asc={activeAsc}
                            onSort={handleSort}
                        />
                        <SortTh
                            label="برگشتی"
                            sortKey="returnTourCount"
                            activeKey={activeKey}
                            asc={activeAsc}
                            onSort={handleSort}
                        />
                        <SortTh
                            label="کمکی"
                            sortKey="helperTourCount"
                            activeKey={activeKey}
                            asc={activeAsc}
                            onSort={handleSort}
                        />
                        <SortTh label="جایگاه" sortKey="band" activeKey={activeKey} asc={activeAsc} onSort={handleSort} />
                        <SortTh
                            label="سرعت"
                            sortKey="eventOverspeedCount"
                            activeKey={activeKey}
                            asc={activeAsc}
                            onSort={handleSort}
                        />
                        <SortTh
                            label="خروج مسیر"
                            sortKey="eventOffrouteCount"
                            activeKey={activeKey}
                            asc={activeAsc}
                            onSort={handleSort}
                        />
                        <SortTh
                            label="حادثه"
                            sortKey="fmsIncidentCount"
                            activeKey={activeKey}
                            asc={activeAsc}
                            onSort={handleSort}
                            title="تعداد حوادث FMS در این دوره"
                        />
                        <SortTh
                            label="پذیرش"
                            sortKey="fmsAdmissionCount"
                            activeKey={activeKey}
                            asc={activeAsc}
                            onSort={handleSort}
                            title="پذیرش‌هایی که تحویل‌گیرنده FMS همین راننده است"
                        />
                        <SortTh
                            label="کیلومترکن خودرو"
                            sortKey="vehicleOdometer"
                            activeKey={activeKey}
                            asc={activeAsc}
                            onSort={handleSort}
                            title="کیلومترشمار لحظه‌ای خودرویی که در آن دوره بیشتر با آن تور رفته"
                        />
                        <SortTh
                            label="هزینه تعمیر"
                            sortKey="fmsRepairCost"
                            activeKey={activeKey}
                            asc={activeAsc}
                            onSort={handleSort}
                            title="قطعه + اجرت پذیرش‌های همین راننده"
                        />
                        <SortTh
                            label="هزینه سفر"
                            sortKey="missionCost"
                            activeKey={activeKey}
                            asc={activeAsc}
                            onSort={handleSort}
                            title="بایگانی سفر + جمع هزینه‌های اکسل بارنامه (داخل همین ستون؛ جدا نمایش داده نمی‌شود)"
                        />
                        <SortTh
                            label="ناخالص پرداختی شرکت"
                            sortKey="companyGrossPayRial"
                            activeKey={activeKey}
                            asc={activeAsc}
                            onSort={handleSort}
                            title="جمع حقوق و مزایا + ۲۳٪ بیمه کارفرما (از ستون ۷٪ بیمه در فایل حقوق)"
                        />
                        <SortTh
                            label="درآمد از کرایه"
                            sortKey="incomeFromRentRial"
                            activeKey={activeKey}
                            asc={activeAsc}
                            onSort={handleSort}
                            title="جمع هزینه‌ها + کرایه پایه — کلیک برای ریز بارنامه"
                        />
                        <SortTh
                            label="خالص کارکرد"
                            sortKey="netPerformanceRial"
                            activeKey={activeKey}
                            asc={activeAsc}
                            onSort={handleSort}
                        />
                        <SortTh
                            label="هزینه/پیمایش"
                            sortKey="costPerKmRial"
                            activeKey={activeKey}
                            asc={activeAsc}
                            onSort={handleSort}
                            title="مجموع هزینه تعمیر + سفر + ناخالص شرکت، تقسیم بر کیلومتر"
                        />
                        <SortTh
                            label="هزینه/درآمد"
                            sortKey="costToIncomePercent"
                            activeKey={activeKey}
                            asc={activeAsc}
                            onSort={handleSort}
                            title="درصد مجموع هزینه‌ها نسبت به درآمد از کرایه"
                        />
                        <th className="p-1 border">جزئیات</th>
                    </tr>
                </thead>
                <tbody>
                    {slice.map((r) => (
                        <tr
                            key={rowKey(r)}
                            className={`cursor-pointer ${r.band === 'ضعیف' ? 'bg-rose-50' : ''}`}
                            onClick={() => onOpen(r)}
                        >
                            {showDriver && (
                                <>
                                    <td className="p-1 border text-right font-medium">
                                        {onOpenProfile ? (
                                            <button
                                                type="button"
                                                className="text-indigo-700 underline"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    onOpenProfile(r);
                                                }}
                                            >
                                                {r.driverName || '—'}
                                            </button>
                                        ) : (
                                            r.driverName || '—'
                                        )}
                                    </td>
                                    <td className="p-1 border font-mono">{r.employeeId}</td>
                                </>
                            )}
                            {showPeriod && <td className="p-1 border">{r.periodName}</td>}
                            <td className="p-1 border">
                                {r.dominantCategory}
                                {r.isMixedCategory ? ' *' : ''}
                            </td>
                            <td className="p-1 border">{fa(r.tourCount)}</td>
                            <td className="p-1 border">{fa(r.kilometers)}</td>
                            <td className="p-1 border">{fa(r.kmPerTour)}</td>
                            <td className="p-1 border">
                                {fa(r.returnTourCount)} ({fa(r.returnTourPercent)}٪)
                            </td>
                            <td className="p-1 border">{fa(r.helperTourCount)}</td>
                            <td className={`p-1 border ${bandClass(r.band)}`}>{r.band || '—'}</td>
                            <td className="p-1 border">{fa(r.eventOverspeedCount)}</td>
                            <td className="p-1 border">{fa(r.eventOffrouteCount)}</td>
                            <td className="p-1 border">{r.fmsIncidentCount == null ? '—' : fa(r.fmsIncidentCount)}</td>
                            <td className="p-1 border">{fa(r.fmsAdmissionCount || 0)}</td>
                            <td className="p-1 border">
                                {r.vehicleOdometer == null ? '—' : fa(r.vehicleOdometer)}
                            </td>
                            <td className="p-1 border">{fa(r.fmsRepairCost || 0)}</td>
                            <td className="p-1 border">{fa(r.missionCost || 0)}</td>
                            <td className="p-1 border">
                                {r.companyGrossPayRial == null ? '—' : fa(r.companyGrossPayRial)}
                            </td>
                            <td className="p-1 border">
                                {r.incomeFromRentRial == null ? (
                                    '—'
                                ) : (
                                    <button
                                        type="button"
                                        className="text-sky-700 underline"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            onBolIncome(r);
                                        }}
                                    >
                                        {fa(r.incomeFromRentRial)}
                                    </button>
                                )}
                            </td>
                            <td className="p-1 border">
                                {r.netPerformanceRial == null ? '—' : fa(r.netPerformanceRial)}
                            </td>
                            <td className="p-1 border">{r.costPerKmRial == null ? '—' : fa(r.costPerKmRial)}</td>
                            <td className="p-1 border">
                                {r.costToIncomePercent == null ? '—' : `${fa(r.costToIncomePercent)}٪`}
                            </td>
                            <td className="p-1 border">
                                <CostDetailButtons
                                    onTravel={() => onTravel(r)}
                                    onCostShare={() => onCostShare(r)}
                                />
                            </td>
                        </tr>
                    ))}
                </tbody>
                {onSummary && (
                    <tfoot>
                        <tr
                            className="bg-slate-100 font-semibold cursor-pointer"
                            onClick={() => onSummary?.()}
                        >
                            <td className="p-1 border" colSpan={leadingSpan}>
                                جمع بازه: {fa(bandCounts['عالی'] || 0)} عالی · {fa(bandCounts['خوب'] || 0)} خوب ·{' '}
                                {fa(bandCounts['متوسط'] || 0)} متوسط · {fa(bandCounts['ضعیف'] || 0)} ضعیف — کلیک برای
                                جزئیات
                            </td>
                            <td className="p-1 border" />
                            <td className="p-1 border" />
                            <td className="p-1 border" />
                            <td className="p-1 border">{fa(admSum)}</td>
                            <td className="p-1 border">—</td>
                            <td className="p-1 border">{fa(repairSum)}</td>
                            <td className="p-1 border">{fa(missionSum)}</td>
                            <td className="p-1 border">{fa(payrollSum)}</td>
                            <td className="p-1 border">{fa(incomeSum)}</td>
                            <td className="p-1 border">{fa(netSum)}</td>
                            <td className="p-1 border" colSpan={3} />
                        </tr>
                    </tfoot>
                )}
            </table>
            <TablePager page={safe} pages={pages} total={rows.length} onPage={setPage} />
        </div>
    );
}

export default HeavyFleetPerformanceTab;
