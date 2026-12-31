import { Destination, Driver, FreightAnnouncement, FreightAnnouncementStatus, FreightLineType, PersonalDriver, Vehicle } from '../types';
import { formatPlateNumber, jalaliCalendarDayDiff, toTimestamp, coerceToDate, formatJalaliDateTime, formatBillOfLadingDateDisplay } from './jalali';
import { isDoubleIceCreamLoading, parseOriginPlaces } from './warehouseLoadingPlaces';

/** نوع نماینده — همیشه فارسی برای UI و اکسل */
export function formatRepresentativeType(value?: string | null): string {
    if (!value) return '-';
    const v = String(value).trim().toLowerCase();
    if (v === 'distributor' || v === 'distribution' || v === 'پخش') return 'پخش';
    if (v === 'depot' || v === 'دپو') return 'دپو';
    if (v === 'organizational' || v === 'سازمانی') return 'سازمانی';
    if (v === 'agent' || v === 'representative' || v === 'نماینده') return 'نماینده';
    if (value === 'پخش' || value === 'نماینده' || value === 'دپو' || value === 'سازمانی') return value;
    return String(value);
}

export const DAIRY_DESTINATION_PRODUCT_OPTIONS = ['تخم مرغ دارد', 'پک پرسنل دارد', 'نوشیدنی دارد'] as const;

/** محصولات مقصد — فقط تب لبنیات-فروتلند (Ambient) */
export const AMBIENT_DESTINATION_PRODUCT_OPTIONS = [
    'لبنیات',
    'آبمیوه',
    'پانلا',
    'آلینوس',
    'نوشیدنی',
] as const;

export function formatDestinationBrandTypeLabel(
    dest?: Pick<Destination, 'brandType'> | null
): string {
    if (!dest?.brandType) return '-';
    return dest.brandType === 'double' ? 'دو برند' : 'تک برند';
}

export function formatDestinationBrandLabel(
    dest?: Pick<Destination, 'brandType' | 'brand' | 'brand2'> | null
): string {
    if (!dest) return '-';
    const primary = (dest.brand || '').trim();
    if (dest.brandType === 'double') {
        const secondary = (dest.brand2 || '').trim();
        if (primary && secondary) return `${primary} و ${secondary}`;
        return primary || secondary || '-';
    }
    return primary || '-';
}

export function formatDestinationProductsLabel(
    dest?: Pick<Destination, 'products'> | null
): string {
    const items = dest?.products;
    if (!Array.isArray(items) || items.length === 0) return '-';
    return items.join('، ');
}

/** جمع محصولات یکتا از همه مقاصد اعلام‌بار (برای ستون جداول) */
export function formatAnnouncementDestinationProductsLabel(
    ann?: Pick<FreightAnnouncement, 'destinations'> | null
): string {
    const seen = new Set<string>();
    const ordered: string[] = [];
    for (const dest of ann?.destinations || []) {
        const items = dest?.products;
        if (!Array.isArray(items)) continue;
        for (const raw of items) {
            const label = String(raw || '').trim();
            if (!label || seen.has(label)) continue;
            seen.add(label);
            ordered.push(label);
        }
    }
    return ordered.length > 0 ? ordered.join('، ') : '-';
}

/**
 * ادغام مقاصد پس از refresh.
 * هویت مقصد فقط با id یکتای دیتابیس است — شهر/تناژ/LIS یکسان ≠ یک مقصد.
 * fuzzy فقط وقتی id نیست (دادهٔ ناقص/قدیمی) استفاده می‌شود.
 */
export function mergeAnnouncementDestinations(
    previous?: Destination[] | null,
    incoming?: Destination[] | null
): Destination[] {
    if (!incoming?.length) return previous || [];
    if (!previous?.length) return dedupeDestinationsById(incoming);

    const prevById = new Map<string, Destination>();
    for (const p of previous) {
        if (p.id) prevById.set(p.id, p);
    }
    const usedPrevIds = new Set<string>();

    const mergeOne = (prev: Destination | undefined, next: Destination): Destination => {
        if (!prev) return next;
        const nextProducts = Array.isArray(next.products) ? next.products : [];
        const prevProducts = Array.isArray(prev.products) ? prev.products : [];
        return {
            ...prev,
            ...next,
            id: next.id || prev.id,
            city: (next.city || '').trim() || prev.city,
            representativeName: (next.representativeName || '').trim() || prev.representativeName,
            representativeType: next.representativeType || prev.representativeType,
            lisCode: (next.lisCode || '').trim() || prev.lisCode,
            brand: (next.brand || '').trim() || prev.brand,
            brand2: (next.brand2 || '').trim() || prev.brand2,
            brandType: next.brandType || prev.brandType,
            products: nextProducts.length > 0 ? nextProducts : prevProducts,
            deliveryDate: next.deliveryDate || prev.deliveryDate,
            loadingDate: next.loadingDate || prev.loadingDate,
            platformArrivalTime: next.platformArrivalTime || prev.platformArrivalTime,
            unloadTime: next.unloadTime || prev.unloadTime,
            tonnage: next.tonnage ?? prev.tonnage,
            freightCost: next.freightCost ?? prev.freightCost,
            cargoValue: next.cargoValue ?? prev.cargoValue,
            originalCreatedByUserId: next.originalCreatedByUserId || prev.originalCreatedByUserId,
            originalCreatorFullName: next.originalCreatorFullName || prev.originalCreatorFullName,
            originalCreatorUsername: next.originalCreatorUsername || prev.originalCreatorUsername,
        };
    };

    const resolvePrevious = (next: Destination): Destination | undefined => {
        // ۱) فقط تطبیق با id یکتا
        if (next.id) {
            const byId = prevById.get(next.id);
            if (byId?.id && !usedPrevIds.has(byId.id)) {
                usedPrevIds.add(byId.id);
                return byId;
            }
            // id جدید/ناشناخته — مقصد جدا؛ با شهر+تناژ به مقصد دیگر نچسبان
            return undefined;
        }

        // ۲) بدون id: فقط برای دادهٔ ناقص، fuzzy محتاطانه
        const looseKey = destinationFingerprint(next);
        for (const p of previous) {
            if (!p.id || usedPrevIds.has(p.id)) continue;
            // مقصدهای دارای id را با fingerprint به nextِ بدون-id فقط وقتی next واقعاً id ندارد وصل کن
            if (destinationFingerprint(p) === looseKey) {
                usedPrevIds.add(p.id);
                return p;
            }
        }
        return undefined;
    };

    return dedupeDestinationsById(incoming).map((d) => mergeOne(resolvePrevious(d), d));
}

/** اثر انگشت فقط وقتی id نداریم — هرگز جایگزین id نمی‌شود */
function destinationFingerprint(d: Destination): string {
    const city = (d.city || '').trim().toLowerCase();
    const tonnage = d.tonnage != null && d.tonnage !== '' ? String(d.tonnage) : '';
    const delivery = String(d.deliveryDate || '').trim();
    const lis = (d.lisCode || '').trim().toLowerCase();
    const rep = (d.representativeName || '').trim().toLowerCase();
    const platform = String(d.platformArrivalTime || '').trim();
    return `${city}|${tonnage}|${delivery}|${lis}|${rep}|${platform}`;
}

function destinationRichnessScore(d: Destination): number {
    let score = 0;
    if ((d.lisCode || '').trim()) score += 4;
    if ((d.representativeName || '').trim()) score += 2;
    if (Array.isArray(d.products) && d.products.length > 0) score += 2;
    if ((d.brand || '').trim()) score += 1;
    if (d.deliveryDate) score += 1;
    if (d.platformArrivalTime) score += 1;
    return score;
}

/** حذف تکرار فقط روی id یکسان؛ بدون id با fingerprint کامل */
function dedupeDestinationsById(destinations: Destination[]): Destination[] {
    const bestById = new Map<string, Destination>();
    const withoutId: Destination[] = [];

    for (const d of destinations) {
        if (!d.id) {
            withoutId.push(d);
            continue;
        }
        const cur = bestById.get(d.id);
        if (!cur || destinationRichnessScore(d) > destinationRichnessScore(cur)) {
            bestById.set(d.id, d);
        }
    }

    const result: Destination[] = [];
    const seenIds = new Set<string>();
    for (const d of destinations) {
        if (!d.id) continue;
        if (seenIds.has(d.id)) continue;
        seenIds.add(d.id);
        result.push(bestById.get(d.id)!);
    }

    if (withoutId.length === 0) return result;

    const bestByFp = new Map<string, Destination>();
    for (const d of withoutId) {
        const fp = destinationFingerprint(d);
        const cur = bestByFp.get(fp);
        if (!cur || destinationRichnessScore(d) > destinationRichnessScore(cur)) {
            bestByFp.set(fp, d);
        }
    }
    const seenFp = new Set<string>();
    for (const d of withoutId) {
        const fp = destinationFingerprint(d);
        if (seenFp.has(fp)) continue;
        seenFp.add(fp);
        result.push(bestByFp.get(fp)!);
    }
    return result;
}

export function formatDairyDestinationColumnLines(
    destinations: Destination[] | undefined,
    field: 'brandType' | 'lisCode' | 'products' | 'brand'
): string {
    if (!Array.isArray(destinations) || destinations.length === 0) return '-';
    const lines = destinations.map((dest, index) => {
        let value = '-';
        if (field === 'brandType') value = formatDestinationBrandTypeLabel(dest);
        else if (field === 'lisCode') value = dest.lisCode?.trim() || '-';
        else if (field === 'products') value = formatDestinationProductsLabel(dest);
        else value = formatDestinationBrandLabel(dest);
        return `${index + 1}: ${value}`;
    });
    return lines.join(' | ');
}

