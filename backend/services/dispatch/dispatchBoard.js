/**
 * وقتی خودرو/راننده شرکتی به اعلام بار جدید تخصیص می‌شود،
 * ردیف قبلی همان خودرو یا راننده در تابلو اعلام بار باطل می‌شود.
 *
 * شناسه خودرو/راننده در این پروژه VARCHAR است (مثلاً vehicle_code به‌عنوان id) — از cast به uuid استفاده نکنید.
 */
async function clearPriorBoardAssignments(client, { vehicleId, driverId, excludeFreightAnnouncementId }) {
  if (!excludeFreightAnnouncementId || (!vehicleId && !driverId)) {
    return { rowCount: 0 };
  }

  const vehicleKey = vehicleId != null && String(vehicleId).trim() !== '' ? String(vehicleId) : null;
  const driverKey = driverId != null && String(driverId).trim() !== '' ? String(driverId) : null;

  const result = await client.query(
    `UPDATE dispatch_assignments da
     SET is_cancelled = TRUE
     FROM freight_announcements fa
     WHERE da.freight_announcement_id = fa.id
       AND da.freight_announcement_id::text <> $1::text
       AND fa.status NOT IN ('Cancelled')
       AND (da.is_cancelled IS NULL OR da.is_cancelled = FALSE)
       AND (
         ($2::text IS NOT NULL AND da.vehicle_id::text = $2::text)
         OR ($3::text IS NOT NULL AND da.driver_id::text = $3::text)
       )`,
    [excludeFreightAnnouncementId, vehicleKey, driverKey]
  );

  if (result.rowCount > 0) {
    console.log(
      `✅ [clearPriorBoardAssignments] Cancelled ${result.rowCount} prior board row(s) for vehicle=${vehicleKey || '—'} driver=${driverKey || '—'} before freight ${excludeFreightAnnouncementId}`
    );
  }

  return result;
}

const BOARD_ASSIGNMENTS_SQL = `
  SELECT
     da.id,
     da.freight_announcement_id,
     da.stage,
     da.created_at,
     da.assignment_finalized_at,
     da.vehicle_id,
     da.driver_id,
     da.route_id,
     fa.announcement_code,
     fa.line_type,
     fa.vehicle_type,
     fa.origin_city,
     fd.city AS destination_city,
     fd.representative_name,
     dr.province,
     dr.route_category,
     dr.round_trip_km,
     dr.expected_days,
     d.name AS driver_name,
     d.mobile AS driver_mobile,
     d.employee_id,
     v.model AS vehicle_model,
     v.vehicle_code,
     COALESCE(da.vehicle_category, v.vehicle_category) AS vehicle_category,
     CASE WHEN EXISTS (
       SELECT 1 FROM dispatch_queue_entries dqe
       WHERE dqe.driver_id = da.driver_id
     ) THEN TRUE ELSE FALSE END AS driver_in_queue,
     CASE WHEN EXISTS (
       SELECT 1 FROM dispatch_queue_entries dqe
       WHERE dqe.vehicle_id = da.vehicle_id
     ) THEN TRUE ELSE FALSE END AS vehicle_in_queue
   FROM dispatch_assignments da
   LEFT JOIN freight_announcements fa ON fa.id = da.freight_announcement_id
   LEFT JOIN freight_destinations fd ON fd.id = da.freight_destination_id
   LEFT JOIN dispatch_routes dr ON dr.id = da.route_id
   LEFT JOIN drivers d ON d.id = da.driver_id
   LEFT JOIN vehicles v ON v.id = da.vehicle_id
   WHERE fa.status IN ('Assigned', 'InTransit', 'Finalized')
     AND fa.status NOT IN ('Cancelled')
     AND (da.is_cancelled IS NULL OR da.is_cancelled = FALSE)
     AND (da.vehicle_id IS NOT NULL AND v.id IS NOT NULL)
     AND (da.driver_id IS NOT NULL AND d.id IS NOT NULL)
   ORDER BY da.freight_announcement_id, fd.created_at ASC`;

