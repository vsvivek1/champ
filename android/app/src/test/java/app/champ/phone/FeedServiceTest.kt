package app.champ.phone

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class FeedServiceTest {
    private val app: Application = RuntimeEnvironment.getApplication()
    private fun notes() = shadowOf(app.getSystemService(NotificationManager::class.java)).allNotifications
    private fun Notification.title() = extras.getString(Notification.EXTRA_TITLE)

    @Test fun buzzesWithButtonsThatOnlyOpenTheApp() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        Hub.pair(app, Pairing.of("127.0.0.1:1", "ABCDEFGHJKLMNPQRSTUV")!!)
        val service = Robolectric.buildService(FeedService::class.java).create().startCommand(0, 1)
        val s = parseSnap(JSONObject(javaClass.getResource("/state.json")!!.readText()))
        Hub.snap = s
        Hub.onSnap!!(s, 0)
        assertTrue(notes().any { it.extras.getString(Notification.EXTRA_TEXT)!!.contains("CE 104.35 above VWAP") })

        Hub.onNewAlerts!!(s.alerts)
        val n = notes().first { it.title()!!.startsWith("SHORT COVERING") }
        assertEquals(listOf("BUY…", "SELL…"), n.actions.map { it.title.toString() })
        n.actions.forEach { assertTrue(shadowOf(it.actionIntent).isActivityIntent) }

        Hub.onSnap!!(null, 31000)
        assertTrue(notes().any { it.title() == "Lost chartApp" })
        Hub.onSnap!!(s, 0)
        assertFalse(notes().any { it.title() == "Lost chartApp" })
        service.destroy()
        assertFalse(Hub.serviceOn)
        Hub.unpair(app)
    }
}
