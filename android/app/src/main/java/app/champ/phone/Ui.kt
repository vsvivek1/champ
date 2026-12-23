package app.champ.phone

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

val Ink = Color(0xFF0E1217)
val Panel = Color(0xFF181E26)
val Raised = Color(0xFF242C37)
val Text1 = Color(0xFFE8ECF1)
val Text2 = Color(0xFF9AA6B5)
val Up = Color(0xFF2FBF71)
val Down = Color(0xFFF0524F)
val Amber = Color(0xFFF2B33D)
val Vwap = Color(0xFFB57BEE)        // the colour of the VWAP line on his chart

private val num = TextStyle(fontFeatureSettings = "tnum")

enum class Tab(val title: String) { LIVE("Live"), ALERTS("Alerts"), WARNINGS("Warnings"), TRADES("Trades") }

/** A buy or sell being considered. alert = what it was opened from. */
data class Ticket(val buy: Boolean, val token: Long, val symbol: String, val alert: Alert? = null)

@Composable
fun ChampApp(
    tab: Tab, onTab: (Tab) -> Unit, ticket: Ticket?, onTicket: (Ticket?) -> Unit,
    scanned: Pairing?, onScannedDone: () -> Unit, onPaired: (Pairing) -> Unit, onUnpair: () -> Unit,
) {
    MaterialTheme(colorScheme = darkColorScheme(primary = Text1, onPrimary = Ink, surface = Panel, background = Ink, onSurface = Text1, onBackground = Text1, error = Down)) {
        Surface(color = Ink, modifier = Modifier.fillMaxSize()) {
            Box(Modifier.systemBarsPadding().imePadding()) {
                if (Hub.pairing == null || scanned != null) {
                    PairScreen(scanned, onCancel = if (Hub.pairing != null) onScannedDone else null) { onScannedDone(); onPaired(it) }
                } else Home(tab, onTab, onTicket, onUnpair)
            }
            if (ticket != null) OrderSheet(ticket) { onTicket(null) }
        }
    }
}

// ------------------------------------------------------------------ pairing

