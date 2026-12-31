const driverApp = require('../services/driverAppService');

function bearer(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  return token || String(req.headers['x-driver-app-token'] || '').trim();
}

async function requireDriverTrip(req, res, next) {
  try {
    const trip = await driverApp.getTripByToken(bearer(req));
    if (!trip) {
      return res.status(401).json({ message: 'ورود لازم است' });
    }
    req.driverTrip = trip;
    return next();
  } catch (err) {
    return res.status(500).json({ message: err?.message || 'خطا' });
  }
}

function sendErr(res, err) {
  const status = err.status || 500;
  return res.status(status).json({ message: err?.message || 'خطا' });
}

async function login(req, res) {
  try {
    const bol = req.body?.billOfLadingNumber || req.body?.bol;
    const phone = req.body?.phone || req.body?.mobile;
    const data = await driverApp.loginDriver(bol, phone);
    return res.json({ ok: true, ...data });
  } catch (err) {
    return sendErr(res, err);
  }
}

async function me(req, res) {
  try {
    const current = await driverApp.adoptLatestAssignment(req.driverTrip);
    req.driverTrip = current;
    await driverApp.touchTrip(current.id, {
      permissionState: req.query?.permission || req.body?.permissionState,
    });
    let trip = await driverApp.getTripById(current.id);
    const capAt = await driverApp.trackingCapAt(trip);
    const refreshOpen =
      trip.location_requested_at &&
      Date.now() - new Date(trip.location_requested_at).getTime() < 3 * 60 * 1000;
    if (
      trip.confirm_status === 'confirmed' &&
      !trip.tracking_ended_at &&
      capAt &&
      Date.now() > capAt.getTime() &&
      !refreshOpen
    ) {
      await driverApp.endTrip(trip.id, 'cap');
      trip = await driverApp.getTripById(trip.id);
    }
    const freight = await driverApp.loadTripView(trip.announcement_id);
    const view = driverApp.publicTrip(trip);
    view.capAt = capAt ? capAt.toISOString() : null;
    view.trackingCapped = Boolean(trip.tracking_ended_at && trip.end_reason === 'cap');
    return res.json({ ok: true, trip: view, freight });
  } catch (err) {
    return sendErr(res, err);
  }
}

async function confirm(req, res) {
  try {
    const trip = await driverApp.confirmTrip(req.driverTrip, 'confirmed');
    return res.json({ ok: true, trip });
  } catch (err) {
    return sendErr(res, err);
  }
}

async function mismatch(req, res) {
  try {
    const trip = await driverApp.confirmTrip(req.driverTrip, 'mismatch');
    return res.json({ ok: true, trip });
  } catch (err) {
    return sendErr(res, err);
  }
}

async function location(req, res) {
  try {
    const trip = await driverApp.savePoint(req.driverTrip, {
      lat: req.body?.lat,
      lng: req.body?.lng,
      accuracy: req.body?.accuracy,
      speed: req.body?.speed,
      permissionState: req.body?.permissionState || 'granted',
    });
    return res.json({ ok: true, trip });
  } catch (err) {
    return sendErr(res, err);
  }
}

async function heartbeat(req, res) {
  try {
    const current = await driverApp.adoptLatestAssignment(req.driverTrip);
    req.driverTrip = current;
    await driverApp.touchTrip(current.id, {
      permissionState: req.body?.permissionState,
      failReason: req.body?.failReason,
    });
    const trip = await driverApp.getTripById(current.id);
    return res.json({ ok: true, trip: driverApp.publicTrip(trip) });
  } catch (err) {
    return sendErr(res, err);
  }
}

async function history(req, res) {
  try {
    const data = await driverApp.listDriverHistory(req.driverTrip);
    return res.json({ ok: true, ...data });
  } catch (err) {
    return sendErr(res, err);
  }
}

async function end(req, res) {
  try {
    const trip = await driverApp.endTrip(req.driverTrip.id, 'driver_done');
    return res.json({ ok: true, trip });
  } catch (err) {
    return sendErr(res, err);
  }
}

async function install(req, res) {
  try {
    const data = await driverApp.recordInstall(req.body?.deviceId, req.body?.versionCode);
    return res.json(data);
  } catch (err) {
    return sendErr(res, err);
  }
}

async function installStats(req, res) {
  try {
    const data = await driverApp.installStats();
    return res.json({ ok: true, ...data });
  } catch (err) {
    return sendErr(res, err);
  }
}

async function tracks(req, res) {
  try {
    const ids = String(req.query.ids || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const tracks = await driverApp.listTracks(ids);
    return res.json({ ok: true, tracks });
  } catch (err) {
    return sendErr(res, err);
  }
}

async function listTrips(req, res) {
  try {
    const trips = await driverApp.listDashboardTrips();
    return res.json({ ok: true, trips });
  } catch (err) {
    return sendErr(res, err);
  }
}

async function getTrip(req, res) {
  try {
    const trip = await driverApp.getTripById(req.params.id);
    if (!trip) return res.status(404).json({ message: 'سفر پیدا نشد' });
    return res.json({ ok: true, trip: await driverApp.dashboardTrip(trip) });
  } catch (err) {
    return sendErr(res, err);
  }
}

async function refreshTrip(req, res) {
  try {
    const trip = await driverApp.requestFreshLocation(req.params.id);
    return res.json({
      ok: true,
      requestedAt: trip.location_requested_at,
      trip: await driverApp.dashboardTrip(trip),
    });
  } catch (err) {
    return sendErr(res, err);
  }
}

async function refreshStatus(req, res) {
  try {
    const result = await driverApp.refreshResult(req.params.id, req.query?.requestedAt);
    return res.json({ ok: true, ...result });
  } catch (err) {
    return sendErr(res, err);
  }
}

module.exports = {
  requireDriverTrip,
  login,
  me,
  confirm,
  mismatch,
  location,
  heartbeat,
  history,
  end,
  install,
  installStats,
  tracks,
  listTrips,
  getTrip,
  refreshTrip,
  refreshStatus,
};
