package com.marcuskivi.languagelisten

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.media.app.NotificationCompat.MediaStyle
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.zip.ZipFile

/** One card as the page sends it (the session's queue order). */
data class CardSpec(val front: String, val back: String, val frontAudio: List<String>, val backAudio: List<String>)

/** The page's session settings (ui/settings.js `onStart`), plus what the native side needs to find the deck. */
data class SessionSpec(
    val deckId: String,
    val deckName: String,
    /** The language tile's text ("日", "Sv"), drawn as the lock screen's artwork. */
    val tile: String,
    val cards: List<CardSpec>,
    val startIndex: Int,
    val saveProgress: Boolean,
    /** Where the place is saved: the deck id in order, "deckId#seed" shuffled (session/shuffle.js). */
    val resumeKey: String,
    // The settings: from the page's settings object by [withSettings], when the session starts and when Tuning
    // changes them while it plays.
    val targetFirst: Boolean = true,
    /** False for the 'target-only' direction: the answer is shown on the page and lock screen, never spoken. */
    val speakAnswer: Boolean = true,
    val thinkingMs: Long = 0,
    val pauseMs: Long = 0,
    val repeatTarget: Boolean = false,
    val repeatDelayMs: Long = 0,
    val forceTts: Boolean = false,
    val deckAudioRate: Float = 1f,
    val target: Voice = Voice(null, null, 1f, 1f),
    val native: Voice = Voice(null, null, 1f, 1f),
    /** Counts carried over when the page restarts a session with new settings (Tuning). */
    val heard: Int = 0,
    val replayed: Int = 0,
    val listenedMs: Long = 0,
    /** Sleep timer at the start: playing time in ms (0 for none). */
    val sleepMs: Long = 0,
) {
    data class Voice(val lang: String?, val voiceName: String?, val rate: Float, val pitch: Float)

    /** This spec with the page's settings object (ui/settings.js) in place of its own; the cards and place stay. */
    fun withSettings(s: JSONObject): SessionSpec {
        fun voice(prefix: String) = Voice(
            lang = s.optString("${prefix}Lang").ifBlank { null },
            voiceName = s.optString("${prefix}VoiceURI").ifBlank { null },
            rate = s.optDouble("${prefix}TtsRate", 1.0).toFloat(),
            pitch = s.optDouble("${prefix}Pitch", 1.0).toFloat(),
        )
        return copy(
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
}

/**
 * The listening session on Android: a `mediaPlayback` foreground service that runs the whole session itself,
 * so it keeps going with the screen off while the WebView is frozen. It mirrors the browser's run loop in
 * session/manager.js step for step: prompt, thinking gap, answer, optional repeat of the target side, pause.
 *
 * Proven by a screen-off proof of concept (81 minutes untouched with the screen off; in git history under poc/screen-off): speech is
 * rendered to files with [TextToSpeech.synthesizeToFile], gaps are real silence (WAV files of zeros), and all of it
 * plays through one [MediaPlayer]. Here the next card is prepared on a worker thread while the current one plays
 * (clips pulled out of the deck with [ZipFile], speech rendered), so the gaps stay exact.
 *
 * Threads: everything about playback runs on [handler]'s thread; preparing cards runs on [worker], which posts
 * results back. The page only sends commands and listens to [listener].
 */
class SessionService : Service() {
    private sealed class Step {
        data class Phase(val phase: String) : Step()
        data class Clip(val file: File, val rate: Float) : Step()
        data class Silence(val ms: Long) : Step()
        object Advance : Step()
    }

    private lateinit var thread: HandlerThread
    private lateinit var handler: Handler
    private val worker = Executors.newSingleThreadExecutor()

    private var spec: SessionSpec? = null
    private var zip: ZipFile? = null
    private var mediaIndex: Map<String, String> = emptyMap()
    /** Swapped by the worker when the engine has gone away ([reconnectTts]); guarded by [ttsLock]. */
    @Volatile private var tts: TextToSpeech? = null
    private val ttsLock = Any()
    @Volatile private var ttsReady = CountDownLatch(1)
    private val rendering = ConcurrentHashMap<String, Pair<CountDownLatch, BooleanArray>>()
    private var player: MediaPlayer? = null

    /**
     * True until the session's first sound. An output that has been quiet for a few seconds is on standby (a Bluetooth
     * headset idles too), and waking it swallows the first 100 ms or so of whatever plays: the first card's sentence
     * lost its start, while every later card was fine, since the gaps between them are real silence that keeps the
     * output awake. So the first clip comes after [WARM_UP_MS] of silence.
     */
    private var warmUp = false

    /**
     * False from a session's start until its first card's sound actually plays: connecting to the engine and
     * rendering the first sentence can take a few seconds, and the page says so meanwhile (see [preparing]).
     */
    private var soundStarted = false
    private var session: MediaSessionCompat? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var focusRequest: AudioFocusRequest? = null
    private var noisyRegistered = false

    // Playback state, [handler]'s thread only.
    private var status = "idle" // running | paused | stopped | finished
    private var phase = "prompt"
    private var cardIndex = 0
    private val steps = ArrayDeque<Step>()
    /** The playing card's steps, whose files are deleted once it is left. */
    private var current: List<Step> = emptyList()
    private val prepared = HashMap<Int, List<Step>>()
    private val preparing = HashSet<Int>()
    private var waitingFor: Int? = null
    private var playing = false
    private var stepEndsBy = 0L
    private var pausedByFocus = false
    /**
     * Whether this session holds audio focus. A permanent loss removes it from the system's focus stack and nothing gives
     * it back, so a session resumed without asking again would never hear of the next app that starts playing (and would
     * play over it).
     */
    private var hasFocus = false

    // This session's counts: cards heard to the end, replays, playing time (not paused).
    private var heard = 0
    private var replayed = 0
    private var listenedMs = 0L
    private var runningSince = -1L
    /** Why it ended (end, finished, sleep, pause-limit) and why it is paused (button, headphones, call, audio). */
    private var endReason: String? = null
    private var pauseReason: String? = null
    private var pausedAt = 0L

    // Sleep timer: playing time left in ms (-1: none). Counts down only while playing; when it runs out, the card
    // playing finishes and the session ends.
    private var sleepRemainingMs = -1L
    private var sleepArmedAt = -1L
    private var sleepFired = false
    private var lastSleepMinute = -1L

    private val sleepTick = object : Runnable {
        override fun run() {
            if (sleepRemainingMs < 0 || sleepFired || status != "running") return
            val left = sleepLeft()
            if (left <= 0) {
                disarmSleep()
                sleepRemainingMs = 0
                sleepFired = true
                publish()
                return
            }
            // The lock screen says "stops in N min": publish when N changes.
            val minute = (left + 59_999) / 60_000
            if (minute != lastSleepMinute) {
                lastSleepMinute = minute
                publish()
            }
            handler.postDelayed(this, SLEEP_TICK_MS)
        }
    }

    private val stall = Runnable {
        Log.w(TAG, "A step never completed; skipping it")
        player?.reset()
        playing = false
        next()
    }

    override fun onCreate() {
        super.onCreate()
        thread = HandlerThread("language-listen-session").apply { start() }
        handler = Handler(thread.looper)
        running = true
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> {
                val s = pending
                pending = null
                // startForeground must come promptly after startForegroundService, so before any work.
                if (s == null || !goForeground(s)) {
                    stopSelf()
                    return START_NOT_STICKY
                }
                handler.post { begin(s) }
            }
            ACTION_TOGGLE -> handler.post { if (status == "paused") resume() else pause("button") }
            ACTION_PAUSE -> handler.post { pause("button") }
            ACTION_RESUME -> handler.post { resume() }
            ACTION_NEXT -> handler.post { jump(cardIndex + 1) }
            ACTION_REPLAY -> handler.post { replay() }
            ACTION_SLEEP -> {
                val ms = intent.getLongExtra(EXTRA_MS, 0)
                handler.post { setSleep(ms) }
            }
            ACTION_PAUSE_LIMIT -> handler.post { pauseLimitReached() }
            ACTION_JUMP -> {
                val i = intent.getIntExtra(EXTRA_INDEX, -1)
                handler.post { jump(i) }
            }
            ACTION_STOP -> handler.post { finish("stopped") }
            ACTION_SETTINGS -> {
                val settings = pendingSettings
                pendingSettings = null
                if (settings != null) handler.post { applySettings(settings) }
            }
            else -> if (spec == null) stopSelf()
        }
        // A session needs the page's card list, which a restart would not have.
        return START_NOT_STICKY
    }

    private fun goForeground(s: SessionSpec): Boolean {
        ensureChannel(this)
        return try {
            val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK else 0
            ServiceCompat.startForeground(this, NOTIFICATION_ID, baseNotification(s.deckName).build(), type)
            artwork = tileBitmap(s.tile)
            true
        } catch (e: Exception) {
            Log.w(TAG, "Cannot enter the foreground: $e")
            false
        }
    }

    // ---- session lifecycle ([handler]'s thread) ----

    private fun begin(s: SessionSpec) {
        if (spec != null) {
            // A new session replaces the running one.
            teardown()
        }
        val deck = DeckStore.file(this, s.deckId)
        if (deck == null || s.cards.isEmpty()) {
            Log.w(TAG, "No deck file or no cards")
            status = "stopped"
            publish()
            stopSelfNow()
            return
        }
        spec = s
        sessionDir().deleteRecursively()
        sessionDir().mkdirs()
        try {
            val z = ZipFile(deck)
            zip = z
            mediaIndex = readMediaIndex(z)
        } catch (e: Exception) {
            Log.w(TAG, "Cannot open the deck: $e")
        }

        wakeLock = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "LanguageListen:session")
            .apply {
                setReferenceCounted(false)
                acquire(MAX_SESSION_MS) // bounded, so a bug can never hold it forever
            }
        requestFocus()
        // A system broadcast: delivered although the receiver is not exported.
        ContextCompat.registerReceiver(this, noisy, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), ContextCompat.RECEIVER_NOT_EXPORTED)
        noisyRegistered = true

        session = MediaSessionCompat(this, "LanguageListen").apply {
            setCallback(mediaCallback, handler)
            isActive = true
        }
        player = MediaPlayer().apply {
            setAudioAttributes(ATTRS)
            setWakeMode(this@SessionService, PowerManager.PARTIAL_WAKE_LOCK)
            // Created on this thread, which has a looper, so the callbacks arrive here too.
            setOnCompletionListener { stepDone() }
            setOnErrorListener { _, what, extra ->
                Log.w(TAG, "MediaPlayer error $what/$extra; skipping the step")
                handler.post { stepDone() }
                true
            }
        }
        synchronized(ttsLock) { tts = connectTts() }

        heard = s.heard
        replayed = s.replayed
        listenedMs = s.listenedMs
        runningSince = -1
        endReason = null
        pauseReason = null
        sleepRemainingMs = if (s.sleepMs > 0) s.sleepMs else -1
        sleepFired = false
        sleepArmedAt = -1
        lastSleepMinute = -1
        status = "running"
        setRunning(true)
        writeSilence(WARM_UP_MS)
        warmUp = true
        soundStarted = false
        cardIndex = s.startIndex.coerceIn(0, s.cards.size - 1)
        startCard(cardIndex)
    }

    // ---- running or not: playing time, the sleep timer, the wake lock and the pause limit follow it ----

    private fun setRunning(running: Boolean) {
        val now = SystemClock.elapsedRealtime()
        if (running) {
            if (runningSince < 0) runningSince = now
            pauseReason = null
            cancelPauseLimit()
            if (wakeLock?.isHeld == false) wakeLock?.acquire(MAX_SESSION_MS)
            if (!hasFocus) requestFocus()
            armSleep()
        } else {
            if (runningSince >= 0) listenedMs += now - runningSince
            runningSince = -1
            disarmSleep()
            // Paused, nothing needs the CPU: let the phone sleep. The pause limit is an alarm, which wakes it.
            wakeLock?.takeIf { it.isHeld }?.release()
            pausedAt = now
            if (status == "paused") schedulePauseLimit()
        }
    }

    private fun listenedNow(): Long = listenedMs + if (runningSince >= 0) SystemClock.elapsedRealtime() - runningSince else 0

    private fun sleepLeft(): Long {
        if (sleepRemainingMs < 0) return -1
        return if (sleepArmedAt >= 0) sleepRemainingMs - (SystemClock.elapsedRealtime() - sleepArmedAt) else sleepRemainingMs
    }

    private fun armSleep() {
        if (sleepRemainingMs < 0 || sleepFired || sleepArmedAt >= 0) return
        sleepArmedAt = SystemClock.elapsedRealtime()
        handler.removeCallbacks(sleepTick)
        handler.post(sleepTick)
    }

    private fun disarmSleep() {
        handler.removeCallbacks(sleepTick)
        if (sleepArmedAt >= 0) {
            sleepRemainingMs = maxOf(0, sleepLeft())
            sleepArmedAt = -1
        }
    }

    private fun setSleep(ms: Long) {
        if (spec == null) return
        disarmSleep()
        sleepRemainingMs = if (ms > 0) ms else -1
        sleepFired = false
        lastSleepMinute = -1
        if (status == "running") armSleep()
        publish()
    }

    private fun alarmIntent(): PendingIntent = PendingIntent.getService(
        this, 9, Intent(this, SessionService::class.java).setAction(ACTION_PAUSE_LIMIT),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    private fun schedulePauseLimit() {
        if (spec == null) return
        // An inexact alarm: it may come a little late in deep sleep, which is fine for this.
        getSystemService(AlarmManager::class.java).setAndAllowWhileIdle(
            AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + PAUSE_LIMIT_MS, alarmIntent(),
        )
    }

    private fun cancelPauseLimit() {
        getSystemService(AlarmManager::class.java).cancel(alarmIntent())
    }

    private fun pauseLimitReached() {
        if (status != "paused") return
        if (SystemClock.elapsedRealtime() - pausedAt < PAUSE_LIMIT_MS - 30_000) {
            schedulePauseLimit()
            return
        }
        endReason = "pause-limit"
        finish("paused for ${PAUSE_LIMIT_MS / 60_000} minutes")
    }

    private fun startCard(i: Int) {
        val s = spec ?: return
        if (i >= s.cards.size) {
            done()
            return
        }
        deleteFiles(current)
        current = emptyList()
        cardIndex = i
        saveResume()
        // Only this card and the next are kept.
        prepared.keys.filter { it != i && it != i + 1 }.forEach { k -> prepared.remove(k)?.let(::deleteFiles) }
        val ready = prepared.remove(i)
        if (ready == null) {
            waitingFor = i
            phase = "prompt"
            publish()
            prepare(i)
            return
        }
        val wasWaiting = waitingFor != null
        waitingFor = null
        current = ready
        val clips = ready.filterIsInstance<Step.Clip>()
        Log.i(TAG, "Card $i starts: ${clips.size} clips (${clips.sumOf { it.file.length() }} bytes), ${ready.size} steps, status $status")
        if (clips.isEmpty()) Log.w(TAG, "Card $i has no audio at all")
        steps.clear()
        steps.addAll(ready)
        prepare(i + 1)
        if (wasWaiting) publish() // no longer preparing
        if (status == "running") next()
    }

    private fun next() {
        if (status != "running" || playing || waitingFor != null) return
        handler.removeCallbacks(stall)
        when (val step = steps.removeFirstOrNull() ?: Step.Advance) {
            is Step.Phase -> {
                phase = step.phase
                publish()
                next()
            }
            is Step.Clip -> if (warmUp) {
                // The session's first sound: wake the output with silence first (see [warmUp]).
                warmUp = false
                steps.addFirst(step)
                play(silenceFile(WARM_UP_MS), 1f)
            } else {
                play(step.file, step.rate)
                if (!soundStarted) {
                    soundStarted = true
                    publish()
                }
            }
            is Step.Silence -> {
                warmUp = false // silence wakes the output as well
                play(silenceFile(step.ms), 1f)
            }
            is Step.Advance -> {
                heard++
                if (sleepFired) {
                    endReason = "sleep"
                    saveResumeAt(cardIndex + 1)
                    finish("sleep timer")
                } else {
                    startCard(cardIndex + 1)
                }
            }
        }
    }

    private fun play(file: File, rate: Float) {
        val p = player ?: return
        try {
            p.reset()
            p.setAudioAttributes(ATTRS)
            p.setDataSource(file.path)
            p.prepare()
            if (rate != 1f) p.playbackParams = p.playbackParams.setSpeed(rate)
            p.start()
            playing = true
            val ms = (p.duration / rate).toLong()
            Log.i(TAG, "Playing ${file.name}: ${file.length()} bytes, ${p.duration} ms, rate $rate")
            stepEndsBy = SystemClock.elapsedRealtime() + ms
            handler.postDelayed(stall, ms + STALL_SLACK_MS)
        } catch (e: Exception) {
            Log.w(TAG, "Cannot play ${file.name}: $e")
            playing = false
            handler.post { next() }
        }
    }

    private fun stepDone() {
        handler.removeCallbacks(stall)
        playing = false
        next()
    }

    private fun pause(reason: String) {
        if (status != "running") return
        status = "paused"
        handler.removeCallbacks(stall)
        if (playing) player?.pause()
        Log.i(TAG, "Paused ($reason), card $cardIndex, playing $playing")
        setRunning(false)
        pauseReason = reason
        publish()
    }

    private fun resume() {
        if (status != "paused") return
        logAudioState("Resume")
        status = "running"
        setRunning(true)
        pausedByFocus = false
        if (playing) {
            player?.start()
            val left = player?.let { it.duration - it.currentPosition }?.toLong() ?: 0
            handler.postDelayed(stall, left + STALL_SLACK_MS)
            publish()
        } else {
            publish()
            next()
        }
    }

    /** Like the browser's jumpToCard: interrupts whatever plays, and a paused session starts playing again. */
    private fun jump(i: Int) {
        val s = spec ?: return
        if (i < 0 || i >= s.cards.size) return
        handler.removeCallbacks(stall)
        if (playing) player?.reset()
        playing = false
        steps.clear()
        if (status == "paused") {
            status = "running"
            setRunning(true)
        }
        startCard(i)
    }

    /** The card again from its start: its prepared steps are still there (they are deleted only once it is left). */
    private fun replay() {
        if (spec == null || current.isEmpty()) return
        handler.removeCallbacks(stall)
        if (playing) player?.reset()
        playing = false
        replayed++
        steps.clear()
        steps.addAll(current)
        if (status == "paused") {
            status = "running"
            setRunning(true)
        }
        publish()
        next()
    }

    /**
     * Tuning's changes while the session plays: the card playing keeps the steps it was built with, and the next
     * card, already prepared with the old settings, is prepared again with the new ones.
     */
    private fun applySettings(settings: JSONObject) {
        val s = spec ?: return
        spec = s.withSettings(settings)
        prepared.remove(cardIndex + 1)?.let(::deleteFiles)
        // A card still being prepared with the old settings is prepared again once it is done (see [prepared]).
        prepare(cardIndex + 1)
        publish()
    }

    private fun done() {
        status = "finished"
        endReason = "finished"
        setRunning(false)
        clearResume()
        publish()
        teardown()
        stopSelfNow()
    }

    private fun finish(reason: String) {
        if (spec == null) {
            stopSelfNow()
            return
        }
        Log.i(TAG, "Session ends: $reason")
        status = "stopped"
        if (endReason == null) endReason = "end"
        setRunning(false)
        publish()
        teardown()
        stopSelfNow()
    }

    private fun teardown() {
        handler.removeCallbacks(stall)
        handler.removeCallbacks(sleepTick)
        cancelPauseLimit()
        player?.release()
        player = null
        playing = false
        synchronized(ttsLock) {
            tts?.stop()
            tts?.shutdown()
            tts = null
        }
        session?.isActive = false
        session?.release()
        session = null
        abandonFocus()
        if (noisyRegistered) try { unregisterReceiver(noisy) } catch (_: IllegalArgumentException) {}
        noisyRegistered = false
        wakeLock?.takeIf { it.isHeld }?.release()
        wakeLock = null
        try { zip?.close() } catch (_: Exception) {}
        zip = null
        steps.clear()
        current = emptyList()
        prepared.clear()
        preparing.clear()
        waitingFor = null
        spec = null
    }

    private fun stopSelfNow() {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        handler.post { if (spec != null) teardown() }
        thread.quitSafely()
        worker.shutdownNow()
        running = false
        super.onDestroy()
    }

    // ---- preparing a card ([worker]'s thread) ----

    private fun prepare(i: Int) {
        val s = spec ?: return
        if (i >= s.cards.size || prepared.containsKey(i) || !preparing.add(i)) return
        worker.execute {
            val built = try {
                build(s, i)
            } catch (e: Exception) {
                Log.w(TAG, "Cannot prepare card $i: $e")
                // A card that can't be prepared is skipped rather than ending the session.
                listOf(Step.Phase("prompt"), Step.Advance)
            }
            handler.post { prepared(s, i, built) }
        }
    }

    private fun prepared(s: SessionSpec, i: Int, built: List<Step>) {
        preparing.remove(i)
        if (spec !== s || (i != cardIndex && i != cardIndex + 1)) {
            deleteFiles(built)
            // Built with settings changed since (Tuning, same deck): again with the new ones. Only now, after its
            // files are gone, since the new build writes the same file names.
            val now = spec
            if (now != null && now.deckId == s.deckId && now.cards === s.cards && (i == cardIndex || i == cardIndex + 1)) prepare(i)
            return
        }
        prepared[i] = built
        if (waitingFor == i) startCard(i)
    }

    private fun build(s: SessionSpec, i: Int): List<Step> {
        val card = s.cards[i]
        val front = Side(card.front, card.frontAudio, s.target)
        val back = Side(card.back, card.backAudio, s.native)
        val (prompt, answer) = if (s.targetFirst) front to back else back to front
        val out = ArrayList<Step>()
        var n = 0
        val promptClips = clips(s, prompt, i, n).also { n += it.size }
        val answerClips = if (s.speakAnswer) clips(s, answer, i, n).also { n += it.size } else emptyList()
        out += Step.Phase("prompt")
        out += promptClips
        silence(s.thinkingMs)?.let {
            out += Step.Phase("think")
            out += it
        }
        out += Step.Phase("answer")
        out += answerClips
        if (s.repeatTarget) {
            // Always the target side (card.front), whichever played first: the point is hearing the language again.
            silence(s.repeatDelayMs)?.let { out += it }
            out += if (s.targetFirst) promptClips else answerClips
        }
        silence(s.pauseMs)?.let {
            out += Step.Phase("rest")
            out += it
        }
        out += Step.Advance
        return out
    }

    private data class Side(val text: String, val audio: List<String>, val voice: SessionSpec.Voice)

    /** Deck audio first; the side's text through text-to-speech when it has none (or TTS is forced). */
    private fun clips(s: SessionSpec, side: Side, card: Int, first: Int): List<Step.Clip> {
        if (!s.forceTts && side.audio.isNotEmpty()) {
            val files = side.audio.mapIndexedNotNull { k, name -> extract(name, File(sessionDir(), "c$card-${first + k}-${safeExt(name)}")) }
            if (files.isNotEmpty()) {
                Log.i(TAG, "Card $card: ${files.size} deck audio files")
                return files.map { Step.Clip(it, s.deckAudioRate) }
            }
            Log.w(TAG, "Card $card: deck audio listed but not extracted (${side.audio})")
        }
        if (side.text.isBlank()) return emptyList()
        val out = File(sessionDir(), "c$card-$first.wav")
        val ok = render(side.text, side.voice, out)
        Log.i(TAG, "Card $card: text-to-speech ${if (ok) "ok, ${out.length()} bytes" else "FAILED"} (${side.voice.lang})")
        return if (ok) listOf(Step.Clip(out, 1f)) else emptyList()
    }

    private fun extract(name: String, out: File): File? {
        val z = zip ?: return null
        val entry = z.getEntry(mediaIndex[name] ?: return null) ?: return null
        z.getInputStream(entry).use { inp -> out.outputStream().use { inp.copyTo(it) } }
        return out
    }

    /** A new engine connection; the worker waits on [ttsReady] for it. The init callback arrives on the main thread. */
    private fun connectTts(): TextToSpeech {
        val ready = CountDownLatch(1)
        ttsReady = ready
        return TextToSpeech(applicationContext) { result ->
            if (result != TextToSpeech.SUCCESS) Log.w(TAG, "Text-to-speech failed to start ($result)")
            else Log.i(TAG, "Text-to-speech ready, engine ${tts?.defaultEngine}")
            ready.countDown()
        }.apply {
            setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(id: String) {}
                override fun onDone(id: String) = rendered(id, true)
                @Deprecated("Deprecated in Java")
                override fun onError(id: String) {
                    Log.w(TAG, "Text-to-speech onError $id")
                    rendered(id, false)
                }
                override fun onError(id: String, code: Int) {
                    Log.w(TAG, "Text-to-speech onError $id code $code")
                    rendered(id, false)
                }
            })
        }
    }

    /**
     * The engine runs in its own process, which Android may kill to free memory (or a force-stop does), and
     * [TextToSpeech] never reconnects by itself: every synthesizeToFile fails from then on, the cards are built with no
     * clips, and the session goes on through its silences with no sound. So a failure that looks like a lost engine
     * (refused or timed out, not an error the engine reported) reconnects and tries once more.
     */
    private fun render(text: String, voice: SessionSpec.Voice, out: File): Boolean {
        val t = tts ?: run {
            Log.w(TAG, "Text-to-speech is null")
            return false
        }
        return when (renderWith(t, text, voice, out)) {
            Rendered.OK -> true
            Rendered.FAILED -> false
            Rendered.LOST -> {
                Log.w(TAG, "Text-to-speech engine lost; reconnecting")
                val again = reconnectTts(t) ?: return false
                val ok = renderWith(again, text, voice, out) == Rendered.OK
                if (!ok) Log.w(TAG, "Text-to-speech still failing after reconnecting: $text")
                ok
            }
        }
    }

    /** Replaces [old] unless the session ended or another render replaced it already; null once the session ended. */
    private fun reconnectTts(old: TextToSpeech): TextToSpeech? = synchronized(ttsLock) {
        val now = tts ?: return null
        if (now !== old) return now
        try { old.shutdown() } catch (_: Exception) {}
        connectTts().also { tts = it }
    }

    private enum class Rendered { OK, FAILED, LOST }

    private fun renderWith(t: TextToSpeech, text: String, voice: SessionSpec.Voice, out: File): Rendered {
        if (!ttsReady.await(10, TimeUnit.SECONDS)) {
            Log.w(TAG, "Text-to-speech not ready after 10 s")
            return Rendered.LOST
        }
        val chosen = voice.voiceName?.let { name -> t.voices?.firstOrNull { it.name == name } }
        if (chosen != null) {
            t.voice = chosen
        } else if (!voice.lang.isNullOrBlank()) {
            t.setLanguage(Locale.forLanguageTag(voice.lang))
        }
        t.setSpeechRate(voice.rate.coerceIn(0.1f, 4f))
        // The browser accepts 0; Android needs a positive pitch.
        t.setPitch(voice.pitch.coerceIn(0.1f, 2f))
        val id = "u" + SystemClock.elapsedRealtimeNanos()
        val latch = CountDownLatch(1)
        val ok = BooleanArray(1)
        rendering[id] = latch to ok
        val queued = t.synthesizeToFile(text, Bundle(), out, id)
        if (queued != TextToSpeech.SUCCESS) {
            rendering.remove(id)
            Log.w(TAG, "synthesizeToFile refused ($queued), engine ${try { t.defaultEngine } catch (e: Exception) { e }}")
            return Rendered.LOST
        }
        val finished = latch.await(RENDER_TIMEOUT_MS, TimeUnit.MILLISECONDS)
        rendering.remove(id)
        if (!finished) {
            Log.w(TAG, "Rendering timed out: $text")
            return Rendered.LOST
        }
        if (!ok[0] || out.length() <= 44) {
            Log.w(TAG, "Rendering failed: ok=${ok[0]}, ${out.length()} bytes")
            return Rendered.FAILED
        }
        return Rendered.OK
    }

    private fun rendered(id: String, ok: Boolean) {
        val (latch, result) = rendering[id] ?: return
        result[0] = ok
        latch.countDown()
    }

    private fun silence(ms: Long): Step.Silence? {
        if (ms <= 0) return null
        writeSilence(ms)
        return Step.Silence(ms)
    }

    private fun deleteFiles(list: List<Step>) {
        // Clips may be shared between steps (the target repeat), so collect first.
        list.filterIsInstance<Step.Clip>().map { it.file }.toSet().forEach { it.delete() }
    }

    // ---- files ----

    private fun sessionDir() = File(cacheDir, "session")

    private fun silenceFile(ms: Long) = File(cacheDir, "silence-$ms.wav")

    /** A mono 16-bit PCM WAV of zeros, [ms] long. */
    @Synchronized
    private fun writeSilence(ms: Long) {
        val file = silenceFile(ms)
        if (file.isFile) return
        val rate = 22_050
        val dataBytes = (rate * ms / 1000).toInt() * 2
        val tmp = File(cacheDir, "silence-$ms.tmp")
        RandomAccessFile(tmp, "rw").use { f ->
            f.setLength(0)
            val h = java.nio.ByteBuffer.allocate(44).order(java.nio.ByteOrder.LITTLE_ENDIAN)
            h.put("RIFF".toByteArray()).putInt(36 + dataBytes).put("WAVE".toByteArray())
            h.put("fmt ".toByteArray()).putInt(16).putShort(1).putShort(1)
            h.putInt(rate).putInt(rate * 2).putShort(2).putShort(16)
            h.put("data".toByteArray()).putInt(dataBytes)
            f.write(h.array())
            f.write(ByteArray(dataBytes))
        }
        tmp.renameTo(file)
    }

    private fun readMediaIndex(z: ZipFile): Map<String, String> {
        val entry = z.getEntry("media") ?: return emptyMap()
        val json = JSONObject(z.getInputStream(entry).use { it.readBytes().toString(Charsets.UTF_8) })
        val out = HashMap<String, String>()
        for (key in json.keys()) out[json.getString(key)] = key
        return out
    }

    private fun safeExt(name: String) = name.substringAfterLast('.', "").lowercase().filter { it.isLetterOrDigit() }.ifEmpty { "bin" }.let { "a.$it" }

    // ---- resume position (written here: the page may be frozen when a card advances) ----

    private fun saveResume() = saveResumeAt(cardIndex)

    /** [i] may be one past the last card only through the sleep timer, which ends after a card: then it's cleared. */
    private fun saveResumeAt(i: Int) {
        val s = spec ?: return
        if (!s.saveProgress) return
        val prefs = getSharedPreferences(PREFS_RESUME, MODE_PRIVATE).edit()
        if (i >= s.cards.size) prefs.remove(s.resumeKey) else prefs.putInt(s.resumeKey, i)
        prefs.apply()
    }

    private fun clearResume() {
        val s = spec ?: return
        getSharedPreferences(PREFS_RESUME, MODE_PRIVATE).edit().remove(s.resumeKey).apply()
    }

    // ---- what the page, the lock screen and the notification see ----

    /** Playing, but with nothing to hear yet: the first sound is still being made, or the card waits for its audio. */
    private fun preparing() = status == "running" && (!soundStarted || waitingFor != null)

    private fun publish() {
        val s = spec
        val total = s?.cards?.size ?: 0
        val left = sleepLeft()
        val json = JSONObject()
            .put("index", cardIndex)
            .put("total", total)
            .put("phase", phase)
            .put("status", status)
            .put("deckId", s?.deckId ?: lastDeckId)
            .put("heard", heard)
            .put("replayed", replayed)
            .put("listenedMs", listenedNow())
            .put("sleepRemainingMs", if (sleepRemainingMs < 0) -1 else maxOf(0, left))
            .put("sleepFired", sleepFired)
            .put("endReason", endReason ?: JSONObject.NULL)
            .put("pauseReason", pauseReason ?: JSONObject.NULL)
            .put("preparing", preparing())
        if (s != null) lastDeckId = s.deckId
        lastState = json.toString()
        try {
            listener?.invoke(json)
        } catch (e: Exception) {
            Log.w(TAG, "Listener failed: $e")
        }
        if (s == null || (status != "running" && status != "paused")) return
        val card = s.cards.getOrNull(cardIndex)
        val promptText = card?.let { if (s.targetFirst) it.front else it.back }.orEmpty()
        val answerText = card?.let { if (s.targetFirst) it.back else it.front }.orEmpty()
        val title = promptText.ifBlank { s.deckName }
        // No position in the deck here (decided 2026-12-17): this session's count, and the sleep timer.
        val counts = "This session: $heard card${if (heard == 1) "" else "s"}" + when {
            sleepRemainingMs < 0 -> ""
            sleepFired -> " · stopping after this card"
            else -> " · stops in ${(maxOf(0, left) + 59_999) / 60_000} min"
        }
        val revealed = phase == "answer" || phase == "rest"
        val subtitle = if (revealed && answerText.isNotBlank()) answerText else counts
        session?.setMetadata(
            MediaMetadataCompat.Builder()
                .putString(MediaMetadataCompat.METADATA_KEY_TITLE, title)
                .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, subtitle)
                .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, s.deckName)
                .putBitmap(MediaMetadataCompat.METADATA_KEY_ART, artwork)
                .build(),
        )
        session?.setPlaybackState(
            PlaybackStateCompat.Builder()
                .setActions(
                    PlaybackStateCompat.ACTION_PLAY or PlaybackStateCompat.ACTION_PAUSE or
                        PlaybackStateCompat.ACTION_PLAY_PAUSE or PlaybackStateCompat.ACTION_SKIP_TO_NEXT or
                        PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS or PlaybackStateCompat.ACTION_STOP,
                )
                // Android 13+ draws the media controls from the session: End is a custom action there.
                .addCustomAction(PlaybackStateCompat.CustomAction.Builder(CUSTOM_END, "End", R.drawable.ic_ctl_end).build())
                .setState(
                    if (status == "running") PlaybackStateCompat.STATE_PLAYING else PlaybackStateCompat.STATE_PAUSED,
                    PlaybackStateCompat.PLAYBACK_POSITION_UNKNOWN,
                    1f,
                )
                .build(),
        )
        notify(mediaNotification(s, title, subtitle))
    }

    private fun baseNotification(deckName: String): NotificationCompat.Builder {
        val open = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_listen)
            .setContentTitle(deckName)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(open)
    }

    private fun mediaNotification(s: SessionSpec, title: String, subtitle: String): Notification {
        val paused = status == "paused"
        return baseNotification(s.deckName)
            .setContentTitle(title)
            .setContentText(subtitle)
            .setSubText(s.deckName)
            .setLargeIcon(artwork)
            .setColor(ACCENT)
            // The same order as on screen: Replay · Pause · Next, and End last, outside the compact row a thumb hits blind.
            .addAction(R.drawable.ic_ctl_replay, "Replay", serviceIntent(ACTION_REPLAY, 4))
            .addAction(
                if (paused) R.drawable.ic_ctl_play else R.drawable.ic_ctl_pause,
                if (paused) "Play" else "Pause",
                serviceIntent(ACTION_TOGGLE, 1),
            )
            .addAction(R.drawable.ic_ctl_next, "Next card", serviceIntent(ACTION_NEXT, 2))
            .addAction(R.drawable.ic_ctl_end, "End", serviceIntent(ACTION_STOP, 3))
            .setStyle(MediaStyle().setMediaSession(session?.sessionToken).setShowActionsInCompactView(0, 1, 2))
            .build()
    }

    private fun serviceIntent(action: String, requestCode: Int): PendingIntent = PendingIntent.getService(
        this, requestCode, Intent(this, SessionService::class.java).setAction(action),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    @android.annotation.SuppressLint("MissingPermission") // checked by areNotificationsEnabled
    private fun notify(n: Notification) {
        val nm = NotificationManagerCompat.from(this)
        if (nm.areNotificationsEnabled()) nm.notify(NOTIFICATION_ID, n)
    }

    private val mediaCallback = object : MediaSessionCompat.Callback() {
        override fun onPlay() = resume()
        override fun onPause() = pause("button")
        override fun onSkipToNext() = jump(cardIndex + 1)
        // Headphones' "previous" (often a triple press) hears the card again.
        override fun onSkipToPrevious() = replay()
        override fun onStop() = finish("stopped from the lock screen")
        override fun onCustomAction(action: String?, extras: Bundle?) {
            if (action == CUSTOM_END) finish("ended from the media controls")
        }
    }

    // ---- the lock screen's artwork: the language tile, the deck's language in its own script on petrol ----

    private var artwork: Bitmap? = null

    private fun tileBitmap(text: String): Bitmap {
        val size = 256
        val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val c = Canvas(bmp)
        val bg = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = ACCENT }
        c.drawRoundRect(RectF(0f, 0f, size.toFloat(), size.toFloat()), 36f, 36f, bg)
        val label = text.ifBlank { "LL" }.take(3)
        val chars = label.codePointCount(0, label.length)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = 0xFFF7C948.toInt()
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            textAlign = Paint.Align.CENTER
            textSize = when {
                chars >= 3 -> 84f
                chars == 2 -> 104f
                else -> 132f
            }
        }
        val y = size / 2f - (paint.descent() + paint.ascent()) / 2
        c.drawText(label, size / 2f, y, paint)
        return bmp
    }

    // ---- other audio: calls pause the session, and headphones coming out pause it ----

    private val noisy = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            handler.post { pause("headphones") }
        }
    }

    private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
        Log.i(TAG, "Audio focus change $change, status $status")
        when (change) {
            AudioManager.AUDIOFOCUS_LOSS -> {
                hasFocus = false
                pausedByFocus = false
                pause("audio")
            }
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
                hasFocus = false
                if (status == "running") {
                    pause("call")
                    pausedByFocus = true
                }
            }
            AudioManager.AUDIOFOCUS_GAIN -> {
                hasFocus = true
                if (pausedByFocus && status == "paused") resume()
            }
            // Ducking: the system lowers the volume itself.
        }
    }

    /** For diagnosing silent sessions: volume, mute, output devices and the engine connection. */
    private fun logAudioState(at: String) {
        try {
            val am = getSystemService(AudioManager::class.java)
            val outs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).joinToString { "${it.type}" }
            Log.i(TAG, "$at: music volume ${am.getStreamVolume(AudioManager.STREAM_MUSIC)}/${am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)}, " +
                "muted ${am.isStreamMute(AudioManager.STREAM_MUSIC)}, mode ${am.mode}, focus held $hasFocus, outputs [$outs], " +
                "card $cardIndex, playing $playing, prepared ${prepared.keys}, tts ${tts != null}")
        } catch (e: Exception) {
            Log.w(TAG, "$at: cannot read audio state: $e")
        }
    }

    private fun requestFocus() {
        val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(ATTRS)
            .setOnAudioFocusChangeListener(focusListener, handler)
            .build()
        focusRequest = req
        val result = getSystemService(AudioManager::class.java).requestAudioFocus(req)
        hasFocus = result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        if (!hasFocus) Log.w(TAG, "Audio focus not granted ($result)")
    }

    private fun abandonFocus() {
        focusRequest?.let { getSystemService(AudioManager::class.java).abandonAudioFocusRequest(it) }
        focusRequest = null
        hasFocus = false
    }

    companion object {
        private const val TAG = "LanguageListen"
        private const val ACTION_START = "com.marcuskivi.languagelisten.START"
        private const val ACTION_TOGGLE = "com.marcuskivi.languagelisten.TOGGLE"
        private const val ACTION_PAUSE = "com.marcuskivi.languagelisten.PAUSE"
        private const val ACTION_RESUME = "com.marcuskivi.languagelisten.RESUME"
        private const val ACTION_NEXT = "com.marcuskivi.languagelisten.NEXT"
        private const val ACTION_JUMP = "com.marcuskivi.languagelisten.JUMP"
        private const val ACTION_STOP = "com.marcuskivi.languagelisten.STOP"
        private const val ACTION_REPLAY = "com.marcuskivi.languagelisten.REPLAY"
        private const val ACTION_SLEEP = "com.marcuskivi.languagelisten.SLEEP"
        private const val ACTION_PAUSE_LIMIT = "com.marcuskivi.languagelisten.PAUSE_LIMIT"
        private const val ACTION_SETTINGS = "com.marcuskivi.languagelisten.SETTINGS"
        private const val CUSTOM_END = "end"
        private const val EXTRA_MS = "ms"
        private const val EXTRA_INDEX = "index"
        private const val CHANNEL = "session"
        private const val NOTIFICATION_ID = 1
        private const val MAX_SESSION_MS = 6 * 60 * 60_000L
        private const val RENDER_TIMEOUT_MS = 15_000L
        private const val STALL_SLACK_MS = 10_000L
        private const val WARM_UP_MS = 300L
        /** A session left paused this long ends by itself, whatever paused it (the place is saved). */
        private const val PAUSE_LIMIT_MS = 10 * 60_000L
        private const val SLEEP_TICK_MS = 1_000L
        /** Petrol, the app's colour (style.css --c-pet). */
        private const val ACCENT = 0xFF0E5A66.toInt()
        const val PREFS_RESUME = "resume"
        private val ATTRS: AudioAttributes = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()

        /** The session to start: too big for an Intent extra (about 1 MB at most), so handed over here. */
        @Volatile
        private var pending: SessionSpec? = null

        /** The NativePlayback plugin's listener while the page exists; called on the session thread. */
        @Volatile
        @JvmStatic
        var listener: ((JSONObject) -> Unit)? = null

        @Volatile
        private var lastState: String? = null

        @Volatile
        private var lastDeckId: String? = null

        /** True while the service exists in this process. */
        @Volatile
        @JvmStatic
        var running = false
            private set

        fun state(): JSONObject =
            lastState?.let { JSONObject(it).put("active", running) } ?: JSONObject().put("active", false).put("status", "idle")

        fun start(context: Context, spec: SessionSpec) {
            pending = spec
            ContextCompat.startForegroundService(context, Intent(context, SessionService::class.java).setAction(ACTION_START))
        }

        private fun command(context: Context, action: String, extra: Int? = null) {
            if (!running) return
            val intent = Intent(context, SessionService::class.java).setAction(action)
            if (extra != null) intent.putExtra(EXTRA_INDEX, extra)
            context.startService(intent)
        }

        fun pause(context: Context) = command(context, ACTION_PAUSE)
        fun resume(context: Context) = command(context, ACTION_RESUME)
        fun stop(context: Context) = command(context, ACTION_STOP)
        fun jump(context: Context, index: Int) = command(context, ACTION_JUMP, index)
        fun replay(context: Context) = command(context, ACTION_REPLAY)

        /** Tuning's settings for the session playing; handed over here like [pending], applied on the session thread. */
        @Volatile
        private var pendingSettings: JSONObject? = null

        fun updateSettings(context: Context, settings: JSONObject) {
            if (!running) return
            pendingSettings = settings
            context.startService(Intent(context, SessionService::class.java).setAction(ACTION_SETTINGS))
        }

        fun sleep(context: Context, ms: Long) {
            if (!running) return
            context.startService(
                Intent(context, SessionService::class.java).setAction(ACTION_SLEEP).putExtra(EXTRA_MS, ms),
            )
        }

        fun ensureChannel(context: Context) {
            context.getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(CHANNEL, "Listening session", NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) },
            )
        }
    }
}