@Composable
fun PairScreen(scanned: Pairing?, onCancel: (() -> Unit)?, onPaired: (Pairing) -> Unit) {
    var url by remember(scanned) { mutableStateOf(scanned?.base ?: "") }
    var key by remember(scanned) { mutableStateOf(scanned?.key ?: "") }
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    Column(Modifier.padding(24.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Text("Connect to chartApp", fontSize = 26.sp, fontWeight = FontWeight.Bold)
        Text("On the laptop, run:\nnode mobilePair.js", color = Text2, lineHeight = 22.sp)
        Text("Then scan the code it shows, or type the two lines here. Tailscale must be on, on this phone too.", color = Text2, lineHeight = 22.sp)
        OutlinedTextField(url, {
            url = it
            // the whole champ:// code pasted into the first box fills both
            Pairing.ofCode(it)?.let { p -> url = p.base; key = p.key }
        }, Modifier.fillMaxWidth(), label = { Text("Tailscale URL") }, placeholder = { Text("http://thinkpad.tail1234.ts.net:3456") }, singleLine = true)
        OutlinedTextField(key, { key = it }, Modifier.fillMaxWidth(), label = { Text("Key") }, placeholder = { Text("ABCD-EFGH-JKLM-NPQR-STUV") }, singleLine = true)
        problem?.let { Text(it, color = Down) }
        Big(if (busy) "Checking…" else "Connect", Up, Modifier.fillMaxWidth(), enabled = !busy) {
            val p = Pairing.of(url, key)
            if (p == null) { problem = "Check the URL and the key. The key is 20 letters and numbers."; return@Big }
            busy = true; problem = null
            scope.launch {
                val r = withContext(Dispatchers.IO) { runCatching { Link(p).get("/m/state") } }
                busy = false
                r.onSuccess { if (it.ok) onPaired(p) else problem = it.error }
                r.onFailure { problem = if (it is NotPaired) "The key is wrong. Copy it again from the laptop." else "Cannot reach ${p.base}. ${it.message ?: ""}" }
            }
        }
        if (onCancel != null) TextButton(onCancel) { Text("Keep the current laptop", color = Text2) }
    }
}

// --------------------------------------------------------------------- home

@Composable
fun rememberNow(): Long {
    var now by remember { mutableStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) { while (true) { delay(1000); now = System.currentTimeMillis() } }
    return maxOf(now, Hub.snapAt)
}

@Composable
fun Home(tab: Tab, onTab: (Tab) -> Unit, onTicket: (Ticket) -> Unit, onUnpair: () -> Unit) {
    val now = rememberNow()
    val s = Hub.snap
    val fresh = Hub.fresh(now)
    var exitAll by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }

    Column(Modifier.fillMaxSize()) {
        Header(s, fresh) { menu = true }
        if (s != null) Notices(s)
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            when {
                s == null -> item { Empty(Hub.error ?: "Connecting to chartApp…") }
                tab == Tab.LIVE -> live(s, fresh, onTicket) { exitAll = true }
                tab == Tab.ALERTS -> alerts(s, now, onTicket)
                tab == Tab.WARNINGS -> warnings(s)
                else -> trades(s)
            }
        }
        Row(Modifier.fillMaxWidth().background(Panel)) {
            Tab.entries.forEach { t ->
                Box(Modifier.weight(1f).height(56.dp).clickable { onTab(t) }, contentAlignment = Alignment.Center) {
                    Text(t.title, color = if (t == tab) Text1 else Text2, fontWeight = if (t == tab) FontWeight.Bold else FontWeight.Normal)
                    if (t == tab) Box(Modifier.align(Alignment.TopCenter).width(48.dp).height(3.dp).background(Text1))
                }
            }
        }
    }
    if (exitAll) ExitAllDialog(s) { exitAll = false }
    if (menu) AlertDialog(
        onDismissRequest = { menu = false }, containerColor = Panel,
        title = { Text("Connected laptop") }, text = { Text(Hub.pairing?.base ?: "", color = Text2) },
        confirmButton = { TextButton({ menu = false }) { Text("Close") } },
        dismissButton = { TextButton({ menu = false; onUnpair() }) { Text("Forget this laptop", color = Down) } },
    )
}