function computeDaysSinceAssignment(assignmentDate) {
  if (!assignmentDate) return 0;
  const assignmentDateTime = new Date(assignmentDate);
  const now = new Date();
  const assignmentDateUTC = new Date(
    Date.UTC(
      assignmentDateTime.getFullYear(),
      assignmentDateTime.getMonth(),
      assignmentDateTime.getDate()
    )
  );
  const nowUTC = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  const diffTime = nowUTC.getTime() - assignmentDateUTC.getTime();
  return Math.floor(diffTime / (1000 * 60 * 60 * 24));
}

/**
 * همان منبع «تابلو اعلام بار» (GET dispatch/board): یک ردیف به ازای هر freight_announcement_id
 * که راننده/خودرو هنوز در dispatch_queue_entries نیست.
 */
async function fetchDispatchBoardEntries(dbPool) {
  const { rows: allRows } = await dbPool.query(BOARD_ASSIGNMENTS_SQL);

  const filteredRows = allRows.filter((row) => !(row.driver_in_queue || row.vehicle_in_queue));

  const announcementMap = new Map();

  for (const row of filteredRows) {
    const annId = row.freight_announcement_id;

    if (!announcementMap.has(annId)) {
      announcementMap.set(annId, {
        assignmentId: row.id,
        freightAnnouncementId: annId,
        stage: row.stage,
        createdAt: row.created_at,
        assignmentFinalizedAt: row.assignment_finalized_at,
        announcementCode: row.announcement_code,
        lineType: row.line_type,
        vehicleType: row.vehicle_type,
        originCity: row.origin_city,
        driver: {
          id: row.driver_id,
          name: row.driver_name,
          mobile: row.driver_mobile,
          employeeId: row.employee_id,
        },
        vehicle: {
          id: row.vehicle_id,
          model: row.vehicle_model,
          vehicleCode: row.vehicle_code,
          vehicleCategory: row.vehicle_category,
        },
        route: {
          id: row.route_id,
          province: row.province,
          routeCategory: row.route_category,
          roundTripKm: row.round_trip_km,
          expectedDays: row.expected_days,
        },
        destinations: [],
        lastDestinationCity: null,
      });
    }

    const entry = announcementMap.get(annId);
    if (row.destination_city) {
      entry.destinations.push(row.destination_city);
      entry.lastDestinationCity = row.destination_city;
    }

    if (
      row.round_trip_km &&
      (!entry.route.roundTripKm || Number(row.round_trip_km) > Number(entry.route.roundTripKm))
    ) {
      entry.route = {
        id: row.route_id,
        province: row.province,
        routeCategory: row.route_category,
        roundTripKm: row.round_trip_km,
        expectedDays: row.expected_days,
      };
    }
  }

  const entries = Array.from(announcementMap.values()).map((entry) => {
    const routeSummary = entry.destinations.join('-');
    const driverNameWithRoute =
      entry.destinations.length > 1
        ? `${entry.driver.name} (${routeSummary})`
        : entry.driver.name;

    return {
      ...entry,
      driver: {
        ...entry.driver,
        name: driverNameWithRoute,
      },
      routeSummary,
      daysSinceAssignment: computeDaysSinceAssignment(entry.createdAt),
    };
  });

  entries.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  return { entries, sqlRowCount: allRows.length, filteredAssignmentRows: filteredRows.length };
}

function groupBoardEntriesByCity(entries) {
  const grouped = {};
  for (const entry of entries) {
    const city = entry.lastDestinationCity || 'نامشخص';
    if (!grouped[city]) grouped[city] = [];
    grouped[city].push(entry);
  }
  for (const city in grouped) {
    grouped[city].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }
  return grouped;
}

module.exports = {
  clearPriorBoardAssignments,
  fetchDispatchBoardEntries,
  groupBoardEntriesByCity,
};