/** نوع بارگیری بستنی — تک مبدا / دو مبدا (فقط از فیلد loading_type یا مبدا با « و ») */
export function formatLoadingType(
    value?: string | null,
    ann?: Pick<FreightAnnouncement, 'originCity'>
): string {
    const raw = String(value || '').trim();
    const v = raw.toLowerCase();
    if (v === 'double' || raw.includes('دو مبدا')) return 'دو مبدا بارگیری';
    if (v === 'single' || raw.includes('تک مبدا')) return 'تک مبدا';

    const origin = (ann?.originCity || '').trim();
    if (origin.includes(' و ')) return 'دو مبدا بارگیری';

    return 'تک مبدا';
}

const EXCEL_EN_FA: Record<string, string> = {
    distributor: 'پخش',
    distribution: 'پخش',
    depot: 'دپو',
    organizational: 'سازمانی',
    agent: 'نماینده',
    representative: 'نماینده',
    single: 'تک مبدا',
    double: 'دو مبدا بارگیری',
    low: 'کم اهمیت',
    normal: 'عادی',
    high: 'فوری',
    urgent: 'فوری',
    open: 'باز',
    'in progress': 'در حال بررسی',
    in_progress: 'در حال بررسی',
    closed: 'بسته شده',
    resolved: 'پاسخ داده شده',
    company: 'شرکتی',
    personal: 'شخصی',
    stage1: 'مرحله ۱',
    stage2: 'مرحله ۲',
    hybrid: 'هیبرید',
    manual: 'دستی',
    auto: 'خودکار',
    semi_auto: 'نیمه‌خودکار',
};

/** تبدیل مقادیر انگلیسی رایج به فارسی در خروجی اکسل */
export function localizeExcelValue(value: unknown): string | number {
    if (value === null || value === undefined) return '';
    if (typeof value === 'number' && !Number.isNaN(value)) return value;
    const raw = String(value).trim();
    if (!raw) return '';
    const key = raw.toLowerCase();
    if (EXCEL_EN_FA[key]) return EXCEL_EN_FA[key];
    if (key.includes('distributor')) return 'پخش';
    if (key === 'agent') return 'نماینده';
    return raw;
}

/** روزهای اعلام‌بار پاستوریزه (شیت عملیاتی؛ جدا از تاریخ بارگیری) */
export const ANNOUNCEMENT_WEEK_DAYS = [
    'شنبه',
    'یکشنبه',
    'دوشنبه',
    'سه‌شنبه',
    'چهارشنبه',
    'پنج‌شنبه',
    'جمعه',
] as const;

export type AnnouncementWeekDay = (typeof ANNOUNCEMENT_WEEK_DAYS)[number];

/** زیرتب برای اعلام‌بارهای قدیمی بدون «اعلام بار روز» */
export const ANNOUNCEMENT_WEEK_DAY_UNASSIGNED = '__unassigned__' as const;
export type DairyWeekDayTab = AnnouncementWeekDay | typeof ANNOUNCEMENT_WEEK_DAY_UNASSIGNED;

export function normalizeAnnouncementWeekDay(value: unknown): AnnouncementWeekDay | '' {
    let raw = String(value ?? '')
        .trim()
        .replace(/ي/g, 'ی')
        .replace(/ك/g, 'ک');
    if (raw === 'سه شنبه') raw = 'سه‌شنبه';
    if (raw === 'پنج شنبه') raw = 'پنج‌شنبه';
    return (ANNOUNCEMENT_WEEK_DAYS as readonly string[]).includes(raw)
        ? (raw as AnnouncementWeekDay)
        : '';
}

export function getAnnouncementWeekDay(ann: { announcementWeekDay?: string | null } | null | undefined): AnnouncementWeekDay | '' {
    return normalizeAnnouncementWeekDay(ann?.announcementWeekDay);
}

export function dairyWeekDayTabLabel(tab: DairyWeekDayTab): string {
    return tab === ANNOUNCEMENT_WEEK_DAY_UNASSIGNED ? 'بدون روز' : tab;
}

export function dairyArrangementStateId(weekDay: DairyWeekDayTab | '' | null | undefined): string {
    const day = normalizeAnnouncementWeekDay(weekDay);
    if (day) return `Dairy:${day}`;
    if (weekDay === ANNOUNCEMENT_WEEK_DAY_UNASSIGNED) return 'Dairy:__unassigned__';
    return 'Dairy';
}

/** تب مجزا برای تخصیص شخصی بدون شماره بارنامه */
export const PENDING_BILL_OF_LADING_TAB = '__pending_bill_of_lading__' as const;
export type TransportLiveTab = FreightLineType | typeof PENDING_BILL_OF_LADING_TAB;

export function isPendingBillOfLadingTab(tab: TransportLiveTab): tab is typeof PENDING_BILL_OF_LADING_TAB {
    return tab === PENDING_BILL_OF_LADING_TAB;
}

/** همه شهرهای مقصد برای نمایش در جدول (یک یا چند مقصد) */
export function getDestinationCitiesLabel(
    ann: Pick<FreightAnnouncement, 'destinations'> | null | undefined
): string {
    const cities = (ann?.destinations || [])
        .map((d: Destination) => (d.city || '').trim())
        .filter(Boolean);
    return cities.length > 0 ? cities.join('، ') : '-';
}

/** نام کارمند(ان) اعلام‌کننده — بر اساس مالک واقعی هر مقصد (original_created_by)، نه فقط created_by ردیف میزبان */
export function getAnnouncementCreatorLabel(ann: any): string {
    const names: string[] = [];
    const seen = new Set<string>();

    const addCreator = (label: string | null | undefined, key: string | null | undefined) => {
        const trimmed = String(label || '').trim();
        const id = key != null && String(key).trim() !== '' ? String(key) : trimmed;
        if (trimmed && id && !seen.has(id)) {
            seen.add(id);
            names.push(trimmed);
        }
    };

    const annCreatorLabel =
        ann?.creator_full_name || ann?.creatorFullName || ann?.creator_username || ann?.creatorUsername;
    const annCreatorKey =
        ann?.creator_user_id || ann?.creatorUserId || ann?.created_by_user_id || ann?.createdByUserId || annCreatorLabel;

    const destinations = ann?.destinations || [];
    if (destinations.length > 0) {
        for (const d of destinations) {
            const destLabel =
                d.originalCreatorFullName ||
                d.original_creator_full_name ||
                d.originalCreatorUsername ||
                d.original_creator_username ||
                annCreatorLabel;
            const destKey =
                d.originalCreatedByUserId ||
                d.original_created_by_user_id ||
                d.original_creator_user_id ||
                annCreatorKey;
            addCreator(destLabel, destKey);
        }
    } else {
        addCreator(annCreatorLabel, annCreatorKey);
    }

    if (names.length > 0) return names.join('، ');

    const aggregated = String(ann?.destination_creator_names || ann?.destinationCreatorNames || '').trim();
    if (aggregated) return aggregated;

    return ann?.creator_full_name || ann?.creator_username || '-';
}

function isAgentRepresentativeType(value?: string | null): boolean {
    if (!value) return false;
    const v = String(value).trim().toLowerCase();
    return v === 'agent' || v === 'representative' || v === 'نماینده';
}

function resolveDestinationRepTypeRaw(
    ann: Pick<FreightAnnouncement, 'representativeType'>,
    dest: Pick<Destination, 'representativeType'>
): string | null | undefined {
    return dest.representativeType || ann.representativeType;
}

function resolveDestinationRepDisplayLabel(
    ann: Pick<FreightAnnouncement, 'representativeType' | 'representativeName'>,
    dest: Pick<Destination, 'representativeType' | 'representativeName'>
): string {
    const rawType = resolveDestinationRepTypeRaw(ann, dest);
    const typeLabel = formatRepresentativeType(rawType);

    if (isAgentRepresentativeType(rawType)) {
        const name = (dest.representativeName || ann.representativeName || '').trim();
        return name || '-';
    }

    if (typeLabel !== '-') return typeLabel;
    return '';
}

function resolveDestinationRepTypeLabel(
    ann: Pick<FreightAnnouncement, 'representativeType' | 'representativeName'>,
    dest: Pick<Destination, 'representativeType' | 'representativeName'>
): string {
    return resolveDestinationRepDisplayLabel(ann, dest);
}

/** برچسب مقصد فشرده — برای نماینده نام نماینده، برای پخش/دپو همان نوع */
export { resolveDestinationRepTypeLabel, resolveDestinationRepDisplayLabel };

/** برچسب نوع/نام نماینده برای ستون مقاصد فشرده */
export function formatDestinationRepCompactSegment(
    ann: Pick<FreightAnnouncement, 'representativeType' | 'representativeName'>,
    dest: Pick<Destination, 'representativeType' | 'representativeName'>
): string {
    const name = (dest.representativeName || ann.representativeName || '').trim();
    const rawType = resolveDestinationRepTypeRaw(ann, dest);
    const typeLabel = formatRepresentativeType(rawType);
    if (isAgentRepresentativeType(rawType)) {
        return name || (typeLabel !== '-' ? typeLabel : '-');
    }
    if (name) return name;
    return typeLabel !== '-' ? typeLabel : '-';
}

