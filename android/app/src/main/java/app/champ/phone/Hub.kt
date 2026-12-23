package app.champ.phone

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.json.JSONObject
import java.util.UUID

/** The one place that talks to chartApp. The screen and the service both read from here. */
object Hub {
    var pairing by mutableStateOf<Pairing?>(null)
        private set
    var snap by mutableStateOf<Snap?>(null)
    var snapAt by mutableStateOf(0L)            // phone time of the last good reply
    var alerts by mutableStateOf<List<Alert>>(emptyList())
    var error by mutableStateOf<String?>(null)

    @Volatile var link: Link? = null
        private set
    @Volatile var screenOn = false              // the app is in front: ask every second
        set(v) { field = v; wake() }
    @Volatile var serviceOn = false
        set(v) { field = v; wake() }

    /** Set by the service: buzz for these. */
    @Volatile var onNewAlerts: ((List<Alert>) -> Unit)? = null
    @Volatile var onSnap: ((Snap?, failingForMs: Long) -> Unit)? = null

    private val lock = Object()
    private var thread: Thread? = null
    private var lastId = 0L
    private var okAt = 0L

    private fun prefs(c: Context) = c.getSharedPreferences("champ", Context.MODE_PRIVATE)

    fun load(c: Context) {
        if (pairing != null) return
        val p = prefs(c)
        val base = p.getString("base", null) ?: return
        use(Pairing(base, p.getString("key", null) ?: return))
    }

    fun pair(c: Context, p: Pairing) {
        prefs(c).edit().putString("base", p.base).putString("key", p.key).apply()
        use(p)
    }

    fun unpair(c: Context) {
        prefs(c).edit().clear().apply()
        synchronized(lock) { link = null; pairing = null; clear() }
    }

    private fun clear() { snap = null; snapAt = 0; alerts = emptyList(); error = null; lastId = 0; okAt = System.currentTimeMillis() }

    private fun use(p: Pairing) {
        synchronized(lock) { clear(); link = Link(p); pairing = p }
        wake()
    }

    private fun wake() {
        synchronized(lock) {
            lock.notifyAll()
            if (thread?.isAlive != true && link != null && (screenOn || serviceOn)) {
                okAt = System.currentTimeMillis()
                thread = Thread(::loop, "champ-poll").apply { isDaemon = true; start() }
            }
        }
    }

    private fun loop() {
        while (true) {
            val l = synchronized(lock) {
                if (link == null || !(screenOn || serviceOn)) { thread = null; return }
                link!!
            }
            val slow = !screenOn
            try {
                val r = l.get("/m/state?since=$lastId" + if (slow) "&slow=1" else "")
                if (!r.ok) throw java.io.IOException(r.error)
                if (l === link) accept(parseSnap(r.json))
            } catch (e: Exception) {
                if (l === link) {
                    error = if (e is java.net.UnknownHostException || e is java.net.ConnectException || e is java.net.SocketTimeoutException)
                        "Cannot reach the laptop. Check that Tailscale is on, on both sides, and that chartApp is running."
                    else e.message ?: e.toString()
                    onSnap?.invoke(null, System.currentTimeMillis() - okAt)
                }
            }
            synchronized(lock) { if (slow == !screenOn && l === link) lock.wait(if (slow) 3000 else 1000) }
        }
    }

    private fun accept(s: Snap) {
        val now = System.currentTimeMillis()
        okAt = now
        // the quiet background read leaves the warning lines out: keep the ones we have
        snap = if (screenOn || s.log.isNotEmpty()) s else s.copy(log = snap?.log ?: emptyList())
        snapAt = now
        error = null
        if (s.alerts.isNotEmpty()) {
            val firstRead = lastId == 0L
            lastId = s.alerts.maxOf { it.id }
            alerts = (s.alerts.asReversed() + alerts).take(200)
            if (!firstRead) onNewAlerts?.invoke(s.alerts.filter { it.notify })
        } else if (lastId == 0L) lastId = 1     // an empty first read is still a first read
        onSnap?.invoke(s, 0)
    }

    /** Prices older than this are shown as old and cannot be bought on. */
    fun fresh(now: Long) = snap != null && now - snapAt < 5000

    // ------------------------------------------------------------ orders

    class Done(val sent: Boolean, val text: String)

    /**
     * Sends one order. If the line drops halfway the order is NOT sent again:
     * chartApp is asked what became of this id. It refuses an order more than
     * 10 seconds old, so "never arrived" after 12 seconds is final.
     */
    fun order(action: String, token: Long, seenLtp: Double?): Done {
        val l = link ?: return Done(false, "Not paired.")
        val id = UUID.randomUUID().toString()
        val body = JSONObject().put("clientId", id).put("action", action).put("token", token).put("seenLtp", seenLtp ?: JSONObject.NULL)
        try {
            return read(l.post("/m/order", body))
        } catch (e: NotPaired) {
            return Done(false, e.message!!)
        } catch (e: Exception) { /* fall through and ask */ }
        val until = System.currentTimeMillis() + 40000
        val unknownAfter = System.currentTimeMillis() + 12000
        while (System.currentTimeMillis() < until) {
            Thread.sleep(1500)
            try {
                val r = l.get("/m/order?clientId=$id")
                if (!r.ok) continue
                if (r.json.optBoolean("done")) return read(Reply(r.json.getInt("status"), r.json.getJSONObject("result")))
                if (!r.json.optBoolean("known") && System.currentTimeMillis() > unknownAfter) return Done(false, "The line dropped. The order never reached chartApp, nothing was sent.")
            } catch (e: Exception) { /* still down */ }
        }
        return Done(false, "The line dropped and I cannot tell if the order went. CHECK KITE before pressing again.")
    }

    private fun read(r: Reply): Done {
        val j = r.json
        if (!r.ok) return Done(false, r.error)
        j.optJSONArray("done")?.let { if (it.length() == 0) return Done(false, j.str("message") ?: "Nothing to sell.") }
        val q = j.lng("qty")
        return Done(true, if (q != null) "Order sent: $q at ${price(j.dbl("price"))}. It shows under Positions once it fills." else "Sell orders sent for everything held.")
    }

    fun lockProfit(o: LockOffer): Done {
        val l = link ?: return Done(false, "Not paired.")
        return try {
            val r = l.post("/m/lock", JSONObject().put("token", o.token).put("action", "lock"))
            when {
                !r.ok -> Done(false, r.error)
                r.json.optString("action") == "locked" -> Done(true, "Stop moved to ${price(r.json.dbl("stop"))}.")
                else -> Done(false, r.json.str("why") ?: "The stop was not moved.")
            }
        } catch (e: Exception) { Done(false, "No answer. Check the stop under Positions.") }
    }
}

fun price(v: Double?) = if (v == null) "–" else "%,.2f".format(v)
fun rupees(v: Long) = (if (v < 0) "−₹" else "₹") + indian(kotlin.math.abs(v))
fun signedRupees(v: Long) = if (v > 0) "+" + rupees(v) else rupees(v)
fun pct(v: Double?) = if (v == null) "–" else (if (v > 0) "+" else if (v < 0) "−" else "") + "%.1f%%".format(kotlin.math.abs(v))

/** 1234567 -> 12,34,567 */
fun indian(v: Long): String {
    val s = v.toString()
    if (s.length <= 3) return s
    return s.dropLast(3).reversed().chunked(2).joinToString(",").reversed() + "," + s.takeLast(3)
}
