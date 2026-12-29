import React, { useEffect, useMemo, useState } from 'react';
import { getApiUrl } from '../utils/apiConfig';

declare global {
  interface Window {
    qrcode?: (typeNumber: number, errorCorrectionLevel: string) => {
      addData: (data: string) => void;
      make: () => void;
      createImgTag: (cellSize?: number, margin?: number) => string;
    };
  }
}

function backendOrigin() {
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

const DriverAppAdmin: React.FC = () => {
  const origin = useMemo(() => backendOrigin(), []);
  const downloadUrl = `${origin}/driver-app/download`;
  const pageUrl = `${origin}/driver-app/`;
  const [qrHtml, setQrHtml] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const script = document.createElement('script');
    script.src = `${origin}/driver-app/vendor/qrcode.js`;
    script.onload = () => {
      if (!window.qrcode) {
        setError('ساخت QR انجام نشد');
        return;
      }
      const qr = window.qrcode(0, 'M');
      qr.addData(downloadUrl);
      qr.make();
      setQrHtml(qr.createImgTag(6, 8));
    };
    script.onerror = () => setError('خواندن QR انجام نشد');
    document.body.appendChild(script);
    return () => {
      script.remove();
    };
  }, [origin, downloadUrl]);

  return (
    <div className="bg-white rounded-xl shadow p-6 max-w-xl mx-auto print:shadow-none">
      <h2 className="text-xl font-bold text-slate-800">تأیید دریافت بار</h2>
      <p className="text-sm text-slate-600 mt-2">
        QR را چاپ کنید. با اسکن یا باز کردن آدرس، فایل نصب دانلود می‌شود.
      </p>
      <div className="mt-4 text-sm text-slate-700 space-y-1">
        <div>صفحه دانلود: <a className="text-sky-700" href={pageUrl} target="_blank" rel="noreferrer">{pageUrl}</a></div>
        <div>دانلود مستقیم: <a className="text-sky-700" href={downloadUrl}>{downloadUrl}</a></div>
      </div>
      {error && <div className="mt-3 text-sm text-red-600">{error}</div>}
      <div className="mt-4 flex justify-center" dangerouslySetInnerHTML={{ __html: qrHtml }} />
      <div className="mt-4 flex gap-2 print:hidden">
        <a
          href={downloadUrl}
          className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm"
        >
          دانلود APK
        </a>
        <button
          type="button"
          onClick={() => window.print()}
          className="px-4 py-2 rounded-lg bg-slate-800 text-white text-sm"
        >
          چاپ QR
        </button>
      </div>
      <p className="text-xs text-slate-500 mt-4 leading-6">
        آدرس راننده https://movex.mihan.co.ir/driver-app/download است. فایل‌ها روی سرور در /home/fms/project/backend/public/driver-app قرار می‌گیرند.
        کسی که قبلاً نصب کرده، با باز کردن برنامه پیام نسخه جدید را می‌بیند و باید فایل را دانلود و نصب کند. اندروید نصب قبلی را خودش عوض نمی‌کند.
      </p>
    </div>
  );
};

export default DriverAppAdmin;