/** یک خط مقصد فشرده پاستوریزه: فقط فیلدهای پر؛ بدون خط‌تیرهٔ خالی */
export function formatDairyCompactDestinationLine(
    ann: Pick<FreightAnnouncement, 'representativeType' | 'representativeName' | 'loadingDate' | 'platformArrivalTime'>,
    dest: Destination,
    index: number
): string {
    const city = (dest.city || '').trim();
    const tonnage = dest.tonnage ? formatTonnageKgFromRaw(dest.tonnage) : '';
    const cityPart =
        city
            ? tonnage && tonnage !== '-'
                ? `${city} (${tonnage})`
                : city
            : tonnage && tonnage !== '-'
              ? `(${tonnage})`
              : '';

    const destLoading = String(dest.loadingDate || '').trim();
    const loadingDateLabel = destLoading
        ? destLoading
        : ann.loadingDate
          ? formatBillOfLadingDateDisplay(ann.loadingDate)
          : '';
    const loadingTimeLabel = String(
        dest.platformArrivalTime || ann.platformArrivalTime || ''
    ).trim();
    const loadingPart = [
        loadingDateLabel !== '-' ? loadingDateLabel : '',
        loadingTimeLabel ? `(ساعت ${loadingTimeLabel})` : '',
    ]
        .filter(Boolean)
        .join(' ');

    const parts = [
        cityPart,
        formatDestinationRepCompactSegment(ann, dest),
        formatDestinationBrandLabel(dest),
        (dest.lisCode || '').trim(),
        formatDestinationProductsLabel(dest),
        loadingPart,
    ].filter((p) => {
        const s = String(p || '').trim();
        return s !== '' && s !== '-';
    });

    const body = parts.join(' · ');
    return body ? `${index + 1}- ${body}` : `${index + 1}-`;
}

/** متن چندخطی مقاصد فشرده پاستوریزه — برای اکسل (هر مقصد یک خط؛ Excel wrap) */
export function formatDairyCompactDestinationsText(
    ann: Pick<FreightAnnouncement, 'representativeType' | 'representativeName' | 'destinations' | 'loadingDate' | 'platformArrivalTime'>
): string {
    const destinations = ann.destinations || [];
    if (!destinations.length) return '-';
    return destinations.map((d, i) => formatDairyCompactDestinationLine(ann, d, i)).join('\n');
}

/** ستون اکسل فشرده پاستوریزه: کرایه هر مقصد با شماره‌گذاری در یک سلول */
export const DAIRY_DEST_FREIGHT_EXCEL_HEADER = 'کرایه مقاصد';

export function formatDairyDestinationFreightCostsText(
    ann: Pick<FreightAnnouncement, 'destinations'> | null | undefined
): string {
    const destinations = ann?.destinations || [];
    if (!destinations.length) return '';
    return destinations
        .map((d, i) => {
            const n = Number(d?.freightCost) || 0;
            const amount = n > 0 ? n.toLocaleString('fa-IR') : '—';
            return `${i + 1}) ${amount}`;
        })
        .join('\n');
}

/** بین ستون مقاصد و ارزش بار در اکسل فشرده پاستوریزه — همیشه در همین جا قرار می‌گیرد */
export function insertDairyCompactFreightExcelColumn(headers: string[]): string[] {
    const next = headers.filter((h) => h !== DAIRY_DEST_FREIGHT_EXCEL_HEADER);
    const destIdx = next.findIndex(
        (h) =>
            h === 'مقاصد و تایم بارگیری' ||
            h === 'مقاصد' ||
            (typeof h === 'string' &&
                h.includes('مقاصد') &&
                (h.includes('تایم') || h.includes('بارگیری')))
    );
    const cargoIdx = next.findIndex((h) => typeof h === 'string' && h.includes('ارزش بار'));
    let insertAt = next.length;
    if (destIdx >= 0) {
        insertAt = cargoIdx > destIdx ? cargoIdx : destIdx + 1;
    } else if (cargoIdx >= 0) {
        insertAt = cargoIdx;
    }
    next.splice(insertAt, 0, DAIRY_DEST_FREIGHT_EXCEL_HEADER);
    return next;
}

/** ته جدول اکسل فشرده/کامل پاستوریزه: زمان‌های ثبت‌شده توسط انباردار */
export const WAREHOUSE_LOADING_START_EXCEL_HEADER = 'زمان شروع بارگیری';
export const WAREHOUSE_LOADING_END_EXCEL_HEADER = 'زمان پایان بارگیری';
export const WAREHOUSE_LOADING_DURATION_EXCEL_HEADER = 'مدت زمان بارگیری با انباردار';
export const WAREHOUSE_DOCK_EXCEL_HEADER = 'شماره سکو';
export const WAREHOUSE_RECEIVER_EXCEL_HEADER = 'حواله گیر';

export const WAREHOUSE_LOADING_EXCEL_HEADERS = [
    WAREHOUSE_LOADING_START_EXCEL_HEADER,
    WAREHOUSE_LOADING_END_EXCEL_HEADER,
    WAREHOUSE_LOADING_DURATION_EXCEL_HEADER,
    WAREHOUSE_DOCK_EXCEL_HEADER,
    WAREHOUSE_RECEIVER_EXCEL_HEADER,
] as const;

export function isWarehouseLoadingExcelHeader(header: string): boolean {
    return (WAREHOUSE_LOADING_EXCEL_HEADERS as readonly string[]).includes(header);
}

export function appendWarehouseLoadingExcelHeaders(headers: string[]): void {
    for (const h of WAREHOUSE_LOADING_EXCEL_HEADERS) {
        if (!headers.includes(h)) headers.push(h);
    }
}

