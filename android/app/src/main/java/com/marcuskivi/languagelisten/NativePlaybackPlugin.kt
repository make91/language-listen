package com.marcuskivi.languagelisten

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.os.Build
import android.speech.tts.TextToSpeech
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The page's bridge to the native side (src/native/playback.js is the other end).
 *
 * Decks: `importDeck()` → `{deckId}` (system file picker, copied into [DeckStore]; the page then fetches
 * the copy through Capacitor's file URL), `rememberDeck({deckId, name, cardCount})`, `listDecks()` → `{decks}`,
 * `removeDeck({deckId})`.
 *
 * Session: `startSession({...})` hands the whole session to [SessionService]; `pause()`, `resume()`, `stop()`,
 * `jump({index})`, `getState()`; event `progress` with `{index, total, phase, status}`. `getResumePositions()` →
 * `{positions: {deckId: index}}`, written by the service as cards advance.
 *
 * Voices: `getVoices()` → `{voices: [{name, lang, network}]}`: the downloaded voices first, then those that need a
 * connection (a language whose voice data isn't downloaded may still have one, e.g. Google's Japanese).
 */
@CapacitorPlugin(
    name = "NativePlayback",
    permissions = [Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS])],
)
class NativePlaybackPlugin : Plugin() {
    private val listener: (org.json.JSONObject) -> Unit = { json -> notifyListeners("progress", JSObject.fromJSONObject(json)) }

    override fun load() {
        SessionService.listener = listener
    }

    override fun handleOnDestroy() {
        // Only our own: a newer activity's plugin may already have replaced it.
        if (SessionService.listener === listener) SessionService.listener = null
        super.handleOnDestroy()
    }

    // ---- decks ----

