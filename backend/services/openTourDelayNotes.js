/**
 * نظرات تاخیر کارت‌های داشبورد تورهای باز — جدا از نوبت/اعلام‌بار/حقوق.
 */
const crypto = require('crypto');
const pool = require('../db');

const CARD_KINDS = {
  over_approved: 'over_approved',
  tour_started_stuck_depot: 'tour_started_stuck_depot',
  dairy_load_done_no_tour: 'dairy_load_done_no_tour',
  excessive_offcampus_stop: 'excessive_offcampus_stop',
  temp_drop: 'temp_drop',
};

const REASONS = {
  over_approved: [
    { code: 'vehicle_breakdown', label: 'خرابی خودرو' },
    { code: 'road_blocked', label: 'مسدود بودن راه ارتباطی' },
    { code: 'moved_to_parking', label: 'انتقال به پارکینگ' },
    { code: 'new_mission', label: 'ماموریت جدید' },
  ],
  tour_started_stuck_depot: [
    { code: 'plugged_in', label: 'زده به برق' },
    { code: 'vehicle_breakdown', label: 'خرابی خودرو' },
    { code: 'waiting_docs', label: 'سند نخورده' },
    { code: 'driver_not_arrived', label: 'راننده جهت حرکت مراجعه نکرده' },
    { code: 'workshop_after_load', label: 'بعد بارگیری راننده به تعمیرگاه مراجعه کرده' },
  ],
  dairy_load_done_no_tour: [
    { code: 'waiting_docs', label: 'سند نخورده' },
    { code: 'driver_not_arrived', label: 'راننده مراجعه نکرده' },
    { code: 'vehicle_breakdown', label: 'خودرو خراب می‌باشد' },
    { code: 'driver_no_depart', label: 'راننده جهت حرکت مراجعه نکرده' },
    { code: 'workshop_after_load', label: 'بعد بارگیری راننده به تعمیرگاه مراجعه کرده' },
    { code: 'plugged_in', label: 'زده به برق' },
    { code: 'no_vehicle_exit', label: 'عدم خروج خودرو' },
    { code: 'no_product', label: 'عدم محصول' },
  ],
  excessive_offcampus_stop: [
    { code: 'overnight_rest', label: 'استراحت شبانه' },
    { code: 'waiting_unload', label: 'در انتظار تخلیه' },
    { code: 'vehicle_breakdown', label: 'خرابی خودرو' },
    { code: 'road_blocked', label: 'مسدود بودن راه ارتباطی' },
    { code: 'moved_to_parking', label: 'انتقال به پارکینگ' },
  ],
  temp_drop: [{ code: 'thermoking_failure', label: 'خرابی ترموکینگ' }],
};

function catalogs() {
  return {
    justified: [
      { code: 'with_reason', label: 'با دلیل' },
      { code: 'no_reason', label: 'بی‌دلیل' },
    ],
    reasons: REASONS,
  };
}

function formatStayFa(ms) {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const mins = Math.max(0, Math.round(ms / 60000));
  if (mins < 60) return `${mins} دقیقه`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const d = Math.floor(h / 24);
  const rh = h % 24;
  if (d > 0) {
    return rh ? `${d} روز و ${rh} ساعت` : `${d} روز`;
  }
  return m ? `${h} ساعت و ${m} دقیقه` : `${h} ساعت`;
}

const CARD_KIND_FA = {
  over_approved: 'بیش از مصوب',
  tour_started_stuck_depot: 'شروع تور، هنوز ستاد',
  dairy_load_done_no_tour: 'بار تمام، شروع تور نشده',
  excessive_offcampus_stop: 'توقف بیش از حد (خارج ستاد)',
  temp_drop: 'دمای غیر مجاز',
};

function isInspectorUser(user) {
  const role = String(user?.role || '').trim().toLowerCase();
  return role === 'inspector' || role === 'بازرسی';
}