export function formatWarehouseLoadingDuration(
    startedAt?: string | null,
    endedAt?: string | null
): string {
    if (!startedAt || !endedAt) return '';
    const start = coerceToDate(startedAt);
    const end = coerceToDate(endedAt);
    if (!start || !end) return '';
    const sec = Math.floor((end.getTime() - start.getTime()) / 1000);
    if (!Number.isFinite(sec) || sec < 0) return '';
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function warehouseLoadingExcelValues(
    ann: Pick<
        FreightAnnouncement,
        'loadingStartedAt' | 'loadingEndedAt' | 'dockNumber' | 'remittanceReceiverName'
    > | null | undefined
): [string, string, string, string, string] {
    const startRaw = formatJalaliDateTime(ann?.loadingStartedAt);
    const endRaw = formatJalaliDateTime(ann?.loadingEndedAt);
    const dock =
        ann?.dockNumber != null && String(ann.dockNumber).trim() !== ''
            ? String(ann.dockNumber)
            : '';
    return [
        !startRaw || startRaw === '-' ? '' : startRaw,
        !endRaw || endRaw === '-' ? '' : endRaw,
        formatWarehouseLoadingDuration(ann?.loadingStartedAt, ann?.loadingEndedAt),
        dock,
        (ann?.remittanceReceiverName || '').trim(),
    ];
}

function warehouseExcelClock(raw?: string | null): string {
    const text = formatJalaliDateTime(raw);
    return !text || text === '-' ? '' : text;
}

function labeledWarehouseSlot(place: string, value: string): string {
    if (!value) return '';
    return place ? `${place}: ${value}` : value;
}

/** اکسل بستنی: همان ۵ ستون انبار پاستوریزه؛ بارگیری دو مرحله زمان هر دو انبار را می‌نویسد */
export function iceCreamWarehouseLoadingExcelValues(
    ann: Pick<
        FreightAnnouncement,
        | 'lineType'
        | 'originCity'
        | 'loadingType'
        | 'loadingStartedAt'
        | 'loadingEndedAt'
        | 'loadingStartedAt2'
        | 'loadingEndedAt2'
        | 'dockNumber'
        | 'remittanceReceiverName'
    > | null | undefined
): [string, string, string, string, string] {
    const base = warehouseLoadingExcelValues(ann);
    if (!ann || !isDoubleIceCreamLoading(ann)) return base;
    const places = parseOriginPlaces(ann.originCity, ann.loadingType);
    const first = places[0] || '';
    const second = places[1] || '';
    const start2 = warehouseExcelClock(ann.loadingStartedAt2);
    const end2 = warehouseExcelClock(ann.loadingEndedAt2);
    const duration2 = formatWarehouseLoadingDuration(ann.loadingStartedAt2, ann.loadingEndedAt2);
    const joinSlots = (a: string, b: string) => [a, b].filter(Boolean).join(' | ');
    return [
        joinSlots(labeledWarehouseSlot(first, base[0]), labeledWarehouseSlot(second, start2)),
        joinSlots(labeledWarehouseSlot(first, base[1]), labeledWarehouseSlot(second, end2)),
        joinSlots(labeledWarehouseSlot(first, base[2]), labeledWarehouseSlot(second, duration2)),
        base[3],
        base[4],
    ];
}

/** برچسب مقصد در تخصیص کرایه: نوع/نام نماینده + شعبه (شهر) */
export function formatAssignmentDestinationFreightCaption(
    ann: Pick<FreightAnnouncement, 'representativeType' | 'representativeName'>,
    dest: Pick<Destination, 'city' | 'tonnage' | 'representativeType' | 'representativeName'>,
    index: number
): string {
    const city = String(dest.city || '').trim();
    const rawType = dest.representativeType || ann.representativeType;
    const typeLabel = formatRepresentativeType(rawType);
    const name = String(dest.representativeName || '').trim();
    let who = '';
    if (isAgentRepresentativeType(rawType)) {
        who = name || (typeLabel !== '-' ? typeLabel : '');
    } else {
        who = typeLabel !== '-' ? typeLabel : name;
    }
    const identity = [who, city].filter(Boolean).join(' ') || `مقصد ${index + 1}`;
    const tonnage = dest.tonnage != null && String(dest.tonnage).trim() !== ''
        ? formatTonnageKgFromRaw(dest.tonnage)
        : '';
    const tonnagePart = tonnage && tonnage !== '-' ? ` (${tonnage} کیلوگرم)` : '';
    return `مقصد ${index + 1}: ${identity}${tonnagePart}`;
}

/** ستون «مقاصد» فشرده — خروجی اکسل؛ چندمقصدی زیر هم مثل UI */
export function formatCompactDestinationsForExcel(
    ann: Pick<FreightAnnouncement, 'representativeType' | 'representativeName' | 'destinations'>
): string {
    const destinations = ann.destinations || [];
    if (!destinations.length) return '-';

    // اگر LIS یا برند روی مقاصد باشد، همان فرمت کامل پاستوریزه
    const looksDairyRich = destinations.some(
        (d) => (d.lisCode || '').trim() || (d.brandType || d.brand || d.brand2 || '').toString().trim()
    );
    if (looksDairyRich) {
        return formatDairyCompactDestinationsText(ann);
    }

    return destinations
        .map((d) => {
            const destRepType = resolveDestinationRepDisplayLabel(ann, d);
            const city = (d.city || '').trim() || '-';
            const tonnage = d.tonnage ? formatTonnageKgFromRaw(d.tonnage) : '';
            const deliveryDate = String((d as Destination & { deliveryDate?: string }).deliveryDate || '').trim();
            const unloadTime = (d.unloadTime || '').trim();
            const lis = (d.lisCode || '').trim();

            let part = destRepType ? `(${destRepType}) ${city}` : city;
            if (tonnage && tonnage !== '-') part += ` (${tonnage})`;
            if (lis) part += ` LIS:${lis}`;
            if (deliveryDate) part += ` ${deliveryDate}`;
            if (unloadTime) part += ` ${unloadTime}`;
            return part;
        })
        .join('\n');
}

/** نمایش نوع/نام نماینده در سطح اعلام (بستنی) — agent: نام، پخش/دپو: همان برچسب */
export function getAnnouncementRepDisplayLabel(
    ann: Pick<FreightAnnouncement, 'representativeType' | 'representativeName' | 'destinations'> | null | undefined
): string {
    if (!ann) return '-';
    const rawType = ann.representativeType;
    if (isAgentRepresentativeType(rawType)) {
        const name = (ann.representativeName || '').trim();
        if (name) return name;
        const fromDests = (ann.destinations || [])
            .map((d) => (d.representativeName || '').trim())
            .filter(Boolean);
        const unique = [...new Set(fromDests)];
        return unique.length > 0 ? unique.join('، ') : '-';
    }
    const typeLabel = formatRepresentativeType(rawType);
    return typeLabel !== '-' ? typeLabel : '-';
}

/** نام نماینده/پخش — سطح اعلام بار (بستنی) یا تجمیع مقاصد (پاستوریزه/لبنیات) */
export function getRepresentativeNameLabel(
    ann: Pick<FreightAnnouncement, 'representativeName' | 'destinations'> | null | undefined
): string {
    const fromAnn = (ann?.representativeName || '').trim();
    if (fromAnn) return fromAnn;
    const names = (ann?.destinations || [])
        .map((d: Destination) => (d.representativeName || '').trim())
        .filter(Boolean);
    const unique = [...new Set(names)];
    return unique.length > 0 ? unique.join('، ') : '-';
}

/** پلاک از پاسخ خام API (ستون‌های JOIN) */
export function buildAssignedVehiclePlateFromApiRow(row: Record<string, unknown>): string | undefined {
    const p1 = row.plate_part1 as string | undefined;
    const letter = row.plate_letter as string | undefined;
    const p2 = row.plate_part2 as string | undefined;
    const city = row.plate_city_code as string | undefined;
    if (p1 && letter && p2) {
        return city ? `${p1}${letter}${p2}-${city}` : `${p1}${letter}${p2}`;
    }
    const plate =
        (row.vehicle_plate as string) ||
        (row.vehiclePlate as string) ||
        (row.assigned_vehicle_plate as string) ||
        undefined;
    return plate?.trim() || undefined;
}

type AssignmentAnn = Pick<
    FreightAnnouncement,
    'assignedDriverId' | 'assignedDriverName' | 'assignedDriverContact' | 'assignedVehicleId' | 'assignedVehiclePlate' | 'assignmentType'
>;

export function getAssignedDriverDisplayName(
    ann: AssignmentAnn,
    drivers: Array<Pick<Driver, 'id' | 'name'>> = [],
    personalDrivers: Array<Pick<PersonalDriver, 'id' | 'name'>> = []
): string {
    const fromAnn = (ann.assignedDriverName || '').trim();
    if (fromAnn) return fromAnn;
    if (
        isDairyAmbientPlaceholderAssignment(ann as FreightAnnouncement)
    ) {
        return '-';
    }
    const id = ann.assignedDriverId;
    if (!id) return '-';
    const driver = drivers.find((d) => d.id === id) || personalDrivers.find((d) => d.id === id);
    return (driver?.name || '').trim() || '-';
}

export function getHelperDriverDisplayName(
    ann: Pick<FreightAnnouncement, 'helperDriverId' | 'helperDriverName'>,
    drivers: Array<Pick<Driver, 'id' | 'name'>> = []
): string {
    const fromAnn = (ann.helperDriverName || '').trim();
    if (fromAnn) return fromAnn;
    const id = ann.helperDriverId;
    if (!id) return '-';
    const driver = drivers.find((d) => d.id === id);
    return (driver?.name || '').trim() || '-';
}

export function getAssignedDriverContact(
    ann: AssignmentAnn,
    drivers: Array<Pick<Driver, 'id' | 'mobile'>> = [],
    personalDrivers: Array<Pick<PersonalDriver, 'id' | 'mobile'>> = []
): string {
    const fromAnn = (ann.assignedDriverContact || '').trim();
    if (fromAnn) return fromAnn;
    const id = ann.assignedDriverId;
    if (!id) return '-';
    const driver = drivers.find((d) => d.id === id) || personalDrivers.find((d) => d.id === id);
    return (driver?.mobile || '').trim() || '-';
}

export function formatCompanyVehiclePlate(vehicle: Vehicle): string {
    if (vehicle.plateNumber) {
        const formatted = formatPlateNumber(vehicle.plateNumber);
        if (formatted) return formatted;
    }
    return vehicle.serialNumber || (vehicle as Vehicle & { vehicleCode?: string }).vehicleCode || 'نامشخص';
}

export function isPendingAssignmentStatus(status?: string | null): boolean {
    return (
        status === FreightAnnouncementStatus.PendingCompanyAssignment ||
        status === FreightAnnouncementStatus.PendingPersonalAssignment ||
        status === 'PendingCompanyAssignment' ||
        status === 'PendingPersonalAssignment'
    );
}

/** پاک‌سازی فیلدهای تخصیص پس از لغو یا بازگشت به صف — کرایه/باربری ارجاع‌شده حفظ می‌شود */
export function clearAssignmentFromAnnouncement(
    ann: FreightAnnouncement,
    overrides: Partial<FreightAnnouncement> = {}
): FreightAnnouncement {
    const handoffFreightLocked =
        isWithCarrierHandoff(ann) || Boolean(ann.freightCostLockedAt);
    return {
        ...ann,
        ...overrides,
        assignedDriverId: undefined,
        assignedVehicleId: undefined,
        assignedDriverName: undefined,
        assignedDriverContact: undefined,
        helperDriverId: undefined,
        helperDriverName: undefined,
        helperDriverContact: undefined,
        helperDriverEmployeeId: undefined,
        assignedVehiclePlate: undefined,
        carrierName: handoffFreightLocked ? ann.carrierName : undefined,
        billOfLadingNumber: undefined,
        totalFreightCost: handoffFreightLocked ? ann.totalFreightCost : undefined,
        awaitingBillOfLadingAt: undefined,
        assignmentFinalizedAt: undefined,
        destinations: handoffFreightLocked
            ? ann.destinations || []
            : (ann.destinations || []).map((d) => ({ ...d, freightCost: undefined })),
    };
}

function readOptionalAssignmentId(value: unknown): string | undefined {
    if (value === null || value === undefined || value === '') return undefined;
    return String(value);
}

function readOptionalAssignmentText(value: unknown): string | undefined {
    if (value === null || value === undefined) return undefined;
    const s = String(value).trim();
    return s || undefined;
}

/** فیلدهای تخصیص از پاسخ API (شامل payloadهای SSE و snake/camel case) */
export function pickAssignmentFieldsFromApi(a: Record<string, unknown>) {
    const driverName =
        readOptionalAssignmentText(a.assigned_driver_name) ||
        readOptionalAssignmentText(a.assignedDriverName) ||
        readOptionalAssignmentText(a.resolved_driver_name) ||
        readOptionalAssignmentText(a.driverName);
    const driverContact =
        readOptionalAssignmentText(a.resolved_driver_contact) ||
        readOptionalAssignmentText(a.assigned_driver_contact) ||
        readOptionalAssignmentText(a.assignedDriverContact) ||
        readOptionalAssignmentText(a.driverContact);

    const plateFromRow = buildAssignedVehiclePlateFromApiRow(a);
    const assignedVehiclePlate =
        plateFromRow ||
        readOptionalAssignmentText(a.vehiclePlate) ||
        readOptionalAssignmentText(a.vehicle_plate);

    const rawFreight = a.total_freight_cost ?? a.totalFreightCost;
    const totalFreightCost =
        rawFreight === null || rawFreight === undefined
            ? undefined
            : (() => {
                  const n = Number(rawFreight);
                  return Number.isFinite(n) && n > 0 ? n : undefined;
              })();

    const rawTariff = a.tariff_freight_cost ?? a.tariffFreightCost;
    const tariffFreightCost =
        rawTariff === null || rawTariff === undefined
            ? undefined
            : (() => {
                  const n = Number(rawTariff);
                  return Number.isFinite(n) && n > 0 ? n : undefined;
              })();

    return {
        assignmentType: (a.assignment_type || a.assignmentType || a.detected_assignment_type) as
            | 'company'
            | 'personal'
            | undefined,
        assignedDriverId: readOptionalAssignmentId(
            a.assigned_driver_id ?? a.assignedDriverId ?? a.driverId
        ),
        assignedVehicleId: readOptionalAssignmentId(
            a.assigned_vehicle_id ?? a.assignedVehicleId ?? a.vehicleId
        ),
        assignedDriverName: driverName,
        assignedDriverContact: driverContact,
        helperDriverId: readOptionalAssignmentId(a.helper_driver_id ?? a.helperDriverId),
        helperDriverName: readOptionalAssignmentText(a.helper_driver_name ?? a.helperDriverName),
        helperDriverContact: readOptionalAssignmentText(
            a.helper_driver_contact ?? a.helperDriverContact
        ),
        helperDriverEmployeeId: readOptionalAssignmentText(
            a.helper_driver_employee_id ?? a.helperDriverEmployeeId
        ),
        assignedVehiclePlate,
        carrierName: readOptionalAssignmentText(a.carrier_name ?? a.carrierName),
        handoffStatus: (a.handoff_status ?? a.handoffStatus) as
            | 'with_carrier'
            | 'returned'
            | 'carrier_done'
            | null
            | undefined,
        handoffCarrierId: readOptionalAssignmentId(a.handoff_carrier_id ?? a.handoffCarrierId),
        handoffCarrierName: readOptionalAssignmentText(a.handoff_carrier_name ?? a.handoffCarrierName),
        freightCostLockedAt:
            a.freight_cost_locked_at === null || a.freightCostLockedAt === null
                ? undefined
                : ((a.freight_cost_locked_at ?? a.freightCostLockedAt) as string | Date | undefined),
        billOfLadingNumber: readOptionalAssignmentText(
            a.bill_of_lading_number ?? a.billOfLadingNumber
        ),
        totalFreightCost,
        tariffFreightCost,
        awaitingBillOfLadingAt:
            a.awaiting_bill_of_lading_at === null || a.awaitingBillOfLadingAt === null
                ? undefined
                : ((a.awaiting_bill_of_lading_at ?? a.awaitingBillOfLadingAt) as string | Date | undefined),
        assignmentFinalizedAt:
            a.assignment_finalized_at === null || a.assignmentFinalizedAt === null
                ? undefined
                : ((a.assignment_finalized_at ?? a.assignmentFinalizedAt) as string | Date | undefined),
        assignedAt:
            a.assigned_at === null || a.assignedAt === null
                ? undefined
                : ((a.assigned_at ?? a.assignedAt) as string | Date | undefined),
    };
}

/** زمان تخصیص راننده/خودرو (شرکتی یا شخصی) از API */
export function getAnnouncementAssignedAt(ann: any): string | Date | null | undefined {
    if (!ann) return null;
    return ann.assignedAt ?? ann.assigned_at ?? null;
}

/** برچسب نمایشی تاریخ تخصیص برای جدول/اکسل */
export function formatAssignmentDateLabel(ann: any): string {
    const raw = getAnnouncementAssignedAt(ann);
    if (!raw) return '-';
    const formatted = formatBillOfLadingDateDisplay(raw);
    return formatted === '-' ? '-' : formatted;
}

const pickNonEmptyText = (incoming?: string | null, previous?: string | null): string | undefined => {
    const next = (incoming ?? '').toString().trim();
    if (next) return next;
    const prev = (previous ?? '').toString().trim();
    return prev || undefined;
};

/** حفظ نمایش تخصیص اگر refresh/API فیلدها را خالی برگرداند — مگر بازگشت به صف (لغو تخصیص) */
export function mergeAssignmentDisplayFields(
    incoming: FreightAnnouncement,
    previous?: FreightAnnouncement | null
): FreightAnnouncement {
    if (!previous || previous.id !== incoming.id) return incoming;

    const incomingPendingWithoutAssignment =
        isPendingAssignmentStatus(incoming.status) &&
        !incoming.assignedDriverId &&
        !incoming.assignedVehicleId;

    const handoffFreightLocked =
        isWithCarrierHandoff(incoming) || Boolean(incoming.freightCostLockedAt);

    const previousHasAssignment = Boolean(
        previous.assignedDriverId || previous.assignedVehicleId
    );

    // فقط وقتی قبلاً هم تخصیص نداشته، از روی refresh خالی پاک کن — نه برای بار ارجاع‌شده به باربری
    if (incomingPendingWithoutAssignment && !previousHasAssignment && !handoffFreightLocked) {
        return clearAssignmentFromAnnouncement(incoming);
    }

    // کش/API قدیمی: ردیف هنوز Pending است ولی UI تازه تخصیص دارد — تخصیص را نگه دار
    if (incomingPendingWithoutAssignment && previousHasAssignment) {
        return {
            ...incoming,
            status: previous.status,
            assignmentType: previous.assignmentType || incoming.assignmentType,
            assignedDriverId: previous.assignedDriverId,
            assignedVehicleId: previous.assignedVehicleId,
            assignedDriverName: pickNonEmptyText(previous.assignedDriverName, incoming.assignedDriverName),
            assignedDriverContact: pickNonEmptyText(
                previous.assignedDriverContact,
                incoming.assignedDriverContact
            ),
            helperDriverId: previous.helperDriverId || incoming.helperDriverId,
            helperDriverName: pickNonEmptyText(previous.helperDriverName, incoming.helperDriverName),
            helperDriverContact: pickNonEmptyText(
                previous.helperDriverContact,
                incoming.helperDriverContact
            ),
            helperDriverEmployeeId: pickNonEmptyText(
                previous.helperDriverEmployeeId,
                incoming.helperDriverEmployeeId
            ),
            assignedVehiclePlate: pickNonEmptyText(
                previous.assignedVehiclePlate,
                incoming.assignedVehiclePlate
            ),
            carrierName: pickNonEmptyText(previous.carrierName, incoming.carrierName),
            billOfLadingNumber: pickNonEmptyText(
                previous.billOfLadingNumber,
                incoming.billOfLadingNumber
            ),
            totalFreightCost: previous.totalFreightCost ?? incoming.totalFreightCost,
            tariffFreightCost: previous.tariffFreightCost ?? incoming.tariffFreightCost,
            handoffStatus: incoming.handoffStatus ?? previous.handoffStatus,
            handoffCarrierId: incoming.handoffCarrierId ?? previous.handoffCarrierId,
            handoffCarrierName: incoming.handoffCarrierName ?? previous.handoffCarrierName,
            freightCostLockedAt: incoming.freightCostLockedAt ?? previous.freightCostLockedAt,
            destinations:
                incoming.destinations?.length > 0
                    ? mergeAnnouncementDestinations(previous.destinations, incoming.destinations)
                    : previous.destinations,
        };
    }

    return {
        ...incoming,
        status:
            incoming.status === FreightAnnouncementStatus.Assigned ||
            incoming.status === 'Assigned'
                ? incoming.status
                : previous.status === FreightAnnouncementStatus.Assigned ||
                    previous.status === 'Assigned'
                  ? previous.status
                  : incoming.status,
        assignmentType: incoming.assignmentType || previous.assignmentType,
        assignedDriverId: incoming.assignedDriverId || previous.assignedDriverId,
        assignedVehicleId: incoming.assignedVehicleId || previous.assignedVehicleId,
        assignedDriverName: pickNonEmptyText(incoming.assignedDriverName, previous.assignedDriverName),
        assignedDriverContact: pickNonEmptyText(incoming.assignedDriverContact, previous.assignedDriverContact),
        assignedVehiclePlate: pickNonEmptyText(incoming.assignedVehiclePlate, previous.assignedVehiclePlate),
        carrierName: pickNonEmptyText(incoming.carrierName, previous.carrierName),
        billOfLadingNumber: pickNonEmptyText(incoming.billOfLadingNumber, previous.billOfLadingNumber),
        totalFreightCost: incoming.totalFreightCost ?? previous.totalFreightCost,
        tariffFreightCost: incoming.tariffFreightCost ?? previous.tariffFreightCost,
        handoffStatus: incoming.handoffStatus ?? previous.handoffStatus,
        handoffCarrierId: incoming.handoffCarrierId ?? previous.handoffCarrierId,
        handoffCarrierName: incoming.handoffCarrierName ?? previous.handoffCarrierName,
        freightCostLockedAt: incoming.freightCostLockedAt ?? previous.freightCostLockedAt,
        destinations: mergeAnnouncementDestinations(previous.destinations, incoming.destinations),
    };
}

/** نوع عملیاتی خودرو از رکورد vehicles */
export function getVehicleOperationalType(vehicle: Record<string, unknown> | null | undefined): string {
    if (!vehicle) return '';
    return String(
        vehicle.currentVehicleType ||
            vehicle.current_vehicle_type ||
            vehicle.vehicleType ||
            vehicle.type ||
            vehicle.vehicleCategory ||
            vehicle.vehicle_category ||
            ''
    ).trim();
}

/** تطابق نوع خودرو تخصیصی با نوع اعلام‌شده در بار */
export function checkVehicleMatchesAnnouncement(
    announcementVehicleType: string | undefined,
    vehicle: Record<string, unknown> | null | undefined
): { ok: boolean; message?: string } {
    const annType = (announcementVehicleType || '').trim();
    const vehicleType = getVehicleOperationalType(vehicle);
    if (!annType || !vehicleType) return { ok: true };

    if (annType === 'تریلی' || annType === 'مینی تریلی') {
        if (vehicleType !== 'کشنده') {
            return {
                ok: false,
                message: `این اعلام بار برای «${annType}» است؛ باید خودروی «کشنده» تخصیص دهید (نوع خودروی انتخاب‌شده: «${vehicleType}»).`,
            };
        }
    } else if (annType === 'ده چرخ' && vehicleType !== 'ده چرخ') {
        return {
            ok: false,
            message: `این اعلام بار برای «ده چرخ» است؛ باید خودروی «ده چرخ» تخصیص دهید (نوع خودروی انتخاب‌شده: «${vehicleType}»).`,
        };
    }
    return { ok: true };
}

export function isPersonalAssignmentType(assignmentType?: string | null): boolean {
    return assignmentType === 'personal' || assignmentType === 'شخصی';
}

export function isCompanyAssignmentType(assignmentType?: string | null): boolean {
    return assignmentType === 'company' || assignmentType === 'شرکتی';
}

export function hasDriverAndVehicleAssigned(ann: Pick<FreightAnnouncement, 'assignedDriverId' | 'assignedVehicleId'>): boolean {
    return Boolean(ann.assignedDriverId && ann.assignedVehicleId);
}

export function hasBillOfLadingNumber(ann: Pick<FreightAnnouncement, 'billOfLadingNumber'>): boolean {
    return Boolean((ann.billOfLadingNumber || '').toString().trim());
}

export function hasAwaitingBillOfLadingAfterFinalize(
    ann: Pick<FreightAnnouncement, 'awaitingBillOfLadingAt'>
): boolean {
    return Boolean(ann.awaitingBillOfLadingAt);
}

/** شخصی + تخصیص کامل + در صف بارنامه (پس از اتمام تخصیص بدون بارنامه) — تا «اتمام تخصیص» نهایی بماند حتی اگر بارنامه ثبت شده باشد */
export function isPendingBillOfLading(ann: FreightAnnouncement): boolean {
    return (
        isPersonalAssignmentType(ann.assignmentType) &&
        hasDriverAndVehicleAssigned(ann) &&
        hasAwaitingBillOfLadingAfterFinalize(ann)
    );
}

/** تخصیص شرکتی انجام‌شده در پیگیری زنده — برای گزارش بله */
export function isEligibleForCompanyBaleReport(ann: FreightAnnouncement): boolean {
    if (isPendingBillOfLading(ann)) return false;
    if (!isCompanyAssignmentType(ann.assignmentType)) return false;
    return hasDriverAndVehicleAssigned(ann);
}

/** نوع نماینده — سطح اعلام یا تجمیع مقاصد */
export function getRepresentativeTypesLabel(
    ann: Pick<FreightAnnouncement, 'representativeType' | 'destinations'> | null | undefined
): string {
    const fromAnn = formatRepresentativeType(ann?.representativeType);
    if (fromAnn !== '-') return fromAnn;
    const types = (ann?.destinations || [])
        .map((d) => formatRepresentativeType((d as Destination).representativeType))
        .filter((t) => t !== '-');
    const unique = [...new Set(types)];
    return unique.length > 0 ? unique.join('، ') : '-';
}

/** ستون «نوع نماینده» فشرده پاستوریزه/لبنیات — یک برچسب به ازای هر مقصد */
export function getDestinationRepTypesColumnLabel(
    ann: Pick<FreightAnnouncement, 'representativeType' | 'destinations'> | null | undefined
): string {
    const destinations = ann?.destinations || [];
    if (!destinations.length) return '-';
    const types = destinations
        .map((d) => formatRepresentativeType(d.representativeType || ann?.representativeType))
        .filter((t) => t !== '-');
    return types.length > 0 ? types.join('، ') : '-';
}

/** ستون «نام نماینده» فشرده — فقط برای نوع نماینده؛ پخش/دپو خالی */
export function getDestinationRepNamesColumnLabel(
    ann: Pick<FreightAnnouncement, 'representativeType' | 'representativeName' | 'destinations'> | null | undefined
): string {
    const destinations = ann?.destinations || [];
    if (!destinations.length) return '-';
    const names = destinations
        .map((d) => {
            const rawType = d.representativeType || ann?.representativeType;
            if (!isAgentRepresentativeType(rawType)) return '';
            return (d.representativeName || ann?.representativeName || '').trim();
        })
        .filter(Boolean);
    return names.length > 0 ? names.join('، ') : '-';
}

/** تماس/پلاک پیش‌فرض برای تخصیص شخصی لبنیات-فروتلند (فاز نام باربری) */
export const DAIRY_AMBIENT_PLACEHOLDER_MOBILE = '11';
export const DAIRY_AMBIENT_PLACEHOLDER_PLATE = '11ع111-11';

export function isDairyOrAmbientLineType(lineType?: string | null): boolean {
    const lt = String(lineType || '');
    return (
        lt === FreightLineType.Dairy ||
        lt === FreightLineType.Ambient ||
        lt === 'Dairy' ||
        lt === 'Ambient' ||
        lt === 'پاستوریزه' ||
        lt === 'لبنیات-فروتلند'
    );
}

export function isDairyAmbientPlaceholderAssignment(
    ann: Pick<
        FreightAnnouncement,
        'lineType' | 'assignmentType' | 'assignedDriverContact' | 'assignedVehiclePlate'
    >
): boolean {
    if (!isDairyAmbientPersonalIsolatedAssignment(ann)) return false;
    const contact = (ann.assignedDriverContact || '').replace(/\D/g, '');
    const plate = (ann.assignedVehiclePlate || '').replace(/\s/g, '');
    return contact === DAIRY_AMBIENT_PLACEHOLDER_MOBILE && plate.includes('11ع111');
}

/** تخصیص واقعی راننده (نه فاز نام باربری با ۱۱) — شامل تخصیص باربری پس از اتمام */
export function hasRealPersonalDriverAssignment(
    ann: Pick<
        FreightAnnouncement,
        | 'lineType'
        | 'assignmentType'
        | 'handoffStatus'
        | 'assignedDriverId'
        | 'assignedDriverName'
        | 'assignedDriverContact'
        | 'assignedVehiclePlate'
        | 'billOfLadingNumber'
        | 'status'
    >
): boolean {
    if (!isDairyAmbientPersonalIsolatedAssignment(ann)) {
        return Boolean(ann.assignedDriverId);
    }
    if (isDairyAmbientPlaceholderAssignment(ann)) return false;
    if (hasBillOfLadingNumber(ann)) return true;

    const contact = (ann.assignedDriverContact || '').replace(/\D/g, '');
    const plate = (ann.assignedVehiclePlate || '').replace(/\s/g, '');
    const hadRealContact = Boolean(contact) && contact !== DAIRY_AMBIENT_PLACEHOLDER_MOBILE;
    const hadRealPlate = Boolean(plate) && !/11ع111/i.test(plate);
    if (hadRealContact || hadRealPlate) return true;

    if (isCarrierDoneHandoff(ann) || isReturnedFromCarrier(ann)) {
        return hasDriverAndVehicleAssigned(ann);
    }

    if (hasDriverAndVehicleAssigned(ann) && (ann.assignedDriverName || '').trim()) {
        return true;
    }

    return false;
}

export function getCarrierName(
    ann: Pick<FreightAnnouncement, 'carrierName' | 'assignedDriverName' | 'assignedDriverId' | 'lineType' | 'assignmentType' | 'assignedDriverContact' | 'assignedVehiclePlate'>,
    personalDrivers: Array<Pick<PersonalDriver, 'id' | 'name'>> = []
): string {
    const fromColumn = (ann.carrierName || '').trim();
    if (fromColumn) return fromColumn;
    if (isDairyAmbientPlaceholderAssignment(ann)) {
        const legacy = (ann.assignedDriverName || '').trim();
        if (legacy) return legacy;
        const pd = personalDrivers.find((d) => d.id === ann.assignedDriverId);
        if (pd?.name?.trim()) return pd.name.trim();
    }
    if (
        isDairyAmbientPersonalIsolatedAssignment(ann) &&
        ann.assignedDriverId &&
        !(ann.assignedDriverName || '').trim()
    ) {
        const pd = personalDrivers.find((d) => d.id === ann.assignedDriverId);
        const pdName = pd?.name?.trim();
        if (pdName) return pdName;
    }
    return '-';
}

/** زمان «اتمام تخصیص» برای تب روز — awaiting برای صف بارنامه، finalized برای موارد نهایی‌شده */
export function getAssignmentFinalizeAnchorDate(
    ann: Pick<FreightAnnouncement, 'assignmentFinalizedAt' | 'awaitingBillOfLadingAt'>
): Date | null {
    const raw = ann.assignmentFinalizedAt ?? ann.awaitingBillOfLadingAt;
    if (!raw) return null;
    const d = typeof raw === 'string' ? new Date(raw) : raw;
    return Number.isNaN(d.getTime()) ? null : d;
}

export function getPendingBillAgeDays(ann: FreightAnnouncement): number | null {
    const anchor = getAssignmentFinalizeAnchorDate(ann);
    if (!anchor) return null;
    const days = jalaliCalendarDayDiff(anchor, new Date());
    return days < 0 ? 0 : days;
}

/** تخصیص شخصی لبنیات/فروتلند: بدون جستجو از personal_drivers/vehicles */
export function isDairyAmbientPersonalIsolatedAssignment(
    ann: Pick<FreightAnnouncement, 'lineType' | 'assignmentType'>
): boolean {
    return isPersonalAssignmentType(ann.assignmentType) && isDairyOrAmbientLineType(ann.lineType);
}

export function isWithCarrierHandoff(
    ann: Pick<FreightAnnouncement, 'handoffStatus'>
): boolean {
    return ann.handoffStatus === 'with_carrier';
}

/** لغو ارجاع به باربری — قبل از تخصیص واقعی راننده/خودرو */
export function canPersonalCancelCarrierRefer(
    ann: Pick<
        FreightAnnouncement,
        | 'handoffStatus'
        | 'assignedDriverId'
        | 'assignedVehicleId'
        | 'lineType'
        | 'assignmentType'
        | 'assignedDriverContact'
        | 'assignedVehiclePlate'
        | 'assignedDriverName'
        | 'billOfLadingNumber'
        | 'status'
    >
): boolean {
    if (!isWithCarrierHandoff(ann)) return false;
    if (!hasDriverAndVehicleAssigned(ann)) return true;
    return !hasRealPersonalDriverAssignment(ann);
}

export function isReturnedFromCarrier(
    ann: Pick<FreightAnnouncement, 'handoffStatus'>
): boolean {
    return ann.handoffStatus === 'returned';
}

export function isCarrierDoneHandoff(
    ann: Pick<FreightAnnouncement, 'handoffStatus'>
): boolean {
    return ann.handoffStatus === 'carrier_done';
}

/** ردیف‌های نزد باربری از کارتابل ترابری شخصی پنهان می‌شوند */
export function shouldHideFromPersonalQueue(
    ann: Pick<FreightAnnouncement, 'handoffStatus'>
): boolean {
    return isWithCarrierHandoff(ann);
}

/** خلاصه قابل‌خواندن برای دیالوگ ارجاع به باربری */
export function buildFreightReferSummary(ann: FreightAnnouncement): string {
    const vehicle = (ann.vehicleType || 'خودرو').trim();
    const destCities =
        ann.destinations?.map((d) => d.city).filter(Boolean).join('، ') || 'بدون مقصد';
    const tonnage = sumDestinationTonnageKg(ann.destinations || []);
    const tonnagePart = tonnage > 0 ? `${formatTonnageKg(tonnage)} بارگیری` : '';
    const originPart = ann.originCity ? `از ${ann.originCity}` : '';
    return [vehicle, destCities, tonnagePart, originPart].filter(Boolean).join(' — ');
}

export function lineTypeToFrontend(line: unknown): FreightLineType | string {
    const v = String(line || '').trim();
    if (v === FreightLineType.IceCream || v === 'IceCream' || v === 'بستنی') return FreightLineType.IceCream;
    if (v === FreightLineType.Dairy || v === 'Dairy' || v === 'پاستوریزه') return FreightLineType.Dairy;
    if (v === FreightLineType.Ambient || v === 'Ambient' || v === 'لبنیات-فروتلند') return FreightLineType.Ambient;
    return v;
}

export function freightStatusToFrontend(status: unknown): FreightAnnouncementStatus | string {
    const v = String(status || '').trim();
    const map: Record<string, FreightAnnouncementStatus> = {
        Draft: FreightAnnouncementStatus.Draft,
        'پیش‌نویس': FreightAnnouncementStatus.Draft,
        PendingManagerApproval: FreightAnnouncementStatus.PendingManagerApproval,
        'در انتظار تایید مدیر': FreightAnnouncementStatus.PendingManagerApproval,
        Rejected: FreightAnnouncementStatus.Rejected,
        'رد شده': FreightAnnouncementStatus.Rejected,
        PendingPersonalAssignment: FreightAnnouncementStatus.PendingPersonalAssignment,
        'در انتظار تخصیص (شخصی)': FreightAnnouncementStatus.PendingPersonalAssignment,
        PendingCompanyAssignment: FreightAnnouncementStatus.PendingCompanyAssignment,
        'در انتظار تخصیص (شرکت)': FreightAnnouncementStatus.PendingCompanyAssignment,
        Assigned: FreightAnnouncementStatus.Assigned,
        'تخصیص یافته': FreightAnnouncementStatus.Assigned,
        InTransit: FreightAnnouncementStatus.InTransit,
        'در حال حمل': FreightAnnouncementStatus.InTransit,
        Finalized: FreightAnnouncementStatus.Finalized,
        'نهایی شده': FreightAnnouncementStatus.Finalized,
        'تکمیل شده': FreightAnnouncementStatus.Finalized,
        Cancelled: FreightAnnouncementStatus.Cancelled,
        'لغو شده': FreightAnnouncementStatus.Cancelled,
        ReAnnounced: FreightAnnouncementStatus.ReAnnounced,
        Reannounced: FreightAnnouncementStatus.ReAnnounced,
        'اعلام مجدد شده': FreightAnnouncementStatus.ReAnnounced,
        Leftover: FreightAnnouncementStatus.Leftover,
        'بار مانده': FreightAnnouncementStatus.Leftover,
        ReturnedToCreator: FreightAnnouncementStatus.ReturnedToCreator,
        'برگشت به اعلام‌کننده': FreightAnnouncementStatus.ReturnedToCreator,
        ChangeRequested: FreightAnnouncementStatus.ChangeRequested,
        'درخواست تغییر': FreightAnnouncementStatus.ChangeRequested,
        Archived: FreightAnnouncementStatus.Archived,
        'بایگانی شده': FreightAnnouncementStatus.Archived,
    };
    return map[v] || v;
}

export function matchesFreightLine(ann: FreightAnnouncement, line: FreightLineType): boolean {
    const lt = String(ann.lineType || '');
    const normalized = lineTypeToFrontend(lt);
    return normalized === line;
}

export function lineTypeToBackend(line: FreightLineType | string): string {
    if (line === FreightLineType.IceCream || line === 'بستنی' || line === 'IceCream') return 'IceCream';
    if (line === FreightLineType.Dairy || line === 'پاستوریزه' || line === 'Dairy') return 'Dairy';
    if (line === FreightLineType.Ambient || line === 'لبنیات-فروتلند' || line === 'Ambient') return 'Ambient';
    return String(line);
}

export function formatFreightLineTypeLabel(line: unknown): string {
    const v = String(line || '').trim();
    if (!v) return '-';
    if (v === FreightLineType.IceCream || v === 'IceCream' || v === 'بستنی') return 'بستنی';
    if (v === FreightLineType.Dairy || v === 'Dairy' || v === 'پاستوریزه') return 'پاستوریزه';
    if (v === FreightLineType.Ambient || v === 'Ambient' || v === 'لبنیات-فروتلند') return 'لبنیات-فروتلند';
    return v;
}

export function lineTypeFromAnnouncement(ann: FreightAnnouncement): string {
    return lineTypeToBackend(ann.lineType as string);
}

/** ستون‌های جزئیات مقصد در اکسل کامل — نه «مقاصد» فشرده */
export function isFreightDestinationDetailHeader(header: string): boolean {
    return /^مقصد \d+ -/.test(header);
}

export const DAIRY_MAX_DESTINATIONS = 10;
export const FULL_DESTINATION_ORDINALS = ['اول', 'دوم', 'سوم', 'چهارم', 'پنجم', 'ششم', 'هفتم', 'هشتم', 'نهم', 'دهم'];

export function fullDestinationSlotCount(isDairyFull: boolean): number {
    return isDairyFull ? DAIRY_MAX_DESTINATIONS : 4;
}

export type IceCreamDisplayOrderItem = {
    id: string;
    displayPinned: boolean;
    displaySortOrder: number;
};

type DisplayOrderSortable = Pick<FreightAnnouncement, 'displayPinned' | 'displaySortOrder' | 'createdAt'>;

const FREIGHT_ISO_DATE_FIELDS: ReadonlyArray<[camel: string, snake: string]> = [
    ['createdAt', 'created_at'],
    ['assignmentFinalizedAt', 'assignment_finalized_at'],
    ['awaitingBillOfLadingAt', 'awaiting_bill_of_lading_at'],
    ['freightCostLockedAt', 'freight_cost_locked_at'],
    ['financeRejectedAt', 'finance_rejected_at'],
];

/** نرمال‌سازی فیلدهای تاریخ در patch اعلام بار (API/SSE) */
export function normalizeFreightAnnouncementPatch<T extends Record<string, unknown>>(patch: T): T {
    const out = { ...patch } as Record<string, unknown>;
    for (const [camel, snake] of FREIGHT_ISO_DATE_FIELDS) {
        const raw = out[camel] ?? out[snake];
        if (raw == null) continue;
        const d = coerceToDate(raw as Date | string | number);
        if (d) {
            out[camel] = d;
            if (snake in out) delete out[snake];
        }
    }
    return out as T;
}

/** ترتیب نمایش بستنی: سنجاق‌شده‌ها اول، سپس displaySortOrder، سپس تاریخ ثبت */
export function sortByIceCreamDisplayOrder<T extends DisplayOrderSortable>(items: T[]): T[] {
    return [...items].sort((a, b) => {
        const pinA = a.displayPinned ? 0 : 1;
        const pinB = b.displayPinned ? 0 : 1;
        if (pinA !== pinB) return pinA - pinB;

        const orderA = a.displaySortOrder ?? Number.MAX_SAFE_INTEGER;
        const orderB = b.displaySortOrder ?? Number.MAX_SAFE_INTEGER;
        if (orderA !== orderB) return orderA - orderB;

        return toTimestamp(b.createdAt) - toTimestamp(a.createdAt);
    });
}

export function buildIceCreamDisplayOrderPayload(
    ordered: Array<Pick<FreightAnnouncement, 'id' | 'displayPinned'>>
): IceCreamDisplayOrderItem[] {
    return ordered.map((ann, index) => ({
        id: ann.id,
        displayPinned: !!ann.displayPinned,
        displaySortOrder: index,
    }));
}

export function applyIceCreamDisplayOrderUpdates(
    announcements: FreightAnnouncement[],
    items: IceCreamDisplayOrderItem[]
): FreightAnnouncement[] {
    const byId = new Map(items.map((item) => [item.id, item]));
    return announcements.map((ann) => {
        const patch = byId.get(ann.id);
        if (!patch) return ann;
        return {
            ...ann,
            displayPinned: patch.displayPinned,
            displaySortOrder: patch.displaySortOrder,
        };
    });
}

const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

function toPersianDigits(value: string): string {
    return value.replace(/\d/g, (d) => PERSIAN_DIGITS[parseInt(d, 10)]);
}

/** نرمال ورودی عددی حین تایپ — فقط رقم (فارسی/عربی → انگلیسی) */
export function sanitizeNumericInputString(raw: string): string {
    if (!raw) return '';
    let s = String(raw).trim();
    const persianDigits = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
    const arabicDigits = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
    persianDigits.forEach((p, i) => {
        s = s.split(p).join(String(i));
    });
    arabicDigits.forEach((p, i) => {
        s = s.split(p).join(String(i));
    });
    return s.replace(/[^\d]/g, '');
}

/** نمایش ورودی عددی با جداکننده هزارگان فارسی (برای فیلدهای تایپ) */
export function formatNumericInputDisplay(digits: string): string {
    if (!digits) return '';
    const n = Number(digits);
    if (!Number.isFinite(n) || n < 0) return '';
    return formatPersianGroupedNumber(Math.round(n));
}

/** پارس امن عدد (فارسی/انگلیسی، جداکننده هزارگان) */
export function parseNumericField(value: unknown): number {
    if (value === null || value === undefined || value === '') return 0;
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    let s = String(value).trim();
    const persianDigits = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
    const arabicDigits = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
    persianDigits.forEach((p, i) => {
        s = s.split(p).join(String(i));
    });
    arabicDigits.forEach((p, i) => {
        s = s.split(p).join(String(i));
    });
    s = s.replace(/٬/g, '').replace(/،/g, '').replace(/\s/g, '');

    // فرمت اروپایی: 12.000 یا 12.000,50 (هزارگان با نقطه)
    if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) {
        s = s.replace(/\./g, '').replace(',', '.');
    } else {
        s = s.replace(/,/g, '');
    }

    // فقط یک جداکننده اعشار
    s = s.replace(/٫/g, '.');
    const n = parseFloat(s);
    return Number.isFinite(n) ? n : 0;
}

