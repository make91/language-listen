package com.marcuskivi.languagelisten

import android.content.Context
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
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
        val tmp = File(dir(context), "incoming.tmp")
        val digest = MessageDigest.getInstance("SHA-256")
        val input = context.contentResolver.openInputStream(uri) ?: error("Cannot open the chosen file")
        input.use { inp ->
            tmp.outputStream().use { out ->
                val buf = ByteArray(1 shl 16)
                while (true) {
                    val n = inp.read(buf)
                    if (n < 0) break
                    digest.update(buf, 0, n)
                    out.write(buf, 0, n)
                }
            }
        }
        val id = digest.digest().joinToString("") { "%02x".format(it) }
        val target = File(dir(context), "$id.apkg")
        if (target.isFile) tmp.delete() else if (!tmp.renameTo(target)) error("Cannot store the deck")
        return id
    }

    fun remember(context: Context, deckId: String, name: String, cardCount: Int) {
        if (file(context, deckId) == null) return
        File(dir(context), "$deckId.json").writeText(
            JSONObject().put("name", name).put("cardCount", cardCount).put("lastOpened", System.currentTimeMillis()).toString(),
        )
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
    }
}
