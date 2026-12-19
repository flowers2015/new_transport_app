import React, { useCallback, useEffect, useState } from 'react';
import { getApiUrl, getAuthHeaders } from '../utils/apiConfig';

type CatalogTab = { id: string; label: string; defaultOn: boolean };

const DashboardShareAdmin: React.FC = () => {
  const [catalog, setCatalog] = useState<CatalogTab[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [active, setActive] = useState<{
    tokenPrefix?: string;
    allowedTabs?: string[];
    createdAt?: string;
  } | null>(null);
  const [plainToken, setPlainToken] = useState<string | null>(null);
  const [sharePath, setSharePath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    const res = await fetch(getApiUrl('dashboard-share'), { headers: getAuthHeaders() });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || 'خطا در دریافت تنظیمات');
    setCatalog(data.catalog || []);
    setActive(data.active || null);
    const tabs = data.active?.allowedTabs?.length ? data.active.allowedTabs : data.defaultTabs || [];
    setSelected(tabs);
  }, []);

  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [load]);

  const toggle = (id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    setPlainToken(null);
  };

  const fullUrl = sharePath ? `${window.location.origin}${sharePath}` : null;

  const rotate = async () => {
    if (!selected.length) {
      setError('حداقل یک تب را انتخاب کنید.');
      return;
    }
    if (
      !window.confirm(
        'توکن جدید ساخته می‌شود و لینک قبلی از کار می‌افتد. ادامه می‌دهید؟'
      )
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      const res = await fetch(getApiUrl('dashboard-share/rotate'), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ tabs: selected }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || 'ساخت توکن ناموفق');
      setPlainToken(data.token);
      setSharePath(data.path);
      setOk('توکن جدید ساخته شد. لینک را کپی کنید — بعد از بستن صفحه دوباره دیده نمی‌شود.');
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const saveTabs = async () => {
    if (!active) {
      setError('ابتدا یک توکن بسازید.');
      return;
    }
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      const res = await fetch(getApiUrl('dashboard-share/tabs'), {
        method: 'PUT',
        headers: getAuthHeaders(),
        body: JSON.stringify({ tabs: selected }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || 'ذخیره تب‌ها ناموفق');
      setOk('تب‌های لینک فعلی به‌روز شد (همان توکن).');
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    if (!window.confirm('لینک فعلی باطل شود؟ FMS دیگر این داشبورد را نمی‌بیند تا توکن جدید بسازید.')) {
      return;
    }
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      const res = await fetch(getApiUrl('dashboard-share'), {
        method: 'DELETE',
        headers: getAuthHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || 'ابطال ناموفق');
      setPlainToken(null);
      setSharePath(null);
      setOk('توکن باطل شد.');
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setOk('کپی شد.');
    } catch {
      setError('کپی در کلیپ‌بورد ممکن نشد؛ دستی انتخاب کنید.');
    }
  };

  return (
    <div className="max-w-3xl mx-auto space-y-4">
      <div className="bg-white rounded-xl shadow p-5">
        <h2 className="text-lg font-bold text-slate-800">لینک داشبورد برای FMS</h2>
        <p className="text-sm text-slate-600 mt-1">
          بدون لاگین، فقط مشاهدهٔ تب‌هایی که اینجا تیک می‌زنید. کارتابل و تخصیص باز نمی‌شود.
        </p>
        {active ? (
          <p className="text-sm text-emerald-800 mt-2">
            توکن فعال (پیشوند): <span className="font-mono">{active.tokenPrefix}…</span>
          </p>
        ) : (
          <p className="text-sm text-amber-800 mt-2">توکن فعالی نیست.</p>
        )}
      </div>

      <div className="bg-white rounded-xl shadow p-5">
        <h3 className="font-semibold text-slate-800 mb-3">تب‌های قابل نمایش</h3>
        <p className="text-xs text-slate-500 mb-3">
          هر تب جدید داشبورد ترابری خودکار اینجا ظاهر می‌شود؛ برای FMS تیک بزنید و «ذخیره تب‌ها» یا توکن جدید
          بزنید.
        </p>
        <div className="grid sm:grid-cols-2 gap-2">
          {catalog.map((t) => (
            <label key={t.id} className="flex items-center gap-2 text-sm text-slate-700 border rounded-md px-3 py-2">
              <input
                type="checkbox"
                checked={selected.includes(t.id)}
                onChange={() => toggle(t.id)}
              />
              <span>{t.label}</span>
            </label>
          ))}
        </div>
        <div className="flex flex-wrap gap-2 mt-4">
          <button
            type="button"
            disabled={busy}
            onClick={saveTabs}
            className="px-4 py-2 text-sm rounded-md bg-slate-800 text-white disabled:opacity-50"
          >
            ذخیره تب‌ها روی لینک فعلی
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={rotate}
            className="px-4 py-2 text-sm rounded-md bg-amber-600 text-white disabled:opacity-50"
          >
            ایجاد توکن جدید (باطل کردن قبلی)
          </button>
          <button
            type="button"
            disabled={busy || !active}
            onClick={revoke}
            className="px-4 py-2 text-sm rounded-md border border-red-300 text-red-700 disabled:opacity-50"
          >
            ابطال توکن فعلی
          </button>
        </div>
      </div>

      {plainToken && fullUrl ? (
        <div className="bg-sky-50 border border-sky-200 rounded-xl p-5 space-y-2">
          <p className="text-sm font-medium text-sky-900">لینک را همین حالا به FMS بدهید:</p>
          <div className="font-mono text-xs break-all bg-white border rounded p-2">{fullUrl}</div>
          <button
            type="button"
            className="px-3 py-1.5 text-sm bg-sky-700 text-white rounded"
            onClick={() => copy(fullUrl)}
          >
            کپی لینک
          </button>
        </div>
      ) : null}

      {error ? <div className="text-sm text-red-700">{error}</div> : null}
      {ok ? <div className="text-sm text-emerald-800">{ok}</div> : null}
    </div>
  );
};

export default DashboardShareAdmin;