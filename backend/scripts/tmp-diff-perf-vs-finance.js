/**
 * چرا شاخص عملکرد (مبنای مالی) با بایگانی پورسانت نمی‌خواند؟
 * برای هر تور مالی در بازه، نشان می‌دهد کدام شرط داشبورد آن را حذف می‌کند.
 *
 * node scripts/tmp-diff-perf-vs-finance.js <startJalali> <endJalali>
 */
require('dotenv').config();
const pool = require('../db');

const START = process.argv[2] || '1405/05/26';
const END = process.argv[3] || '1405/06/25';

(async () => {
  const { rows } = await pool.query(
    `
    SELECT
      d.employee_id,
      COALESCE(d.name, '؟') AS driver_name,
      dc.driver_id,
      dc.announcement_id,
      dc.bill_of_lading_date,
      dc.period_id,
      fa.id IS NULL                                   AS no_announcement,
      d.id IS NULL                                    AS no_driver_row,
      COALESCE(fa.assignment_type, '')                AS assignment_type,
      COALESCE(fa.status, '')                         AS status,
      COALESCE(fa.finance_disposition, '')            AS finance_disposition,
      COALESCE(fa.announcement_source, 'standard')    AS source,
      COALESCE(dc.approved_kilometers, 0) + COALESCE(dc.excess_kilometers, 0) AS finance_km
    FROM driver_calculations dc
    LEFT JOIN freight_announcements fa ON fa.id = dc.announcement_id
    LEFT JOIN drivers d ON d.id::text = dc.driver_id::text
    WHERE NULLIF(TRIM(dc.bill_of_lading_date), '') IS NOT NULL
      AND REPLACE(dc.bill_of_lading_date, '-', '/') >= $1
      AND REPLACE(dc.bill_of_lading_date, '-', '/') <= $2
    ORDER BY d.employee_id NULLS LAST, dc.bill_of_lading_date
    `,
    [START, END]
  );

  const reasons = new Map();
  const perDriver = new Map();

  for (const r of rows) {
    const why = [];
    if (r.no_announcement) why.push('اعلام‌بار پیدا نشد');
    if (r.no_driver_row) why.push('راننده در جدول drivers نیست');
    if (!r.no_announcement && r.assignment_type !== 'company') {
      why.push(`assignment_type = «${r.assignment_type || 'خالی'}»`);
    }
    if (!r.no_announcement && r.status !== 'Finalized') {
      why.push(`status = «${r.status || 'خالی'}»`);
    }
    if (r.finance_disposition === 'rejected') why.push('رد مالی');

    const key = r.driver_id;
    if (!perDriver.has(key)) {
      perDriver.set(key, { name: r.driver_name, emp: r.employee_id, total: 0, kept: 0, dropped: [] });
    }
    const agg = perDriver.get(key);
    agg.total += 1;
    if (why.length === 0) {
      agg.kept += 1;
      if (Number(r.finance_km) === 0) {
        reasons.set('کیلومتر مالی صفر (در ستون‌های خیلی‌دور/دور/نزدیک نمی‌آید)',
          (reasons.get('کیلومتر مالی صفر (در ستون‌های خیلی‌دور/دور/نزدیک نمی‌آید)') || 0) + 1);
      }
    } else {
      agg.dropped.push(why.join(' + '));
      for (const w of why) reasons.set(w, (reasons.get(w) || 0) + 1);
    }
  }

  console.log(`بازه: ${START} تا ${END}`);
  console.log(`تورهای مالی با تاریخ بارنامه در این بازه: ${rows.length}\n`);

  console.log('--- علت حذف از داشبورد ---');
  if (reasons.size === 0) console.log('   هیچ ردیفی حذف نمی‌شود.');
  for (const [why, n] of [...reasons.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`   ${String(n).padStart(4)}×  ${why}`);
  }

  console.log('\n--- به تفکیک راننده (مالی → داشبورد) ---');
  for (const agg of [...perDriver.values()].sort((a, b) => (b.total - b.kept) - (a.total - a.kept))) {
    if (agg.total === agg.kept) continue;
    console.log(`   ${agg.emp || '—'} ${agg.name}:  مالی ${agg.total} → داشبورد ${agg.kept}`);
    const counts = new Map();
    for (const w of agg.dropped) counts.set(w, (counts.get(w) || 0) + 1);
    for (const [w, n] of counts) console.log(`        ${n}× ${w}`);
  }

  const inPeriod = rows.filter(r => r.period_id).length;
  console.log(`\nدارای period_id (یعنی در بایگانی دوره دیده می‌شوند): ${inPeriod} از ${rows.length}`);

  await pool.end();
})().catch(e => {
  console.error('ERR', e.message);
  process.exit(1);
});
