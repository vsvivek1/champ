package app.champ.phone

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.PowerManager

/**
 * Keeps reading chartApp while the app is closed, and buzzes for new alerts.
 * It stops by itself once the market is shut; opening the app starts it again.
 */
class FeedService : Service() {
    companion object {
        const val OPEN_TOKEN = "token"
        const val OPEN_SIDE = "side"
        const val OPEN_ALERT = "alert"
        private const val STOP = "stop"
        private const val LIVE = "live"
        private const val ALERTS = "alerts"
        private const val LIVE_ID = 1
        private const val LOST_ID = 2

        fun start(c: Context) { c.startForegroundService(Intent(c, FeedService::class.java)) }
        fun stop(c: Context) { c.stopService(Intent(c, FeedService::class.java)) }
    }

    private lateinit var nm: NotificationManager
    private var wakeLock: PowerManager.WakeLock? = null
    private var lastLine = ""
    private var lostTold = false
    private var shutSince = 0L

    override fun onBind(i: Intent?) = null

    override fun onCreate() {
        nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(LIVE, "Live price", NotificationManager.IMPORTANCE_LOW))
        nm.createNotificationChannel(NotificationChannel(ALERTS, "Trade alerts", NotificationManager.IMPORTANCE_HIGH).apply { enableVibration(true) })
        val n = liveNote("Connecting to chartApp…")
        if (Build.VERSION.SDK_INT >= 34) startForeground(LIVE_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        else startForeground(LIVE_ID, n)
        // 7 hours covers the session; the lock can never outlive it
        wakeLock = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "champ:feed").apply { acquire(7 * 3600 * 1000L) }
        Hub.load(this)
        Hub.onNewAlerts = ::tell
        Hub.onSnap = ::onSnap
        Hub.serviceOn = true
    }

    override fun onStartCommand(i: Intent?, flags: Int, id: Int): Int {
        if (i?.action == STOP || Hub.pairing == null) stopSelf()
        return START_STICKY
    }

    override fun onDestroy() {
        Hub.serviceOn = false
        Hub.onNewAlerts = null
        Hub.onSnap = null
        wakeLock?.let { if (it.isHeld) it.release() }
    }

    private fun onSnap(s: Snap?, failingForMs: Long) {
        if (s == null) {
            val held = Hub.snap?.positions?.any { it.quantity > 0 } == true
            if (failingForMs > 30000 && !lostTold && Hub.snap?.marketOpen == true) {
                lostTold = true
                post(LOST_ID, builder(ALERTS, "Lost chartApp", if (held) "You hold a position and the phone cannot see it. Check Kite." else "No prices or alerts until it is back.").build())
            }
            show("Not connected")
            return
        }
        if (lostTold) { lostTold = false; nm.cancel(LOST_ID) }
        val parts = mutableListOf<String>()
        if (s.spot != null) parts += "${s.spotName} ${price(s.spot)}"
        s.options.forEach { o -> parts += "${o.type} ${price(o.ltp)}" + (o.vwapPct?.let { if (it < 0) " below VWAP" else " above VWAP" } ?: "") }
        parts += "P&L ${signedRupees(s.pnl)}"
        show(parts.joinToString("  ·  "))

        if (s.marketOpen || s.positions.any { it.quantity > 0 } || Hub.screenOn) shutSince = 0
        else if (shutSince == 0L) shutSince = System.currentTimeMillis()
        else if (System.currentTimeMillis() - shutSince > 10 * 60000) stopSelf()
    }

    private fun show(line: String) {
        if (line == lastLine) return
        lastLine = line
        post(LIVE_ID, liveNote(line))
    }

    private fun tell(list: List<Alert>) {
        for (a in list.takeLast(5)) {
            val b = builder(ALERTS, a.title, a.body).setAutoCancel(true).setWhen(a.at).setShowWhen(true).setContentIntent(open(a, null))
            // these open the order sheet in the app; nothing is sent from the notification
            if (a.token != null && a.level != "bad") b.addAction(action("BUY…", open(a, "buy")))
            if (Hub.snap?.held(a.token) != null) b.addAction(action("SELL…", open(a, "sell")))
            post((a.id and 0x3fffffff).toInt() + 10, b.build())
        }
    }

    private fun action(label: String, pi: PendingIntent) = Notification.Action.Builder(null, label, pi).build()

    private fun open(a: Alert, side: String?): PendingIntent {
        val i = Intent(this, MainActivity::class.java).setAction("open-${a.id}-$side").putExtra(OPEN_ALERT, a.id)
        if (side != null) i.putExtra(OPEN_TOKEN, a.token).putExtra(OPEN_SIDE, side)
        return PendingIntent.getActivity(this, 0, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    private fun builder(channel: String, title: String, body: String) =
        Notification.Builder(this, channel).setSmallIcon(R.drawable.ic_stat).setContentTitle(title).setContentText(body)
            .setStyle(Notification.BigTextStyle().bigText(body)).setVisibility(Notification.VISIBILITY_PRIVATE)

    private fun liveNote(line: String): Notification {
        val tap = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(this, 0, Intent(this, FeedService::class.java).setAction(STOP), PendingIntent.FLAG_IMMUTABLE)
        return builder(LIVE, if (Hub.snap?.mock == true) "Champ (mock)" else "Champ", line)
            .setOngoing(true).setOnlyAlertOnce(true).setContentIntent(tap).addAction(action("Stop alerts", stop)).build()
    }

    private fun post(id: Int, n: Notification) {
        if (Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) nm.notify(id, n)
    }
}