/** نمایش عدد با جداکننده هزارگان فارسی — بدون باگ locale (مثل / به‌جای ممیز) */
export function formatPersianGroupedNumber(value: number, maxDecimals = 0): string {
    if (!Number.isFinite(value)) return '-';
    const rounded =
        maxDecimals > 0 ? Math.round(value * 10 ** maxDecimals) / 10 ** maxDecimals : Math.round(value);
    const isWhole = maxDecimals === 0 || Math.abs(rounded - Math.round(rounded)) < 1e-6;
    let raw: string;
    if (isWhole) {
        raw = String(Math.round(rounded));
    } else {
        raw = rounded.toFixed(maxDecimals).replace(/\.?0+$/, '');
    }
    const [intPart, decPart] = raw.split('.');
    const groupedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '،');
    const combined = decPart != null && decPart.length > 0 ? `${groupedInt}٫${decPart}` : groupedInt;
    return toPersianDigits(combined);
}

/** نرمال‌سازی تناژ کیلوگرم — بدون خطای float (۱۸۰۰۰→۱۷۹۹۸) */
export function normalizeTonnageKg(value: unknown): number {
    if (value === null || value === undefined || value === '') return 0;
    if (typeof value === 'number') {
        if (!Number.isFinite(value) || value <= 0) return 0;
        const nearest = Math.round(value);
        if (Math.abs(value - nearest) < 1e-6) return nearest;
        return Math.round(value * 100) / 100;
    }
    let s = String(value).trim();
    const persianDigits = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
    const arabicDigits = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
    persianDigits.forEach((p, i) => {
        s = s.split(p).join(String(i));
    });
    arabicDigits.forEach((p, i) => {
        s = s.split(p).join(String(i));
    });
    s = s.replace(/٬/g, '').replace(/،/g, '').replace(/\s/g, '');
    if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) {
        s = s.replace(/\./g, '').replace(',', '.');
    } else {
        s = s.replace(/,/g, '');
    }
    s = s.replace(/٫/g, '.');
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    const decMatch = /^(\d+)\.(\d{1,2})$/.exec(s);
    if (decMatch) {
        const whole = parseInt(decMatch[1], 10);
        const frac = parseInt(decMatch[2].padEnd(2, '0').slice(0, 2), 10);
        return whole + frac / 100;
    }
    const n = parseFloat(s);
    if (!Number.isFinite(n) || n <= 0) return 0;
    const nearest = Math.round(n);
    if (Math.abs(n - nearest) < 1e-6) return nearest;
    return Math.round(n * 100) / 100;
}

