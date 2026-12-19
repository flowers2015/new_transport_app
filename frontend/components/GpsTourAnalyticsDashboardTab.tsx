import React, { useMemo, useState } from 'react';
import { getApiUrl, getAuthHeaders } from '../utils/apiConfig';
import { getDefaultJalaliCycleRange } from '../utils/jalaliCycleRange';

type TourRow = {
  tourId: string;
  vehicleCode?: string;
  imei?: string;
  startHub?: string;
  endHub?: string;
  startDisplay?: { jalali?: string; time?: string };
  endDisplay?: { jalali?: string; time?: string };
  mileageCan?: number | null;
  mileageGps?: number | null;
  mileageGpsTrack?: number | null;
  drivingHours?: number | null;
  drivingHoursDisplay?: number | null;
  drivingHoursKind?: 'messages' | 'tour_duration' | null;
  hoursTotal?: number | null;
  overspeedCount?: number;
  overspeedRuleCount?: number | null;
  overspeedEventCount?: number | null;
  overspeedSource?: string | null;
  detailReady?: boolean;
  destinationCities?: string;
  unloadLabels?: string;
  announcementCode?: string | null;
  selectedSource?: string | null;
  selectedMileage?: number | null;
  driverName?: string | null;
  hasFinanceLink?: boolean;
};

type ListResponse = {
  count: number;
  summary?: {
    withDetail?: number;
    withCan?: number;
    withFinanceSnapshot?: number;
    drivingHoursBuckets?: Record<string, number>;
  };
  overspeedDefinitionFa?: string;
  items: TourRow[];
};

const fmtEn = (n: number | null | undefined, d = 1) => {
  if (n == null || !Number.isFinite(n)) return '—';
  return n.toLocaleString('fa-IR', { maximumFractionDigits: d, minimumFractionDigits: d });
};

