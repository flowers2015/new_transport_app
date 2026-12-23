import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Cell, Pie, PieChart, ResponsiveContainer } from 'recharts';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { getApiUrl, getAuthHeaders } from '../utils/apiConfig';
import { getDefaultJalaliCycleRange } from '../utils/jalaliCycleRange';
import {
  DEFAULT_FREIGHT_OPS_UI_PREFS,
  loadFreightOpsUiPrefs,
  saveFreightOpsUiPrefs,
  type FreightOpsUiPrefs,
} from './transportFreightOpsUiPrefs';
import {
    breakdownPlaceVehicles,
    distinctMergedVehicleCats,
    mergeFreightVehicleCategory,
    rankPlacesForVehicleCatLocalShare,
    rankPlacesForVehicleCatNationalShare,
    VEHICLE_RANK_MIN_PLACE_TOTAL,
    vehicleMixByLine,
    VEHICLE_MIX_COLORS,
    catalogVehicleCategories,
    slicesForLoadingOrigin,
    filterVehicleDrillRows,
    type FreightDrillRow,
    type FreightMapPoint,
} from '../utils/freightVehicleCategory';
import {
    formatDairyCompactDestinationsText,
    getAnnouncementRepDisplayLabel,
    getDestinationCitiesLabel,
} from '../utils/freightDisplay';

const DRILL_PAGE_SIZE = 10;

function formatDrillRepresentative(row: FreightDrillRow): string {
    return getAnnouncementRepDisplayLabel({
        representativeType: row.representativeType,
        representativeName: row.representativeName,
        destinations: (row.destinations || []) as any,
    });
}

function formatDrillDestinations(row: FreightDrillRow): string {
    const ann = {
        representativeType: row.representativeType,
        representativeName: row.representativeName,
        destinations: row.destinations || [],
        loadingDate: row.loadingDate,
    };
    if (row.lineKey === 'Dairy' || row.lineKey === 'Ambient') {
        return formatDairyCompactDestinationsText(ann as any);
    }
    return getDestinationCitiesLabel(ann as any);
}

type Fleet = 'all' | 'company' | 'personal';

const SHARE_COLORS = ['#059669', '#ea580c'];
const TIME_COLORS = ['#16a34a', '#0ea5e9', '#f59e0b', '#f97316', '#ef4444', '#991b1b'];
const TIME_KEYS = [
    { key: 'onTime', name: 'به‌موقع' },
    { key: 'd1', name: 'یک روز' },
    { key: 'd2', name: 'دو روز' },
    { key: 'd3', name: 'سه روز' },
    { key: 'd4', name: 'چهار روز' },
    { key: 'd5p', name: 'پنج‌روز+' },
] as const;

function parseJalaliDate(dateStr: string) {
    const parts = dateStr.replace(/-/g, '/').split('/');
    return {
        year: parseInt(parts[0], 10) || 1404,
        month: parseInt(parts[1], 10) || 1,
        day: parseInt(parts[2], 10) || 1,
    };
}

function fa(n: number | null | undefined) {
    if (n == null || Number.isNaN(n)) return '—';
    return n.toLocaleString('fa-IR');
}

function StatsRow({ label, stats, unit, onEye }: { label: string; stats: any; unit: string; onEye: () => void }) {
    if (!stats) {
        return (
            <tr>
                <td className="px-1 py-1 border text-center">{label}</td>
                <td colSpan={6} className="px-1 py-1 border text-center text-slate-400">
                    داده‌ای نیست
                </td>
            </tr>
        );
    }
    return (
        <tr>
            <td className="px-1 py-1 border text-center">{label}</td>
            <td className="px-1 py-1 border text-center tabular-nums">{fa(stats.min)}</td>
            <td className="px-1 py-1 border text-center tabular-nums">{fa(stats.q1)}</td>
            <td className="px-1 py-1 border text-center tabular-nums">{fa(stats.median)}</td>
            <td className="px-1 py-1 border text-center tabular-nums">{fa(stats.q3)}</td>
            <td className="px-1 py-1 border text-center tabular-nums">{fa(stats.max)}</td>
            <td className="px-1 py-1 border text-center">
                <button type="button" className="text-sky-700 text-[11px]" onClick={onEye}>
                    جزئیات
                </button>
                <div className="text-[9px] text-slate-400">{unit}</div>
            </td>
        </tr>
    );
}