/** نمایش تناژ از مقدار خام API/فرم — همان عدد ثبت‌شده */
export function formatTonnageKgFromRaw(value: unknown): string {
    const n = normalizeTonnageKg(value);
    if (n <= 0) return '-';
    return formatTonnageKg(n);
}

/** جمع تناژ مقاصد (کیلوگرم) — بدون خطای اعشار شناور */
export function sumDestinationTonnageKg(
    destinations: ReadonlyArray<Pick<Destination, 'tonnage'>> = []
): number {
    return destinations.reduce((acc, d) => {
        const t = normalizeTonnageKg(d.tonnage);
        return Math.round((acc + t) * 100 + Number.EPSILON) / 100;
    }, 0);
}

/** نمایش تناژ کیلوگرم — بدون ممیز اضافی وقتی عدد صحیح است */
export function formatTonnageKg(tonnageKg: number): string {
    if (!Number.isFinite(tonnageKg) || tonnageKg <= 0) return '-';
    const rounded = Math.round(tonnageKg * 1000) / 1000;
    const isWhole = Math.abs(rounded - Math.round(rounded)) < 1e-6;
    return formatPersianGroupedNumber(isWhole ? Math.round(rounded) : rounded, isWhole ? 0 : 3);
}

export function formatTotalTonnageFromDestinations(
    destinations: ReadonlyArray<Pick<Destination, 'tonnage'>> = []
): string {
    const sum = sumDestinationTonnageKg(destinations);
    if (sum <= 0) return '-';
    return formatTonnageKg(sum);
}

