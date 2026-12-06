/** دستهٔ نمایشی داشبورد تخصیص — کشنده، مینی‌تریلی و تریلی یک گروه «تریلی» */
export function mergeFreightVehicleCategory(cat: string): string {
    const t = String(cat || '')
        .replace(/ي/g, 'ی')
        .replace(/ك/g, 'ک')
        .trim();
    if (!t || t === 'نامشخص') return 'نامشخص';
    if (t.includes('مینی تک')) return 'مینی تک';
    if (t.includes('کشنده') || t.includes('مینی تریلی') || t === 'تریلی' || t.includes('تریلی')) return 'تریلی';
    return t;
}

export const VEHICLE_MIX_COLORS = [
    '#0369a1',
    '#ea580c',
    '#059669',
    '#7c3aed',
    '#db2777',
    '#ca8a04',
    '#64748b',
    '#0d9488',
    '#b45309',
    '#4f46e5',
];

export type FleetFilter = 'all' | 'company' | 'personal';

export type FreightMapPoint = {
    province: string;
    city: string;
    lineKey: string;
    lineLabel: string;
    vehicleCat: string;
    kind: 'company' | 'personal';
    count: number;
};

function normPlace(name: string) {
    return String(name || '')
        .replace(/^استان\s+/, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function fleetOk(fleet: FleetFilter, kind: 'company' | 'personal') {
    if (fleet === 'company') return kind === 'company';
    if (fleet === 'personal') return kind === 'personal';
    return true;
}

export function breakdownPlaceVehicles(
    points: FreightMapPoint[],
    fleet: FleetFilter,
    grain: 'province' | 'city',
    placeName: string,
    provinceHint?: string
): { lineLabel: string; vehicleCat: string; count: number; pct: number }[] {
    const agg = new Map<string, { lineLabel: string; vehicleCat: string; count: number }>();
    let total = 0;
    const target = normPlace(placeName);
    for (const p of points || []) {
        if (!fleetOk(fleet, p.kind)) continue;
        const match =
            grain === 'province'
                ? normPlace(p.province) === target
                : normPlace(p.city) === target &&
                  (!provinceHint || normPlace(p.province) === normPlace(provinceHint));
        if (!match) continue;
        const vehicleCat = mergeFreightVehicleCategory(p.vehicleCat);
        const k = `${p.lineKey}::${vehicleCat}`;
        if (!agg.has(k)) agg.set(k, { lineLabel: p.lineLabel, vehicleCat, count: 0 });
        const row = agg.get(k)!;
        row.count += p.count;
        total += p.count;
    }
    return [...agg.values()]
        .map((r) => ({
            ...r,
            pct: total ? Math.round((r.count / total) * 1000) / 10 : 0,
        }))
        .sort((a, b) => b.count - a.count || a.lineLabel.localeCompare(b.lineLabel, 'fa'));
}

export function vehicleMixByLine(
    points: FreightMapPoint[],
    fleet: FleetFilter,
    lineKey: string
): { name: string; value: number; color: string }[] {
    const byCat = new Map<string, number>();
    for (const p of points || []) {
        if (p.lineKey !== lineKey || !fleetOk(fleet, p.kind)) continue;
        const cat = mergeFreightVehicleCategory(p.vehicleCat);
        byCat.set(cat, (byCat.get(cat) || 0) + p.count);
    }
    return [...byCat.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([name, value], i) => ({
            name,
            value,
            color: VEHICLE_MIX_COLORS[i % VEHICLE_MIX_COLORS.length],
        }));
}

export type VehicleRankRow = {
    name: string;
    count: number;
    pct: number;
    /** کل بار همان استان/شهر — فقط در رتبهٔ سهم محلی */
    placeTotal?: number;
};

/** حداقل کل بار در استان/شهر برای ورود به رتبهٔ سهم محلی */
export const VEHICLE_RANK_MIN_PLACE_TOTAL = 5;

/** سهم این دسته از کل بارهای همان استان/شهر در کشور (مرتب: بیشترین تعداد) */
export function rankPlacesForVehicleCatNationalShare(
    points: FreightMapPoint[],
    fleet: FleetFilter,
    vehicleCat: string,
    grain: 'province' | 'city'
): VehicleRankRow[] {
    const mergedTarget = mergeFreightVehicleCategory(vehicleCat);
    const map = new Map<string, number>();
    let total = 0;
    for (const p of points || []) {
        if (!fleetOk(fleet, p.kind)) continue;
        if (mergeFreightVehicleCategory(p.vehicleCat) !== mergedTarget) continue;
        const name = grain === 'province' ? p.province : p.city;
        map.set(name, (map.get(name) || 0) + p.count);
        total += p.count;
    }
    return [...map.entries()]
        .map(([name, count]) => ({
            name,
            count,
            pct: total ? Math.round((count / total) * 1000) / 10 : 0,
        }))
        .sort((a, b) => b.count - a.count);
}

/** چند درصد از بارهای همان استان/شهر این دسته است — مرتب: بیشترین درصد محلی */
export function rankPlacesForVehicleCatLocalShare(
    points: FreightMapPoint[],
    fleet: FleetFilter,
    vehicleCat: string,
    grain: 'province' | 'city',
    minPlaceTotal = VEHICLE_RANK_MIN_PLACE_TOTAL
): VehicleRankRow[] {
    const mergedTarget = mergeFreightVehicleCategory(vehicleCat);
    const placeTotals = new Map<string, number>();
    const catCounts = new Map<string, number>();
    for (const p of points || []) {
        if (!fleetOk(fleet, p.kind)) continue;
        const name = grain === 'province' ? p.province : p.city;
        placeTotals.set(name, (placeTotals.get(name) || 0) + p.count);
        if (mergeFreightVehicleCategory(p.vehicleCat) === mergedTarget) {
            catCounts.set(name, (catCounts.get(name) || 0) + p.count);
        }
    }
    return [...placeTotals.entries()]
        .filter(([, placeTotal]) => placeTotal >= minPlaceTotal)
        .map(([name, placeTotal]) => {
            const count = catCounts.get(name) || 0;
            return {
                name,
                count,
                placeTotal,
                pct: placeTotal ? Math.round((count / placeTotal) * 1000) / 10 : 0,
            };
        })
        .filter((r) => r.count > 0)
        .sort((a, b) => b.pct - a.pct || b.count - a.count);
}

/** @deprecated استفاده از rankPlacesForVehicleCatNationalShare */
export function rankPlacesForVehicleCat(
    points: FreightMapPoint[],
    fleet: FleetFilter,
    vehicleCat: string,
    grain: 'province' | 'city'
): VehicleRankRow[] {
    return rankPlacesForVehicleCatNationalShare(points, fleet, vehicleCat, grain);
}

export function distinctMergedVehicleCats(points: FreightMapPoint[]): string[] {
    const s = new Set<string>();
    for (const p of points || []) {
        s.add(mergeFreightVehicleCategory(p.vehicleCat));
    }
    return [...s].filter((x) => x !== 'نامشخص').sort((a, b) => a.localeCompare(b, 'fa'));
}

/** ترتیب ثابت نمایش دسته‌ها در نمودار محل بارگیری */
export const VEHICLE_CAT_ORDER = ['تریلی', 'ده‌چرخ', 'تک', 'جفت', 'مینی تک', 'خاور'];

export function vehicleCategoryColor(cat: string, fallbackIndex = 0): string {
    const idx = VEHICLE_CAT_ORDER.indexOf(cat);
    const i = idx >= 0 ? idx : fallbackIndex;
    return VEHICLE_MIX_COLORS[i % VEHICLE_MIX_COLORS.length];
}

export function catalogVehicleCategories(points: FreightMapPoint[], extraCats: string[] = []): string[] {
    const s = new Set<string>(distinctMergedVehicleCats(points));
    for (const n of extraCats) {
        if (n && n !== 'نامشخص') s.add(n);
    }
    return [...s].sort((a, b) => {
        const ia = VEHICLE_CAT_ORDER.indexOf(a);
        const ib = VEHICLE_CAT_ORDER.indexOf(b);
        if (ia >= 0 && ib >= 0) return ia - ib;
        if (ia >= 0) return -1;
        if (ib >= 0) return 1;
        return a.localeCompare(b, 'fa');
    });
}

export type FreightDrillDestination = {
    city?: string;
    representativeName?: string;
    representativeType?: string | null;
    lisCode?: string;
    brandType?: string;
    deliveryDate?: string;
    unloadTime?: string;
    tonnage?: number;
};

export type FreightDrillRow = {
    lineKey: string;
    lineLabel: string;
    loadingDate: string;
    originCity: string;
    vehicleCat: string;
    representativeName?: string;
    representativeType?: string | null;
    destinations?: FreightDrillDestination[];
    sortCity: string;
    personal: boolean;
};

function normOrigin(name: string) {
    return String(name || '').replace(/\s+/g, ' ').trim();
}

export function filterVehicleDrillRows(
    rows: FreightDrillRow[],
    fleet: FleetFilter,
    filter: { vehicleCat: string; originCity?: string; lineKey?: string }
): FreightDrillRow[] {
    const cat = mergeFreightVehicleCategory(filter.vehicleCat);
    const origin = filter.originCity ? normOrigin(filter.originCity) : null;
    return (rows || [])
        .filter((r) => {
            if (fleet === 'company' && r.personal) return false;
            if (fleet === 'personal' && !r.personal) return false;
            if (r.vehicleCat !== cat) return false;
            if (origin && normOrigin(r.originCity) !== origin) return false;
            if (filter.lineKey && r.lineKey !== filter.lineKey) return false;
            return true;
        })
        .sort((a, b) => String(a.sortCity || '').localeCompare(String(b.sortCity || ''), 'fa'));
}

export function slicesForLoadingOrigin(
    byCat: { vehicleCat: string; count: number }[],
    catalog: string[]
): { name: string; value: number; color: string }[] {
    const map = new Map(byCat.map((c) => [c.vehicleCat, c.count]));
    return catalog.map((name, i) => ({
        name,
        value: map.get(name) || 0,
        color: vehicleCategoryColor(name, i),
    }));
}