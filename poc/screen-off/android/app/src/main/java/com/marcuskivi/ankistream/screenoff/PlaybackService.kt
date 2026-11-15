package com.marcuskivi.ankistream.screenoff

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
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
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import java.io.File
import java.io.RandomAccessFile
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * The whole proof of concept: a `mediaPlayback` foreground service that loops "rounds" of
 * speech rendered on demand with [TextToSpeech.synthesizeToFile] and gaps of real silence (WAV files of zeros),
 * all played through one [MediaPlayer]. Nothing here depends on the WebView or its JavaScript, which Android
 * throttles or freezes with the screen off; the web page only starts, stops and reads the log.
 *
 * Each round starts with "Round N, HH:MM" rendered at that moment, so a listener hears that synthesis is still
 * live, then three Swedish sentences, each followed by a thinking gap, the English answer and a pause.
 *
 * Every step has a watchdog, and the log and counters are written to files (not just memory), so a process kill
 * still shows: the log stops without an end reason.
 */
class PlaybackService : Service() {
    private sealed class Step {
        data class Say(val text: String, val locale: Locale) : Step()
        data class Silence(val ms: Long) : Step()
    }

    private lateinit var thread: HandlerThread
    private lateinit var handler: Handler
    private var tts: TextToSpeech? = null
    private var player: MediaPlayer? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var focusRequest: AudioFocusRequest? = null

    private var active = false
    private var thinkMs = 3000L
    private var pauseMs = 2000L
    private val queue = ArrayDeque<Step>()
    private var round = 0
    private var utteranceSeq = 0
    private var pendingUtterance: String? = null
    private var synthStartedAt = 0L
    private var stepStartedAt = 0L
    private var stepExpectedMs = 0L
    private var roundMaxSynth = 0L
    private var roundMaxOverrun = 0L
    private var startedAtWall = 0L

    private val stallWatchdog = Runnable {
        error("playback stalled (no completion ${STALL_SLACK_MS / 1000} s after the expected end)")
        next()
    }
    private val synthWatchdog = Runnable {
        if (pendingUtterance != null) {
            pendingUtterance = null
            error("speech rendering timed out after ${SYNTH_TIMEOUT_MS / 1000} s")
            next()
        }
    }