@Composable
fun Header(s: Snap?, fresh: Boolean, onMenu: () -> Unit) {
    val (word, color) = when {
        s == null || !fresh -> "OFFLINE" to Down
        !s.marketOpen -> "MARKET CLOSED" to Text2
        !s.feedUp || (s.tickAge ?: 99999) > 15000 -> "NO TICKS" to Down
        s.mock -> "MOCK" to Amber
        else -> "LIVE" to Up
    }
    Column(Modifier.fillMaxWidth().clickable(onClick = onMenu).padding(16.dp, 12.dp, 16.dp, 10.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(word, Modifier.clip(RoundedCornerShape(6.dp)).background(color).padding(8.dp, 3.dp), color = Ink, fontWeight = FontWeight.Bold, fontSize = 13.sp)
            if (s?.mock == true && word != "MOCK") Text("  mock", color = Amber, fontSize = 13.sp)
            Spacer(Modifier.weight(1f))
            if (s?.spot != null) Text("${s.spotName}  ${price(s.spot)}", style = num, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
        }
        if (s != null) Row(Modifier.padding(top = 10.dp), verticalAlignment = Alignment.Bottom) {
            Text(signedRupees(s.pnl), style = num, fontSize = 30.sp, fontWeight = FontWeight.Bold, color = tone(s.pnl.toDouble()))
            Text("  today", color = Text2, fontSize = 14.sp, modifier = Modifier.padding(bottom = 5.dp))
            Spacer(Modifier.weight(1f))
            Text("${s.trades}${if (s.cap > 0) " of ${s.cap}" else ""} trades, ${s.losses} lost", color = if (s.lossStreak >= 2) Amber else Text2, fontSize = 14.sp, modifier = Modifier.padding(bottom = 5.dp))
        }
    }
}

/** The things that must be seen on every tab. */
@Composable
fun Notices(s: Snap) {
    val rows = buildList {
        Hub.error?.let { add(it to Down) }
        s.stopped?.let { add("$it. No buys from the phone." to Down) }
        if (s.killed) add("Kill switch is on: F&O is off at Zerodha." to Down)
        s.killError?.let { add("Kill switch FAILED: $it" to Down) }
        if (s.unprotected.isNotEmpty()) add("No stop on ${s.unprotected.joinToString()}" to Down)
        s.positionsError?.let { add("Positions may be old: $it" to Amber) }
        s.lockLine?.let { add(it to Amber) }
        if (s.lossStreak >= 2 && s.stopped == null) add("${s.lossStreak} losses in a row" to Amber)
        if (!s.guardOn) add("Guard is off: only the resting stop protects you" to Amber)
    }
    rows.forEach { (t, c) ->
        Row(Modifier.fillMaxWidth().background(c.copy(alpha = .16f)).padding(16.dp, 8.dp)) { Text(t, color = c, fontSize = 14.sp, lineHeight = 19.sp) }
    }
}

// --------------------------------------------------------------------- live

fun LazyListScope.live(s: Snap, fresh: Boolean, onTicket: (Ticket) -> Unit, onExitAll: () -> Unit) {
    if (s.options.isEmpty()) item { StartWatch() }
    items(s.options, key = { "o${it.token}" }) { OptionCard(it, s, fresh, onTicket) }
    val held = s.positions.filter { it.quantity > 0 }
    if (held.isNotEmpty()) {
        item { Heading("Positions") }
        items(held, key = { "p${it.token}" }) { PositionCard(it, onTicket) }
        item { Quiet("Exit everything", Down, Modifier.fillMaxWidth(), onClick = onExitAll) }
    }
    item { Text(s.autoRun.replaceFirstChar { it.uppercase() }, color = Text2, fontSize = 13.sp, modifier = Modifier.padding(4.dp)) }
}

@Composable
fun OptionCard(o: Opt, s: Snap, fresh: Boolean, onTicket: (Ticket) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Card {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("${"%.0f".format(o.strike)} ${o.type}", fontSize = 18.sp, fontWeight = FontWeight.Bold)
            Text("  ${o.symbol}", color = Text2, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            Text(price(o.ltp), style = num, fontSize = 26.sp, fontWeight = FontWeight.Bold, color = if (fresh) Text1 else Text2)
        }
        val below = (o.vwapPct ?: 0.0) < 0
        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).background((if (o.vwap == null) Text2 else if (below) Down else Up).copy(alpha = .14f)).padding(12.dp, 9.dp), verticalAlignment = Alignment.CenterVertically) {
            if (o.vwap == null) Text("VWAP not known yet", color = Text2)
            else {
                Text(if (below) "BELOW VWAP" else "ABOVE VWAP", color = if (below) Down else Up, fontWeight = FontWeight.Bold)
                Spacer(Modifier.weight(1f))
                Text(price(o.vwap), style = num, color = Vwap, fontWeight = FontWeight.SemiBold)
                Text("   ${pct(o.vwapPct)}", style = num, color = if (below) Down else Up, fontWeight = FontWeight.SemiBold)
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(20.dp)) {
            Fact("From open", pct(o.openPct), tone(o.openPct))
            Fact("Last 5 min", pct(o.move5), tone(o.move5))
            Fact("Lot", "${o.lot}", Text1)
        }
        if (o.warnings.isNotEmpty()) Column(Modifier.fillMaxWidth().clickable { open = !open }, verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text("${o.warnings.size} rule${if (o.warnings.size > 1) "s" else ""} not met${if (open) "" else ": " + o.warnings.joinToString { it.label }}",
                color = Amber, fontSize = 14.sp, maxLines = if (open) 9 else 2, overflow = TextOverflow.Ellipsis)
            if (open) WarnList(o.warnings)
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Big("BUY", Up, Modifier.weight(1f), enabled = fresh && s.stopped == null) { onTicket(Ticket(true, o.token, o.symbol)) }
            if (s.held(o.token) != null) Big("SELL", Down, Modifier.weight(1f)) { onTicket(Ticket(false, o.token, o.symbol)) }
        }
    }
}

