package com.transport.cargoconfirm;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())) return;
        SharedPreferences prefs = context.getSharedPreferences(TrackingService.PREFS, Context.MODE_PRIVATE);
        String token = prefs.getString(TrackingService.KEY_TOKEN, "");
        if (token == null || token.isEmpty()) return;
        Intent service = new Intent(context, TrackingService.class);
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(service);
        else context.startService(service);
    }
}
