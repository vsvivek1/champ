package app.champ.phone

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

class MainActivity : ComponentActivity() {
    private var ticket by mutableStateOf<Ticket?>(null)
    private var tab by mutableStateOf(Tab.LIVE)
    private var code by mutableStateOf<Pairing?>(null)      // a scanned code waits for a yes

    private val askNotify = registerForActivityResult(ActivityResultContracts.RequestPermission()) { startFeed() }

    override fun onCreate(b: Bundle?) {
        super.onCreate(b)
        Hub.load(this)
        if (b == null) read(intent)
        setContent {
            ChampApp(
                tab = tab, onTab = { tab = it },
                ticket = ticket, onTicket = { ticket = it },
                scanned = code, onScannedDone = { code = null },
                onPaired = { Hub.pair(this, it); begin() },
                onUnpair = { FeedService.stop(this); Hub.unpair(this) },
            )
        }
        if (Hub.pairing != null) begin()
    }

    override fun onNewIntent(i: Intent) { super.onNewIntent(i); read(i) }

    private fun read(i: Intent) {
        i.dataString?.let { code = Pairing.ofCode(it) }
        if (!i.hasExtra(FeedService.OPEN_ALERT)) return
        val alert = Hub.alerts.firstOrNull { it.id == i.getLongExtra(FeedService.OPEN_ALERT, 0) }
        val side = i.getStringExtra(FeedService.OPEN_SIDE)
        val token = i.getLongExtra(FeedService.OPEN_TOKEN, 0)
        tab = Tab.ALERTS
        ticket = if (side != null && token > 0) Ticket(side == "buy", token, alert?.symbol ?: "", alert) else null
    }

    private fun begin() {
        if (Build.VERSION.SDK_INT >= 33) askNotify.launch(Manifest.permission.POST_NOTIFICATIONS) else startFeed()
    }

    @SuppressLint("BatteryLife")    // a sideloaded app for one person: alerts must arrive while the phone sleeps
    private fun startFeed() {
        if (Hub.pairing == null) return
        FeedService.start(this)
        val p = getSharedPreferences("asked", MODE_PRIVATE)
        if (!getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName) && !p.getBoolean("battery", false)) {
            p.edit().putBoolean("battery", true).apply()
            try { startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName"))) }
            catch (e: Exception) { /* the phone has no such screen */ }
        }
    }

    override fun onStart() { super.onStart(); Hub.screenOn = true }
    override fun onStop() { super.onStop(); Hub.screenOn = false }
}
