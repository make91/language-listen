package com.marcuskivi.ankistream.screenoff

import android.Manifest
import android.content.Intent
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback

/**
 * The page's bridge to [PlaybackService]: `start({thinkMs, pauseMs})`, `stop()`,
 * `getStatus()` → the counters, `serviceAlive`, `batteryOptimised` and the log text, and `openBatterySettings()`.
 * The service runs without the page; the page only starts, stops and reads.
 */
@CapacitorPlugin(
    name = "ScreenOff",
    permissions = [Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS])],
)
class ScreenOffPlugin : Plugin() {
    @PluginMethod
    fun start(call: PluginCall) {
        // Not required for the service to run, but without it the notification (and its Stop button) is hidden.
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "afterNotifications")
            return
        }
        doStart(call)
    }

    @PermissionCallback
    fun afterNotifications(call: PluginCall) = doStart(call)

    private fun doStart(call: PluginCall) {
        try {
            PlaybackService.start(
                context,
                (call.getInt("thinkMs") ?: 3000).toLong(),
                (call.getInt("pauseMs") ?: 2000).toLong(),
            )
            call.resolve()
        } catch (e: Exception) {
            call.reject("Cannot start: ${e.message}")
        }
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        PlaybackService.stop(context)
        call.resolve()
    }

    @PluginMethod
    fun getStatus(call: PluginCall) {
        val pm = context.getSystemService(PowerManager::class.java)
        val out = JSObject.fromJSONObject(Status.json(context))
        out.put("serviceAlive", PlaybackService.running)
        out.put("batteryOptimised", !pm.isIgnoringBatteryOptimizations(context.packageName))
        out.put("log", PlaybackService.readLog(context))
        call.resolve(out)
    }

    /** Opens the system list where the user can exempt the app (no REQUEST_IGNORE_BATTERY_OPTIMIZATIONS). */
    @PluginMethod
    fun openBatterySettings(call: PluginCall) {
        activity.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
        call.resolve()
    }
}
