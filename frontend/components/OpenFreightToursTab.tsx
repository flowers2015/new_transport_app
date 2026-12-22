import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getApiUrl, getAuthHeaders } from '../utils/apiConfig';
import GpsFleetLiveMap, { FleetMapVehicle } from './GpsFleetLiveMap';

type TimeStack = { jalali?: string | null; time?: string | null };
type LiveGps = {
  nearestZone?: string | null;
  atStaffDepot?: boolean;
  speed?: number | null;
  statusLabel?: string;
  temp1?: number | null;
  fridgeSensorAbsent?: boolean;
  fridgeAlert?: boolean;
  lat?: number | null;
  lng?: number | null;
};

type OpenTourRow = {
  announcementId: string;
  announcementCode?: string | null;
  lineType?: string;
  status?: string;
  driverName?: string | null;
  vehicleCode?: string | null;
  vehiclePlate?: string | null;
  daysOpen?: number | null;
  approvedMissionDays?: number | null;
  approvedMissionDaysLabel?: string | null;
  lastDestinationCity?: string | null;
  approvedMissionRouteCity?: string | null;
  daysOverApproved?: number | null;
  tourElapsedDays?: number | null;
  tourElapsedHours?: number | null;
  missionDaysDelta?: number | null;
  kmSinceTourStart?: number | null;
  tourResolution?: {
    status?: 'open' | 'closed' | 'uncertain';
    statusFa?: string;
    score?: number;
    reasons?: string[];
    fakeExit?: boolean;
  } | null;
  loadingPlace?: string | null;
  zoneSource?: string | null;
  departureAlert?: {
    level?: string;
    code?: string;
    message?: string;
    hoursAssignedOpen?: number | null;
  } | null;
  dataReview?: { code?: string; days?: number; message?: string } | null;
  destinationsLabel?: string;
  rowKind?: string | null;
  warehouseLoading?: {
    status?: string | null;
    statusFa?: string;
    isDairyLine?: boolean;
    startedDisplay?: TimeStack;
    endedDisplay?: TimeStack;
    hoursInLoading?: number | null;
    hoursSinceLoadingEnd?: number | null;
  } | null;
  assignedDisplay?: TimeStack;
  warehouseGps?: {
    entry?: (TimeStack & { zone?: string }) | null;
    exit?: (TimeStack & { zone?: string; inferred?: boolean }) | null;
    tourEnd?: (TimeStack & { zone?: string }) | null;
  };
  zoneVisits?: Array<{ type?: string; zone?: string } & TimeStack>;
  fenceStops?: Array<{
    zone?: string;
    inJalali?: string | null;
    inTime?: string | null;
    outJalali?: string | null;
    outTime?: string | null;
    inside?: boolean;
    durationFa?: string;
  }>;
  liveGps?: LiveGps | null;
  gpsTour?: {
    startHub?: string | null;
    endHub?: string | null;
    startDisplay?: TimeStack;
    endDisplay?: TimeStack;
    mileageCan?: number | null;
  } | null;
  tourJudge?: {
    exitFilledByJudge?: boolean;
    exitSourceFa?: string | null;
  } | null;
};

type QueueSummary = { total: number; byCategory: Array<{ label: string; count: number }> };
type EnRouteSlice = { key: string; label: string; count: number };
type EarlyReturnRow = {
  announcementId: string;
  vehicleCode?: string | null;
  driverName?: string | null;
  destinationsLabel?: string;
  tourElapsedDays?: number | null;
  approvedMissionDays?: number | null;
  lastDestinationCity?: string | null;
};
type KingEventsMeta = {
  limit?: number;
  offset?: number;
  pendingTotal?: number;
  fetched?: number;
  filled?: number;
  nextOffset?: number;
};

const authHeaders = () => getAuthHeaders();

const lineLabel = (line?: string) => {
  if (!line) return '—';
  if (line === 'IceCream' || line === 'بستنی') return 'بستنی';
  if (line === 'Dairy' || line === 'پاستوریزه') return 'پاستوریزه';
  if (line === 'Ambient' || line === 'لبنیات') return 'لبنیات-فروتلند';
  return line;
};

const fmtEn = (n: number | null | undefined, digits = 1) => {
  if (n == null || !Number.isFinite(n)) return '—';
  return Number(n).toLocaleString('en-US', { maximumFractionDigits: digits });
};

const tourDepartureLooksRecorded = (r: OpenTourRow) =>
  Boolean(
    r.warehouseGps?.exit?.jalali ||
    r.gpsTour?.tourStart ||
    r.gpsTour?.startDisplay?.jalali,
  );