@Composable
fun PositionCard(p: Pos, onTicket: (Ticket) -> Unit) = Card {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(p.symbol, fontWeight = FontWeight.Bold)
            Text("${p.quantity} at ${price(p.entry)}, now ${price(p.ltp)}", style = num, color = Text2, fontSize = 14.sp)
        }
        Column(horizontalAlignment = Alignment.End) {
            Text(signedRupees(p.pnl), style = num, fontSize = 20.sp, fontWeight = FontWeight.Bold, color = tone(p.pnl.toDouble()))
            Text(pct(p.pct), style = num, color = tone(p.pct), fontSize = 14.sp)
        }
    }
    if (p.resting.isEmpty()) Text("No resting sell order", color = Down, fontSize = 14.sp)
    else Text(p.resting.joinToString { "${if (it.type.startsWith("SL")) "Stop" else "Target"} ${price(it.price)} × ${it.quantity}" }, style = num, color = Text2, fontSize = 14.sp)
    Big("SELL", Down, Modifier.fillMaxWidth()) { onTicket(Ticket(false, p.token, p.symbol)) }
}

@Composable
fun StartWatch() {
    val scope = rememberCoroutineScope()
    var note by remember { mutableStateOf<String?>(null) }
    fun go(index: String) {
        note = "Picking $index strikes…"
        scope.launch {
            val r = withContext(Dispatchers.IO) { runCatching { Hub.link?.post("/m/watch", JSONObject().put("index", index)) } }
            note = r.fold({ if (it?.ok == true) null else it?.error }, { it.message })
        }
    }
    Card {
        Text("No script is on chartApp's chart", fontWeight = FontWeight.Bold)
        Text("Load one on the laptop, or let chartApp pick the strikes:", color = Text2)
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Quiet("NIFTY", Text1, Modifier.weight(1f)) { go("NIFTY") }
            Quiet("SENSEX", Text1, Modifier.weight(1f)) { go("SENSEX") }
        }
        note?.let { Text(it, color = Amber) }
    }
}

// ------------------------------------------------------- alerts and the rest

private val clock = SimpleDateFormat("h:mm a", Locale.ENGLISH).apply { timeZone = TimeZone.getTimeZone("Asia/Kolkata") }

fun LazyListScope.alerts(s: Snap, now: Long, onTicket: (Ticket) -> Unit) {
    if (Hub.alerts.isEmpty()) item { Empty("No alerts since chartApp started.") }
    items(Hub.alerts, key = { it.id }) { AlertCard(it, s, now, onTicket) }
}

