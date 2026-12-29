import React, { useEffect, useState } from 'react';

declare global {
  interface Window {
    qrcode?: (typeNumber: number, errorCorrectionLevel: string) => {
      addData: (data: string) => void;
      make: () => void;
      createImgTag: (cellSize?: number, margin?: number) => string;
    };
  }
}

const DriverAppPublicPage: React.FC = () => {
  const origin =
    window.location.port === '5173'
      ? `${window.location.protocol}//${window.location.hostname}:3000`
      : window.location.origin;
  const pageUrl = `${window.location.origin}/driver-app/`;
  const downloadUrl = `${origin}/api/v1/driver-app/download`;
  const [qrHtml, setQrHtml] = useState('');

  useEffect(() => {
    const script = document.createElement('script');
    script.src = '/driver-app/vendor/qrcode.js';
    script.onload = () => {
      if (!window.qrcode) return;
      const qr = window.qrcode(0, 'M');
      qr.addData(pageUrl);
      qr.make();
      setQrHtml(qr.createImgTag(6, 8));
    };
    document.body.appendChild(script);
    return () => {
      script.remove();
    };
  }, [pageUrl]);

  return (
    <div dir="rtl" className="min-h-screen bg-slate-100 flex items-start justify-center p-4">
      <div className="bg-white rounded-xl shadow p-6 max-w-md w-full mt-8">
        <h1 className="text-xl font-bold text-slate-800">تأیید دریافت بار</h1>
        <p className="text-sm text-slate-600 mt-2">
          فایل نصب اندروید را بدون ورود به سامانه دانلود کنید.
        </p>
        <a
          href={downloadUrl}
          className="mt-4 inline-flex px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm"
        >
          دانلود فایل نصب
        </a>
        <div className="mt-4 flex justify-center" dangerouslySetInnerHTML={{ __html: qrHtml }} />
        <p className="text-xs text-slate-500 break-all mt-2 ltr text-left">{pageUrl}</p>
      </div>
    </div>
  );
};

export default DriverAppPublicPage;