    override fun onCreate() {
        super.onCreate()
        thread = HandlerThread("screen-off-poc").apply { start() }
        handler = Handler(thread.looper)
        running = true
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> {
                // startForeground must come promptly after startForegroundService, so before any work.
                if (!goForeground()) return START_NOT_STICKY
                val think = intent.getLongExtra(EXTRA_THINK_MS, 3000L)
                val pause = intent.getLongExtra(EXTRA_PAUSE_MS, 2000L)
                handler.post { begin(think, pause) }
            }
            ACTION_STOP -> handler.post { finish("stopped") }
            else -> stopSelf()
        }
        // Not sticky on purpose: if Android kills the process, the test should show that, not quietly restart.
        return START_NOT_STICKY
    }

    private fun goForeground(): Boolean {
        ensureChannel(this)
        return try {
            val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK else 0
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification("Starting…"), type)
            true
        } catch (e: Exception) {
            log(this, "ERROR cannot enter the foreground: $e")
            stopSelf()
            false
        }
    }

    // ---- the loop (all on [handler]'s thread) ----

    private fun begin(think: Long, pause: Long) {
        if (active) return
        active = true
        thinkMs = think
        pauseMs = pause
        round = 0
        queue.clear()
        startedAtWall = System.currentTimeMillis()
        resetLog(this)
        Status.reset(this, startedAtWall)
        val pm = getSystemService(PowerManager::class.java)
        log(this, "start: think ${think} ms, pause ${pause} ms; battery optimisation " +
            if (pm.isIgnoringBatteryOptimizations(packageName)) "off for this app" else "ON for this app (the default)")

        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "AnkiStreamPoc:playback").apply {
            setReferenceCounted(false)
            acquire(MAX_SESSION_MS) // bounded, so a bug can never hold it forever
        }
        requestFocus()
        writeSilence(thinkMs)
        writeSilence(pauseMs)

        player = MediaPlayer().apply {
            setAudioAttributes(ATTRS)
            setWakeMode(this@PlaybackService, PowerManager.PARTIAL_WAKE_LOCK)
            // Created on this thread, which has a looper, so the callbacks arrive here too.
            setOnCompletionListener { onStepDone() }
            setOnErrorListener { _, what, extra ->
                error("MediaPlayer error $what/$extra")
                handler.post { next() }
                true
            }
        }

        // The init callback arrives on the main thread.
        tts = TextToSpeech(applicationContext) { status ->
            handler.post {
                if (status != TextToSpeech.SUCCESS) {
                    error("text-to-speech engine failed to start ($status)")
                    finish("no TTS engine")
                    return@post
                }
                val t = tts ?: return@post
                log(this, "TTS engine: ${t.defaultEngine}")
                t.setAudioAttributes(ATTRS)
                t.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                    override fun onStart(id: String) {}
                    override fun onDone(id: String) { handler.post { onRendered(id, null) } }
                    @Deprecated("Deprecated in Java")
                    override fun onError(id: String) { handler.post { onRendered(id, "error") } }
                    override fun onError(id: String, code: Int) { handler.post { onRendered(id, "error $code") } }
                })
                next()
            }
        }
    }

    private fun next() {
        if (!active) return
        handler.removeCallbacks(stallWatchdog)
        if (queue.isEmpty()) enqueueRound()
        when (val step = queue.removeFirst()) {
            is Step.Say -> render(step)
            is Step.Silence -> play(silenceFile(step.ms), step.ms)
        }
    }

    private fun enqueueRound() {
        if (round > 0) endOfRound()
        round++
        roundMaxSynth = 0
        roundMaxOverrun = 0
        val time = SimpleDateFormat("HH mm", Locale.UK).format(Date())
        queue.add(Step.Say("Round $round. $time.", Locale.UK))
        queue.add(Step.Silence(pauseMs))
        for ((sv, en) in SENTENCES) {
            queue.add(Step.Say(sv, SWEDISH))
            queue.add(Step.Silence(thinkMs))
            queue.add(Step.Say(en, Locale.UK))
            queue.add(Step.Silence(pauseMs))
        }
        val minutes = (System.currentTimeMillis() - startedAtWall) / 60_000
        notify(notification("Round $round · $minutes min"))
    }

    private fun endOfRound() {
        val screen = if (getSystemService(PowerManager::class.java).isInteractive) "screen ON" else "screen off"
        log(this, "round $round done · $screen · slowest render ${roundMaxSynth} ms · worst overrun ${roundMaxOverrun} ms")
        Status.round(this, round)
    }

    private fun render(step: Step.Say) {
        val t = tts ?: return
        val r = t.setLanguage(step.locale)
        if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) {
            error("no voice for ${step.locale} (install it in the phone's TTS settings)")
        }
        val id = "u${++utteranceSeq}"
        pendingUtterance = id
        synthStartedAt = SystemClock.elapsedRealtime()
        val result = t.synthesizeToFile(step.text, Bundle(), speechFile(), id)
        if (result != TextToSpeech.SUCCESS) {
            pendingUtterance = null
            error("synthesizeToFile refused the request")
            next()
            return
        }
        handler.postDelayed(synthWatchdog, SYNTH_TIMEOUT_MS)
    }

    private fun onRendered(id: String, failure: String?) {
        if (id != pendingUtterance) return
        pendingUtterance = null
        handler.removeCallbacks(synthWatchdog)
        if (failure != null) {
            error("speech rendering failed ($failure)")
            next()
            return
        }
        val ms = SystemClock.elapsedRealtime() - synthStartedAt
        roundMaxSynth = maxOf(roundMaxSynth, ms)
        Status.synth(this, ms)
        if (ms > SLOW_SYNTH_MS) log(this, "slow render: $ms ms")
        play(speechFile(), null)
    }

    /** Plays [file]; [expectedMs] is the silence length, or null to use the file's own duration. */
    private fun play(file: File, expectedMs: Long?) {
        val p = player ?: return
        try {
            p.reset()
            p.setAudioAttributes(ATTRS)
            p.setDataSource(file.path)
            p.prepare()
            stepExpectedMs = expectedMs ?: p.duration.toLong()
            stepStartedAt = SystemClock.elapsedRealtime()
            p.start()
            handler.postDelayed(stallWatchdog, stepExpectedMs + STALL_SLACK_MS)
        } catch (e: Exception) {
            error("cannot play ${file.name}: $e")
            handler.post { next() }
        }
    }

    private fun onStepDone() {
        handler.removeCallbacks(stallWatchdog)
        val overrun = SystemClock.elapsedRealtime() - stepStartedAt - stepExpectedMs
        roundMaxOverrun = maxOf(roundMaxOverrun, overrun)
        Status.step(this, overrun)
        if (overrun > LATE_STEP_MS) log(this, "step ran ${overrun} ms long")
        next()
    }

    private fun error(message: String) {
        log(this, "ERROR $message")
        Status.error(this)
    }

    private fun finish(reason: String) {
        if (!active) {
            stopSelf()
            return
        }
        active = false
        if (round > 0) endOfRound()
        handler.removeCallbacks(stallWatchdog)
        handler.removeCallbacks(synthWatchdog)
        tts?.stop()
        tts?.shutdown()
        tts = null
        player?.release()
        player = null
        abandonFocus()
        wakeLock?.takeIf { it.isHeld }?.release()
        wakeLock = null
        log(this, "end: $reason")
        Status.end(this, reason)
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        if (active) {
            // quitSafely below still runs messages already due, so this one gets through.
            handler.post { finish("service destroyed") }
        }
        thread.quitSafely()
        running = false
        super.onDestroy()
    }

    // ---- audio focus: only logged, so the test shows what took it ----

    private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
        val what = when (change) {
            AudioManager.AUDIOFOCUS_GAIN -> "gained"
            AudioManager.AUDIOFOCUS_LOSS -> "lost"
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> "lost for a moment"
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> "ducked"
            else -> "changed ($change)"
        }
        log(this, "audio focus $what (ignored by the PoC)")
    }

    private fun requestFocus() {
        val am = getSystemService(AudioManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(ATTRS)
                .setOnAudioFocusChangeListener(focusListener, handler)
                .build()
            focusRequest = req
            am.requestAudioFocus(req)
        } else {
            @Suppress("DEPRECATION")
            am.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN)
        }
    }

    private fun abandonFocus() {
        val am = getSystemService(AudioManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            focusRequest?.let { am.abandonAudioFocusRequest(it) }
        } else {
            @Suppress("DEPRECATION")
            am.abandonAudioFocus(focusListener)
        }
        focusRequest = null
    }

    // ---- files ----

    // One file is enough: the next render starts only after the player has finished with it.
    private fun speechFile() = File(cacheDir, "speech.wav")

    private fun silenceFile(ms: Long) = File(cacheDir, "silence-$ms.wav")

    /** A mono 16-bit PCM WAV of zeros, [ms] long. */
    private fun writeSilence(ms: Long) {
        val file = silenceFile(ms)
        if (file.isFile) return
        val rate = 22_050
        val dataBytes = (rate * ms / 1000).toInt() * 2
        RandomAccessFile(file, "rw").use { f ->
            f.setLength(0)
            val h = java.nio.ByteBuffer.allocate(44).order(java.nio.ByteOrder.LITTLE_ENDIAN)
            h.put("RIFF".toByteArray()).putInt(36 + dataBytes).put("WAVE".toByteArray())
            h.put("fmt ".toByteArray()).putInt(16).putShort(1).putShort(1)
            h.putInt(rate).putInt(rate * 2).putShort(2).putShort(16)
            h.put("data".toByteArray()).putInt(dataBytes)
            f.write(h.array())
            f.write(ByteArray(dataBytes))
        }
    }

    // ---- notification ----

    private fun notification(text: String): Notification {
        val open = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val stop = PendingIntent.getService(
            this, 1, Intent(this, PlaybackService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle("Screen-off PoC")
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(open)
            .addAction(0, "Stop", stop)
            .build()
    }

    @android.annotation.SuppressLint("MissingPermission") // checked by areNotificationsEnabled
    private fun notify(n: Notification) {
        val nm = NotificationManagerCompat.from(this)
        if (nm.areNotificationsEnabled()) nm.notify(NOTIFICATION_ID, n)
    }

    companion object {
        const val ACTION_START = "com.marcuskivi.ankistream.screenoff.START"
        const val ACTION_STOP = "com.marcuskivi.ankistream.screenoff.STOP"
        const val EXTRA_THINK_MS = "thinkMs"
        const val EXTRA_PAUSE_MS = "pauseMs"
        private const val CHANNEL = "playback"
        private const val NOTIFICATION_ID = 1
        private const val MAX_SESSION_MS = 4 * 60 * 60_000L
        private const val SYNTH_TIMEOUT_MS = 15_000L
        private const val STALL_SLACK_MS = 10_000L
        private const val SLOW_SYNTH_MS = 1_500L
        private const val LATE_STEP_MS = 500L
        private val SWEDISH = Locale("sv", "SE")
        private val ATTRS: AudioAttributes = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()

        private val SENTENCES = listOf(
            "Jag dricker kaffe varje morgon." to "I drink coffee every morning.",
            "Var ligger tågstationen?" to "Where is the train station?",
            "Vi ses i morgon." to "See you tomorrow.",
        )

        /** True while the service exists in this process. */
        @Volatile
        @JvmStatic
        var running = false
            private set

        fun start(context: Context, thinkMs: Long, pauseMs: Long) {
            ContextCompat.startForegroundService(
                context,
                Intent(context, PlaybackService::class.java)
                    .setAction(ACTION_START)
                    .putExtra(EXTRA_THINK_MS, thinkMs)
                    .putExtra(EXTRA_PAUSE_MS, pauseMs),
            )
        }

        fun stop(context: Context) {
            if (running) context.startService(Intent(context, PlaybackService::class.java).setAction(ACTION_STOP))
        }

        fun ensureChannel(context: Context) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            context.getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(CHANNEL, "Playback", NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) },
            )
        }

        // ---- the log: a file, so it survives the process ----

        private fun logFile(context: Context) = File(context.filesDir, "poc-log.txt")

        fun resetLog(context: Context) {
            logFile(context).writeText("")
        }

        @Synchronized
        fun log(context: Context, line: String) {
            val time = SimpleDateFormat("HH:mm:ss", Locale.UK).format(Date())
            logFile(context).appendText("$time $line\n")
        }

        fun readLog(context: Context): String = logFile(context).takeIf { it.isFile }?.readText() ?: ""
    }
}

