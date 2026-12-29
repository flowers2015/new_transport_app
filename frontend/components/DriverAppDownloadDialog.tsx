import React, { useEffect, useMemo, useState } from 'react';
import { getApiUrl, getAuthHeaders } from '../utils/apiConfig';

declare global {
  interface Window {
    qrcode?: (typeNumber: number, errorCorrectionLevel: string) => {
      addData: (data: string) => void;
      make: () => void;
      createImgTag: (cellSize?: number, margin?: number) => string;
    };
  }
}

export function driverAppBackendOrigin() {
  const sample = getApiUrl('driver-app/trips');
  if (/^https?:\/\//i.test(sample)) {
    try {
      return new URL(sample).origin;
    } catch {
      /* fall through */
    }
  }
  if (typeof window !== 'undefined' && window.location.port === '5173') {
    return `${window.location.protocol}//${window.location.hostname}:3000`;
  }
  return window.location.origin;
}

const DriverAppDownloadPanel: React.FC<{ compact?: boolean }> = ({ compact }) => {
  const origin = useMemo(() => driverAppBackendOrigin(), []);
  const pageUrl = `${origin}/driver-app/`;
  const downloadUrl = `${origin}/api/v1/driver-app/download`;
  const [qrHtml, setQrHtml] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [installCount, setInstallCount] = useState<number | null>(null);

  useEffect(() => {
    const script = document.createElement('script');
    script.src = `${origin}/driver-app/vendor/qrcode.js`;
    script.onload = () => {
      if (!window.qrcode) {
        setError('ساخت QR انجام نشد');
        return;
      }
      const qr = window.qrcode(0, 'M');
      qr.addData(pageUrl);
      qr.make();
      setQrHtml(qr.createImgTag(6, 8));
    };
    script.onerror = () => setError('خواندن QR انجام نشد');
    document.body.appendChild(script);
    return () => {
      script.remove();
    };
  }, [origin, pageUrl]);

  useEffect(() => {
    fetch(getApiUrl('/driver-app/install-stats'), { headers: getAuthHeaders() })
      .then((res) => res.json())
      .then((data) => {
        if (typeof data?.installCount === 'number') setInstallCount(data.installCount);
      })
      .catch(() => {});
  }, []);

  return (
    <div className={compact ? '' : 'bg-white rounded-xl shadow p-6 max-w-xl mx-auto print:shadow-none'}>
      <h2 className="text-xl font-bold text-slate-800">تأیید دریافت بار</h2>
      <p className="text-sm text-slate-600 mt-2">
        این صفحه و دانلود بدون ورود به سامانه باز می‌شود. QR را اسکن کنید یا آدرس را باز کنید.
      </p>
      <div className="mt-3 text-sm font-medium text-emerald-800">
        تعداد نصب: {installCount == null ? '—' : installCount.toLocaleString('fa-IR')}
      </div>
      <div className="mt-4 text-sm text-slate-700 space-y-1">
        <div>
          صفحه دانلود:{' '}
          <a className="text-sky-700 break-all" href={pageUrl} target="_blank" rel="noreferrer">
            {pageUrl}
          </a>
        </div>
        <div>
          دانلود مستقیم:{' '}
          <a className="text-sky-700 break-all" href={downloadUrl}>
            {downloadUrl}
          </a>
        </div>
      </div>
      {error && <div className="mt-3 text-sm text-red-600">{error}</div>}
      <div className="mt-4 flex justify-center" dangerouslySetInnerHTML={{ __html: qrHtml }} />
      <div className="mt-4 flex gap-2 print:hidden">
        <a href={downloadUrl} className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm">
          دانلود APK
        </a>
        <a
          href={`${origin}/driver-app/print.html`}
          target="_blank"
          rel="noreferrer"
          className="px-4 py-2 rounded-lg bg-slate-800 text-white text-sm"
        >
          چاپ QR
        </a>
      </div>
    </div>
  );
};

const DriverAppDownloadDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-xl p-4" onClick={(e) => e.stopPropagation()}>
        <DriverAppDownloadPanel compact />
        <button type="button" onClick={onClose} className="mt-4 px-4 py-2 bg-slate-200 rounded-md text-sm">
          بستن
        </button>
      </div>
    </div>
  );
};

export { DriverAppDownloadPanel };
export default DriverAppDownloadDialog;
