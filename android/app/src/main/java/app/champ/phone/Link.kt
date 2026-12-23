package app.champ.phone

import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.UUID
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/** Where chartApp is and the key that signs for it. */
data class Pairing(val base: String, val key: String) {
    companion object {
        private val KEY = Regex("[A-Z2-9]{16,40}")

        /**
         * address: https://thinkpad.tail1234.ts.net, http://thinkpad:3456,
         * thinkpad.tail1234.ts.net or 100.101.102.103. No scheme means http,
         * and then no port means 3456, chartApp's live port.
         */
        fun of(address: String, key: String): Pairing? {
            val k = key.uppercase().filter { it.isLetterOrDigit() }
            if (!KEY.matches(k)) return null
            var a = address.trim().trimEnd('/')
            if (a.isEmpty() || a.any { it.isWhitespace() }) return null
            if (!a.contains("://")) a = "http://$a" + if (Regex(":\\d+$").containsMatchIn(a)) "" else ":3456"
            val u = try { URL(a) } catch (e: IOException) { return null }
            if (u.protocol !in setOf("http", "https") || u.host.isNullOrEmpty() || u.path.isNotEmpty()) return null
            return Pairing(a, k)
        }

        /** champ://host:port/KEY, as mobilePair.js prints it. Port 443 means https. */
        fun ofCode(code: String): Pairing? {
            val m = Regex("champ://([^/\\s]+)/([A-Za-z0-9-]+)/?").matchEntire(code.trim()) ?: return null
            val (host, key) = m.destructured
            return of(if (host.endsWith(":443")) "https://" + host.removeSuffix(":443") else host, key)
        }
    }
}

object Sign {
    private fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }
    private fun sha(text: String) = hex(MessageDigest.getInstance("SHA-256").digest(text.toByteArray()))
    private fun mac(key: String, text: String) =
        hex(Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(key.toByteArray(), "HmacSHA256")) }.doFinal(text.toByteArray()))

    fun request(key: String, method: String, path: String, ts: Long, nonce: String, body: String) =
        mac(key, listOf(method, path, ts.toString(), nonce, sha(body)).joinToString("\n"))

    fun reply(key: String, nonce: String, body: String) = mac(key, nonce + "\n" + sha(body))
}

class NotPaired : IOException("The laptop did not accept this key. Pair again.")
class Reply(val status: Int, val json: JSONObject) {
    val ok get() = status == 200
    val error get() = json.str("error") ?: "chartApp answered $status"
}

/** Signed calls to chartApp's /m door. Blocking: never call from the main thread. */
class Link(val pairing: Pairing) {
    @Volatile private var clockOffset = 0L      // laptop clock minus phone clock

    fun get(path: String) = call("GET", path, "")
    fun post(path: String, body: JSONObject) = call("POST", path, body.toString())

    private fun call(method: String, path: String, body: String): Reply {
        val first = once(method, path, body)
        // refused for the clock alone, so nothing was done: set the offset and ask once more
        if (first.status == 401 && first.json.optString("code") == "clock") {
            clockOffset = first.json.getLong("now") - System.currentTimeMillis()
            return once(method, path, body)
        }
        return first
    }

    private fun once(method: String, path: String, body: String): Reply {
        val ts = System.currentTimeMillis() + clockOffset
        val nonce = UUID.randomUUID().toString()
        val c = URL(pairing.base + path).openConnection() as HttpURLConnection
        try {
            c.requestMethod = method
            c.connectTimeout = 5000
            c.readTimeout = if (method == "POST") 35000 else 10000
            c.instanceFollowRedirects = false
            c.setRequestProperty("X-Champ-Ts", ts.toString())
            c.setRequestProperty("X-Champ-Nonce", nonce)
            c.setRequestProperty("X-Champ-Sig", Sign.request(pairing.key, method, path, ts, nonce, body))
            if (method == "POST") {
                c.doOutput = true
                c.setRequestProperty("Content-Type", "application/json")
                // streaming mode: HttpURLConnection may not silently send a POST twice
                val bytes = body.toByteArray()
                c.setFixedLengthStreamingMode(bytes.size)
                c.outputStream.use { it.write(bytes) }
            }
            val status = c.responseCode
            val text = (if (status >= 400) c.errorStream else c.inputStream)?.use { it.readBytes().toString(Charsets.UTF_8) } ?: ""
            if (c.getHeaderField("X-Champ-Sig") != Sign.reply(pairing.key, nonce, text)) {
                val code = try { JSONObject(text).optString("code") } catch (e: Exception) { "" }
                if (status == 401 && code == "pair") throw NotPaired()
                throw IOException("That address answered, but it is not chartApp with the phone update ($status).")
            }
            return Reply(status, JSONObject(text))
        } finally {
            c.disconnect()
        }
    }
}
