import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Cell, Pie, PieChart, ResponsiveContainer } from 'recharts';
import { getApiUrl, getAuthHeaders } from '../utils/apiConfig';
import GpsFleetLiveMap, { FleetMapVehicle } from './GpsFleetLiveMap';

type LiveData = {
  imei: string;
  name: string;
  groupName: string;
  moving: boolean;
  statusLabel: string;
  lastEventDesc: string;
  lastEventDisplay?: { jalali?: string | null; time?: string | null };
  address: string;
  nearestZoneName: string;
  nearestZoneDistance: number | null;
  lat: number | null;
  lng: number | null;
  angle: number | null;
  altitude: number | null;
  speed: number;
  wheelSpeed: number | null;
  gpslev: number | null;
  hdop: number | null;
  gsmlev: number | null;
  odometer: number | null;
  odometerSourceLabel: string;
  tankLevel: number | null;
  fuelTotal: number | null;
  fuelRate: number | null;
  engineTemp: number | null;
  engineHours: number | null;
  airTemp: number | null;
  ignitionApprox: number | null;
  alerts: Array<{ type: string; label: string; value: unknown }>;
};

type DriverOption = {
  id?: string | null;
  name: string;
  code?: string | null;
  kind?: string;
  label: string;
};

type AssignmentRow = {
  announcementId: string;
  lineType?: string;
  status?: string;
  driverName?: string;
  vehiclePlate?: string;
  vehicleCode?: string;
  assignmentDisplay?: { jalali?: string | null; time?: string | null };
  assignedDestinationsLabel?: string;
  destinationMatchWeak?: boolean;
  assignedDestinations?: Array<{
    city?: string;
    representativeName?: string;
    tonnageKg?: number | null;
  }>;
  finance?: {
    approvedKilometers?: number | null;
    mileageSource?: string | null;
    totalKilometers?: number | null;
  } | null;
  gpsTour?: {
    selectedSource?: string | null;
    selectedMileage?: number | null;
    mileageCan?: number | null;
    mileageGps?: number | null;
    mileageGpsTrack?: number | null;
    drivingHours?: number | null;
    stopTotalHours?: number | null;
    stopEnRouteHours?: number | null;
    stopLegalHours?: number | null;
    stopLegalOutsideHours?: number | null;
    stopSpeedInsideFenceHours?: number | null;
    stopUnloadHours?: number | null;
    fuelUsedTotal?: number | null;
    fuelLPer100Km?: number | null;
    maxSpeed?: number | null;
    overspeedRuleCount?: number | null;
    hoursTotal?: number | null;
    tourStart?: string | null;
    tourEnd?: string | null;
    startHub?: string | null;
    endHub?: string | null;
    unloadStations?: string | null;
    startDisplay?: { jalali?: string | null; time?: string | null };
    endDisplay?: { jalali?: string | null; time?: string | null };
    unloadStops?: Array<{
      zone?: string;
      fromJalali?: string | null;
      toJalali?: string | null;
      fromTime?: string | null;
      toTime?: string | null;
      hours?: number | null;
      legalHours?: number | null;
    }>;
  } | null;
};

const authHeaders = () => getAuthHeaders();

const val = (v: unknown, suffix = '') => {
  if (v === null || v === undefined || v === '') return 'ندارد';
  if (typeof v === 'number' && !Number.isFinite(v)) return 'ندارد';
  return `${v}${suffix}`;
};

const lineLabel = (line?: string) => {
  if (!line) return '—';
  if (line === 'IceCream' || line === 'بستنی') return 'بستنی';
  if (line === 'Dairy' || line === 'پاستوریزه') return 'پاستوریزه';
  if (line === 'Ambient' || line === 'لبنیات') return 'لبنیات-فروتلند';
  return line;
};

const sourceLabelFa = (src?: string | null) => {
  const s = String(src || '').toLowerCase();
  if (s === 'approved' || s === 'مصوب') return 'مصوب';
  if (s === 'can') return 'CAN';
  if (s === 'gps' || s === 'odo') return 'GPS/ODO';
  if (s === 'track' || s === 'مسیر') return 'مسافت مسیر';
  return src || '—';
};

/** اعداد لاتین در جداول خلاصه/تخصیص */
const fmtEn = (n: number | null | undefined, digits = 2) => {
  if (n == null || !Number.isFinite(n)) return '—';
  return Number(n).toLocaleString('en-US', {
    maximumFractionDigits: digits,
    minimumFractionDigits: 0,
  });
};

const HoursDaysCell: React.FC<{ hours: number | null | undefined }> = ({ hours }) => {
  if (hours == null || !Number.isFinite(hours)) return <>—</>;
  const h = Math.round(hours * 100) / 100;
  const d = Math.round((hours / 24) * 100) / 100;
  return (
    <div className="tabular-nums leading-tight">
      <div>{fmtEn(h)} h</div>
      <div className="text-[10px] text-slate-500">{fmtEn(d)} d</div>
    </div>
  );
};

const JalaliTimeStack: React.FC<{
  jalali?: string | null;
  time?: string | null;
  hub?: string | null;
}> = ({ jalali, time, hub }) => (
  <div className="tabular-nums leading-tight">
    <div>{jalali || '—'}</div>
    <div className="text-[10px] text-slate-500">{time || ''}</div>
    {hub ? <div className="text-[10px] text-slate-600 mt-0.5">{hub}</div> : null}
  </div>
);

/** حصار/مجتمع ستاد — همان کلیدواژه‌های تحلیل تور GPS */
const HQ_HUB_KEYWORDS = [
  'شهر نوشیدنی',
  'فروتلند',
  'شهرلبنیات',
  'شهر لبنیات',
  'امین زاده',
  'کارخانه میهن',
  'گلفام',
  'انبار مرکزی',
  'پخش تهران',
  'پاندا',
  'کارخانه پاندا',
];

function isHqHubZone(name: string | null | undefined): boolean {
  const n = String(name || '')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .toLowerCase();
  if (!n.trim()) return false;
  return HQ_HUB_KEYWORDS.some((h) => n.includes(h.toLowerCase()));
}

const pickTourMileage = (a: AssignmentRow): { km: number | null; source: string } => {
  const t = a.gpsTour;
  const fin = a.finance;
  if (t?.selectedMileage != null && Number.isFinite(t.selectedMileage)) {
    return { km: Number(t.selectedMileage), source: sourceLabelFa(t.selectedSource) };
  }
  if (fin?.approvedKilometers != null && Number.isFinite(fin.approvedKilometers)) {
    return { km: Number(fin.approvedKilometers), source: 'مصوب' };
  }
  if (fin?.mileageSource === 'approved' && fin.totalKilometers != null) {
    return { km: Number(fin.totalKilometers), source: 'مصوب' };
  }
  if (t?.mileageCan != null && Number.isFinite(t.mileageCan)) {
    return { km: Number(t.mileageCan), source: 'CAN' };
  }
  if (t?.mileageGps != null && Number.isFinite(t.mileageGps)) {
    return { km: Number(t.mileageGps), source: 'GPS/ODO' };
  }
  if (t?.mileageGpsTrack != null && Number.isFinite(t.mileageGpsTrack)) {
    return { km: Number(t.mileageGpsTrack), source: 'مسافت مسیر' };
  }
  return { km: null, source: '—' };
};

/** نرمال توقف هر تور — داده ناقص قدیمی را هم پوشش می‌دهد */
const normalizeStops = (t: NonNullable<AssignmentRow['gpsTour']>) => {
  let stopTotal = t.stopTotalHours ?? null;
  let stopEnRoute = t.stopEnRouteHours ?? null;
  let stopLegal = t.stopLegalHours ?? null;
  let stopLegalOutside = t.stopLegalOutsideHours ?? null;
  let stopUnload = t.stopUnloadHours ?? null;
  let stopInsideFence = t.stopSpeedInsideFenceHours ?? null;

  if (stopTotal == null && stopEnRoute != null) {
    stopTotal = stopEnRoute;
    stopEnRoute = null;
  }
  if (stopTotal != null && stopEnRoute != null && stopEnRoute > stopTotal + 0.05) {
    stopEnRoute = null;
  }
  if (stopTotal != null && stopLegalOutside != null && stopLegalOutside > stopTotal + 0.05) {
    stopLegalOutside = null;
  }
  if (stopInsideFence == null && stopTotal != null && stopEnRoute != null) {
    const legalPart = stopLegalOutside ?? 0;
    stopInsideFence = Math.max(0, Math.round((stopTotal - stopEnRoute - legalPart) * 100) / 100);
  }
  return { stopTotal, stopEnRoute, stopLegal, stopLegalOutside, stopUnload, stopInsideFence };
};

type FleetVehicleRow = FleetMapVehicle & {
  imei?: string;
  assetKind?: string | null;
  fleetClass?: 'vehicle' | 'trailer' | string | null;
  brand?: string | null;
  vehicleType?: string | null;
  vehicleTip?: string | null;
  gpsModelName?: string | null;
  odometer?: number | null;
  odometerSourceLabel?: string | null;
  nearestZoneName?: string | null;
  nearestZoneDistance?: number | null;
  lastEventDesc?: string | null;
  engineRpm?: number | null;
  supplyVoltage?: number | null;
  engineOn?: boolean | null;
  usageType?: string | null;
  rangeScope?: 'urban' | 'interurban' | string | null;
};

type FleetRangeScope = 'urban' | 'interurban';

const FLEET_RANGE_FA: Record<FleetRangeScope, string> = {
  interurban: 'محدوده برون شهری',
  urban: 'محدوده شهری',
};

function fleetEmptyCounts(): FleetClassCounts {
  return { moving: 0, stopped: 0, idle_engine: 0, no_signal: 0, total: 0 };
}

function vehicleRangeScope(v: FleetVehicleRow): FleetRangeScope {
  if (v.rangeScope === 'urban' || v.rangeScope === 'interurban') return v.rangeScope;
  if (isHqHubZone(v.nearestZoneName) || isHqHubZone(v.lastEventDesc)) return 'urban';
  const z = String(v.nearestZoneName || '').trim();
  if (z && z !== 'ندارد') return 'interurban';
  return 'interurban';
}

function rowFleetClass(v: FleetVehicleRow): 'vehicle' | 'trailer' {
  return v.fleetClass === 'trailer' || /^T\d/i.test(String(v.vehicleCode || '')) ? 'trailer' : 'vehicle';
}

function buildFleetDialogKey(
  bucket: string,
  opts?: { scope?: FleetRangeScope | null; cls?: 'vehicle' | 'trailer' | null }
) {
  const parts: string[] = [];
  if (opts?.scope) parts.push(opts.scope);
  if (opts?.cls) parts.push(opts.cls);
  parts.push(bucket);
  return parts.join(':');
}