function VehicleCategoryDrillModal({
    title,
    rows,
    page,
    onPage,
    onClose,
    faFmt,
}: {
    title: string;
    rows: FreightDrillRow[];
    page: number;
    onPage: (p: number) => void;
    onClose: () => void;
    faFmt: (n: number | null | undefined) => string;
}) {
    const pageCount = Math.max(1, Math.ceil(rows.length / DRILL_PAGE_SIZE));
    const safePage = Math.min(Math.max(1, page), pageCount);
    const pageRows = rows.slice((safePage - 1) * DRILL_PAGE_SIZE, safePage * DRILL_PAGE_SIZE);

    return (
        <div className="fixed inset-0 bg-black/40 z-[60] flex items-center justify-center p-4" onClick={onClose}>
            <div
                className="bg-white rounded-xl p-4 w-[min(960px,96vw)] max-h-[92vh] overflow-y-auto"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="flex flex-wrap justify-between items-center gap-2 mb-3">
                    <div>
                        <h4 className="font-medium text-sm text-slate-800">{title}</h4>
                        <p className="text-[11px] text-slate-500">
                            مرتب‌سازی بر اساس نام شهر · {faFmt(rows.length)} ردیف
                        </p>
                    </div>
                    <button type="button" className="text-sm border rounded px-2 py-0.5" onClick={onClose}>
                        بستن
                    </button>
                </div>
                {rows.length === 0 ? (
                    <p className="text-xs text-slate-400 text-center py-6">ردیفی نیست</p>
                ) : (
                    <>
                        <div className="overflow-x-auto border rounded-lg">
                            <table className="w-full text-[11px] text-center min-w-[520px]">
                                <thead>
                                    <tr className="bg-slate-50">
                                        <th className="p-1.5 border">لاین</th>
                                        <th className="p-1.5 border">تاریخ اعلام بار</th>
                                        <th className="p-1.5 border">نماینده</th>
                                        <th className="p-1.5 border">مقاصد</th>
                                        <th className="p-1.5 border">محل بارگیری</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {pageRows.map((r, idx) => {
                                        const destLabel = formatDrillDestinations(r);
                                        const repLabel = formatDrillRepresentative(r);
                                        return (
                                            <tr
                                                key={`${r.lineKey}-${r.loadingDate}-${r.sortCity}-${idx}`}
                                                className="odd:bg-white even:bg-slate-50/60"
                                            >
                                                <td className="p-1.5 border">{r.lineLabel}</td>
                                                <td className="p-1.5 border tabular-nums" dir="ltr">
                                                    {r.loadingDate || '—'}
                                                </td>
                                                <td className="p-1.5 border text-right">{repLabel}</td>
                                                <td className="p-1.5 border text-right whitespace-pre-line leading-relaxed max-w-md">
                                                    {destLabel}
                                                </td>
                                                <td className="p-1.5 border">
                                                    {r.originCity && r.originCity !== 'نامشخص' ? r.originCity : '—'}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                        <div className="flex items-center justify-between mt-3 text-[11px]">
                            <span className="text-slate-500">
                                صفحه {faFmt(safePage)} از {faFmt(pageCount)}
                            </span>
                            <div className="flex gap-2">
                                <button
                                    type="button"
                                    className="border rounded px-2 py-0.5 disabled:opacity-40"
                                    disabled={safePage <= 1}
                                    onClick={() => onPage(safePage - 1)}
                                >
                                    قبلی
                                </button>
                                <button
                                    type="button"
                                    className="border rounded px-2 py-0.5 disabled:opacity-40"
                                    disabled={safePage >= pageCount}
                                    onClick={() => onPage(safePage + 1)}
                                >
                                    بعدی
                                </button>
                            </div>
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}

function LoadingOriginPieCard({
    origin,
    total,
    byCat,
    catalog,
    onExpand,
    onCategoryPick,
    faFmt,
}: {
    origin: string;
    total: number;
    byCat: { vehicleCat: string; count: number; percent: number }[];
    catalog: string[];
    onExpand: (title: string, slices: { name: string; value: number; color: string }[]) => void;
    onCategoryPick?: (vehicleCat: string) => void;
    faFmt: (n: number | null | undefined) => string;
}) {
    const slices = slicesForLoadingOrigin(byCat, catalog);
    const active = slices.filter((s) => s.value > 0);
    const pieTotal = active.reduce((s, x) => s + x.value, 0) || total || 1;
    const title = `محل بارگیری · ${origin}`;

    return (
        <div className="border rounded-lg p-3 bg-white shadow-sm min-h-[220px] flex flex-col">
            <button
                type="button"
                className="w-full text-center mb-2 hover:opacity-90"
                onClick={() => onExpand(title, active.length ? active : slices)}
                title="بزرگ‌نمایی"
            >
                <div className="text-[13px] font-semibold text-slate-800">{origin}</div>
                <div className="text-[11px] text-slate-500">{faFmt(total)} بار</div>
            </button>
            <div className="flex-1 flex flex-col items-center justify-center gap-2">
                <div className="w-[152px] h-[152px] mx-auto shrink-0 relative">
                    <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                            <Pie
                                data={active.length ? active : [{ name: '—', value: 1, color: '#e2e8f0' }]}
                                dataKey="value"
                                nameKey="name"
                                innerRadius={0}
                                outerRadius={68}
                                stroke="#fff"
                                strokeWidth={2}
                                paddingAngle={active.length > 1 ? 2 : 0}
                                style={{ cursor: onCategoryPick ? 'pointer' : undefined }}
                                onClick={(entry: { name?: string; value?: number }) => {
                                    if (entry?.name && entry.value && entry.value > 0) onCategoryPick?.(entry.name);
                                }}
                            >
                                {(active.length ? active : [{ name: '—', value: 1, color: '#e2e8f0' }]).map((s) => (
                                    <Cell key={s.name} fill={s.color} />
                                ))}
                            </Pie>
                        </PieChart>
                    </ResponsiveContainer>
                    <button
                        type="button"
                        className="absolute top-0 left-0 text-[9px] text-sky-700 bg-white/90 border rounded px-1"
                        onClick={() => onExpand(title, active.length ? active : slices)}
                        title="بزرگ‌نمایی"
                    >
                        بزرگ
                    </button>
                </div>
                <p className="text-[10px] text-slate-400 text-center">کلیک روی قسمت رنگی = فهرست بارها</p>
                <div className="w-full space-y-0.5 max-h-32 overflow-y-auto text-[11px]">
                    {slices.map((s) => {
                        const pct = pieTotal && s.value ? Math.round((s.value / pieTotal) * 1000) / 10 : 0;
                        const RowTag = s.value && onCategoryPick ? 'button' : 'div';
                        return (
                            <RowTag
                                key={s.name}
                                type={s.value && onCategoryPick ? 'button' : undefined}
                                className={`flex justify-between gap-2 leading-5 w-full text-right ${
                                    s.value ? 'text-slate-700' : 'text-slate-300'
                                } ${s.value && onCategoryPick ? 'hover:bg-sky-50 rounded px-0.5' : ''}`}
                                onClick={s.value && onCategoryPick ? () => onCategoryPick(s.name) : undefined}
                            >
                                <span className="text-right min-w-0 truncate">
                                    <span className="inline-block w-2 h-2 rounded-full ml-1 align-middle shrink-0" style={{ background: s.color }} />
                                    {s.name}
                                </span>
                                <span className="tabular-nums whitespace-nowrap shrink-0" dir="ltr">
                                    {s.value ? (
                                        <>
                                            {faFmt(s.value)} بار · {faFmt(pct)}٪
                                        </>
                                    ) : (
                                        '—'
                                    )}
                                </span>
                            </RowTag>
                        );
                    })}
                </div>
            </div>
        </div>
    );
}

function BarBlock({
    title,
    items,
    valueKey = 'count',
    onZoom,
    onRowClick,
}: {
    title: string;
    items: { name: string; count?: number; value?: number }[];
    valueKey?: 'count' | 'value';
    onZoom?: () => void;
    onRowClick?: (name: string) => void;
}) {
    const rows = (items || []).map((x) => ({
        name: x.name || '—',
        v: Number(valueKey === 'count' ? x.count : x.value) || 0,
    }));
    const total = rows.reduce((s, x) => s + x.v, 0) || 1;
    const max = Math.max(1, ...rows.map((x) => x.v));
    return (
        <div className="bg-white border rounded-lg p-3 min-w-0">
            <div className="flex items-center justify-between gap-2 mb-2">
                <h4 className="text-sm font-medium text-slate-800">{title}</h4>
                {onZoom && (
                    <button type="button" className="text-[11px] border rounded px-2 py-0.5" onClick={onZoom}>
                        بزرگ‌نمایی
                    </button>
                )}
            </div>
            {rows.length === 0 ? (
                <p className="text-xs text-slate-400">خالی</p>
            ) : (
                <div className="max-h-80 overflow-y-auto space-y-1.5 pl-1">
                    {rows.map((r) => {
                        const share = Math.round((r.v / total) * 1000) / 10;
                        const w = Math.max(4, (r.v / max) * 100);
                        const RowTag = onRowClick ? 'button' : 'div';
                        return (
                            <RowTag
                                key={r.name}
                                type={onRowClick ? 'button' : undefined}
                                className={`grid grid-cols-[minmax(7rem,9rem)_minmax(0,1fr)_minmax(6.5rem,auto)] items-center gap-2 w-full text-right ${
                                    onRowClick ? 'cursor-pointer rounded hover:bg-sky-50/80 px-0.5 py-0.5' : ''
                                }`}
                                title={`${r.name}: ${fa(r.v)} (${fa(share)}٪)`}
                                onClick={onRowClick ? () => onRowClick(r.name) : undefined}
                            >
                                <div className="text-[11px] text-slate-700 text-right leading-tight break-words">
                                    {r.name}
                                </div>
                                <div className="h-4 rounded bg-slate-100 overflow-hidden" dir="ltr">
                                    <div className="h-full rounded-e bg-sky-500" style={{ width: `${w}%` }} />
                                </div>
                                <div className="text-[11px] tabular-nums text-slate-800 whitespace-nowrap" dir="ltr">
                                    {fa(r.v)}
                                    <span className="text-slate-400"> ({fa(share)}٪)</span>
                                </div>
                            </RowTag>
                        );
                    })}
                </div>
            )}
        </div>
    );
}

const PROVINCE_LL: Record<string, [number, number]> = {
    تهران: [35.6892, 51.389],
    البرز: [35.84, 50.97],
    اصفهان: [32.6546, 51.668],
    فارس: [29.5918, 52.5837],
    خوزستان: [31.3183, 48.6706],
    'آذربایجان شرقی': [38.0962, 46.2738],
    'آذربایجان غربی': [37.5527, 45.076],
    اردبیل: [38.2498, 48.2933],
    گیلان: [37.2808, 49.5832],
    مازندران: [36.5659, 53.0586],
    گلستان: [36.8416, 54.4393],
    خراسان: [36.2605, 59.6168],
    'خراسان رضوی': [36.2605, 59.6168],
    'خراسان شمالی': [37.475, 57.331],
    'خراسان جنوبی': [32.8649, 59.2211],
    کرمان: [30.2839, 57.0834],
    هرمزگان: [27.1832, 56.2666],
    سیستان: [29.4963, 60.8629],
    'سیستان و بلوچستان': [29.4963, 60.8629],
    یزد: [31.8974, 54.3569],
    قم: [34.6416, 50.8746],
    مرکزی: [34.0954, 49.7013],
    همدان: [34.7983, 48.5146],
    کرمانشاه: [34.3142, 47.065],
    کردستان: [35.3113, 46.996],
    لرستان: [33.4878, 48.3558],
    ایلام: [33.6374, 46.4226],
    بوشهر: [28.9234, 50.8203],
    زنجان: [36.6769, 48.4963],
    قزوین: [36.2797, 50.0049],
    سمنان: [35.5729, 53.3971],
    چهارمحال: [32.3256, 50.8646],
    'چهارمحال و بختیاری': [32.3256, 50.8646],
    کهگیلویه: [30.6505, 51.587],
    'کهگیلویه و بویراحمد': [30.6505, 51.587],
};

function normName(name: string) {
    return String(name || '')
        .replace(/^استان\s+/, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function resolveProvince(name: string): [number, number] | null {
    const n = normName(name);
    if (PROVINCE_LL[n]) return PROVINCE_LL[n];
    const hit = Object.keys(PROVINCE_LL).find((k) => n.includes(k) || k.includes(n));
    return hit ? PROVINCE_LL[hit] : null;
}

const CITY_LL: Record<string, [number, number]> = {
    تهران: [35.6892, 51.389],
    کرج: [35.8327, 50.9915],
    اصفهان: [32.6546, 51.668],
    شیراز: [29.5918, 52.5837],
    مشهد: [36.2605, 59.6168],
    تبریز: [38.0962, 46.2738],
    اهواز: [31.3183, 48.6706],
    قم: [34.6416, 50.8746],
    کرمان: [30.2839, 57.0834],
    ارومیه: [37.5527, 45.076],
    رشت: [37.2808, 49.5832],
    همدان: [34.7983, 48.5146],
    کرمانشاه: [34.3142, 47.065],
    یزد: [31.8974, 54.3569],
    اردبیل: [38.2498, 48.2933],
    زاهدان: [29.4963, 60.8629],
    بندرعباس: [27.1832, 56.2666],
    اراک: [34.0954, 49.7013],
    زنجان: [36.6769, 48.4963],
    سنندج: [35.3219, 46.9862],
    قزوین: [36.2797, 50.0049],
    ساری: [36.5633, 53.0601],
    گرگان: [36.8416, 54.4393],
    بوشهر: [28.9234, 50.8203],
    ایلام: [33.6374, 46.4226],
    'خرم‌آباد': [33.4878, 48.3558],
    'خرم آباد': [33.4878, 48.3558],
    شهرکرد: [32.3256, 50.8646],
    یاسوج: [30.6505, 51.587],
    سمنان: [35.5729, 53.3971],
    بجنورد: [37.475, 57.331],
    بیرجند: [32.8649, 59.2211],
    خوی: [38.5503, 44.9521],
    مراغه: [37.389, 46.237],
    مهاباد: [36.7631, 45.7222],
    نیشابور: [36.2133, 58.7958],
    سبزوار: [36.2126, 57.6819],
    کاشان: [33.985, 51.41],
    'نجف‌آباد': [32.6344, 51.365],
    دزفول: [32.3831, 48.4236],
    آبادان: [30.3392, 48.3043],
    خرمشهر: [30.4397, 48.1664],
    بروجرد: [33.8973, 48.7516],
    ملایر: [34.2969, 48.8236],
    ساوه: [35.0213, 50.3566],
    ورامین: [35.3252, 51.6472],
    اسلامشهر: [35.5446, 51.23],
    شهریار: [35.6596, 51.0578],
    پاکدشت: [35.4669, 51.6803],
    قدس: [35.7214, 51.109],
    ملارد: [35.6656, 50.9767],
    ری: [35.5935, 51.439],
    پرند: [35.4667, 50.9667],
    قشم: [26.9581, 56.2717],
    کیش: [26.5578, 54.0194],
    چابهار: [25.2919, 60.643],
    ایرانشهر: [27.2024, 60.6848],
    سیرجان: [29.4514, 55.6809],
    رفسنجان: [30.4067, 55.9939],
    جیرفت: [28.6781, 57.7406],
    بم: [29.106, 58.357],
    شاهرود: [36.4181, 54.9763],
    دامغان: [36.1683, 54.348],
    آمل: [36.4696, 52.3507],
    بابل: [36.5513, 52.6789],
    'قائم‌شهر': [36.4636, 52.86],
    تنکابن: [36.8163, 50.8738],
    لاهیجان: [37.2071, 50.0039],
    انزلی: [37.4726, 49.4622],
    'بندر انزلی': [37.4726, 49.4622],
    خرمدره: [36.3047, 49.191],
    ابهر: [36.1468, 49.218],
    تاکستان: [36.0696, 49.6957],
    بوکان: [36.521, 46.211],
    سقز: [36.2463, 46.2665],
    مریوان: [35.5183, 46.1828],
    بانه: [35.9975, 45.8853],
    پیرانشهر: [36.6944, 45.1416],
    نقده: [36.9554, 45.388],
    میاندوآب: [36.9694, 46.1028],
    سلماس: [38.197, 44.7653],
    ماکو: [39.2916, 44.4903],
    جلفا: [38.9397, 45.6308],
    اهر: [38.4774, 47.0699],
    مرند: [38.4329, 45.7749],
    بناب: [37.3404, 46.0561],
    میانه: [37.421, 47.715],
    خلخال: [37.6189, 48.5258],
    'پارس‌آباد': [39.6482, 47.9174],
    'مشگین‌شهر': [38.3989, 47.681],
    شوشتر: [32.0497, 48.8484],
    شوش: [32.1942, 48.2436],
    اندیمشک: [32.46, 48.359],
    مسجدسلیمان: [31.9364, 49.3039],
    بهبهان: [30.5959, 50.2417],
    ایذه: [31.821, 49.869],
    ماهشهر: [30.5589, 49.1981],
    'بندر ماهشهر': [30.5589, 49.1981],
    گچساران: [30.3586, 50.7981],
    دوگنبدان: [30.3586, 50.7981],
    کازرون: [29.6195, 51.654],
    جهرم: [28.5, 53.5605],
    لار: [27.6834, 54.334],
    فسا: [28.9383, 53.6482],
    مرودشت: [29.8742, 52.8025],
    داراب: [28.7519, 54.5444],
    بندرلنگه: [26.5579, 54.8806],
    میناب: [27.1465, 57.08],
    نایین: [32.86, 53.0875],
    شهرضا: [32.0113, 51.8638],
    فولادشهر: [32.5973, 51.368],
    'زرین‌شهر': [32.4121, 51.379],
    گلپایگان: [33.4537, 50.2884],
    خوانسار: [33.2205, 50.315],
    بندرگز: [36.774, 53.948],
    'گنبد کاووس': [37.25, 55.1672],
    گنبدکاووس: [37.25, 55.1672],
    'علی‌آباد': [36.9101, 54.8678],
    قوچان: [37.106, 58.5095],
    'تربت حیدریه': [35.274, 59.2195],
    'تربت جام': [35.243, 60.6225],
    تایباد: [34.74, 60.7756],
    کاشمر: [35.2383, 58.4656],
    قائن: [33.7265, 59.1794],
    فردوس: [34.0186, 58.1722],
    طبس: [33.5959, 56.9244],
};

function hashSpread(name: string): [number, number] {
    let h = 0;
    for (let i = 0; i < name.length; i += 1) h = (h * 33 + name.charCodeAt(i)) | 0;
    return [((h % 19) - 9) * 0.07, ((((h / 19) | 0) % 19) - 9) * 0.09];
}

function resolvePlace(grain: 'province' | 'city', name: string, province?: string): [number, number] | null {
    const n = normName(name);
    if (grain === 'province') return resolveProvince(n);
    if (CITY_LL[n]) return CITY_LL[n];
    const hit = Object.keys(CITY_LL).find((k) => n.includes(k) || k.includes(n));
    if (hit) return CITY_LL[hit];
    const p = resolveProvince(province || '');
    if (!p) return resolveProvince(n);
    const [dlat, dlng] = hashSpread(n);
    return [p[0] + dlat, p[1] + dlng];
}

const TRANSPARENT_TILE =
    'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

type MapPoint = FreightMapPoint;

function FreightHeatMap({
    points,
    fleet,
    onPlaceClick,
}: {
    points: MapPoint[];
    fleet: Fleet;
    onPlaceClick?: (grain: 'province' | 'city', name: string, province: string) => void;
}) {
    const elRef = useRef<HTMLDivElement>(null);
    const mapRef = useRef<L.Map | null>(null);
    const layerRef = useRef<L.LayerGroup | null>(null);
    const [grain, setGrain] = useState<'province' | 'city'>('province');
    const [line, setLine] = useState('all');
    const [cat, setCat] = useState('all');
    const [mapReady, setMapReady] = useState(false);

    const lines = useMemo(() => {
        const m = new Map<string, string>();
        (points || []).forEach((p) => m.set(p.lineKey, p.lineLabel));
        return [...m.entries()];
    }, [points]);
    const cats = useMemo(() => distinctMergedVehicleCats(points || []), [points]);

    const rows = useMemo(() => {
        const agg = new Map<string, { name: string; province: string; v: number }>();
        for (const p of points || []) {
            if (fleet === 'company' && p.kind !== 'company') continue;
            if (fleet === 'personal' && p.kind !== 'personal') continue;
            if (line !== 'all' && p.lineKey !== line) continue;
            if (cat !== 'all' && mergeFreightVehicleCategory(p.vehicleCat) !== cat) continue;
            const name = grain === 'province' ? p.province : p.city;
            const key = `${name}::${p.province}`;
            if (!agg.has(key)) agg.set(key, { name, province: p.province, v: 0 });
            agg.get(key)!.v += p.count;
        }
        return [...agg.values()].sort((a, b) => b.v - a.v);
    }, [points, fleet, line, cat, grain]);

    const total = rows.reduce((s, r) => s + r.v, 0);
    const sig = `${grain}|${rows.map((r) => `${r.name}:${r.v}`).join('|')}`;

    useEffect(() => {
        const el = elRef.current;
        if (!el) return;
        let cancelled = false;
        const map = L.map(el, {
            center: [32.5, 53.6],
            zoom: 5,
            minZoom: 4,
            maxZoom: 12,
            scrollWheelZoom: true,
            attributionControl: true,
        });
        map.createPane('landPane');
        map.getPane('landPane')!.style.zIndex = '350';
        const landStyle = (f: any) =>
            f?.properties?.name === 'Iran'
                ? { color: '#475569', weight: 1.4, fillColor: '#f4ead3', fillOpacity: 1 }
                : { color: '#cbd5e1', weight: 0.6, fillColor: '#e7eee3', fillOpacity: 1 };
        let geoLayer: L.GeoJSON | null = null;
        let tilesOk = false;
        const hideLand = () => {
            if (!geoLayer) return;
            geoLayer.setStyle((f: any) =>
                f?.properties?.name === 'Iran'
                    ? { color: '#334155', weight: 1, fillOpacity: 0, opacity: 0.35 }
                    : { fillOpacity: 0, opacity: 0 }
            );
        };
        fetch('/maps/iran-region.geojson')
            .then((r) => r.json())
            .then((geo) => {
                if (cancelled) return;
                geoLayer = L.geoJSON(geo, { pane: 'landPane', style: landStyle }).addTo(map);
                if (tilesOk) hideLand();
            })
            .catch(() => {});
        const google = L.tileLayer('https://mt{s}.google.com/vt/lyrs=m&hl=fa&x={x}&y={y}&z={z}', {
            subdomains: '0123',
            maxZoom: 12,
            errorTileUrl: TRANSPARENT_TILE,
            attribution: 'نقشه',
        });
        const esri = L.tileLayer(
            'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
            { maxZoom: 12, errorTileUrl: TRANSPARENT_TILE, attribution: 'Esri' }
        );
        const markTilesOk = () => {
            if (tilesOk) return;
            tilesOk = true;
            hideLand();
        };
        google.on('tileload', markTilesOk);
        esri.on('tileload', markTilesOk);
        google.addTo(map);
        google.on('tileerror', () => {
            if (tilesOk || map.hasLayer(esri)) return;
            map.removeLayer(google);
            esri.addTo(map);
        });
        const dropBrokenTiles = window.setTimeout(() => {
            if (tilesOk) return;
            if (map.hasLayer(google)) map.removeLayer(google);
            if (map.hasLayer(esri)) map.removeLayer(esri);
        }, 3000);
        const markers = L.layerGroup().addTo(map);
        map.on('zoomend', () => {
            const z = map.getZoom();
            if (z >= 7) setGrain((g) => (g === 'city' ? g : 'city'));
            else setGrain((g) => (g === 'province' ? g : 'province'));
        });
        map.fitBounds(L.latLngBounds([[24.7, 44.0], [39.8, 63.3]]));
        mapRef.current = map;
        layerRef.current = markers;
        setMapReady(true);
        const t = window.setTimeout(() => map.invalidateSize(), 120);
        return () => {
            cancelled = true;
            setMapReady(false);
            window.clearTimeout(t);
            window.clearTimeout(dropBrokenTiles);
            map.remove();
            mapRef.current = null;
            layerRef.current = null;
        };
    }, []);

    useEffect(() => {
        const layer = layerRef.current;
        if (!mapReady || !layer) return;
        layer.clearLayers();
        const max = Math.max(1, ...rows.map((r) => r.v));
        rows.forEach((r) => {
            const ll = resolvePlace(grain, r.name, r.province);
            if (!ll) return;
            const radius = 18 + (r.v / max) * 36;
            const marker = L.circleMarker(ll, {
                radius,
                color: '#9a3412',
                fillColor: '#ea580c',
                fillOpacity: 0.55,
                weight: 1.4,
            })
                .bindTooltip(`<div dir="rtl" style="font-size:13px">${r.name}: ${fa(r.v)}</div>`, { sticky: true });
            if (onPlaceClick) {
                marker.on('click', () => onPlaceClick(grain, r.name, r.province));
                marker.getElement()?.classList.add('cursor-pointer');
            }
            marker.addTo(layer);
            L.marker(ll, {
                icon: L.divIcon({
                    className: 'freight-heat-label',
                    html: `<span>${fa(r.v)}</span>`,
                    iconSize: [56, 56],
                    iconAnchor: [28, 28],
                }),
                interactive: false,
            }).addTo(layer);
        });
    }, [sig, grain, mapReady, onPlaceClick]);

    const setGrainManual = (g: 'province' | 'city') => {
        setGrain(g);
        const map = mapRef.current;
        if (!map) return;
        if (g === 'province') map.setZoom(5);
        else if (map.getZoom() < 7) map.setZoom(7);
    };

    return (
        <div className="bg-white border rounded-lg p-3">
            <div className="flex flex-wrap items-end justify-between gap-2 mb-2">
                <div>
                    <h4 className="text-sm font-medium">پراکندگی تعداد بار · مقصد آخر</h4>
                    <p className="text-[11px] text-slate-500">
                        ابتدا استان · با زوم یا دکمهٔ شهر، شهرها · دایره بزرگ‌تر = بار بیشتر · کلیک روی نقطه = جزئیات دسته و لاین
                    </p>
                </div>
                <div className="flex flex-wrap gap-2 items-end">
                    <div className="flex rounded border overflow-hidden text-[11px]">
                        <button type="button" className={`px-2 py-1 ${grain === 'province' ? 'bg-sky-600 text-white' : ''}`} onClick={() => setGrainManual('province')}>
                            استان
                        </button>
                        <button type="button" className={`px-2 py-1 ${grain === 'city' ? 'bg-sky-600 text-white' : ''}`} onClick={() => setGrainManual('city')}>
                            شهر
                        </button>
                    </div>
                    <label className="text-[11px] text-slate-500">
                        لاین
                        <select className="block border rounded px-2 py-1 text-xs min-w-[8rem]" value={line} onChange={(e) => setLine(e.target.value)}>
                            <option value="all">همه لاین‌ها</option>
                            {lines.map(([k, l]) => (
                                <option key={k} value={k}>
                                    {l}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label className="text-[11px] text-slate-500">
                        دسته خودرو
                        <select className="block border rounded px-2 py-1 text-xs min-w-[8rem]" value={cat} onChange={(e) => setCat(e.target.value)}>
                            <option value="all">همه دسته‌ها</option>
                            {cats.map((c) => (
                                <option key={c} value={c}>
                                    {c}
                                </option>
                            ))}
                        </select>
                    </label>
                    <span className="text-[11px] text-slate-500 pb-1">جمع نمایش: {fa(total)}</span>
                </div>
            </div>
            <div className="h-[460px] w-full rounded-lg overflow-hidden border" dir="ltr">
                <div ref={elRef} className="h-full w-full z-0" />
            </div>
        </div>
    );
}

function TourCard({ title, t }: { title: string; t: any }) {
    if (!t) return <p className="text-slate-400 text-xs">ردیفی نیست</p>;
    const rows = [
        ['کد اعلام', t.code],
        ['بارنامه', t.bill || '—'],
        ['لاین', t.lineLabel],
        ['تخصیص', t.kind],
        ['خودرو', `${t.vehicleCat || ''} / ${t.vehicleType || ''}`],
        ['استان', t.province],
        ['مقصد آخر', t.city],
        ['بارگیری', t.loadingDate],
        ['حجم', `${fa(t.units)} ${t.unitLabel || ''}`],
        ['کرایه تور', fa(t.freight)],
        ['شاخص این ردیف', fa(t.value)],
    ];
    return (
        <div>
            <h5 className="font-medium text-slate-800 mb-2">{title}</h5>
            <table className="w-full text-xs text-center">
                <tbody>
                    {rows.map(([k, v]) => (
                        <tr key={k}>
                            <td className="border p-1.5 bg-slate-50 w-28">{k}</td>
                            <td className="border p-1.5">{v}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

const FreightOpsDashboardTab: React.FC = () => {
    const defaults = useMemo(() => getDefaultJalaliCycleRange(), []);
    const [startDate, setStartDate] = useState(defaults.fromSlash);
    const [endDate, setEndDate] = useState(defaults.toSlash);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [data, setData] = useState<any>(null);
    const [fleet, setFleet] = useState<Fleet>('all');
    const [eye, setEye] = useState<{ title: string; min: any; max: any; stats?: any } | null>(null);
    const [pieModal, setPieModal] = useState<{
        title: string;
        slices: { name: string; value: number; color: string }[];
        originCity?: string;
        lineKey?: string;
    } | null>(null);
    const [catDrill, setCatDrill] = useState<{
        title: string;
        vehicleCat: string;
        originCity?: string;
        lineKey?: string;
        page: number;
    } | null>(null);
    const [zoom, setZoom] = useState<{ title: string; items: any[]; valueKey: 'count' | 'value' } | null>(null);
    const [placeBreakdown, setPlaceBreakdown] = useState<{
        title: string;
        rows: { lineLabel: string; vehicleCat: string; count: number; pct: number }[];
    } | null>(null);
    const [detailLine, setDetailLine] = useState('IceCream');
    const [detailSearch, setDetailSearch] = useState('');
    const [detailSort, setDetailSort] = useState<{ key: string; dir: 'asc' | 'desc' }>({ key: 'trips', dir: 'desc' });
    const [detailPage, setDetailPage] = useState(1);
    const [periods, setPeriods] = useState<any[]>([]);
    const [periodTotal, setPeriodTotal] = useState(0);
    const [pickedPeriods, setPickedPeriods] = useState<string[]>([]);
    const [periodPickerOpen, setPeriodPickerOpen] = useState(false);
    const [periodQuery, setPeriodQuery] = useState('');
    const periodPickerRef = useRef<HTMLDivElement>(null);
    const [compare, setCompare] = useState<any[] | null>(null);
    const [activePeriodId, setActivePeriodId] = useState<string | null>(null);
    const [catSort, setCatSort] = useState<{ key: string; dir: 'asc' | 'desc' }>({ key: 'vehicleCat', dir: 'asc' });
    const [uiPrefs, setUiPrefs] = useState<FreightOpsUiPrefs>(() => loadFreightOpsUiPrefs());
    const [prefsOpen, setPrefsOpen] = useState(false);
    const [vehicleRankTab, setVehicleRankTab] = useState<'local' | 'national'>('local');

    const setUiHidePref = (key: keyof FreightOpsUiPrefs, hide: boolean) => {
        setUiPrefs((prev) => {
            const next = { ...prev, [key]: hide };
            saveFreightOpsUiPrefs(next);
            return next;
        });
    };

    const resetUiPrefs = () => {
        setUiPrefs({ ...DEFAULT_FREIGHT_OPS_UI_PREFS });
        saveFreightOpsUiPrefs({ ...DEFAULT_FREIGHT_OPS_UI_PREFS });
    };

    const detailColumns = useMemo(() => {
        const cols: [string, string][] = [
            ['vehicleType', 'نوع خودرو'],
            ['province', 'استان'],
            ['lastCity', 'شهر مقصد نهایی'],
            ['units', 'حجم'],
            ['modeFare', 'مد کرایه'],
            ['meanFare', 'میانگین'],
            ['unitFare', 'به ازای واحد'],
            ['fareToValuePct', 'کرایه/ارزش٪'],
            ['totalFreight', 'جمع کرایه'],
            ['trips', 'سفر'],
        ];
        return uiPrefs.hideDetailVolumeColumn ? cols.filter(([k]) => k !== 'units') : cols;
    }, [uiPrefs.hideDetailVolumeColumn]);

    const load = async (periodId?: string | null) => {
        try {
            setLoading(true);
            setError(null);
            const params = new URLSearchParams();
            if (periodId) {
                params.set('periodId', periodId);
            } else {
                const s = parseJalaliDate(startDate);
                const e = parseJalaliDate(endDate);
                params.set('startYear', String(s.year));
                params.set('startMonth', String(s.month));
                params.set('startDay', String(s.day));
                params.set('endYear', String(e.year));
                params.set('endMonth', String(e.month));
                params.set('endDay', String(e.day));
            }
            const res = await fetch(getApiUrl(`freight-announcements/freight-ops-dashboard?${params}`), {
                headers: getAuthHeaders(),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(json.message || 'خطا در دریافت گزارش');
            setData(json);
            setActivePeriodId(periodId || null);
        } catch (err: any) {
            setError(err.message || 'خطا');
            setData(null);
        } finally {
            setLoading(false);
        }
    };

    const loadPeriods = async () => {
        const res = await fetch(getApiUrl('freight-announcements/freight-ops-dashboard/periods?offset=0&limit=200'), {
            headers: getAuthHeaders(),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) return;
        setPeriods(json.periods || []);
        setPeriodTotal(json.total || 0);
    };

    const runCompare = async (ids: string[]) => {
        if (ids.length < 2) {
            setCompare(null);
            return;
        }
        const res = await fetch(getApiUrl(`freight-announcements/freight-ops-dashboard/compare?ids=${ids.join(',')}`), {
            headers: getAuthHeaders(),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
            setError(json.message || 'خطا در مقایسه');
            return;
        }
        setCompare(json.items || []);
    };

    useEffect(() => {
        load();
        loadPeriods();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        if (!periodPickerOpen) return;
        const onDoc = (e: MouseEvent) => {
            if (!periodPickerRef.current?.contains(e.target as Node)) setPeriodPickerOpen(false);
        };
        document.addEventListener('mousedown', onDoc);
        return () => document.removeEventListener('mousedown', onDoc);
    }, [periodPickerOpen]);

    const filteredPeriods = useMemo(() => {
        const q = periodQuery.trim().replace(/ي/g, 'ی').replace(/ك/g, 'ک').toLowerCase();
        if (!q) return periods;
        return periods.filter((p) => {
            const name = String(p.periodName || '')
                .replace(/ي/g, 'ی')
                .replace(/ك/g, 'ک')
                .toLowerCase();
            const st = p.status === 'open' ? 'باز' : 'بایگانی';
            return name.includes(q) || st.includes(q);
        });
    }, [periods, periodQuery]);

    const pick = (obj: any) => (obj ? obj[fleet] || obj.all || [] : []);

    const details = useMemo(() => {
        const rows = (data?.details || []).filter((r: any) => r.lineKey === detailLine);
        const q = detailSearch.trim();
        const filtered = q
            ? rows.filter(
                  (r: any) =>
                      String(r.lastCity).includes(q) ||
                      String(r.province || '').includes(q) ||
                      String(r.vehicleType).includes(q)
              )
            : rows;
        const sorted = [...filtered].sort((a: any, b: any) => {
            const av = a[detailSort.key];
            const bv = b[detailSort.key];
            const cmp = typeof av === 'number' ? av - bv : String(av || '').localeCompare(String(bv || ''), 'fa');
            return detailSort.dir === 'asc' ? cmp : -cmp;
        });
        return sorted;
    }, [data, detailLine, detailSearch, detailSort]);

    const detailSummary = useMemo(() => {
        const trips = details.reduce((s: number, r: any) => s + (Number(r.trips) || 0), 0);
        const units = details.reduce((s: number, r: any) => s + (Number(r.units) || 0), 0);
        const freight = details.reduce((s: number, r: any) => s + (Number(r.totalFreight) || 0), 0);
        const byVehicle = new Map<string, number>();
        details.forEach((r: any) => {
            byVehicle.set(r.vehicleType, (byVehicle.get(r.vehicleType) || 0) + (Number(r.trips) || 0));
        });
        return {
            trips,
            units,
            freight,
            unitLabel: details[0]?.unitLabel || '',
            vehicles: [...byVehicle.entries()].sort((a, b) => b[1] - a[1]),
        };
    }, [details]);

    const sortedCats = useMemo(() => {
        const rows = [...(data?.vehicleCats || [])];
        const { key, dir } = catSort;
        rows.sort((a: any, b: any) => {
            const av = key === 'n' ? a.stats?.n : key === 'min' || key === 'median' || key === 'max' ? a.stats?.[key] : a[key];
            const bv = key === 'n' ? b.stats?.n : key === 'min' || key === 'median' || key === 'max' ? b.stats?.[key] : b[key];
            const cmp = typeof av === 'number' || typeof bv === 'number' ? (Number(av) || 0) - (Number(bv) || 0) : String(av || '').localeCompare(String(bv || ''), 'fa');
            return dir === 'asc' ? cmp : -cmp;
        });
        return rows;
    }, [data, catSort]);

    const mapPoints: MapPoint[] = data?.mapPoints || [];

    const openVehicleBreakdown = (grain: 'province' | 'city', name: string, provinceHint?: string) => {
        const rows = breakdownPlaceVehicles(mapPoints, fleet, grain, name, provinceHint);
        if (!rows.length) return;
        const label = grain === 'province' ? 'استان' : 'شهر';
        setPlaceBreakdown({ title: `${label} · ${name} · تفکیک لاین و دسته خودرو`, rows });
    };

    const lineVehicleMix = useMemo(
        () =>
            [
                { key: 'IceCream', label: 'بستنی' },
                { key: 'Dairy', label: 'پاستوریزه' },
                { key: 'Ambient', label: 'لبنیات-فروتلند' },
            ].map((line) => ({
                ...line,
                slices: vehicleMixByLine(mapPoints, fleet, line.key),
            })),
        [mapPoints, fleet]
    );

    const mergedVehicleCats = useMemo(() => distinctMergedVehicleCats(mapPoints), [mapPoints]);

    const loadingOrigins = (data?.loadingOrigins || []) as {
        origin: string;
        total: number;
        byCat: { vehicleCat: string; count: number; percent: number }[];
    }[];

    const loadingVehicleCatalog = useMemo(() => {
        const extra: string[] = [];
        for (const o of loadingOrigins) {
            for (const c of o.byCat) extra.push(c.vehicleCat);
        }
        return catalogVehicleCategories(mapPoints, extra);
    }, [mapPoints, loadingOrigins]);

    const drillRows = (data?.drillRows || []) as FreightDrillRow[];

    const openCatDrill = (opts: { title: string; vehicleCat: string; originCity?: string; lineKey?: string }) => {
        if (!opts.vehicleCat || opts.vehicleCat === '—') return;
        setCatDrill({ ...opts, page: 1 });
    };

    const catDrillRows = useMemo(() => {
        if (!catDrill) return [];
        return filterVehicleDrillRows(drillRows, fleet, {
            vehicleCat: catDrill.vehicleCat,
            originCity: catDrill.originCity,
            lineKey: catDrill.lineKey,
        });
    }, [catDrill, drillRows, fleet]);

    const pageSize = 20;
    const pageCount = Math.max(1, Math.ceil(details.length / pageSize));
    const pageRows = details.slice((detailPage - 1) * pageSize, detailPage * pageSize);

    const sortCol = (key: string) => {
        setDetailSort((s) => ({ key, dir: s.key === key && s.dir === 'desc' ? 'asc' : 'desc' }));
        setDetailPage(1);
    };

    const renderPie = (title: string, slices: { name: string; value: number; color: string }[]) => {
        const total = slices.reduce((s, x) => s + x.value, 0) || 1;
        return (
            <div className="flex items-center gap-2">
                <button type="button" className="shrink-0" onClick={() => setPieModal({ title, slices })} title="بزرگ‌نمایی">
                    <div className="w-[88px] h-[88px]">
                        <ResponsiveContainer>
                            <PieChart>
                                <Pie data={slices.filter((s) => s.value > 0)} dataKey="value" nameKey="name" innerRadius={22} outerRadius={40} stroke="#fff" strokeWidth={1}>
                                    {slices.map((s, i) => (
                                        <Cell key={i} fill={s.color} />
                                    ))}
                                </Pie>
                            </PieChart>
                        </ResponsiveContainer>
                    </div>
                </button>
                <div>
                    <div className="text-[11px] font-medium text-slate-700 mb-1">{title}</div>
                    {slices.map((s) => (
                        <div key={s.name} className="text-[11px] text-slate-600 leading-5">
                            <span className="inline-block w-2 h-2 rounded-full ml-1 align-middle" style={{ background: s.color }} />
                            {s.name}: {fa(s.value)}
                            <span className="text-slate-400"> ({fa(Math.round((s.value / total) * 1000) / 10)}٪)</span>
                        </div>
                    ))}
                </div>
            </div>
        );
    };

    const renderVehicleMixPie = (
        title: string,
        slices: { name: string; value: number; color: string }[],
        opts?: { lineKey?: string }
    ) => {
        const total = slices.reduce((s, x) => s + x.value, 0) || 1;
        if (!total) {
            return (
                <div className="border rounded-lg p-2">
                    <div className="text-[11px] font-medium text-slate-700 mb-1">{title}</div>
                    <p className="text-[11px] text-slate-400">داده‌ای نیست</p>
                </div>
            );
        }
        const active = slices.filter((s) => s.value > 0);
        const pickCat = (name: string, value: number) => {
            if (!value) return;
            openCatDrill({
                title: `دسته ${name} · ${title}`,
                vehicleCat: name,
                lineKey: opts?.lineKey,
            });
        };
        return (
            <div className="border rounded-lg p-2">
                <div className="text-[11px] font-medium text-slate-800 mb-1">{title}</div>
                <div className="flex items-start gap-2">
                    <div className="w-[100px] h-[100px] shrink-0 relative">
                        <ResponsiveContainer width="100%" height="100%">
                            <PieChart>
                                <Pie
                                    data={active}
                                    dataKey="value"
                                    nameKey="name"
                                    innerRadius={26}
                                    outerRadius={46}
                                    stroke="#fff"
                                    strokeWidth={1}
                                    style={{ cursor: 'pointer' }}
                                    onClick={(entry: { name?: string; value?: number }) => {
                                        if (entry?.name && entry.value) pickCat(entry.name, entry.value);
                                    }}
                                >
                                    {active.map((s, i) => (
                                        <Cell key={i} fill={s.color} />
                                    ))}
                                </Pie>
                            </PieChart>
                        </ResponsiveContainer>
                        <button
                            type="button"
                            className="absolute top-0 left-0 text-[9px] text-sky-700 bg-white/90 border rounded px-1"
                            onClick={() => setPieModal({ title, slices, lineKey: opts?.lineKey })}
                            title="بزرگ‌نمایی"
                        >
                            بزرگ
                        </button>
                    </div>
                    <div className="flex-1 min-w-0">
                        {slices.map((s) => (
                            <button
                                key={s.name}
                                type="button"
                                disabled={!s.value}
                                className={`block w-full text-right text-[11px] leading-5 ${
                                    s.value ? 'text-slate-600 hover:bg-sky-50 rounded' : 'text-slate-300'
                                }`}
                                onClick={() => pickCat(s.name, s.value)}
                            >
                                <span className="inline-block w-2 h-2 rounded-full ml-1 align-middle" style={{ background: s.color }} />
                                {s.name}:{' '}
                                <span className="tabular-nums">
                                    {fa(s.value)} خودرو
                                    <span className="text-slate-400"> ({fa(Math.round((s.value / total) * 1000) / 10)}٪)</span>
                                </span>
                            </button>
                        ))}
                    </div>
                </div>
            </div>
        );
    };

    return (
        <div className="space-y-4 text-sm">
            <div className="bg-white rounded-lg border p-3 flex flex-wrap gap-2 items-end justify-between">
                <div>
                    <h3 className="font-semibold text-slate-800">تخصیص و کرایه</h3>
                    <p className="text-[11px] text-slate-500">
                        دورهٔ بسته: ناوگان شرکتی از بایگانی مالی، شخصی از تخصیص همان بازه. دورهٔ باز یا تاریخ دستی: هر دو زنده.
                    </p>
                </div>
                <div className="flex flex-wrap gap-2 items-end">
                    <label className="text-[11px] text-slate-500">
                        از
                        <input
                            className="block border rounded px-2 py-1 w-[120px]"
                            value={startDate}
                            onChange={(e) => setStartDate(e.target.value.replace(/[^\d/]/g, '').slice(0, 10))}
                            dir="ltr"
                        />
                    </label>
                    <label className="text-[11px] text-slate-500">
                        تا
                        <input
                            className="block border rounded px-2 py-1 w-[120px]"
                            value={endDate}
                            onChange={(e) => setEndDate(e.target.value.replace(/[^\d/]/g, '').slice(0, 10))}
                            dir="ltr"
                        />
                    </label>
                    <button
                        type="button"
                        className="px-2 py-1 border rounded"
                        onClick={() => {
                            const r = getDefaultJalaliCycleRange();
                            setStartDate(r.fromSlash);
                            setEndDate(r.toSlash);
                            setActivePeriodId(null);
                            setCompare(null);
                        }}
                    >
                        دوره جاری
                    </button>
                    <button type="button" className="px-3 py-1 bg-sky-600 text-white rounded" onClick={() => load(null)} disabled={loading}>
                        {loading ? '...' : 'گزارش بگیر'}
                    </button>
                    <div className="flex gap-1">
                        {(['all', 'company', 'personal'] as Fleet[]).map((f) => (
                            <button
                                key={f}
                                type="button"
                                className={`px-2 py-1 rounded border text-xs ${fleet === f ? 'bg-teal-50 border-teal-600 text-teal-800' : ''}`}
                                onClick={() => setFleet(f)}
                            >
                                {f === 'all' ? 'همه' : f === 'company' ? 'شرکتی' : 'شخصی'}
                            </button>
                        ))}
                    </div>
                </div>
            </div>

            <div className="bg-amber-50/80 border border-amber-200 rounded-lg p-3 text-[11px] text-amber-950">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                        type="button"
                        className="font-medium text-sm text-amber-950"
                        onClick={() => setPrefsOpen((o) => !o)}
                    >
                        تنظیمات نمایش آمار (موقت)
                        <span className="text-amber-700 font-normal mr-1">{prefsOpen ? '▲' : '▼'}</span>
                    </button>
                    <span className="text-amber-800">
                        تیک «مخفی» = فعلاً نشان نده (کد و داده سر جای خود می‌ماند)
                    </span>
                </div>
                {prefsOpen ? (
                    <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {(
                            [
                                [
                                    'hideUnitAndWorkKmTables',
                                    'جداول توزیع کرایه واحد و تن‌کیلومتر / کارتن‌کیلومتر',
                                ],
                                ['hideRialPerUnitCharts', 'نمودارهای ریال به تن و ریال به کارتن'],
                                ['hideTonCartonKmCharts', 'نمودارهای تن‌کیلومتر و کارتن‌کیلومتر'],
                                ['hideDetailVolumeColumn', 'ستون حجم در جدول جزئیات کرایه'],
                            ] as const
                        ).map(([key, label]) => (
                            <label
                                key={key}
                                className="flex items-start gap-2 bg-white/70 border border-amber-100 rounded px-2 py-1.5 cursor-pointer"
                            >
                                <input
                                    type="checkbox"
                                    className="mt-0.5"
                                    checked={uiPrefs[key]}
                                    onChange={(e) => setUiHidePref(key, e.target.checked)}
                                />
                                <span>
                                    مخفی: {label}
                                </span>
                            </label>
                        ))}
                        <div className="sm:col-span-2 flex gap-2">
                            <button
                                type="button"
                                className="border border-amber-300 rounded px-2 py-1 bg-white"
                                onClick={resetUiPrefs}
                            >
                                بازگشت به پیش‌فرض (همه مخفی)
                            </button>
                        </div>
                    </div>
                ) : null}
            </div>

            <div className="bg-white border rounded-lg p-3">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                    <h3 className="font-medium text-sm">دوره‌های مالی · مقایسه</h3>
                    <span className="text-[11px] text-slate-500">
                        {pickedPeriods.length ? `${fa(pickedPeriods.length)} دوره انتخاب شده` : 'یک دوره = گزارش کامل · چند دوره = جدول مقایسه'}
                    </span>
                </div>
                <p className="text-[10px] text-slate-500 mb-2">
                    از فهرست بازشو جستجو کنید و تیک بزنید · {fa(periodTotal)} دوره از شهریور ۱۴۰۴
                </p>
                <div className="flex flex-wrap gap-2 items-start">
                    <div ref={periodPickerRef} className="relative min-w-[min(100%,22rem)] flex-1 max-w-xl">
                        <button
                            type="button"
                            className="w-full text-right border rounded-md px-3 py-2 bg-slate-50 hover:bg-white text-xs flex items-center justify-between gap-2"
                            onClick={() => setPeriodPickerOpen((o) => !o)}
                        >
                            <span className="truncate">
                                {pickedPeriods.length
                                    ? periods
                                          .filter((p) => pickedPeriods.includes(p.id))
                                          .map((p) => p.periodName)
                                          .join('، ')
                                    : 'انتخاب دوره…'}
                            </span>
                            <span className="text-slate-400 shrink-0">{periodPickerOpen ? '▴' : '▾'}</span>
                        </button>
                        {periodPickerOpen ? (
                            <div className="absolute z-30 mt-1 w-full rounded-md border bg-white shadow-lg">
                                <div className="p-2 border-b">
                                    <input
                                        autoFocus
                                        className="w-full border rounded px-2 py-1.5 text-xs"
                                        placeholder="جستجوی دوره (نام، باز، بایگانی)…"
                                        value={periodQuery}
                                        onChange={(e) => setPeriodQuery(e.target.value)}
                                    />
                                    <div className="flex gap-2 mt-1.5 text-[11px]">
                                        <button
                                            type="button"
                                            className="text-sky-700 hover:underline"
                                            onClick={() =>
                                                setPickedPeriods((cur) => {
                                                    const ids = filteredPeriods.map((p) => p.id);
                                                    const set = new Set(cur);
                                                    ids.forEach((id) => set.add(id));
                                                    return [...set];
                                                })
                                            }
                                        >
                                            تیک همهٔ نتایج
                                        </button>
                                        <button type="button" className="text-slate-500 hover:underline" onClick={() => setPickedPeriods([])}>
                                            پاک کردن انتخاب
                                        </button>
                                    </div>
                                </div>
                                <div className="max-h-64 overflow-y-auto p-1">
                                    {filteredPeriods.length ? (
                                        filteredPeriods.map((p) => {
                                            const on = pickedPeriods.includes(p.id);
                                            const open = p.status === 'open';
                                            return (
                                                <label
                                                    key={p.id}
                                                    className={`flex items-start gap-2 rounded px-2 py-1.5 text-[12px] cursor-pointer ${
                                                        on ? 'bg-sky-50' : 'hover:bg-slate-50'
                                                    }`}
                                                >
                                                    <input
                                                        type="checkbox"
                                                        className="mt-0.5 shrink-0"
                                                        checked={on}
                                                        onChange={() => {
                                                            setPickedPeriods((cur) =>
                                                                cur.includes(p.id) ? cur.filter((x) => x !== p.id) : [...cur, p.id]
                                                            );
                                                        }}
                                                    />
                                                    <span>
                                                        {p.periodName}
                                                        <span className="text-slate-400"> · {open ? 'باز' : 'بایگانی'}</span>
                                                    </span>
                                                </label>
                                            );
                                        })
                                    ) : (
                                        <div className="px-2 py-3 text-[11px] text-slate-500">دوره‌ای با این جستجو نیست</div>
                                    )}
                                </div>
                            </div>
                        ) : null}
                    </div>
                    <button
                        type="button"
                        className="px-3 py-2 bg-sky-600 text-white rounded-md text-xs shrink-0"
                        disabled={loading || pickedPeriods.length === 0}
                        onClick={() => {
                            setPeriodPickerOpen(false);
                            if (pickedPeriods.length === 1) {
                                setCompare(null);
                                load(pickedPeriods[0]);
                            } else {
                                runCompare(pickedPeriods);
                                load(pickedPeriods[0]);
                            }
                        }}
                    >
                        اعمال دوره‌ها
                    </button>
                </div>
                {data?.period && (
                    <p className="text-[11px] mt-2 text-slate-600">
                        گزارش فعال: {data.period.periodName} · شرکتی {data.companySource === 'archive' ? 'از بایگانی مالی' : 'زنده (دوره هنوز بسته نشده)'}
                    </p>
                )}
            </div>

            {compare && compare.length > 1 && (
                <div className="bg-white border rounded-lg overflow-auto">
                    <h3 className="px-3 pt-3 font-medium">مقایسه اعزام دوره‌ها</h3>
                    <p className="px-3 text-[10px] text-slate-500 pb-2">
                        شرکتی = ناوگان اختصاصی · شخصی = تخصیص شخصی/کرایه‌ای
                    </p>
                    <table className="w-full text-[11px] text-center min-w-[520px]">
                        <thead className="bg-slate-50">
                            <tr>
                                <th className="p-1 border" rowSpan={2}>
                                    لاین
                                </th>
                                {compare.map((c) => (
                                    <th key={c.id} className="p-1 border" colSpan={3}>
                                        {c.periodName}
                                        <div className="font-normal text-slate-400 text-[10px]">
                                            {c.companySource === 'archive' ? 'شرکتی از بایگانی' : 'زنده'}
                                        </div>
                                    </th>
                                ))}
                            </tr>
                            <tr>
                                {compare.map((c) => (
                                    <React.Fragment key={`${c.id}-sub`}>
                                        <th className="p-1 border text-[10px]">جمع اعزام</th>
                                        <th className="p-1 border text-[10px]">شرکتی</th>
                                        <th className="p-1 border text-[10px]">شخصی</th>
                                    </React.Fragment>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {['IceCream', 'Dairy', 'Ambient'].map((key) => (
                                <tr key={key}>
                                    <td className="p-1 border text-right pr-2">
                                        {compare[0]?.lines?.find((l: any) => l.lineKey === key)?.lineLabel}
                                    </td>
                                    {compare.map((c) => {
                                        const l = (c.lines || []).find((x: any) => x.lineKey === key);
                                        return (
                                            <React.Fragment key={c.id}>
                                                <td className="p-1 border tabular-nums">{fa(l?.totalAssignments)}</td>
                                                <td className="p-1 border tabular-nums">{fa(l?.companyCount)}</td>
                                                <td className="p-1 border tabular-nums">{fa(l?.personalCount)}</td>
                                            </React.Fragment>
                                        );
                                    })}
                                </tr>
                            ))}
                            <tr className="bg-sky-50 font-medium">
                                <td className="p-1 border text-right pr-2">جمع کل</td>
                                {compare.map((c) => (
                                    <React.Fragment key={c.id}>
                                        <td className="p-1 border tabular-nums">{fa(c.totals?.totalAssignments)}</td>
                                        <td className="p-1 border tabular-nums">{fa(c.totals?.companyCount)}</td>
                                        <td className="p-1 border tabular-nums">{fa(c.totals?.personalCount)}</td>
                                    </React.Fragment>
                                ))}
                            </tr>
                        </tbody>
                    </table>
                </div>
            )}

            {error && <div className="text-rose-700 bg-rose-50 border border-rose-200 rounded px-3 py-2">{error}</div>}

            {data && (
                <>
                    <div className="bg-white rounded-lg border overflow-auto">
                        <h3 className="px-3 pt-3 font-medium">آمار اعزام</h3>
                        <table className="w-full text-center text-xs">
                            <thead className="bg-slate-50">
                                <tr>
                                    <th className="p-2 border">لاین</th>
                                    <th className="p-2 border">مجموع</th>
                                    <th className="p-2 border">شخصی</th>
                                    <th className="p-2 border">شرکتی</th>
                                    <th className="p-2 border">٪ شخصی به کل</th>
                                    <th className="p-2 border">کرایه شخصی</th>
                                </tr>
                            </thead>
                            <tbody>
                                {(data.dispatchLines || []).map((row: any) => (
                                    <tr key={row.lineKey}>
                                        <td className="p-2 border">{row.lineLabel}</td>
                                        <td className="p-2 border tabular-nums">{fa(row.totalAssignments)}</td>
                                        <td className="p-2 border tabular-nums">{fa(row.personalCount)}</td>
                                        <td className="p-2 border tabular-nums">{fa(row.companyCount)}</td>
                                        <td className="p-2 border tabular-nums">{fa(row.personalToTotalPercent)}٪</td>
                                        <td className="p-2 border tabular-nums">{fa(row.personalFreightSum)}</td>
                                    </tr>
                                ))}
                                {data.totals && (
                                    <tr className="bg-sky-50 font-medium">
                                        <td className="p-2 border">جمع</td>
                                        <td className="p-2 border tabular-nums">{fa(data.totals.totalAssignments)}</td>
                                        <td className="p-2 border tabular-nums">{fa(data.totals.personalCount)}</td>
                                        <td className="p-2 border tabular-nums">{fa(data.totals.companyCount)}</td>
                                        <td className="p-2 border tabular-nums">{fa(data.totals.personalToTotalPercent)}٪</td>
                                        <td className="p-2 border tabular-nums">{fa(data.totals.personalFreightSum)}</td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-2 items-stretch">
                        {(data.dispatchLines || []).map((line: any) => {
                            const share = [
                                { name: 'شرکتی', value: line.share.company, color: SHARE_COLORS[0] },
                                { name: 'شخصی', value: line.share.personal, color: SHARE_COLORS[1] },
                            ];
                            const time = TIME_KEYS.map((k, i) => ({
                                name: k.name,
                                value: line.response[k.key] || 0,
                                color: TIME_COLORS[i],
                            }));
                            return (
                                <div key={line.lineKey} className="bg-white border rounded-lg p-2 flex flex-col gap-2 min-w-0">
                                    <div>
                                        <div className="font-medium">{line.lineLabel}</div>
                                        <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-600 mt-1">
                                            <span>مجموع {fa(line.totalAssignments)}</span>
                                            <span>
                                                شرکتی {fa(line.companyCount)}
                                                <span className="text-slate-400">
                                                    {' '}
                                                    ({fa(line.totalAssignments ? Math.round((line.companyCount / line.totalAssignments) * 1000) / 10 : 0)}٪)
                                                </span>
                                            </span>
                                            <span>
                                                شخصی {fa(line.personalCount)}
                                                <span className="text-slate-400">
                                                    {' '}
                                                    ({fa(line.personalToTotalPercent)}٪)
                                                </span>
                                            </span>
                                        </div>
                                    </div>
                                    <div className="flex flex-wrap gap-2 justify-between">
                                        {renderPie(`سهم تخصیص · ${line.lineLabel}`, share)}
                                        {renderPie(`زمان پاسخ · ${line.lineLabel}`, time)}
                                    </div>
                                </div>
                            );
                        })}
                    </div>

                    <div
                        className={`grid grid-cols-2 gap-2 ${uiPrefs.hideUnitAndWorkKmTables ? 'hidden' : ''}`}
                        aria-hidden={uiPrefs.hideUnitAndWorkKmTables}
                    >
                    <div className="bg-white border rounded-lg p-2 overflow-auto">
                        <h3 className="font-medium text-xs mb-0.5 text-center">توزیع کرایه واحد (ریال)</h3>
                        <p className="text-[10px] text-slate-500 mb-1 text-center">بستنی: ریال / کارتن · پاستوریزه و فروتلند: ریال / تن</p>
                        <table className="w-full text-[11px] text-center">
                            <thead>
                                <tr className="bg-slate-50">
                                    <th className="p-1 border">لاین</th>
                                    <th className="p-1 border">کمینه</th>
                                    <th className="p-1 border">۲۵٪ پایین</th>
                                    <th className="p-1 border">میانه</th>
                                    <th className="p-1 border">۲۵٪ بالا</th>
                                    <th className="p-1 border">بیشینه</th>
                                    <th className="p-1 border"></th>
                                </tr>
                            </thead>
                            <tbody>
                                {(data.unitStats || []).map((u: any) => (
                                    <StatsRow
                                        key={u.lineKey}
                                        label={`${u.lineLabel} (ریال/${u.unitLabel})`}
                                        stats={u.stats}
                                        unit={`ریال/${u.unitLabel}`}
                                        onEye={() =>
                                            setEye({
                                                title: `جزئیات کرایه واحد · ${u.lineLabel}`,
                                                min: u.extremes?.min,
                                                max: u.extremes?.max,
                                            })
                                        }
                                    />
                                ))}
                            </tbody>
                        </table>
                    </div>

                    <div className="bg-white border rounded-lg p-2 overflow-auto">
                        <h3 className="font-medium text-xs mb-0.5 text-center">کرایه هر تن‌کیلومتر / کارتن‌کیلومتر (ریال)</h3>
                        <p className="text-[10px] text-slate-500 mb-1 text-center">کرایه تور ÷ (تناژ به‌تن × کیلومتر یک‌طرفه) · بستنی با کارتن</p>
                        <table className="w-full text-[11px] text-center">
                            <thead>
                                <tr className="bg-slate-50">
                                    <th className="p-1 border">دانه</th>
                                    <th className="p-1 border">کمینه</th>
                                    <th className="p-1 border">۲۵٪ پایین</th>
                                    <th className="p-1 border">میانه</th>
                                    <th className="p-1 border">۲۵٪ بالا</th>
                                    <th className="p-1 border">بیشینه</th>
                                    <th className="p-1 border"></th>
                                </tr>
                            </thead>
                            <tbody>
                                <StatsRow
                                    label="استان · ریال / تن‌کیلومتر (پاستوریزه+فروتلند)"
                                    stats={data.workKm?.tonProvince?.stats}
                                    unit="ریال"
                                    onEye={() =>
                                        setEye({
                                            title: `ارزان‌ترین و گران‌ترین استان · ریال در تن‌کیلومتر`,
                                            min: data.workKm?.tonProvince?.extremes?.min,
                                            max: data.workKm?.tonProvince?.extremes?.max,
                                        })
                                    }
                                />
                                <StatsRow
                                    label="شهر · ریال / تن‌کیلومتر (پاستوریزه+فروتلند)"
                                    stats={data.workKm?.tonCity?.stats}
                                    unit="ریال"
                                    onEye={() =>
                                        setEye({
                                            title: `ارزان‌ترین و گران‌ترین شهر · ریال در تن‌کیلومتر`,
                                            min: data.workKm?.tonCity?.extremes?.min,
                                            max: data.workKm?.tonCity?.extremes?.max,
                                        })
                                    }
                                />
                                <StatsRow
                                    label="استان · ریال / کارتن‌کیلومتر (بستنی)"
                                    stats={data.workKm?.cartonProvince?.stats}
                                    unit="ریال"
                                    onEye={() =>
                                        setEye({
                                            title: `ارزان‌ترین و گران‌ترین استان · ریال در کارتن‌کیلومتر`,
                                            min: data.workKm?.cartonProvince?.extremes?.min,
                                            max: data.workKm?.cartonProvince?.extremes?.max,
                                        })
                                    }
                                />
                            </tbody>
                        </table>
                    </div>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 items-start">
                    <div className="bg-white border rounded-lg overflow-auto min-w-0">
                        <h3 className="px-2 pt-2 font-medium text-xs text-center">کرایه تور (ریال) بر حسب دسته خودرو</h3>
                        <p className="text-[10px] text-slate-500 text-center mb-1">خود کرایه اعلام‌بار · بدون تقسیم بر تن یا کارتن</p>
                        <table className="w-full text-[11px] text-center">
                            <thead>
                                <tr className="bg-slate-50">
                                    {[
                                        ['vehicleCat', 'دسته'],
                                        ['lineLabel', 'لاین'],
                                        ['min', 'کمینه (ریال)'],
                                        ['median', 'میانه (ریال)'],
                                        ['max', 'بیشینه (ریال)'],
                                        ['n', 'نمونه'],
                                    ].map(([k, l]) => (
                                        <th key={k} className="p-1 border">
                                            <button
                                                type="button"
                                                onClick={() => setCatSort((s) => ({ key: k, dir: s.key === k && s.dir === 'asc' ? 'desc' : 'asc' }))}
                                            >
                                                {l}
                                                {catSort.key === k ? (catSort.dir === 'asc' ? ' ↑' : ' ↓') : ''}
                                            </button>
                                        </th>
                                    ))}
                                    <th className="p-1 border"></th>
                                </tr>
                            </thead>
                            <tbody>
                                {sortedCats.map((c: any, i: number) => {
                                    const prev = sortedCats[i - 1];
                                    const split = i === 0 || prev?.vehicleCat !== c.vehicleCat;
                                    const band = [...new Set(sortedCats.map((x: any) => x.vehicleCat))].indexOf(c.vehicleCat) % 2 === 0;
                                    return (
                                        <React.Fragment key={`${c.vehicleCat}-${c.lineKey}`}>
                                        {split && (
                                            <tr>
                                                <td colSpan={7} className="bg-slate-700 text-white text-right px-2 py-1 text-[11px]">
                                                    {c.vehicleCat}
                                                </td>
                                            </tr>
                                        )}
                                        <tr className={band ? 'bg-amber-50' : 'bg-white'}>
                                            <td className="p-1 border font-medium">{c.vehicleCat}</td>
                                            <td className="p-1 border">{c.lineLabel}</td>
                                            <td className="p-1 border">{fa(c.stats?.min)}</td>
                                            <td className="p-1 border">{fa(c.stats?.median)}</td>
                                            <td className="p-1 border">{fa(c.stats?.max)}</td>
                                            <td className="p-1 border">{fa(c.stats?.n)}</td>
                                            <td className="p-1 border">
                                                <button
                                                    type="button"
                                                    className="text-sky-700"
                                                    onClick={() =>
                                                        setEye({
                                                            title: `کرایه تور · ${c.vehicleCat} · ${c.lineLabel}`,
                                                            min: c.extremes?.min,
                                                            max: c.extremes?.max,
                                                            stats: c.stats,
                                                        })
                                                    }
                                                >
                                                    جزئیات
                                                </button>
                                            </td>
                                        </tr>
                                        </React.Fragment>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                    <div className="bg-white border rounded-lg p-3 min-w-0 space-y-2">
                        <h3 className="font-medium text-xs text-center text-slate-800">ترکیب دسته خودرو · به تفکیک لاین</h3>
                        <p className="text-[10px] text-slate-500 text-center mb-1">
                            کشنده و مینی‌تریلی با تریلی یک دسته · تعداد سپس درصد
                        </p>
                        {lineVehicleMix.map((line) => renderVehicleMixPie(`لاین ${line.label}`, line.slices, { lineKey: line.key }))}
                    </div>
                    </div>

                    <h3 className="font-medium">مقصد آخر · تعداد خودرو</h3>
                    <FreightHeatMap
                        points={mapPoints}
                        fleet={fleet}
                        onPlaceClick={(grain, name, province) => openVehicleBreakdown(grain, name, province)}
                    />
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <BarBlock
                            title="تعداد خودرو · همه لاین‌ها · استان"
                            items={pick(data.charts?.vehiclesProvince)}
                            onZoom={() => setZoom({ title: 'تعداد خودرو · همه لاین‌ها · استان', items: pick(data.charts?.vehiclesProvince), valueKey: 'count' })}
                            onRowClick={(name) => openVehicleBreakdown('province', name)}
                        />
                        <BarBlock
                            title="تعداد خودرو · همه لاین‌ها · شهر"
                            items={pick(data.charts?.vehiclesCity)}
                            onZoom={() => setZoom({ title: 'تعداد خودرو · همه لاین‌ها · شهر', items: pick(data.charts?.vehiclesCity), valueKey: 'count' })}
                            onRowClick={(name) => openVehicleBreakdown('city', name)}
                        />
                    </div>

                    <div className="bg-white border rounded-lg p-3">
                        <h3 className="font-medium text-sm text-slate-800 mb-2">رتبهٔ استان و شهر · بر حسب دسته خودرو</h3>
                        <div className="flex flex-wrap items-center gap-2 mb-2">
                            <div className="flex rounded-lg border overflow-hidden text-[11px]">
                                <button
                                    type="button"
                                    className={`px-3 py-1.5 ${vehicleRankTab === 'local' ? 'bg-sky-600 text-white' : 'bg-white text-slate-700 hover:bg-slate-50'}`}
                                    onClick={() => setVehicleRankTab('local')}
                                >
                                    سهم در خود استان/شهر
                                </button>
                                <button
                                    type="button"
                                    className={`px-3 py-1.5 border-r ${vehicleRankTab === 'national' ? 'bg-sky-600 text-white' : 'bg-white text-slate-700 hover:bg-slate-50'}`}
                                    onClick={() => setVehicleRankTab('national')}
                                >
                                    سهم از کل کشور
                                </button>
                            </div>
                            <p className="text-[10px] text-slate-500 flex-1 min-w-[12rem]">
                                {vehicleRankTab === 'local' ? (
                                    <>
                                        مثلاً اگر ۹۰٪ بارهای سیستان تریلی باشد، بالای لیست تریلی می‌آید · حداقل{' '}
                                        {fa(VEHICLE_RANK_MIN_PLACE_TOTAL)} بار در استان/شهر
                                    </>
                                ) : (
                                    <>بیشترین تعداد این دسته نسبت به کل همان دسته در کل کشور · مرتب از زیاد به کم</>
                                )}{' '}
                                · تریلی = کشنده + مینی‌تریلی + تریلی
                            </p>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            {mergedVehicleCats.map((cat) => {
                                const rankFn =
                                    vehicleRankTab === 'local'
                                        ? rankPlacesForVehicleCatLocalShare
                                        : rankPlacesForVehicleCatNationalShare;
                                const provRows = rankFn(mapPoints, fleet, cat, 'province');
                                const cityRows = rankFn(mapPoints, fleet, cat, 'city');
                                const fmtOpt = (r: { name: string; count: number; pct: number; placeTotal?: number }) =>
                                    vehicleRankTab === 'local'
                                        ? `${r.name} · ${fa(r.count)} ${cat} از ${fa(r.placeTotal ?? 0)} بار · ${fa(r.pct)}٪`
                                        : `${r.name} · ${fa(r.count)} بار · ${fa(r.pct)}٪ از کل ${cat}`;
                                return (
                                    <div key={cat} className="border rounded-lg p-2 bg-slate-50/50">
                                        <h4 className="text-[12px] font-semibold text-slate-800 mb-2">{cat}</h4>
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                            <label className="text-[10px] text-slate-500 block">
                                                استان
                                                <select className="mt-0.5 w-full border rounded px-2 py-1 text-[11px] bg-white" size={Math.min(8, Math.max(3, provRows.length))}>
                                                    {provRows.length === 0 ? (
                                                        <option>—</option>
                                                    ) : (
                                                        provRows.map((r) => (
                                                            <option key={r.name} value={r.name}>
                                                                {fmtOpt(r)}
                                                            </option>
                                                        ))
                                                    )}
                                                </select>
                                            </label>
                                            <label className="text-[10px] text-slate-500 block">
                                                شهر
                                                <select className="mt-0.5 w-full border rounded px-2 py-1 text-[11px] bg-white" size={Math.min(8, Math.max(3, cityRows.length))}>
                                                    {cityRows.length === 0 ? (
                                                        <option>—</option>
                                                    ) : (
                                                        cityRows.map((r) => (
                                                            <option key={r.name} value={r.name}>
                                                                {fmtOpt(r)}
                                                            </option>
                                                        ))
                                                    )}
                                                </select>
                                            </label>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    {loadingOrigins.length > 0 && (
                        <div className="bg-white border rounded-lg p-3">
                            <h3 className="font-medium text-sm text-slate-800 mb-1">محل بارگیری · سهم دسته خودرو</h3>
                            <p className="text-[11px] text-slate-500 mb-3">درصد هر دسته در مبدأ بارگیری (کشنده/مینی‌تریلی/تریلی یکی)</p>
                            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-3">
                                {loadingOrigins.slice(0, 24).map((o) => (
                                    <LoadingOriginPieCard
                                        key={o.origin}
                                        origin={o.origin}
                                        total={o.total}
                                        byCat={o.byCat}
                                        catalog={loadingVehicleCatalog}
                                        faFmt={fa}
                                        onExpand={(title, slices) =>
                                            setPieModal({ title, slices, originCity: o.origin })
                                        }
                                        onCategoryPick={(vehicleCat) =>
                                            openCatDrill({
                                                title: `دسته ${vehicleCat} · محل بارگیری ${o.origin}`,
                                                vehicleCat,
                                                originCity: o.origin,
                                            })
                                        }
                                    />
                                ))}
                            </div>
                        </div>
                    )}
                    <div
                        className={`grid grid-cols-1 md:grid-cols-3 gap-3 ${uiPrefs.hideRialPerUnitCharts ? 'hidden' : ''}`}
                        aria-hidden={uiPrefs.hideRialPerUnitCharts}
                    >
                        <BarBlock title="کرایه ریال/تن پاستوریزه · شهر" items={data.charts?.dairyTonByCity || []} valueKey="value" onZoom={() => setZoom({ title: 'کرایه ریال/تن پاستوریزه', items: data.charts?.dairyTonByCity || [], valueKey: 'value' })} />
                        <BarBlock title="کرایه ریال/تن فروتلند · شهر" items={data.charts?.ambientTonByCity || []} valueKey="value" onZoom={() => setZoom({ title: 'کرایه ریال/تن فروتلند', items: data.charts?.ambientTonByCity || [], valueKey: 'value' })} />
                        <BarBlock title="کرایه ریال/کارتن بستنی · شهر" items={data.charts?.iceCartonByCity || []} valueKey="value" onZoom={() => setZoom({ title: 'کرایه ریال/کارتن بستنی', items: data.charts?.iceCartonByCity || [], valueKey: 'value' })} />
                    </div>
                    <div
                        className={`grid grid-cols-1 md:grid-cols-2 gap-3 ${uiPrefs.hideTonCartonKmCharts ? 'hidden' : ''}`}
                        aria-hidden={uiPrefs.hideTonCartonKmCharts}
                    >
                        <BarBlock title="تن‌کیلومتر استان · پاستوریزه + فروتلند" items={pick(data.charts?.tonKmProvince)} valueKey="value" onZoom={() => setZoom({ title: 'تن‌کیلومتر استان · پاستوریزه + فروتلند', items: pick(data.charts?.tonKmProvince), valueKey: 'value' })} />
                        <BarBlock title="تن‌کیلومتر شهر · پاستوریزه + فروتلند" items={pick(data.charts?.tonKmCity)} valueKey="value" onZoom={() => setZoom({ title: 'تن‌کیلومتر شهر · پاستوریزه + فروتلند', items: pick(data.charts?.tonKmCity), valueKey: 'value' })} />
                        <BarBlock title="کارتن‌کیلومتر استان · بستنی" items={pick(data.charts?.cartonKmProvince)} valueKey="value" onZoom={() => setZoom({ title: 'کارتن‌کیلومتر استان · بستنی', items: pick(data.charts?.cartonKmProvince), valueKey: 'value' })} />
                        <BarBlock title="کارتن‌کیلومتر شهر · بستنی" items={pick(data.charts?.cartonKmCity)} valueKey="value" onZoom={() => setZoom({ title: 'کارتن‌کیلومتر شهر · بستنی', items: pick(data.charts?.cartonKmCity), valueKey: 'value' })} />
                    </div>

                    <div className="bg-white border rounded-lg p-3">
                        <h3 className="font-medium mb-2">جدول جزئیات کرایه</h3>
                        <div className="flex flex-wrap gap-2 mb-2">
                            {[
                                { k: 'IceCream', l: 'بستنی' },
                                { k: 'Dairy', l: 'پاستوریزه' },
                                { k: 'Ambient', l: 'فروتلند' },
                            ].map((x) => (
                                <button
                                    key={x.k}
                                    type="button"
                                    className={`px-2 py-1 rounded border text-xs ${detailLine === x.k ? 'bg-sky-50 border-sky-600' : ''}`}
                                    onClick={() => {
                                        setDetailLine(x.k);
                                        setDetailPage(1);
                                    }}
                                >
                                    {x.l}
                                </button>
                            ))}
                            <input
                                className="border rounded px-2 py-1 text-xs"
                                placeholder="شهر، استان یا نوع خودرو"
                                value={detailSearch}
                                onChange={(e) => {
                                    setDetailSearch(e.target.value);
                                    setDetailPage(1);
                                }}
                            />
                        </div>
                        <div className="mb-2 rounded border bg-slate-50 px-2 py-1.5 text-[11px] text-slate-700 flex flex-wrap gap-x-4 gap-y-1">
                            <span>ردیف {fa(details.length)}</span>
                            <span>سفر {fa(detailSummary.trips)}</span>
                            {!uiPrefs.hideDetailVolumeColumn ? (
                                <span>
                                    جمع {detailSummary.unitLabel || 'حجم'}{' '}
                                    {fa(Math.round(detailSummary.units * 10) / 10)}
                                </span>
                            ) : null}
                            <span>جمع کرایه {fa(detailSummary.freight)} ریال</span>
                            <span>
                                خودرو: {detailSummary.vehicles.map(([name, n]) => `${name} ${fa(n)}`).join(' · ') || '—'}
                            </span>
                        </div>
                        <div className="overflow-auto">
                            <table className="w-full text-xs">
                                <thead>
                                    <tr className="bg-slate-50">
                                        {detailColumns.map(([k, l]) => (
                                            <th key={k} className="p-1 border text-center">
                                                <button type="button" onClick={() => sortCol(k)}>
                                                    {l}
                                                </button>
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {pageRows.map((r: any, i: number) => (
                                        <tr key={i}>
                                            {detailColumns.map(([k]) => (
                                                <td key={k} className="p-1 border text-center">
                                                    {k === 'vehicleType' || k === 'province' || k === 'lastCity'
                                                        ? r[k]
                                                        : fa(r[k])}
                                                </td>
                                            ))}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        <div className="flex justify-end gap-2 mt-2 text-xs">
                            <button type="button" className="border rounded px-2" disabled={detailPage <= 1} onClick={() => setDetailPage((p) => p - 1)}>
                                قبلی
                            </button>
                            <span>
                                {fa(detailPage)} / {fa(pageCount)} · {fa(details.length)} ردیف
                            </span>
                            <button type="button" className="border rounded px-2" disabled={detailPage >= pageCount} onClick={() => setDetailPage((p) => p + 1)}>
                                بعدی
                            </button>
                        </div>
                    </div>
                </>
            )}

            {eye && (
                <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => setEye(null)}>
                    <div className="bg-white rounded-lg p-4 w-full max-w-3xl max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
                        <div className="flex justify-between mb-3">
                            <h4 className="font-medium">{eye.title}</h4>
                            <button type="button" onClick={() => setEye(null)}>
                                بستن
                            </button>
                        </div>
                        {eye.stats && (
                            <table className="w-full text-[11px] text-center mb-3">
                                <thead>
                                    <tr className="bg-slate-50">
                                        <th className="p-1 border">کمینه</th>
                                        <th className="p-1 border">۲۵٪ پایین</th>
                                        <th className="p-1 border">میانه</th>
                                        <th className="p-1 border">۲۵٪ بالا</th>
                                        <th className="p-1 border">بیشینه</th>
                                        <th className="p-1 border">نمونه</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    <tr>
                                        <td className="p-1 border">{fa(eye.stats.min)}</td>
                                        <td className="p-1 border">{fa(eye.stats.q1)}</td>
                                        <td className="p-1 border">{fa(eye.stats.median)}</td>
                                        <td className="p-1 border">{fa(eye.stats.q3)}</td>
                                        <td className="p-1 border">{fa(eye.stats.max)}</td>
                                        <td className="p-1 border">{fa(eye.stats.n)}</td>
                                    </tr>
                                </tbody>
                            </table>
                        )}
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <TourCard title="کمینه" t={eye.min} />
                            <TourCard title="بیشینه" t={eye.max} />
                        </div>
                    </div>
                </div>
            )}

            {pieModal && (
                <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => setPieModal(null)}>
                    <div className="bg-white rounded-xl p-6 w-[min(720px,94vw)] max-h-[92vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
                        <div className="flex justify-between items-center mb-4">
                            <h4 className="font-medium text-base">{pieModal.title}</h4>
                            <button type="button" className="text-sm border rounded px-2 py-0.5" onClick={() => setPieModal(null)}>
                                بستن
                            </button>
                        </div>
                        <p className="text-[11px] text-slate-500 text-center mb-2">روی هر دسته کلیک کنید · فهرست بارها</p>
                        {(() => {
                            const slices = pieModal.slices;
                            const active = slices.filter((s) => s.value > 0);
                            const total = slices.reduce((s, x) => s + x.value, 0) || 1;
                            const drillFromSlice = (name: string, value: number) => {
                                if (!value) return;
                                setPieModal(null);
                                openCatDrill({
                                    title: `دسته ${name} · ${pieModal.title}`,
                                    vehicleCat: name,
                                    originCity: pieModal.originCity,
                                    lineKey: pieModal.lineKey,
                                });
                            };
                            return (
                                <div className="flex flex-col items-center gap-4">
                                    <div className="w-[320px] h-[320px]">
                                        <ResponsiveContainer width="100%" height="100%">
                                            <PieChart>
                                                <Pie
                                                    data={active}
                                                    dataKey="value"
                                                    nameKey="name"
                                                    innerRadius={88}
                                                    outerRadius={140}
                                                    stroke="#fff"
                                                    strokeWidth={2}
                                                    style={{ cursor: 'pointer' }}
                                                    onClick={(entry: { name?: string; value?: number }) => {
                                                        if (entry?.name && entry.value) drillFromSlice(entry.name, entry.value);
                                                    }}
                                                >
                                                    {active.map((s, i) => (
                                                        <Cell key={i} fill={s.color} />
                                                    ))}
                                                </Pie>
                                            </PieChart>
                                        </ResponsiveContainer>
                                    </div>
                                    <div className="text-sm text-center space-y-1 w-full max-w-md">
                                        {slices.map((s) => (
                                            <button
                                                key={s.name}
                                                type="button"
                                                disabled={!s.value}
                                                className={`block w-full text-slate-700 py-0.5 rounded ${
                                                    s.value ? 'hover:bg-sky-50' : 'opacity-40'
                                                }`}
                                                onClick={() => drillFromSlice(s.name, s.value)}
                                            >
                                                <span className="inline-block w-2.5 h-2.5 rounded-full ml-1 align-middle" style={{ background: s.color }} />
                                                {s.name}: {fa(s.value)}
                                                <span className="text-slate-400"> ({fa(Math.round((s.value / total) * 1000) / 10)}٪)</span>
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            );
                        })()}
                    </div>
                </div>
            )}

            {catDrill && (
                <VehicleCategoryDrillModal
                    title={catDrill.title}
                    rows={catDrillRows}
                    page={catDrill.page}
                    onPage={(p) => setCatDrill((prev) => (prev ? { ...prev, page: p } : prev))}
                    onClose={() => setCatDrill(null)}
                    faFmt={fa}
                />
            )}

            {placeBreakdown && (
                <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => setPlaceBreakdown(null)}>
                    <div className="bg-white rounded-xl p-4 w-[min(720px,94vw)] max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
                        <div className="flex justify-between items-center mb-3">
                            <h4 className="font-medium text-sm">{placeBreakdown.title}</h4>
                            <button type="button" className="text-sm border rounded px-2 py-0.5" onClick={() => setPlaceBreakdown(null)}>
                                بستن
                            </button>
                        </div>
                        <table className="w-full text-[11px] text-center border">
                            <thead>
                                <tr className="bg-slate-50">
                                    <th className="p-1 border">لاین</th>
                                    <th className="p-1 border">دسته خودرو</th>
                                    <th className="p-1 border">تعداد</th>
                                    <th className="p-1 border">سهم</th>
                                </tr>
                            </thead>
                            <tbody>
                                {placeBreakdown.rows.map((r, i) => (
                                    <tr key={i} className="odd:bg-white even:bg-slate-50/80">
                                        <td className="p-1 border">{r.lineLabel}</td>
                                        <td className="p-1 border">{r.vehicleCat}</td>
                                        <td className="p-1 border tabular-nums">{fa(r.count)}</td>
                                        <td className="p-1 border tabular-nums">{fa(r.pct)}٪</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {zoom && (
                <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => setZoom(null)}>
                    <div className="bg-white rounded-lg p-4 w-full max-w-3xl max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
                        <div className="flex justify-between mb-2">
                            <h4 className="font-medium">{zoom.title}</h4>
                            <button type="button" onClick={() => setZoom(null)}>
                                بستن
                            </button>
                        </div>
                        <BarBlock title="" items={zoom.items} valueKey={zoom.valueKey} />
                    </div>
                </div>
            )}
        </div>
    );
};

export default FreightOpsDashboardTab;