/** هدر ستون کرایه — واحد «ریال» فقط در عنوان */
export const TOTAL_FREIGHT_HEADER = 'کرایه کل (ریال)';
export const TARIFF_FREIGHT_HEADER = 'کرایه تعرفه (ریال)';
export const TARIFF_DIFF_HEADER = 'اختلاف کرایه (ریال)';

export function isPersonalTransportViewerRole(role: string): boolean {
    return (
        role === 'personal_transport_user' ||
        role === 'Transportation_Personal_Vehicle_User' ||
        role === 'کاربر ترابری (خودرو شخصی)' ||
        role === 'کاربر ترابری شخصی' ||
        role === 'کاربر ترابری (شخصی)'
    );
}

export function parseFreightMoney(value: unknown): number {
    const n = parseNumericField(value);
    return Number.isFinite(n) ? n : 0;
}

export function computeFreightTariffDiff(
    registered?: number | string | null,
    tariff?: number | string | null
): number | null {
    const reg = parseFreightMoney(registered);
    const tar = parseFreightMoney(tariff);
    if (reg <= 0 && tar <= 0) return null;
    return reg - tar;
}

export function formatFreightTariffDiffCell(
    ann: Pick<FreightAnnouncement, 'totalFreightCost' | 'tariffFreightCost'>
): string {
    const diff = computeFreightTariffDiff(ann.totalFreightCost, ann.tariffFreightCost);
    if (diff === null) return '-';
    const abs = Math.abs(Math.round(diff)).toLocaleString('fa-IR');
    if (diff > 0) return `+${abs}`;
    if (diff < 0) return `-${abs}`;
    return '0';
}