/** Counters in SharedPreferences, so they outlive a killed process. */
object Status {
    private fun prefs(c: Context) = c.getSharedPreferences("status", Context.MODE_PRIVATE)

    fun reset(c: Context, startedAt: Long) {
        prefs(c).edit().clear()
            .putBoolean("running", true)
            .putLong("startedAt", startedAt)
            .putLong("lastBeatAt", startedAt)
            .apply()
    }

    private fun beat(c: Context, edit: (android.content.SharedPreferences.Editor, android.content.SharedPreferences) -> Unit) {
        val p = prefs(c)
        val e = p.edit().putLong("lastBeatAt", System.currentTimeMillis())
        edit(e, p)
        e.apply()
    }

    fun synth(c: Context, ms: Long) = beat(c) { e, p -> e.putLong("maxSynthMs", maxOf(ms, p.getLong("maxSynthMs", 0))) }

    fun step(c: Context, overrunMs: Long) = beat(c) { e, p ->
        e.putInt("steps", p.getInt("steps", 0) + 1)
        e.putLong("maxOverrunMs", maxOf(overrunMs, p.getLong("maxOverrunMs", 0)))
    }

    fun round(c: Context, n: Int) = beat(c) { e, _ -> e.putInt("rounds", n) }

    fun error(c: Context) = beat(c) { e, p -> e.putInt("errors", p.getInt("errors", 0) + 1) }

    fun end(c: Context, reason: String) = beat(c) { e, _ ->
        e.putBoolean("running", false).putString("endReason", reason).putLong("endedAt", System.currentTimeMillis())
    }

    fun json(c: Context): org.json.JSONObject {
        val p = prefs(c)
        return org.json.JSONObject()
            .put("running", p.getBoolean("running", false))
            .put("startedAt", p.getLong("startedAt", 0))
            .put("lastBeatAt", p.getLong("lastBeatAt", 0))
            .put("endedAt", p.getLong("endedAt", 0))
            .put("endReason", p.getString("endReason", null) ?: org.json.JSONObject.NULL)
            .put("rounds", p.getInt("rounds", 0))
            .put("steps", p.getInt("steps", 0))
            .put("maxSynthMs", p.getLong("maxSynthMs", 0))
            .put("maxOverrunMs", p.getLong("maxOverrunMs", 0))
            .put("errors", p.getInt("errors", 0))
    }
}
