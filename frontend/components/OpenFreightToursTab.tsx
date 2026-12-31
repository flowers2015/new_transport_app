import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getApiUrl, getAuthHeaders } from '../utils/apiConfig';
import GpsFleetLiveMap, { FleetMapVehicle } from './GpsFleetLiveMap';
import { isInspectionRole } from '../utils/roleAccess';

type TimeStack = { jalali?: string | null; time?: string | null };
type LiveGps = {
  nearestZone?: string | null;
  atStaffDepot?: boolean;
  rangeScope?: 'urban' | 'interurban' | string | null;
  speed?: number | null;
  statusLabel?: string;
  temp1?: number | null;
  fridgeSensorAbsent?: boolean;
  fridgeAlert?: boolean;
  lat?: number | null;
  lng?: number | null;
};

type DelayNote = {
  id?: string;
  cardKind?: string;
  justified?: string;
  justifiedFa?: string | null;
  reasonCode?: string | null;
  reasonLabel?: string | null;
  comment?: string | null;
  durationFa?: string | null;
  tourEndedAt?: string | null;
  createdByName?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  cardKindFa?: string | null;
  lineType?: string | null;
};

type DelayCatalogs = {
  justified: Array<{ code: string; label: string }>;
  reasons: Record<string, Array<{ code: string; label: string }>>;
};

type DriverGps = {
  id: string;
  announcementId?: string | null;
  lastLat?: number | null;
  lastLng?: number | null;
  lastAt?: string | null;
  lastSpeedKmh?: number | null;
  lastZoneName?: string | null;
  lastFailReason?: string | null;
  lastPermissionState?: string | null;
  confirmStatus?: string | null;
  endReason?: string | null;
  pointCount?: number;
  trackingEndedAt?: string | null;
  zoneVisits?: Array<{
    zone?: string | null;
    enteredAt?: string | null;
    durationFa?: string | null;
    inside?: boolean;
  }>;
  freight?: { announcementId?: string | null; lineType?: string | null } | null;
};