    @PluginMethod
    fun importDeck(call: PluginCall) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            // .apkg has no registered MIME type, so anything; the page rejects what it cannot parse.
            .setType("*/*")
        startActivityForResult(call, intent, "deckPicked")
    }

    @ActivityCallback
    fun deckPicked(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) {
            call.reject("No file chosen", "CANCELLED")
            return
        }
        // Copying a big deck takes a while: off the main thread.
        Thread {
            try {
                val id = DeckStore.import(context, uri)
                DeckStore.pruneUnremembered(context, keep = id)
                call.resolve(JSObject().put("deckId", id))
            } catch (e: Exception) {
                call.reject("Could not read the chosen file: ${e.message}")
            }
        }.start()
    }

    /** `{path}`: the copy's file path, for Capacitor.convertFileSrc. */
    @PluginMethod
    fun deckPath(call: PluginCall) {
        val file = DeckStore.file(context, call.getString("deckId") ?: "") ?: return call.reject("No such deck", "NOT_FOUND")
        call.resolve(JSObject().put("path", file.absolutePath))
    }

    @PluginMethod
    fun rememberDeck(call: PluginCall) {
        val id = call.getString("deckId") ?: return call.reject("deckId is missing")
        DeckStore.remember(context, id, call.getString("name") ?: "Deck", call.getInt("cardCount") ?: 0)
        call.resolve()
    }

    @PluginMethod
    fun listDecks(call: PluginCall) {
        call.resolve(JSObject().put("decks", JSArray.from(DeckStore.list(context).let { a -> Array(a.length()) { a.get(it) } })))
    }

    @PluginMethod
    fun removeDeck(call: PluginCall) {
        val id = call.getString("deckId") ?: return call.reject("deckId is missing")
        DeckStore.remove(context, id)
        context.getSharedPreferences(SessionService.PREFS_RESUME, android.content.Context.MODE_PRIVATE).edit().remove(id).apply()
        call.resolve()
    }

    // ---- voices ----

    @PluginMethod
    fun getVoices(call: PluginCall) {
        Thread {
            val ready = CountDownLatch(1)
            var ok = false
            val tts = TextToSpeech(context.applicationContext) { status ->
                ok = status == TextToSpeech.SUCCESS
                ready.countDown()
            }
            ready.await(10, TimeUnit.SECONDS)
            val out = JSArray()
            if (ok) {
                tts.voices.orEmpty()
                    .filter { TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features.orEmpty() }
                    .sortedWith(compareBy({ it.isNetworkConnectionRequired }, { it.name }))
                    .forEach { v ->
                        out.put(
                            JSObject().put("name", v.name).put("lang", v.locale.toLanguageTag())
                                .put("network", v.isNetworkConnectionRequired),
                        )
                    }
            }
            tts.shutdown()
            call.resolve(JSObject().put("voices", out))
        }.start()
    }

    // ---- session ----

    @PluginMethod
    fun startSession(call: PluginCall) {
        // Not needed to play, but without it the notification (and its controls) stays hidden.
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "afterNotifications")
            return
        }
        doStart(call)
    }

    @PermissionCallback
    fun afterNotifications(call: PluginCall) = doStart(call)

    private fun doStart(call: PluginCall) {
        val spec = try {
            parseSpec(call)
        } catch (e: Exception) {
            return call.reject("Invalid session: ${e.message}", "BAD_REQUEST")
        }
        if (DeckStore.file(context, spec.deckId) == null) return call.reject("The deck file is gone", "NOT_FOUND")
        try {
            SessionService.start(context, spec)
            call.resolve()
        } catch (e: Exception) {
            call.reject("Cannot start the session: ${e.message}")
        }
    }

    private fun parseSpec(call: PluginCall): SessionSpec {
        val cardsJson = call.getArray("cards") ?: error("cards is missing")
        val cards = (0 until cardsJson.length()).map { i ->
            val c = cardsJson.getJSONObject(i)
            fun strings(key: String) = c.optJSONArray(key)?.let { a -> (0 until a.length()).map { a.getString(it) } } ?: emptyList()
            CardSpec(c.optString("front"), c.optString("back"), strings("frontAudio"), strings("backAudio"))
        }
        val s = call.getObject("settings") ?: error("settings is missing")
        fun voice(prefix: String) = SessionSpec.Voice(
            lang = s.optString("${prefix}Lang").ifBlank { null },
            voiceName = s.optString("${prefix}VoiceURI").ifBlank { null },
            rate = s.optDouble("${prefix}TtsRate", 1.0).toFloat(),
            pitch = s.optDouble("${prefix}Pitch", 1.0).toFloat(),
        )
        return SessionSpec(
            deckId = call.getString("deckId") ?: error("deckId is missing"),
            deckName = call.getString("deckName") ?: "Language Listen",
            cards = cards,
            startIndex = call.getInt("startIndex") ?: 0,
            saveProgress = call.getBoolean("saveProgress") ?: false,
            targetFirst = s.optString("direction") != "native-to-target",
            speakAnswer = s.optString("direction") != "target-only",
            thinkingMs = s.optLong("thinkingMs"),
            pauseMs = s.optLong("pauseMs"),
            repeatTarget = s.optBoolean("repeatTarget"),
            repeatDelayMs = s.optLong("repeatDelayMs"),
            forceTts = s.optBoolean("forceTts"),
            deckAudioRate = s.optDouble("deckAudioRate", 1.0).toFloat(),
            target = voice("target"),
            native = voice("native"),
        )
    }

    @PluginMethod
    fun pause(call: PluginCall) {
        SessionService.pause(context)
        call.resolve()
    }

    @PluginMethod
    fun resume(call: PluginCall) {
        SessionService.resume(context)
        call.resolve()
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        SessionService.stop(context)
        call.resolve()
    }

    @PluginMethod
    fun jump(call: PluginCall) {
        SessionService.jump(context, call.getInt("index") ?: return call.reject("index is missing"))
        call.resolve()
    }

    @PluginMethod
    fun getState(call: PluginCall) {
        call.resolve(JSObject.fromJSONObject(SessionService.state()))
    }

    @PluginMethod
    fun getResumePositions(call: PluginCall) {
        val positions = JSObject()
        for ((k, v) in context.getSharedPreferences(SessionService.PREFS_RESUME, android.content.Context.MODE_PRIVATE).all) {
            if (v is Int) positions.put(k, v)
        }
        call.resolve(JSObject().put("positions", positions))
    }
}
