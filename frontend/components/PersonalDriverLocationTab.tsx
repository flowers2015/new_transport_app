import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { getApiUrl, getAuthHeaders } from '../utils/apiConfig';
import GpsFleetLiveMap, { FleetMapVehicle } from './GpsFleetLiveMap';

type Dest = {
  city?: string | null;
  unloadTime?: string | null;
  deliveryDate?: string | null;
};

type FreightView = {
  lineType?: string | null;
  originCity?: string | null;
  destinations?: Dest[];
  cargoValue?: number | null;
  freightCost?: number | null;
  loadingDate?: string | null;
  loadingStartedAt?: string | null;
  loadingEndedAt?: string | null;
  driverName?: string | null;
  driverMobile?: string | null;
  vehiclePlate?: string | null;
  billOfLadingNumber?: string | null;
};

type TripRow = {
  id: string;
  confirmStatus: string;
  trackingStartedAt?: string | null;
  trackingEndedAt?: string | null;
  endReason?: string | null;
  lastLat?: number | null;
  lastLng?: number | null;
  lastAt?: string | null;
  lastSpeedKmh?: number | null;
  lastZoneName?: string | null;
  lastZoneStatus?: string | null;
  lastZoneNames?: string[];
  lastPermissionState?: string | null;
  pointCount?: number;
  billOfLadingNumber?: string | null;
  freight?: FreightView | null;
};

function faTime(iso?: string | null) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('fa-IR');
  } catch {
    return iso;
  }
}

function money(n?: number | null) {
  if (n == null) return '—';
  return Number(n).toLocaleString('fa-IR');
}

function zoneLabel(trip: TripRow) {
  if (!trip.lastZoneName) {
    if (trip.lastZoneStatus === 'unavailable') return 'حصار خوانده نشد';
    return '—';
  }
  if (trip.lastZoneStatus === 'outside') return `خارج از حصار، نزدیک ${trip.lastZoneName}`;
  const extra = (trip.lastZoneNames || []).filter((name) => name && name !== trip.lastZoneName);
  return extra.length ? `${trip.lastZoneName} (${extra.join('، ')})` : trip.lastZoneName;
}

function speedLabel(speed?: number | null) {
  if (speed == null || !Number.isFinite(Number(speed))) return '—';
  return `${Number(speed).toLocaleString('fa-IR')} کیلومتر`;
}

const PAGE_SIZE = 20;
const LINE_FILTERS = [
  ['all', 'همه لاین‌ها'],
  ['Dairy', 'پاستوریزه'],
  ['IceCream', 'بستنی'],
  ['Ambient', 'لبنیات-فروتلند'],
] as const;

function lineKey(raw?: string | null) {
  const s = String(raw || '');
  if (/IceCream|بستنی/i.test(s)) return 'IceCream';
  if (/Ambient|فروتلند|لبنیات/i.test(s)) return 'Ambient';
  if (/Dairy|Pastur|پاستوریزه/i.test(s)) return 'Dairy';
  return 'other';
}

function lineLabel(raw?: string | null) {
  const key = lineKey(raw);
  if (key === 'Dairy') return 'پاستوریزه';
  if (key === 'IceCream') return 'بستنی';
  if (key === 'Ambient') return 'لبنیات-فروتلند';
  return raw || '—';
}

