package com.marcuskivi.languagelisten

import android.content.Context
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.File
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * The decks the app has been given, as copies in its own storage: `files/decks/<sha256>.apkg`, plus a small
 * `<sha256>.json` with the name and card count for the Recent decks list.
 *
 * A copy, not a remembered content URI, because [SessionService] reads clips out of the deck with [java.util.zip.ZipFile],
 * which needs a real file, and must keep doing so with the screen off and the page frozen. The name is the file's
 * SHA-256, the same content hash the page computes as `deckHash` (anki/parser.js), so picking the same deck twice
 * reuses one copy and keeps one resume position.
 */
object DeckStore {
    private fun dir(context: Context) = File(context.filesDir, "decks").apply { mkdirs() }

    fun file(context: Context, deckId: String): File? {
        if (!deckId.matches(Regex("[0-9a-f]{64}"))) return null
        return File(dir(context), "$deckId.apkg").takeIf { it.isFile }
    }

    /** Copies [uri] in while hashing it; returns the deck id (its SHA-256 in hex). Slow for big decks: not on the main thread. */
    fun import(context: Context, uri: Uri): String {
        val input = context.contentResolver.openInputStream(uri) ?: error("Cannot open the chosen file")
        val (id, tmp) = BufferedInputStream(input).use { buffered ->
            if (!looksLikeZip(buffered)) throw NotADeck()
            copyIn(context, buffered)
        }
        return keep(context, id, tmp)
    }

    /** A file that isn't an Anki deck: one opened from another app may be any file at all (see the manifest). */
    class NotADeck : Exception("Not an Anki deck file")

    /** An .apkg is a zip file, which starts "PK\u0003\u0004"; checked before anything is copied. */
    private fun looksLikeZip(input: BufferedInputStream): Boolean {
        input.mark(4)
        val head = ByteArray(4)
        var read = 0
        while (read < 4) {
            val n = input.read(head, read, 4 - read)
            if (n < 0) break
            read += n
        }
        input.reset()
        return read == 4 && head[0] == 0x50.toByte() && head[1] == 0x4B.toByte() && head[2] == 3.toByte() && head[3] == 4.toByte()
    }

    /**
     * Downloads a catalogue deck (DECK-CATALOGUE.md) into the store. The SHA-256 the index gives must match, so a
     * truncated or tampered file is never stored. A deck already here is not downloaded again. Not on the main thread.
     */
    fun download(context: Context, url: String, expected: String): String {
        require(expected.matches(Regex("[0-9a-f]{64}"))) { "Bad hash in the deck list" }
        require(url.startsWith("https://")) { "Not an https address" }
        if (file(context, expected) != null) return expected
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.connectTimeout = 15_000
        conn.readTimeout = 30_000
        try {
            if (conn.responseCode != HttpURLConnection.HTTP_OK) error("The server answered ${conn.responseCode}")
            val (id, tmp) = conn.inputStream.use { copyIn(context, it) }
            if (id != expected) {
                tmp.delete()
                error("The downloaded file is not the expected one")
            }
            return keep(context, id, tmp)
        } finally {
            conn.disconnect()
        }
    }

    /** Streams [input] into a temporary file in the store while hashing it. A failed copy leaves nothing behind. */
    private fun copyIn(context: Context, input: InputStream): Pair<String, File> {
        val tmp = File.createTempFile("incoming", ".tmp", dir(context))
        val digest = MessageDigest.getInstance("SHA-256")
        try {
            tmp.outputStream().use { out ->
                val buf = ByteArray(1 shl 16)
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    digest.update(buf, 0, n)
                    out.write(buf, 0, n)
                }
            }
        } catch (e: Exception) {
            tmp.delete()
            throw e
        }
        return digest.digest().joinToString("") { "%02x".format(it) } to tmp
    }

    private fun keep(context: Context, id: String, tmp: File): String {
        val target = File(dir(context), "$id.apkg")
        if (target.isFile) tmp.delete() else if (!tmp.renameTo(target)) error("Cannot store the deck")
        return id
    }

    /**
     * Writes the Recent decks entry. [packId] marks a catalogue deck, so a newer version in the index can be offered as
     * an update; when it isn't given (reopening from Recent decks), an earlier one is kept.
     */
    fun remember(context: Context, deckId: String, name: String, cardCount: Int, packId: String? = null) {
        if (file(context, deckId) == null) return
        val meta = File(dir(context), "$deckId.json")
        val pack = packId ?: runCatching { JSONObject(meta.readText()).optString("packId") }.getOrNull()?.ifBlank { null }
        val json = JSONObject().put("name", name).put("cardCount", cardCount).put("lastOpened", System.currentTimeMillis())
        if (pack != null) json.put("packId", pack)
        meta.writeText(json.toString())
    }

    /** Remembered decks, most recently opened first. A copy that was never remembered (parse failed) is not listed. */
    fun list(context: Context): JSONArray {
        val rows = dir(context).listFiles { f -> f.name.endsWith(".json") }.orEmpty().mapNotNull { meta ->
            val id = meta.name.removeSuffix(".json")
            val apkg = file(context, id) ?: return@mapNotNull null
            try {
                JSONObject(meta.readText()).put("deckId", id).put("bytes", apkg.length())
            } catch (_: Exception) {
                null
            }
        }.sortedByDescending { it.optLong("lastOpened") }
        return JSONArray(rows)
    }

    fun remove(context: Context, deckId: String) {
        if (!deckId.matches(Regex("[0-9a-f]{64}"))) return
        File(dir(context), "$deckId.apkg").delete()
        File(dir(context), "$deckId.json").delete()
    }

    /** Copies that were never remembered (the page could not parse them): removed, so they don't pile up. */
    fun pruneUnremembered(context: Context, keep: String? = null) {
        for (f in dir(context).listFiles { f -> f.name.endsWith(".apkg") }.orEmpty()) {
            val id = f.name.removeSuffix(".apkg")
            if (id != keep && !File(dir(context), "$id.json").isFile) f.delete()
        }
        // Temporary files of a copy or download the app was killed in the middle of.
        for (f in dir(context).listFiles { f -> f.name.endsWith(".tmp") }.orEmpty()) {
            if (System.currentTimeMillis() - f.lastModified() > 60 * 60 * 1000) f.delete()
        }
    }
}
