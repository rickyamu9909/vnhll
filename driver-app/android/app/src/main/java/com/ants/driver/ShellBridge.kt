package com.ants.driver

import android.location.LocationManager
import android.webkit.JavascriptInterface
import org.json.JSONObject

class ShellBridge(private val activity: MainActivity) {
    @JavascriptInterface
    fun setStatus(text: String) {
        Prefs.setStatus(activity, text)
    }

    @JavascriptInterface
    fun start() {
        activity.runOnUiThread { activity.beginReporting() }
    }

    /** 供页内导航在 WebView geolocation 失败时回退 */
    @JavascriptInterface
    fun lastLocation(): String {
        return try {
            val fine = activity.checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION) ==
                android.content.pm.PackageManager.PERMISSION_GRANTED
            val coarse = activity.checkSelfPermission(android.Manifest.permission.ACCESS_COARSE_LOCATION) ==
                android.content.pm.PackageManager.PERMISSION_GRANTED
            if (!fine && !coarse) return ""
            val manager = activity.getSystemService(LocationManager::class.java)
            val loc = (if (fine) manager.getLastKnownLocation(LocationManager.GPS_PROVIDER) else null)
                ?: manager.getLastKnownLocation(LocationManager.NETWORK_PROVIDER)
                ?: return ""
            JSONObject()
                .put("lat", loc.latitude)
                .put("lng", loc.longitude)
                .put("accuracy", if (loc.hasAccuracy()) loc.accuracy.toDouble() else JSONObject.NULL)
                .put("time", loc.time)
                .toString()
        } catch (_: Exception) {
            ""
        }
    }
}