function fleetDialogTitle(raw: string) {
  const { scope, cls, bucket } = parseFleetDialogKey(raw);
  const scopeFa = scope ? `${FLEET_RANGE_FA[scope]} · ` : '';
  const clsFa = cls === 'trailer' ? 'تریلی · ' : cls === 'vehicle' ? 'خودرو · ' : '';
  const isTotalRow = !scope && !cls && ['moving', 'stopped', 'no_signal', 'all'].includes(bucket);
  const prefix = isTotalRow && bucket !== 'all' ? 'جمع کل · ' : '';
  const key = bucket === 'all' ? 'همه' : FLEET_BUCKET_FA[bucket] || bucket;
  return `${scopeFa}${prefix}${clsFa}${key}`;
}

function parseFleetDialogKey(raw: string) {
  const parts = raw.split(':').filter(Boolean);
  let scope: FleetRangeScope | null = null;
  let cls: 'vehicle' | 'trailer' | null = null;
  let bucket = raw;
  if (parts[0] === 'all') {
    return { scope: null, cls: null, bucket: parts.slice(1).join(':') || 'all' };
  }
  let i = 0;
  if (parts[0] === 'urban' || parts[0] === 'interurban') {
    scope = parts[0];
    i = 1;
  }
  if (parts[i] === 'vehicle' || parts[i] === 'trailer') {
    cls = parts[i];
    i += 1;
  }
  if (i < parts.length) bucket = parts.slice(i).join(':');
  return { scope, cls, bucket };
}

function fleetStoppedCombined(c?: FleetClassCounts | null) {
  return (Number(c?.stopped) || 0) + (Number(c?.idle_engine) || 0);
}

type FleetClassCounts = {
  moving?: number;
  stopped?: number;
  idle_engine?: number;
  no_signal?: number;
  total?: number;
};

function fleetVehicleTypeLabel(v: FleetVehicleRow): string {
  if (v.vehicleType) return String(v.vehicleType);
  if (v.assetKind === 'tractor') return 'کشنده';
  if (v.assetKind === 'semi_trailer') return 'نیمه‌یدک';
  return 'سایر';
}

function odometerStatsFromVehicles(items: FleetVehicleRow[]) {
  const values = items
    .map((v) => Number(v.odometer))
    .filter((x) => Number.isFinite(x)) as number[];
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return {
    min: sorted[0],
    max: sorted[sorted.length - 1],
    median: sorted[Math.floor(sorted.length / 2)],
    count: sorted.length,
    items,
  };
}

const FLEET_BUCKET_FA: Record<string, string> = {
  moving: 'در حال حرکت',
  stopped: 'متوقف',
  stopped_pick: 'متوقف — انتخاب زیرمجموعه',
  stopped_off: 'متوقف · موتور خاموش',
  idle_engine: 'متوقف · موتور روشن',
  no_signal: 'بدون سیگنال / موقعیت',
};

const FLEET_PIE_COLORS = ['#16a34a', '#64748b', '#f59e0b', '#ef4444'];

type GpsLiveDashboardTabProps = {
  initialVehicleCode?: string | null;
  onInitialVehicleConsumed?: () => void;
};

