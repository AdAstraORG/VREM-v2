package org.vrem.sensor

import android.app.Activity
import android.os.Bundle
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.net.wifi.WifiManager
import android.text.format.Formatter
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

class MainActivity : Activity(), SensorEventListener {
    private lateinit var sensorManager: SensorManager
    private lateinit var statusText: TextView
    private lateinit var endpointText: TextView
    private lateinit var toggleButton: Button
    private val latest = mutableMapOf<String, FloatArray>()
    private val executor = Executors.newSingleThreadScheduledExecutor()
    private var broadcaster: ScheduledFuture<*>? = null
    private var server: SensorWebSocketServer? = null
    private var running = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        sensorManager = getSystemService(SENSOR_SERVICE) as SensorManager
        buildView()
    }

    private fun buildView() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(40, 48, 40, 40)
            gravity = Gravity.CENTER_HORIZONTAL
        }
        val title = TextView(this).apply {
            text = "VREM-S"
            textSize = 32f
        }
        val subtitle = TextView(this).apply {
            text = "Sensor framework para la red local"
            textSize = 16f
        }
        endpointText = TextView(this).apply { textSize = 15f }
        statusText = TextView(this).apply { textSize = 15f; text = "Detenido" }
        toggleButton = Button(this).apply {
            text = "Iniciar retransmision"
            setOnClickListener { if (running) stopBroadcast() else startBroadcast() }
        }
        val calibrateButton = Button(this).apply {
            text = "Calibrar dispositivo"
            setOnClickListener { startActivity(android.content.Intent(this@MainActivity, CalibrationActivity::class.java)) }
        }
        val nodeButton = Button(this).apply {
            text = "Nodo VREM-S · datos y consentimiento"
            setOnClickListener { startActivity(android.content.Intent(this@MainActivity, ConsentActivity::class.java)) }
        }
        val exportButton = Button(this).apply {
            text = "Exportar calibración para el registro"
            setOnClickListener { startActivity(android.content.Intent(this@MainActivity, CalibrationExportActivity::class.java)) }
        }
        root.addView(title)
        root.addView(subtitle)
        root.addView(endpointText)
        root.addView(statusText)
        root.addView(toggleButton)
        root.addView(calibrateButton)
        root.addView(nodeButton)
        root.addView(exportButton)
        setContentView(root)
        updateEndpoint()
    }

    private fun startBroadcast() {
        if (running) return
        val port = 8765
        server = SensorWebSocketServer(port, ::sensorPayload) { message ->
            runOnUiThread { statusText.text = message }
        }.also { it.start() }
        registerSensors()
        broadcaster = executor.scheduleAtFixedRate({ server?.broadcastSensorFrame() }, 0, 50, TimeUnit.MILLISECONDS)
        running = true
        toggleButton.text = "Detener retransmision"
        statusText.text = "Iniciando servidor..."
    }

    private fun stopBroadcast() {
        broadcaster?.cancel(false)
        broadcaster = null
        unregisterSensors()
        server?.stop()
        server = null
        running = false
        toggleButton.text = "Iniciar retransmision"
        statusText.text = "Detenido"
    }

    private fun registerSensors() {
        val types = listOf(Sensor.TYPE_ACCELEROMETER, Sensor.TYPE_GYROSCOPE, Sensor.TYPE_LINEAR_ACCELERATION, Sensor.TYPE_ROTATION_VECTOR)
        types.mapNotNull(sensorManager::getDefaultSensor).forEach {
            sensorManager.registerListener(this, it, SensorManager.SENSOR_DELAY_GAME)
        }
    }

    private fun unregisterSensors() = sensorManager.unregisterListener(this)

    override fun onSensorChanged(event: SensorEvent) {
        val name = when (event.sensor.type) {
            Sensor.TYPE_ACCELEROMETER -> "accelerometer"
            Sensor.TYPE_GYROSCOPE -> "gyroscope"
            Sensor.TYPE_LINEAR_ACCELERATION -> "linear_acceleration"
            Sensor.TYPE_ROTATION_VECTOR -> "rotation_vector"
            else -> return
        }
        synchronized(latest) {
            latest[name] = event.values.copyOf()
        }
    }

    override fun onAccuracyChanged(sensor: Sensor, accuracy: Int) = Unit

    private fun sensorPayload(): String = synchronized(latest) {
        val sensors = JSONObject()
        latest.forEach { (name, values) -> sensors.put(name, JSONArray(values.toList())) }
        JSONObject()
            .put("type", "sensor_frame")
            .put("source", "VREM-S")
            .put("timestamp", System.currentTimeMillis())
            .put("sensors", sensors)
            .toString()
    }

    private fun updateEndpoint() {
        val wifi = applicationContext.getSystemService(WIFI_SERVICE) as WifiManager
        val address = Formatter.formatIpAddress(wifi.connectionInfo.ipAddress)
        endpointText.text = String.format(Locale.US, "ws://%s:8765  |  conecte ambos dispositivos a la misma Wi-Fi", address)
    }

    override fun onDestroy() {
        stopBroadcast()
        executor.shutdownNow()
        super.onDestroy()
    }
}