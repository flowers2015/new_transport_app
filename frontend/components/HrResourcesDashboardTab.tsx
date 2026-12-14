import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
} from 'recharts';
import { getApiUrl, getAuthHeaders } from '../utils/apiConfig';
import { formatJalali, gregorianToJalali } from '../utils/jalali';

type Segment = 'driver' | 'administrative';
type DriverGroup = 'main' | 'light';

type HrStats = {
  segment: Segment;
  driverGroup: string | null;
  activeCount: number;
  inactiveCount: number;
  age: {
    average: number | null;
    max: number | null;
    buckets: { key: string; label: string; count: number; percent: number }[];
    withBirthDate: number;
  };
  tenureYears: {
    min: number | null;
    max: number | null;
    median: number | null;
    p25: number | null;
    p75: number | null;
    sampleSize: number;
  };
  range: { start: string | null; end: string | null; added: number; removed: number; net: number };
  marriage: { name: string; count: number; percent: number }[];
  education: { name: string; count: number; percent: number }[];
  monthly: {
    series: { ym: string; label: string; hires: number; exits: number }[];
    peakHire: { count: number; label: string | null };
    peakExit: { count: number; label: string | null };
  };
  postTitles: { name: string; count: number; percent: number }[];
};

type MonthPerson = {
  employeeCode: string;
  fullName: string;
  birthYearShamsi: number | null;
  hireDateJalali: string | null;
  leftDateJalali: string | null;
  yearsWorked: number | null;
  postTitle?: string | null;
  departmentTitle?: string | null;
};

type MetaRes = {
  meta: { imported_at?: string; source_filename?: string; row_count?: number } | null;
  employeeCount: number;
};

const PIE_COLORS = ['#0ea5e9', '#f59e0b', '#94a3b8', '#10b981', '#8b5cf6', '#ec4899'];