type OpenTourRow = {
  announcementId: string;
  announcementCode?: string | null;
  lineType?: string;
  status?: string;
  driverId?: string | number | null;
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
    durationMs?: number;
  }>;
  excessiveOffCampusStop?: {
    zone?: string | null;
    durationFa?: string | null;
    durationMs?: number | null;
    rangeScope?: string | null;
  } | null;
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
  delayNotes?: {
    over_approved?: DelayNote | null;
    tour_started_stuck_depot?: DelayNote | null;
    dairy_load_done_no_tour?: DelayNote | null;
    excessive_offcampus_stop?: DelayNote | null;
    temp_drop?: DelayNote | null;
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

const driverLineKey = (line?: string | null) => {
  const s = String(line || '');
  if (/IceCream|بستنی/i.test(s)) return 'IceCream';
  if (/Ambient|فروتلند|لبنیات/i.test(s)) return 'Ambient';
  if (/Dairy|Pastur|پاستوریزه/i.test(s)) return 'Dairy';
  return s;
};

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

const NoteDisplay: React.FC<{ note?: DelayNote | null; compact?: boolean }> = ({ note, compact }) => {
  if (!note) return null;
  const reason =
    note.justified === 'no_reason'
      ? note.justifiedFa || 'بی‌دلیل'
      : [note.justifiedFa, note.reasonLabel].filter(Boolean).join(' · ');
  return (
    <div className={compact ? 'space-y-0.5' : 'space-y-1'}>
      <div className="text-xs font-semibold text-slate-800">{reason}</div>
      {note.comment ? (
        <div className="text-sm text-slate-900 leading-snug">{note.comment}</div>
      ) : null}
      {note.durationFa ? (
        <div className="text-xs text-slate-600">
          مدت از شروع وضعیت تا پایان تور: {note.durationFa}
        </div>
      ) : null}
    </div>
  );
};

const DelayNoteForm: React.FC<{
  row: OpenTourRow;
  cardKind:
    | 'over_approved'
    | 'tour_started_stuck_depot'
    | 'dairy_load_done_no_tour'
    | 'excessive_offcampus_stop'
    | 'temp_drop';
  catalogs: DelayCatalogs | null;
  canWrite: boolean;
  onSaved: (note: DelayNote) => void;
}> = ({ row, cardKind, catalogs, canWrite, onSaved }) => {
  const existing = row.delayNotes?.[cardKind];
  const [justified, setJustified] = useState(existing?.justified || '');
  const [reasonCode, setReasonCode] = useState(existing?.reasonCode || '');
  const [comment, setComment] = useState(existing?.comment || '');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [history, setHistory] = useState<DelayNote[]>([]);

  useEffect(() => {
    setJustified(existing?.justified || '');
    setReasonCode(existing?.reasonCode || '');
    setComment(existing?.comment || '');
  }, [row.announcementId, cardKind, existing?.id, existing?.updatedAt]);

  useEffect(() => {
    if (!row.driverId) {
      setHistory([]);
      return;
    }
    let cancelled = false;
    fetch(getApiUrl(`gps-live/open-freight-tours/delay-notes?driverId=${encodeURIComponent(String(row.driverId))}`), {
      headers: authHeaders(),
    })
      .then((r) => r.json())
      .then((body) => {
        if (!cancelled) setHistory(Array.isArray(body.items) ? body.items : []);
      })
      .catch(() => {
        if (!cancelled) setHistory([]);
      });
    return () => {
      cancelled = true;
    };
  }, [row.driverId]);

  const reasons = catalogs?.reasons?.[cardKind] || [];
  const tourClosed =
    Boolean(existing?.tourEndedAt) || row.tourResolution?.status === 'closed';

  const save = async () => {
    setErr(null);
    if (justified !== 'with_reason' && justified !== 'no_reason') {
      setErr('با دلیل یا بی‌دلیل را انتخاب کنید.');
      return;
    }
    if (justified === 'with_reason' && !reasonCode) {
      setErr('علت را انتخاب کنید.');
      return;
    }
    if (justified === 'with_reason' && String(comment || '').trim().length < 3) {
      setErr('برای ثبت با دلیل، توضیح را بنویسید.');
      return;
    }
    if (tourClosed) {
      setErr('تور تمام شده؛ ویرایش علت مجاز نیست.');
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(getApiUrl('gps-live/open-freight-tours/delay-notes'), {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          announcementId: row.announcementId,
          cardKind,
          justified,
          reasonCode: justified === 'with_reason' ? reasonCode : undefined,
          comment,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || 'ثبت نشد');
      onSaved(body.note as DelayNote);
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'ثبت نشد');
    } finally {
      setSaving(false);
    }
  };

  if (!canWrite) {
    return existing ? (
      <div className="mt-2 bg-slate-50 rounded px-2 py-2">
        <NoteDisplay note={existing} />
      </div>
    ) : (
      <div className="mt-2 text-xs text-slate-500">ثبت علت فقط با نقش بازرسی است.</div>
    );
  }

  if (tourClosed) {
    return (
      <div className="mt-2 bg-slate-50 rounded px-2 py-2 space-y-1">
        <NoteDisplay note={existing} />
        <div className="text-xs text-slate-500">تور تمام شده؛ ویرایش بسته است.</div>
      </div>
    );
  }

  return (
    <div className="mt-2 border border-slate-200 rounded-md p-2 bg-white space-y-2">
      <div className="text-xs font-semibold text-slate-800">
        {existing ? 'ویرایش علت (تا پایان تور)' : 'ثبت علت'} — کد {row.vehicleCode || '—'}
      </div>
      {existing ? (
        <div className="bg-slate-50 rounded px-2 py-2">
          <NoteDisplay note={existing} />
        </div>
      ) : null}
      <div className="flex flex-wrap gap-1">
        {(catalogs?.justified || [
          { code: 'with_reason', label: 'با دلیل' },
          { code: 'no_reason', label: 'بی‌دلیل' },
        ]).map((j) => (
          <button
            key={j.code}
            type="button"
            className={`text-xs px-2 py-1 rounded border ${
              justified === j.code ? 'bg-slate-800 text-white border-slate-800' : 'bg-white'
            }`}
            onClick={() => {
              setJustified(j.code);
              if (j.code === 'no_reason') setReasonCode('');
            }}
          >
            {j.label}
          </button>
        ))}
      </div>
      {justified === 'with_reason' ? (
        <select
          className="w-full border rounded px-2 py-1 text-sm"
          value={reasonCode}
          onChange={(e) => setReasonCode(e.target.value)}
        >
          <option value="">انتخاب علت…</option>
          {reasons.map((r) => (
            <option key={r.code} value={r.code}>
              {r.label}
            </option>
          ))}
        </select>
      ) : null}
      <textarea
        className="w-full border rounded px-2 py-1 text-sm min-h-[64px]"
        placeholder={justified === 'no_reason' ? 'توضیح (اختیاری)' : 'توضیح (برای با دلیل الزامی)'}
        value={comment}
        onChange={(e) => setComment(e.target.value)}
      />
      {err ? <div className="text-[10px] text-rose-700">{err}</div> : null}
      <button
        type="button"
        disabled={saving}
        onClick={save}
        className="text-xs px-3 py-1.5 rounded bg-slate-800 text-white disabled:opacity-50"
      >
        {saving ? '…' : existing ? 'ذخیره ویرایش' : 'ثبت در سابقه راننده'}
      </button>
      {history.length ? (
        <div className="pt-1 border-t">
          <div className="text-xs font-semibold text-slate-600 mb-1">سابقه راننده (همین داشبورد)</div>
          <ul className="space-y-2 max-h-36 overflow-y-auto">
            {history.map((h) => (
              <li key={h.id} className="border-b border-slate-100 pb-1">
                <NoteDisplay note={h} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
};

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
            style={{ width: '7.25rem' }}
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
            <div className="text-[10px] font-medium text-sky-800 leading-snug whitespace-normal">
              {s.durationFa || '—'}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

function driverDeliverLabel(trip?: DriverGps | null) {
  if (!trip) return 'اپ باز نشده';
  if (trip.confirmStatus === 'pending') return 'منتظر تأیید';
  if (trip.confirmStatus === 'mismatch') return 'مغایرت';
  if (trip.trackingEndedAt) {
    if (trip.endReason === 'driver_done') return 'بار تحویل شد';
    if (trip.endReason === 'cap') return 'بسته با سقف زمانی';
    if (trip.endReason === 'replaced') return 'بار جدید جایگزین شد';
    if (trip.endReason === 'cancelled') return 'بار لغو شد';
    return 'ردیابی تمام شد';
  }
  if (trip.confirmStatus === 'confirmed') return 'دکمه تحویل نزده';
  return '—';
}

type HistorySortKey =
  | 'createdAt'
  | 'vehicleCode'
  | 'driverName'
  | 'cardKind'
  | 'justified'
  | 'reason'
  | 'duration'
  | 'createdBy';

const OpenFreightToursTab: React.FC<{ userRole?: string }> = ({ userRole }) => {
  const canWriteDelay = isInspectionRole(userRole);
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
  const [personalPage, setPersonalPage] = useState(1);
  const [driverByAnn, setDriverByAnn] = useState<Record<string, DriverGps>>({});
  const [driverTrails, setDriverTrails] = useState<Record<string, Array<{ lat: number; lng: number; at?: string | null }>>>({});
  const [mapLine, setMapLine] = useState('all');
  const [refreshingAnn, setRefreshingAnn] = useState<string | null>(null);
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
    | { type: 'excessive_stop' }
    | { type: 'dairy_no_tour' }
    | { type: 'tour_stuck_start' }
    | { type: 'delay_history' }
    | { type: 'notes' }
    | { type: 'map'; row: OpenTourRow }
  >(null);
  const [delayCatalogs, setDelayCatalogs] = useState<DelayCatalogs | null>(null);
  const [historyNotes, setHistoryNotes] = useState<DelayNote[]>([]);
  const [historySearch, setHistorySearch] = useState('');
  const [historySort, setHistorySort] = useState<HistorySortKey>('createdAt');
  const [historyDir, setHistoryDir] = useState<'asc' | 'desc'>('desc');
  const [historyLoading, setHistoryLoading] = useState(false);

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

  const load = useCallback(async (opts?: { silent?: boolean }) => {
    const silent = Boolean(opts?.silent);
    const gen = ++loadGenRef.current;
    if (!silent) {
      setLoading(true);
      setError(null);
      setZoneBackgroundSync(false);
    }
    try {
      const body1 = await fetchTours({ refreshLive: false, kingEvents: false });
      if (gen !== loadGenRef.current) return;
      applyListBody(body1);
    } catch (e: unknown) {
      if (!silent && gen === loadGenRef.current) setError(e instanceof Error ? e.message : 'خطا');
    } finally {
      if (!silent && gen === loadGenRef.current) setLoading(false);
    }
  }, [applyListBody, fetchTours]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const t = window.setInterval(() => {
      load({ silent: true });
    }, 10 * 60 * 1000);
    return () => window.clearInterval(t);
  }, [load]);

  const loadDriverGps = useCallback(async () => {
    if (fleetScope !== 'personal') return;
    const res = await fetch(getApiUrl('/driver-app/trips'), { headers: authHeaders() });
    const data = await res.json().catch(() => ({}));
    const trips = Array.isArray(data.trips) ? data.trips : [];
    const next: Record<string, DriverGps> = {};
    for (const trip of trips as DriverGps[]) {
      const ann = trip.freight?.announcementId || trip.announcementId;
      if (ann) next[String(ann)] = trip;
    }
    setDriverByAnn(next);
    const ids = Object.keys(next);
    if (!ids.length) {
      setDriverTrails({});
      return;
    }
    const tracksRes = await fetch(getApiUrl(`/driver-app/tracks?ids=${encodeURIComponent(ids.join(','))}`), {
      headers: authHeaders(),
    });
    const tracksBody = await tracksRes.json().catch(() => ({}));
    const trails: Record<string, Array<{ lat: number; lng: number; at?: string | null }>> = {};
    for (const track of tracksBody.tracks || []) {
      trails[String(track.announcementId)] = Array.isArray(track.points) ? track.points : [];
    }
    setDriverTrails(trails);
  }, [fleetScope]);

  useEffect(() => {
    if (fleetScope !== 'personal') return;
    loadDriverGps().catch(() => {});
  }, [fleetScope, items, loadDriverGps]);

  const refreshDriver = async (announcementId: string) => {
    const trip = driverByAnn[announcementId];
    if (!trip) return;
    setRefreshingAnn(announcementId);
    try {
      await fetch(getApiUrl(`/driver-app/trips/${trip.id}/refresh`), {
        method: 'POST',
        headers: authHeaders(),
      });
      await new Promise((r) => setTimeout(r, 8000));
      await loadDriverGps();
    } finally {
      setRefreshingAnn(null);
    }
  };

  useEffect(() => {
    fetch(getApiUrl('gps-live/open-freight-tours/delay-catalogs'), { headers: authHeaders() })
      .then((r) => r.json())
      .then((body) => {
        if (body && body.reasons) setDelayCatalogs(body as DelayCatalogs);
      })
      .catch(() => {});
  }, []);

  const loadDelayHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const res = await fetch(getApiUrl('gps-live/open-freight-tours/delay-notes'), {
        headers: authHeaders(),
      });
      const body = await res.json().catch(() => ({}));
      setHistoryNotes(Array.isArray(body.items) ? body.items : []);
    } catch {
      setHistoryNotes([]);
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    const rows = historyNotes.filter((n) => {
      if (!q) return true;
      return [
        n.vehicleCode,
        n.driverName,
        n.justifiedFa,
        n.reasonLabel,
        n.comment,
        n.cardKindFa,
        n.createdByName,
        n.lineType,
      ]
        .map((x) => String(x || '').toLowerCase())
        .some((x) => x.includes(q));
    });
    const dir = historyDir === 'asc' ? 1 : -1;
    const val = (n: DelayNote) => {
      switch (historySort) {
        case 'vehicleCode':
          return n.vehicleCode || '';
        case 'driverName':
          return n.driverName || '';
        case 'cardKind':
          return n.cardKindFa || n.cardKind || '';
        case 'justified':
          return n.justifiedFa || '';
        case 'reason':
          return n.reasonLabel || '';
        case 'duration':
          return n.durationMs ?? -1;
        case 'createdBy':
          return n.createdByName || '';
        default:
          return n.createdAt || n.updatedAt || '';
      }
    };
    return [...rows].sort((a, b) => {
      const va = val(a);
      const vb = val(b);
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir;
      return String(va).localeCompare(String(vb), 'fa') * dir;
    });
  }, [historyNotes, historySearch, historySort, historyDir]);

  const toggleHistorySort = (key: HistorySortKey) => {
    if (historySort === key) setHistoryDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setHistorySort(key);
      setHistoryDir(key === 'createdAt' ? 'desc' : 'asc');
    }
  };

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
      } else if (filterPathKey === 'excessive_offcampus_stop') {
        if (!r.excessiveOffCampusStop) return false;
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

  const PERSONAL_PAGE_SIZE = 20;
  const personalPageCount = Math.max(1, Math.ceil(filtered.length / PERSONAL_PAGE_SIZE));
  const personalSafePage = Math.min(personalPage, personalPageCount);
  const tableRows =
    fleetScope === 'personal'
      ? filtered.slice((personalSafePage - 1) * PERSONAL_PAGE_SIZE, personalSafePage * PERSONAL_PAGE_SIZE)
      : filtered;

  useEffect(() => {
    setPersonalPage(1);
  }, [search, fleetScope, personalLines, filterOverApproved, filterTempDrop, filterStuckDepot, filterPathKey, sortKey, sortDir]);

  useEffect(() => {
    if (fleetScope !== 'personal') return;
    setFilterTempDrop(false);
    if (filterPathKey === 'excessive_offcampus_stop') setFilterPathKey(null);
  }, [fleetScope, filterPathKey]);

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
  const dairyAlertRows = useMemo(
    () =>
      items.filter(
        (r) =>
          r.departureAlert?.code === 'dairy_loading_done_no_departure' ||
          r.departureAlert?.code === 'dairy_at_workshop_no_departure'
      ),
    [items],
  );
  const dairyAlertCount = dairyAlertRows.length;
  const tourStuckDepotRows = useMemo(
    () => items.filter((r) => r.departureAlert?.code === 'tour_started_still_at_depot'),
    [items],
  );
  const tourStuckDepotCount = tourStuckDepotRows.length;

  const patchDelayNote = (
    announcementId: string,
    cardKind: keyof NonNullable<OpenTourRow['delayNotes']>,
    note: DelayNote
  ) => {
    setItems((prev) =>
      prev.map((r) =>
        r.announcementId === announcementId
          ? { ...r, delayNotes: { ...(r.delayNotes || {}), [cardKind]: note } }
          : r
      )
    );
  };
  const excessiveStopRows = useMemo(
    () => items.filter((r) => r.excessiveOffCampusStop),
    [items],
  );
  const excessiveStopCount = excessiveStopRows.length;

  const mapVehicle: FleetMapVehicle | null = useMemo(() => {
    if (dialog?.type !== 'map') return null;
    const r = dialog.row;
    const driver = fleetScope === 'personal' ? driverByAnn[r.announcementId] : null;
    const lat = driver?.lastLat ?? r.liveGps?.lat;
    const lng = driver?.lastLng ?? r.liveGps?.lng;
    const code = r.vehicleCode || r.driverName || r.announcementId;
    if (lat == null || lng == null || !code) return null;
    return {
      vehicleCode: String(code),
      plateNumber: r.vehiclePlate,
      lat: Number(lat),
      lng: Number(lng),
      statusBucket: driver ? (driver.trackingEndedAt ? 'stopped' : 'moving') : r.liveGps?.moving ? 'moving' : 'stopped',
      statusLabel: driver?.lastZoneName || r.liveGps?.statusLabel,
      speed: driver?.lastSpeedKmh ?? r.liveGps?.speed,
    };
  }, [dialog, fleetScope, driverByAnn]);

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

      <div className="grid grid-cols-2 lg:grid-cols-4 xl:grid-cols-9 gap-2">
        {fleetScope !== 'personal' && (
        <button
          type="button"
          onClick={() => setDialog({ type: 'queue' })}
          className="text-right border rounded-lg p-3 bg-white hover:bg-slate-50"
        >
          <div className="text-xs text-slate-600">در نوبت اعلام‌بار</div>
          <div className="text-2xl font-bold tabular-nums">{fmtEn(counts.queueTotal ?? 0, 0)}</div>
        </button>
        )}
        <button
          type="button"
          onClick={() => setDialog({ type: 'en_route' })}
          className="text-right border rounded-lg p-3 bg-sky-50 hover:bg-sky-100 border-sky-200"
          title="کلیک: جزئیات — از منوی راهنما توضیحات کامل"
        >
          <div className="text-xs text-sky-900">تورهای باز (زنده و آرشیو)</div>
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
            {fmtEn(overApprovedRows.length, 0)}
          </div>
        </button>
        {fleetScope !== 'personal' && (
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
        )}
        {fleetScope !== 'personal' && (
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
          <div className="text-xs text-violet-900">دمای غیر مجاز</div>
          <div className="text-2xl font-bold tabular-nums">{fmtEn(tempDropRows.length, 0)}</div>
        </button>
        )}
        <button
          type="button"
          onClick={() => {
            setFilterStuckDepot(false);
            setFilterOverApproved(false);
            setFilterTempDrop(false);
            setFilterPathKey('dairy_load_done_no_tour');
            setDialog({ type: 'dairy_no_tour' });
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
            setDialog({ type: 'tour_stuck_start' });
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
        {fleetScope !== 'personal' && (
        <button
          type="button"
          onClick={() => {
            setFilterStuckDepot(false);
            setFilterOverApproved(false);
            setFilterTempDrop(false);
            setFilterPathKey('excessive_offcampus_stop');
            setDialog({ type: 'excessive_stop' });
          }}
          className="text-right border rounded-lg p-3 bg-orange-50 hover:bg-orange-100 border-orange-300"
          title="توقف جاری حداقل ۴ ساعت در حصار غیرستاد، محدوده برون‌شهری GPS"
        >
          <div className="text-[11px] text-orange-950 font-semibold leading-tight">
            توقف بیش از حد (≥۴ ساعت، خارج ستاد)
          </div>
          <div className="text-2xl font-bold tabular-nums text-orange-900">
            {fmtEn(excessiveStopCount, 0)}
          </div>
        </button>
        )}
        {fleetScope !== 'personal' && (
        <button
          type="button"
          onClick={() => {
            setDialog({ type: 'delay_history' });
            loadDelayHistory();
          }}
          className="text-right border rounded-lg p-3 bg-slate-50 hover:bg-slate-100 border-slate-300"
        >
          <div className="text-[11px] text-slate-800 font-semibold leading-tight">تاریخچه ثبت علت</div>
          <div className="text-2xl font-bold tabular-nums">{fmtEn(counts.delayNotesTotal ?? historyNotes.length, 0)}</div>
        </button>
        )}
      </div>

      {fleetScope !== 'personal' && (zoneBackgroundSync || loading) && (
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
                className={`p-2 border-l border-b border-slate-200 bg-slate-100 sticky top-0 ${
                  fleetScope === 'personal' ? 'w-16' : 'min-w-[28rem]'
                }`}
                title={
                  fleetScope === 'personal'
                    ? 'تعداد نقاط ثبت‌شده اپ راننده'
                    : 'توقف ≥۳۰ دقیقه در حصار غیرستاد — دالان و مجموعه تهران نیست. ۴ کارت در یک نگاه، بقیه اسکرول افقی'
                }
              >
                {fleetScope === 'personal' ? 'نقاط اپ' : 'توقف حصار (≥۳۰د)'}
              </th>
              <th
                className={`p-2 border-l border-b border-slate-200 bg-slate-100 sticky top-0 ${
                  fleetScope === 'personal' ? 'min-w-[18rem]' : ''
                }`}
                title={
                  fleetScope === 'personal'
                    ? 'حصارهایی که اپ راننده دیده، با ساعت ورود و مدت'
                    : 'ورود/خروج حصار مشتری — دالان جاده‌ای (نام چند شهر با خط تیره) نشان داده نمی‌شود'
                }
              >
                {fleetScope === 'personal' ? 'حصار اپ' : 'رویداد حصار (مشتری)'}
              </th>
              {fleetScope === 'personal' && (
                <th className="p-2 border-l border-b border-slate-200 bg-slate-100 sticky top-0 min-w-[8rem]">
                  تحویل راننده
                </th>
              )}
              <th className="p-2 border-b border-slate-200 bg-slate-100 sticky top-0">نقشه</th>
            </tr>
          </thead>
          <tbody>
            {!tableRows.length && (
              <tr>
                <td colSpan={fleetScope === 'personal' ? 18 : 17} className="p-8 text-center text-slate-500">
                  {loading ? 'در حال دریافت…' : 'ردیفی نیست'}
                </td>
              </tr>
            )}
            {tableRows.map((r, idx) => (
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
                <td className="p-2 border-l text-center tabular-nums text-slate-500">
                  {fmtEn(fleetScope === 'personal' ? (personalSafePage - 1) * PERSONAL_PAGE_SIZE + idx + 1 : idx + 1, 0)}
                </td>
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
                    <TimeCell
                      stack={null}
                      sub={
                        fleetScope === 'personal'
                          ? 'موقعیت اپ راننده'
                          : zoneEmptyHint(r) || undefined
                      }
                    />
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
                  {r.delayNotes?.over_approved ? (
                    <div className="mt-1 text-rose-900">
                      <NoteDisplay note={r.delayNotes.over_approved} compact />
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
                  {r.delayNotes?.tour_started_stuck_depot ? (
                    <div className="mt-1 text-red-900">
                      <NoteDisplay note={r.delayNotes.tour_started_stuck_depot} compact />
                    </div>
                  ) : null}
                  {r.delayNotes?.dairy_load_done_no_tour ? (
                    <div className="mt-1 text-amber-900">
                      <NoteDisplay note={r.delayNotes.dairy_load_done_no_tour} compact />
                    </div>
                  ) : null}
                </td>
                <td className="p-2 border-l min-w-[100px]">
                  {fleetScope === 'personal' ? (
                    driverByAnn[r.announcementId] ? (
                      <div className="space-y-0.5">
                        <div className="tabular-nums">
                          {driverByAnn[r.announcementId].lastSpeedKmh != null
                            ? `${driverByAnn[r.announcementId].lastSpeedKmh} km/h`
                            : '—'}
                        </div>
                        <div className="text-[10px] text-slate-600">
                          {driverByAnn[r.announcementId].lastZoneName || 'بدون حصار'}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {driverByAnn[r.announcementId].confirmStatus === 'pending'
                            ? 'منتظر تأیید'
                            : driverByAnn[r.announcementId].confirmStatus === 'mismatch'
                              ? 'مغایرت'
                              : driverByAnn[r.announcementId].lastPermissionState === 'denied' ||
                                  driverByAnn[r.announcementId].lastFailReason === 'اجازه مکان قطع است'
                                ? 'اجازه مکان قطع است'
                                : driverByAnn[r.announcementId].lastFailReason === 'cap'
                                  ? 'سقف نصف مصوب'
                                  : driverByAnn[r.announcementId].lastAt
                                    ? new Date(driverByAnn[r.announcementId].lastAt as string).toLocaleString('fa-IR')
                                    : 'موقعیت نیست'}
                        </div>
                      </div>
                    ) : (
                      <span className="text-slate-400">اپ تأیید نشده</span>
                    )
                  ) : r.liveGps ? (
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
                  {fleetScope === 'personal' ? (
                    <div className="text-[11px] text-slate-700">
                      {driverByAnn[r.announcementId]
                        ? `${driverByAnn[r.announcementId].pointCount ?? 0} نقطه`
                        : '—'}
                    </div>
                  ) : (
                    <FenceStopStrip stops={r.fenceStops} />
                  )}
                </td>
                <td className={`p-2 border-l ${fleetScope === 'personal' ? 'min-w-[18rem]' : 'max-w-[140px]'}`}>
                  {fleetScope === 'personal' ? (
                    (driverByAnn[r.announcementId]?.zoneVisits || []).length ? (
                      <ul className="space-y-1 max-h-28 overflow-y-auto text-[11px]">
                        {(driverByAnn[r.announcementId]?.zoneVisits || []).map((visit, i) => (
                          <li key={`${visit.zone}-${visit.enteredAt}-${i}`} className="border-b border-slate-100 pb-0.5">
                            <div className="font-medium text-slate-800">{visit.zone || '—'}</div>
                            <div className="text-slate-500 tabular-nums">
                              {visit.enteredAt ? new Date(visit.enteredAt).toLocaleString('fa-IR') : '—'}
                              {' · '}
                              {visit.durationFa || '—'}
                              {visit.inside ? ' · داخل' : ''}
                            </div>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <span className="text-slate-400">
                        {driverByAnn[r.announcementId]?.lastZoneName || 'حصاری دیده نشده'}
                      </span>
                    )
                  ) : (r.zoneVisits || []).length ? (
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
                    <span className="text-slate-400">
                      {fleetScope === 'personal'
                        ? driverByAnn[r.announcementId]?.lastZoneName || 'موقعیت اپ نیست'
                        : zoneEmptyHint(r)}
                    </span>
                  )}
                </td>
                {fleetScope === 'personal' && (
                  <td className="p-2 border-l align-top">
                    <div className="text-[11px] font-medium text-slate-800">
                      {driverDeliverLabel(driverByAnn[r.announcementId])}
                    </div>
                    {driverByAnn[r.announcementId]?.trackingEndedAt && (
                      <div className="text-[10px] text-slate-500 tabular-nums">
                        {new Date(driverByAnn[r.announcementId].trackingEndedAt as string).toLocaleString('fa-IR')}
                      </div>
                    )}
                  </td>
                )}
                <td className="p-2">
                  <div className="flex flex-col gap-1">
                    <button
                      type="button"
                      disabled={!r.vehicleCode && !(fleetScope === 'personal' && driverByAnn[r.announcementId]?.lastLat != null)}
                      className="text-sky-700 border rounded px-2 py-1 hover:bg-sky-50 disabled:opacity-40"
                      onClick={() => setDialog({ type: 'map', row: r })}
                    >
                      نقشه
                    </button>
                    {fleetScope === 'personal' && driverByAnn[r.announcementId] && (
                      <button
                        type="button"
                        className="text-emerald-800 border rounded px-2 py-1 hover:bg-emerald-50 disabled:opacity-40"
                        disabled={refreshingAnn === r.announcementId}
                        onClick={() => refreshDriver(r.announcementId)}
                      >
                        {refreshingAnn === r.announcementId ? '...' : 'به‌روزرسانی'}
                      </button>
                    )}
                    {fleetScope === 'personal' && driverByAnn[r.announcementId]?.lastAt && (
                      <div className="text-[10px] text-slate-500">
                        آخرین به‌روزرسانی{' '}
                        {new Date(driverByAnn[r.announcementId].lastAt as string).toLocaleString('fa-IR')}
                      </div>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {fleetScope === 'personal' && (
        <div className="flex items-center justify-between gap-2 text-sm text-slate-600">
          <span>
            {filtered.length.toLocaleString('fa-IR')} ردیف — صفحه {personalSafePage.toLocaleString('fa-IR')} از{' '}
            {personalPageCount.toLocaleString('fa-IR')}
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={personalSafePage <= 1}
              onClick={() => setPersonalPage((p) => Math.max(1, p - 1))}
              className="px-3 py-1 rounded border bg-white disabled:opacity-40"
            >
              قبلی
            </button>
            <button
              type="button"
              disabled={personalSafePage >= personalPageCount}
              onClick={() => setPersonalPage((p) => Math.min(personalPageCount, p + 1))}
              className="px-3 py-1 rounded border bg-white disabled:opacity-40"
            >
              بعدی
            </button>
          </div>
        </div>
      )}

      {fleetScope === 'personal' && (
        <div className="bg-white rounded-lg border p-3 space-y-2">
          <div className="flex flex-wrap gap-1">
            {(
              [
                ['all', 'همه لاین‌ها'],
                ['Dairy', 'پاستوریزه'],
                ['IceCream', 'بستنی'],
                ['Ambient', 'لبنیات-فروتلند'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setMapLine(key)}
                className={`text-xs px-2 py-1 rounded border ${
                  mapLine === key ? 'bg-emerald-600 text-white border-emerald-700' : 'bg-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <GpsFleetLiveMap
            vehicles={Object.values(driverByAnn)
              .filter((t) => mapLine === 'all' || driverLineKey(t.freight?.lineType) === mapLine)
              .filter((t) => t.lastLat != null && t.lastLng != null)
              .map((t) => ({
                vehicleCode: t.id,
                lat: Number(t.lastLat),
                lng: Number(t.lastLng),
                statusBucket: t.trackingEndedAt ? 'stopped' : 'moving',
                statusLabel: t.lastZoneName || 'اپ راننده',
                speed: t.lastSpeedKmh,
              }))}
            trails={Object.values(driverByAnn)
              .filter((t) => mapLine === 'all' || driverLineKey(t.freight?.lineType) === mapLine)
              .map((t) => ({
                id: String(t.announcementId || t.freight?.announcementId || t.id),
                points: driverTrails[String(t.announcementId || t.freight?.announcementId || '')] || [],
              }))
              .filter((t) => t.points.length > 0)}
            height={320}
            trailAsPoints
            resetBoundsKey={`${mapLine}-${filtered.length}`}
          />
        </div>
      )}

      {dialog && (
        <div
          className="fixed inset-0 z-[80] bg-black/40 flex items-center justify-center p-4"
          onClick={() => setDialog(null)}
        >
          <div
            className={`bg-white rounded-xl shadow-xl w-full max-h-[85vh] overflow-hidden flex flex-col ${
              dialog.type === 'delay_history' ? 'max-w-5xl' : 'max-w-xl'
            }`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b font-bold text-slate-800">
              {dialog.type === 'queue' && 'خودروهای در نوبت اعلام‌بار'}
              {dialog.type === 'en_route' && 'وضعیت بار / مسیر'}
              {dialog.type === 'over_approved' && 'بیش از روز مصوب مأموریت'}
              {dialog.type === 'early_return' && 'برگشت زودتر از مصوب (تور تمام)'}
              {dialog.type === 'temp_drop' && 'دمای غیر مجاز — پاستوریزه بزرگ‌تر از ۰ تا ۸ / بستنی سردتر از ۱۵-'}
              {dialog.type === 'stuck_depot' && 'اخطار جدی — توقف در ستاد (باید حرکت کند)'}
              {dialog.type === 'tour_stuck_start' && 'شروع تور خورده، هنوز انبار/ستاد'}
              {dialog.type === 'dairy_no_tour' && 'پاستوریزه — بار تمام، شروع تور نشده'}
              {dialog.type === 'excessive_stop' && 'توقف بیش از حد — حداقل ۴ ساعت خارج ستاد (برون‌شهری)'}
              {dialog.type === 'delay_history' && 'تاریخچه ثبت علت کارت‌ها'}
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
                    تعداد کارت = آخرین تور هر خودرو از پیگیری زنده، وگرنه آرشیو اعلام‌بار. تور زنده بر آرشیو مقدم است. عدد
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
                    <div key={r.announcementId} className="border-b py-2 text-xs">
                      <div>
                        کد {r.vehicleCode} — {r.driverName}
                      </div>
                      <div className="tabular-nums text-rose-800">
                        از تور {fmtEn(r.tourElapsedDays, 1)} d / مصوب{' '}
                        {fmtEn(r.approvedMissionDays, 0)} (+{fmtEn(r.daysOverApproved, 1)})
                      </div>
                      <DelayNoteForm
                        row={r}
                        cardKind="over_approved"
                        catalogs={delayCatalogs}
                        canWrite={canWriteDelay}
                        onSaved={(note) => patchDelayNote(r.announcementId, 'over_approved', note)}
                      />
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
                    <div key={r.announcementId} className="border-b py-2 text-xs">
                      <div className="font-bold">
                        {r.vehicleCode} — {r.driverName || '—'}
                      </div>
                      <div className="tabular-nums text-violet-900 mt-0.5">
                        دما {fmtEn(r.liveGps?.temp1, 1)} °C
                        {/Dairy|پاستوریزه/i.test(String(r.lineType || ''))
                          ? ' · مجاز پاستوریزه: بزرگ‌تر از ۰ تا ۸'
                          : /IceCream|بستنی/i.test(String(r.lineType || ''))
                            ? ' · مجاز بستنی: سردتر از ۱۵-'
                            : ''}
                      </div>
                      <DelayNoteForm
                        row={r}
                        cardKind="temp_drop"
                        catalogs={delayCatalogs}
                        canWrite={canWriteDelay}
                        onSaved={(note) => patchDelayNote(r.announcementId, 'temp_drop', note)}
                      />
                    </div>
                  ))
                ) : (
                  <div className="text-slate-500">موردی نیست</div>
                ))}
              {dialog.type === 'tour_stuck_start' &&
                (tourStuckDepotRows.length ? (
                  tourStuckDepotRows.map((r) => (
                    <div
                      key={r.announcementId}
                      className="border-b py-2 text-xs border-red-100 bg-red-50/50 rounded px-2 mb-1"
                    >
                      <div className="font-bold text-red-900">
                        {r.vehicleCode} — {r.driverName || '—'}
                      </div>
                      <div className="text-red-800 mt-1">{r.departureAlert?.message}</div>
                      <DelayNoteForm
                        row={r}
                        cardKind="tour_started_stuck_depot"
                        catalogs={delayCatalogs}
                        canWrite={canWriteDelay}
                        onSaved={(note) =>
                          patchDelayNote(r.announcementId, 'tour_started_stuck_depot', note)
                        }
                      />
                    </div>
                  ))
                ) : (
                  <div className="text-slate-500">موردی نیست</div>
                ))}
              {dialog.type === 'dairy_no_tour' &&
                (dairyAlertRows.length ? (
                  dairyAlertRows.map((r) => (
                    <div
                      key={r.announcementId}
                      className="border-b py-2 text-xs border-amber-100 bg-amber-50/50 rounded px-2 mb-1"
                    >
                      <div className="font-bold text-amber-950">
                        {r.vehicleCode} — {r.driverName || '—'}
                      </div>
                      <div className="text-amber-900 mt-1">{r.departureAlert?.message}</div>
                      <DelayNoteForm
                        row={r}
                        cardKind="dairy_load_done_no_tour"
                        catalogs={delayCatalogs}
                        canWrite={canWriteDelay}
                        onSaved={(note) =>
                          patchDelayNote(r.announcementId, 'dairy_load_done_no_tour', note)
                        }
                      />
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
              {dialog.type === 'excessive_stop' &&
                (excessiveStopRows.length ? (
                  excessiveStopRows.map((r) => (
                    <div
                      key={r.announcementId}
                      className="border-b py-2 text-xs border-orange-100 bg-orange-50/50 rounded px-2 mb-1"
                    >
                      <div className="font-bold text-orange-950">
                        {r.vehicleCode} — {r.driverName || '—'}
                      </div>
                      <div className="text-sm text-orange-900 mt-1">
                        {r.excessiveOffCampusStop?.zone || r.liveGps?.nearestZone || '—'}
                      </div>
                      <div className="text-sm font-semibold text-orange-950 mt-0.5">
                        مدت توقف: {r.excessiveOffCampusStop?.durationFa || '—'}
                      </div>
                      <div className="text-slate-600 mt-1">
                        مقصد: {r.destinationsLabel || '—'} · محدوده برون‌شهری
                      </div>
                      <DelayNoteForm
                        row={r}
                        cardKind="excessive_offcampus_stop"
                        catalogs={delayCatalogs}
                        canWrite={canWriteDelay}
                        onSaved={(note) =>
                          patchDelayNote(r.announcementId, 'excessive_offcampus_stop', note)
                        }
                      />
                    </div>
                  ))
                ) : (
                  <div className="text-slate-500">موردی نیست</div>
                ))}
              {dialog.type === 'delay_history' && (
                <div className="space-y-2">
                  <input
                    type="text"
                    value={historySearch}
                    onChange={(e) => setHistorySearch(e.target.value)}
                    placeholder="جستجو: کد خودرو، نام راننده، دلیل، توضیح، کارت…"
                    className="w-full border rounded-md px-3 py-2 text-sm"
                  />
                  {historyLoading ? (
                    <div className="text-xs text-slate-500">در حال دریافت…</div>
                  ) : (
                    <div className="overflow-auto max-h-[55vh] border rounded">
                      <table className="w-full text-[11px] text-right min-w-[720px]">
                        <thead className="sticky top-0 bg-slate-100">
                          <tr>
                            {(
                              [
                                ['createdAt', 'زمان ثبت'],
                                ['vehicleCode', 'کد خودرو'],
                                ['driverName', 'راننده'],
                                ['cardKind', 'کارت'],
                                ['justified', 'با/بی دلیل'],
                                ['reason', 'علت'],
                                ['duration', 'مدت تا پایان تور'],
                                ['createdBy', 'ثبت‌کننده'],
                              ] as Array<[HistorySortKey, string]>
                            ).map(([k, label]) => (
                              <th key={k} className="p-2 border-b">
                                <button
                                  type="button"
                                  className="font-semibold"
                                  onClick={() => toggleHistorySort(k)}
                                >
                                  {label}
                                  {historySort === k ? (historyDir === 'asc' ? ' ▲' : ' ▼') : ''}
                                </button>
                              </th>
                            ))}
                            <th className="p-2 border-b">توضیح</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredHistory.length ? (
                            filteredHistory.map((n) => (
                              <tr key={n.id} className="border-t align-top hover:bg-slate-50">
                                <td className="p-2 tabular-nums whitespace-nowrap">
                                  {n.createdAt
                                    ? new Date(n.createdAt).toLocaleString('fa-IR')
                                    : '—'}
                                </td>
                                <td className="p-2 tabular-nums">{n.vehicleCode || '—'}</td>
                                <td className="p-2">{n.driverName || '—'}</td>
                                <td className="p-2">{n.cardKindFa || n.cardKind || '—'}</td>
                                <td className="p-2">{n.justifiedFa || '—'}</td>
                                <td className="p-2">
                                  {n.justified === 'no_reason' ? '—' : n.reasonLabel || '—'}
                                </td>
                                <td className="p-2 tabular-nums">{n.durationFa || '—'}</td>
                                <td className="p-2">{n.createdByName || '—'}</td>
                                <td className="p-2 max-w-[260px] text-sm leading-snug">{n.comment || '—'}</td>
                              </tr>
                            ))
                          ) : (
                            <tr>
                              <td colSpan={9} className="p-6 text-center text-slate-500">
                                موردی نیست
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <div className="text-[10px] text-slate-500">
                    {fmtEn(filteredHistory.length, 0)} ردیف — ثبت فقط با نقش بازرسی
                  </div>
                </div>
              )}
              {dialog.type === 'map' && (
                <div className="space-y-3">
                  {mapVehicle ? (
                    <div className="h-[280px] rounded border overflow-hidden">
                      <GpsFleetLiveMap
                        vehicles={[mapVehicle]}
                        selectedVehicleCode={mapVehicle.vehicleCode}
                        height={280}
                        trailAsPoints={fleetScope === 'personal'}
                        trails={
                          fleetScope === 'personal'
                            ? [
                                {
                                  id: dialog.row.announcementId,
                                  points: driverTrails[dialog.row.announcementId] || [],
                                },
                              ]
                            : undefined
                        }
                      />
                    </div>
                  ) : (
                    <div className="text-amber-800 text-xs">
                      {fleetScope === 'personal' ? 'موقعیت اپ راننده نیست' : 'موقعیت لحظه‌ای از King نیست'}
                    </div>
                  )}
                  <div className="text-xs space-y-1">
                    <div>
                      {fleetScope === 'personal'
                        ? driverByAnn[dialog.row.announcementId]?.lastZoneName || 'موقعیت اپ راننده'
                        : dialog.row.liveGps?.statusLabel}
                    </div>
                    <div className="tabular-nums">
                      سرعت{' '}
                      {fmtEn(
                        fleetScope === 'personal'
                          ? driverByAnn[dialog.row.announcementId]?.lastSpeedKmh
                          : dialog.row.liveGps?.speed,
                        0,
                      )}{' '}
                      km/h
                    </div>
                    <div>
                      حصار:{' '}
                      {fleetScope === 'personal'
                        ? driverByAnn[dialog.row.announcementId]?.lastZoneName || '—'
                        : dialog.row.liveGps?.nearestZone || '—'}
                    </div>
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