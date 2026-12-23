package app.champ.phone

import org.json.JSONArray
import org.json.JSONObject

/** One /m/state reply. Names follow mobileApi.js. */
data class Warn(val label: String, val detail: String)

data class Opt(
    val token: Long, val symbol: String, val strike: Double, val type: String, val lot: Int,
    val ltp: Double?, val vwap: Double?, val vwapPct: Double?, val openPct: Double?, val move5: Double?,
    val tickAge: Long?, val warnings: List<Warn>,
)

data class Resting(val type: String, val price: Double, val quantity: Int)

data class Pos(
    val token: Long, val symbol: String, val quantity: Int, val entry: Double, val ltp: Double?,
    val pnl: Long, val pct: Double?, val resting: List<Resting>,
)

data class LockOffer(val token: Long, val stop: Double, val pct: Double)

data class Alert(
    val id: Long, val at: Long, val kind: String, val level: String, val notify: Boolean,
    val title: String, val body: String, val token: Long?, val symbol: String?, val ltp: Double?,
    val both: Boolean, val lock: LockOffer?,
)

data class Trade(val symbol: String, val time: String, val quantity: Int, val buy: Double?, val sell: Double?, val pnl: Long, val reason: String)
data class LogRow(val at: String, val level: String, val text: String)

data class Snap(
    val mock: Boolean, val marketOpen: Boolean, val feedUp: Boolean, val tickAge: Long?,
    val spotName: String?, val spot: Double?,
    val options: List<Opt>, val positions: List<Pos>, val positionsError: String?,
    val pnl: Long, val trades: Int, val cap: Int, val losses: Int, val lossStreak: Int, val source: String,
    val closed: List<Trade>, val lockLine: String?, val stopped: String?, val killed: Boolean, val killError: String?,
    val guardOn: Boolean, val autoRun: String, val unprotected: List<String>,
    val alerts: List<Alert>, val log: List<LogRow>,
) {
    fun held(token: Long?) = positions.firstOrNull { it.token == token && it.quantity > 0 }
    fun opt(token: Long?) = options.firstOrNull { it.token == token }
}

fun JSONObject.dbl(k: String): Double? = if (isNull(k)) null else optDouble(k).takeIf { it.isFinite() }
fun JSONObject.lng(k: String): Long? = dbl(k)?.toLong()
fun JSONObject.str(k: String): String? = if (isNull(k)) null else optString(k).ifBlank { null }
fun <T> JSONArray?.each(f: (JSONObject) -> T): List<T> =
    if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }.map(f)

fun warns(a: JSONArray?) = a.each { Warn(it.optString("label"), it.optString("detail")) }

fun parseSnap(j: JSONObject): Snap {
    val day = j.getJSONObject("day")
    val lock = j.getJSONObject("lock")
    val spot = j.optJSONObject("spot")
    val lockLine = when {
        lock.optBoolean("capLocked") -> "Trade limit reached. No more buys today."
        lock.optBoolean("breakOn") -> "Compulsory break: ${mmss(lock.optLong("breakSecondsLeft"))} left"
        lock.optBoolean("locked") -> "Entries locked: ${mmss(lock.optLong("secondsLeft"))} left. ${lock.str("why") ?: ""}"
        else -> null
    }
    return Snap(
        mock = j.optBoolean("mock"), marketOpen = j.optBoolean("marketOpen"), feedUp = j.optBoolean("feedUp"), tickAge = j.lng("tickAge"),
        spotName = spot?.str("name"), spot = spot?.dbl("ltp"),
        options = j.optJSONArray("options").each {
            Opt(it.getLong("token"), it.optString("tradingsymbol"), it.dbl("strike") ?: 0.0, it.optString("type"), it.optInt("lot", 1),
                it.dbl("ltp"), it.dbl("vwap"), it.dbl("vwapPct"), it.dbl("openPct"), it.dbl("move5"), it.lng("tickAge"), warns(it.optJSONArray("warnings")))
        },
        positions = j.optJSONArray("positions").each { p ->
            Pos(p.getLong("token"), p.optString("tradingsymbol"), p.optInt("quantity"), p.dbl("entry") ?: 0.0, p.dbl("ltp"),
                p.lng("pnl") ?: 0, p.dbl("pct"), p.optJSONArray("resting").each { Resting(it.optString("type"), it.dbl("price") ?: 0.0, it.optInt("quantity")) })
        },
        positionsError = j.str("positionsError"),
        pnl = day.lng("pnl") ?: 0, trades = day.optInt("trades"), cap = day.optInt("cap"), losses = day.optInt("losses"),
        lossStreak = day.optInt("lossStreak"), source = day.optString("source"),
        closed = j.optJSONArray("trades").each {
            Trade(it.optString("tradingsymbol"), it.str("time") ?: "", it.optInt("quantity"), it.dbl("buy"), it.dbl("sell"), it.lng("pnl") ?: 0, it.str("reason") ?: "")
        },
        lockLine = lockLine, stopped = j.str("stopped"), killed = j.optBoolean("killed"), killError = j.str("killError"),
        guardOn = j.optBoolean("guardOn", true), autoRun = j.str("autoRun") ?: "",
        unprotected = j.optJSONArray("unprotected").each { it.optString("tradingsymbol") },
        alerts = j.optJSONArray("alerts").each { a ->
            Alert(a.getLong("id"), a.getLong("at"), a.optString("kind"), a.optString("level"), a.optBoolean("notify", true),
                a.optString("title"), a.optString("body"), a.lng("token"), a.str("tradingsymbol"), a.dbl("ltp"), a.optBoolean("both"),
                a.optJSONObject("lock")?.let { LockOffer(it.getLong("token"), it.dbl("stop") ?: 0.0, it.dbl("lockPct") ?: 0.0) })
        },
        log = j.optJSONArray("log").each { LogRow(it.optString("at"), it.optString("level"), it.optString("text")) },
    )
}

data class Preview(
    val label: String, val symbol: String, val ltp: Double?, val price: Double?, val quantity: Int?, val lot: Int,
    val cash: Double?, val stop: Double?, val risk: Double?, val vwap: Double?, val blocked: String?, val warnings: List<Warn>, val pnl: Long?,
)

fun parsePreview(j: JSONObject): Preview {
    val r = j.optJSONObject("risk")
    return Preview(j.optString("label"), j.optString("tradingsymbol"), j.dbl("ltp"), j.dbl("price"), j.lng("quantity")?.toInt(), j.optInt("lot", 1),
        j.dbl("cash"), r?.dbl("stop"), r?.dbl("risk"), j.dbl("vwap"), j.str("blocked"), warns(j.optJSONArray("warnings")), j.lng("pnl"))
}

fun mmss(s: Long) = "%d:%02d".format(s / 60, s % 60)