const GpsTourAnalyticsDashboardTab: React.FC = () => {
  const defaults = useMemo(() => getDefaultJalaliCycleRange(), []);
  const [fromDate, setFromDate] = useState(defaults.fromSlash);
  const [toDate, setToDate] = useState(defaults.toSlash);
  const [vehicleCode, setVehicleCode] = useState('');
  const [destination, setDestination] = useState('');
  const [linkedOnly, setLinkedOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<ListResponse | null>(null);
  const [detail, setDetail] = useState<any | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams();
      q.set('from', fromDate);
      q.set('to', toDate);
      if (vehicleCode.trim()) q.set('vehicleCode', vehicleCode.trim());
      if (destination.trim()) q.set('destination', destination.trim());
      if (linkedOnly) q.set('linkedOnly', '1');
      const res = await fetch(getApiUrl(`gps-tour-analytics/tours?${q}`), {
        headers: getAuthHeaders(),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || 'خطا در دریافت داده');
      setData(body);
    } catch (e: any) {
      setError(e?.message || 'خطا');
      setData(null);
    } finally {
      setLoading(false);
    }
  };

  const openDetail = async (tourId: string) => {
    setDetailLoading(true);
    setDetail(null);
    try {
      const res = await fetch(getApiUrl(`gps-tour-analytics/tours/${encodeURIComponent(tourId)}`), {
        headers: getAuthHeaders(),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || 'خطا');
      setDetail(body);
    } catch (e: any) {
      setDetail({ error: e?.message || 'خطا' });
    } finally {
      setDetailLoading(false);
    }
  };

  const buckets = useMemo(() => {
    const b = data?.summary?.drivingHoursBuckets || {};
    return Object.entries(b).sort((a, b) => {
      const na = Number(a[0].split('-')[0]) || 0;
      const nb = Number(b[0].split('-')[0]) || 0;
      return na - nb;
    });
  }, [data]);

  return (
    <div className="space-y-4" dir="rtl">
      <div className="border rounded-lg p-4 bg-white shadow-sm">
        <h2 className="text-lg font-bold text-slate-800">کاوش تور GPS (ذخیره‌شده)</h2>
        <p className="text-xs text-slate-500 mt-1">
          فقط خواندن از <code className="text-[10px]">gps_tours</code>، جزئیات، snapshot مالی و مقصد اعلام‌بار —
          بدون تغییر فرایند کارتابل.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-6 gap-3 items-end border rounded-lg p-4 bg-slate-50">
        <div>
          <label className="text-xs text-slate-600">از (شمسی)</label>
          <input
            className="mt-1 w-full border rounded px-2 py-1.5 text-sm"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
          />
        </div>
        <div>
          <label className="text-xs text-slate-600">تا (شمسی)</label>
          <input
            className="mt-1 w-full border rounded px-2 py-1.5 text-sm"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
          />
        </div>
        <div>
          <label className="text-xs text-slate-600">کد خودرو</label>
          <input
            className="mt-1 w-full border rounded px-2 py-1.5 text-sm"
            value={vehicleCode}
            onChange={(e) => setVehicleCode(e.target.value)}
            placeholder="اختیاری"
          />
        </div>
        <div>
          <label className="text-xs text-slate-600">مقصد / حصار (مثلاً یزد)</label>
          <input
            className="mt-1 w-full border rounded px-2 py-1.5 text-sm"
            value={destination}
            onChange={(e) => setDestination(e.target.value)}
            placeholder="شهر یا نام حصار"
          />
        </div>
        <label className="flex items-center gap-2 text-xs text-slate-700 pb-2">
          <input type="checkbox" checked={linkedOnly} onChange={(e) => setLinkedOnly(e.target.checked)} />
          فقط با snapshot مالی
        </label>
        <button
          type="button"
          onClick={load}
          disabled={loading}
          className="py-2 px-4 rounded-md bg-sky-600 text-white text-sm disabled:opacity-50"
        >
          {loading ? 'در حال بارگذاری…' : 'نمایش تورها'}
        </button>
      </div>

      {error && (
        <div className="text-sm text-red-800 bg-red-50 border border-red-200 rounded p-3">{error}</div>
      )}

      {data && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-center text-sm">
            <div className="border rounded p-2 bg-white">
              <div className="text-slate-500 text-xs">تور در بازه</div>
              <div className="font-bold tabular-nums">{fmtEn(data.count, 0)}</div>
            </div>
            <div className="border rounded p-2 bg-white">
              <div className="text-slate-500 text-xs">با جزئیات رانندگی</div>
              <div className="font-bold tabular-nums">{fmtEn(data.summary?.withDetail ?? 0, 0)}</div>
            </div>
            <div className="border rounded p-2 bg-white">
              <div className="text-slate-500 text-xs">با پیمایش CAN</div>
              <div className="font-bold tabular-nums">{fmtEn(data.summary?.withCan ?? 0, 0)}</div>
            </div>
            <div className="border rounded p-2 bg-white">
              <div className="text-slate-500 text-xs">وصل به مالی</div>
              <div className="font-bold tabular-nums">{fmtEn(data.summary?.withFinanceSnapshot ?? 0, 0)}</div>
            </div>
          </div>

          {buckets.length > 0 && (
            <div className="border rounded-lg p-3 bg-white">
              <div className="text-xs font-semibold text-slate-700 mb-2">توزیع ساعت رانندگی (۲ ساعته)</div>
              <div className="flex flex-wrap gap-2">
                {buckets.map(([label, n]) => (
                  <BucketChip key={label} label={label} n={n as number} />
                ))}
              </div>
            </div>
          )}

          <div className="text-[11px] text-slate-600 bg-amber-50 border border-amber-100 rounded p-2 space-y-1">
            <p>
              <strong>چرا بعضی ستون‌ها خالی‌اند؟</strong> تورهای ingest فقط در{' '}
              <code className="text-[10px]">gps_tours</code> هستند (CAN/GPS/ODO).{' '}
              <strong>ساعت رانندگی دقیق، مسیر GPS و سرعت تفصیلی</strong> فقط بعد از ساخت{' '}
              <code className="text-[10px]">gps_tour_details</code> (با «انتخاب تور» در مالی یا enrich)
              پر می‌شود. <strong>منبع مالی</strong> فقط اگر همان تور snapshot داشته باشد.
            </p>
            <p>{data.overspeedDefinitionFa}</p>
          </div>

          <div className="overflow-x-auto border rounded-lg bg-white">
            <table className="w-full text-[11px] text-center min-w-[1100px]">
              <thead className="bg-slate-50">
                <tr>
                  <th className="p-2 border">شروع</th>
                  <th className="p-2 border">پایان</th>
                  <th className="p-2 border">خودرو</th>
                  <th className="p-2 border">Hub</th>
                  <th className="p-2 border">مقصد اعلام</th>
                  <th className="p-2 border">CAN km</th>
                  <th className="p-2 border">GPS/ODO</th>
                  <th className="p-2 border">مسیر GPS</th>
                  <th className="p-2 border">ساعت رانندگی</th>
                  <th className="p-2 border">سرعت غیرمجاز</th>
                  <th className="p-2 border">منبع مالی</th>
                  <th className="p-2 border">جزئیات</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((r) => (
                  <tr key={r.tourId} className="hover:bg-slate-50">
                    <td className="p-2 border whitespace-nowrap">
                      {r.startDisplay?.jalali}
                      <div className="text-[10px] text-slate-500">{r.startDisplay?.time}</div>
                    </td>
                    <td className="p-2 border whitespace-nowrap">
                      {r.endDisplay?.jalali}
                      <div className="text-[10px] text-slate-500">{r.endDisplay?.time}</div>
                    </td>
                    <td className="p-2 border font-mono">{r.vehicleCode || '—'}</td>
                    <td className="p-2 border text-right text-[10px]">
                      {r.startHub} → {r.endHub}
                    </td>
                    <td className="p-2 border text-right text-[10px]">
                      {r.destinationCities || r.unloadLabels || '—'}
                      {r.announcementCode ? (
                        <div className="text-slate-500">کد {r.announcementCode}</div>
                      ) : null}
                    </td>
                    <td className="p-2 border tabular-nums font-medium">{fmtEn(r.mileageCan)}</td>
                    <td className="p-2 border tabular-nums">{fmtEn(r.mileageGps)}</td>
                    <td className="p-2 border tabular-nums text-slate-500" title="فقط پس از محاسبه جزئیات">
                      {r.mileageGpsTrack != null ? fmtEn(r.mileageGpsTrack) : '—'}
                    </td>
                    <td
                      className="p-2 border tabular-nums"
                      title={
                        r.drivingHoursKind === 'tour_duration'
                          ? 'مدت کل تور (نه ساعت رانندگی از پیام‌ها)'
                          : r.drivingHoursKind === 'messages'
                            ? 'از gps_tour_details'
                            : 'جزئیات محاسبه نشده'
                      }
                    >
                      {r.drivingHoursDisplay != null ? (
                        <>
                          {r.drivingHoursKind === 'tour_duration' ? '~' : ''}
                          {fmtEn(r.drivingHoursDisplay, 2)}
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="p-2 border tabular-nums">
                      {r.detailReady ? fmtEn(r.overspeedCount, 0) : fmtEn(r.overspeedEventCount ?? r.overspeedCount, 0)}
                      {!r.detailReady ? (
                        <span className="text-[9px] text-slate-400 block">بدون جزئیات</span>
                      ) : r.overspeedSource === 'king_events' ? (
                        <span className="text-[9px] text-amber-700">King</span>
                      ) : null}
                    </td>
                    <td className="p-2 border text-[10px]">
                      {r.selectedSource ? (
                        <>
                          {r.selectedSource}
                          {r.selectedMileage != null ? (
                            <div>{fmtEn(r.selectedMileage)} km</div>
                          ) : null}
                        </>
                      ) : (
                        <span className="text-slate-400">بدون snapshot</span>
                      )}
                    </td>
                    <td className="p-2 border">
                      <button
                        type="button"
                        className="text-sky-700 underline"
                        onClick={() => openDetail(r.tourId)}
                      >
                        باز
                      </button>
                    </td>
                  </tr>
                ))}
                {!data.items.length && (
                  <tr>
                    <td colSpan={12} className="p-6 text-slate-500">
                      توری در این بازه نیست (ingest یا «دریافت GPS» مالی برای خودروها را در همان دوره چک کنید).
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {(detail || detailLoading) && (
        <div
          className="fixed inset-0 z-[80] bg-black/40 flex items-center justify-center p-4"
          onClick={() => setDetail(null)}
        >
          <div
            className="bg-white rounded-xl shadow-xl w-full max-w-3xl max-h-[90vh] overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b font-bold">جزئیات تور GPS</div>
            <div className="overflow-y-auto p-4 text-sm space-y-4">
              {detailLoading && <div>در حال بارگذاری…</div>}
              {detail?.error && <div className="text-red-700">{detail.error}</div>}
              {detail && !detail.error && (
                <>
                  <DetailGrid detail={detail} />
                  {detail.overspeedDetails?.length > 0 && (
                    <DetailSection title="بازه‌های سرعت غیرمجاز (قاعده ۱۰۵ / ۶۰ث)">
                      <table className="w-full text-xs border">
                        <thead>
                          <tr className="bg-slate-50">
                            <th className="p-1 border">شروع</th>
                            <th className="p-1 border">پایان</th>
                            <th className="p-1 border">دقیقه</th>
                            <th className="p-1 border">بیشینه سرعت</th>
                          </tr>
                        </thead>
                        <tbody>
                          {detail.overspeedDetails.map((e: any, i: number) => (
                            <tr key={i}>
                              <td className="p-1 border">
                                {e.startDisplay?.jalali} {e.startDisplay?.time}
                              </td>
                              <td className="p-1 border">
                                {e.endDisplay?.jalali} {e.endDisplay?.time}
                              </td>
                              <td className="p-1 border tabular-nums">{fmtEn(e.durationMin, 1)}</td>
                              <td className="p-1 border tabular-nums">{fmtEn(e.maxSpeed, 0)} km/h</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      <p className="text-[10px] text-slate-500 mt-2">{detail.overspeedNoteFa}</p>
                    </DetailSection>
                  )}
                  {detail.unloadStations?.length > 0 && (
                    <DetailSection title="ایستگاه‌های تخلیه / حصار">
                      <ul className="text-xs space-y-1">
                        {detail.unloadStations.map((u: any, i: number) => (
                          <li key={i} className="border rounded p-2">
                            {u.zone || '—'} — ورود: {u.entryDisplay?.jalali || u.entryIso || '—'}
                          </li>
                        ))}
                      </ul>
                    </DetailSection>
                  )}
                </>
              )}
            </div>
            <div className="p-3 border-t">
              <button type="button" className="w-full py-2 border rounded" onClick={() => setDetail(null)}>
                بستن
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const BucketChip: React.FC<{ label: string; n: number }> = ({ label, n }) => (
  <div className="border rounded px-2 py-1 bg-slate-50 text-xs">
    <span className="font-medium">{label}h</span>
    <span className="mx-1 text-slate-400">·</span>
    <span className="tabular-nums">{n.toLocaleString('fa-IR')}</span>
  </div>
);

const DetailSection: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div className="border-t pt-3">
    <div className="font-semibold text-slate-800 mb-2">{title}</div>
    {children}
  </div>
);

function DetailGrid({ detail }: { detail: any }) {
  const rows: [string, string][] = [
    ['خودرو / IMEI', `${detail.vehicleCode || '—'} / ${detail.imei || '—'}`],
    ['راننده (از snapshot)', detail.driverName || '—'],
    ['اعلام‌بار', detail.announcementCode || detail.announcementId || '—'],
    ['مقصدها', detail.destinationCities || '—'],
    ['پیمایش CAN', `${fmtEn(detail.mileageCan)} km (${fmtEn(detail.odoStartCan)} → ${fmtEn(detail.odoEndCan)})`],
    ['GPS/ODO', `${fmtEn(detail.mileageGps)} km`],
    ['مسافت مسیر (نقاط)', `${fmtEn(detail.mileageGpsTrack)} km`],
    ['ساعت رانندگی', fmtEn(detail.drivingHours, 2)],
    ['توقف داخل / خارج / قانونی', `${fmtEn(detail.stopInsideH, 1)} / ${fmtEn(detail.stopOutsideH, 1)} / ${fmtEn(detail.stopLegalH, 1)}`],
    ['سوخت کل / L/100km', `${fmtEn(detail.fuelUsedTotal)} / ${fmtEn(detail.fuelLPer100Km, 2)}`],
    ['انتخاب مالی', `${detail.selectedSource || '—'} · ${fmtEn(detail.selectedMileage)} km`],
    ['جزئیات محاسبه', detail.detailComputedAt || '—'],
  ];
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
      {rows.map(([k, v]) => (
        <div key={k} className="border rounded p-2">
          <div className="text-slate-500">{k}</div>
          <div className="font-medium">{v}</div>
        </div>
      ))}
    </div>
  );
}

export default GpsTourAnalyticsDashboardTab;