function fmtNum(n: number | null | undefined, digits = 0) {
  if (n == null || Number.isNaN(n)) return '—';
  return n.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

function pad2(n: number) {
  return n < 10 ? `0${n}` : String(n);
}

function defaultJalaliYearRange() {
  const today = new Date();
  const [jy, jm, jd] = gregorianToJalali(today.getFullYear(), today.getMonth() + 1, today.getDate());
  return { start: `${jy}/01/01`, end: `${jy}/${pad2(jm)}/${pad2(jd)}` };
}

type PeopleDlgState = {
  title: string;
  loading: boolean;
  people: MonthPerson[];
  sections?: { label: string; people: MonthPerson[] }[];
};

type SortKey = 'fullName' | 'employeeCode' | 'hireDateJalali' | 'leftDateJalali' | 'yearsWorked';

const HrResourcesDashboardTab: React.FC = () => {
  const [segment, setSegment] = useState<Segment>('driver');
  const [driverGroup, setDriverGroup] = useState<DriverGroup>('main');
  const [range, setRange] = useState(defaultJalaliYearRange);
  const [stats, setStats] = useState<HrStats | null>(null);
  const [meta, setMeta] = useState<MetaRes | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [peopleDlg, setPeopleDlg] = useState<PeopleDlgState | null>(null);

  const loadMeta = useCallback(async () => {
    const res = await fetch(getApiUrl('hr/meta'), { headers: getAuthHeaders() });
    if (!res.ok) throw new Error('meta');
    setMeta(await res.json());
  }, []);

  const loadStats = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams({
        segment,
        driverGroup: segment === 'driver' ? driverGroup : 'main',
        rangeStart: range.start,
        rangeEnd: range.end,
      });
      const res = await fetch(getApiUrl(`hr/dashboard/stats?${q}`), { headers: getAuthHeaders() });
      if (!res.ok) throw new Error('stats');
      const data = await res.json();
      if (data.empty) {
        setStats(null);
        setError(data.message || 'داده‌ای بارگذاری نشده — از ادمین اکسل HR را آپلود کنید');
      } else {
        setStats(data.stats);
      }
    } catch {
      setError('خطا در بارگذاری آمار منابع انسانی');
    } finally {
      setLoading(false);
    }
  }, [segment, driverGroup, range.start, range.end]);

  useEffect(() => {
    loadMeta().catch(() => undefined);
  }, [loadMeta]);

  useEffect(() => {
    loadStats();
  }, [loadStats]);

  const educationChart = useMemo(() => (stats?.education || []).slice(0, 8), [stats]);
  const monthlyChart = useMemo(() => stats?.monthly?.series || [], [stats]);

  const fetchPeopleDialog = async (title: string, url: string) => {
    setPeopleDlg({ title, loading: true, people: [] });
    try {
      const res = await fetch(getApiUrl(url), { headers: getAuthHeaders() });
      const data = await res.json();
      setPeopleDlg({ title, loading: false, people: data.people || [] });
    } catch {
      setPeopleDlg({ title, loading: false, people: [] });
    }
  };

  const openMonthBoth = async (ym: string, label: string) => {
    setPeopleDlg({ title: `ماه ${label}`, loading: true, people: [], sections: [] });
    try {
      const q = new URLSearchParams({
        segment,
        driverGroup: segment === 'driver' ? driverGroup : 'main',
        ym,
      });
      const res = await fetch(getApiUrl(`hr/dashboard/month-events-both?${q}`), { headers: getAuthHeaders() });
      const data = await res.json();
      setPeopleDlg({
        title: `ورود و خروج — ${label}`,
        loading: false,
        people: [],
        sections: [
          { label: `ورود (${(data.hires || []).length})`, people: data.hires || [] },
          { label: `خروج (${(data.exits || []).length})`, people: data.exits || [] },
        ],
      });
    } catch {
      setPeopleDlg({ title: `ماه ${label}`, loading: false, people: [], sections: [] });
    }
  };

  const openFacetDetail = (facet: 'marriage' | 'age' | 'education', value: string, title: string) => {
    const q = new URLSearchParams({
      segment,
      driverGroup: segment === 'driver' ? driverGroup : 'main',
      facet,
      value,
    });
    fetchPeopleDialog(title, `hr/dashboard/active-facet?${q}`);
  };

  const openRangeDetail = (kind: 'hires' | 'exits' | 'active') => {
    const base = new URLSearchParams({
      segment,
      driverGroup: segment === 'driver' ? driverGroup : 'main',
      kind,
    });
    if (kind !== 'active') {
      base.set('rangeStart', range.start);
      base.set('rangeEnd', range.end);
    }
    const titles: Record<string, string> = {
      active: 'پرسنل فعال',
      hires: `ورود در بازه ${range.start} تا ${range.end}`,
      exits: `خروج در بازه ${range.start} تا ${range.end} (تاریخ ترک کار)`,
    };
    fetchPeopleDialog(titles[kind], `hr/dashboard/range-events?${base}`);
  };

  const chartDot =
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (props: any) => {
      const { cx, cy, payload } = props;
      if (cx == null || cy == null || !payload?.ym) return null;
      const has = (payload.hires || 0) + (payload.exits || 0);
      if (!has) return null;
      return (
        <circle
          cx={cx}
          cy={cy}
          r={6}
          fill="#6366f1"
          stroke="#fff"
          strokeWidth={1}
          style={{ cursor: 'pointer' }}
          onClick={(e) => {
            e.stopPropagation();
            openMonthBoth(payload.ym, payload.label || payload.ym);
          }}
        />
      );
    };

  const driverScopeLabel =
    driverGroup === 'light' ? 'ترابری سبک' : 'ترابری سنگین + واحد ترابری';

  return (
    <div className="space-y-4" dir="rtl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-bold text-slate-800">منابع انسانی</h2>
        {meta?.meta?.imported_at && (
          <div className="text-sm text-slate-600 tabular-nums">
            تاریخ آپدیت{' '}
            <strong className="text-slate-800">{formatJalali(meta.meta.imported_at)}</strong>
            {meta.meta.source_filename ? (
              <span className="text-xs text-slate-500 mr-2">({meta.meta.source_filename})</span>
            ) : null}
          </div>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setSegment('driver')}
          className={`px-3 py-1.5 rounded-full text-sm border ${
            segment === 'driver' ? 'bg-sky-600 text-white border-sky-600' : 'bg-white text-slate-700'
          }`}
        >
          رانندگان
        </button>
        <button
          type="button"
          onClick={() => setSegment('administrative')}
          className={`px-3 py-1.5 rounded-full text-sm border ${
            segment === 'administrative' ? 'bg-sky-600 text-white border-sky-600' : 'bg-white text-slate-700'
          }`}
        >
          اداری
        </button>
      </div>

      {segment === 'driver' && (
        <motionDriverScope driverGroup={driverGroup} setDriverGroup={setDriverGroup} />
      )}

      <div className="flex flex-wrap items-end gap-3 rounded-lg border bg-white p-3">
        <label className="text-xs text-slate-600">
          از تاریخ (شمسی)
          <input
            className="block mt-1 border rounded px-2 py-1 text-sm"
            value={range.start}
            onChange={(e) => setRange((r) => ({ ...r, start: e.target.value }))}
          />
        </label>
        <label className="text-xs text-slate-600">
          تا تاریخ (شمسی)
          <input
            className="block mt-1 border rounded px-2 py-1 text-sm"
            value={range.end}
            onChange={(e) => setRange((r) => ({ ...r, end: e.target.value }))}
          />
        </label>
        <button
          type="button"
          onClick={() => loadStats()}
          className="px-4 py-2 bg-slate-800 text-white text-sm rounded-lg"
        >
          اعمال بازه
        </button>
      </div>

      {segment === 'driver' && (
        <p className="text-xs text-slate-500">
          محدوده: <strong>{driverScopeLabel}</strong> — سنگین/واحد ترابری: «راننده» یا پست خالی = راننده؛ کارشناس/فنور/… = تب اداری. سبک و خودرو شخصی = اداری (جز رانندهٔ سبک).
          ورود: Creation_Date (نمایش شمسی)؛ خروج: Lefting_Date. مدت همکاری و سن: فقط <strong>فعال</strong>، بر حسب <strong>سال</strong>.
        </p>
      )}

      {loading && <div className="text-sm text-slate-500">در حال محاسبه…</div>}
      {error && !loading && <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded p-3">{error}</div>}

      {stats && !loading && (
        <>
          <div className="grid grid-cols-3 gap-2">
            <StatCard
              title="فعال"
              value={fmtNum(stats.activeCount)}
              sub="وضعیت فعلی پرسنل"
              onClick={() => openRangeDetail('active')}
            />
            <StatCard
              title="ورود در بازه"
              value={fmtNum(stats.range.added)}
              sub="تاریخ استخدام"
              onClick={() => openRangeDetail('hires')}
            />
            <StatCard
              title="خروج در بازه"
              value={fmtNum(stats.range.removed)}
              sub={`بر اساس ترک کار · خالص ${fmtNum(stats.range.net)}`}
              onClick={() => openRangeDetail('exits')}
            />
          </div>

          {stats.postTitles?.length > 0 && (
            <Panel title={segment === 'driver' ? 'نوع پست — فقط فعال' : 'سمت اداری — فقط فعال'}>
              <div className="flex flex-wrap gap-2 max-h-36 overflow-y-auto">
                {stats.postTitles.slice(0, 24).map((p) => (
                  <span
                    key={p.name}
                    className="inline-flex items-center gap-1.5 rounded-md border bg-slate-50 px-2 py-0.5 text-[11px] text-slate-800"
                  >
                    {p.name}
                    <span className="tabular-nums font-medium text-slate-600">
                      {fmtNum(p.count)}
                      <span className="text-slate-400 font-normal"> ({fmtNum(p.percent, 0)}٪)</span>
                    </span>
                  </span>
                ))}
              </div>
            </Panel>
          )}

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {segment === 'driver' && (
              <>
                <Panel title="سن — فعال" className="min-h-[11rem]">
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-800 mb-2">
                    <span>
                      میانگین: <strong className="tabular-nums">{fmtNum(stats.age.average, 1)}</strong>
                    </span>
                    <span>
                      حداکثر: <strong className="tabular-nums">{fmtNum(stats.age.max, 0)}</strong>
                    </span>
                    <span className="text-slate-500 text-xs">({fmtNum(stats.age.withBirthDate)} نفر با تاریخ تولد)</span>
                  </div>
                  <div className="mt-2 space-y-1">
                    {stats.age.buckets.map((b) => (
                      <ClickableRow
                        key={b.key}
                        label={b.label}
                        count={b.count}
                        percent={b.percent}
                        onClick={() => openFacetDetail('age', b.key, `سن ${b.label} — فعال`)}
                      />
                    ))}
                  </div>
                </Panel>
                <Panel title="مدت همکاری — فعال (سال)" className="min-h-[11rem]">
                  <TenureSummary t={stats.tenureYears} fmtNum={fmtNum} />
                </Panel>
              </>
            )}
            <Panel title="تاهل — فعال" className="min-h-[11rem]">
              {stats.marriage.map((m) => (
                <ClickableRow
                  key={m.name}
                  label={m.name}
                  count={m.count}
                  percent={m.percent}
                  onClick={() => openFacetDetail('marriage', m.name, `${m.name} — فعال`)}
                />
              ))}
            </Panel>
            <Panel title="تحصیلات — فعال" className="min-h-[11rem]">
              <ResponsiveContainer width="100%" height={130}>
                <PieChart>
                  <Pie
                    data={educationChart}
                    dataKey="count"
                    nameKey="name"
                    innerRadius={28}
                    outerRadius={52}
                    paddingAngle={2}
                    label={pieSliceLabel}
                    labelLine={false}
                    style={{ cursor: 'pointer' }}
                    onClick={(entry) => {
                      const name = String(entry?.name || '');
                      if (name) openFacetDetail('education', name, `تحصیلات: ${name}`);
                    }}
                  >
                    {educationChart.map((_, i) => (
                      <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(v: number, _n, p) => [`${v} نفر (${fmtNum(p?.payload?.percent, 1)}٪)`, 'تعداد']} />
                </PieChart>
              </ResponsiveContainer>
              <div className="mt-1 space-y-0.5 max-h-16 overflow-y-auto">
                {educationChart.map((e) => (
                  <button
                    key={e.name}
                    type="button"
                    className="w-full flex justify-between text-xs text-slate-700 hover:text-sky-700"
                    onClick={() => openFacetDetail('education', e.name, `تحصیلات: ${e.name}`)}
                  >
                    <span className="truncate">{e.name}</span>
                    <span className="tabular-nums shrink-0 mr-2">
                      {fmtNum(e.count)} ({fmtNum(e.percent, 0)}٪)
                    </span>
                  </button>
                ))}
              </div>
            </Panel>
          </div>

          <Panel title={`ورود و خروج ماهانه · ${range.start} تا ${range.end}`}>
            <div className="text-xs text-slate-700 mb-2">
              بیشترین ورود در این بازه: <strong>{fmtNum(stats.monthly.peakHire.count)}</strong>
              {stats.monthly.peakHire.label ? ` (${stats.monthly.peakHire.label})` : ''}
              {' · '}
              بیشترین خروج: <strong>{fmtNum(stats.monthly.peakExit.count)}</strong>
              {stats.monthly.peakExit.label ? ` (${stats.monthly.peakExit.label})` : ''}
            </div>
            <ResponsiveContainer width="100%" height={220}>
              <LineChart data={monthlyChart}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="label" tick={{ fontSize: 9 }} interval={0} angle={-40} textAnchor="end" height={48} />
                <YAxis allowDecimals={false} width={28} tick={{ fontSize: 9 }} />
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: 10 }} />
                <Line type="monotone" dataKey="hires" name="ورود" stroke="#0ea5e9" strokeWidth={2} dot={chartDot} />
                <Line type="monotone" dataKey="exits" name="خروج" stroke="#f97316" strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {monthlyChart.map((m) => (
                <button
                  key={m.ym}
                  type="button"
                  onClick={() => openMonthBoth(m.ym, m.label)}
                  className="text-[10px] rounded border px-2 py-1 bg-slate-50 hover:bg-indigo-50 hover:border-indigo-300 tabular-nums"
                  title="کلیک برای لیست ورود و خروج"
                >
                  {m.label}{' '}
                  <span className="text-sky-600">+{m.hires}</span>
                  {' / '}
                  <span className="text-orange-600">−{m.exits}</span>
                </button>
              ))}
            </div>
            <p className="text-[10px] text-slate-500 mt-1">روی دکمهٔ ماه یا نقطهٔ بنفش نمودار بزنید — دیالوگ ورود و خروج با جستجو باز می‌شود.</p>
          </Panel>

          {peopleDlg && (
            <PeopleListDialog dlg={peopleDlg} onClose={() => setPeopleDlg(null)} fmtNum={fmtNum} />
          )}
        </>
      )}
    </div>
  );
};

function PeopleListDialog({
  dlg,
  onClose,
  fmtNum,
}: {
  dlg: PeopleDlgState;
  onClose: () => void;
  fmtNum: (n: number | null | undefined, digits?: number) => string;
}) {
  const [query, setQuery] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('fullName');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  const filterSort = (list: MonthPerson[]) => {
    const q = query.trim().toLowerCase();
    let rows = list;
    if (q) {
      rows = rows.filter((p) =>
        [p.fullName, p.employeeCode, p.postTitle, p.departmentTitle]
          .filter(Boolean)
          .some((s) => String(s).toLowerCase().includes(q)),
      );
    }
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const av = a[sortKey];
      const bv = b[sortKey];
      if (sortKey === 'yearsWorked') {
        return ((av as number | null) ?? -1) > ((bv as number | null) ?? -1) ? dir : -dir;
      }
      return String(av ?? '').localeCompare(String(bv ?? ''), 'fa') * dir;
    });
  };

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(key);
      setSortDir('asc');
    }
  };

  const Table = ({ rows }: { rows: MonthPerson[] }) => (
    <table className="min-w-full border-collapse text-[11px] leading-tight">
      <thead className="sticky top-0 z-10">
        <tr className="bg-slate-100 text-right">
          {(
            [
              ['fullName', 'نام'],
              ['employeeCode', 'کد'],
              ['hireDateJalali', 'استخدام'],
              ['leftDateJalali', 'ترک کار'],
              ['yearsWorked', 'سال'],
            ] as const
          ).map(([key, label]) => (
            <th key={key} className="px-1.5 py-1 border border-slate-200">
              <button type="button" className="w-full text-right hover:text-sky-700" onClick={() => toggleSort(key)}>
                {label}
                {sortKey === key ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ''}
              </button>
            </th>
          ))}
          <th className="px-1.5 py-1 border border-slate-200">پست</th>
          <th className="px-1 py-1 border border-slate-200 w-10">تولد</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((p) => (
          <tr key={p.employeeCode} className="odd:bg-white even:bg-slate-50/80">
            <td className="px-1.5 py-0.5 border border-slate-100">{p.fullName}</td>
            <td className="px-1.5 py-0.5 border border-slate-100 tabular-nums">{p.employeeCode}</td>
            <td className="px-1 py-0.5 border border-slate-100 tabular-nums">{p.hireDateJalali ?? '—'}</td>
            <td className="px-1 py-0.5 border border-slate-100 tabular-nums">{p.leftDateJalali ?? '—'}</td>
            <td className="px-1 py-0.5 border border-slate-100 tabular-nums text-center">{fmtNum(p.yearsWorked, 1)}</td>
            <td className="px-1.5 py-0.5 border border-slate-100 whitespace-nowrap">{p.postTitle || '—'}</td>
            <td className="px-1 py-0.5 border border-slate-100 tabular-nums text-center">{p.birthYearShamsi ?? '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );

  const sections = dlg.sections?.length
    ? dlg.sections
    : [{ label: '', people: dlg.people }];

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div
        className="bg-white rounded-lg shadow-xl max-w-5xl w-full max-h-[85vh] overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-3 py-2 border-b flex flex-wrap gap-2 justify-between items-center">
          <h3 className="font-semibold text-sm text-slate-800">{dlg.title}</h3>
          <div className="flex items-center gap-2 flex-1 justify-end min-w-[12rem]">
            <input
              className="border rounded px-2 py-1 text-[11px] w-full max-w-xs"
              placeholder="جستجو نام، کد، پست…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button type="button" className="text-slate-500 text-xl shrink-0" onClick={onClose}>
              ×
            </button>
          </div>
        </div>
        <div className="p-2 overflow-auto flex-1 space-y-3">
          {dlg.loading ? (
            <div className="text-xs text-slate-500 p-2">در حال بارگذاری…</div>
          ) : (
            sections.map((sec, i) => {
              const rows = filterSort(sec.people);
              if (!sec.label && !rows.length) {
                return (
                  <div key={i} className="text-xs text-slate-500 p-2">
                    موردی نیست
                  </div>
                );
              }
              if (!rows.length && sec.label) {
                return (
                  <div key={sec.label}>
                    <h4 className="text-[11px] font-semibold text-slate-700 mb-1 px-1">{sec.label}</h4>
                    <div className="text-[11px] text-slate-400 px-1">موردی نیست</div>
                  </div>
                );
              }
              return (
                <div key={sec.label || i}>
                  {sec.label ? (
                    <h4 className="text-[11px] font-semibold text-slate-700 mb-1 px-1">{sec.label}</h4>
                  ) : null}
                  <Table rows={rows} />
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

function motionDriverScope({
  driverGroup,
  setDriverGroup,
}: {
  driverGroup: DriverGroup;
  setDriverGroup: (g: DriverGroup) => void;
}) {
  return (
    <div className="rounded-lg border bg-slate-50 p-3 text-sm space-y-2">
      <div className="font-medium text-slate-800">گروه رانندگان</div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setDriverGroup('main')}
          className={`px-3 py-2 rounded-lg text-xs border text-right max-w-md ${
            driverGroup === 'main' ? 'bg-emerald-700 text-white border-emerald-700' : 'bg-white'
          }`}
        >
          همه رانندگان (ترابری سنگین + واحد ترابری)
        </button>
        <button
          type="button"
          onClick={() => setDriverGroup('light')}
          className={`px-3 py-2 rounded-lg text-xs border ${
            driverGroup === 'light' ? 'bg-emerald-700 text-white border-emerald-700' : 'bg-white'
          }`}
        >
          رانندگان ترابری سبک
        </button>
      </div>
    </div>
  );
}

function StatCard({
  title,
  value,
  sub,
  onClick,
}: {
  title: string;
  value: string;
  sub?: string;
  onClick?: () => void;
}) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={`rounded-lg border bg-white p-3 shadow-sm text-right w-full ${
        onClick ? 'hover:border-sky-400 hover:bg-sky-50/50 cursor-pointer transition' : ''
      }`}
    >
      <div className="text-xs text-slate-500">{title}</div>
      <div className="text-2xl font-bold text-slate-900 tabular-nums">{value}</div>
      {sub && <div className="text-xs text-slate-600 mt-1">{sub}</div>}
      {onClick && <div className="text-[10px] text-sky-700 mt-1">کلیک برای جزئیات</div>}
    </Tag>
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function pieSliceLabel(props: any) {
  const { cx, cy, midAngle, innerRadius, outerRadius, percent, value } = props;
  if (!value || percent < 0.06) return null;
  const RADIAN = Math.PI / 180;
  const r = innerRadius + (outerRadius - innerRadius) * 0.55;
  const x = cx + r * Math.cos(-midAngle * RADIAN);
  const y = cy + r * Math.sin(-midAngle * RADIAN);
  return (
    <text x={x} y={y} fill="#fff" textAnchor="middle" dominantBaseline="central" fontSize={10} fontWeight={600}>
      {value} ({Math.round(percent * 100)}٪)
    </text>
  );
}

function ClickableRow({
  label,
  count,
  percent,
  onClick,
}: {
  label: string;
  count: number;
  percent: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full flex justify-between items-center text-sm py-1 px-1 rounded hover:bg-sky-50 border border-transparent hover:border-sky-200"
    >
      <span className="text-slate-800">{label}</span>
      <span className="tabular-nums text-slate-700 font-medium">
        {count.toLocaleString('en-US')}
        <span className="text-slate-500 font-normal mr-1">({percent.toLocaleString('en-US', { maximumFractionDigits: 1 })}٪)</span>
      </span>
    </button>
  );
}

function TenureSummary({
  t,
  fmtNum,
}: {
  t: HrStats['tenureYears'];
  fmtNum: (n: number | null | undefined, digits?: number) => string;
}) {
  const rows: [string, string][] = [
    ['حداقل', fmtNum(t.min, 1)],
    ['صدک ۲۵٪', fmtNum(t.p25, 1)],
    ['میانه', fmtNum(t.median, 1)],
    ['صدک ۷۵٪', fmtNum(t.p75, 1)],
    ['حداکثر', fmtNum(t.max, 1)],
    ['تعداد', fmtNum(t.sampleSize, 0)],
  ];
  return (
    <dl className="text-sm space-y-1.5">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between items-baseline gap-3 border-b border-slate-100 pb-1">
          <dt className="text-slate-600 shrink-0">{k}</dt>
          <dd className="font-semibold tabular-nums text-slate-900">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Panel({
  title,
  children,
  className = '',
}: {
  title: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`rounded-lg border bg-white p-3 shadow-sm ${className}`}>
      <h3 className="font-semibold text-slate-800 mb-2 text-sm">{title}</h3>
      {children}
    </div>
  );
}

export default HrResourcesDashboardTab;