package com.marcuskivi.languagelisten

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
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
 * `removeDeck({deckId})`. A deck file opened from another app (a file manager, a download, an attachment: the
 * manifest's intent filters) is copied in the same way and arrives as the event `deckOpened`, `{deckId}` or `{error,
 * code}`, held until the page listens. Catalogue decks (DECK-CATALOGUE.md): `downloadPack({url, sha256})` → `{deckId}`, and
 * `rememberDeck` takes an optional `packId`; `moveResumePosition({from, to})` carries a position over to an update.
 *
 * Session: `startSession({...})` hands the whole session to [SessionService]; `pause()`, `resume()`, `stop()`,
 * `jump({index})`, `replay()`, `setSleepTimer({ms})`, `getState()`; event `progress` with `{index, total, phase,
 * status, deckId, heard, replayed, listenedMs, sleepRemainingMs, sleepFired, endReason, pauseReason}`.
 * `getResumePositions()` → `{positions: {key: index}}`, written by the service as cards advance; a key is a deck id
 * (in order) or "deckId#seed" (shuffled).
 *
 * Voices: `getVoices()` → `{voices: [{name, lang, network, installable}]}`: the downloaded voices first, then those that
 * need a connection (a language whose voice data isn't downloaded may still have one, e.g. Google's Japanese), then
 * with `installable: true` those the engine offers but hasn't installed, which can't speak yet. `installVoice()` opens
 * the engine's voice-download screen, or Android's text-to-speech settings when there is none.
 */
@CapacitorPlugin(
    name = "NativePlayback",
    permissions = [Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS])],
)
class NativePlaybackPlugin : Plugin() {
    private val listener: (org.json.JSONObject) -> Unit = { json -> notifyListeners("progress", JSObject.fromJSONObject(json)) }

    override fun load() {
        SessionService.listener = listener
        // Started by opening a deck file: the intent that launched the activity.
        activity?.intent?.let { takeOpenedDeck(it) }
    }

    // Opened again with a deck file while running (the activity is singleTask).
    override fun handleOnNewIntent(intent: Intent) {
        super.handleOnNewIntent(intent)
        takeOpenedDeck(intent)
    }

    /**
     * A deck file handed over by another app: VIEW carries it as the intent's data, SEND as EXTRA_STREAM. Copied in
     * off the main thread, then announced to the page as `deckOpened` (retained, so a page still loading gets it).
     * The intent's data is cleared, so the same file isn't imported again when the activity is recreated.
     */
    private fun takeOpenedDeck(intent: Intent) {
        val uri: Uri = when (intent.action) {
            Intent.ACTION_VIEW -> intent.data
            Intent.ACTION_SEND ->
                if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                else @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_STREAM)
            else -> null
        } ?: return
        intent.action = null
        intent.data = null
        intent.removeExtra(Intent.EXTRA_STREAM)
        Thread {
            val event = try {
                val id = DeckStore.import(context, uri)
                DeckStore.pruneUnremembered(context, keep = id)
                JSObject().put("deckId", id)
            } catch (e: DeckStore.NotADeck) {
                JSObject().put("error", e.message).put("code", "NOT_A_DECK")
            } catch (e: Exception) {
                JSObject().put("error", "Could not read the file: ${e.message}").put("code", "UNREADABLE")
            }
            notifyListeners("deckOpened", event, true)
        }.start()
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
            } catch (e: DeckStore.NotADeck) {
                call.reject("Not an Anki deck file", "NOT_A_DECK")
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
        DeckStore.remember(context, id, call.getString("name") ?: "Deck", call.getInt("cardCount") ?: 0, call.getString("packId"))
        call.resolve()
    }

    @PluginMethod
    fun downloadPack(call: PluginCall) {
        val url = call.getString("url") ?: return call.reject("url is missing")
        val sha = call.getString("sha256") ?: return call.reject("sha256 is missing")
        Thread {
            try {
                val id = DeckStore.download(context, url, sha)
                DeckStore.pruneUnremembered(context, keep = id)
                call.resolve(JSObject().put("deckId", id))
            } catch (e: Exception) {
                call.reject("Could not download the deck: ${e.message}", "DOWNLOAD_FAILED")
            }
        }.start()
    }

    /** An updated catalogue deck is a new deck id: the old one's position goes with it. */
    @PluginMethod
    fun moveResumePosition(call: PluginCall) {
        val from = call.getString("from") ?: return call.reject("from is missing")
        val to = call.getString("to") ?: return call.reject("to is missing")
        val prefs = context.getSharedPreferences(SessionService.PREFS_RESUME, android.content.Context.MODE_PRIVATE)
        if (prefs.contains(from)) prefs.edit().putInt(to, prefs.getInt(from, 0)).remove(from).apply()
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
        // The place in order, and every shuffled order's place.
        val prefs = context.getSharedPreferences(SessionService.PREFS_RESUME, android.content.Context.MODE_PRIVATE)
        val edit = prefs.edit()
        prefs.all.keys.filter { it == id || it.startsWith("$id#") }.forEach { edit.remove(it) }
        edit.apply()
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
                fun notInstalled(v: android.speech.tts.Voice) = TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED in v.features.orEmpty()
                tts.voices.orEmpty()
                    .sortedWith(compareBy({ notInstalled(it) }, { it.isNetworkConnectionRequired }, { it.name }))
                    .forEach { v ->
                        out.put(
                            JSObject().put("name", v.name).put("lang", v.locale.toLanguageTag())
                                .put("network", v.isNetworkConnectionRequired).put("installable", notInstalled(v)),
                        )
                    }
            }
            tts.shutdown()
            call.resolve(JSObject().put("voices", out))
        }.start()
    }

    @PluginMethod
    fun installVoice(call: PluginCall) {
        val screens = listOf(Intent(TextToSpeech.Engine.ACTION_INSTALL_TTS_DATA), Intent("com.android.settings.TTS_SETTINGS"))
        for (intent in screens) {
            try {
                activity.startActivity(intent)
                return call.resolve(JSObject().put("opened", intent.action))
            } catch (_: ActivityNotFoundException) {
                // Not on this phone: try the next one.
            }
        }
        call.reject("This phone has no screen for adding voices", "UNAVAILABLE")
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
        val stats = call.getObject("stats")
        val deckId = call.getString("deckId") ?: error("deckId is missing")
        return SessionSpec(
            deckId = deckId,
            deckName = call.getString("deckName") ?: "Language Listen",
            tile = call.getString("tile") ?: "",
            cards = cards,
            startIndex = call.getInt("startIndex") ?: 0,
            saveProgress = call.getBoolean("saveProgress") ?: false,
            resumeKey = call.getString("resumeKey")?.ifBlank { null } ?: deckId,
            heard = stats?.optInt("heard") ?: 0,
            replayed = stats?.optInt("replayed") ?: 0,
            listenedMs = stats?.optLong("listenedMs") ?: 0,
            sleepMs = call.data.optLong("sleepMs", 0),
        ).withSettings(s)
    }

    /** `{settings}`: Tuning's changes to the session playing, used from its next card (see SessionService.updateSettings). */
    @PluginMethod
    fun updateSettings(call: PluginCall) {
        val s = call.getObject("settings") ?: return call.reject("settings is missing")
        SessionService.updateSettings(context, s)
        call.resolve()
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
    fun replay(call: PluginCall) {
        SessionService.replay(context)
        call.resolve()
    }

    /** `{ms}`: playing time until the session ends after the card then playing; 0 turns it off. */
    @PluginMethod
    fun setSleepTimer(call: PluginCall) {
        // Not call.getLong: it gives null for a number that arrives as an Integer (any timer under ~24 days),
        // which read as 0 turned the timer off at every choice. optLong takes any number.
        SessionService.sleep(context, call.data.optLong("ms", 0))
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
