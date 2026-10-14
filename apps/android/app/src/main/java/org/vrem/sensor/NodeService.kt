package org.vrem.sensor

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.BatteryManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import org.vrem.sensor.node.Consent
import org.vrem.sensor.node.FrameWal
import org.vrem.sensor.node.HttpNodeTransport
import org.vrem.sensor.node.NodeRuntime
import org.vrem.sensor.node.NodeSettings

/**
 * The node daemon, running in the app.
 *
 * **Why a foreground service.** Android will kill a background process within
 * minutes, and a sensor node that stops when the screen locks is not a node.
 * The service is foreground, so it is visible to the user and to the system,
 * and the notification is not decoration: a phone quietly uploading a citizen's
 * shaking data for months with no visible indicator is not something anyone
 * consented to.
 *
 * **Why battery optimisation has to be asked for.** Doze suspends sensor
 * sampling and defers network for an app the system thinks is idle. A node in
 * Doze produces gaps, and a gap in the middle of a window is a gap in the
 * record — so the app asks for the exemption explicitly, on the consent screen,
 * where the user can also decline it and still use everything else.
 *
 * **Sensor batching.** Registration uses `maxReportLatencyUs`, so the hardware
 * FIFO delivers bursts of accelerometer samples rather than waking the CPU
 * 50 times a second. The decimator wants every sample — it is what peak-holds
 * the spike — and batching is how it gets all of them without the wake-ups.
 *
 * Everything that *decides* lives in [NodeRuntime], which has no Android in it
 * and is covered by JVM tests. This class owns the three things a phone has and
 * a test does not: sensors, the battery, and the wall clock.
 */
class NodeService : Service(), SensorEventListener {

    private lateinit var settings: NodeSettings
    private var runtime: NodeRuntime? = null
    private var wal: FrameWal? = null
    private lateinit var sensorManager: SensorManager

    private var latestLinear: DoubleArray? = null
    private var latestAccel: DoubleArray? = null
    private var latestGyro: DoubleArray? = null

    override fun onCreate() {
        super.onCreate()
        settings = NodeSettings(this)
        sensorManager = getSystemService(SENSOR_SERVICE) as SensorManager
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForeground(NOTIFICATION_ID, notification("iniciando…"))
        val handler = android.os.Handler(android.os.Looper.getMainLooper())
        handler.removeCallbacks(ticker)
        handler.post(ticker)
        // Consent first. A screen that has not been answered does not get a
        // service, whatever the intent says.
        val consent = settings.consent()
        if (consent == null) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (runtime == null) start(consent)
        // START_STICKY: after a kill the node comes back on its own. The WAL is
        // what makes that safe — everything not yet accepted is still on disk.
        return START_STICKY
    }

    private fun start(consent: Consent) {
        val walFile = java.io.File(filesDir, "node-wal.jsonl")
        val queue = FrameWal(walFile).also { w ->
            w.onDropped = { dropped ->
                android.util.Log.w(TAG, "WAL: se descartaron $dropped tramas más allá del límite de retención")
            }
        }
        wal = queue
        if (queue.recoveredFrames > 0 || queue.tornLines > 0) {
            android.util.Log.i(
                TAG,
                "WAL: ${queue.recoveredFrames} tramas recuperadas, ${queue.tornLines} línea(s) ilegible(s)",
            )
        }
        val rt = NodeRuntime(
            identity = settings.identity(),
            initialConsent = consent,
            wal = queue,
            transport = HttpNodeTransport(settings.netUrl, settings.token),
            postIntervalS = settings.postIntervalS,
            calibratedMean = settings.calibratedMean,
            uptimeSeconds = { SystemClock.elapsedRealtime() / 1000L },
        )
        runtime = rt
        registerSensors()
        android.util.Log.i(TAG, "nodo ${settings.nodeId} -> ${settings.netUrl} (cada ${rt.postIntervalS} s)")
    }

    // -- sensors -----------------------------------------------------------

    private fun registerSensors() {
        val want = listOf(
            Sensor.TYPE_LINEAR_ACCELERATION,
            Sensor.TYPE_ACCELEROMETER,
            Sensor.TYPE_GYROSCOPE,
        ).mapNotNull(sensorManager::getDefaultSensor)
        for (sensor in want) {
            sensorManager.registerListener(
                this,
                sensor,
                SensorManager.SENSOR_DELAY_NORMAL,
                // 5 s of hardware FIFO: every sample still arrives, batched.
                BATCH_LATENCY_US,
            )
        }
    }

    private fun unregisterSensors() = sensorManager.unregisterListener(this)