const mergeZoneFromServer = (prev: OpenTourRow[], next: OpenTourRow[]): OpenTourRow[] => {
  const byId = new Map(next.map((r) => [r.announcementId, r]));
  const nextIds = new Set(byId.keys());
  const prevIds = new Set(prev.map((r) => r.announcementId));
  const merged = prev
    .filter((r) => nextIds.has(r.announcementId))
    .map((r) => {
      const n = byId.get(r.announcementId);
      if (!n) return r;
      const hasLive = Boolean(n.liveGps);
      const serverExit = Boolean(n.warehouseGps?.exit?.jalali);
      const serverKm = n.kmSinceTourStart;
      const enRouteEvidence =
        serverExit ||
        (serverKm != null && Number.isFinite(serverKm) && serverKm > 25) ||
        (n.liveGps?.atStaffDepot === false && serverKm != null && serverKm > 8);
      return {
        ...r,
        zoneVisits: n.zoneVisits?.length ? n.zoneVisits : r.zoneVisits,
        fenceStops: Array.isArray(n.fenceStops) ? n.fenceStops : r.fenceStops,
        zoneSource: n.zoneSource ?? r.zoneSource,
        warehouseGps:
          serverExit || n.warehouseGps?.entry?.jalali || n.warehouseGps?.tourEnd?.jalali || n.tourJudge?.exitFilledByJudge
            ? n.warehouseGps
            : r.warehouseGps,
        gpsTour: n.gpsTour ? { ...r.gpsTour, ...n.gpsTour } : r.gpsTour,
        liveGps: n.liveGps ? { ...(r.liveGps || {}), ...n.liveGps } : r.liveGps,
        tourJudge: n.tourJudge ?? r.tourJudge,
        departureAlert:
          n.departureAlert !== undefined && n.departureAlert !== null
            ? n.departureAlert
            : enRouteEvidence && r.departureAlert?.code === 'dairy_loading_done_no_departure'
              ? null
              : tourDepartureLooksRecorded(n) && r.departureAlert?.code === 'dairy_loading_done_no_departure'
                ? null
                : r.departureAlert,
        approvedMissionDays: n.approvedMissionDays ?? r.approvedMissionDays,
        approvedMissionDaysLabel: n.approvedMissionDaysLabel ?? r.approvedMissionDaysLabel,
        tourElapsedDays: n.tourElapsedDays ?? r.tourElapsedDays,
        missionDaysDelta: n.missionDaysDelta ?? r.missionDaysDelta,
        daysOverApproved: n.daysOverApproved ?? r.daysOverApproved,
        kmSinceTourStart: n.kmSinceTourStart ?? r.kmSinceTourStart,
        tourResolution: hasLive ? n.tourResolution ?? r.tourResolution : r.tourResolution,
      };
    });
  const added = next.filter((r) => !prevIds.has(r.announcementId));
  return [...merged, ...added];
};

const zoneEmptyHint = (r: OpenTourRow) => {
  if ((r.zoneVisits || []).length) return null;
  switch (r.zoneSource) {
    case 'king_events_empty':
      return 'رویداد حصار در بازه تور نیست';
    case 'no_imei':
      return 'IMEI خودرو ثبت نشده';
    default:
      return 'بدون رویداد حصار (از King/snapshot)';
  }
};

type SortKey =
  | 'line'
  | 'dest'
  | 'place'
  | 'assigned'
  | 'entry'
  | 'loadStart'
  | 'loadEnd'
  | 'exit'
  | 'km'
  | 'mission'
  | 'driver'
  | 'speed'
  | 'temp';

const timeKey = (stack?: TimeStack | null) =>
  stack?.jalali ? `${stack.jalali} ${stack.time || ''}` : '';

const missionLabel = (r: OpenTourRow) => {
  if (r.approvedMissionDays != null && Number.isFinite(r.approvedMissionDays)) {
    return `${fmtEn(r.approvedMissionDays, 1)} روز`;
  }
  return '—';
};

const sortValue = (r: OpenTourRow, key: SortKey): string | number | null => {
  switch (key) {
    case 'line':
      return lineLabel(r.lineType);
    case 'dest':
      return r.destinationsLabel || '';
    case 'place':
      return r.loadingPlace || r.warehouseLoading?.originCity || '';
    case 'assigned':
      return timeKey(r.assignedDisplay) || null;
    case 'entry':
      return timeKey(r.warehouseGps?.entry) || timeKey(r.warehouseLoading?.startedDisplay) || null;
    case 'loadStart':
      return timeKey(r.warehouseLoading?.startedDisplay) || null;
    case 'loadEnd':
      return timeKey(r.warehouseLoading?.endedDisplay) || null;
    case 'exit':
      return timeKey(r.warehouseGps?.exit) || timeKey(r.gpsTour?.startDisplay) || null;
    case 'km':
      return r.kmSinceTourStart ?? r.gpsTour?.mileageCan ?? null;
    case 'mission':
      return r.approvedMissionDays ?? (r.approvedMissionDaysLabel || null);
    case 'driver':
      return r.driverName || r.vehicleCode || '';
    case 'speed':
      return r.liveGps?.speed ?? null;
    case 'temp':
      return r.liveGps?.temp1 ?? null;
    default:
      return null;
  }
};

const tourExitCell = (r: OpenTourRow) => {
  if (r.gpsTour?.leftCampus && r.gpsTour?.startDisplay?.jalali) {
    return (
      <TimeCell
        stack={r.gpsTour.startDisplay}
        sub={r.gpsTour.startHub ? `${r.gpsTour.startHub} · شروع تور` : 'شروع تور'}
      />
    );
  }
  if (r.warehouseGps?.exit?.jalali) {
    return (
      <TimeCell
        stack={r.warehouseGps.exit}
        sub={
          r.warehouseGps.exit.zone
            ? `${r.warehouseGps.exit.zone}${
                r.tourJudge?.exitSourceFa || r.warehouseGps.exit.inferred ? ' · خروج بارگیری' : ''
              }`
            : null
        }
      />
    );
  }
  if (!r.gpsTour?.startDisplay?.jalali) return <TimeCell stack={null} />;
  return <TimeCell stack={r.gpsTour.startDisplay} sub={r.gpsTour.startHub || null} />;
};

const TimeCell: React.FC<{ stack?: TimeStack | null; sub?: string | null }> = ({ stack, sub }) => (
  <div className="tabular-nums leading-tight min-w-[72px]">
    <div>{stack?.jalali || '—'}</div>
    <div className="text-[10px] text-slate-500">{stack?.time || ''}</div>
    {sub ? <div className="text-[10px] text-slate-600 mt-0.5">{sub}</div> : null}
  </div>
);