@Composable
fun AlertCard(a: Alert, s: Snap, now: Long, onTicket: (Ticket) -> Unit) {
    val c = when (a.level) { "good" -> Up; "bad" -> Down; "warn" -> Amber; else -> Text2 }
    val scope = rememberCoroutineScope()
    var note by remember { mutableStateOf<Hub.Done?>(null) }
    var busy by remember { mutableStateOf(false) }
    Card {
        Row {
            Text(a.title, Modifier.weight(1f), color = if (a.level == "info") Text1 else c, fontWeight = FontWeight.Bold, lineHeight = 21.sp)
            val min = (now - a.at) / 60000
            Text(if (min < 1) "  now" else if (min < 60) "  $min min ago" else "  " + clock.format(Date(a.at)), color = Text2, fontSize = 13.sp)
        }
        if (a.body.isNotBlank()) Text(a.body, color = Text2, fontSize = 14.sp, lineHeight = 20.sp)
        val since = s.opt(a.token)?.ltp?.let { l -> a.ltp?.let { was -> (l / was - 1) * 100 } }
        if (since != null) Text("${price(a.ltp)} then, ${price(s.opt(a.token)?.ltp)} now (${pct(since)})", style = num, color = tone(since), fontSize = 14.sp)

        val held = s.held(a.token)
        val canBuy = s.stopped == null && a.level != "bad"
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            if (a.lock != null && held != null && note?.sent != true) Quiet(if (busy) "…" else "Lock +${"%.0f".format(a.lock.pct)}%", Up, Modifier.weight(1f), enabled = !busy) {
                busy = true
                scope.launch { note = withContext(Dispatchers.IO) { Hub.lockProfit(a.lock) }; busy = false }
            }
            if (a.token != null && a.lock == null && canBuy) Quiet("Buy", Up, Modifier.weight(1f)) { onTicket(Ticket(true, a.token, a.symbol ?: "", a)) }
            if (a.both && canBuy) s.options.forEach { o -> Quiet("Buy ${o.type}", Up, Modifier.weight(1f)) { onTicket(Ticket(true, o.token, o.symbol, a)) } }
            if (held != null) Quiet("Sell", Down, Modifier.weight(1f)) { onTicket(Ticket(false, held.token, held.symbol, a)) }
        }
        note?.let { Text(it.text, color = if (it.sent) Up else Amber, fontSize = 14.sp) }
    }
}

fun LazyListScope.warnings(s: Snap) {
    s.options.filter { it.warnings.isNotEmpty() }.forEach { o ->
        item(key = "w${o.token}") { Card { Text("${"%.0f".format(o.strike)} ${o.type}: rules not met right now", fontWeight = FontWeight.Bold); WarnList(o.warnings) } }
    }
    item { Heading("What chartApp logged today") }
    if (s.log.isEmpty()) item { Empty("Nothing yet.") }
    items(s.log) { r ->
        Row(Modifier.padding(horizontal = 4.dp)) {
            Text(r.at.take(5), style = num, color = Text2, fontSize = 13.sp, modifier = Modifier.width(48.dp))
            Text(r.text, color = if (r.level == "warn") Text1 else Amber, fontSize = 13.sp, lineHeight = 18.sp, maxLines = 6, overflow = TextOverflow.Ellipsis)
        }
    }
}

fun LazyListScope.trades(s: Snap) {
    item { Text("${s.trades} trades, ${s.losses} lost (${s.source}). Listed below: trades closed in champ.", color = Text2, fontSize = 14.sp, modifier = Modifier.padding(4.dp)) }
    if (s.closed.isEmpty()) item { Empty("No trade closed in champ today.") }
    items(s.closed) { t ->
        Card {
            Row {
                Column(Modifier.weight(1f)) {
                    Text(t.symbol, fontWeight = FontWeight.Bold)
                    Text("${t.quantity}: ${price(t.buy)} to ${price(t.sell)}", style = num, color = Text2, fontSize = 14.sp)
                    if (t.reason.isNotEmpty()) Text(t.reason, color = Text2, fontSize = 13.sp)
                }
                Column(horizontalAlignment = Alignment.End) {
                    Text(signedRupees(t.pnl), style = num, fontSize = 18.sp, fontWeight = FontWeight.Bold, color = tone(t.pnl.toDouble()))
                    Text(t.time.take(5), style = num, color = Text2, fontSize = 13.sp)
                }
            }
        }
    }
}

// ------------------------------------------------------------- order ticket

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OrderSheet(t: Ticket, onClose: () -> Unit) {
    var sending by remember { mutableStateOf(false) }
    // a half-sent order must not be swiped out of sight
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = { !sending })
    ModalBottomSheet(onDismissRequest = { if (!sending) onClose() }, sheetState = sheet, containerColor = Panel) {
        OrderTicket(t, onSending = { sending = it }, onClose = onClose)
    }
}

