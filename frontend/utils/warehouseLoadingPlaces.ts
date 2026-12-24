import { FreightAnnouncement, FreightLineType } from '../types';

const PLACE_ALIAS_GROUPS = [
    ['شهرلبنیات', 'شهر لبنیات', 'کارخانه شهرلبنیات', 'شهرلبنیات میهن'],
    ['پاندا', 'کارخانه پاندا'],
    ['امین زاده', 'امین‌زاده', 'سردخانه امین زاده', 'سردخانه امین‌زاده'],
    ['گلفام', 'انبار گلفام'],
    ['شهرنوشیدنی', 'شهر نوشیدنی', 'فروتلند', 'شهر نوشیدنی فروتلند'],
    ['کارخانه میهن'],
    ['انبار مرکزی', 'انبار مرکزی میهن'],
];

function cityKey(value?: string | null) {
    return String(value || '')
        .trim()
        .replace(/\s+/g, '')
        .replace(/ي/g, 'ی')
        .replace(/ك/g, 'ک')
        .replace(/‌/g, '');
}

function aliasGroupKey(value?: string | null) {
    const n = cityKey(value);
    if (!n) return '';
    for (const group of PLACE_ALIAS_GROUPS) {
        if (group.some((g) => {
            const k = cityKey(g);
            return k && (n === k || n.includes(k) || k.includes(n));
        })) {
            return cityKey(group[0]);
        }
    }
    return n;
}

export function placesMatch(a?: string | null, b?: string | null) {
    const x = cityKey(a);
    const y = cityKey(b);
    if (!x || !y) return false;
    if (x === y) return true;
    if (aliasGroupKey(a) && aliasGroupKey(a) === aliasGroupKey(b)) return true;
    return x.includes(y) || y.includes(x);
}

export function parseOriginPlaces(originCity?: string | null, loadingType?: string | null) {
    const raw = String(originCity || '').trim();
    if (!raw) return [] as string[];
    const parts = raw.split(/\s+و\s+/).map((p) => p.trim()).filter(Boolean);
    if (loadingType === 'double' && parts.length >= 2) return [parts[0], parts[1]];
    if (parts.length >= 2) return [parts[0], parts[1]];
    return [raw];
}

export function isIceCreamAnnouncement(ann: Pick<FreightAnnouncement, 'lineType'>) {
    const line = String(ann.lineType || '');
    return line === FreightLineType.IceCream || line === 'IceCream' || line === 'بستنی' || line === 'Basteni';
}

export function isDoubleIceCreamLoading(ann: Pick<FreightAnnouncement, 'lineType' | 'originCity' | 'loadingType'>) {
    if (!isIceCreamAnnouncement(ann)) return false;
    return parseOriginPlaces(ann.originCity, ann.loadingType).length >= 2 || ann.loadingType === 'double';
}

export function displayLoadingStatus(
    ann: Pick<
        FreightAnnouncement,
        'lineType' | 'originCity' | 'loadingType' | 'loadingStatus' | 'loadingStatus2'
    >
) {
    if (!isDoubleIceCreamLoading(ann)) return ann.loadingStatus || null;
    const s1 = ann.loadingStatus || '';
    const s2 = ann.loadingStatus2 || '';
    if (s1 === 'completed' && s2 === 'completed') return 'completed';
    if (s1 === 'in_progress' || s2 === 'in_progress' || s1 === 'completed' || s2 === 'completed') {
        return 'in_progress';
    }
    return null;
}

export function warehouseMatchesPlace(
    wh: { city?: string; name?: string },
    place: string
) {
    return placesMatch(wh.city, place) || placesMatch(wh.name, place);
}