const FenceStopStrip: React.FC<{
  stops?: OpenTourRow['fenceStops'];
}> = ({ stops }) => {
  if (!stops?.length) return <span className="text-slate-400">—</span>;
  return (
    <div
      className="overflow-x-auto"
      style={{ width: '27.5rem', maxWidth: '27.5rem' }}
      title="توقف ≥۳۰ دقیقه در حصار غیرستاد — بعد از ۴ کارت اسکرول افقی"
    >
      <div className="flex flex-row flex-nowrap gap-1 w-max">
        {stops.map((s, i) => (
          <div
            key={`${s.zone}-${s.inTime}-${i}`}
            className="shrink-0 rounded border border-slate-200 bg-slate-50 px-1.5 py-1 leading-tight"
            style={{ width: '6.5rem' }}
            title={`${s.zone || ''} · ورود ${s.inJalali || ''} ${s.inTime || ''} · خروج ${
              s.inside ? 'داخل' : `${s.outJalali || ''} ${s.outTime || ''}`
            } · ${s.durationFa || ''}`}
          >
            <div className="text-[10px] font-semibold text-slate-800 truncate">{s.zone || '—'}</div>
            <div className="tabular-nums text-[10px] text-slate-600">
              {s.inTime || '—'}
              {s.inJalali ? <span className="text-slate-400"> {s.inJalali.slice(5)}</span> : null}
            </div>
            <div className="tabular-nums text-[10px] text-slate-600">
              {s.inside ? 'داخل' : s.outTime || '—'}
              {!s.inside && s.outJalali && s.outJalali !== s.inJalali ? (
                <span className="text-slate-400"> {s.outJalali.slice(5)}</span>
              ) : null}
            </div>
            <div className="tabular-nums text-[10px] font-medium text-sky-800">{s.durationFa || '—'}</div>
          </div>
        ))}
      </div>
    </div>
  );
};