@Composable
fun OrderTicket(t: Ticket, onSending: (Boolean) -> Unit, onClose: () -> Unit) {
    val sizes = if (t.buy) listOf("buy1" to "1 lot", "buy50" to "50%", "buy100" to "100%") else listOf("sell50" to "Half", "sell100" to "All")
    var action by remember(t) { mutableStateOf(if (t.buy) "buy1" else "sell100") }
    var preview by remember(t) { mutableStateOf<Preview?>(null) }
    var problem by remember(t) { mutableStateOf<String?>(null) }
    var done by remember(t) { mutableStateOf<Hub.Done?>(null) }
    var sending by remember(t) { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val now = rememberNow()

    LaunchedEffect(t, action) {
        preview = null; problem = null
        while (done == null && !sending) {
            val r = withContext(Dispatchers.IO) { runCatching { Hub.link!!.get("/m/preview?token=${t.token}&action=$action") } }
            r.onSuccess { if (it.ok) { preview = parsePreview(it.json); problem = null } else problem = it.error }
            r.onFailure { problem = "No answer from chartApp." }
            delay(3000)
        }
    }

    val p = preview
    // the price he is looking at: live if the strike is on the chart, else the last preview
    val ltp = Hub.snap?.opt(t.token)?.ltp ?: Hub.snap?.held(t.token)?.ltp ?: p?.ltp
    val vwap = Hub.snap?.opt(t.token)?.vwap ?: p?.vwap
    val color = if (t.buy) Up else Down

    Column(Modifier.padding(20.dp, 0.dp, 20.dp, 28.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(if (t.buy) "Buy" else "Sell", color = color, fontWeight = FontWeight.Bold)
                Text(p?.symbol ?: t.symbol, fontSize = 18.sp, fontWeight = FontWeight.Bold)
            }
            Text(price(ltp), style = num, fontSize = 28.sp, fontWeight = FontWeight.Bold)
        }
        if (done == null) {
            t.alert?.let { a ->
                val since = if (a.token == t.token && a.ltp != null && ltp != null) (ltp / a.ltp - 1) * 100 else null
                Text("From: ${a.title}" + if (since != null) ". Price ${pct(since)} since then." else "", color = Text2, fontSize = 14.sp)
            }
            if (t.buy && vwap != null && ltp != null && ltp < vwap) Text("Below VWAP ${price(vwap)}: chartApp will most likely refuse this buy.", color = Down, fontWeight = FontWeight.SemiBold)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                sizes.forEach { (a, label) ->
                    val on = a == action
                    Box(Modifier.weight(1f).height(48.dp).clip(RoundedCornerShape(10.dp)).background(if (on) Text1 else Raised).clickable(enabled = !sending) { action = a },
                        contentAlignment = Alignment.Center) { Text(label, color = if (on) Ink else Text1, fontWeight = FontWeight.SemiBold) }
                }
            }
            when {
                problem != null -> Text(problem!!, color = Amber)
                p == null -> Text("Working out the quantity…", color = Text2)
                t.buy -> Row(horizontalArrangement = Arrangement.spacedBy(20.dp)) {
                    Fact("Quantity", "${p.quantity ?: "–"}", Text1)
                    Fact("Limit price", price(p.price), Text1)
                    Fact("Cost", if (p.price != null && p.quantity != null) rupees((p.price * p.quantity).toLong()) else "–", Text1)
                    Fact("Risk", if (p.risk == null) "all" else if (p.risk > 0) rupees(p.risk.toLong()) else "–", Amber)
                }
                else -> Row(horizontalArrangement = Arrangement.spacedBy(20.dp)) {
                    Fact("Quantity", "${p.quantity ?: "–"}", Text1)
                    Fact("P&L on it", p.pnl?.let { signedRupees(it) } ?: "–", tone(p.pnl?.toDouble()))
                }
            }
            if (t.buy && p != null) {
                p.blocked?.let { Text(it, color = Down) }
                if (p.warnings.isNotEmpty()) WarnList(p.warnings.take(6))
            }
            // a sell is never held back for want of a preview
            val ready = !sending && (!t.buy || (p != null && p.blocked == null && (p.quantity ?: 0) > 0 && Hub.fresh(now)))
            Big(when {
                sending -> "Sending…"
                t.buy -> "BUY ${p?.quantity ?: ""}"
                else -> "SELL ${p?.quantity ?: if (action == "sell50") "HALF" else "ALL"}"
            }, color, Modifier.fillMaxWidth(), enabled = ready) {
                sending = true; onSending(true)
                val seen = ltp
                scope.launch {
                    done = withContext(Dispatchers.IO) { Hub.order(action, t.token, seen) }
                    sending = false; onSending(false)
                }
            }
        } else {
            Text(done!!.text, color = if (done!!.sent) Up else Amber, fontSize = 17.sp, lineHeight = 24.sp)
            Big("Close", Raised, Modifier.fillMaxWidth(), ink = Text1, onClick = onClose)
        }
    }
}

