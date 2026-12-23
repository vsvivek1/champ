package app.champ.phone

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Assume.assumeNotNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w400dp-h860dp-xhdpi")
class ScreenTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private var tab by mutableStateOf(Tab.LIVE)
    private var ticket by mutableStateOf<Ticket?>(null)

    private fun app() = rule.setContent {
        ChampApp(tab, { tab = it }, ticket, { ticket = it }, null, {}, { Hub.pair(RuntimeEnvironment.getApplication(), it) }, {})
    }
    private fun shot(name: String) {
        val dir = System.getenv("CHAMP_SHOTS") ?: return
        rule.waitForIdle()
        val v = rule.activity.window.decorView
        val b = Bitmap.createBitmap(v.width, v.height, Bitmap.Config.ARGB_8888)
        rule.runOnUiThread { v.draw(Canvas(b)) }
        File(dir, "$name.png").outputStream().use { b.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
    private fun show(text: String) {
        val s = parseSnap(JSONObject(text))
        val now = System.currentTimeMillis()
        Hub.pair(RuntimeEnvironment.getApplication(), Pairing.of("127.0.0.1:1", "ABCDEFGHJKLMNPQRSTUV")!!)
        Hub.snap = s; Hub.snapAt = now; Hub.alerts = s.alerts.map { it.copy(at = now - 120000) }
    }
    private val sample = javaClass.getResource("/state.json")!!.readText()

    @After fun off() { Hub.screenOn = false; Hub.unpair(RuntimeEnvironment.getApplication()) }

    @Test fun liveShowsPriceVwapPositionAndWarnings() {
        show(sample); app()
        rule.onNodeWithText("LIVE").assertExists()
        rule.onNodeWithText("ABOVE VWAP").assertExists(); rule.onNodeWithText("BELOW VWAP").assertExists()
        rule.onNodeWithText("4 of 10 trades, 2 lost").assertExists()
        shot("live")
        rule.onAllNodesWithText("SELL").onFirst().performClick()
        assertEquals(false, ticket!!.buy)
    }

    @Test fun alertsOfferBuySellAndLock() {
        show(sample); tab = Tab.ALERTS; app()
        rule.onNodeWithText("Lock +5%").assertExists(); rule.onNodeWithText("Buy PE").assertExists()
        shot("alerts")
        rule.onAllNodesWithText("Buy").onFirst().performClick()
        assertTrue(ticket!!.buy); assertNotNull(ticket!!.alert)
    }

    @Test fun warningsAndTrades() {
        show(sample); tab = Tab.WARNINGS; app(); shot("warnings")
        rule.runOnIdle { tab = Tab.TRADES }; rule.onNodeWithText("+₹1,240").assertExists(); shot("trades")
    }

    @Test fun aStoppedDayTakesTheBuyButtonsAway() {
        show(sample.replace("\"stopped\": null", "\"stopped\": \"Stopped for the day: 3 losses in a row\"")); app()
        rule.onAllNodesWithText("BUY").onFirst().assertIsNotEnabled()
        rule.onAllNodesWithText("SELL").onFirst().assertIsEnabled()
        rule.runOnIdle { tab = Tab.ALERTS }; rule.onAllNodesWithText("Buy").assertCountEquals(0)
        shot("stopped")
    }

    @Test fun oldPricesCannotBeBought() {
        show(sample); Hub.snapAt = System.currentTimeMillis() - 60000; app()
        rule.onNodeWithText("OFFLINE").assertExists()
        rule.onAllNodesWithText("BUY").onFirst().assertIsNotEnabled()
    }

    /** Against a real chartApp in mock mode: CHAMP_SIM=127.0.0.1:3457 CHAMP_SIM_KEY=... */
    @Test fun endToEndAgainstMockChartApp() {
        val addr = System.getenv("CHAMP_SIM"); assumeNotNull(addr)
        val p = Pairing.of(addr, System.getenv("CHAMP_SIM_KEY"))!!
        app(); shot("pair")
        rule.onNodeWithText("Tailscale URL").performTextInput(p.base); rule.onNodeWithText("Key").performTextInput(p.key)
        rule.onNodeWithText("Connect").performClick()
        rule.waitUntil(15000) { Hub.pairing != null }
        Hub.screenOn = true
        rule.waitUntil(15000) { Hub.snap != null }
        val o = Hub.snap!!.options.first { (it.vwapPct ?: -1.0) > 0 }
        rule.runOnIdle { ticket = Ticket(true, o.token, o.symbol) }
        rule.waitUntil(20000) { rule.onAllNodesWithText("BUY ${o.lot}").fetchSemanticsNodes().isNotEmpty() }
        shot("sim-live")
        rule.onNodeWithText("BUY ${o.lot}").performClick()
        rule.waitUntil(20000) { rule.onAllNodesWithText("Order sent", substring = true).fetchSemanticsNodes().isNotEmpty() }
        rule.runOnIdle { ticket = null }
        rule.waitUntil(20000) { Hub.snap!!.held(o.token) != null }
        val sold = Hub.order("sell100", o.token, null); assertTrue(sold.text, sold.sent)
        rule.waitUntil(20000) { Hub.snap!!.held(o.token) == null }
        // under VWAP the laptop says no and the phone says why
        val pe = Hub.snap!!.options.first { (it.vwapPct ?: 1.0) < 0 }
        val no = Hub.order("buy1", pe.token, Hub.snap!!.opt(pe.token)!!.ltp)
        assertFalse(no.sent); assertTrue(no.text, no.text.contains("UNDER VWAP"))
        // a wrong key is told apart from a dead line
        assertThrows(NotPaired::class.java) { Link(p.copy(key = "Z".repeat(20))).get("/m/state") }
    }

    /** The order sheet itself, drawn without the sheet animation. */
    @Test fun ticketAgainstMockChartApp() {
        val addr = System.getenv("CHAMP_SIM"); assumeNotNull(addr)
        Hub.pair(RuntimeEnvironment.getApplication(), Pairing.of(addr, System.getenv("CHAMP_SIM_KEY"))!!)
        Hub.screenOn = true
        val until = System.currentTimeMillis() + 15000
        while (Hub.snap == null && System.currentTimeMillis() < until) Thread.sleep(100)
        val pe = Hub.snap!!.options.last()
        rule.setContent { androidx.compose.material3.MaterialTheme(androidx.compose.material3.darkColorScheme(onSurface = Text1)) {
            androidx.compose.material3.Surface(color = Panel) { OrderTicket(Ticket(true, pe.token, pe.symbol), {}, {}) } } }
        rule.waitUntil(20000) { rule.onAllNodesWithText("BUY ${pe.lot}").fetchSemanticsNodes().isNotEmpty() }
        shot("ticket")
    }
}
