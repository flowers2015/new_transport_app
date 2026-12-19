const pool = require('../db');
const { jalaliToGregorian, formatJalali } = require('../utils/jalali');

function parseJalaliOrIsoToDate(input, endOfDay = false) {
  if (!input) return null;
  const s = String(input).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const d = new Date(
      s.includes('T') || s.includes(' ')
        ? s.replace(' ', 'T')
        : `${s}T${endOfDay ? '23:59:59' : '00:00:00'}`
    );
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const m = s.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if (!m) return null;
  const [gy, gm, gd] = jalaliToGregorian(Number(m[1]), Number(m[2]), Number(m[3]));
  const d = new Date(gy, gm - 1, gd, endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0);
  return Number.isNaN(d.getTime()) ? null : d;
}

function toNum(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function normalizeJson(value, fallback = null) {
  if (value == null) return fallback;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function toTehranDisplay(dt) {
  if (!dt) return null;
  const d = dt instanceof Date ? dt : new Date(dt);
  if (Number.isNaN(d.getTime())) return null;
  try {
    return {
      jalali: formatJalali(d),
      time: d.toLocaleTimeString('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
        timeZone: 'Asia/Tehran',
      }),
      iso: d.toISOString(),
    };
  } catch {
    return { jalali: null, time: null, iso: d.toISOString() };
  }
}

function mapTourRow(row) {
  const unload = normalizeJson(row.unload_stations_json, []) || [];
  const destCities = row.dest_cities || '';
  const overspeedDetail = normalizeJson(row.overspeed_details_json, []) || [];
  const overspeedRule = toNum(row.overspeed_rule_count);
  const overspeedEvents = toNum(row.overspeed_count_events);
  const overspeedCount =
    overspeedRule != null && overspeedRule > 0
      ? overspeedRule
      : overspeedEvents != null
        ? overspeedEvents
        : overspeedDetail.length || 0;

  return {
    tourId: row.id,
    vehicleCode: row.vehicle_code,
    imei: row.imei,
    startHub: row.start_hub,
    endHub: row.end_hub,
    tourStart: row.tour_start,
    tourEnd: row.tour_end,
    startDisplay: toTehranDisplay(row.tour_start),
    endDisplay: toTehranDisplay(row.tour_end),
    mileageCan: toNum(row.mileage_can),
    mileageGps: toNum(row.mileage_gps),
    mileageGpsTrack: toNum(row.mileage_gps_track),
    odoStartCan: toNum(row.odo_start_can),
    odoEndCan: toNum(row.odo_end_can),
    odoStartGps: toNum(row.odo_start_gps),
    odoEndGps: toNum(row.odo_end_gps),
    mileageGo: toNum(row.mileage_go),
    mileageBack: toNum(row.mileage_back),
    drivingHours: toNum(row.driving_hours),
    /** مدت کل تور از ingest (زمان پایان − شروع) — نه ساعت رانندگی دقیق */
    hoursTotal: toNum(row.hours_total),
    drivingHoursDisplay: toNum(row.driving_hours) ?? toNum(row.hours_total),
    drivingHoursKind: toNum(row.driving_hours) != null ? 'messages' : toNum(row.hours_total) != null ? 'tour_duration' : null,
    drivingPercent: toNum(row.driving_percent),
    stopInsideH: toNum(row.stop_inside_h),
    stopOutsideH: toNum(row.stop_outside_h),
    stopLegalH: toNum(row.stop_legal_h),
    detailReady: Boolean(row.detail_id),
    detailComputedAt: row.detail_computed_at || null,
    maxSpeed: toNum(row.detail_max_speed) ?? 0,
    overspeedRuleCount: overspeedRule,
    overspeedEventCount: overspeedEvents,
    overspeedCount,
    overspeedSource:
      overspeedRule != null && overspeedRule > 0
        ? 'rule_105_60s'
        : overspeedEvents != null && overspeedEvents > 0
          ? 'king_events'
          : overspeedDetail.length
            ? 'rule_105_60s'
            : null,
    fuelLPer100Km: toNum(row.fuel_l_per_100km),
    fuelUsedTotal: toNum(row.fuel_used_total),
    unloadCount: Array.isArray(unload) ? unload.length : 0,
    unloadLabels: Array.isArray(unload)
      ? unload
          .map((u) => u?.zone)
          .filter(Boolean)
          .join(' · ')
      : '',
    snapshotId: row.snapshot_id || null,
    announcementId: row.announcement_id || null,
    announcementCode: row.announcement_code || null,
    selectedSource: row.selected_source || null,
    selectedMileage: toNum(row.selected_mileage),
    destinationCities: destCities,
    lineType: row.line_type || null,
    driverName: row.driver_name || null,
    hasFinanceLink: Boolean(row.snapshot_id),
  };
}

async function listTours(req, res) {
  try {
    const fromDt = parseJalaliOrIsoToDate(req.query.from, false);
    const toDt = parseJalaliOrIsoToDate(req.query.to, true);
    if (!fromDt || !toDt) {
      return res.status(400).json({
        message: 'بازه الزامی است (from و to شمسی YYYY/MM/DD یا ISO).',
      });
    }
    if (toDt < fromDt) {
      return res.status(400).json({ message: 'تاریخ پایان قبل از شروع است.' });
    }

    const vehicleCode = String(req.query.vehicleCode || '').trim();
    const destination = String(req.query.destination || '').trim();
    const linkedOnly = ['1', 'true', 'yes'].includes(String(req.query.linkedOnly || '').toLowerCase());
    const limit = Math.min(Math.max(Number(req.query.limit) || 500, 1), 2000);

    const params = [fromDt.toISOString(), toDt.toISOString()];
    let p = 3;
    let extra = '';
    if (vehicleCode) {
      extra += ` AND TRIM(t.vehicle_code::text) = $${p}`;
      params.push(vehicleCode);
      p += 1;
    }
    if (destination) {
      extra += ` AND (
        COALESCE(dest.dest_cities, '') ILIKE $${p}
        OR COALESCE(t.unload_stations_json::text, '') ILIKE $${p}
        OR COALESCE(t.start_hub, '') ILIKE $${p}
        OR COALESCE(t.end_hub, '') ILIKE $${p}
      )`;
      params.push(`%${destination}%`);
      p += 1;
    }
    if (linkedOnly) {
      extra += ' AND snap.id IS NOT NULL';
    }
    params.push(limit);

    const { rows } = await pool.query(
      `
      SELECT
        t.*,
        d.id AS detail_id,
        d.driving_hours,
        d.driving_percent,
        d.stop_inside_h,
        d.stop_outside_h,
        d.stop_legal_h,
        d.overspeed_rule_count,
        d.max_speed AS detail_max_speed,
        d.fuel_l_per_100km,
        d.computed_at AS detail_computed_at,
        d.overspeed_details_json,
        snap.id AS snapshot_id,
        snap.announcement_id,
        snap.selected_source,
        snap.selected_mileage,
        snap.driver_calculation_id,
        fa.announcement_code,
        fa.line_type,
        dest.dest_cities,
        dr.name AS driver_name
      FROM gps_tours t
      LEFT JOIN gps_tour_details d ON d.tour_id = t.id
      LEFT JOIN LATERAL (
        SELECT gs.*
        FROM gps_tour_snapshots gs
        WHERE gs.gps_tour_id = t.id
        ORDER BY gs.created_at DESC NULLS LAST
        LIMIT 1
      ) snap ON TRUE
      LEFT JOIN freight_announcements fa ON fa.id::text = snap.announcement_id::text
      LEFT JOIN LATERAL (
        SELECT string_agg(DISTINCT TRIM(fd.city), ' · ' ORDER BY TRIM(fd.city)) AS dest_cities
        FROM freight_destinations fd
        WHERE snap.announcement_id IS NOT NULL
          AND fd.freight_announcement_id::text = snap.announcement_id::text
      ) dest ON TRUE
      LEFT JOIN driver_calculations dc ON dc.id::text = snap.driver_calculation_id::text
      LEFT JOIN LATERAL (
        SELECT dc2.driver_id
        FROM driver_calculations dc2
        WHERE snap.announcement_id IS NOT NULL
          AND dc2.announcement_id::text = snap.announcement_id::text
        ORDER BY dc2.updated_at DESC NULLS LAST
        LIMIT 1
      ) dc_ann ON TRUE
      LEFT JOIN drivers dr ON dr.id::text = COALESCE(dc.driver_id, dc_ann.driver_id)::text
      WHERE t.tour_start >= $1::timestamptz
        AND t.tour_start <= $2::timestamptz
        ${extra}
      ORDER BY t.tour_start DESC
      LIMIT $${p}
      `,
      params
    );

    const items = rows.map(mapTourRow);
    const withDetail = items.filter((x) => x.detailReady).length;
    const withCan = items.filter((x) => x.mileageCan != null).length;
    const withSnapshot = items.filter((x) => x.hasFinanceLink).length;

    const drivingBuckets = {};
    for (const it of items) {
      const h = it.drivingHours;
      if (h == null || !Number.isFinite(h)) continue;
      const lo = Math.floor(h / 2) * 2;
      const key = `${lo}-${lo + 2}`;
      drivingBuckets[key] = (drivingBuckets[key] || 0) + 1;
    }

    return res.json({
      from: fromDt.toISOString(),
      to: toDt.toISOString(),
      count: items.length,
      summary: {
        withDetail,
        withCan,
        withFinanceSnapshot: withSnapshot,
        drivingHoursBuckets: drivingBuckets,
      },
      overspeedDefinitionFa:
        'سرعت غیرمجاز (قاعده تحلیل): سرعت نقاط GPS بیش از ۱۰۵ km/h به‌مدت حداقل ۶۰ ثانیه پیاپی؛ جزئیات در overspeed_details. شمارندهٔ رویداد King در صورت نبود جزئیات.',
      items,
    });
  } catch (err) {
    console.error('❌ [gps-tour-analytics] list', err);
    return res.status(500).json({ message: err?.message || 'خطا در خواندن تورها' });
  }
}

async function getTourById(req, res) {
  try {
    const tourId = String(req.params.id || '').trim();
    if (!tourId) return res.status(400).json({ message: 'شناسه تور الزامی است.' });

    const { rows } = await pool.query(
      `
      SELECT
        t.*,
        d.id AS detail_id,
        d.driving_hours,
        d.driving_percent,
        d.total_duration_hours,
        d.stop_inside_h,
        d.stop_outside_h,
        d.stop_legal_h,
        d.overspeed_rule_count,
        d.max_speed AS detail_max_speed,
        d.fuel_l_per_100km,
        d.computed_at AS detail_computed_at,
        d.sample_points_json,
        d.stop_breakdown_json,
        d.overspeed_details_json,
        d.fuel_events_json,
        snap.id AS snapshot_id,
        snap.announcement_id,
        snap.selected_source,
        snap.selected_mileage,
        snap.payload AS snapshot_payload,
        snap.created_at AS snapshot_created_at,
        fa.announcement_code,
        fa.line_type,
        dest.dest_cities,
        dr.name AS driver_name
      FROM gps_tours t
      LEFT JOIN gps_tour_details d ON d.tour_id = t.id
      LEFT JOIN LATERAL (
        SELECT gs.*
        FROM gps_tour_snapshots gs
        WHERE gs.gps_tour_id = t.id
        ORDER BY gs.created_at DESC NULLS LAST
        LIMIT 1
      ) snap ON TRUE
      LEFT JOIN freight_announcements fa ON fa.id::text = snap.announcement_id::text
      LEFT JOIN LATERAL (
        SELECT string_agg(DISTINCT TRIM(fd.city), ' · ' ORDER BY TRIM(fd.city)) AS dest_cities
        FROM freight_destinations fd
        WHERE snap.announcement_id IS NOT NULL
          AND fd.freight_announcement_id::text = snap.announcement_id::text
      ) dest ON TRUE
      LEFT JOIN driver_calculations dc ON dc.id::text = snap.driver_calculation_id::text
      LEFT JOIN LATERAL (
        SELECT dc2.driver_id
        FROM driver_calculations dc2
        WHERE snap.announcement_id IS NOT NULL
          AND dc2.announcement_id::text = snap.announcement_id::text
        ORDER BY dc2.updated_at DESC NULLS LAST
        LIMIT 1
      ) dc_ann ON TRUE
      LEFT JOIN drivers dr ON dr.id::text = COALESCE(dc.driver_id, dc_ann.driver_id)::text
      WHERE t.id = $1
      LIMIT 1
      `,
      [tourId]
    );
    if (!rows[0]) return res.status(404).json({ message: 'تور یافت نشد.' });

    const row = rows[0];
    const base = mapTourRow(row);
    const overspeedDetails = normalizeJson(row.overspeed_details_json, []) || [];
    const decoratedOverspeed = overspeedDetails.map((e) => ({
      ...e,
      startDisplay: toTehranDisplay(e.startTime),
      endDisplay: toTehranDisplay(e.endTime),
      durationMin: e.durationSec != null ? Math.round((Number(e.durationSec) / 60) * 10) / 10 : null,
    }));

    return res.json({
      ...base,
      totalDurationHours: toNum(row.total_duration_hours),
      unloadStations: normalizeJson(row.unload_stations_json, []),
      zoneMarkers: normalizeJson(row.zone_markers_json, []),
      rawFlags: normalizeJson(row.raw_flags, {}),
      stopBreakdown: normalizeJson(row.stop_breakdown_json, {}),
      samplePoints: normalizeJson(row.sample_points_json, []),
      fuelEvents: normalizeJson(row.fuel_events_json, []),
      overspeedDetails: decoratedOverspeed,
      snapshotPayload: normalizeJson(row.snapshot_payload, null),
      snapshotCreatedAt: row.snapshot_created_at,
      overspeedNoteFa:
        'موقعیت دقیق هر تخلف در JSON جزئیات نیست (فقط زمان شروع/پایان و بیشینه سرعت همان بازه). برای «کجا بوده» از sample_points یا zone_markers همان تور کمک بگیرید.',
    });
  } catch (err) {
    console.error('❌ [gps-tour-analytics] get', err);
    return res.status(500).json({ message: err?.message || 'خطا در خواندن تور' });
  }
}

module.exports = { listTours, getTourById };