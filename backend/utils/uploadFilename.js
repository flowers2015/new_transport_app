'use strict';

/** نام فایل فارسی در multipart/multer اغلب UTF-8ِ واقعی است ولی به‌صورت latin1 ذخیره شده. */
function decodeMultipartFilename(raw) {
  const name = String(raw || '').trim() || 'upload.xlsx';
  if (!name) return 'upload.xlsx';
  try {
    const fixed = Buffer.from(name, 'latin1').toString('utf8');
    const persianInFixed = (fixed.match(/[\u0600-\u06FF]/g) || []).length;
    const persianInRaw = (name.match(/[\u0600-\u06FF]/g) || []).length;
    if (persianInFixed > persianInRaw) return fixed;
    if (/[ØÙÚÃÂ]/.test(name) && persianInFixed > 0) return fixed;
    return name;
  } catch {
    return name;
  }
}

module.exports = { decodeMultipartFilename };