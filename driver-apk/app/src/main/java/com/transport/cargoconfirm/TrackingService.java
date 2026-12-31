package com.transport.cargoconfirm;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

public class TrackingService extends Service {
    public static final String PREFS = "cargo_confirm";
    public static final String KEY_TOKEN = "token";
    public static final String KEY_BASE = "base";
    private static final String CHANNEL = "cargo_tracking";
    private static final long TICK_MS = 15000;
    private static final long INTERVAL_MS = 20 * 60 * 1000;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private long lastSentAt = 0;
    private boolean busy = false;

    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            if (!busy) {
                busy = true;
                new Thread(() -> {
                    try {
                        runCycle();
                    } finally {
                        busy = false;
                        handler.postDelayed(tick, TICK_MS);
                    }
                }).start();
            } else {
                handler.postDelayed(tick, TICK_MS);
            }
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel();
        Notification notification = buildNotification();
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(7, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        } else {
            startForeground(7, notification);
        }
        handler.post(tick);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        handler.removeCallbacks(tick);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void runCycle() {
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        String token = prefs.getString(KEY_TOKEN, "");
        String base = prefs.getString(KEY_BASE, "");
        if (token == null || token.isEmpty() || base == null || base.isEmpty()) {
            stopSelf();
            return;
        }
        try {
            JSONObject me = new JSONObject(http("GET", base + "/api/v1/driver-app/me", token, null));
            JSONObject trip = me.optJSONObject("trip");
            if (trip == null) return;
            String confirm = trip.optString("confirmStatus", "");
            String ended = trip.optString("trackingEndedAt", "");
            if (!"confirmed".equals(confirm) || (ended != null && !ended.isEmpty() && !"null".equals(ended))) {
                stopSelf();
                return;
            }
            http("POST", base + "/api/v1/driver-app/heartbeat", token, "{\"permissionState\":\"granted\"}");
            long requested = parseTime(trip.optString("locationRequestedAt", ""));
            boolean due = System.currentTimeMillis() - lastSentAt >= INTERVAL_MS - 5000;
            boolean refresh = requested > 0 && requested > lastSentAt;
            if (due || refresh) {
                sendLocation(base, token);
            }
        } catch (Exception ignored) {
        }
    }

    private void sendLocation(String base, String token) {
        if (!hasLocationPermission()) {
            try {
                http("POST", base + "/api/v1/driver-app/heartbeat", token,
                        "{\"permissionState\":\"denied\",\"failReason\":null}");
            } catch (Exception ignored) {
            }
            return;
        }
        LocationManager providers = (LocationManager) getSystemService(LOCATION_SERVICE);
        boolean gpsOn = providers != null && (providers.isProviderEnabled(LocationManager.GPS_PROVIDER)
                || providers.isProviderEnabled(LocationManager.NETWORK_PROVIDER));
        if (!gpsOn) {
            try {
                http("POST", base + "/api/v1/driver-app/heartbeat", token,
                        "{\"permissionState\":\"granted\",\"failReason\":\"unavailable\"}");
            } catch (Exception ignored) {
            }
            return;
        }
        Location loc = readLocation();
        if (loc == null) {
            try {
                http("POST", base + "/api/v1/driver-app/heartbeat", token,
                        "{\"permissionState\":\"granted\",\"failReason\":\"timeout\"}");
            } catch (Exception ignored) {
            }
            return;
        }
        String speed = "null";
        if (loc.hasSpeed()) {
            speed = String.valueOf(Math.round(loc.getSpeed() * 3.6f * 10f) / 10f);
        }
        String body = "{\"lat\":" + loc.getLatitude()
                + ",\"lng\":" + loc.getLongitude()
                + ",\"accuracy\":" + loc.getAccuracy()
                + ",\"speed\":" + speed
                + ",\"permissionState\":\"granted\"}";
        try {
            http("POST", base + "/api/v1/driver-app/location", token, body);
            lastSentAt = System.currentTimeMillis();
        } catch (Exception ignored) {
        }
    }

    private Location readLocation() {
        LocationManager lm = (LocationManager) getSystemService(LOCATION_SERVICE);
        if (lm == null) return null;
        Location best = null;
        try {
            if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                best = lm.getLastKnownLocation(LocationManager.GPS_PROVIDER);
            }
            Location net = lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER);
            if (best == null || (net != null && net.getTime() > best.getTime())) best = net;
        } catch (SecurityException e) {
            return null;
        }
        if (best != null && System.currentTimeMillis() - best.getTime() < 2 * 60 * 1000) return best;
        CountDownLatch latch = new CountDownLatch(1);
        AtomicReference<Location> got = new AtomicReference<>();
        LocationListener listener = location -> {
            got.set(location);
            latch.countDown();
        };
        try {
            String provider = lm.isProviderEnabled(LocationManager.GPS_PROVIDER)
                    ? LocationManager.GPS_PROVIDER
                    : LocationManager.NETWORK_PROVIDER;
            handler.post(() -> {
                try {
                    lm.requestLocationUpdates(provider, 0, 0, listener, Looper.getMainLooper());
                } catch (SecurityException ignored) {
                    latch.countDown();
                }
            });
            latch.await(20, TimeUnit.SECONDS);
        } catch (Exception ignored) {
        } finally {
            handler.post(() -> lm.removeUpdates(listener));
        }
        return got.get() != null ? got.get() : best;
    }

    private boolean hasLocationPermission() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private String http(String method, String url, String token, String body) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setConnectTimeout(15000);
        conn.setReadTimeout(20000);
        conn.setRequestMethod(method);
        conn.setRequestProperty("Authorization", "Bearer " + token);
        conn.setRequestProperty("Content-Type", "application/json");
        if (body != null) {
            conn.setDoOutput(true);
            byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
            try (OutputStream out = conn.getOutputStream()) {
                out.write(bytes);
            }
        }
        int code = conn.getResponseCode();
        InputStream stream = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
        String text = readAll(stream);
        conn.disconnect();
        if (code >= 400) throw new Exception("HTTP " + code);
        return text;
    }

    private String readAll(InputStream stream) throws Exception {
        if (stream == null) return "";
        StringBuilder sb = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) sb.append(line);
        }
        return sb.toString();
    }

    private long parseTime(String iso) {
        if (iso == null || iso.isEmpty() || "null".equals(iso)) return 0;
        try {
            if (Build.VERSION.SDK_INT >= 26) {
                return java.time.Instant.parse(iso).toEpochMilli();
            }
        } catch (Exception ignored) {
        }
        return 0;
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationChannel channel = new NotificationChannel(
                CHANNEL, "Tracking", NotificationManager.IMPORTANCE_MIN);
        channel.setShowBadge(false);
        channel.enableVibration(false);
        channel.setSound(null, null);
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) nm.createNotificationChannel(channel);
    }

    private Notification buildNotification() {
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL)
                : new Notification.Builder(this);
        return builder
                .setContentTitle("Cargo Confirm")
                .setContentText("Tracking is on, even if the app is closed.")
                .setSmallIcon(android.R.drawable.ic_menu_mylocation)
                .setOngoing(true)
                .build();
    }
}
