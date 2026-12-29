(function () {
  var TOKEN_KEY = 'driverAppToken';
  var INTERVAL_MS = 20 * 60 * 1000;
  var POLL_MS = 5000;
  var token = localStorage.getItem(TOKEN_KEY) || '';
  var trip = null;
  var freight = null;
  var map = null;
  var marker = null;
  var lastSentAt = 0;
  var sending = false;
  var pollTimer = null;
  var locTimer = null;

  var permCard = document.getElementById('permCard');
  var loginCard = document.getElementById('loginCard');
  var infoCard = document.getElementById('infoCard');
  var mapCard = document.getElementById('mapCard');

  function show(el, on) {
    el.classList.toggle('hidden', !on);
  }

  function nativeApp() {
    return window.CargoConfirmNative && CargoConfirmNative.isNative && CargoConfirmNative.isNative();
  }

  function nativeTracking() {
    return nativeApp() && CargoConfirmNative.startTracking && CargoConfirmNative.saveSession;
  }

  function saveNativeSession() {
    if (nativeTracking() && token) CargoConfirmNative.saveSession(token);
  }

  function openPermissionSettings() {
    if (nativeApp() && CargoConfirmNative.openSettings) CargoConfirmNative.openSettings();
  }

  function readPosition(success, failure) {
    if (nativeApp() && CargoConfirmNative.getLocation) {
      try {
        var raw = CargoConfirmNative.getLocation();
        var data = JSON.parse(raw);
        if (data && data.ok) {
          success({
            coords: {
              latitude: data.lat,
              longitude: data.lng,
              accuracy: data.accuracy,
              speed: data.speed,
            },
          });
          return;
        }
        failure({ code: data && data.code ? data.code : 2 });
      } catch (e) {
        failure({ code: 2 });
      }
      return;
    }
    if (!navigator.geolocation) {
      failure({ code: 2 });
      return;
    }
    navigator.geolocation.getCurrentPosition(success, failure, {
      enableHighAccuracy: true,
      timeout: 20000,
      maximumAge: 10000,
    });
  }

  function api(path, opts) {
    opts = opts || {};
    var headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    return fetch('/api/v1/driver-app' + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    }).then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok) {
          var err = new Error((data && data.message) || 'خطا');
          err.status = res.status;
          throw err;
        }
        return data;
      });
    });
  }

  function faTime(iso) {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleString('fa-IR');
    } catch (e) {
      return String(iso);
    }
  }

  function money(n) {
    if (n == null || n === '') return '—';
    var num = Number(n);
    if (!isFinite(num)) return String(n);
    return num.toLocaleString('fa-IR');
  }

  function row(label, value, ltr) {
    return (
      '<div class="row"><span class="k">' +
      label +
      '</span><span class="v' +
      (ltr ? '' : ' fa') +
      '">' +
      (value == null || value === '' ? '—' : value) +
      '</span></div>'
    );
  }

  function renderFreight() {
    if (!freight) return;
    var dest = (freight.destinations || [])
      .map(function (d) {
        return d.city || '';
      })
      .filter(Boolean)
      .join('، ');
    var unload = (freight.destinations || [])
      .map(function (d) {
        return d.unloadTime || d.deliveryDate || '';
      })
      .filter(Boolean)
      .join('، ');
    var loadBits = [];
    if (freight.loadingDate) loadBits.push(freight.loadingDate);
    if (freight.loadingStartedAt) loadBits.push('شروع ' + faTime(freight.loadingStartedAt));
    if (freight.loadingEndedAt) loadBits.push('پایان ' + faTime(freight.loadingEndedAt));
    if (freight.loadingEndedAt2) loadBits.push('پایان مرحله ۲ ' + faTime(freight.loadingEndedAt2));
    document.getElementById('infoRows').innerHTML =
      row('خط', freight.lineType) +
      row('مبدأ بارگیری', freight.originCity) +
      row('مقصد', dest) +
      row('ارزش بار', money(freight.cargoValue), true) +
      row('زمان بارگیری', loadBits.join(' | ') || '—') +
      row('زمان تخلیه', unload || '—') +
      row('راننده', freight.driverName) +
      row('تماس', freight.driverMobile, true) +
      row('پلاک', freight.vehiclePlate, true) +
      row('کرایه', money(freight.freightCost), true) +
      row('بارنامه', freight.billOfLadingNumber, true);
  }

  function ensureMap(lat, lng) {
    if (!window.L) return;
    if (!map) {
      map = L.map('map').setView([lat || 32.5, lng || 53.5], lat ? 13 : 5);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap',
      }).addTo(map);
    }
    if (lat != null && lng != null) {
      if (!marker) marker = L.marker([lat, lng]).addTo(map);
      else marker.setLatLng([lat, lng]);
      map.setView([lat, lng], 14);
      setTimeout(function () {
        map.invalidateSize();
      }, 200);
    }
  }

  function permissionState() {
    if (!navigator.permissions || !navigator.permissions.query) {
      return Promise.resolve(null);
    }
    return navigator.permissions
      .query({ name: 'geolocation' })
      .then(function (p) {
        return p.state;
      })
      .catch(function () {
        return null;
      });
  }

  function heartbeat(failReason) {
    if (!token) return Promise.resolve();
    return permissionState().then(function (state) {
      return api('/heartbeat', {
        method: 'POST',
        body: { permissionState: state, failReason: failReason || null },
      }).then(function (data) {
        trip = data.trip;
        return trip;
      });
    });
  }

  function sendLocation(force) {
    if (!trip || trip.confirmStatus !== 'confirmed' || trip.trackingEndedAt) {
      return Promise.resolve();
    }
    if (sending) return Promise.resolve();
    if (!force && Date.now() - lastSentAt < INTERVAL_MS - 5000) return Promise.resolve();
    sending = true;
    return new Promise(function (resolve) {
      readPosition(
        function (pos) {
          api('/location', {
            method: 'POST',
            body: {
              lat: pos.coords.latitude,
              lng: pos.coords.longitude,
              accuracy: pos.coords.accuracy,
              speed: pos.coords.speed != null && isFinite(pos.coords.speed)
                ? (nativeApp() ? pos.coords.speed : pos.coords.speed * 3.6)
                : null,
              permissionState: 'granted',
            },
          })
            .then(function (data) {
              trip = data.trip;
              lastSentAt = Date.now();
              document.getElementById('lastAt').textContent = faTime(trip.lastAt);
              document.getElementById('mapErr').textContent = '';
              ensureMap(trip.lastLat, trip.lastLng);
            })
            .catch(function (err) {
              document.getElementById('mapErr').textContent = err.message || 'ارسال موقعیت انجام نشد';
            })
            .finally(function () {
              sending = false;
              resolve();
            });
        },
        function (geoErr) {
          var reason = 'unavailable';
          var perm = 'denied';
          if (geoErr && geoErr.code === 1) {
            reason = null;
            perm = 'denied';
            document.getElementById('mapErr').textContent = 'اجازه مکان قطع است';
            openPermissionSettings();
          } else if (geoErr && geoErr.code === 3) {
            reason = 'timeout';
            perm = 'granted';
          }
          permissionState()
            .then(function (state) {
              return api('/heartbeat', {
                method: 'POST',
                body: { permissionState: state || perm, failReason: reason },
              });
            })
            .finally(function () {
              sending = false;
              resolve();
            });
        },
      );
    });
  }

  function startTracking() {
    show(mapCard, true);
    document.getElementById('confirmBox').classList.add('hidden');
    document.getElementById('lastAt').textContent = faTime(trip && trip.lastAt);
    ensureMap(trip && trip.lastLat, trip && trip.lastLng);
    if (nativeTracking()) {
      saveNativeSession();
      CargoConfirmNative.startTracking();
    } else {
      sendLocation(true);
      if (locTimer) clearInterval(locTimer);
      locTimer = setInterval(function () {
        sendLocation(false);
      }, INTERVAL_MS);
    }
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(function () {
      api('/me')
        .then(function (data) {
          trip = data.trip;
          freight = data.freight;
          document.getElementById('lastAt').textContent = faTime(trip && trip.lastAt);
          if (trip.lastLat != null && trip.lastLng != null) ensureMap(trip.lastLat, trip.lastLng);
          if (trip.trackingEndedAt) {
            document.getElementById('infoMsg').textContent = 'سفر تمام شد.';
            show(mapCard, false);
            if (nativeTracking() && CargoConfirmNative.stopTracking) CargoConfirmNative.stopTracking();
            return;
          }
          if (nativeTracking()) return;
          var req = trip.locationRequestedAt ? new Date(trip.locationRequestedAt).getTime() : 0;
          if (req && req > lastSentAt) sendLocation(true);
        })
        .catch(function () {});
    }, POLL_MS);
  }

  function afterLogin(data) {
    token = data.token;
    localStorage.setItem(TOKEN_KEY, token);
    saveNativeSession();
    trip = data.trip;
    freight = data.freight;
    show(loginCard, false);
    show(infoCard, true);
    renderFreight();
    if (trip.confirmStatus === 'mismatch') {
      document.getElementById('confirmBox').classList.add('hidden');
      document.getElementById('infoMsg').textContent = 'مغایرت ثبت شد.';
      return;
    }
    if (trip.confirmStatus === 'confirmed') {
      document.getElementById('infoMsg').textContent = 'اطلاعات تأیید شده است.';
      if (!trip.trackingEndedAt) startTracking();
      else document.getElementById('infoMsg').textContent = 'سفر تمام شد.';
    }
  }

  document.getElementById('historyBtn').onclick = function () {
    var errEl = document.getElementById('historyErr');
    errEl.textContent = '';
    api('/history')
      .then(function (data) {
        show(document.getElementById('historyCard'), true);
        document.getElementById('historyTotal').textContent = money(data.totalFreight);
        var rows = data.rows || [];
        if (!rows.length) {
          document.getElementById('historyRows').innerHTML =
            '<div class="small">در ۶ ماه اخیر باری برای این شماره ثبت نشده است.</div>';
          return;
        }
        document.getElementById('historyRows').innerHTML = rows
          .map(function (item) {
            var dest = (item.destinations || []).filter(Boolean).join('، ');
            return (
              '<div class="hist">' +
              row('بارنامه', item.billOfLadingNumber, true) +
              row('تاریخ', item.loadingDate || faTime(item.tripAt)) +
              row('مبدأ', item.originCity) +
              row('مقصد', dest) +
              row('کرایه', money(item.freightCost), true) +
              '</div>'
            );
          })
          .join('');
      })
      .catch(function (err) {
        errEl.textContent = err.message || 'سابقه خوانده نشد';
      });
  };

  function checkAppUpdate() {
    if (!nativeApp()) return;
    var local = 1;
    if (CargoConfirmNative.getVersionCode) {
      local = Number(CargoConfirmNative.getVersionCode()) || 1;
    }
    fetch('/driver-app/version.json')
      .then(function (res) {
        return res.json();
      })
      .then(function (data) {
        var remote = Number(data && data.versionCode);
        if (remote && remote > local) {
          show(document.getElementById('updateCard'), true);
        }
      })
      .catch(function () {});
  }

  document.getElementById('settingsBtn').onclick = function () {
    openPermissionSettings();
  };

  function reportInstall() {
    if (!nativeApp()) return;
    var id = '';
    if (CargoConfirmNative.getDeviceId) {
      id = String(CargoConfirmNative.getDeviceId() || '');
    }
    if (!id) {
      id = localStorage.getItem('driverAppDeviceId') || '';
      if (!id) {
        id = 'web-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
        localStorage.setItem('driverAppDeviceId', id);
      }
    }
    var ver = 1;
    if (CargoConfirmNative.getVersionCode) {
      ver = Number(CargoConfirmNative.getVersionCode()) || 1;
    }
    fetch('/api/v1/driver-app/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: id, versionCode: ver }),
    }).catch(function () {});
  }

  if (nativeApp()) {
    show(permCard, false);
    show(loginCard, true);
    checkAppUpdate();
    reportInstall();
  }

  document.getElementById('permBtn').onclick = function () {
    var errEl = document.getElementById('permErr');
    errEl.textContent = '';
    var geo = new Promise(function (resolve, reject) {
      readPosition(
        function () {
          resolve();
        },
        function () {
          document.getElementById('settingsBtn').classList.remove('hidden');
          openPermissionSettings();
          reject(new Error('اجازه مکان قطع است'));
        }
      );
    });
    var note = Promise.resolve();
    if (window.Notification && Notification.permission === 'default') {
      note = Notification.requestPermission().catch(function () {});
    }
    Promise.all([geo, note])
      .then(function () {
        show(permCard, false);
        if (token) {
          api('/me')
            .then(function (data) {
              afterLogin({ token: token, trip: data.trip, freight: data.freight });
            })
            .catch(function () {
              localStorage.removeItem(TOKEN_KEY);
              token = '';
              show(loginCard, true);
            });
        } else {
          show(loginCard, true);
        }
      })
      .catch(function (err) {
        errEl.textContent = err.message || 'اجازه مکان قطع است';
      });
  };

  document.getElementById('loginBtn').onclick = function () {
    var errEl = document.getElementById('loginErr');
    errEl.textContent = '';
    api('/login', {
      method: 'POST',
      body: {
        billOfLadingNumber: document.getElementById('bol').value,
        phone: document.getElementById('phone').value,
      },
    })
      .then(afterLogin)
      .catch(function (err) {
        errEl.textContent = err.message || 'ورود انجام نشد';
      });
  };

  document.getElementById('confirmBtn').onclick = function () {
    document.getElementById('infoErr').textContent = '';
    api('/confirm', { method: 'POST', body: {} })
      .then(function (data) {
        trip = data.trip;
        document.getElementById('infoMsg').textContent = 'تأیید شد.';
        startTracking();
      })
      .catch(function (err) {
        document.getElementById('infoErr').textContent = err.message;
      });
  };

  document.getElementById('mismatchBtn').onclick = function () {
    document.getElementById('infoErr').textContent = '';
    api('/mismatch', { method: 'POST', body: {} })
      .then(function (data) {
        trip = data.trip;
        document.getElementById('confirmBox').classList.add('hidden');
        document.getElementById('infoMsg').textContent = 'مغایرت ثبت شد.';
      })
      .catch(function (err) {
        document.getElementById('infoErr').textContent = err.message;
      });
  };

  document.getElementById('endBtn').onclick = function () {
    api('/end', { method: 'POST', body: {} })
      .then(function () {
        if (pollTimer) clearInterval(pollTimer);
        if (locTimer) clearInterval(locTimer);
        if (nativeTracking() && CargoConfirmNative.stopTracking) CargoConfirmNative.stopTracking();
        show(mapCard, false);
        document.getElementById('infoMsg').textContent = 'سفر تمام شد.';
      })
      .catch(function (err) {
        document.getElementById('mapErr').textContent = err.message;
      });
  };

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible' || !trip || trip.confirmStatus !== 'confirmed') return;
    api('/me')
      .then(function (data) {
        trip = data.trip;
        if (nativeTracking()) return;
        var req = trip.locationRequestedAt ? new Date(trip.locationRequestedAt).getTime() : 0;
        if (req && req > lastSentAt) sendLocation(true);
        else sendLocation(false);
      })
      .catch(function () {});
  });
})();