@Composable
fun ExitAllDialog(s: Snap?, onClose: () -> Unit) {
    var busy by remember { mutableStateOf(false) }
    var done by remember { mutableStateOf<Hub.Done?>(null) }
    val scope = rememberCoroutineScope()
    AlertDialog(
        onDismissRequest = { if (!busy) onClose() }, containerColor = Panel,
        title = { Text("Exit everything?") },
        text = { Text(done?.text ?: s?.positions?.filter { it.quantity > 0 }?.joinToString("\n") { "${it.symbol}: sell ${it.quantity}, ${signedRupees(it.pnl)}" } ?: "", color = Text1) },
        confirmButton = {
            if (done == null) TextButton({
                busy = true
                scope.launch { done = withContext(Dispatchers.IO) { Hub.order("exitall", 0, null) }; busy = false }
            }, enabled = !busy) { Text(if (busy) "Sending…" else "Sell all", color = Down, fontWeight = FontWeight.Bold) }
            else TextButton(onClose) { Text("Close") }
        },
        dismissButton = { if (done == null && !busy) TextButton(onClose) { Text("Keep") } },
    )
}

// -------------------------------------------------------------------- parts

fun tone(v: Double?) = if (v == null || v == 0.0) Text1 else if (v > 0) Up else Down

@Composable
fun Card(content: @Composable ColumnScope.() -> Unit) =
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(Panel).padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp), content = content)

@Composable
fun WarnList(w: List<Warn>) = Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    w.forEach {
        Column {
            Text("✗ ${it.label}", color = Amber, fontSize = 14.sp)
            if (it.detail.isNotBlank()) Text(it.detail, color = Text2, fontSize = 13.sp, lineHeight = 18.sp, maxLines = 4, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
fun Fact(name: String, value: String, color: Color) = Column {
    Text(name, color = Text2, fontSize = 12.sp)
    Text(value, style = num, color = color, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
}

@Composable
fun Heading(t: String) = Text(t, Modifier.padding(4.dp, 8.dp, 4.dp, 0.dp), fontWeight = FontWeight.Bold, fontSize = 17.sp)

@Composable
fun Empty(t: String) = Text(t, Modifier.fillMaxWidth().padding(20.dp, 40.dp), color = Text2, lineHeight = 22.sp)

@Composable
fun Big(label: String, color: Color, modifier: Modifier = Modifier, enabled: Boolean = true, ink: Color = Ink, onClick: () -> Unit) =
    Button(onClick, modifier.height(52.dp), enabled = enabled, shape = RoundedCornerShape(10.dp),
        colors = ButtonDefaults.buttonColors(containerColor = color, contentColor = ink, disabledContainerColor = Raised, disabledContentColor = Text2),
    ) { Text(label, fontWeight = FontWeight.Bold, fontSize = 17.sp) }

@Composable
fun Quiet(label: String, color: Color, modifier: Modifier = Modifier, enabled: Boolean = true, onClick: () -> Unit) =
    Button(onClick, modifier.height(48.dp), enabled = enabled, shape = RoundedCornerShape(10.dp),
        colors = ButtonDefaults.buttonColors(containerColor = Raised, contentColor = color)) { Text(label, fontWeight = FontWeight.SemiBold, maxLines = 1) }