export function buildTariffFreightColumns(): Array<{
    header: string;
    render: (ann: FreightAnnouncement) => string;
}> {
    return [
        {
            header: TARIFF_FREIGHT_HEADER,
            render: (ann) => formatFreightAmountCell(ann.tariffFreightCost),
        },
        {
            header: TARIFF_DIFF_HEADER,
            render: (ann) => formatFreightTariffDiffCell(ann),
        },
    ];
}

/** مقدار مبلغ در سلول جدول — همان فرمت `toLocaleString('fa-IR')` مثل ستون ارزش بار */
export function formatFreightAmountCell(amount?: number | string | null): string {
    const numAmount = parseNumericField(amount);
    if (numAmount <= 0) return '-';
    return Math.round(numAmount).toLocaleString('fa-IR');
}

export function getAssignedVehiclePlate(
    ann: AssignmentAnn,
    vehicles: Vehicle[] = [],
    personalVehicles: Array<{
        id: string;
        platePart1?: string;
        plateLetter?: string;
        platePart2?: string;
        plateCityCode?: string;
    }> = []
): string {
    const fromAnn = (ann.assignedVehiclePlate || '').trim();
    if (fromAnn && fromAnn !== '-') return fromAnn;
    const id = ann.assignedVehicleId;
    if (!id) return '-';

    const companyVehicle = vehicles.find((v) => v.id === id);
    if (companyVehicle) return formatCompanyVehiclePlate(companyVehicle);

    const personalV = personalVehicles.find((v) => v.id === id);
    if (personalV?.platePart1 && personalV.plateLetter && personalV.platePart2) {
        const base = `${personalV.platePart1}${personalV.plateLetter}${personalV.platePart2}`;
        return personalV.plateCityCode ? `${base}-${personalV.plateCityCode}` : base;
    }

    return '-';
}