const PersonalDriverLocationTab: React.FC = () => {
  const [trips, setTrips] = useState<TripRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [rowReason, setRowReason] = useState<Record<string, string>>({});
  const [search, setSearch] = useState('');
  const [lineFilter, setLineFilter] = useState<(typeof LINE_FILTERS)[number][0]>('all');
  const [page, setPage] = useState(1);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(getApiUrl('/driver-app/trips'), { headers: getAuthHeaders() });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || 'خواندن فهرست انجام نشد');
      setTrips(Array.isArray(data.trips) ? data.trips : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const filteredTrips = useMemo(() => {
    const q = search.trim().toLowerCase();
    return trips.filter((trip) => {
      if (lineFilter !== 'all' && lineKey(trip.freight?.lineType) !== lineFilter) return false;
      if (!q) return true;
      const dest = (trip.freight?.destinations || []).map((d) => d.city || '').join(' ');
      const hay = [
        trip.billOfLadingNumber,
        trip.freight?.billOfLadingNumber,
        trip.freight?.driverName,
        trip.freight?.driverMobile,
        trip.freight?.lineType,
        trip.freight?.originCity,
        dest,
        trip.lastZoneName,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [trips, search, lineFilter]);

  const pageCount = Math.max(1, Math.ceil(filteredTrips.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const pageTrips = filteredTrips.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  useEffect(() => {
    setPage(1);
  }, [search, lineFilter]);

  const selected =
    filteredTrips.find((t) => t.id === selectedId) || filteredTrips.find((t) => t.lastLat != null) || null;

  const mapVehicles: FleetMapVehicle[] = useMemo(() => {
    return filteredTrips
      .filter((t) => t.lastLat != null && t.lastLng != null && t.confirmStatus === 'confirmed')
      .map((t) => ({
        vehicleCode: t.freight?.driverName || t.billOfLadingNumber || t.id,
        plateNumber: t.freight?.vehiclePlate,
        lat: Number(t.lastLat),
        lng: Number(t.lastLng),
        statusBucket: t.trackingEndedAt ? 'stopped' : 'moving',
        statusLabel: t.trackingEndedAt ? 'تمام‌شده' : 'در مسیر',
      }));
  }, [filteredTrips]);

  const refreshRow = async (trip: TripRow) => {
    setRefreshingId(trip.id);
    setRowReason((prev) => ({ ...prev, [trip.id]: '' }));
    try {
      const start = await fetch(getApiUrl(`/driver-app/trips/${trip.id}/refresh`), {
        method: 'POST',
        headers: getAuthHeaders(),
      });
      const startData = await start.json();
      if (!start.ok) throw new Error(startData?.message || 'درخواست به‌روزرسانی انجام نشد');
      const requestedAt = startData.requestedAt;
      const deadline = Date.now() + 20000;
      let fresh = false;
      let reason = 'موقعیت تازه نرسید';
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 1200));
        const st = await fetch(
          getApiUrl(`/driver-app/trips/${trip.id}/refresh-status?requestedAt=${encodeURIComponent(requestedAt)}`),
          { headers: getAuthHeaders() }
        );
        const stData = await st.json();
        if (stData?.fresh) {
          fresh = true;
          if (stData.trip) {
            setTrips((prev) => prev.map((row) => (row.id === trip.id ? { ...row, ...stData.trip } : row)));
          }
          break;
        }
        if (stData?.reason) reason = stData.reason;
      }
      if (!fresh) {
        setRowReason((prev) => ({ ...prev, [trip.id]: reason }));
      }
      await load();
    } catch (err) {
      setRowReason((prev) => ({
        ...prev,
        [trip.id]: err instanceof Error ? err.message : 'موقعیت تازه نرسید',
      }));
    } finally {
      setRefreshingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-lg shadow p-4 flex items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-800">تأیید دریافت بار</h2>
          <p className="text-sm text-slate-500 mt-1">
            دکمه به‌روزرسانی تضمین صددرصد نیست. اگر نقطه تازه نیاید، دلیل کوتاه همان ردیف نوشته می‌شود.
          </p>
        </div>
        <button
          onClick={load}
          className="px-3 py-2 text-sm rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700"
        >
          بازخوانی فهرست
        </button>
      </div>

      <div className="bg-white rounded-lg shadow p-3 flex flex-wrap gap-2 items-center">
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="جستجو بارنامه، راننده، تماس، مقصد، حصار…"
          className="border rounded-md px-3 py-2 text-sm flex-1 min-w-[180px]"
        />
        <div className="flex flex-wrap gap-1">
          {LINE_FILTERS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setLineFilter(key)}
              className={`text-xs px-2.5 py-1.5 rounded border ${
                lineFilter === key ? 'bg-emerald-600 text-white border-emerald-700' : 'bg-white text-slate-700'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {error && <div className="bg-red-50 text-red-700 rounded-lg p-3 text-sm">{error}</div>}
      {loading && <div className="text-sm text-slate-500">در حال خواندن...</div>}

      <div className="bg-white rounded-lg shadow overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead className="bg-slate-50 text-slate-600">
            <tr>
              <th className="px-3 py-2 text-right">بارنامه</th>
              <th className="px-3 py-2 text-right">راننده</th>
              <th className="px-3 py-2 text-right">خط</th>
              <th className="px-3 py-2 text-right">مقصد</th>
              <th className="px-3 py-2 text-right">آخرین زمان</th>
              <th className="px-3 py-2 text-right">حصار</th>
              <th className="px-3 py-2 text-right">سرعت</th>
              <th className="px-3 py-2 text-right">نقاط</th>
              <th className="px-3 py-2 text-right">وضعیت</th>
              <th className="px-3 py-2 text-right">به‌روزرسانی</th>
            </tr>
          </thead>
          <tbody>
            {pageTrips.length === 0 && (
              <tr>
                <td colSpan={10} className="px-3 py-6 text-center text-slate-500">
                  {trips.length === 0 ? 'هنوز ردیفی از اپ راننده ثبت نشده است.' : 'ردیفی با این جستجو یا لاین پیدا نشد.'}
                </td>
              </tr>
            )}
            {pageTrips.map((trip) => {
              const dest = (trip.freight?.destinations || [])
                .map((d) => d.city)
                .filter(Boolean)
                .join('، ');
              const active = trip.confirmStatus === 'confirmed' && !trip.trackingEndedAt;
              return (
                <tr
                  key={trip.id}
                  className={`border-t border-slate-100 ${selectedId === trip.id ? 'bg-sky-50' : ''}`}
                  onClick={() => setSelectedId(trip.id)}
                >
                  <td className="px-3 py-2 whitespace-nowrap">{trip.billOfLadingNumber || trip.freight?.billOfLadingNumber || '—'}</td>
                  <td className="px-3 py-2">
                    <div>{trip.freight?.driverName || '—'}</div>
                    <div className="text-xs text-slate-500">{trip.freight?.driverMobile || ''}</div>
                  </td>
                  <td className="px-3 py-2">{lineLabel(trip.freight?.lineType)}</td>
                  <td className="px-3 py-2">{dest || '—'}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{faTime(trip.lastAt)}</td>
                  <td className="px-3 py-2">{zoneLabel(trip)}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{speedLabel(trip.lastSpeedKmh)}</td>
                  <td className="px-3 py-2">{trip.pointCount ?? 0}</td>
                  <td className="px-3 py-2">
                    {trip.confirmStatus === 'pending'
                      ? 'منتظر تأیید'
                      : trip.confirmStatus === 'mismatch'
                        ? 'مغایرت'
                        : trip.trackingEndedAt
                          ? trip.endReason === 'driver_done'
                            ? 'بار تحویل شد'
                            : 'تمام‌شده'
                          : trip.lastPermissionState === 'denied'
                            ? 'اجازه مکان قطع است'
                            : 'دکمه تحویل نزده'}
                    {trip.trackingEndedAt && (
                      <div className="text-xs text-slate-500">
                        شروع {faTime(trip.trackingStartedAt)} تا {faTime(trip.lastAt)}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {active ? (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          refreshRow(trip);
                        }}
                        disabled={refreshingId === trip.id}
                        className="px-2 py-1 rounded bg-sky-600 text-white text-xs disabled:opacity-60"
                      >
                        {refreshingId === trip.id ? 'در انتظار...' : 'به‌روزرسانی'}
                      </button>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                    <div className="text-xs text-slate-500 mt-1">
                      آخرین به‌روزرسانی {faTime(trip.lastAt)}
                    </div>
                    {rowReason[trip.id] && (
                      <div className="text-xs text-amber-700 mt-1">{rowReason[trip.id]}</div>
                    )}
                    <div className="text-xs text-slate-400 mt-1">
                      ارزش {money(trip.freight?.cargoValue)} / کرایه {money(trip.freight?.freightCost)}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between gap-2 text-sm text-slate-600">
        <span>
          {filteredTrips.length.toLocaleString('fa-IR')} ردیف — صفحه {safePage.toLocaleString('fa-IR')} از{' '}
          {pageCount.toLocaleString('fa-IR')}
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="px-3 py-1 rounded border bg-white disabled:opacity-40"
          >
            قبلی
          </button>
          <button
            type="button"
            disabled={safePage >= pageCount}
            onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
            className="px-3 py-1 rounded border bg-white disabled:opacity-40"
          >
            بعدی
          </button>
        </div>
      </div>

      {mapVehicles.length > 0 && (
        <div className="bg-white rounded-lg shadow p-3">
          <div className="text-xs text-slate-500 mb-2">
            نقشه {lineFilter === 'all' ? 'همه لاین‌ها' : lineLabel(lineFilter)}
          </div>
          <GpsFleetLiveMap
            vehicles={mapVehicles}
            selectedVehicleCode={selected?.freight?.driverName || selected?.billOfLadingNumber || selected?.id}
            height={320}
            resetBoundsKey={`${lineFilter}-${search}-${mapVehicles.length}`}
            onPickVehicle={(code) => {
              const hit = filteredTrips.find(
                (t) => (t.freight?.driverName || t.billOfLadingNumber || t.id) === code
              );
              if (hit) setSelectedId(hit.id);
            }}
          />
        </div>
      )}
    </div>
  );
};

export default PersonalDriverLocationTab;
