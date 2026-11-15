package com.marcuskivi.languagelisten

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
    val cards: List<CardSpec>,
    val startIndex: Int,
    val saveProgress: Boolean,
    val targetFirst: Boolean,
    /** False for the 'target-only' direction: the answer is shown on the page and lock screen, never spoken. */
    val speakAnswer: Boolean,
    val thinkingMs: Long,
    val pauseMs: Long,
    val repeatTarget: Boolean,
    val repeatDelayMs: Long,
    val forceTts: Boolean,
    val deckAudioRate: Float,
    val target: Voice,
    val native: Voice,
) {
    data class Voice(val lang: String?, val voiceName: String?, val rate: Float, val pitch: Float)
}

/**
 * The listening session on Android: a `mediaPlayback` foreground service that runs the whole session itself,
 * so it keeps going with the screen off while the WebView is frozen. It mirrors the browser's run loop in
 * session/manager.js step for step: prompt, thinking gap, answer, optional repeat of the target side, pause.
 *
 * Proven by the screen-off proof of concept (poc/screen-off, 81 minutes untouched with the screen off): speech is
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
    private var tts: TextToSpeech? = null
    @Volatile private var ttsReady = CountDownLatch(1)
    private val rendering = ConcurrentHashMap<String, Pair<CountDownLatch, BooleanArray>>()
    private var player: MediaPlayer? = null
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
            ACTION_TOGGLE -> handler.post { if (status == "paused") resume() else pause() }
            ACTION_PAUSE -> handler.post { pause() }
            ACTION_RESUME -> handler.post { resume() }
            ACTION_NEXT -> handler.post { jump(cardIndex + 1) }
            ACTION_JUMP -> {
                val i = intent.getIntExtra(EXTRA_INDEX, -1)
                handler.post { jump(i) }
            }
            ACTION_STOP -> handler.post { finish("stopped") }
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
        // The init callback arrives on the main thread; the worker waits for it.
        val ready = CountDownLatch(1)
        ttsReady = ready
        tts = TextToSpeech(applicationContext) { result ->
            if (result != TextToSpeech.SUCCESS) Log.w(TAG, "Text-to-speech failed to start ($result)")
            ready.countDown()
        }.apply {
            setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(id: String) {}
                override fun onDone(id: String) = rendered(id, true)
                @Deprecated("Deprecated in Java")
                override fun onError(id: String) = rendered(id, false)
                override fun onError(id: String, code: Int) = rendered(id, false)
            })
        }

        status = "running"
        cardIndex = s.startIndex.coerceIn(0, s.cards.size - 1)
        startCard(cardIndex)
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
        waitingFor = null
        current = ready
        steps.clear()
        steps.addAll(ready)
        prepare(i + 1)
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
            is Step.Clip -> play(step.file, step.rate)
            is Step.Silence -> play(silenceFile(step.ms), 1f)
            is Step.Advance -> startCard(cardIndex + 1)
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

    private fun pause() {
        if (status != "running") return
        status = "paused"
        handler.removeCallbacks(stall)
        if (playing) player?.pause()
        publish()
    }

    private fun resume() {
        if (status != "paused") return
        status = "running"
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
        if (status == "paused") status = "running"
        startCard(i)
    }

    private fun done() {
        status = "finished"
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
        publish()
        teardown()
        stopSelfNow()
    }

    private fun teardown() {
        handler.removeCallbacks(stall)
        player?.release()
        player = null
        playing = false
        tts?.stop()
        tts?.shutdown()
        tts = null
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
        silence(s.thinkingMs)?.let { out += it }
        out += Step.Phase("answer")
        out += answerClips
        if (s.repeatTarget) {
            // Always the target side (card.front), whichever played first: the point is hearing the language again.
            silence(s.repeatDelayMs)?.let { out += it }
            out += if (s.targetFirst) promptClips else answerClips
        }
        silence(s.pauseMs)?.let { out += it }
        out += Step.Advance
        return out
    }

    private data class Side(val text: String, val audio: List<String>, val voice: SessionSpec.Voice)

    /** Deck audio first; the side's text through text-to-speech when it has none (or TTS is forced). */
    private fun clips(s: SessionSpec, side: Side, card: Int, first: Int): List<Step.Clip> {
        if (!s.forceTts && side.audio.isNotEmpty()) {
            val files = side.audio.mapIndexedNotNull { k, name -> extract(name, File(sessionDir(), "c$card-${first + k}-${safeExt(name)}")) }
            if (files.isNotEmpty()) return files.map { Step.Clip(it, s.deckAudioRate) }
        }
        if (side.text.isBlank()) return emptyList()
        val out = File(sessionDir(), "c$card-$first.wav")
        return if (render(side.text, side.voice, out)) listOf(Step.Clip(out, 1f)) else emptyList()
    }

    private fun extract(name: String, out: File): File? {
        val z = zip ?: return null
        val entry = z.getEntry(mediaIndex[name] ?: return null) ?: return null
        z.getInputStream(entry).use { inp -> out.outputStream().use { inp.copyTo(it) } }
        return out
    }

    private fun render(text: String, voice: SessionSpec.Voice, out: File): Boolean {
        if (!ttsReady.await(10, TimeUnit.SECONDS)) return false
        val t = tts ?: return false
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
        if (t.synthesizeToFile(text, Bundle(), out, id) != TextToSpeech.SUCCESS) {
            rendering.remove(id)
            return false
        }
        val finished = latch.await(RENDER_TIMEOUT_MS, TimeUnit.MILLISECONDS)
        rendering.remove(id)
        if (!finished) Log.w(TAG, "Rendering timed out: $text")
        return finished && ok[0] && out.length() > 44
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

    private fun saveResume() {
        val s = spec ?: return
        if (!s.saveProgress) return
        getSharedPreferences(PREFS_RESUME, MODE_PRIVATE).edit().putInt(s.deckId, cardIndex).apply()
    }

    private fun clearResume() {
        val s = spec ?: return
        getSharedPreferences(PREFS_RESUME, MODE_PRIVATE).edit().remove(s.deckId).apply()
    }

    // ---- what the page, the lock screen and the notification see ----

    private fun publish() {
        val s = spec
        val total = s?.cards?.size ?: 0
        val json = JSONObject()
            .put("index", cardIndex)
            .put("total", total)
            .put("phase", phase)
            .put("status", status)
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
        val title = promptText.ifBlank { "Card ${cardIndex + 1}" }
        val subtitle = if (phase == "answer" && answerText.isNotBlank()) answerText else "Card ${cardIndex + 1} of $total"
        session?.setMetadata(
            MediaMetadataCompat.Builder()
                .putString(MediaMetadataCompat.METADATA_KEY_TITLE, title)
                .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, subtitle)
                .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, s.deckName)
                .build(),
        )
        session?.setPlaybackState(
            PlaybackStateCompat.Builder()
                .setActions(
                    PlaybackStateCompat.ACTION_PLAY or PlaybackStateCompat.ACTION_PAUSE or
                        PlaybackStateCompat.ACTION_PLAY_PAUSE or PlaybackStateCompat.ACTION_SKIP_TO_NEXT or
                        PlaybackStateCompat.ACTION_STOP,
                )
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
            .addAction(
                if (paused) android.R.drawable.ic_media_play else android.R.drawable.ic_media_pause,
                if (paused) "Play" else "Pause",
                serviceIntent(ACTION_TOGGLE, 1),
            )
            .addAction(android.R.drawable.ic_media_next, "Next card", serviceIntent(ACTION_NEXT, 2))
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop", serviceIntent(ACTION_STOP, 3))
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
        override fun onPause() = pause()
        override fun onSkipToNext() = jump(cardIndex + 1)
        override fun onStop() = finish("stopped from the lock screen")
    }

    // ---- other audio: calls pause the session, and headphones coming out pause it ----

    private val noisy = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            handler.post { pause() }
        }
    }

    private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
        when (change) {
            AudioManager.AUDIOFOCUS_LOSS -> {
                pausedByFocus = false
                pause()
            }
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> if (status == "running") {
                pause()
                pausedByFocus = true
            }
            AudioManager.AUDIOFOCUS_GAIN -> if (pausedByFocus && status == "paused") resume()
            // Ducking: the system lowers the volume itself.
        }
    }

    private fun requestFocus() {
        val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(ATTRS)
            .setOnAudioFocusChangeListener(focusListener, handler)
            .build()
        focusRequest = req
        getSystemService(AudioManager::class.java).requestAudioFocus(req)
    }

    private fun abandonFocus() {
        focusRequest?.let { getSystemService(AudioManager::class.java).abandonAudioFocusRequest(it) }
        focusRequest = null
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
        private const val EXTRA_INDEX = "index"
        private const val CHANNEL = "session"
        private const val NOTIFICATION_ID = 1
        private const val MAX_SESSION_MS = 6 * 60 * 60_000L
        private const val RENDER_TIMEOUT_MS = 15_000L
        private const val STALL_SLACK_MS = 10_000L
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

        fun ensureChannel(context: Context) {
            context.getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(CHANNEL, "Listening session", NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) },
            )
        }
    }
}