function publicNote(row, nowMs = Date.now()) {
  if (!row) return null;
  const started = row.incident_started_at ? new Date(row.incident_started_at).getTime() : NaN;
  const ended = row.tour_ended_at ? new Date(row.tour_ended_at).getTime() : null;
  const durationMs =
    row.duration_until_end_ms != null
      ? Number(row.duration_until_end_ms)
      : Number.isFinite(started)
        ? Math.max(0, (ended || nowMs) - started)
        : null;
  return {
    id: row.id,
    announcementId: row.announcement_id,
    cardKind: row.card_kind,
    cardKindFa: CARD_KIND_FA[row.card_kind] || row.card_kind,
    driverId: row.driver_id,
    driverName: row.driver_name,
    vehicleCode: row.vehicle_code,
    justified: row.justified,
    justifiedFa: row.justified === 'no_reason' ? 'بی‌دلیل' : 'با دلیل',
    reasonCode: row.reason_code,
    reasonLabel: row.reason_label,
    comment: row.comment_text,
    incidentStartedAt: row.incident_started_at,
    tourEndedAt: row.tour_ended_at,
    durationMs,
    durationFa: durationMs != null ? formatStayFa(durationMs) : null,
    createdByName: row.created_by_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lineType: row.line_type,
  };
}

function incidentStartedAt(item, cardKind) {
  if (cardKind === CARD_KINDS.over_approved) {
    const startIso =
      item.gpsTour?.tourStart ||
      item.warehouseGps?.exit?.iso ||
      item.assignedAt;
    const days = Number(item.approvedMissionDays);
    const startMs = startIso ? new Date(startIso).getTime() : NaN;
    if (Number.isFinite(startMs) && Number.isFinite(days) && days >= 0) {
      return new Date(startMs + days * 86400000);
    }
    if (Number.isFinite(startMs)) return new Date(startMs);
  }
  if (cardKind === CARD_KINDS.dairy_load_done_no_tour) {
    const endAt = item.warehouseLoading?.endedAt;
    if (endAt) return new Date(endAt);
  }
  if (cardKind === CARD_KINDS.tour_started_stuck_depot) {
    const iso = item.gpsTour?.tourStart || item.warehouseGps?.exit?.iso || item.assignedAt;
    if (iso) return new Date(iso);
  }
  if (cardKind === CARD_KINDS.excessive_offcampus_stop) {
    const dur = Number(item.excessiveOffCampusStop?.durationMs);
    if (Number.isFinite(dur) && dur > 0) return new Date(Date.now() - dur);
  }
  const fallback = item.assignedAt || Date.now();
  return new Date(fallback);
}

