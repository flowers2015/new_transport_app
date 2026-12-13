import React, { useEffect, useState } from 'react';
import { User, UserRole } from '../types';
import TransportDashboardContainer from './TransportDashboardContainer';
import {
  getApiUrl,
  getAuthHeaders,
  getDashboardShareKey,
  persistDashboardShareKey,
  readDashboardShareKeyFromUrl,
} from '../utils/apiConfig';

const SHARE_USER: User = {
  id: 'dashboard-share',
  username: 'FMS',
  name: 'داشبورد اشتراکی',
  role: UserRole.TransportationUser,
};

const SharedTransportDashboard: React.FC = () => {
  const [allowedTabs, setAllowedTabs] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const key = readDashboardShareKeyFromUrl() || getDashboardShareKey();
    if (!key) {
      setError('کلید لینک در آدرس نیست.');
      return;
    }
    persistDashboardShareKey(key);
    (async () => {
      try {
        const res = await fetch(getApiUrl('dashboard-share/session'), {
          headers: getAuthHeaders(),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(data.message || 'لینک نامعتبر است.');
          return;
        }
        setAllowedTabs(Array.isArray(data.allowedTabs) ? data.allowedTabs : []);
      } catch {
        setError('ارتباط با سرور برقرار نشد.');
      }
    })();
  }, []);

  if (error) {
    return (
      <div dir="rtl" className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="bg-white rounded-xl shadow p-6 max-w-md text-center text-slate-700">
          {error}
        </div>
      </div>
    );
  }

  if (!allowedTabs) {
    return (
      <div dir="rtl" className="min-h-screen bg-slate-50 flex items-center justify-center text-slate-600">
        در حال بارگذاری داشبورد...
      </div>
    );
  }

  if (!allowedTabs.length) {
    return (
      <div dir="rtl" className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="bg-white rounded-xl shadow p-6 text-slate-700">هیچ تبی برای این لینک فعال نیست.</div>
      </div>
    );
  }

  return (
    <div dir="rtl" className="bg-slate-50 min-h-screen font-vazirmatn">
      <TransportDashboardContainer
        currentUser={SHARE_USER}
        shareMode
        allowedTabs={allowedTabs}
      />
    </div>
  );
};

export default SharedTransportDashboard;