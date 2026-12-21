package com.kismat.invoicesystem;

import android.os.Build;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Device details for the license check. ANDROID_ID stays the same when the app is uninstalled and
 * installed again (same signing key, same phone user), so a reinstall does not start a new free trial.
 */
@CapacitorPlugin(name = "DeviceInfo")
public class DeviceInfoPlugin extends Plugin {

    @PluginMethod
    public void get(PluginCall call) {
        String id = Settings.Secure.getString(getContext().getContentResolver(), Settings.Secure.ANDROID_ID);
        JSObject out = new JSObject();
        out.put("androidId", id == null ? "" : id);
        out.put("manufacturer", Build.MANUFACTURER);
        out.put("brand", Build.BRAND);
        out.put("model", Build.MODEL);
        out.put("androidVersion", Build.VERSION.RELEASE);
        out.put("sdk", Build.VERSION.SDK_INT);
        call.resolve(out);
    }
}