function tourEndAt(item) {
  const iso =
    item.gpsTour?.tourEnd ||
    item.warehouseGps?.tourEnd?.iso ||
    null;
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function itemMatchesCard(item, cardKind) {
  if (cardKind === CARD_KINDS.over_approved) {
    return item.daysOverApproved != null && item.daysOverApproved > 0;
  }
  if (cardKind === CARD_KINDS.tour_started_stuck_depot) {
    return item.departureAlert?.code === 'tour_started_still_at_depot';
  }
  if (cardKind === CARD_KINDS.dairy_load_done_no_tour) {
    return (
      item.departureAlert?.code === 'dairy_loading_done_no_departure' ||
      item.departureAlert?.code === 'dairy_at_workshop_no_departure'
    );
  }
  if (cardKind === CARD_KINDS.excessive_offcampus_stop) {
    return Boolean(item.excessiveOffCampusStop);
  }
  if (cardKind === CARD_KINDS.temp_drop) {
    return Boolean(item.liveGps?.fridgeAlert);
  }
  return false;
}

async function loadNotesByAnnouncementIds(ids) {
  const clean = [...new Set((ids || []).map((x) => String(x || '')).filter(Boolean))];
  const map = new Map();
  if (!clean.length) return map;
  const { rows } = await pool.query(
    `SELECT * FROM open_tour_delay_notes WHERE announcement_id = ANY($1::varchar[])`,
    [clean]
  );
  for (const row of rows) {
    map.set(`${row.announcement_id}:${row.card_kind}`, publicNote(row));
  }
  return map;
}

function attachDelayNotes(items, notesMap) {
  for (const it of items || []) {
    const id = String(it.announcementId || '');
    it.delayNotes = {
      over_approved: notesMap.get(`${id}:${CARD_KINDS.over_approved}`) || null,
      tour_started_stuck_depot:
        notesMap.get(`${id}:${CARD_KINDS.tour_started_stuck_depot}`) || null,
      dairy_load_done_no_tour:
        notesMap.get(`${id}:${CARD_KINDS.dairy_load_done_no_tour}`) || null,
      excessive_offcampus_stop:
        notesMap.get(`${id}:${CARD_KINDS.excessive_offcampus_stop}`) || null,
      temp_drop: notesMap.get(`${id}:${CARD_KINDS.temp_drop}`) || null,
    };
  }
}

async function stampNotesLeftBoard(openAnnouncementIds) {
  const ids = [...new Set((openAnnouncementIds || []).map((x) => String(x || '')).filter(Boolean))];
  await pool.query(
    `UPDATE open_tour_delay_notes
     SET tour_ended_at = COALESCE(tour_ended_at, NOW()),
         duration_until_end_ms = COALESCE(
           duration_until_end_ms,
           GREATEST(0, ROUND(EXTRACT(EPOCH FROM (NOW() - incident_started_at)) * 1000))
         ),
         updated_at = NOW()
     WHERE tour_ended_at IS NULL
       AND (
         cardinality($1::varchar[]) = 0
         OR NOT (announcement_id = ANY($1::varchar[]))
       )`,
    [ids]
  );
}

async function stampTourEndedOnNotes(items) {
  const updates = [];
  for (const it of items || []) {
    const closed =
      it.tourResolution?.status === 'closed' || Boolean(it.gpsTour?.tourEnd) || Boolean(it.warehouseGps?.tourEnd?.iso);
    if (!closed) continue;
    const ended = tourEndAt(it);
    if (!ended) continue;
    const notes = it.delayNotes || {};
    for (const note of Object.values(notes)) {
      if (!note || note.tourEndedAt) continue;
      const startMs = note.incidentStartedAt ? new Date(note.incidentStartedAt).getTime() : NaN;
      const dur = Number.isFinite(startMs) ? Math.max(0, ended.getTime() - startMs) : null;
      updates.push({ id: note.id, ended, dur });
      note.tourEndedAt = ended.toISOString();
      note.durationMs = dur;
      note.durationFa = dur != null ? formatStayFa(dur) : null;
    }
  }
  for (const u of updates) {
    await pool.query(
      `UPDATE open_tour_delay_notes
       SET tour_ended_at = $2,
           duration_until_end_ms = $3,
           updated_at = NOW()
       WHERE id = $1 AND tour_ended_at IS NULL`,
      [u.id, u.ended, u.dur]
    );
  }
}

async function upsertDelayNote({ item, cardKind, justified, reasonCode, comment, user }) {
  if (!item?.announcementId || String(item.announcementId).startsWith('gps:')) {
    const err = new Error('این ردیف اعلام‌بار ندارد.');
    err.status = 400;
    throw err;
  }
  const prevRes = await pool.query(
    `SELECT * FROM open_tour_delay_notes WHERE announcement_id = $1 AND card_kind = $2 LIMIT 1`,
    [String(item.announcementId), cardKind]
  );
  const prev = prevRes.rows[0];
  if (prev?.tour_ended_at) {
    const err = new Error('تور تمام شده؛ ویرایش علت مجاز نیست.');
    err.status = 400;
    throw err;
  }
  if (!prev && !itemMatchesCard(item, cardKind)) {
    const err = new Error('این خودرو الان روی این کارت نیست.');
    err.status = 400;
    throw err;
  }
  const just = justified === 'no_reason' ? 'no_reason' : justified === 'with_reason' ? 'with_reason' : null;
  if (!just) {
    const err = new Error('با دلیل یا بی‌دلیل را انتخاب کنید.');
    err.status = 400;
    throw err;
  }
  const text = String(comment || '').trim();
  if (just === 'with_reason' && text.length < 3) {
    const err = new Error('برای ثبت با دلیل، توضیح را بنویسید.');
    err.status = 400;
    throw err;
  }
  let reason_code = 'no_reason';
  let reason_label = 'بی‌دلیل';
  if (just === 'with_reason') {
    const hit = (REASONS[cardKind] || []).find((r) => r.code === reasonCode);
    if (!hit) {
      const err = new Error('علت استاندارد را انتخاب کنید.');
      err.status = 400;
      throw err;
    }
    reason_code = hit.code;
    reason_label = hit.label;
  }
  const started = incidentStartedAt(item, cardKind);
  if (!started || Number.isNaN(started.getTime())) {
    const err = new Error('زمان شروع وضعیت مشخص نیست.');
    err.status = 400;
    throw err;
  }
  const id = crypto.randomUUID();
  const userId = user?.userId || user?.id || null;
  const userName = user?.name || user?.username || null;
  const { rows } = await pool.query(
    `INSERT INTO open_tour_delay_notes (
       id, announcement_id, card_kind, driver_id, driver_name, vehicle_code, line_type,
       justified, reason_code, reason_label, comment_text, incident_started_at,
       created_by_user_id, created_by_name
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14
     )
     ON CONFLICT (announcement_id, card_kind) DO UPDATE SET
       driver_id = EXCLUDED.driver_id,
       driver_name = EXCLUDED.driver_name,
       vehicle_code = EXCLUDED.vehicle_code,
       line_type = EXCLUDED.line_type,
       justified = EXCLUDED.justified,
       reason_code = EXCLUDED.reason_code,
       reason_label = EXCLUDED.reason_label,
       comment_text = EXCLUDED.comment_text,
       created_by_user_id = EXCLUDED.created_by_user_id,
       created_by_name = EXCLUDED.created_by_name,
       updated_at = NOW()
     WHERE open_tour_delay_notes.tour_ended_at IS NULL
     RETURNING *`,
    [
      id,
      String(item.announcementId),
      cardKind,
      item.driverId ? String(item.driverId) : null,
      item.driverName || null,
      item.vehicleCode ? String(item.vehicleCode) : null,
      item.lineType || null,
      just,
      reason_code,
      reason_label,
      text,
      started,
      userId != null ? String(userId) : null,
      userName,
    ]
  );
  if (!rows[0]) {
    const err = new Error('تور تمام شده؛ ویرایش علت مجاز نیست.');
    err.status = 400;
    throw err;
  }
  return publicNote(rows[0]);
}

async function listDriverNotes(driverId) {
  if (!driverId) return [];
  const { rows } = await pool.query(
    `SELECT * FROM open_tour_delay_notes
     WHERE driver_id = $1
     ORDER BY created_at DESC
     LIMIT 40`,
    [String(driverId)]
  );
  return rows.map((r) => publicNote(r));
}

async function listAllDelayNotes() {
  const { rows } = await pool.query(
    `SELECT * FROM open_tour_delay_notes
     ORDER BY created_at DESC
     LIMIT 1000`
  );
  return rows.map((r) => publicNote(r));
}

async function countDelayNotes() {
  const { rows } = await pool.query(`SELECT COUNT(*)::int AS n FROM open_tour_delay_notes`);
  return Number(rows[0]?.n) || 0;
}

function patchNoteOnPayloads(payloads, note) {
  for (const payload of payloads) {
    const lists = [payload.items, payload.allItems].filter(Array.isArray);
    for (const list of lists) {
      for (const it of list) {
        if (String(it.announcementId) !== String(note.announcementId)) continue;
        it.delayNotes = it.delayNotes || {};
        it.delayNotes[note.cardKind] = note;
      }
    }
  }
}

module.exports = {
  CARD_KINDS,
  catalogs,
  isInspectorUser,
  CARD_KIND_FA,
  loadNotesByAnnouncementIds,
  attachDelayNotes,
  stampTourEndedOnNotes,
  stampNotesLeftBoard,
  upsertDelayNote,
  listDriverNotes,
  listAllDelayNotes,
  countDelayNotes,
  patchNoteOnPayloads,
  itemMatchesCard,
};
