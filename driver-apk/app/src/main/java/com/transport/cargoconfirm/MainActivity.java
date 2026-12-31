package com.transport.cargoconfirm;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Looper;
import android.provider.Settings;
import android.view.View;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

public class MainActivity extends Activity {
    private static final int REQ_PERMS = 41;
    private static final int REQ_BACKGROUND = 42;

    private WebView web;
    private LinearLayout permPanel;
    private TextView permBody;
    private Button settingsBtn;
    private boolean askedOnce = false;
    private boolean askedBackground = false;
    private boolean locationWasMissing = false;
    private boolean installing = false;
    private String pendingInstallUrl = null;
    private String serverBase = "http://10.1.8.87:3000";

    @Override
    protected void attachBaseContext(Context newBase) {
        Locale english = Locale.ENGLISH;
        Locale.setDefault(english);
        Configuration config = new Configuration(newBase.getResources().getConfiguration());
        config.setLocale(english);
        super.attachBaseContext(newBase.createConfigurationContext(config));
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        serverBase = readServerBase();
        setContentView(R.layout.activity_main);
        web = findViewById(R.id.web);
        permPanel = findViewById(R.id.permPanel);
        permBody = findViewById(R.id.permBody);
        settingsBtn = findViewById(R.id.settingsBtn);
        findViewById(R.id.allowBtn).setOnClickListener(v -> requestNeededPermissions());
        settingsBtn.setOnClickListener(v -> {
            if (!isGpsOn()) openLocationSettings();
            else openAppSettings();
        });
        setupWeb();
        if (hasLocationPermission()) {
            afterForegroundGranted();
        } else {
            showPermissionPanel(false);
            requestNeededPermissions();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (!hasLocationPermission()) {
            locationWasMissing = true;
            showPermissionPanel(true);
            return;
        }
        if (!isGpsOn()) {
            locationWasMissing = true;
            showGpsOffPanel();
            return;
        }
        if (locationWasMissing && web.getUrl() != null) {
            locationWasMissing = false;
            web.reload();
        }
        if (!hasBackgroundPermission()) {
            showBackgroundPanel();
            return;
        }
        showApp();
        if (pendingInstallUrl != null && canInstallPackages()) {
            String url = pendingInstallUrl;
            pendingInstallUrl = null;
            downloadAndInstall(url);
        }
    }

    private String readServerBase() {
        try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(getAssets().open("server_url.txt"), StandardCharsets.UTF_8))) {
            String line = reader.readLine();
            if (line != null && !line.trim().isEmpty()) return line.trim().replaceAll("/$", "");
        } catch (Exception ignored) {
        }
        return serverBase;
    }

    private void showPermissionPanel(boolean denied) {
        web.setVisibility(View.GONE);
        permPanel.setVisibility(View.VISIBLE);
        settingsBtn.setVisibility(denied ? View.VISIBLE : View.GONE);
        permBody.setText(denied ? R.string.perm_denied : R.string.perm_body);
    }

    private void showBackgroundPanel() {
        web.setVisibility(View.GONE);
        permPanel.setVisibility(View.VISIBLE);
        settingsBtn.setVisibility(View.VISIBLE);
        permBody.setText(R.string.perm_background);
    }

    private void showGpsOffPanel() {
        web.setVisibility(View.GONE);
        permPanel.setVisibility(View.VISIBLE);
        settingsBtn.setVisibility(View.VISIBLE);
        permBody.setText(R.string.perm_gps_off);
        openLocationSettings();
    }

    private boolean isGpsOn() {
        LocationManager lm = (LocationManager) getSystemService(LOCATION_SERVICE);
        if (lm == null) return false;
        return lm.isProviderEnabled(LocationManager.GPS_PROVIDER)
                || lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
    }

    private boolean canInstallPackages() {
        if (Build.VERSION.SDK_INT < 26) return true;
        return getPackageManager().canRequestPackageInstalls();
    }

    private void showApp() {
        permPanel.setVisibility(View.GONE);
        web.setVisibility(View.VISIBLE);
        if (web.getUrl() == null) {
            web.loadUrl(serverBase + "/driver-app/app.html");
        }
    }

    private boolean hasLocationPermission() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasBackgroundPermission() {
        if (Build.VERSION.SDK_INT < 29) return hasLocationPermission();
        return checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private void afterForegroundGranted() {
        if (!isGpsOn()) {
            showGpsOffPanel();
            return;
        }
        if (hasBackgroundPermission()) {
            showApp();
            return;
        }
        showBackgroundPanel();
        requestBackgroundPermission();
    }

    private void requestNeededPermissions() {
        askedOnce = true;
        ArrayList<String> need = new ArrayList<>();
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            need.add(Manifest.permission.ACCESS_FINE_LOCATION);
        }
        if (checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            need.add(Manifest.permission.ACCESS_COARSE_LOCATION);
        }
        if (need.isEmpty()) {
            afterForegroundGranted();
            return;
        }
        requestPermissions(need.toArray(new String[0]), REQ_PERMS);
    }

    private void requestBackgroundPermission() {
        if (Build.VERSION.SDK_INT < 29 || hasBackgroundPermission() || askedBackground) {
            if (!hasBackgroundPermission()) openAppSettings();
            return;
        }
        askedBackground = true;
        if (Build.VERSION.SDK_INT >= 30) {
            openAppSettings();
            return;
        }
        requestPermissions(new String[]{Manifest.permission.ACCESS_BACKGROUND_LOCATION}, REQ_BACKGROUND);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_BACKGROUND) {
            if (hasBackgroundPermission()) showApp();
            else {
                showBackgroundPanel();
                openAppSettings();
            }
            return;
        }
        if (requestCode != REQ_PERMS) return;
        if (hasLocationPermission()) {
            afterForegroundGranted();
            return;
        }
        boolean rationale = shouldShowRequestPermissionRationale(Manifest.permission.ACCESS_FINE_LOCATION);
        showPermissionPanel(true);
        if (!rationale) openAppSettings();
    }

    private void openAppSettings() {
        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
        intent.setData(Uri.fromParts("package", getPackageName(), null));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        startActivity(intent);
    }

    private void openLocationSettings() {
        Intent intent = new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        startActivity(intent);
    }

    private void downloadAndInstall(String url) {
        if (url == null || url.trim().isEmpty()) return;
        if (!canInstallPackages()) {
            pendingInstallUrl = url;
            Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
            intent.setData(Uri.parse("package:" + getPackageName()));
            startActivity(intent);
            return;
        }
        if (installing) return;
        installing = true;
        new Thread(() -> {
            File out = new File(getCacheDir(), "update.apk");
            try {
                HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setConnectTimeout(20000);
                conn.setReadTimeout(120000);
                conn.connect();
                try (InputStream in = conn.getInputStream(); FileOutputStream fos = new FileOutputStream(out)) {
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = in.read(buf)) > 0) fos.write(buf, 0, n);
                }
                conn.disconnect();
                runOnUiThread(() -> promptInstall(out));
            } catch (Exception ignored) {
            } finally {
                installing = false;
            }
        }).start();
    }

    private void promptInstall(File apk) {
        Uri uri = Uri.parse("content://" + getPackageName() + ".fileprovider/update.apk");
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        startActivity(intent);
    }

    private void startTrackingService() {
        Intent intent = new Intent(this, TrackingService.class);
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(intent);
        else startService(intent);
    }

    private void stopTrackingService() {
        stopService(new Intent(this, TrackingService.class));
        getSharedPreferences(TrackingService.PREFS, MODE_PRIVATE).edit().remove(TrackingService.KEY_TOKEN).apply();
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void setupWeb() {
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setGeolocationEnabled(true);
        web.addJavascriptInterface(new NativeBridge(), "CargoConfirmNative");
        web.setWebViewClient(new WebViewClient());
        web.setWebChromeClient(new WebChromeClient());
        web.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition, String mimeType, long contentLength) {
                downloadAndInstall(url);
            }
        });
    }

    public class NativeBridge {
        @JavascriptInterface
        public boolean isNative() {
            return true;
        }

        @JavascriptInterface
        public String getDeviceId() {
            String id = Settings.Secure.getString(getContentResolver(), Settings.Secure.ANDROID_ID);
            return id == null ? "" : id;
        }

        @JavascriptInterface
        public int getVersionCode() {
            try {
                android.content.pm.PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
                if (Build.VERSION.SDK_INT >= 28) return (int) info.getLongVersionCode();
                return info.versionCode;
            } catch (Exception ignored) {
                return 0;
            }
        }

        @JavascriptInterface
        public void openSettings() {
            runOnUiThread(() -> openAppSettings());
        }

        @JavascriptInterface
        public void openLocationSettings() {
            runOnUiThread(() -> MainActivity.this.openLocationSettings());
        }

        @JavascriptInterface
        public boolean isGpsOn() {
            return MainActivity.this.isGpsOn();
        }

        @JavascriptInterface
        public void installApk(String url) {
            runOnUiThread(() -> downloadAndInstall(url));
        }

        @JavascriptInterface
        public boolean hasLocationPermission() {
            return MainActivity.this.hasLocationPermission();
        }

        @JavascriptInterface
        public String getSession() {
            String saved = getSharedPreferences(TrackingService.PREFS, MODE_PRIVATE)
                    .getString(TrackingService.KEY_TOKEN, "");
            return saved == null ? "" : saved;
        }

        @JavascriptInterface
        public void saveSession(String token) {
            if (token == null) return;
            getSharedPreferences(TrackingService.PREFS, MODE_PRIVATE)
                    .edit()
                    .putString(TrackingService.KEY_TOKEN, token)
                    .putString(TrackingService.KEY_BASE, serverBase)
                    .apply();
        }

        @JavascriptInterface
        public void startTracking() {
            runOnUiThread(() -> startTrackingService());
        }

        @JavascriptInterface
        public void stopTracking() {
            runOnUiThread(() -> stopTrackingService());
        }

        @JavascriptInterface
        public String getLocation() {
            if (!hasLocationPermission()) {
                return "{\"ok\":false,\"code\":1}";
            }
            LocationManager lm = (LocationManager) getSystemService(LOCATION_SERVICE);
            if (lm == null) return "{\"ok\":false,\"code\":2}";
            Location best = null;
            try {
                if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                    best = lm.getLastKnownLocation(LocationManager.GPS_PROVIDER);
                }
                Location net = lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER);
                if (best == null || (net != null && net.getTime() > best.getTime())) best = net;
            } catch (SecurityException ignored) {
                return "{\"ok\":false,\"code\":1}";
            }
            if (best != null && System.currentTimeMillis() - best.getTime() < 2 * 60 * 1000) {
                return locationJson(best);
            }
            CountDownLatch latch = new CountDownLatch(1);
            AtomicReference<Location> got = new AtomicReference<>();
            LocationListener listener = new LocationListener() {
                @Override
                public void onLocationChanged(Location location) {
                    got.set(location);
                    latch.countDown();
                }
            };
            try {
                String provider = lm.isProviderEnabled(LocationManager.GPS_PROVIDER)
                        ? LocationManager.GPS_PROVIDER
                        : LocationManager.NETWORK_PROVIDER;
                runOnUiThread(() -> {
                    try {
                        lm.requestLocationUpdates(provider, 0, 0, listener, Looper.getMainLooper());
                    } catch (SecurityException ignored) {
                        latch.countDown();
                    }
                });
                latch.await(20, TimeUnit.SECONDS);
            } catch (Exception ignored) {
            } finally {
                runOnUiThread(() -> lm.removeUpdates(listener));
            }
            Location fresh = got.get() != null ? got.get() : best;
            if (fresh == null) return "{\"ok\":false,\"code\":3}";
            return locationJson(fresh);
        }

        private String locationJson(Location loc) {
            String speed = "null";
            if (loc.hasSpeed()) {
                speed = String.valueOf(Math.round(loc.getSpeed() * 3.6f * 10f) / 10f);
            }
            return "{\"ok\":true,\"lat\":" + loc.getLatitude()
                    + ",\"lng\":" + loc.getLongitude()
                    + ",\"accuracy\":" + loc.getAccuracy()
                    + ",\"speed\":" + speed + "}";
        }
    }

    @Override
    public void onBackPressed() {
        if (web.getVisibility() == View.VISIBLE && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }
}