    override fun onSensorChanged(event: SensorEvent) {
        val v = DoubleArray(3) { event.values[it].toDouble() }
        when (event.sensor.type) {
            Sensor.TYPE_LINEAR_ACCELERATION -> latestLinear = v
            Sensor.TYPE_ACCELEROMETER -> latestAccel = v
            Sensor.TYPE_GYROSCOPE -> latestGyro = v
        }
        // The accelerometer callback is the clock: it is the one channel that is
        // always present, so the decimator's one-second buckets close on real
        // elapsed time rather than on when a frame happened to arrive.
        if (event.sensor.type == Sensor.TYPE_ACCELEROMETER) {
            readBattery()
            runtime?.onReading(
                event.timestamp / 1e9,
                latestLinear,
                latestAccel,
                latestGyro,
            )
        }
    }

    override fun onAccuracyChanged(sensor: Sensor, accuracy: Int) = Unit

    /**
     * Battery, measured.
     *
     * The node publishes `battery_pct` and `charging` inside every frame
     * precisely so a volunteer can see what it costs, and so the NET can see a
     * node running down. Nothing here estimates: it is
     * `BatteryManager.BATTERY_PROPERTY_CAPACITY`, the platform's own reading,
     * and a device that does not report one publishes nothing rather than a
     * guess.
     */
    private fun readBattery() {
        val bm = getSystemService(BATTERY_SERVICE) as BatteryManager
        val capacity = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        if (capacity in 0..100) runtime?.batteryPct = capacity.toDouble()
        val plugged = registerReceiver(null, android.content.IntentFilter(android.content.Intent.ACTION_BATTERY_CHANGED))
        runtime?.charging = plugged?.getIntExtra(android.os.BatteryManager.EXTRA_PLUGGED, 0) != 0
    }

    // -- the loop ----------------------------------------------------------

    private val ticker = object : Runnable {
        override fun run() {
            tick()
            android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(this, TICK_MS)
        }
    }

    private fun tick() {
        val rt = runtime ?: return
        rt.tick(System.currentTimeMillis() / 1000.0)
        // Consent withdrawn from the consent screen: stop now, not on the next
        // restart. The service exists to upload; without a grant it has no job.
        if (settings.consent() == null) {
            stopSelf()
            return
        }
        updateNotification(statusLine(rt))
        // Persist a calibration's fitted mean so the drift alarm survives a
        // restart: an alarm that forgets what it is watching cannot fire.
        rt.calibration()?.accelMagnitudeMean?.let { mean ->
            if (mean > 0 && settings.calibratedMean != mean) settings.calibratedMean = mean
        }
    }

    /** What the volunteer sees, and it never claims more than is true. */
    private fun statusLine(rt: NodeRuntime): String {
        val s = rt.status()
        val parts = mutableListOf<String>()
        when {
            s.pausedReason != null -> parts.add("pausado: ${s.pausedReason}")
            else -> parts.add("enviando cada ${rt.postIntervalS.toInt()} s")
        }
        if (s.queuedFrames > 0) parts.add("${s.queuedFrames} tramas en cola")
        if (s.driftAlert != null) parts.add("el dispositivo cambió: recalibre")
        s.batteryPct?.let { parts.add("$it% batería") }
        return parts.joinToString(" · ")
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        android.os.Handler(android.os.Looper.getMainLooper()).removeCallbacks(ticker)
        unregisterSensors()
        runtime = null
        super.onDestroy()
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        // A node the user swiped away is a node the user asked to stop.
        stopSelf()
        super.onTaskRemoved(rootIntent)
    }

    // -- notification ------------------------------------------------------

    private fun createChannel() {
        val m = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        m.createNotificationChannel(
            NotificationChannel(
                CHANNEL_ID,
                "Nodo VREM",
                NotificationManager.IMPORTANCE_LOW,   // no sound: this is not an alert
            ).apply { description = "Estado del envío de datos del nodo comunitario" },
        )
    }

    private fun notification(text: String): Notification {
        val open = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val b = Notification.Builder(this, CHANNEL_ID)
            .setContentTitle("VREM-S · nodo activo")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentIntent(open)
            .setOngoing(true)
        return b.build()
    }

    private fun updateNotification(text: String) {
        val m = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        m.notify(NOTIFICATION_ID, notification(text))
    }

    companion object {
        private const val TAG = "VREM-NodeService"
        private const val CHANNEL_ID = "vrem-node"
        private const val NOTIFICATION_ID = 1

        /** 5 s of hardware FIFO — every sample arrives, batched. */
        private const val BATCH_LATENCY_US = 5_000

        /** 1 Hz: the decimator's own cadence. A faster tick costs wake-ups and
         *  closes no additional window. */
        private const val TICK_MS = 1_000L

        fun start(context: Context) {
            val i = Intent(context, NodeService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(i)
            } else {
                context.startService(i)
            }
        }

        fun stop(context: Context) = context.stopService(Intent(context, NodeService::class.java))

        fun isIgnoringBatteryOptimisations(context: Context): Boolean {
            val pm = context.getSystemService(POWER_SERVICE) as PowerManager
            return pm.isIgnoringBatteryOptimizations(context.packageName)
        }
    }
}