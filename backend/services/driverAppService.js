const crypto = require('crypto');
const pool = require('../db');
const { resolveZone, loadZones } = require('./driverAppZoneService');

const APP_STALE_MS = 90 * 1000;
const LOCATION_INTERVAL_MS = 20 * 60 * 1000;

function digitsOnly(value) {
  return String(value || '').replace(/\D/g, '');
}

function normalizePhone(value) {
  let d = digitsOnly(value);
  if (d.startsWith('0098')) d = d.slice(4);
  else if (d.startsWith('98') && d.length >= 12) d = d.slice(2);
  if (d.startsWith('0')) d = d.slice(1);
  return d;
}

function normalizeBol(value) {
  return String(value || '').replace(/\s+/g, '').trim();
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function newId() {
  return crypto.randomUUID();
}

function newToken() {
  return crypto.randomBytes(24).toString('hex');
}

function isPersonalAssignment(row) {
  const type = String(row.assignment_type || '');
  return Boolean(row.personal_driver_id) || /person|شخص/i.test(type);
}

function shortFailReason(trip) {
  const perm = String(trip.last_permission_state || '');
  if (perm === 'denied' || perm === 'prompt') return 'اجازه مکان قطع است';
  if (trip.last_fail_reason === 'unavailable') return 'موقعیت گوشی خاموش است';
  if (trip.last_fail_reason === 'timeout') return 'موقعیت گوشی نیامد';
  if (trip.last_fail_reason === 'offline') return 'اینترنت راننده قطع است';
  if (trip.last_fail_reason === 'cap') return 'سقف زمانی؛ فقط با به‌روزرسانی';
  const seen = trip.last_app_seen_at ? new Date(trip.last_app_seen_at).getTime() : 0;
  if (!seen || Date.now() - seen > APP_STALE_MS) return 'اپ باز نیست';
  return 'موقعیت تازه نرسید';
}

async function findAnnouncementByLogin(bolRaw, phoneRaw) {
  const bol = normalizeBol(bolRaw);
  const phone = normalizePhone(phoneRaw);
  if (!bol || phone.length < 10) {
    const err = new Error('شماره بارنامه و شماره تماس لازم است');
    err.status = 400;
    throw err;
  }

  const { rows } = await pool.query(
    `
    SELECT
      fa.id,
      fa.announcement_code,
      fa.bill_of_lading_number,
      fa.line_type,
      fa.origin_city,
      fa.cargo_value,
      fa.total_freight_cost,
      fa.loading_date,
      fa.loading_started_at,
      fa.loading_ended_at,
      fa.loading_started_at_2,
      fa.loading_ended_at_2,
      fa.status,
      fa.assignment_type,
      fa.assigned_driver_id,
      fa.assigned_driver_name,
      fa.vehicle_plate,
      fa.helper_driver_contact,
      fa.assignment_finalized_at,
      fa.updated_at,
      fa.created_at,
      pd.id AS personal_driver_id,
      COALESCE(NULLIF(TRIM(fa.assigned_driver_name), ''), NULLIF(TRIM(d.name), ''), NULLIF(TRIM(pd.name), '')) AS driver_name,
      COALESCE(d.mobile, pd.mobile) AS driver_mobile,
      COALESCE(
        fa.vehicle_plate,
        CASE WHEN v.plate_part1 IS NOT NULL
          THEN CONCAT(v.plate_part1, v.plate_letter, v.plate_part2, '-', v.plate_city_code)
          ELSE NULL END
      ) AS resolved_plate
    FROM freight_announcements fa
    LEFT JOIN drivers d ON fa.assigned_driver_id = d.id
    LEFT JOIN personal_drivers pd ON fa.assigned_driver_id = pd.id
    LEFT JOIN vehicles v ON fa.assigned_vehicle_id = v.id
    WHERE fa.status NOT IN ('Cancelled', 'Reannounced')
      AND (
        REPLACE(TRIM(COALESCE(fa.bill_of_lading_number, '')), ' ', '') = $1
        OR EXISTS (
          SELECT 1
          FROM freight_transactions ft
          WHERE ft.announcement_id = fa.id
            AND REPLACE(TRIM(COALESCE(ft.bill_of_lading_number, '')), ' ', '') = $1
        )
      )
    ORDER BY COALESCE(fa.updated_at, fa.created_at) DESC NULLS LAST
    LIMIT 20
    `,
    [bol]
  );

  if (!rows.length) {
    const err = new Error('بارنامه پیدا نشد');
    err.status = 404;
    throw err;
  }

  const matched = rows.filter((row) => {
    if (!isPersonalAssignment(row)) return false;
    const phones = [row.driver_mobile, row.helper_driver_contact]
      .map(normalizePhone)
      .filter((p) => p.length >= 10);
    return phones.includes(phone);
  });

  if (!matched.length) {
    const personalHit = rows.some(isPersonalAssignment);
    const err = new Error(
      personalHit ? 'شماره تماس با این بارنامه هم‌خوان نیست' : 'این بارنامه مربوط به راننده شخصی نیست'
    );
    err.status = 403;
    throw err;
  }

  return { announcement: matched[0], bol, phone };
}

async function loadTripView(announcementId) {
  const { rows } = await pool.query(
    `
    SELECT
      fa.id,
      fa.announcement_code,
      fa.bill_of_lading_number,
      fa.line_type,
      fa.origin_city,
      fa.cargo_value,
      fa.total_freight_cost,
      fa.loading_date,
      fa.loading_started_at,
      fa.loading_ended_at,
      fa.loading_started_at_2,
      fa.loading_ended_at_2,
      fa.status,
      fa.assignment_type,
      fa.vehicle_plate,
      COALESCE(NULLIF(TRIM(fa.assigned_driver_name), ''), NULLIF(TRIM(d.name), ''), NULLIF(TRIM(pd.name), '')) AS driver_name,
      COALESCE(d.mobile, pd.mobile) AS driver_mobile,
      COALESCE(
        fa.vehicle_plate,
        CASE WHEN v.plate_part1 IS NOT NULL
          THEN CONCAT(v.plate_part1, v.plate_letter, v.plate_part2, '-', v.plate_city_code)
          ELSE NULL END
      ) AS resolved_plate
    FROM freight_announcements fa
    LEFT JOIN drivers d ON fa.assigned_driver_id = d.id
    LEFT JOIN personal_drivers pd ON fa.assigned_driver_id = pd.id
    LEFT JOIN vehicles v ON fa.assigned_vehicle_id = v.id
    WHERE fa.id = $1
    `,
    [announcementId]
  );
  const fa = rows[0];
  if (!fa) return null;

  let destRows = [];
  try {
    const dest = await pool.query(
      `
      SELECT city, unload_time, delivery_date, cargo_value, representative_name
      FROM freight_destinations
      WHERE freight_announcement_id = $1
      ORDER BY COALESCE(sort_order, 999999) ASC, created_at ASC
      `,
      [announcementId]
    );
    destRows = dest.rows;
  } catch (_) {
    const dest = await pool.query(
      `
      SELECT city, unload_time, delivery_date, cargo_value, representative_name
      FROM freight_destinations
      WHERE freight_announcement_id = $1
      ORDER BY created_at ASC
      `,
      [announcementId]
    );
    destRows = dest.rows;
  }

  let bol = fa.bill_of_lading_number || null;
  if (!bol) {
    const tx = await pool.query(
      `SELECT bill_of_lading_number
       FROM freight_transactions
       WHERE announcement_id = $1
       ORDER BY created_at DESC
       LIMIT 1`,
      [announcementId]
    );
    bol = tx.rows[0]?.bill_of_lading_number || null;
  }

  const destCargo = destRows.reduce((sum, d) => sum + (Number(d.cargo_value) || 0), 0);
  const cargoValue = Number(fa.cargo_value) || destCargo || 0;

  return {
    announcementId: fa.id,
    announcementCode: fa.announcement_code || null,
    billOfLadingNumber: bol,
    lineType: fa.line_type || null,
    originCity: fa.origin_city || null,
    destinations: destRows.map((d) => ({
      city: d.city || null,
      unloadTime: d.unload_time || null,
      deliveryDate: d.delivery_date || null,
      representativeName: d.representative_name || null,
    })),
    cargoValue,
    freightCost: fa.total_freight_cost != null ? Number(fa.total_freight_cost) : null,
    loadingDate: fa.loading_date || null,
    loadingStartedAt: fa.loading_started_at || null,
    loadingEndedAt: fa.loading_ended_at || null,
    loadingStartedAt2: fa.loading_started_at_2 || null,
    loadingEndedAt2: fa.loading_ended_at_2 || null,
    driverName: fa.driver_name || null,
    driverMobile: fa.driver_mobile || null,
    vehiclePlate: fa.resolved_plate || fa.vehicle_plate || null,
    status: fa.status || null,
  };
}

async function loginDriver(bolRaw, phoneRaw) {
  const { announcement, bol, phone } = await findAnnouncementByLogin(bolRaw, phoneRaw);
  const token = newToken();
  const tokenHash = hashToken(token);
  const existing = await pool.query(
    `SELECT id, confirm_status, tracking_ended_at
     FROM driver_app_trips
     WHERE announcement_id = $1 AND phone_norm = $2`,
    [announcement.id, phone]
  );

  let tripId;
  if (existing.rows[0]) {
    tripId = existing.rows[0].id;
    await pool.query(
      `UPDATE driver_app_trips
       SET token_hash = $2,
           bill_of_lading_number = $3,
           last_app_seen_at = NOW(),
           updated_at = NOW()
       WHERE id = $1`,
      [tripId, tokenHash, bol]
    );
  } else {
    tripId = newId();
    await pool.query(
      `INSERT INTO driver_app_trips (
         id, announcement_id, bill_of_lading_number, phone_norm, token_hash, last_app_seen_at
       ) VALUES ($1, $2, $3, $4, $5, NOW())`,
      [tripId, announcement.id, bol, phone, tokenHash]
    );
  }

  let trip = await getTripById(tripId);
  trip = await adoptLatestAssignment(trip);
  const view = await loadTripView(trip.announcement_id);
  return { token, trip: publicTrip(trip), freight: view };
}

async function getTripByToken(token) {
  if (!token) return null;
  const { rows } = await pool.query(
    `SELECT * FROM driver_app_trips WHERE token_hash = $1 LIMIT 1`,
    [hashToken(token)]
  );
  return rows[0] || null;
}

async function getTripById(id) {
  const { rows } = await pool.query(`SELECT * FROM driver_app_trips WHERE id = $1`, [id]);
  return rows[0] || null;
}

async function touchTrip(tripId, extra = {}) {
  const fields = ['last_app_seen_at = NOW()', 'updated_at = NOW()'];
  const values = [tripId];
  let i = 2;
  if (extra.permissionState) {
    fields.push(`last_permission_state = $${i++}`);
    values.push(String(extra.permissionState).slice(0, 32));
  }
  if (extra.failReason !== undefined) {
    fields.push(`last_fail_reason = $${i++}`);
    values.push(extra.failReason ? String(extra.failReason).slice(0, 80) : null);
  }
  await pool.query(`UPDATE driver_app_trips SET ${fields.join(', ')} WHERE id = $1`, values);
}

function publicTrip(trip) {
  if (!trip) return null;
  return {
    id: trip.id,
    confirmStatus: trip.confirm_status,
    confirmedAt: trip.confirmed_at,
    mismatchAt: trip.mismatch_at,
    trackingStartedAt: trip.tracking_started_at,
    trackingEndedAt: trip.tracking_ended_at,
    endReason: trip.end_reason,
    pointCount: trip.point_count,
    lastLat: trip.last_lat,
    lastLng: trip.last_lng,
    lastAccuracy: trip.last_accuracy,
    lastSpeedKmh: trip.last_speed_kmh != null ? Number(trip.last_speed_kmh) : null,
    lastZoneName: trip.last_zone_name || null,
    lastZoneStatus: trip.last_zone_status || null,
    lastAt: trip.last_at,
    lastFailReason: trip.last_fail_reason || null,
    announcementId: trip.announcement_id,
    locationRequestedAt: trip.location_requested_at,
    lastPermissionState: trip.last_permission_state,
    locationIntervalMs: LOCATION_INTERVAL_MS,
  };
}

async function confirmTrip(trip, decision) {
  if (trip.tracking_ended_at) {
    const err = new Error('این سفر تمام شده است');
    err.status = 409;
    throw err;
  }
  if (decision === 'mismatch') {
    await pool.query(
      `UPDATE driver_app_trips
       SET confirm_status = 'mismatch',
           mismatch_at = NOW(),
           last_app_seen_at = NOW(),
           updated_at = NOW()
       WHERE id = $1`,
      [trip.id]
    );
  } else {
    await pool.query(
      `UPDATE driver_app_trips
       SET confirm_status = 'confirmed',
           confirmed_at = COALESCE(confirmed_at, NOW()),
           tracking_started_at = COALESCE(tracking_started_at, NOW()),
           last_app_seen_at = NOW(),
           updated_at = NOW()
       WHERE id = $1`,
      [trip.id]
    );
  }
  return publicTrip(await getTripById(trip.id));
}

function normalizeSpeedKmh(speed) {
  const n = Number(speed);
  if (!Number.isFinite(n) || n < 0 || n > 250) return null;
  return Math.round(n * 10) / 10;
}

async function approvedMissionDays(announcementId) {
  const dest = await pool.query(
    `SELECT city FROM freight_destinations WHERE freight_announcement_id = $1`,
    [announcementId]
  );
  const cities = dest.rows.map((r) => String(r.city || '').trim()).filter(Boolean);
  if (!cities.length) return null;
  const routes = await pool.query(
    `
    SELECT city, approved_allowance, expected_days
    FROM dispatch_routes
    WHERE is_active IS NOT FALSE
    `
  );
  let best = null;
  for (const city of cities) {
    const key = city.replace(/\s+/g, '').toLowerCase();
    for (const route of routes.rows) {
      const routeKey = String(route.city || '').replace(/\s+/g, '').toLowerCase();
      if (!routeKey || (routeKey !== key && !key.includes(routeKey) && !routeKey.includes(key))) continue;
      const raw = route.approved_allowance != null && route.approved_allowance !== ''
        ? route.approved_allowance
        : route.expected_days;
      const days = Number(String(raw || '').replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
      if (!Number.isFinite(days) || days <= 0) continue;
      if (!best || days > best) best = days;
    }
  }
  return best;
}

async function trackingCapAt(trip) {
  const start = trip.tracking_started_at || trip.confirmed_at;
  if (!start) return null;
  const days = await approvedMissionDays(trip.announcement_id);
  if (!days) return null;
  return new Date(new Date(start).getTime() + (days / 2) * 24 * 60 * 60 * 1000);
}

function manualRefreshOpen(trip) {
  if (!trip.location_requested_at) return false;
  return Date.now() - new Date(trip.location_requested_at).getTime() < 3 * 60 * 1000;
}

async function latestPersonalAnnouncement(phone) {
  const { rows } = await pool.query(
    `
    SELECT fa.id,
           COALESCE(fa.assignment_finalized_at, fa.updated_at, fa.created_at) AS assigned_at
    FROM freight_announcements fa
    LEFT JOIN drivers d ON fa.assigned_driver_id = d.id
    LEFT JOIN personal_drivers pd ON fa.assigned_driver_id = pd.id
    WHERE fa.status NOT IN ('Cancelled', 'Reannounced')
      AND (
        pd.id IS NOT NULL
        OR COALESCE(fa.assignment_type, '') ILIKE '%person%'
        OR COALESCE(fa.assignment_type, '') ILIKE '%شخص%'
      )
      AND (
        right(regexp_replace(COALESCE(d.mobile, ''), '\\D', '', 'g'), 10) = right($1, 10)
        OR right(regexp_replace(COALESCE(pd.mobile, ''), '\\D', '', 'g'), 10) = right($1, 10)
        OR right(regexp_replace(COALESCE(fa.helper_driver_contact, ''), '\\D', '', 'g'), 10) = right($1, 10)
      )
    ORDER BY COALESCE(fa.assignment_finalized_at, fa.updated_at, fa.created_at) DESC
    LIMIT 1
    `,
    [phone]
  );
  return rows[0] || null;
}

async function adoptLatestAssignment(trip) {
  if (!trip || !trip.phone_norm) return trip;
  const latest = await latestPersonalAnnouncement(trip.phone_norm);
  if (!latest || String(latest.id) === String(trip.announcement_id)) return trip;
  const existing = await pool.query(
    `SELECT id, tracking_ended_at FROM driver_app_trips WHERE announcement_id = $1 AND phone_norm = $2`,
    [latest.id, trip.phone_norm]
  );
  if (existing.rows[0]?.tracking_ended_at) return trip;
  if (!trip.tracking_ended_at) {
    await endTrip(trip.id, 'replaced');
  }
  await pool.query(`UPDATE driver_app_trips SET token_hash = $2 WHERE id = $1`, [
    trip.id,
    `ended-${trip.id}`,
  ]);
  let nextId = existing.rows[0]?.id;
  if (!nextId) {
    nextId = newId();
    await pool.query(
      `INSERT INTO driver_app_trips (
         id, announcement_id, bill_of_lading_number, phone_norm, token_hash,
         confirm_status, last_app_seen_at
       ) VALUES ($1, $2, $3, $4, $5, 'pending', NOW())`,
      [nextId, latest.id, trip.bill_of_lading_number, trip.phone_norm, trip.token_hash]
    );
  } else {
    await pool.query(
      `UPDATE driver_app_trips
       SET token_hash = $2,
           last_app_seen_at = NOW(),
           updated_at = NOW()
       WHERE id = $1`,
      [nextId, trip.token_hash]
    );
  }
  return getTripById(nextId);
}

function haversineMeters(aLat, aLng, bLat, bLng) {
  const toRad = (n) => (Number(n) * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

async function assertDriverDoneAllowed(trip) {
  if (!trip || trip.confirm_status !== 'confirmed') {
    const err = new Error('ابتدا اطلاعات را تأیید کنید');
    err.status = 409;
    throw err;
  }
  const { rows } = await pool.query(
    `SELECT lat, lng FROM driver_app_points WHERE trip_id = $1 ORDER BY recorded_at ASC`,
    [trip.id]
  );
  if (rows.length < 2) {
    const err = new Error('تا وقتی حرکت بار ثبت نشده، تحویل ثبت نمی‌شود');
    err.status = 409;
    throw err;
  }
  const first = rows[0];
  const moved = rows.some((p) => haversineMeters(first.lat, first.lng, p.lat, p.lng) >= 300);
  if (!moved) {
    const err = new Error('تا وقتی حرکت بار ثبت نشده، تحویل ثبت نمی‌شود');
    err.status = 409;
    throw err;
  }
}

async function savePoint(trip, { lat, lng, accuracy, speed, permissionState }) {
  if (trip.confirm_status !== 'confirmed') {
    const err = new Error('ابتدا اطلاعات را تأیید کنید');
    err.status = 409;
    throw err;
  }
  if (trip.tracking_ended_at) {
    const err = new Error('این سفر تمام شده است');
    err.status = 409;
    throw err;
  }
  const capAt = await trackingCapAt(trip);
  if (capAt && Date.now() > capAt.getTime() && !manualRefreshOpen(trip)) {
    await endTrip(trip.id, 'cap');
    const capped = publicTrip(await getTripById(trip.id));
    capped.trackingCapped = true;
    capped.capAt = capAt.toISOString();
    return capped;
  }
  const latN = Number(lat);
  const lngN = Number(lng);
  if (!Number.isFinite(latN) || !Number.isFinite(lngN) || Math.abs(latN) > 90 || Math.abs(lngN) > 180) {
    const err = new Error('موقعیت نامعتبر است');
    err.status = 400;
    throw err;
  }
  const acc = Number.isFinite(Number(accuracy)) ? Number(accuracy) : null;
  const speedKmh = normalizeSpeedKmh(speed);
  let zoneName = null;
  let zoneStatus = null;
  try {
    const zone = await resolveZone(latN, lngN);
    zoneName = zone.zoneName;
    zoneStatus = zone.zoneStatus;
  } catch (_) {
    zoneStatus = 'unavailable';
  }
  await pool.query(
    `INSERT INTO driver_app_points (trip_id, lat, lng, accuracy, speed_kmh, zone_name, zone_status)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [trip.id, latN, lngN, acc, speedKmh, zoneStatus === 'inside' ? zoneName : null, zoneStatus]
  );
  await pool.query(
    `UPDATE driver_app_trips
     SET last_lat = $2,
         last_lng = $3,
         last_accuracy = $4,
         last_speed_kmh = $5,
         last_zone_name = $6,
         last_zone_status = $7,
         last_at = NOW(),
         point_count = point_count + 1,
         last_app_seen_at = NOW(),
         last_permission_state = COALESCE($8, last_permission_state),
         last_fail_reason = NULL,
         updated_at = NOW()
     WHERE id = $1`,
    [trip.id, latN, lngN, acc, speedKmh, zoneName, zoneStatus, permissionState || 'granted']
  );
  return publicTrip(await getTripById(trip.id));
}

async function endTrip(tripId, reason) {
  const trip = await getTripById(tripId);
  if (!trip) return null;
  if (trip.tracking_ended_at) return publicTrip(trip);
  if (reason === 'driver_done') {
    await assertDriverDoneAllowed(trip);
  }

  const countRes = await pool.query(
    `SELECT COUNT(*)::int AS n FROM driver_app_points WHERE trip_id = $1`,
    [tripId]
  );
  const pointCount = Math.max(Number(trip.point_count) || 0, countRes.rows[0]?.n || 0);

  await pool.query(
    `UPDATE driver_app_trips
     SET tracking_ended_at = NOW(),
         end_reason = $2,
         point_count = $3,
         last_app_seen_at = NOW(),
         updated_at = NOW()
     WHERE id = $1`,
    [tripId, String(reason || 'ended').slice(0, 64), pointCount]
  );
  return publicTrip(await getTripById(tripId));
}

async function closeCancelledTrips() {
  const { rows } = await pool.query(
    `
    SELECT t.id
    FROM driver_app_trips t
    JOIN freight_announcements fa ON fa.id = t.announcement_id
    WHERE t.tracking_ended_at IS NULL
      AND fa.status IN ('Cancelled', 'Reannounced')
    `
  );
  for (const row of rows) {
    await endTrip(row.id, 'cancelled');
  }
  return rows.length;
}

async function requestFreshLocation(tripId) {
  const trip = await getTripById(tripId);
  if (!trip) {
    const err = new Error('سفر پیدا نشد');
    err.status = 404;
    throw err;
  }
  if (trip.confirm_status !== 'confirmed' || trip.tracking_ended_at) {
    const err = new Error('ردیابی این ردیف فعال نیست');
    err.status = 409;
    throw err;
  }
  await pool.query(
    `UPDATE driver_app_trips
     SET location_requested_at = NOW(), updated_at = NOW()
     WHERE id = $1`,
    [tripId]
  );
  return getTripById(tripId);
}

async function refreshResult(tripId, requestedAt) {
  const trip = await getTripById(tripId);
  if (!trip) {
    const err = new Error('سفر پیدا نشد');
    err.status = 404;
    throw err;
  }
  const reqMs = requestedAt ? new Date(requestedAt).getTime() : 0;
  const lastMs = trip.last_at ? new Date(trip.last_at).getTime() : 0;
  const fresh = Boolean(reqMs && lastMs && lastMs >= reqMs);
  return {
    fresh,
    reason: fresh ? null : shortFailReason(trip),
    trip: await dashboardTrip(trip),
  };
}

async function dashboardTrip(trip) {
  const view = await loadTripView(trip.announcement_id);
  let zoneName = trip.last_zone_name || null;
  let zoneStatus = trip.last_zone_status || null;
  let zoneNames = zoneName ? [zoneName] : [];
  if (trip.last_lat != null && trip.last_lng != null) {
    try {
      const zone = await resolveZone(trip.last_lat, trip.last_lng);
      zoneName = zone.zoneName;
      zoneStatus = zone.zoneStatus;
      zoneNames = zone.zoneNames || [];
    } catch (_) {
      if (!zoneStatus) zoneStatus = 'unavailable';
    }
  }
  return {
    ...publicTrip(trip),
    lastZoneName: zoneName,
    lastZoneStatus: zoneStatus,
    lastZoneNames: zoneNames,
    billOfLadingNumber: trip.bill_of_lading_number,
    phoneNorm: trip.phone_norm,
    lastAppSeenAt: trip.last_app_seen_at,
    lastFailReason: trip.last_fail_reason,
    freight: view,
    zoneVisits: await zoneVisitsForTrip(trip.id),
  };
}

function durationFa(ms) {
  const minutes = Math.max(0, Math.round(Number(ms) / 60000));
  if (minutes < 60) return `${minutes} دقیقه`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} ساعت و ${rest} دقیقه` : `${hours} ساعت`;
}

async function zoneVisitsForTrip(tripId) {
  const { rows } = await pool.query(
    `SELECT lat, lng, zone_name, zone_status, recorded_at
     FROM driver_app_points
     WHERE trip_id = $1
     ORDER BY recorded_at ASC
     LIMIT 400`,
    [tripId]
  );
  const visits = [];
  let current = null;
  for (const row of rows) {
    let status = row.zone_status;
    let name = row.zone_name;
    if (!status) {
      try {
        const zone = await resolveZone(row.lat, row.lng);
        status = zone.zoneStatus;
        name = zone.zoneStatus === 'inside' ? zone.zoneName : null;
      } catch (_) {
        status = 'unavailable';
        name = null;
      }
    }
    const at = row.recorded_at;
    if (status === 'inside' && name) {
      if (current && current.zone === name) {
        current.leftAt = at;
        current.inside = true;
      } else {
        if (current) {
          current.inside = false;
          visits.push(current);
        }
        current = { zone: name, enteredAt: at, leftAt: at, inside: true };
      }
    } else if (current) {
      current.leftAt = at;
      current.inside = false;
      visits.push(current);
      current = null;
    }
  }
  if (current) visits.push(current);
  return visits.map((visit) => ({
    zone: visit.zone,
    enteredAt: visit.enteredAt,
    leftAt: visit.leftAt,
    inside: visit.inside,
    durationFa: durationFa(new Date(visit.leftAt).getTime() - new Date(visit.enteredAt).getTime()),
  }));
}

async function listDriverHistory(trip) {
  const phone = String(trip.phone_norm || '');
  if (phone.length < 10) return { months: 6, totalFreight: 0, rows: [] };
  const { rows } = await pool.query(
    `
    SELECT
      fa.id,
      fa.bill_of_lading_number,
      fa.announcement_code,
      fa.line_type,
      fa.origin_city,
      fa.cargo_value,
      fa.total_freight_cost,
      fa.loading_date,
      fa.loading_started_at,
      fa.loading_ended_at,
      fa.status,
      fa.vehicle_plate,
      fa.assignment_finalized_at,
      COALESCE(fa.assignment_finalized_at, fa.updated_at, fa.created_at) AS trip_at,
      COALESCE(NULLIF(TRIM(fa.assigned_driver_name), ''), NULLIF(TRIM(d.name), ''), NULLIF(TRIM(pd.name), '')) AS driver_name,
      COALESCE(d.mobile, pd.mobile, fa.helper_driver_contact) AS driver_mobile,
      app.confirm_status AS app_confirm_status
    FROM freight_announcements fa
    LEFT JOIN drivers d ON fa.assigned_driver_id = d.id
    LEFT JOIN personal_drivers pd ON fa.assigned_driver_id = pd.id
    LEFT JOIN LATERAL (
      SELECT t.confirm_status
      FROM driver_app_trips t
      WHERE t.announcement_id = fa.id
        AND right(t.phone_norm, 10) = right($1, 10)
      ORDER BY t.updated_at DESC NULLS LAST
      LIMIT 1
    ) app ON true
    WHERE fa.status NOT IN ('Cancelled', 'Reannounced')
      AND (
        pd.id IS NOT NULL
        OR COALESCE(fa.assignment_type, '') ILIKE '%person%'
        OR COALESCE(fa.assignment_type, '') ILIKE '%شخص%'
      )
      AND COALESCE(fa.assignment_finalized_at, fa.updated_at, fa.created_at) >= NOW() - INTERVAL '6 months'
      AND (
        right(regexp_replace(COALESCE(d.mobile, ''), '\\D', '', 'g'), 10) = right($1, 10)
        OR right(regexp_replace(COALESCE(pd.mobile, ''), '\\D', '', 'g'), 10) = right($1, 10)
        OR right(regexp_replace(COALESCE(fa.helper_driver_contact, ''), '\\D', '', 'g'), 10) = right($1, 10)
      )
    ORDER BY COALESCE(fa.assignment_finalized_at, fa.updated_at, fa.created_at) DESC
    LIMIT 200
    `,
    [phone]
  );
  const ids = rows.map((r) => r.id);
  const destById = {};
  if (ids.length) {
    const dest = await pool.query(
      `
      SELECT freight_announcement_id, city, unload_time, delivery_date
      FROM freight_destinations
      WHERE freight_announcement_id = ANY($1::varchar[])
      ORDER BY created_at ASC
      `,
      [ids]
    );
    for (const d of dest.rows) {
      if (!destById[d.freight_announcement_id]) destById[d.freight_announcement_id] = [];
      destById[d.freight_announcement_id].push({
        city: d.city || null,
        unloadTime: d.unload_time || null,
        deliveryDate: d.delivery_date || null,
      });
    }
  }
  let total = 0;
  const out = rows.map((r) => {
    const cost = r.total_freight_cost != null ? Number(r.total_freight_cost) : null;
    const appStatus = r.app_confirm_status || null;
    const fileRegistered = !appStatus || appStatus === 'confirmed';
    if (fileRegistered && Number.isFinite(cost)) total += cost;
    const dests = destById[r.id] || [];
    return {
      id: r.id,
      billOfLadingNumber: r.bill_of_lading_number || r.announcement_code || null,
      lineType: r.line_type || null,
      originCity: r.origin_city || null,
      destinations: dests.map((d) => d.city).filter(Boolean),
      destinationDetails: dests,
      cargoValue: r.cargo_value != null ? Number(r.cargo_value) : null,
      freightCost: Number.isFinite(cost) ? cost : null,
      fileRegistered,
      confirmStatus: appStatus,
      loadingDate: r.loading_date || null,
      loadingStartedAt: r.loading_started_at || null,
      loadingEndedAt: r.loading_ended_at || null,
      assignedAt: r.assignment_finalized_at || r.trip_at || null,
      tripAt: r.trip_at || null,
      driverName: r.driver_name || null,
      driverMobile: r.driver_mobile || null,
      vehiclePlate: r.vehicle_plate || null,
      status: r.status || null,
    };
  });
  return { months: 6, totalFreight: total, rows: out };
}

async function recordInstall(deviceId, versionCode) {
  const id = String(deviceId || '')
    .trim()
    .slice(0, 80);
  if (!/^[A-Za-z0-9._:-]{8,80}$/.test(id)) {
    const err = new Error('شناسه نصب نامعتبر است');
    err.status = 400;
    throw err;
  }
  const ver = Number(versionCode);
  await pool.query(
    `
    INSERT INTO driver_app_installs (device_id, version_code, first_seen_at, last_seen_at)
    VALUES ($1, $2, NOW(), NOW())
    ON CONFLICT (device_id) DO UPDATE
      SET version_code = COALESCE(EXCLUDED.version_code, driver_app_installs.version_code),
          last_seen_at = NOW()
    `,
    [id, Number.isFinite(ver) ? ver : null]
  );
  return { ok: true };
}

async function installStats() {
  const installs = await pool.query(`SELECT COUNT(*)::int AS n FROM driver_app_installs`);
  const phones = await pool.query(`SELECT COUNT(DISTINCT phone_norm)::int AS n FROM driver_app_trips`);
  const installCount = installs.rows[0]?.n || 0;
  const driverCount = phones.rows[0]?.n || 0;
  return {
    installCount: Math.max(installCount, driverCount),
    deviceCount: installCount,
    driverCount,
  };
}

async function listTracks(announcementIds) {
  const ids = (announcementIds || []).map(String).filter(Boolean).slice(0, 80);
  if (!ids.length) return [];
  const { rows } = await pool.query(
    `
    SELECT t.announcement_id, p.lat, p.lng, p.recorded_at
    FROM driver_app_points p
    JOIN driver_app_trips t ON t.id = p.trip_id
    WHERE t.announcement_id = ANY($1::varchar[])
      AND t.confirm_status = 'confirmed'
    ORDER BY t.announcement_id, p.recorded_at ASC
    `,
    [ids]
  );
  const byId = {};
  for (const row of rows) {
    if (!byId[row.announcement_id]) byId[row.announcement_id] = [];
    byId[row.announcement_id].push({
      lat: Number(row.lat),
      lng: Number(row.lng),
      at: row.recorded_at,
    });
  }
  return Object.keys(byId).map((id) => ({ announcementId: id, points: byId[id].slice(-200) }));
}

async function listDashboardTrips() {
  await closeCancelledTrips();
  try {
    await loadZones();
  } catch (_) {}
  const { rows } = await pool.query(
    `SELECT * FROM driver_app_trips
     WHERE confirm_status IN ('pending', 'confirmed', 'mismatch')
     ORDER BY COALESCE(last_at, confirmed_at, mismatch_at, created_at) DESC
     LIMIT 300`
  );
  const out = [];
  for (const trip of rows) {
    out.push(await dashboardTrip(trip));
  }
  return out;
}

module.exports = {
  LOCATION_INTERVAL_MS,
  normalizePhone,
  loginDriver,
  getTripByToken,
  getTripById,
  loadTripView,
  touchTrip,
  publicTrip,
  confirmTrip,
  savePoint,
  endTrip,
  closeCancelledTrips,
  requestFreshLocation,
  refreshResult,
  listDashboardTrips,
  dashboardTrip,
  listDriverHistory,
  adoptLatestAssignment,
  trackingCapAt,
  listTracks,
  recordInstall,
  installStats,
};