const GpsLiveDashboardTab: React.FC<GpsLiveDashboardTabProps> = ({
  initialVehicleCode,
  onInitialVehicleConsumed,
}) => {
  const [mode, setMode] = useState<'vehicle' | 'driver'>('vehicle');
  const [query, setQuery] = useState('');
  const [selectedDriver, setSelectedDriver] = useState<DriverOption | null>(null);
  const [driverSuggestions, setDriverSuggestions] = useState<DriverOption[]>([]);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [options, setOptions] = useState<Array<{ vehicleCode: string; plateNumber?: string; imei?: string }>>([]);
  const [resource, setResource] = useState<any>(null);
  const [capabilities, setCapabilities] = useState<any>(null);
  const [live, setLive] = useState<LiveData | null>(null);
  const [assignments, setAssignments] = useState<AssignmentRow[]>([]);
  const [storedTours, setStoredTours] = useState<any[]>([]);
  const [latestAssignment, setLatestAssignment] = useState<any>(null);
  const [showExtras, setShowExtras] = useState(false);
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const suggestTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchSeqRef = useRef(0);

  const [fleetLoading, setFleetLoading] = useState(false);
  const [fleetError, setFleetError] = useState<string | null>(null);
  const [fleetVehicles, setFleetVehicles] = useState<FleetVehicleRow[]>([]);
  const [fleetCounts, setFleetCounts] = useState<Record<string, number>>({});
  const [fleetCountsByClass, setFleetCountsByClass] = useState<{
    vehicle?: FleetClassCounts;
    trailer?: FleetClassCounts;
  }>({});
  const [fleetFetchedAt, setFleetFetchedAt] = useState<string | null>(null);
  const [fleetDialogBucket, setFleetDialogBucket] = useState<string | null>(null);
  const [odometerDialogOpen, setOdometerDialogOpen] = useState(false);
  const [odometerTypeKey, setOdometerTypeKey] = useState<string | null>(null);
  const [odometerSearch, setOdometerSearch] = useState('');
  const [focusVehicleCode, setFocusVehicleCode] = useState<string | null>(null);

  type FmsUnclearedRow = {
    vehicleCode?: string | null;
    plate?: string | null;
    admissionId?: string | null;
    admissionDisplay?: { jalali?: string | null; time?: string | null };
    hoursOpen?: number | null;
    daysOpen?: number | null;
    receiverName?: string | null;
    statusLabel?: string | null;
    repairCenterName?: string | null;
  };
  const [fmsLoading, setFmsLoading] = useState(false);
  const [fmsUncleared, setFmsUncleared] = useState<FmsUnclearedRow[]>([]);
  const [fmsMeta, setFmsMeta] = useState<{
    vehicleCount?: number;
    admissionCount?: number;
    message?: string | null;
    code?: string;
    ok?: boolean;
  } | null>(null);
  const [fmsDialogOpen, setFmsDialogOpen] = useState(false);

  const loadFmsUncleared = async (refresh = false) => {
    setFmsLoading(true);
    try {
      const q = refresh ? '?refresh=1' : '';
      const res = await fetch(getApiUrl(`gps-live/fms-uncleared-repairs${q}`), {
        headers: authHeaders(),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || 'خطا در استعلام FMS');
      setFmsUncleared(Array.isArray(body.items) ? body.items : []);
      setFmsMeta({
        vehicleCount: body.vehicleCount,
        admissionCount: body.admissionCount,
        message: body.message,
        code: body.code,
        ok: body.ok,
      });
    } catch {
      setFmsUncleared([]);
      setFmsMeta({ message: 'استعلام FMS ناموفق بود', code: 'ERROR', ok: false });
    } finally {
      setFmsLoading(false);
    }
  };

  const loadFleet = async () => {
    setFleetLoading(true);
    setFleetError(null);
    try {
      const res = await fetch(getApiUrl('gps-live/fleet-snapshot'), { headers: authHeaders() });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || 'خطا در دریافت ناوگان');
      setFleetVehicles(Array.isArray(body.vehicles) ? body.vehicles : []);
      setFleetCounts(body.counts && typeof body.counts === 'object' ? body.counts : {});
      setFleetCountsByClass(
        body.countsByClass && typeof body.countsByClass === 'object' ? body.countsByClass : {}
      );
      setFleetFetchedAt(body.fetchedAt || null);
    } catch (e: any) {
      setFleetError(e?.message || 'خطا');
    } finally {
      setFleetLoading(false);
    }
  };

  useEffect(() => {
    loadFleet();
    loadFmsUncleared(false);
  }, []);

  useEffect(() => {
    const code = initialVehicleCode?.trim();
    if (!code) return;
    setMode('vehicle');
    setQuery(code);
    setFocusVehicleCode(code);
    runSearch({ query: code });
    onInitialVehicleConsumed?.();
  }, [initialVehicleCode]);

  const fleetPieData = useMemo(() => {
    const stoppedAll = fleetStoppedCombined(fleetCounts as FleetClassCounts);
    const items = [
      { name: FLEET_BUCKET_FA.moving, key: 'moving', value: Number(fleetCounts.moving) || 0 },
      { name: FLEET_BUCKET_FA.stopped, key: 'stopped_all', value: stoppedAll },
      { name: FLEET_BUCKET_FA.no_signal, key: 'no_signal', value: Number(fleetCounts.no_signal) || 0 },
    ];
    return items.filter((x) => x.value > 0);
  }, [fleetCounts]);

  const derivedCountsByClass = useMemo(() => {
    const vehicle = fleetEmptyCounts();
    const trailer = fleetEmptyCounts();
    for (const v of fleetVehicles) {
      const cls = rowFleetClass(v) === 'trailer' ? trailer : vehicle;
      const b = (v.statusBucket || 'no_signal') as keyof FleetClassCounts;
      if (b !== 'total' && typeof cls[b] === 'number') cls[b] += 1;
      cls.total = (cls.total || 0) + 1;
    }
    if (fleetCountsByClass.vehicle || fleetCountsByClass.trailer) {
      return {
        vehicle: fleetCountsByClass.vehicle || vehicle,
        trailer: fleetCountsByClass.trailer || trailer,
      };
    }
    return { vehicle, trailer };
  }, [fleetCountsByClass, fleetVehicles]);

  const derivedCountsByRange = useMemo(() => {
    const mk = () => ({ vehicle: fleetEmptyCounts(), trailer: fleetEmptyCounts() });
    const interurban = mk();
    const urban = mk();
    for (const v of fleetVehicles) {
      const range = vehicleRangeScope(v);
      const bucket = range === 'urban' ? urban : interurban;
      const cls = rowFleetClass(v) === 'trailer' ? bucket.trailer : bucket.vehicle;
      const b = (v.statusBucket || 'no_signal') as keyof FleetClassCounts;
      if (b !== 'total' && typeof cls[b] === 'number') cls[b] += 1;
      cls.total = (cls.total || 0) + 1;
    }
    return { interurban, urban };
  }, [fleetVehicles]);

  const scopeClassCounts = useCallback(
    (scope: FleetRangeScope, cls: 'vehicle' | 'trailer') => derivedCountsByRange[scope][cls],
    [derivedCountsByRange]
  );

  const fleetDialogList = useMemo(() => {
    if (!fleetDialogBucket) return [];
    const { scope, cls, bucket } = parseFleetDialogKey(fleetDialogBucket);
    let list = fleetVehicles;
    if (scope) list = list.filter((v) => vehicleRangeScope(v) === scope);
    if (cls) list = list.filter((v) => rowFleetClass(v) === cls);
    if (bucket === 'all' || bucket === 'total') return list;
    if (bucket === 'stopped_off') {
      return list.filter((v) => v.statusBucket === 'stopped');
    }
    if (bucket === 'stopped') {
      return list.filter(
        (v) => v.statusBucket === 'stopped' || v.statusBucket === 'idle_engine'
      );
    }
    return list.filter((v) => v.statusBucket === bucket);
  }, [fleetDialogBucket, fleetVehicles]);

  const fleetDialogStoppedPick = useMemo(() => {
    if (!fleetDialogBucket) return null;
    const { scope, cls, bucket } = parseFleetDialogKey(fleetDialogBucket);
    if (bucket !== 'stopped') return null;
    if (cls === 'trailer') return null;
    let idle = 0;
    let off = 0;
    let pickCls: 'vehicle' | 'all' = 'all';
    if (scope && cls === 'vehicle') {
      const c = scopeClassCounts(scope, 'vehicle');
      idle = c.idle_engine ?? 0;
      off = c.stopped ?? 0;
      pickCls = 'vehicle';
    } else if (cls === 'vehicle' && !scope) {
      idle = derivedCountsByClass.vehicle?.idle_engine ?? 0;
      off = derivedCountsByClass.vehicle?.stopped ?? 0;
      pickCls = 'vehicle';
    } else {
      idle = Number(fleetCounts.idle_engine) || 0;
      off = Number(fleetCounts.stopped) || 0;
      pickCls = 'all';
    }
  return {
      scope,
      cls: pickCls,
      idle,
      off,
    };
  }, [fleetDialogBucket, derivedCountsByClass, fleetCounts, scopeClassCounts]);

  const odometerFleetSummary = useMemo(
    () => odometerStatsFromVehicles(fleetVehicles.filter((v) => v.odometer != null)),
    [fleetVehicles]
  );

  const odometerByVehicleType = useMemo(() => {
    const map = new Map<string, FleetVehicleRow[]>();
    for (const v of fleetVehicles) {
      if (v.odometer == null || !Number.isFinite(v.odometer)) continue;
      const label = fleetVehicleTypeLabel(v);
      const list = map.get(label) || [];
      list.push(v);
      map.set(label, list);
    }
    return [...map.entries()]
      .map(([label, items]) => {
        const st = odometerStatsFromVehicles(items);
        return st ? { label, ...st } : null;
      })
      .filter(Boolean) as Array<{
      label: string;
      min: number;
      max: number;
      median: number;
      count: number;
      items: FleetVehicleRow[];
    }>;
  }, [fleetVehicles]);

  const odometerBrandInType = useMemo(() => {
    if (!odometerTypeKey) return [];
    const inType = fleetVehicles.filter(
      (v) =>
        v.odometer != null &&
        Number.isFinite(v.odometer) &&
        fleetVehicleTypeLabel(v) === odometerTypeKey
    );
    const map = new Map<string, FleetVehicleRow[]>();
    for (const v of inType) {
      const brandLabel = [v.brand, v.vehicleTip].filter(Boolean).join(' · ') || 'نامشخص';
      const list = map.get(brandLabel) || [];
      list.push(v);
      map.set(brandLabel, list);
    }
    return [...map.entries()]
      .map(([label, items]) => {
        const st = odometerStatsFromVehicles(items);
        return st ? { label, ...st } : null;
      })
      .filter(Boolean) as Array<{
      label: string;
      min: number;
      max: number;
      median: number;
      count: number;
      items: FleetVehicleRow[];
    }>;
  }, [fleetVehicles, odometerTypeKey]);

  const odometerVehicleList = useMemo(() => {
    const q = odometerSearch.trim().toLowerCase();
    return fleetVehicles
      .filter((v) => v.odometer != null && Number.isFinite(v.odometer))
      .filter((v) => {
        if (!q) return true;
        const code = String(v.vehicleCode || '').toLowerCase();
        const plate = String(v.plateNumber || '').toLowerCase();
        return code.includes(q) || plate.includes(q);
      })
      .sort((a, b) => Number(a.odometer) - Number(b.odometer));
  }, [fleetVehicles, odometerSearch]);

  const mapVehicles: FleetMapVehicle[] = useMemo(
    () =>
      fleetVehicles
        .filter((v) => v.lat != null && v.lng != null)
        .map((v) => ({
          vehicleCode: v.vehicleCode,
          plateNumber: v.plateNumber,
          lat: Number(v.lat),
          lng: Number(v.lng),
          statusBucket: v.statusBucket,
          statusLabel: v.statusLabel,
          speed: v.speed,
        })),
    [fleetVehicles]
  );

  const lastEventLabel = useMemo(() => {
    if (!live?.lastEventDesc || live.lastEventDesc === 'ندارد') return 'ندارد';
    return live.lastEventDesc;
  }, [live]);

  const odometerLabel = useMemo(() => {
    if (live?.odometer == null) return 'بدون کیلومترشمار';
    const tag = (live as any)?.realMileageLabelFa || live.odometerSourceLabel || '—';
    return `${Number(live.odometer).toLocaleString('fa-IR')} (${tag})`;
  }, [live]);

  const roundNum = (n: number | null | undefined, digits = 1) => {
    if (n == null || !Number.isFinite(n)) return null;
    const p = 10 ** digits;
    return Math.round(n * p) / p;
  };

  const visibleAssignments = useMemo(() => {
    if (!assignments.length) return [];
    if (mode === 'vehicle' && resource?.vehicleCode) {
      const code = String(resource.vehicleCode);
      return assignments.filter(
        (a) => !a.vehicleCode || String(a.vehicleCode) === code
      );
    }
    if (mode === 'driver' && latestAssignment?.driverName) {
      const name = String(latestAssignment.driverName).trim();
      return assignments.filter((a) => !a.driverName || String(a.driverName).trim() === name);
    }
    return assignments;
  }, [assignments, mode, resource?.vehicleCode, latestAssignment?.driverName]);

  const periodSummary = useMemo(() => {
    // تورمحور: ردیف‌هایی که gpsTour دارند؛ تکراری‌ها با tourStart+tourEnd حذف می‌شوند
    const withTour = visibleAssignments.filter((a) => a.gpsTour);
    const seen = new Set<string>();
    const tours: AssignmentRow[] = [];
    for (const a of withTour) {
      const t = a.gpsTour!;
      const key =
        t.tourStart && t.tourEnd
          ? `${t.tourStart}|${t.tourEnd}`
          : `${a.announcementId}|${t.startDisplay?.jalali || ''}|${t.endDisplay?.jalali || ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      tours.push(a);
    }

    // اگر assignments خالی از تور بود، از storedTours استفاده کن
    if (!tours.length && storedTours.length) {
      for (const st of storedTours) {
        const key = `${st.tourStart || ''}|${st.tourEnd || ''}|${st.tourId || ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        tours.push({
          announcementId: st.announcementId || st.tourId || key,
          finance: null,
          gpsTour: {
            selectedSource: st.selectedSource,
            selectedMileage: st.selectedMileage,
            mileageCan: st.mileageCan,
            mileageGps: st.mileageGps,
            mileageGpsTrack: st.mileageGpsTrack,
            drivingHours: st.drivingHours,
            stopTotalHours: st.stopTotalHours,
            stopEnRouteHours: st.stopEnRouteHours,
            stopLegalHours: st.stopLegalHours,
            stopUnloadHours: st.stopUnloadHours,
            fuelUsedTotal: st.fuelUsedTotal,
            fuelLPer100Km: st.fuelLPer100Km,
            hoursTotal: st.hoursTotal,
            tourStart: st.tourStart,
            tourEnd: st.tourEnd,
            startHub: st.startHub,
            endHub: st.endHub,
            startDisplay: st.startDisplay,
            endDisplay: st.endDisplay,
            unloadStops: st.unloadStops,
          },
        });
      }
    }

    if (!tours.length) return null;

    const mileageBySource: Record<string, number> = {};
    let mileageTotal = 0;
    let mileageCount = 0;
    let hoursTotal = 0;
    let hoursTotalCount = 0;
    let drivingHours = 0;
    let drivingCount = 0;
    let stopTotal = 0;
    let stopTotalCount = 0;
    let stopEnRoute = 0;
    let stopEnRouteCount = 0;
    let stopLegal = 0;
    let stopLegalCount = 0;
    let stopLegalOutside = 0;
    let stopLegalOutsideCount = 0;
    let stopInsideFence = 0;
    let stopInsideFenceCount = 0;
    let stopBranch = 0;
    let stopBranchCount = 0;
    let fuelUsedSum = 0;
    let fuelUsedCount = 0;
    let fuelKmSum = 0;
    const branchMap = new Map<string, number>();

    for (const a of tours) {
      const t = a.gpsTour!;
      const stops = normalizeStops(t);
      const picked = pickTourMileage(a);
      if (picked.km != null) {
        mileageTotal += picked.km;
        mileageCount += 1;
        mileageBySource[picked.source] = (mileageBySource[picked.source] || 0) + picked.km;
      }

      let tourHours = t.hoursTotal;
      if (tourHours == null && t.tourStart && t.tourEnd) {
        const s = new Date(t.tourStart).getTime();
        const e = new Date(t.tourEnd).getTime();
        if (Number.isFinite(s) && Number.isFinite(e) && e > s) {
          tourHours = (e - s) / 3600000;
        }
      }
      if (tourHours != null && Number.isFinite(tourHours)) {
        hoursTotal += tourHours;
        hoursTotalCount += 1;
      }
      if (t.drivingHours != null && Number.isFinite(t.drivingHours)) {
        drivingHours += t.drivingHours;
        drivingCount += 1;
      }
      if (stops.stopTotal != null) {
        stopTotal += stops.stopTotal;
        stopTotalCount += 1;
      }
      if (stops.stopEnRoute != null) {
        stopEnRoute += stops.stopEnRoute;
        stopEnRouteCount += 1;
      }
      if (stops.stopLegal != null) {
        stopLegal += stops.stopLegal;
        stopLegalCount += 1;
      }
      if (stops.stopLegalOutside != null) {
        stopLegalOutside += stops.stopLegalOutside;
        stopLegalOutsideCount += 1;
      }
      if (stops.stopInsideFence != null) {
        stopInsideFence += stops.stopInsideFence;
        stopInsideFenceCount += 1;
      }

      let branchH = stops.stopUnload;
      if (branchH == null && t.unloadStops?.length) {
        branchH = t.unloadStops.reduce((s, u) => s + (u.hours || 0), 0);
      }
      if (branchH != null && Number.isFinite(branchH) && branchH > 0) {
        stopBranch += branchH;
        stopBranchCount += 1;
      }
      for (const u of t.unloadStops || []) {
        if (!u.zone || u.hours == null || !Number.isFinite(u.hours)) continue;
        branchMap.set(u.zone, (branchMap.get(u.zone) || 0) + u.hours);
      }

      if (t.fuelUsedTotal != null && Number.isFinite(t.fuelUsedTotal)) {
        fuelUsedSum += t.fuelUsedTotal;
        fuelUsedCount += 1;
        if (picked.km != null && picked.km > 0) fuelKmSum += picked.km;
      }
    }

    const drivingPlusStop =
      drivingCount || stopTotalCount
        ? Math.round((drivingHours + stopTotal) * 100) / 100
        : null;
    const unclassifiedHours =
      hoursTotalCount && drivingPlusStop != null
        ? Math.round((hoursTotal - drivingPlusStop) * 100) / 100
        : null;

    const drivingPercent =
      hoursTotal > 0 && drivingCount > 0
        ? Math.round((drivingHours / hoursTotal) * 1000) / 10
        : null;
    const classifiedPercent =
      hoursTotal > 0 && drivingPlusStop != null
        ? Math.round((drivingPlusStop / hoursTotal) * 1000) / 10
        : null;

    let avgFuelL100: number | null = null;
    let fuelMethod: 'weighted' | 'per_tour_avg' | null = null;
    if (fuelUsedSum > 0 && fuelKmSum > 0) {
      avgFuelL100 = Math.round((fuelUsedSum / fuelKmSum) * 100 * 100) / 100;
      fuelMethod = 'weighted';
    } else {
      const rates = tours
        .map((a) => a.gpsTour?.fuelLPer100Km)
        .filter((x): x is number => x != null && Number.isFinite(x));
      if (rates.length) {
        avgFuelL100 = Math.round((rates.reduce((s, x) => s + x, 0) / rates.length) * 100) / 100;
        fuelMethod = 'per_tour_avg';
      }
    }
    const fuelTourCount = tours.filter(
      (a) => a.gpsTour?.fuelUsedTotal != null && Number.isFinite(a.gpsTour.fuelUsedTotal)
    ).length;

    // فاصله پایان تور تا شروع تور بعدی (مرتب‌سازی صعودی)
    const ordered = [...tours].sort((a, b) => {
      const sa = a.gpsTour?.tourStart ? new Date(a.gpsTour.tourStart).getTime() : 0;
      const sb = b.gpsTour?.tourStart ? new Date(b.gpsTour.tourStart).getTime() : 0;
      return sa - sb;
    });
    const gaps: Array<{
      fromJalali: string;
      fromTime: string;
      toJalali: string;
      toTime: string;
      hours: number;
      fromHub?: string | null;
      toHub?: string | null;
    }> = [];
    for (let i = 0; i < ordered.length - 1; i += 1) {
      const cur = ordered[i].gpsTour!;
      const next = ordered[i + 1].gpsTour!;
      const end = cur.tourEnd ? new Date(cur.tourEnd).getTime() : NaN;
      const start = next.tourStart ? new Date(next.tourStart).getTime() : NaN;
      if (!Number.isFinite(end) || !Number.isFinite(start) || start < end) continue;
      const gapH = Math.round(((start - end) / 3600000) * 100) / 100;
      gaps.push({
        fromJalali: cur.endDisplay?.jalali || '—',
        fromTime: cur.endDisplay?.time || '',
        toJalali: next.startDisplay?.jalali || '—',
        toTime: next.startDisplay?.time || '',
        hours: gapH,
        fromHub: cur.endHub,
        toHub: next.startHub,
      });
    }
    const gapAvg =
      gaps.length > 0
        ? Math.round((gaps.reduce((s, g) => s + g.hours, 0) / gaps.length) * 100) / 100
        : null;

    const branchBreakdown = [...branchMap.entries()]
      .map(([zone, hours]) => ({ zone, hours: Math.round(hours * 100) / 100 }))
      .sort((a, b) => b.hours - a.hours);

    return {
      tourCount: tours.length,
      mileageTotal: mileageCount ? Math.round(mileageTotal * 10) / 10 : null,
      mileageBySource,
      hoursTotal: hoursTotalCount ? Math.round(hoursTotal * 100) / 100 : null,
      drivingHours: drivingCount ? Math.round(drivingHours * 100) / 100 : null,
      drivingPercent,
      classifiedPercent,
      drivingPlusStop,
      unclassifiedHours,
      stopTotal: stopTotalCount ? Math.round(stopTotal * 100) / 100 : null,
      stopEnRoute: stopEnRouteCount ? Math.round(stopEnRoute * 100) / 100 : null,
      stopLegal: stopLegalCount ? Math.round(stopLegal * 100) / 100 : null,
      stopLegalOutside: stopLegalOutsideCount ? Math.round(stopLegalOutside * 100) / 100 : null,
      stopInsideFence: stopInsideFenceCount ? Math.round(stopInsideFence * 100) / 100 : null,
      stopBranch: stopBranchCount ? Math.round(stopBranch * 100) / 100 : null,
      avgFuelL100,
      fuelMethod,
      fuelTourCount,
      fuelUsedSum: fuelUsedCount ? Math.round(fuelUsedSum * 10) / 10 : null,
      gaps,
      gapAvg,
      branchBreakdown,
    };
  }, [visibleAssignments, storedTours]);

  useEffect(() => {
    if (mode !== 'driver') {
      setDriverSuggestions([]);
      setSuggestError(null);
      return;
    }
    if (suggestTimer.current) clearTimeout(suggestTimer.current);
    if (!query.trim() || query.trim().length < 2 || selectedDriver?.name === query.trim()) {
      setDriverSuggestions([]);
      setSuggestError(null);
      return;
    }
    suggestTimer.current = setTimeout(async () => {
      try {
        const res = await fetch(
          getApiUrl(`gps-live/search-drivers?q=${encodeURIComponent(query.trim())}`),
          { headers: authHeaders() }
        );
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          console.warn('search-drivers failed', body);
          setDriverSuggestions([]);
          setSuggestError(
            res.status === 403
              ? 'دسترسی جستجوی راننده ندارید.'
              : body.message || 'خطا در پیشنهاد نام راننده'
          );
          return;
        }
        setSuggestError(null);
        setDriverSuggestions(Array.isArray(body.drivers) ? body.drivers : []);
      } catch (e) {
        console.warn('search-drivers error', e);
        setDriverSuggestions([]);
        setSuggestError('ارتباط با سرور برای پیشنهاد راننده برقرار نشد.');
      }
    }, 250);
    return () => {
      if (suggestTimer.current) clearTimeout(suggestTimer.current);
    };
  }, [query, mode, selectedDriver]);

  const runSearch = async (forced?: { query?: string; driverId?: string | null; driverName?: string }) => {
    const q = (forced?.query ?? selectedDriver?.name ?? query).trim();
    if (!q) {
      setError(mode === 'vehicle' ? 'کد خودرو یا پلاک را وارد کنید.' : 'نام راننده را وارد کنید.');
      return;
    }
    const seq = ++searchSeqRef.current;
    setLoading(true);
    setError(null);
    setOptions([]);
    setDriverSuggestions([]);
    setShowExtras(false);
    setResource(null);
    setLive(null);
    setAssignments([]);
    setStoredTours([]);
    setLatestAssignment(null);
    setCapabilities(null);
    setFocusVehicleCode(null);
    try {
      const endpoint = mode === 'vehicle' ? 'gps-live/lookup-vehicle' : 'gps-live/lookup-driver';
      const res = await fetch(getApiUrl(endpoint), {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          query: q,
          driverId: forced?.driverId ?? selectedDriver?.id ?? undefined,
          fromDate: fromDate || undefined,
          toDate: toDate || undefined,
        }),
      });
      const body = await res.json().catch(() => ({}));

      if (seq !== searchSeqRef.current) return;

      if (res.status === 409 && Array.isArray(body.drivers)) {
        setDriverSuggestions(body.drivers);
        setError(body.message || 'چند راننده پیدا شد؛ یکی را از لیست انتخاب کنید.');
        return;
      }
      if (res.status === 409 && Array.isArray(body.options)) {
        setOptions(body.options);
        setError(body.message || 'چند نتیجه پیدا شد.');
        return;
      }
      if (!res.ok) throw new Error(body.message || 'خطا در دریافت اطلاعات لحظه‌ای');

      setResource(body.resource || null);
      setCapabilities(body.capabilities || null);
      setLive(body.live || null);
      setAssignments(Array.isArray(body.assignments) ? body.assignments : []);
      setStoredTours(Array.isArray(body.storedTours) ? body.storedTours : []);
      setLatestAssignment(body.latestAssignment || null);
      if (body.resource?.vehicleCode) setFocusVehicleCode(body.resource.vehicleCode);
      if (body.message) setError(body.message);
    } catch (e: any) {
      if (seq !== searchSeqRef.current) return;
      setError(e?.message || 'خطا');
    } finally {
      if (seq === searchSeqRef.current) setLoading(false);
    }
  };

  const pickFleetVehicleOnMap = (code: string) => {
    setMode('vehicle');
    setQuery(code);
    setFocusVehicleCode(code);
    runSearch({ query: code });
  };

  return (
    <div className="space-y-4">
      <div className="border rounded-lg bg-white p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-slate-800">ناوگان لحظه‌ای (GPS)</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              وضعیت همهٔ خودروهای ثبت‌شده در منابع GPS — با ورود به این تب یک‌بار بروز می‌شود؛ برای تازه‌سازی دکمهٔ بروزرسانی را بزنید
              {fleetFetchedAt ? ` · آخرین: ${new Date(fleetFetchedAt).toLocaleTimeString('fa-IR')}` : ''}
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setOdometerTypeKey(null);
                setOdometerSearch('');
                setOdometerDialogOpen(true);
              }}
              className="px-3 py-1.5 text-xs border rounded-md bg-white hover:bg-slate-50"
            >
              کیلومتر واقعی ناوگان
            </button>
            <button
              type="button"
              disabled={fleetLoading || fmsLoading}
              onClick={() => {
                loadFleet();
                loadFmsUncleared(true);
              }}
              className="px-3 py-1.5 text-xs rounded-md bg-sky-600 text-white disabled:opacity-50"
            >
              {fleetLoading || fmsLoading ? 'در حال دریافت…' : 'بروزرسانی ناوگان'}
            </button>
          </div>
        </div>
        {fleetError && (
          <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded p-2">
            {fleetError}
          </div>
        )}
        <div className="overflow-x-auto border rounded-lg">
          <table className="w-full text-[11px] text-center min-w-[640px]">
            <thead className="bg-slate-50">
              <tr>
                <th className="p-2 border text-right">دسته</th>
                <th className="p-2 border">جمع</th>
                <th className="p-2 border">در حال حرکت</th>
                <th className="p-2 border">متوقف</th>
                <th className="p-2 border">بدون سیگنال</th>
              </tr>
            </thead>
            <tbody>
              {(
                [
                  ['interurban', FLEET_RANGE_FA.interurban],
                  ['urban', FLEET_RANGE_FA.urban],
                ] as const
              ).map(([scope, sectionLabel]) => (
                <React.Fragment key={scope}>
                  <tr className="bg-slate-100/90">
                    <td colSpan={5} className="p-2 border text-right font-bold text-slate-800">
                      {sectionLabel}
                    </td>
                  </tr>
                  {(
                    [
                      ['vehicle', 'خودرو (کشنده/باری)'],
                      ['trailer', 'تریلی یخچالی (کد T…)'],
                    ] as const
                  ).map(([cls, label]) => {
                    const c = scopeClassCounts(scope, cls);
                    return (
                      <tr key={`${scope}-${cls}`} className="hover:bg-slate-50">
                        <td className="p-2 border text-right font-medium pr-4">{label}</td>
                        {(
                          [
                            ['all', c?.total ?? 0],
                            ['moving', c?.moving ?? 0],
                            ['stopped', fleetStoppedCombined(c)],
                            ['no_signal', c?.no_signal ?? 0],
                          ] as const
                        ).map(([k, n]) => (
                          <td key={k} className="p-2 border tabular-nums">
                            <button
                              type="button"
                              className="text-sky-800 hover:underline"
                              onClick={() => setFleetDialogBucket(`${scope}:${cls}:${k}`)}
                            >
                              {fmtEn(n, 0)}
                            </button>
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </React.Fragment>
              ))}
              <tr className="bg-sky-50 font-medium">
                <td className="p-2 border text-right">جمع کل</td>
                {(
                  [
                    ['total', fleetCounts.total ?? 0, 'moving'],
                    ['moving', fleetCounts.moving ?? 0, 'moving'],
                    ['stopped', fleetStoppedCombined(fleetCounts as FleetClassCounts), 'all:stopped'],
                    ['no_signal', fleetCounts.no_signal ?? 0, 'no_signal'],
                  ] as const
                ).map(([k, n, dialogKey]) => (
                  <td key={k} className="p-2 border tabular-nums">
                    <button
                      type="button"
                      className="hover:underline"
                      onClick={() =>
                        setFleetDialogBucket(
                          k === 'total' ? 'moving' : dialogKey === 'all:stopped' ? 'all:stopped' : dialogKey
                        )
                      }
                    >
                      {fmtEn(n, 0)}
                    </button>
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
          <p className="text-[10px] text-slate-500 px-2 py-1">
            محدوده شهری = داخل/نزدیک حصارهای ستاد و مجتمع؛ برون‌شهری = دور از ستاد و نزدیک حصار دیگر.
            متوقف = روشن + خاموش. ولتاژ در لیست متوقف‌ها.
          </p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
          <button
            type="button"
            onClick={() => setFmsDialogOpen(true)}
            className="text-right rounded-lg border border-amber-300 bg-amber-50/80 p-3 hover:bg-amber-100 transition"
          >
            <div className="text-xs text-amber-950 font-medium">تعمیرگاه FMS — ترخیص‌نشده</div>
            <div className="text-2xl font-bold text-amber-950 tabular-nums">
              {fmtEn(fmsMeta?.vehicleCount ?? 0, 0)}{' '}
              <span className="text-sm font-semibold text-amber-800">
                خودرو · {fmtEn(fmsMeta?.admissionCount ?? 0, 0)} پذیرش
              </span>
            </div>
            <div className="text-[10px] text-amber-900/80 mt-1">
              استعلام جدا از سامانه ناوگان میهن (نه King)
              {fmsMeta?.code === 'NO_ENDPOINT'
                ? ' — تا مسیر API را در سرور نگذارید، عدد اینجا صفر می‌ماند'
                : ''}
            </div>
          </button>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 min-h-[380px]">
            <GpsFleetLiveMap
              vehicles={mapVehicles}
              selectedVehicleCode={focusVehicleCode || undefined}
              resetBoundsKey={fleetFetchedAt}
              onPickVehicle={pickFleetVehicleOnMap}
            />
          </div>
          <div className="flex flex-col items-center justify-center min-h-[200px]">
            {fleetPieData.length ? (
              <ResponsiveContainer width="100%" height={220}>
                <PieChart>
                  <Pie
                    data={fleetPieData}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    innerRadius={50}
                    outerRadius={80}
                    paddingAngle={2}
                  >
                    {fleetPieData.map((_, i) => (
                      <Cell key={i} fill={FLEET_PIE_COLORS[i % FLEET_PIE_COLORS.length]} />
                    ))}
                  </Pie>
                </PieChart>
              </ResponsiveContainer>
            ) : (
              <div className="text-sm text-slate-400">دادهٔ ناوگان برای نمودار نیست</div>
            )}
            <ul className="text-xs text-slate-600 space-y-1 w-full px-2">
              {fleetPieData.map((x, i) => (
                <li key={x.key} className="flex justify-between">
                  <span>{x.name}</span>
                  <span className="font-semibold tabular-nums">{x.value.toLocaleString('fa-IR')}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>

      {fmsDialogOpen && (
        <div
          className="fixed inset-0 z-[75] bg-black/40 flex items-center justify-center p-4"
          onClick={() => setFmsDialogOpen(false)}
        >
          <div
            className="bg-white rounded-xl shadow-xl w-full max-w-3xl max-h-[85vh] overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b font-bold text-slate-800">
              تعمیرگاه — پذیرش ترخیص‌نشده (FMS)
            </div>
            {fmsMeta?.message && (
              <div className="mx-4 mt-3 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded p-2">
                {fmsMeta.message}
              </div>
            )}
            <div className="overflow-auto p-3">
              <table className="w-full text-[11px] text-right border-collapse min-w-[520px]">
                <thead className="bg-slate-100">
                  <tr>
                    <th className="p-2 border">کد خودرو</th>
                    <th className="p-2 border">پلاک</th>
                    <th className="p-2 border">شماره پذیرش</th>
                    <th className="p-2 border">ورود به تعمیرگاه</th>
                    <th className="p-2 border">مدت در تعمیرگاه</th>
                    <th className="p-2 border">تحویل‌گیرنده</th>
                  </tr>
                </thead>
                <tbody>
                  {!fmsUncleared.length && (
                    <tr>
                      <td colSpan={6} className="p-6 text-center text-slate-500">
                        {fmsLoading ? 'در حال استعلام…' : 'موردی نیست'}
                      </td>
                    </tr>
                  )}
                  {fmsUncleared.map((r) => (
                    <tr key={`${r.admissionId}-${r.vehicleCode}`} className="border-t hover:bg-slate-50">
                      <td className="p-2 border tabular-nums">{r.vehicleCode || '—'}</td>
                      <td className="p-2 border">{r.plate || '—'}</td>
                      <td className="p-2 border tabular-nums font-medium">{r.admissionId || '—'}</td>
                      <td className="p-2 border">
                        <JalaliTimeStack
                          jalali={r.admissionDisplay?.jalali}
                          time={r.admissionDisplay?.time}
                        />
                      </td>
                      <td className="p-2 border">
                        <HoursDaysCell hours={r.hoursOpen} />
                      </td>
                      <td className="p-2 border text-[10px]">{r.receiverName || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="p-3 border-t">
              <button
                type="button"
                className="w-full py-2 text-sm border rounded-md"
                onClick={() => setFmsDialogOpen(false)}
              >
                بستن
              </button>
            </div>
          </div>
        </div>
      )}

      {fleetDialogBucket && (
        <div
          className="fixed inset-0 z-[75] bg-black/40 flex items-center justify-center p-4"
          onClick={() => setFleetDialogBucket(null)}
        >
          <div
            className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[80vh] overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b font-bold text-slate-800">
              {fleetDialogStoppedPick
                ? `${
                    fleetDialogStoppedPick.scope
                      ? `${FLEET_RANGE_FA[fleetDialogStoppedPick.scope]} · `
                      : fleetDialogStoppedPick.cls === 'all'
                        ? 'جمع کل · '
                        : ''
                  }${
                    fleetDialogStoppedPick.cls === 'vehicle' ? 'خودرو · ' : ''
                  }${FLEET_BUCKET_FA.stopped}`
                : fleetDialogTitle(fleetDialogBucket || '')}
            </div>
            <div className="overflow-y-auto p-3 space-y-2">
              {fleetDialogStoppedPick ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    className="border-2 border-amber-200 rounded-lg p-4 text-right hover:bg-amber-50"
                    onClick={() =>
                      setFleetDialogBucket(
                        buildFleetDialogKey('idle_engine', {
                          scope: fleetDialogStoppedPick.scope,
                          cls: fleetDialogStoppedPick.cls === 'vehicle' ? 'vehicle' : null,
                        })
                      )
                    }
                  >
                    <div className="font-semibold text-amber-950">{FLEET_BUCKET_FA.idle_engine}</div>
                    <div className="text-2xl font-bold tabular-nums mt-1">
                      {fmtEn(fleetDialogStoppedPick.idle, 0)}
                    </div>
                  </button>
                  <button
                    type="button"
                    className="border-2 border-slate-200 rounded-lg p-4 text-right hover:bg-slate-50"
                    onClick={() =>
                      setFleetDialogBucket(
                        buildFleetDialogKey('stopped_off', {
                          scope: fleetDialogStoppedPick.scope,
                          cls: fleetDialogStoppedPick.cls === 'vehicle' ? 'vehicle' : null,
                        })
                      )
                    }
                  >
                    <div className="font-semibold text-slate-800">{FLEET_BUCKET_FA.stopped_off}</div>
                    <div className="text-2xl font-bold tabular-nums mt-1">
                      {fmtEn(fleetDialogStoppedPick.off, 0)}
                    </div>
                  </button>
                </div>
              ) : null}
              {!fleetDialogStoppedPick &&
                fleetDialogList.map((v) => {
                  const raw = fleetDialogBucket || '';
                  const stoppedList =
                    raw.includes('stopped') ||
                    raw.includes('idle_engine') ||
                    raw.includes('stopped_off') ||
                    v.statusBucket === 'stopped' ||
                    v.statusBucket === 'idle_engine';
                  return (
                <button
                  key={`${v.vehicleCode}-${v.imei || v.plateNumber || ''}`}
                  type="button"
                  className="w-full text-right border rounded-md p-2 hover:bg-sky-50 text-sm"
                  onClick={() => {
                    setFleetDialogBucket(null);
                    pickFleetVehicleOnMap(v.vehicleCode);
                  }}
                >
                  <div className="font-semibold">
                    کد {v.vehicleCode}
                    {v.plateNumber ? ` — ${v.plateNumber}` : ''}
                  </div>
                  <div className="text-xs text-slate-500 space-y-0.5">
                    {v.nearestZoneName && v.nearestZoneName !== 'ندارد' ? (
                      <div>حصار نزدیک (پلتفرم GPS): {v.nearestZoneName}</div>
                    ) : null}
                    {v.lastEventDesc && v.lastEventDesc !== 'ندارد' ? (
                      <div>آخرین رویداد: {v.lastEventDesc}</div>
                    ) : null}
                    {!v.nearestZoneName && (!v.lastEventDesc || v.lastEventDesc === 'ندارد') ? (
                      <div>—</div>
                    ) : null}
                    {v.speed != null ? <div>سرعت: {v.speed} km/h</div> : null}
                    {v.statusLabel ? <div>{v.statusLabel}</div> : null}
                    {stoppedList && v.supplyVoltage != null ? (
                      <div>ولتاژ (ai2/io66): {roundNum(v.supplyVoltage, 1)} V</div>
                    ) : stoppedList && v.supplyVoltage == null ? (
                      <div>ولتاژ: ندارد</div>
                    ) : null}
                  </div>
                </button>
                  );
                })}
              {!fleetDialogStoppedPick && !fleetDialogList.length && (
                <div className="text-center text-slate-500 text-sm py-6">موردی نیست</div>
              )}
            </div>
            <div className="p-3 border-t">
              <button
                type="button"
                className="w-full py-2 text-sm border rounded-md"
                onClick={() => setFleetDialogBucket(null)}
              >
                بستن
              </button>
            </div>
          </div>
        </div>
      )}

      {odometerDialogOpen && (
        <div
          className="fixed inset-0 z-[75] bg-black/40 flex items-center justify-center p-4"
          onClick={() => {
            setOdometerDialogOpen(false);
            setOdometerTypeKey(null);
            setOdometerSearch('');
          }}
        >
          <div
            className="bg-white rounded-xl shadow-xl w-full max-w-3xl max-h-[85vh] overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b font-bold text-slate-800 flex items-center justify-between gap-2">
              <span>کیلومترشمار واقعی ناوگان (آخرین موقعیت King)</span>
              {odometerTypeKey ? (
                <button
                  type="button"
                  className="text-xs font-normal text-sky-700 border rounded px-2 py-1"
                  onClick={() => setOdometerTypeKey(null)}
                >
                  بازگشت به انواع خودرو
                </button>
              ) : null}
            </div>
            <div className="overflow-y-auto p-4 space-y-4 text-sm">
              {odometerFleetSummary ? (
                <div className="border-2 border-slate-200 rounded-lg p-4 bg-slate-50">
                  <div className="text-xs text-slate-600 mb-2">کل ناوگان (دارای کیلومترشمار)</div>
                  <div className="grid grid-cols-2 gap-3 text-center">
                    <div>
                      <div className="text-slate-500 text-xs">کمینه</div>
                      <div className="text-xl font-bold tabular-nums">{fmtEn(odometerFleetSummary.min, 1)}</div>
                    </div>
                    <div>
                      <div className="text-slate-500 text-xs">بیشینه</div>
                      <div className="text-xl font-bold tabular-nums">{fmtEn(odometerFleetSummary.max, 1)}</div>
                    </div>
                  </div>
                  <div className="text-center mt-2 text-xs text-slate-600 tabular-nums">
                    تعداد خودرو: {fmtEn(odometerFleetSummary.count, 0)}
                  </div>
                </div>
              ) : (
                <div className="text-slate-500 text-sm">کیلومترشمار در ناوگان نیست.</div>
              )}

              {!odometerTypeKey ? (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-700">بر اساس نوع خودرو — برای جزئیات برند کلیک کنید</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {odometerByVehicleType.map((s) => (
                      <button
                        key={s.label}
                        type="button"
                        onClick={() => setOdometerTypeKey(s.label)}
                        className="text-right border rounded-lg p-3 hover:bg-sky-50 transition"
                      >
                        <div className="font-semibold text-slate-800">{s.label}</div>
                        <div className="text-[11px] text-slate-500 mt-1 tabular-nums">
                          کمینه {fmtEn(s.min, 1)} · بیشینه {fmtEn(s.max, 1)} · تعداد {fmtEn(s.count, 0)}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-700">
                    نوع: {odometerTypeKey} — برند / مدل
                  </div>
                  {odometerBrandInType.map((s) => (
                    <div key={s.label} className="border rounded-lg p-3">
                      <div className="font-semibold text-slate-800">{s.label}</div>
                      <div className="grid grid-cols-4 gap-2 text-xs text-center mt-2 tabular-nums">
                        <div>
                          <div className="text-slate-500">کمینه</div>
                          <div className="font-bold">{fmtEn(s.min, 1)}</div>
                        </div>
                        <div>
                          <div className="text-slate-500">میانه</div>
                          <div className="font-bold">{fmtEn(s.median, 1)}</div>
                        </div>
                        <div>
                          <div className="text-slate-500">بیشینه</div>
                          <div className="font-bold">{fmtEn(s.max, 1)}</div>
                        </div>
                        <div>
                          <div className="text-slate-500">تعداد</div>
                          <div className="font-bold">{fmtEn(s.count, 0)}</div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="border-t pt-4 space-y-2">
                <div className="text-xs font-semibold text-slate-700">ریز ناوگان — جستجو با کد یا پلاک</div>
                <input
                  type="text"
                  value={odometerSearch}
                  onChange={(e) => setOdometerSearch(e.target.value)}
                  placeholder="مثلاً 104"
                  className="w-full border rounded-md px-3 py-2 text-sm tabular-nums"
                  dir="ltr"
                />
                <div className="border rounded-lg overflow-x-auto max-h-56 overflow-y-auto">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-50 sticky top-0">
                      <tr>
                        <th className="p-2">کد</th>
                        <th className="p-2">پلاک</th>
                        <th className="p-2">نوع / برند</th>
                        <th className="p-2">km</th>
                        <th className="p-2">منبع</th>
                      </tr>
                    </thead>
                    <tbody>
                      {!odometerVehicleList.length && (
                        <tr>
                          <td colSpan={5} className="p-3 text-center text-slate-500">
                            {odometerSearch.trim() ? 'موردی نیست' : 'کیلومترشمار ندارد'}
                          </td>
                        </tr>
                      )}
                      {odometerVehicleList.map((v) => (
                        <tr key={`${v.vehicleCode}-${v.imei || ''}`} className="border-t">
                          <td className="p-2 font-mono tabular-nums">{v.vehicleCode}</td>
                          <td className="p-2 tabular-nums">{v.plateNumber || '—'}</td>
                          <td className="p-2">
                            {[fleetVehicleTypeLabel(v), v.brand].filter(Boolean).join(' · ') || '—'}
                          </td>
                          <td className="p-2 font-semibold tabular-nums">{fmtEn(v.odometer, 1)}</td>
                          <td className="p-2">{v.odometerSourceLabel || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
            <div className="p-3 border-t">
              <button
                type="button"
                className="w-full py-2 text-sm border rounded-md"
                onClick={() => {
                  setOdometerDialogOpen(false);
                  setOdometerTypeKey(null);
                  setOdometerSearch('');
                }}
              >
                بستن
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="text-sm font-bold text-slate-700 pt-2 border-t">جستجو و جزئیات خودرو / راننده</div>

      <div className="flex flex-wrap items-end gap-3 bg-slate-50 border border-slate-200 rounded-lg p-4">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => {
              setMode('vehicle');
              setSelectedDriver(null);
              setDriverSuggestions([]);
            }}
            className={`px-3 py-2 text-sm rounded-md border ${
              mode === 'vehicle' ? 'bg-sky-600 text-white border-sky-600' : 'bg-white text-slate-700'
            }`}
          >
            جستجو پلاک / کد خودرو
          </button>
          <button
            type="button"
            onClick={() => setMode('driver')}
            className={`px-3 py-2 text-sm rounded-md border ${
              mode === 'driver' ? 'bg-sky-600 text-white border-sky-600' : 'bg-white text-slate-700'
            }`}
          >
            جستجو راننده
          </button>
        </div>
        <div className="flex-1 min-w-[220px] relative">
          <label className="text-xs text-slate-600">
            {mode === 'vehicle' ? 'پلاک یا کد خودرو' : 'نام / فامیلی راننده (پیشنهاد نام کامل)'}
          </label>
          <input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedDriver(null);
            }}
            onKeyDown={(e) => e.key === 'Enter' && runSearch()}
            className="mt-1 w-full border rounded-md px-3 py-2 text-sm"
            placeholder={mode === 'vehicle' ? 'مثلاً کد کشنده یا پلاک' : 'مثلاً کیهانی'}
          />
          {mode === 'driver' && suggestError && (
            <div className="mt-1 text-[11px] text-rose-700">{suggestError}</div>
          )}
          {mode === 'driver' && driverSuggestions.length > 0 && (
            <div className="absolute z-20 left-0 right-0 mt-1 max-h-56 overflow-auto bg-white border rounded-md shadow-lg">
              {driverSuggestions.map((d, i) => (
                <button
                  key={`${d.kind}-${d.id}-${i}`}
                  type="button"
                  className="block w-full text-right px-3 py-2 text-sm hover:bg-sky-50 border-b last:border-0"
                  onClick={() => {
                    setSelectedDriver(d);
                    setQuery(d.name);
                    setDriverSuggestions([]);
                    setSuggestError(null);
                    runSearch({ query: d.name, driverId: d.id || null });
                  }}
                >
                  {d.label}
                  <span className="text-[10px] text-slate-400 mr-2">
                    {d.kind === 'company' ? 'شرکتی' : d.kind === 'personal' ? 'شخصی' : 'از تخصیص'}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
        <div>
          <label className="text-xs text-slate-600">از تاریخ (شمسی)</label>
          <input
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            placeholder="خالی = ۳۰/۶۰ روز اخیر"
            className="mt-1 w-40 border rounded-md px-3 py-2 text-sm"
          />
        </div>
        <div>
          <label className="text-xs text-slate-600">تا تاریخ</label>
          <input
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            placeholder="خالی = امروز"
            className="mt-1 w-36 border rounded-md px-3 py-2 text-sm"
          />
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => runSearch()}
          className="px-4 py-2 bg-sky-600 text-white rounded-md text-sm hover:bg-sky-700 disabled:opacity-50"
        >
          {loading ? 'در حال دریافت…' : 'جستجو'}
        </button>
      </div>

      <p className="text-xs text-slate-500">
        در بازه انتخابی، تورهای GPS ذخیره‌شده و تخصیص ترابری هم‌زمان نشان داده می‌شوند. جزئیات رانندگی/توقف فقط اگر
        قبلاً در مالی ذخیره شده باشد پر می‌شود.
      </p>

      {error && (
        <div className="text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-3">{error}</div>
      )}

      {!!options.length && (
        <div className="border rounded-lg p-3 bg-white space-y-2">
          <div className="text-sm font-semibold text-slate-800">انتخاب یکی از نتایج خودرو:</div>
          {options.map((o) => (
            <button
              key={`${o.vehicleCode}-${o.imei}`}
              type="button"
              className="block w-full text-right text-sm px-3 py-2 border rounded-md hover:bg-sky-50"
              onClick={() => {
                setQuery(o.vehicleCode);
                setMode('vehicle');
                runSearch({ query: o.vehicleCode });
              }}
            >
              کد {o.vehicleCode}
              {o.plateNumber ? ` — پلاک ${o.plateNumber}` : ''}
              {o.imei ? ` — IMEI ${o.imei}` : ''}
            </button>
          ))}
        </div>
      )}

      {(resource || live) && !loading && (
        <div className="border rounded-lg bg-white overflow-hidden">
          <div className="px-4 py-3 border-b font-semibold text-slate-800 text-sm flex items-center justify-between gap-2">
            <span>
              وضعیت لحظه‌ای GPS
              {resource?.vehicleCode ? ` — کد ${resource.vehicleCode}` : ''}
            </span>
            {latestAssignment?.driverName && (
              <span className="text-xs font-normal text-slate-500">
                آخرین تخصیص: {latestAssignment.driverName} — {lineLabel(latestAssignment.lineType)}
              </span>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="p-2 whitespace-nowrap">مدل / پلاک</th>
                  <th className="p-2 whitespace-nowrap">وضعیت GPS</th>
                  <th className="p-2 whitespace-nowrap">سرعت لحظه‌ای</th>
                  <th className="p-2 whitespace-nowrap">نزدیک‌ترین حصار</th>
                  <th className="p-2 whitespace-nowrap">آخرین رویداد</th>
                  <th className="p-2 whitespace-nowrap">کیلومترشمار</th>
                  <th className="p-2 whitespace-nowrap">اطلاعات اضافی</th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-t align-middle">
                  <td className="p-2">
                    <div className="font-semibold text-slate-800">
                      {resource?.gpsModelName || live?.name || '—'}
                    </div>
                    <div className="text-slate-600">{resource?.plateNumber || '—'}</div>
                    {resource?.vehicleCode && (
                      <div className="text-[10px] text-slate-400">کد {resource.vehicleCode}</div>
                    )}
                  </td>
                  <td className="p-2">
                    <span
                      className={
                        live?.moving ? 'text-emerald-700 font-semibold' : 'text-slate-800 font-semibold'
                      }
                    >
                      {live?.statusLabel || '—'}
                    </span>
                    {live?.groupName && live.groupName !== 'ندارد' && (
                      <div className="text-[10px] text-slate-500">گروه: {live.groupName}</div>
                    )}
                  </td>
                  <td className="p-2 font-semibold">
                    {live?.speed != null ? `${live.speed} km/h` : '—'}
                  </td>
                  <td className="p-2">
                    {live?.nearestZoneName && live.nearestZoneName !== 'ندارد'
                      ? live.nearestZoneName
                      : '—'}
                  </td>
                  <td className="p-2 max-w-[220px]">
                    <div className="truncate" title={lastEventLabel}>
                      {lastEventLabel}
                    </div>
                    {live?.lastEventDisplay?.jalali && (
                      <div className="text-[10px] text-slate-500">
                        {live.lastEventDisplay.jalali} {live.lastEventDisplay.time || ''}
                      </div>
                    )}
                  </td>
                  <td className="p-2 whitespace-nowrap">{odometerLabel}</td>
                  <td className="p-2">
                    <button
                      type="button"
                      onClick={() => setShowExtras(true)}
                      className="px-3 py-1.5 rounded-md border border-sky-300 bg-sky-50 text-sky-800 hover:bg-sky-100 text-xs"
                    >
                      اطلاعات اضافی
                    </button>
                    {!!storedTours.length && (
                      <div className="text-[10px] text-slate-500 mt-1">
                        تور ذخیره‌شده در بازه: {storedTours.length}
                      </div>
                    )}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}

      {showExtras && (resource || live) && (
        <div
          className="fixed inset-0 z-[70] bg-black/40 flex items-center justify-center p-4"
          onClick={() => setShowExtras(false)}
        >
          <div
            className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[85vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b flex items-center justify-between">
              <h3 className="font-bold text-slate-800 text-sm">اطلاعات اضافی GPS</h3>
              <button
                type="button"
                className="text-sm px-2 py-1 border rounded-md"
                onClick={() => setShowExtras(false)}
              >
                بستن
              </button>
            </div>
            <div className="p-4 space-y-3 text-sm text-slate-700">
              <div className="grid grid-cols-2 gap-2">
                <div>پلاک: {resource?.plateNumber || 'ندارد'}</div>
                <div>مدل GPS: {resource?.gpsModelName || live?.name || 'ندارد'}</div>
                <div>گروه: {live?.groupName || 'ندارد'}</div>
                <div>وضعیت: {live?.statusLabel || 'ندارد'}</div>
                <div className="col-span-2">
                  وضعیت موتور (سرعت + ولتاژ ai2/io66): {(live as any)?.statusLabel || live?.statusLabel || '—'}
                </div>
                <div>
                  ولتاژ:{' '}
                  {(live as any)?.supplyVoltage != null
                    ? `${roundNum((live as any).supplyVoltage, 1)} V`
                    : 'ندارد'}
                </div>
                <div className="col-span-2">
                  نزدیک‌ترین حصار: {live?.nearestZoneName || 'ندارد'}
                </div>
                <div>سرعت: {live?.speed != null ? `${live.speed} km/h` : 'ندارد'}</div>
                <div>
                  دور موتور (پشتیبان):{' '}
                  {roundNum((live as any)?.engineRpm ?? live?.canTaho, 0) != null
                    ? `${roundNum((live as any)?.engineRpm ?? live?.canTaho, 0)} rpm`
                    : 'ندارد'}
                </div>
                <div className="col-span-2">
                  سیگنال: gpslev={val(live?.gpslev)} | hdop={val(live?.hdop)} | gsm={val(live?.gsmlev)}
                </div>
                <div className="col-span-2">کیلومترشمار: {odometerLabel}</div>
                <div>سطح باک: {val(live?.tankLevel, '%')}</div>
                <div>سوخت تجمعی: {val(live?.fuelTotal)}</div>
                <div>دمای موتور: {val(live?.engineTemp, '°C')}</div>
                <div>ساعت موتور: {val(live?.engineHours)}</div>
                <div className="col-span-2">آخرین رویداد: {lastEventLabel}</div>
                <div className="col-span-2">تور ذخیره‌شده در بازه: {storedTours.length}</div>
              </div>

              <div className="border-t pt-3">
                <div className="font-semibold text-slate-800 mb-2">هشدارهای لحظه‌ای</div>
                {live?.alerts?.length ? (
                  <ul className="space-y-1">
                    {live.alerts.map((a, i) => (
                      <li
                        key={`${a.type}-${i}`}
                        className="text-xs bg-amber-50 border border-amber-200 rounded px-2 py-1.5 text-amber-950"
                      >
                        {a.label}
                        {a.value != null && a.value !== '' ? `: ${String(a.value)}` : ''}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="text-xs text-slate-500">هشداری نیست</div>
                )}
              </div>

              {capabilities?.hint && (
                <div className="text-xs text-indigo-800 bg-indigo-50 border border-indigo-100 rounded p-2">
                  {capabilities.hint}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {periodSummary && (resource || live) && (
        <div className="border rounded-lg bg-white overflow-hidden">
          <div className="px-4 py-3 border-b font-semibold text-slate-800 text-sm">
            خلاصه عملکرد در بازه
            <span className="text-xs font-normal text-slate-500 mr-2">
              (پیمایش ترکیبی از انتخاب مالی هر تور: مصوب / CAN / GPS / مسیر)
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="p-2 whitespace-nowrap">پیمایش ترکیبی</th>
                  <th className="p-2 whitespace-nowrap">تعداد تور</th>
                  <th className="p-2 whitespace-nowrap">مدت کل تور (دیواری)</th>
                  <th className="p-2 whitespace-nowrap">رانندگی</th>
                  <th className="p-2 whitespace-nowrap">توقف سرعتی</th>
                  <th className="p-2 whitespace-nowrap">توقف شعب (حصار)</th>
                  <th className="p-2 whitespace-nowrap">تراز زمان</th>
                  <th className="p-2 whitespace-nowrap">میانگین مصرف</th>
                  <th className="p-2 whitespace-nowrap min-w-[200px]">
                    فاصله بین تورها
                    <div className="text-[9px] font-normal text-slate-400 mt-0.5">
                      از پایان تور قبلی تا شروع تور بعدی
                    </div>
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-t align-top">
                  <td className="p-2">
                    {periodSummary.mileageTotal != null ? (
                      <>
                        <div className="font-semibold text-slate-800 tabular-nums">
                          {fmtEn(periodSummary.mileageTotal, 1)} km
                        </div>
                        <div className="text-[10px] text-slate-500 space-y-0.5 mt-1 tabular-nums">
                          {Object.entries(periodSummary.mileageBySource).map(([src, km]) => (
                            <div key={src}>
                              {src}: {fmtEn(Number(km), 1)}
                            </div>
                          ))}
                        </div>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="p-2 font-semibold tabular-nums">
                    {fmtEn(periodSummary.tourCount, 0)}
                  </td>
                  <td className="p-2">
                    <HoursDaysCell hours={periodSummary.hoursTotal} />
                    <div className="text-[10px] text-slate-500 mt-1">شروع تا پایان تورها</div>
                  </td>
                  <td className="p-2">
                    <HoursDaysCell hours={periodSummary.drivingHours} />
                    <div className="text-[10px] text-slate-500 mt-1 tabular-nums">
                      {periodSummary.drivingPercent != null
                        ? `${fmtEn(periodSummary.drivingPercent, 1)}% از مدت کل`
                        : '—'}
                    </div>
                  </td>
                  <td className="p-2">
                    <HoursDaysCell hours={periodSummary.stopTotal} />
                    <div className="text-[10px] text-slate-500 mt-1 space-y-0.5">
                      <div>
                        بین‌راهی: <HoursDaysCell hours={periodSummary.stopEnRoute} />
                      </div>
                      <div>
                        خواب قانونی (خارج حصار):{' '}
                        <HoursDaysCell hours={periodSummary.stopLegalOutside} />
                      </div>
                      <div>
                        سرعتی داخل حصار: <HoursDaysCell hours={periodSummary.stopInsideFence} />
                      </div>
                      {periodSummary.stopLegal != null &&
                        periodSummary.stopLegalOutside != null &&
                        periodSummary.stopLegal > periodSummary.stopLegalOutside + 0.05 && (
                          <div>
                            خواب کل (با داخل حصار): <HoursDaysCell hours={periodSummary.stopLegal} />
                          </div>
                        )}
                      <div className="text-slate-400">زیرمجموعه توقف سرعتی ≈0</div>
                    </div>
                  </td>
                  <td className="p-2">
                    <HoursDaysCell hours={periodSummary.stopBranch} />
                    <div className="text-[10px] text-amber-800 mt-0.5">
                      جدا از توقف سرعتی — ورود/خروج حصار
                    </div>
                    {periodSummary.branchBreakdown.length > 0 && (
                      <div className="text-[10px] text-slate-500 mt-1 space-y-0.5 max-h-28 overflow-auto">
                        {periodSummary.branchBreakdown.slice(0, 8).map((b) => (
                          <div key={b.zone} className="flex flex-wrap gap-1 items-baseline">
                            <span>{b.zone}:</span>
                            <HoursDaysCell hours={b.hours} />
                          </div>
                        ))}
                        {periodSummary.branchBreakdown.length > 8 && (
                          <div>و {periodSummary.branchBreakdown.length - 8} مورد دیگر…</div>
                        )}
                      </div>
                    )}
                  </td>
                  <td className="p-2 min-w-[160px]">
                    <div className="flex flex-wrap gap-1 items-baseline">
                      <span>رانندگی+توقف سرعتی:</span>
                      <HoursDaysCell hours={periodSummary.drivingPlusStop} />
                    </div>
                    <div className="mt-1 flex flex-wrap gap-1 items-baseline">
                      <span
                        className={
                          periodSummary.unclassifiedHours != null &&
                          periodSummary.unclassifiedHours > 1
                            ? 'text-amber-800'
                            : ''
                        }
                      >
                        طبقه‌بندی‌نشده:
                      </span>
                      <HoursDaysCell hours={periodSummary.unclassifiedHours} />
                    </div>
                    <div className="text-[10px] text-slate-500 mt-1 tabular-nums">
                      {periodSummary.classifiedPercent != null
                        ? `${fmtEn(periodSummary.classifiedPercent, 1)}% پوشش GPS`
                        : '—'}
                      <div className="mt-0.5">
                        = مدت کل − (رانندگی + توقف سرعتی)
                      </div>
                      <div className="text-slate-400">
                        معمولاً قطع سیگنال / فاصله زیاد نقاط / سرعت بین ۰ تا ۵
                      </div>
                    </div>
                  </td>
                  <td className="p-2">
                    {periodSummary.avgFuelL100 != null ? (
                      <div className="tabular-nums font-semibold">
                        {fmtEn(periodSummary.avgFuelL100, 2)} L/100km
                      </div>
                    ) : (
                      '—'
                    )}
                    {periodSummary.fuelUsedSum != null && (
                      <div className="text-[10px] text-slate-500 tabular-nums">
                        سوخت کل: {fmtEn(periodSummary.fuelUsedSum, 1)} L
                      </div>
                    )}
                    <div className="text-[10px] text-slate-500 mt-1 leading-snug">
                      از پیام‌های King داخل هر تور: اختلاف سوخت تجمعی CAN/IO
                      {periodSummary.fuelTourCount > 0
                        ? ` (${fmtEn(periodSummary.fuelTourCount, 0)} تور دارای داده)`
                        : ' — اگر دستگاه سوخت نفرستد خالی می‌ماند'}
                      {periodSummary.fuelMethod === 'per_tour_avg'
                        ? ' · میانگین ساده تورها'
                        : periodSummary.fuelMethod === 'weighted'
                          ? ' · وزنی روی کل بازه'
                          : ''}
                    </div>
                  </td>
                  <td className="p-2 min-w-[200px]">
                    {periodSummary.gaps.length === 0 ? (
                      <span className="text-slate-400">تور متوالی کافی نیست</span>
                    ) : (
                      <div className="text-[11px] text-slate-700 space-y-2 max-h-44 overflow-auto tabular-nums">
                        {periodSummary.gaps.length > 1 && periodSummary.gapAvg != null && (
                          <div className="text-slate-500 border-b pb-1">
                            میانگین فواصل: {fmtEn(periodSummary.gapAvg, 2)} h
                          </div>
                        )}
                        {periodSummary.gaps.map((g, i) => (
                          <div key={i} className="border rounded px-2 py-1.5 bg-slate-50 leading-snug">
                            <div className="font-semibold text-slate-800 mb-1">
                              تور {i + 1} → {i + 2}: {fmtEn(g.hours, 2)} h
                            </div>
                            <div>
                              <span className="text-slate-500">پایان: </span>
                              <JalaliTimeStack
                                jalali={g.fromJalali}
                                time={g.fromTime}
                                hub={g.fromHub}
                              />
                            </div>
                            <div className="mt-1">
                              <span className="text-slate-500">شروع: </span>
                              <JalaliTimeStack
                                jalali={g.toJalali}
                                time={g.toTime}
                                hub={g.toHub}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}

      {(resource || latestAssignment) && (
      <div className="border rounded-lg bg-white overflow-hidden">
        <div className="px-4 py-3 border-b font-semibold text-slate-800 text-sm">
          تخصیص‌های ترابری در بازه + آمار ذخیره‌شده مالی/GPS
          {resource?.vehicleCode ? ` — کد ${resource.vehicleCode}` : ''}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="p-2">تاریخ تور/تخصیص</th>
                <th className="p-2">لاین</th>
                <th className="p-2">راننده</th>
                <th className="p-2">خودرو</th>
                <th className="p-2">مقاصد تخصیص‌شده</th>
                <th className="p-2">وضعیت</th>
                <th className="p-2">حصارهای ویزیت‌شده (رسیدن / معطل)</th>
                <th className="p-2">مصوب/منبع</th>
                <th className="p-2">رانندگی</th>
                <th className="p-2">توقف</th>
                <th className="p-2">سوخت</th>
                <th className="p-2">سرعت غیرمجاز</th>
              </tr>
            </thead>
            <tbody>
              {!visibleAssignments.length && (
                <tr>
                  <td colSpan={12} className="p-4 text-center text-slate-500">
                    {loading
                      ? 'در حال دریافت…'
                      : resource || latestAssignment
                        ? 'تخصیصی در این بازه برای این جستجو نیست'
                        : 'هنوز نتیجه‌ای نیست — خودرو/راننده و بازه را جستجو کنید'}
                  </td>
                </tr>
              )}
              {visibleAssignments.map((a) => (
                <tr key={a.announcementId} className="border-t align-top">
                  <td className="p-2 whitespace-nowrap tabular-nums">
                    <JalaliTimeStack
                      jalali={a.gpsTour?.startDisplay?.jalali || a.assignmentDisplay?.jalali}
                      time={a.gpsTour?.startDisplay?.time || a.assignmentDisplay?.time}
                    />
                    {a.gpsTour?.endDisplay?.jalali && (
                      <div className="text-[10px] text-slate-500 mt-1 border-t pt-1">
                        <div className="text-slate-600">پایان</div>
                        <JalaliTimeStack
                          jalali={a.gpsTour.endDisplay.jalali}
                          time={a.gpsTour.endDisplay.time}
                        />
                      </div>
                    )}
                  </td>
                  <td className="p-2">{lineLabel(a.lineType)}</td>
                  <td className="p-2">{a.driverName || '—'}</td>
                  <td className="p-2">
                    {a.vehicleCode || '—'}
                    {a.vehiclePlate ? ` / ${a.vehiclePlate}` : ''}
                  </td>
                  <td className="p-2 min-w-[140px]">
                    {a.assignedDestinationsLabel ? (
                      <div className="space-y-0.5">
                        <div className="font-medium text-slate-800">{a.assignedDestinationsLabel}</div>
                        {(a.assignedDestinations || []).slice(0, 4).map((d, i) => (
                          <div key={i} className="text-[10px] text-slate-500">
                            {d.city}
                            {d.representativeName ? ` — ${d.representativeName}` : ''}
                            {d.tonnageKg != null ? ` (${d.tonnageKg} kg)` : ''}
                          </div>
                        ))}
                        {a.destinationMatchWeak && (
                          <div className="text-[10px] text-amber-700">
                            هشدار: مقاصد اعلام‌بار با حصارهای این تور هم‌خوان نیست
                          </div>
                        )}
                      </div>
                    ) : (
                      <span className="text-slate-400">تخصیص متصل نشد</span>
                    )}
                  </td>
                  <td className="p-2">{a.status || '—'}</td>
                  <td className="p-2 min-w-[220px]">
                    {a.gpsTour ? (
                      <div className="space-y-1">
                        <div className="text-[10px] text-slate-500">
                          {a.gpsTour.startHub || '—'} → {a.gpsTour.endHub || '—'}
                        </div>
                        {(a.gpsTour.unloadStops || []).length ? (
                          (a.gpsTour.unloadStops || []).map((u, i) => (
                            <div key={i} className="bg-slate-50 border rounded px-1.5 py-1">
                              <div className="font-medium text-slate-800">{u.zone || '—'}</div>
                              <div className="text-[10px] text-slate-600">
                                رسیدن: {u.fromJalali || '—'}
                                {u.fromTime ? ` ${u.fromTime}` : ''}
                              </div>
                              <div className="text-[10px] text-slate-600">
                                خروج: {u.toJalali || '—'}
                                {u.toTime ? ` ${u.toTime}` : ''}
                              </div>
                              <div className="text-[10px] text-amber-800">
                                معطل در حصار: {u.hours != null ? `${u.hours} س` : '—'}
                                {u.legalHours != null && u.legalHours > 0
                                  ? ` (از این مقدار خواب ${u.legalHours} س)`
                                  : ''}
                              </div>
                            </div>
                          ))
                        ) : (
                          <div className="text-slate-500">{a.gpsTour.unloadStations || '—'}</div>
                        )}
                      </div>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="p-2">
                    {a.finance?.approvedKilometers != null
                      ? `${fmtEn(a.finance.approvedKilometers, 1)} (مصوب)`
                      : a.gpsTour?.selectedMileage != null
                        ? `${fmtEn(a.gpsTour.selectedMileage, 1)} (${a.gpsTour.selectedSource || 'انتخاب'})`
                        : a.gpsTour?.mileageCan != null
                          ? `${fmtEn(a.gpsTour.mileageCan, 1)} (can)`
                          : '—'}
                  </td>
                  <td className="p-2 tabular-nums">
                    {a.gpsTour?.drivingHours != null ? `${fmtEn(a.gpsTour.drivingHours, 2)} h` : '—'}
                  </td>
                  <td className="p-2 tabular-nums">
                    {a.gpsTour?.stopTotalHours != null ? `${fmtEn(a.gpsTour.stopTotalHours, 2)} h` : '—'}
                    {a.gpsTour?.stopUnloadHours != null ? (
                      <div className="text-[10px] text-slate-500">
                        تخلیه {fmtEn(a.gpsTour.stopUnloadHours, 2)} h
                      </div>
                    ) : null}
                  </td>
                  <td className="p-2 tabular-nums">
                    {a.gpsTour?.fuelUsedTotal != null
                      ? `${fmtEn(a.gpsTour.fuelUsedTotal, 1)} L${
                          a.gpsTour.fuelLPer100Km != null
                            ? ` (${fmtEn(a.gpsTour.fuelLPer100Km, 2)} L/100)`
                            : ''
                        }`
                      : 'ندارد'}
                  </td>
                  <td className="p-2 whitespace-nowrap">
                    {a.gpsTour?.overspeedRuleCount != null && a.gpsTour.overspeedRuleCount > 0
                      ? `${a.gpsTour.overspeedRuleCount} بار`
                      : a.gpsTour
                        ? '۰'
                        : '—'}
                    {a.gpsTour?.maxSpeed != null && a.gpsTour.maxSpeed > 0 ? (
                      <div className="text-[10px] text-rose-700">max {a.gpsTour.maxSpeed}</div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      )}
    </div>
  );
};

export default GpsLiveDashboardTab;