const OpenFreightToursTab: React.FC = () => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<OpenTourRow[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [queueSummary, setQueueSummary] = useState<QueueSummary | null>(null);
  const [enRouteByLoading, setEnRouteByLoading] = useState<EnRouteSlice[]>([]);
  const [earlyReturnItems, setEarlyReturnItems] = useState<EarlyReturnRow[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [lineFilter, setLineFilter] = useState('');
  const [personalLines, setPersonalLines] = useState<string[]>(['Dairy']);
  const [filterOverApproved, setFilterOverApproved] = useState(false);
  const [filterTempDrop, setFilterTempDrop] = useState(false);
  const [filterStuckDepot, setFilterStuckDepot] = useState(false);
  const [filterPathKey, setFilterPathKey] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [fleetScope, setFleetScope] = useState<'company' | 'personal'>('company');
  const [kingEventsMeta, setKingEventsMeta] = useState<KingEventsMeta | null>(null);
  const [zoneBackgroundSync, setZoneBackgroundSync] = useState(false);
  const loadGenRef = useRef(0);

  const [dialog, setDialog] = useState<
    | null
    | { type: 'queue' }
    | { type: 'en_route' }
    | { type: 'over_approved' }
    | { type: 'early_return' }
    | { type: 'temp_drop' }
    | { type: 'stuck_depot' }
    | { type: 'notes' }
    | { type: 'map'; row: OpenTourRow }
  >(null);

  const fetchTours = useCallback(
    async (opts: {
      refreshLive: boolean;
      kingEvents: boolean;
      kingEventsAuto?: boolean;
      kingEventsOffset?: number;
    }) => {
      const params = new URLSearchParams();
      if (fleetScope === 'personal') {
        const lines = personalLines.length ? personalLines : ['Dairy'];
        params.set('lineTypes', lines.join(','));
      } else if (lineFilter) {
        params.set('lineType', lineFilter);
      }
      params.set('fleetScope', fleetScope);
      params.set('liveGps', 'true');
      params.set('refreshLive', opts.refreshLive ? 'true' : 'false');
      params.set('kingEvents', opts.kingEvents ? 'true' : 'false');
      if (opts.kingEventsAuto) params.set('kingEventsAuto', '1');
      if (opts.kingEventsOffset != null) {
        params.set('kingEventsOffset', String(opts.kingEventsOffset));
      }
      const res = await fetch(getApiUrl(`gps-live/open-freight-tours?${params}`), {
        headers: authHeaders(),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || 'خطا در دریافت لیست');
      return body;
    },
    [lineFilter, fleetScope, personalLines]
  );

  const applyListBody = useCallback((body: Record<string, unknown>) => {
    setItems(Array.isArray(body.items) ? (body.items as OpenTourRow[]) : []);
    setCounts(body.counts && typeof body.counts === 'object' ? (body.counts as Record<string, number>) : {});
    setQueueSummary((body.queueSummary as QueueSummary) || null);
    setEnRouteByLoading(
      Array.isArray(body.enRouteByLoading) ? (body.enRouteByLoading as EnRouteSlice[]) : []
    );
    setEarlyReturnItems(
      Array.isArray(body.earlyReturnItems) ? (body.earlyReturnItems as EarlyReturnRow[]) : []
    );
    setNotes(Array.isArray(body.notes) ? (body.notes as string[]) : []);
    const km = body.kingEvents;
    if (km && typeof km === 'object') setKingEventsMeta(km as KingEventsMeta);
    else setKingEventsMeta(null);
  }, []);

  const load = useCallback(async () => {
    const gen = ++loadGenRef.current;
    setLoading(true);
    setError(null);
    setZoneBackgroundSync(false);
    try {
      const body1 = await fetchTours({ refreshLive: true, kingEvents: false });
      if (gen !== loadGenRef.current) return;
      applyListBody(body1);

      const rows = Array.isArray(body1.items) ? (body1.items as OpenTourRow[]) : [];
      const needsZones = rows.some(
        (r) =>
          !r.zoneVisits?.length ||
          (!r.warehouseGps?.entry?.jalali && !r.warehouseGps?.exit?.jalali)
      );
      if (needsZones) {
        setZoneBackgroundSync(true);
        try {
          let offset = 0;
          for (let round = 0; round < 4; round++) {
            const body2 = await fetchTours({
              refreshLive: false,
              kingEvents: true,
              kingEventsAuto: true,
              kingEventsOffset: offset,
            });
            if (gen !== loadGenRef.current) return;
            const fresh = Array.isArray(body2.items) ? (body2.items as OpenTourRow[]) : [];
            setItems((prev) => mergeZoneFromServer(prev, fresh));
            const km = body2.kingEvents as KingEventsMeta | undefined;
            if (km && typeof km === 'object') setKingEventsMeta(km);
            if (Array.isArray(body2.earlyReturnItems)) {
              setEarlyReturnItems(body2.earlyReturnItems as EarlyReturnRow[]);
            }
            if (body2.counts && typeof body2.counts === 'object') {
              setCounts((c) => ({ ...c, ...(body2.counts as Record<string, number>) }));
            }
            const pending = km?.pendingTotal ?? 0;
            if (pending <= 0) break;
            const next = km?.nextOffset ?? 0;
            if (round > 0 && next === offset) break;
            offset = next;
          }
        } catch (zoneErr) {
          console.warn('[open-tours] zone background sync:', zoneErr);
        } finally {
          if (gen === loadGenRef.current) setZoneBackgroundSync(false);
        }
      }
    } catch (e: unknown) {
      if (gen === loadGenRef.current) setError(e instanceof Error ? e.message : 'خطا');
    } finally {
      if (gen === loadGenRef.current) setLoading(false);
    }
  }, [applyListBody, fetchTours]);

  useEffect(() => {
    load();
  }, [load]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir('asc');
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const rows = items.filter((r) => {
      if (filterOverApproved && !(r.daysOverApproved != null && r.daysOverApproved > 0)) return false;
      if (filterTempDrop && !r.liveGps?.fridgeAlert) return false;
      if (
        filterStuckDepot &&
        r.departureAlert?.level !== 'critical' &&
        r.departureAlert?.level !== 'warning'
      ) {
        return false;
      }
      if (filterPathKey === 'dairy_load_done_no_tour') {
        if (
          r.departureAlert?.code !== 'dairy_loading_done_no_departure' &&
          r.departureAlert?.code !== 'dairy_at_workshop_no_departure'
        )
          return false;
      } else if (filterPathKey === 'tour_started_stuck_depot') {
        if (r.departureAlert?.code !== 'tour_started_still_at_depot') return false;
      } else if (filterPathKey === 'in_progress') {
        if (r.warehouseLoading?.status !== 'in_progress') return false;
      } else if (filterPathKey === 'completed') {
        if (r.warehouseLoading?.status !== 'completed') return false;
      }
      if (!q) return true;
      return (
        String(r.vehicleCode || '').toLowerCase().includes(q) ||
        String(r.driverName || '').toLowerCase().includes(q) ||
        String(r.announcementCode || '').toLowerCase().includes(q) ||
        String(r.destinationsLabel || '').toLowerCase().includes(q)
      );
    });
    if (!sortKey) return rows;
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const va = sortValue(a, sortKey);
      const vb = sortValue(b, sortKey);
      const aEmpty = va == null || va === '';
      const bEmpty = vb == null || vb === '';
      if (aEmpty && bEmpty) return 0;
      if (aEmpty) return 1;
      if (bEmpty) return -1;
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir;
      return String(va).localeCompare(String(vb), 'fa') * dir;
    });
  }, [items, search, filterOverApproved, filterTempDrop, filterStuckDepot, filterPathKey, sortKey, sortDir]);

  const overApprovedRows = useMemo(
    () => items.filter((r) => r.daysOverApproved != null && r.daysOverApproved > 0),
    [items]
  );
  const tempDropRows = useMemo(() => items.filter((r) => r.liveGps?.fridgeAlert), [items]);
  const stuckDepotRows = useMemo(
    () =>
      items.filter(
        (r) => r.departureAlert?.level === 'critical' || r.departureAlert?.level === 'warning'
      ),
    [items]
  );
  const stuckDepotCount = stuckDepotRows.length;
  const dairyAlertCount = useMemo(
    () =>
      items.filter(
        (r) =>
          r.departureAlert?.code === 'dairy_loading_done_no_departure' ||
          r.departureAlert?.code === 'dairy_at_workshop_no_departure'
      ).length,
    [items],
  );
  const tourStuckDepotCount = useMemo(
    () => items.filter((r) => r.departureAlert?.code === 'tour_started_still_at_depot').length,
    [items],
  );

  const mapVehicle: FleetMapVehicle | null = useMemo(() => {
    if (dialog?.type !== 'map') return null;
    const r = dialog.row;
    const lat = r.liveGps?.lat;
    const lng = r.liveGps?.lng;
    if (lat == null || lng == null || !r.vehicleCode) return null;
    return {
      vehicleCode: r.vehicleCode,
      plateNumber: r.vehiclePlate,
      lat: Number(lat),
      lng: Number(lng),
      statusBucket: r.liveGps?.moving ? 'moving' : 'stopped',
      statusLabel: r.liveGps?.statusLabel,
      speed: r.liveGps?.speed,
    };
  }, [dialog]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-slate-800">تورهای باز — عملیات در مسیر</h3>
          <p className="text-xs text-slate-500 mt-1 max-w-3xl">
            شرکتی = فقط خودرو/تریلی شرکتی در مسیر · شخصی = فقط بارهای پیگیری زنده (پیش‌فرض پاستوریزه)
          </p>
          <div className="flex gap-1 mt-2">
            {(
              [
                ['company', 'شرکتی'],
                ['personal', 'شخصی'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => {
                  setFleetScope(k);
                  if (k === 'personal' && personalLines.length === 0) setPersonalLines(['Dairy']);
                }}
                className={`text-xs px-2.5 py-1 rounded border ${
                  fleetScope === k ? 'bg-sky-600 text-white border-sky-700' : 'bg-white text-slate-700'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <button
          type="button"
          onClick={load}
          disabled={loading}
          className="px-3 py-1.5 text-xs rounded-md bg-sky-600 text-white disabled:opacity-50"
        >
          {loading ? '…' : 'بروزرسانی'}
        </button>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 xl:grid-cols-7 gap-2">
        <button
          type="button"
          onClick={() => setDialog({ type: 'queue' })}
          className="text-right border rounded-lg p-3 bg-white hover:bg-slate-50"
        >
          <div className="text-xs text-slate-600">در نوبت اعلام‌بار</div>
          <div className="text-2xl font-bold tabular-nums">{fmtEn(counts.queueTotal ?? 0, 0)}</div>
        </button>
        <button
          type="button"
          onClick={() => setDialog({ type: 'en_route' })}
          className="text-right border rounded-lg p-3 bg-sky-50 hover:bg-sky-100 border-sky-200"
          title="کلیک: جزئیات — از منوی راهنما توضیحات کامل"
        >
          <div className="text-xs text-sky-900">تابلو اعلام بار (همان تعداد تابلو)</div>
          <div className="text-2xl font-bold tabular-nums">{fmtEn(counts.enRoute ?? 0, 0)}</div>
          {counts.physicallyEnRoute != null ? (
            <div className="text-[10px] text-sky-800 mt-0.5">
              حرکت واقعی: {fmtEn(counts.physicallyEnRoute, 0)}
            </div>
          ) : null}
        </button>
        <button
          type="button"
          onClick={() => {
            setFilterOverApproved(true);
            setFilterTempDrop(false);
            setFilterStuckDepot(false);
            setFilterPathKey(null);
            setDialog({ type: 'over_approved' });
          }}
          className="text-right border rounded-lg p-3 bg-rose-50 hover:bg-rose-100 border-rose-200"
        >
          <div className="text-xs text-rose-900">بیش از روز مصوب</div>
          <div className="text-2xl font-bold tabular-nums">
            {fmtEn(counts.overApprovedDays ?? 0, 0)}
          </div>
        </button>
        <button
          type="button"
          onClick={() => {
            setFilterOverApproved(false);
            setFilterTempDrop(false);
            setFilterStuckDepot(false);
            setFilterPathKey(null);
            setDialog({ type: 'early_return' });
          }}
          className="text-right border rounded-lg p-3 bg-emerald-50 hover:bg-emerald-100 border-emerald-200"
        >
          <div className="text-xs text-emerald-900">کمتر از مصوب (برگشت زود)</div>
          <div className="text-2xl font-bold tabular-nums">
            {fmtEn(earlyReturnItems.length || counts.earlyReturns || 0, 0)}
          </div>
        </button>
        <button
          type="button"
          onClick={() => {
            setFilterTempDrop(true);
            setFilterOverApproved(false);
            setFilterStuckDepot(false);
            setFilterPathKey(null);
            setDialog({ type: 'temp_drop' });
          }}
          className="text-right border rounded-lg p-3 bg-violet-50 hover:bg-violet-100 border-violet-200"
        >
          <div className="text-xs text-violet-900">افت دما (temp1)</div>
          <div className="text-2xl font-bold tabular-nums">{fmtEn(counts.tempDrop ?? 0, 0)}</div>
        </button>
        <button
          type="button"
          onClick={() => {
            setFilterStuckDepot(false);
            setFilterOverApproved(false);
            setFilterTempDrop(false);
            setFilterPathKey('dairy_load_done_no_tour');
            setDialog(null);
          }}
          className="text-right border rounded-lg p-3 bg-amber-50 hover:bg-amber-100 border-amber-300"
        >
          <div className="text-[11px] text-amber-950 font-semibold leading-tight">
            پاستوریزه — بار تمام، شروع تور نشده
          </div>
          <div className="text-2xl font-bold tabular-nums text-amber-900">
            {fmtEn(dairyAlertCount, 0)}
          </div>
        </button>
        <button
          type="button"
          onClick={() => {
            setFilterStuckDepot(false);
            setFilterOverApproved(false);
            setFilterTempDrop(false);
            setFilterPathKey('tour_started_stuck_depot');
            setDialog(null);
          }}
          className="text-right border rounded-lg p-3 bg-red-100 hover:bg-red-200 border-red-400 ring-1 ring-red-300"
        >
          <div className="text-[11px] text-red-950 font-semibold leading-tight">
            شروع تور خورده، هنوز انبار/ستاد
          </div>
          <div className="text-2xl font-bold tabular-nums text-red-900">
            {fmtEn(tourStuckDepotCount, 0)}
          </div>
        </button>
      </div>

      {(zoneBackgroundSync || loading) && (
        <div className="text-[11px] text-sky-900 bg-sky-50 border border-sky-200 rounded-md p-2 flex items-center gap-2">
          <span className="inline-block w-3 h-3 border-2 border-sky-600 border-t-transparent rounded-full animate-spin" />
          <span>
            {loading && !zoneBackgroundSync
              ? 'در حال دریافت لیست خودروهای در مسیر…'
              : 'داده‌های حصار مسیر و جزئیات مکانی در حال بروزرسانی هستند (۱۲ خودرو در هر نوبت از King)…'}
          </span>
        </div>
      )}

      {notes.length > 0 && (
        <button
          type="button"
          onClick={() => setDialog({ type: 'notes' })}
          className="text-[11px] text-sky-800 bg-sky-50 border border-sky-200 rounded-md px-3 py-2 text-right w-full hover:bg-sky-100"
        >
          راهنمای منطق جدول و کارت‌ها ({fmtEn(notes.length, 0)} مورد) — کلیک برای باز کردن
        </button>
      )}

      {error && <div className="text-xs text-amber-800 bg-amber-50 border rounded p-2">{error}</div>}

      <div className="flex flex-wrap gap-2 items-center">
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="جستجو کد خودرو، راننده، مقصد…"
          className="border rounded-md px-3 py-2 text-sm flex-1 min-w-[180px]"
        />
        {fleetScope === 'company' ? (
          <select
            value={lineFilter}
            onChange={(e) => setLineFilter(e.target.value)}
            className="border rounded-md px-2 py-2 text-sm"
          >
            <option value="">همه لاین‌ها</option>
            <option value="Dairy">پاستوریزه</option>
            <option value="IceCream">بستنی</option>
            <option value="Ambient">لبنیات-فروتلند</option>
          </select>
        ) : (
          <div className="flex flex-wrap gap-2 text-xs items-center">
            {(
              [
                ['Dairy', 'پاستوریزه'],
                ['IceCream', 'بستنی'],
                ['Ambient', 'لبنیات-فروتلند'],
              ] as const
            ).map(([k, label]) => {
              const on = personalLines.includes(k);
              return (
                <label key={k} className={`border rounded px-2 py-1 cursor-pointer ${on ? 'bg-sky-50 border-sky-600' : 'bg-white'}`}>
                  <input
                    type="checkbox"
                    className="ml-1"
                    checked={on}
                    onChange={() => {
                      setPersonalLines((cur) => {
                        if (on) {
                          const next = cur.filter((x) => x !== k);
                          return next.length ? next : ['Dairy'];
                        }
                        return [...cur, k];
                      });
                    }}
                  />
                  {label}
                </label>
              );
            })}
          </div>
        )}
        {(filterOverApproved || filterTempDrop || filterStuckDepot || filterPathKey) && (
          <button
            type="button"
            className="text-xs border rounded px-2 py-1"
            onClick={() => {
              setFilterOverApproved(false);
              setFilterTempDrop(false);
              setFilterStuckDepot(false);
              setFilterPathKey(null);
            }}
          >
            حذف فیلتر کارت
          </button>
        )}
      </div>

      <div className="border rounded-lg bg-white max-h-[calc(100vh-12rem)] overflow-auto">
        <table className="w-full text-[11px] text-right min-w-[1680px] border-separate border-spacing-0">
          <thead className="sticky top-0 z-20">
            <tr className="text-[10px]">
              <th className="p-2 border-l border-b border-slate-200 bg-slate-100 sticky top-0 w-10 text-center">
                #
              </th>
              {(
                [
                  ['line', 'لاین'],
                  ['dest', 'مقاصد تخصیص‌شده'],
                  ['place', 'محل بارگیری'],
                  ['assigned', 'تاریخ تخصیص'],
                  ['entry', 'ورود به محل بارگیری'],
                  ['loadStart', 'شروع بارگیری'],
                  ['loadEnd', 'پایان بارگیری'],
                  ['exit', 'خروج و شروع تور'],
                  ['km', 'پیمایش از شروع تور'],
                  ['mission', 'مدت (مصوب / گذشته)'],
                  ['driver', 'خودرو / راننده'],
                  ['speed', 'لحظه‌ای'],
                  ['temp', 'دمای یخچال'],
                ] as Array<[SortKey, string]>
              ).map(([key, label]) => (
                <th key={key} className="p-0 border-l border-b border-slate-200 bg-slate-100 sticky top-0">
                  <button
                    type="button"
                    className="w-full text-right p-2 font-semibold text-slate-700 hover:bg-slate-200"
                    onClick={() => toggleSort(key)}
                  >
                    {label}
                    <span className="mr-1 text-slate-400">
                      {sortKey === key ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}
                    </span>
                  </button>
                </th>
              ))}
              <th
                className="p-2 border-l border-b border-slate-200 bg-slate-100 sticky top-0 min-w-[28rem]"
                title="توقف ≥۳۰ دقیقه در حصار غیرستاد — دالان و مجموعه تهران نیست. ۴ کارت در یک نگاه، بقیه اسکرول افقی"
              >
                توقف حصار (≥۳۰د)
              </th>
              <th
                className="p-2 border-l border-b border-slate-200 bg-slate-100 sticky top-0"
                title="ورود/خروج حصار مشتری — دالان جاده‌ای (نام چند شهر با خط تیره) نشان داده نمی‌شود"
              >
                رویداد حصار (مشتری)
              </th>
              <th className="p-2 border-b border-slate-200 bg-slate-100 sticky top-0">نقشه</th>
            </tr>
          </thead>
          <tbody>
            {!filtered.length && (
              <tr>
                <td colSpan={17} className="p-8 text-center text-slate-500">
                  {loading ? 'در حال دریافت…' : 'ردیفی نیست'}
                </td>
              </tr>
            )}
            {filtered.map((r, idx) => (
              <tr
                key={r.announcementId}
                className={`border-t align-top ${
                  r.departureAlert?.level === 'critical'
                    ? 'bg-red-50 hover:bg-red-100/80 ring-1 ring-inset ring-red-300'
                    : r.dataReview
                      ? 'bg-amber-50 hover:bg-amber-100/70'
                      : 'hover:bg-slate-50/80'
                }`}
              >
                <td className="p-2 border-l text-center tabular-nums text-slate-500">{fmtEn(idx + 1, 0)}</td>
                <td className="p-2 border-l font-medium">{lineLabel(r.lineType)}</td>
                <td className="p-2 border-l max-w-[120px]">{r.destinationsLabel || '—'}</td>
                <td className="p-2 border-l">
                  {r.loadingPlace || r.warehouseLoading?.originCity || '—'}
                </td>
                <td className="p-2 border-l">
                  <TimeCell stack={r.assignedDisplay} />
                </td>
                <td className="p-2 border-l">
                  {r.warehouseGps?.entry?.jalali ? (
                    <TimeCell stack={r.warehouseGps.entry} sub={r.warehouseGps.entry?.zone} />
                  ) : r.warehouseLoading?.startedDisplay?.jalali ? (
                    <TimeCell
                      stack={r.warehouseLoading.startedDisplay}
                      sub="از زمان شروع بارگیری (حصار انبار نیامده)"
                    />
                  ) : (
                    <TimeCell stack={null} sub={zoneEmptyHint(r) || undefined} />
                  )}
                </td>
                <td className="p-2 border-l">
                  <TimeCell
                    stack={r.warehouseLoading?.startedDisplay}
                    sub={
                      r.warehouseLoading?.status === 'in_progress'
                        ? r.warehouseLoading.statusFa || undefined
                        : r.warehouseLoading?.statusFa || undefined
                    }
                  />
                </td>
                <td className="p-2 border-l">
                  <TimeCell stack={r.warehouseLoading?.endedDisplay} />
                </td>
                <td className="p-2 border-l">
                  {tourExitCell(r)}
                  {r.dataReview?.message ? (
                    <div className="mt-1 text-[10px] font-medium text-amber-900 leading-snug">
                      بررسی: {r.dataReview.message}
                    </div>
                  ) : null}
                </td>
                <td className="p-2 border-l tabular-nums">
                  {r.kmSinceTourStart != null ? (
                    <div>
                      <div className="font-medium">{fmtEn(r.kmSinceTourStart, 1)} km</div>
                      <div className="text-[10px] text-slate-500">از شروع تور (CAN/IO192)</div>
                    </div>
                  ) : r.gpsTour?.mileageCan != null ? (
                    <div>
                      <div className="font-medium">{fmtEn(r.gpsTour.mileageCan, 1)} km</div>
                      <div className="text-[10px] text-slate-500">ثبت‌شده تور</div>
                    </div>
                  ) : (
                    '—'
                  )}
                  {r.tourResolution?.status === 'uncertain' && r.tourResolution.reasons?.length ? (
                    <div
                      className="mt-1 text-[10px] text-slate-600 leading-snug"
                      title={r.tourResolution.reasons.join(' · ')}
                    >
                      GPS: {r.tourResolution.statusFa || 'نامشخص'}
                    </div>
                  ) : null}
                </td>
                <td className="p-2 border-l tabular-nums min-w-[88px]">
                  <div>
                    مصوب {missionLabel(r)}
                  </div>
                  {r.lastDestinationCity ? (
                    <div className="text-[10px] text-slate-500">
                      آخرین مقصد: {r.lastDestinationCity}
                    </div>
                  ) : null}
                  <div>واقعی تور {fmtEn(r.tourElapsedDays, 1)} روز</div>
                  {r.missionDaysDelta != null ? (
                    <div
                      className={
                        r.missionDaysDelta > 0 ? 'text-rose-700 font-medium' : 'text-slate-600'
                      }
                    >
                      اختلاف {r.missionDaysDelta > 0 ? '+' : ''}
                      {fmtEn(r.missionDaysDelta, 1)} d
                    </div>
                  ) : null}
                </td>
                <td className="p-2 border-l">
                  <div className="font-medium">{r.driverName || '—'}</div>
                  <div className="tabular-nums">{r.vehicleCode || '—'}</div>
                  <div className="text-[10px] text-slate-500">{r.vehiclePlate || ''}</div>
                  {r.departureAlert?.level === 'critical' ? (
                    <div className="mt-1 text-[10px] font-bold text-red-800 leading-snug">
                      اخطار: {r.departureAlert.message}
                    </div>
                  ) : r.departureAlert?.level === 'warning' ? (
                    <div className="mt-1 text-[10px] text-amber-800">{r.departureAlert.message}</div>
                  ) : null}
                </td>
                <td className="p-2 border-l min-w-[100px]">
                  {r.liveGps ? (
                    <div className="space-y-0.5">
                      {r.departureAlert?.level === 'critical' ? (
                        <div className="text-[10px] font-bold text-red-800 uppercase tracking-tight">
                          اخطار جدی — توقف در ستاد
                        </div>
                      ) : null}
                      <div className="font-medium">{r.liveGps.statusLabel || '—'}</div>
                      <div className="tabular-nums">{fmtEn(r.liveGps.speed, 0)} km/h</div>
                      <div className="text-[10px] text-slate-600 truncate max-w-[120px]" title={r.liveGps.nearestZone || ''}>
                        {r.liveGps.nearestZone || '—'}
                      </div>
                    </div>
                  ) : (
                    '—'
                  )}
                </td>
                <td className="p-2 border-l tabular-nums">
                  {r.liveGps?.fridgeSensorAbsent ? (
                    <span className="text-slate-500">ندارد</span>
                  ) : r.liveGps?.temp1 != null ? (
                    <span className={r.liveGps.fridgeAlert ? 'text-violet-800 font-bold' : ''}>
                      {fmtEn(r.liveGps.temp1, 1)}
                    </span>
                  ) : (
                    <span className="text-slate-400">—</span>
                  )}
                </td>
                <td className="p-2 border-l align-top">
                  <FenceStopStrip stops={r.fenceStops} />
                </td>
                <td className="p-2 border-l max-w-[140px]">
                  {(r.zoneVisits || []).length ? (
                    <ul className="space-y-1 max-h-24 overflow-y-auto text-[10px]">
                      {(r.zoneVisits || []).map((z, i) => (
                        <li key={i} className="border-b border-slate-100 pb-0.5">
                          <div className="text-slate-700">{z.type}</div>
                          <div>{z.zone}</div>
                          <div className="text-slate-500 tabular-nums">
                            {z.jalali} {z.time}
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <span className="text-slate-400">{zoneEmptyHint(r)}</span>
                  )}
                </td>
                <td className="p-2">
                  <button
                    type="button"
                    disabled={!r.vehicleCode}
                    className="text-sky-700 border rounded px-2 py-1 hover:bg-sky-50 disabled:opacity-40"
                    onClick={() => setDialog({ type: 'map', row: r })}
                  >
                    نقشه
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {dialog && (
        <div
          className="fixed inset-0 z-[80] bg-black/40 flex items-center justify-center p-4"
          onClick={() => setDialog(null)}
        >
          <div
            className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[85vh] overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b font-bold text-slate-800">
              {dialog.type === 'queue' && 'خودروهای در نوبت اعلام‌بار'}
              {dialog.type === 'en_route' && 'وضعیت بار / مسیر'}
              {dialog.type === 'over_approved' && 'بیش از روز مصوب مأموریت'}
              {dialog.type === 'early_return' && 'برگشت زودتر از مصوب (تور تمام)'}
              {dialog.type === 'temp_drop' && 'هشدار افت دما (temp1 از King)'}
              {dialog.type === 'stuck_depot' && 'اخطار جدی — توقف در ستاد (باید حرکت کند)'}
              {dialog.type === 'notes' && 'راهنمای منطق جدول تورهای باز'}
              {dialog.type === 'map' && `خودرو ${dialog.row.vehicleCode || ''}`}
            </div>
            <div className="overflow-y-auto p-4 text-sm space-y-2">
              {dialog.type === 'queue' && (
                <>
                  <p className="text-xs text-slate-500 mb-2">از جدول ثبت نوبت — فقط خواندن</p>
                  {(queueSummary?.byCategory || []).map((c) => (
                    <div key={c.label} className="flex justify-between border-b py-1 tabular-nums">
                      <span>{c.label}</span>
                      <span className="font-bold">{fmtEn(c.count, 0)}</span>
                    </div>
                  ))}
                  {!queueSummary?.byCategory?.length && (
                    <div className="text-slate-500">نوبتی ثبت نشده</div>
                  )}
                </>
              )}
              {dialog.type === 'en_route' && (
                <>
                  <p className="text-xs text-slate-600 mb-2">
                    تعداد کارت = همهٔ ردیف‌های تابلو پیگیری (با خودروی شرکتی تخصیص‌یافته). عدد
                    «حرکت واقعی» زیرمجموعه‌ای است که GPS نشان می‌دهد از ستاد/تعمیرگاه خارج شده.
                  </p>
                  {enRouteByLoading.map((s) => (
                    <button
                      type="button"
                      key={s.key}
                      className="w-full flex justify-between border-b py-2 tabular-nums text-right hover:bg-sky-50"
                      onClick={() => {
                        setFilterPathKey(s.key);
                        setFilterOverApproved(false);
                        setFilterTempDrop(false);
                        setFilterStuckDepot(false);
                        setDialog(null);
                      }}
                    >
                      <span>{s.label}</span>
                      <span className="font-bold">{fmtEn(s.count, 0)}</span>
                    </button>
                  ))}
                  {notes.length > 0 ? (
                    <div className="mt-4 pt-3 border-t">
                      <button
                        type="button"
                        className="text-sky-700 text-xs underline"
                        onClick={() => setDialog({ type: 'notes' })}
                      >
                        مشاهدهٔ توضیحات کامل منطق
                      </button>
                    </div>
                  ) : null}
                </>
              )}
              {dialog.type === 'notes' && (
                <ul className="text-xs text-slate-700 space-y-2 list-disc pr-4">
                  {notes.map((n, i) => (
                    <li key={i} className="leading-relaxed">
                      {n}
                    </li>
                  ))}
                </ul>
              )}
              {dialog.type === 'over_approved' &&
                (overApprovedRows.length ? (
                  overApprovedRows.map((r) => (
                    <div key={r.announcementId} className="border-b py-1 text-xs">
                      <div>
                        کد {r.vehicleCode} — {r.driverName}
                      </div>
                      <div className="tabular-nums text-rose-800">
                        از تور {fmtEn(r.tourElapsedDays, 1)} d / مصوب{' '}
                        {fmtEn(r.approvedMissionDays, 0)} (+{fmtEn(r.daysOverApproved, 1)})
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="text-slate-500">موردی نیست</div>
                ))}
              {dialog.type === 'early_return' &&
                (earlyReturnItems.length ? (
                  earlyReturnItems.map((r) => (
                    <div key={r.announcementId} className="border-b py-1 text-xs">
                      <div>
                        کد {r.vehicleCode} — {r.driverName}
                      </div>
                      <div className="text-slate-600">{r.destinationsLabel}</div>
                      <div className="tabular-nums text-emerald-800">
                        از تور {fmtEn(r.tourElapsedDays, 1)} روز / مصوب {fmtEn(r.approvedMissionDays, 0)}
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="text-slate-500">موردی نیست</div>
                ))}
              {dialog.type === 'temp_drop' &&
                (tempDropRows.length ? (
                  tempDropRows.map((r) => (
                    <div key={r.announcementId} className="border-b py-1 text-xs tabular-nums">
                      {r.vehicleCode} — temp {fmtEn(r.liveGps?.temp1, 1)}
                    </div>
                  ))
                ) : (
                  <div className="text-slate-500">موردی نیست</div>
                ))}
              {dialog.type === 'stuck_depot' &&
                (stuckDepotRows.length ? (
                  stuckDepotRows.map((r) => (
                    <div
                      key={r.announcementId}
                      className="border-b py-2 text-xs border-red-100 bg-red-50/50 rounded px-2 mb-1"
                    >
                      <div className="font-bold text-red-900">
                        {r.vehicleCode} — {r.driverName || '—'}
                      </div>
                      <div className="text-red-800 mt-1">{r.departureAlert?.message}</div>
                      <div className="text-slate-600 mt-1 tabular-nums">
                        مقصد: {r.destinationsLabel || '—'} · باز{' '}
                        {fmtEn(r.daysOpen, 1)} d
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="text-slate-500">موردی نیست</div>
                ))}
              {dialog.type === 'map' && (
                <div className="space-y-3">
                  {mapVehicle ? (
                    <div className="h-[280px] rounded border overflow-hidden">
                      <GpsFleetLiveMap
                        vehicles={[mapVehicle]}
                        selectedVehicleCode={mapVehicle.vehicleCode}
                        height={280}
                      />
                    </div>
                  ) : (
                    <div className="text-amber-800 text-xs">موقعیت لحظه‌ای از King نیست</div>
                  )}
                  <div className="text-xs space-y-1">
                    <div>{dialog.row.liveGps?.statusLabel}</div>
                    <div className="tabular-nums">سرعت {fmtEn(dialog.row.liveGps?.speed, 0)} km/h</div>
                    <div>حصار: {dialog.row.liveGps?.nearestZone || '—'}</div>
                    <div className="tabular-nums">
                      یخچال:{' '}
                      {dialog.row.liveGps?.fridgeSensorAbsent
                        ? 'ندارد'
                        : dialog.row.liveGps?.temp1 != null
                          ? fmtEn(dialog.row.liveGps.temp1, 1)
                          : '—'}
                    </div>
                  </div>
                </div>
              )}
            </div>
            <div className="p-3 border-t">
              <button
                type="button"
                className="w-full py-2 border rounded-md text-sm"
                onClick={() => setDialog(null)}
              >
                بستن
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default OpenFreightToursTab;