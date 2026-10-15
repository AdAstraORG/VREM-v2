package org.vrem.sensor

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import org.json.JSONObject
import org.vrem.sensor.calibrate.Biquad
import org.vrem.sensor.calibrate.Calibration
import org.vrem.sensor.calibrate.Calibrator
import org.vrem.sensor.calibrate.Envelope
import org.vrem.sensor.node.ReasonLabels
import kotlin.math.acos
import kotlin.math.sqrt

/**
 * Guided calibration — the two-attitude rest, turned into a flow any
 * volunteer can run (docs/node-app-calibration.md §flow).
 *
 * Flow: placement (still, any attitude) → rest 60 s → move to a clearly
 * different attitude (checked ≥ 20°) → rest 60 s → optional third attitude →
 * verdict → instrument check. The verdict and the record are the ported
 * protocol's own output — the app adds no numbers of its own.
 *
 * The honesty line, enforced in the copy: the final screen verifies the
 * INSTRUMENT (corrected |accel| ≈ 1 g, a tap shows up and settles, the floor
 * is inside a wide sanity band). It never claims the phone will detect
 * earthquakes — that needs a real event and stays unsaid.
 */
class CalibrationActivity : Activity(), SensorEventListener {

    private enum class Step { PLACEMENT, REST, MOVE_WAIT, OFFER, VERDICT, INSTRUMENT }

    private lateinit var sensorManager: SensorManager
    private lateinit var titleView: TextView
    private lateinit var bigView: TextView
    private lateinit var detailView: TextView
    private lateinit var progress: ProgressBar
    private lateinit var actionButton: Button
    private lateinit var secondaryButton: Button
    private val handler = Handler(Looper.getMainLooper())

    private var step = Step.PLACEMENT
    private var calibrator: Calibrator? = null
    private var liveFilters: Triple<Array<Biquad>, Array<Biquad>, Array<Envelope>>? = null

    private val lock = Object()
    private var lastEnvG = 0.0
    private var lastAccelMag = 0.0
    private var smoothedUp = doubleArrayOf(0.0, 0.0, 1.0)
    private val latestValues = HashMap<String, FloatArray>()
    private val accelTs = ArrayList<Long>()
    private var fs = 0.0

    private var stillSinceMs = 0L
    private var windowDeadline = 0L
    private var moveFrom = doubleArrayOf(0.0, 0.0, 1.0)
    private var moveCount = 0
    private var moveRejected = false
    private var tapSawPeak = false
    private var tapSettled = false
    private var tapPeak = 0.0
    private var tapWindowUntil = 0L
    private var lastCalibration: Calibration? = null
    /** What the action button does in the current step; set by the enter fns. */
    private var onAction: (() -> Unit)? = null

    private val restWindowMs = 60_000L
    private val stillRequiredMs = 4_000L
    private val minMoveAngleDeg = 20.0
    private val floorGateG = 0.00766

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        sensorManager = getSystemService(SENSOR_SERVICE) as SensorManager
        buildView()
        startSensors()
    }

    override fun onDestroy() {
        sensorManager.unregisterListener(this)
        handler.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    // -- UI ----------------------------------------------------------------

    private fun buildView() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(40, 48, 40, 40)
            gravity = Gravity.CENTER_HORIZONTAL
        }
        titleView = TextView(this).apply { textSize = 26f; text = "Calibración" }
        bigView = TextView(this).apply { textSize = 18f }
        detailView = TextView(this).apply { textSize = 14f }
        progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply { max = 1000 }
        actionButton = Button(this).apply { isVisible = false }
        secondaryButton = Button(this).apply { isVisible = false }
        root.addView(titleView)
        root.addView(bigView, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        root.addView(progress, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        root.addView(detailView, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        root.addView(actionButton)
        root.addView(secondaryButton)
        setContentView(root)
        actionButton.setOnClickListener { onAction?.invoke() }
        secondaryButton.setOnClickListener { onNextSecondary?.invoke() }
        enterPlacement()
    }

    private var onNextSecondary: (() -> Unit)? = null

    private fun setUi(big: String, detail: String, buttonText: String?, buttonEnabled: Boolean) {
        bigView.text = big
        detailView.text = detail
        if (buttonText == null) {
            actionButton.isVisible = false
            onAction = null
        } else {
            actionButton.isVisible = true
            actionButton.text = buttonText
            actionButton.isEnabled = buttonEnabled
        }
    }

    private fun setSecondary(text: String?, enabled: Boolean = true, action: (() -> Unit)? = null) {
        if (text == null) {
            secondaryButton.isVisible = false
            onNextSecondary = null
        } else {
            secondaryButton.isVisible = true
            secondaryButton.text = text
            secondaryButton.isEnabled = enabled
            onNextSecondary = action
        }
    }

    // -- steps ---------------------------------------------------------------

    private fun enterPlacement() {
        step = Step.PLACEMENT
        stillSinceMs = 0
        progress.progress = 0
        titleView.text = "Calibración · apoyo"
        lastCalibration = null
        calibrator = null
        accelTs.clear()
        // setUi() only ever NULLS `onAction` (on the null-button-text path);
        // it never assigns one. So the action has to be set here, and the
        // button text must be non-null so setUi does not clear it or hide the
        // view. Previously this passed null: the action was wiped and the
        // button hidden, and the tick could only toggle isEnabled on a GONE
        // button whose action was null -- no way out of this screen.
        onAction = { enterRest(1) }
        setUi("Apoya el teléfono sobre una superficie estable",
            "Mide su calibración", "Empezar", false)
        setSecondary(null)
    }

    private fun enterRest(n: Int) {
        step = Step.REST
        windowDeadline = System.currentTimeMillis() + restWindowMs
        moveRejected = false
        titleView.text = "Calibración · actitud $n en reposo"
        setUi("En reposo…", "No toques el teléfono. Si se mueve, la ventana se reinicia.", null, false)
        setSecondary(null)
    }

    private fun enterMove(n: Int) {
        step = Step.MOVE_WAIT
        moveCount = n
        moveFrom = synchronized(lock) { smoothedUp.copyOf() }
        moveRejected = false
        titleView.text = "Calibración · actitud %d: muévelo".format(n + 1)
        onAction = {
            val angle = synchronized(lock) { angleBetween(moveFrom, smoothedUp) }
            val still = synchronized(lock) { lastEnvG < floorGateG }
            if (!still) {
                setUi("Levántalo y apóyalo en un ángulo CLARAMENTE distinto",
                    "espera a que esté quieto otra vez…", "Ya lo apoyé", false)
            } else if (angle < minMoveAngleDeg) {
                moveRejected = true
                setUi("Levántalo y apóyalo en un ángulo CLARAMENTE distinto",
                    "el cambio medido fue de %.0f° — más distinto todavía (mínimo ~%d°). Levántalo y apóyalo de otro modo."
                        .format(angle, minMoveAngleDeg.toInt()),
                    "Ya lo apoyé", false)
            } else {
                enterRest(n + 1)
            }
        }
        if (n == 1) {
            setSecondary("Saltar (la ganancia valdrá solo para una actitud)") { finishFlow() }
        } else {
            setSecondary(null)
        }
        setUi("Levántalo y apóyalo en un ángulo CLARAMENTE distinto",
            "Esto es lo que demuestra que la ganancia no depende de la actitud: un error de escala y un sesgo fijo se ven idénticos en una sola actitud. Apóyalo, espera a que esté quieto y pulsa.",
            "Ya lo apoyé", false)
    }

    private fun enterOffer() {
        step = Step.OFFER
        titleView.text = "Calibración · ¿una actitud más?"
        progress.progress = 0
        onAction = { enterMove(2) }
        setUi("Dos actitudes ya separan escala de sesgo",
            "Una tercera refuerza la evidencia (la confianza alta la pide).",
            "Añadir una tercera actitud", true)
        setSecondary("Ver el resultado") { finishFlow() }
    }

    private fun finishFlow() {
        lastCalibration = calibrator?.result()
        enterVerdict()
    }

    private fun enterVerdict() {
        step = Step.VERDICT
        progress.progress = 0
        val cal = lastCalibration
        if (cal == null) {
            enterPlacement()
            return
        }
        titleView.text = if (cal.usable) "Calibración lograda" else "No se pudo calibrar"
        setUi(verdictHeadline(cal), verdictDetail(cal), null, false)
        setSecondary("Copiar registro") { copyRecord(cal) }
        if (cal.usable) {
            onAction = { enterInstrument() }
            setUi(verdictHeadline(cal), verdictDetail(cal), "Continuar a la prueba del instrumento", true)
        } else {
            onAction = { calibrator = null; accelTs.clear(); enterPlacement() }
            setUi(verdictHeadline(cal), verdictDetail(cal), "Repetir la calibración", true)
        }
        saveRecord(cal)
    }

    private fun enterInstrument() {
        step = Step.INSTRUMENT
        titleView.text = "Prueba del instrumento"
        tapWindowUntil = 0
        tapPeak = 0.0
        tapSawPeak = false
        tapSettled = false
        setUi("Comprobando…", "Mantén el teléfono en reposo 3 s antes de la prueba.", null, false)
        handler.postDelayed({ promptTap() }, 3_000)
    }

    private fun promptTap() {
        if (step != Step.INSTRUMENT) return
        tapWindowUntil = System.currentTimeMillis() + 10_000
        tapPeak = 0.0
        tapSawPeak = false
        tapSettled = false
        setUi("Toca la mesa junto al teléfono",
            "Debe verse el golpe y volver a la calma. (Esto comprueba el instrumento, no la detección de sismos — eso solo lo prueba un sismo real.)",
            null, false)
        handler.postDelayed({ evaluateInstrument() }, 10_500)
    }

    private fun evaluateInstrument() {
        if (step != Step.INSTRUMENT) return
        val cal = lastCalibration!!
        val gain = cal.accelGain ?: 1.0
        val corrected = lastAccelMag * gain
        val correctedOk = Math.abs(corrected - Calibrator.G0) / Calibrator.G0 < 0.02
        val tapOk = tapSawPeak && tapSettled
        val floor = cal.siteFloorMg ?: 0.0
        // Wide sanity band only: 0.2–200 mg. A narrow "expected" band would
        // hardcode THIS phone's numbers, and the app must not claim to know
        // another model's floor (N=1 hardware caveat).
        val floorOk = floor in 0.2..200.0
        val ok = correctedOk && tapOk && floorOk
        titleView.text = if (ok) "Instrumento verificado" else "El instrumento falló la prueba"
        onAction = { if (ok) finish() else { calibrator = null; accelTs.clear(); enterPlacement() } }
        setUi(
            listOf(
                "acelerómetro corregido: %.3f g — %s".format(corrected / Calibrator.G0, if (correctedOk) "OK" else "FALLA"),
                "respuesta al golpe: %s (pico %.0f mg)".format(if (tapOk) "OK" else "FALLA", tapPeak * 1000),
                "piso de ruido: %.2f mg — %s".format(floor, if (floorOk) "OK" else "FALLA"),
            ).joinToString("\n"),
            "Esta prueba verifica el instrumento. No afirma que el teléfono detecte sismos — eso lo decidirán los datos cuando ocurra uno.",
            if (ok) "Listo" else "Repetir la calibración",
            true,
        )
    }

    private fun verdictHeadline(cal: Calibration): String = when (cal.confidence) {
        "high" -> "Alta confianza"
        "medium" -> "Confianza media"
        "low" -> "Confianza baja"
        else -> "No se puede decir"
    }

    private fun verdictDetail(cal: Calibration): String {
        val sb = StringBuilder()
        sb.append("ganancia: ").append(cal.accelGain?.let { "%.4f".format(it) } ?: "—").append('\n')
        sb.append("piso del sitio: ").append(cal.siteFloorMg?.let { "%.2f mg".format(it) } ?: "—").append('\n')
        sb.append("actitudes vistas: ").append(cal.orientationSpreadDeg?.let { "%.0f°".format(it) } ?: "—")
            .append(" · ventanas de reposo: ").append(cal.restWindows)
        // N26: the count that was DROPPED is now visible. Run 4 kept 4 windows
        // and run 5 kept 2 under the same procedure, and nothing said why;
        // jitter fragmenting one long stillness into sub-30 s pieces is the
        // kind of thing a volunteer can fix by holding stiller, so it is worth
        // saying out loud rather than hiding behind a smaller number.
        .append(" de ").append(cal.windowsSeen).append(" vistas")
            .append('\n')
        cal.recalibrateAfterDays?.let { sb.append("recalibrar en ~").append("%.1f días".format(it)).append('\n') }
        // D6: BOTH lists, or neither. This listed refusals only, so on a record
        // that also carried a `drift-span-too-short` caveat the caveat vanished
        // from the first screen a volunteer reads -- and the fallback below then
        // claimed "la ganancia valió para cada actitud probada" on a record
        // whose own `single-attitude` caveat says the opposite. Rendered the
        // producer's raw prose, too: it arrives in English for refusals and
        // Spanish for caveats, so this was already bilingual.
        // Codes and Spanish labels come from `ReasonLabels`, the same source the
        // export screen reads, so the two surfaces cannot drift apart.
        val bullets = ReasonLabels.bullets(
            cal.refusals.map { it.code },
            cal.caveats.map { it.code },
        )
        if (bullets.isNotEmpty()) {
            sb.append('\n').append("Se registra, pero no se afirma:")
            bullets.forEach { sb.append('\n').append(it) }
        } else {
            // Only when there are genuinely no reasons. A calibrated record may
            // carry caveats, so `usable` alone is not licence to call it clean.
            sb.append("\nSin objeciones: la ganancia valió para cada actitud probada.")
        }
        return sb.toString()
    }

    private fun copyRecord(cal: Calibration) {
        // The registry shape, not the raw record: `config/nodes.json` wants the
        // object under a `calibration` key, and pasting the bare record into an
        // entry gets it wrong in a way the schema will catch only later.
        val json = org.vrem.sensor.node.CalibrationExporter.registryEntry(
            cal.toRecord(),
            measuredBy = null,
        )
        copyToClipboard("calibration", json)
        detailView.text = detailView.text.toString() + "\n\n(registro copiado — envíalo al operador)"
    }

    private fun saveRecord(cal: Calibration) {
        val json = org.vrem.sensor.node.Json.encodePretty(cal.toRecord())
        getSharedPreferences("calibration", MODE_PRIVATE)
            .edit()
            .putString("record", json)
            .putLong("saved_at_ms", System.currentTimeMillis())
            .apply()
        // ... and into the node's own store, so the export screen has it and
        // the drift alarm has a fitted mean to watch after a restart.
        val ns = org.vrem.sensor.node.NodeSettings(this)
        ns.calibrationRecordJson = json
        cal.accelMagnitudeMean?.let { if (it > 0) ns.calibratedMean = it }
    }

    // -- sensors -----------------------------------------------------------

    private fun startSensors() {
        listOf(Sensor.TYPE_ACCELEROMETER, Sensor.TYPE_LINEAR_ACCELERATION, Sensor.TYPE_GYROSCOPE)
            .mapNotNull(sensorManager::getDefaultSensor)
            .forEach { sensorManager.registerListener(this, it, SensorManager.SENSOR_DELAY_GAME) }
        handler.postDelayed({ tick() }, 100)
    }

    override fun onSensorChanged(event: SensorEvent) {
        val type = event.sensor.type
        synchronized(lock) {
            when (type) {
                Sensor.TYPE_ACCELEROMETER -> {
                    val a = event.values
                    lastAccelMag = sqrt(a[0].toDouble() * a[0] + a[1] * a[1] + a[2] * a[2])
                    if (lastAccelMag > 0.0) {
                        for (i in 0..2) smoothedUp[i] = 0.95 * smoothedUp[i] + 0.05 * (a[i] / lastAccelMag)
                        val m = sqrt(smoothedUp[0] * smoothedUp[0] + smoothedUp[1] * smoothedUp[1] + smoothedUp[2] * smoothedUp[2])
                        if (m > 0.0) for (i in 0..2) smoothedUp[i] /= m
                    }
                    val now = System.currentTimeMillis()
                    if (calibrator == null) {
                        accelTs.add(now)
                        if (accelTs.size >= 40) measureRateAndStart()
                    } else {
                        latestValues["linear_acceleration"]?.let { lin ->
                            latestValues["gyroscope"]?.let { gyro ->
                                calibrator!!.observe(
                                    now / 1000.0,
                                    doubleArrayOf(a[0].toDouble(), a[1].toDouble(), a[2].toDouble()),
                                    doubleArrayOf(lin[0].toDouble(), lin[1].toDouble(), lin[2].toDouble()),
                                    doubleArrayOf(gyro[0].toDouble(), gyro[1].toDouble(), gyro[2].toDouble()),
                                )
                            }
                        }
                    }
                }
                Sensor.TYPE_LINEAR_ACCELERATION -> {
                    latestValues["linear_acceleration"] = event.values.copyOf()
                    liveFilters?.let { (hp, lp, env) ->
                        var env2 = 0.0
                        for (i in 0..2) {
                            val v = env[i].step(lp[i].step(hp[i].step(event.values[i].toDouble())))
                            env2 += v * v
                        }
                        lastEnvG = sqrt(env2) / Calibrator.G0
                        // tap test: peak then settle, judged on the live envelope
                        if (step == Step.INSTRUMENT && tapWindowUntil > System.currentTimeMillis()) {
                            if (lastEnvG > tapPeak) tapPeak = lastEnvG
                            if (lastEnvG >= 0.01) tapSawPeak = true
                            if (tapSawPeak && lastEnvG < floorGateG) tapSettled = true
                        }
                    }
                }
                Sensor.TYPE_GYROSCOPE -> latestValues["gyroscope"] = event.values.copyOf()
            }
        }
    }

    /** The same band-pass chain the Calibrator uses, at the measured rate. */
    private fun measureRateAndStart() {
        val ts = accelTs.toList()
        val gaps = (1 until ts.size).map { (ts[it] - ts[it - 1]).toDouble() }.filter { it in 1.0..100.0 }
        if (gaps.isEmpty()) return
        fs = 1000.0 / gaps.sorted()[gaps.size / 2]
        liveFilters = Triple(
            Array(3) { Biquad("highpass", 1.0, fs) },
            Array(3) { Biquad("lowpass", 8.0, fs) },
            Array(3) { Envelope(0.25, fs) },
        )
        calibrator = Calibrator("vrem-self", rateHz = fs)
        accelTs.clear()
    }

    override fun onAccuracyChanged(sensor: Sensor, accuracy: Int) = Unit

    // -- the 10 Hz flow tick -----------------------------------------------

    private fun tick() {
        handler.postDelayed({ tick() }, 100)
        val now = System.currentTimeMillis()
        synchronized(lock) {
            val still = lastEnvG < floorGateG
            when (step) {
                Step.PLACEMENT -> {
                    val tiltDeg = Math.toDegrees(acos(smoothedUp[2].coerceIn(-1.0, 1.0)))
                    if (still) {
                        if (stillSinceMs == 0L) stillSinceMs = now
                        val held = now - stillSinceMs
                        progress.progress = ((held.toFloat() / stillRequiredMs) * 1000).toInt().coerceIn(0, 1000)
                        // Reveal, not just enable: the button starts GONE and
                        // only becomes the way forward once stillness is held.
                        val ready = held >= stillRequiredMs
                        actionButton.isVisible = ready
                        actionButton.isEnabled = ready
                        bigView.text = "Apoya el teléfono sobre una superficie estable"
                        detailView.text = if (ready) {
                        "inclinación %.0f° · quieto. Puedes empezar. (movimiento %.2f mg, puerta %.2f mg)"
                            .format(tiltDeg, lastEnvG * 1000.0, floorGateG * 1000.0)
                    } else {
                        "inclinación %.0f° · quieto %d/%d s — cualquier ángulo vale, lo que importa es que esté quieto (movimiento %.2f mg, puerta %.2f mg)".format(
                            tiltDeg, held / 1000, stillRequiredMs / 1000,
                            lastEnvG * 1000.0, floorGateG * 1000.0,
                        )
                    }
                } else {
                    stillSinceMs = 0
                    progress.progress = 0
                    actionButton.isVisible = false
                    actionButton.isEnabled = false
                    bigView.text = "Apoya el teléfono sobre una superficie estable"
                    detailView.text = "se detecta movimiento — espera… (movimiento %.2f mg, puerta %.2f mg)".format(
                        lastEnvG * 1000.0, floorGateG * 1000.0,
                    )
                }
                }
                Step.REST -> {
                    if (!still) {
                        windowDeadline = now + restWindowMs
                        bigView.text = "En reposo…"
                        detailView.text = "✗ movimiento detectado — la ventana se reinicia"
                    } else {
                        val left = (windowDeadline - now).coerceAtLeast(0)
                        progress.progress = ((1.0f - left.toFloat() / restWindowMs) * 1000).toInt().coerceIn(0, 1000)
                        bigView.text = "En reposo…"
                        detailView.text = "✓ quieto — %d s restantes. No toques el teléfono.".format(left / 1000)
                        if (left <= 0L) {
                            when {
                                moveCount == 0 -> enterMove(1)
                                moveCount == 1 -> enterOffer()
                                else -> finishFlow()
                            }
                        }
                    }
                }
                Step.MOVE_WAIT -> {
                    val angle = angleBetween(moveFrom, smoothedUp)
                    if (moveRejected) {
                        // a rejected attempt needs a NEW pick-up-put-down: re-arm
                        // only once the phone moves again and settles somewhere
                        if (!still || angle >= minMoveAngleDeg) {
                            moveFrom = smoothedUp.copyOf()
                            moveRejected = false
                        }
                        actionButton.isEnabled = false
                    } else {
                        actionButton.isEnabled = still
                        detailView.text = "cambio medido hasta ahora: %.0f° · %s".format(
                            angle,
                            if (still) "pulsa cuando lo hayas apoyado" else "esperando que esté quieto…",
                        )
                    }
                }
                else -> {} // OFFER, VERDICT, INSTRUMENT: static screens
            }
        }
    }

    private fun angleBetween(a: DoubleArray, b: DoubleArray): Double {
        val ma = sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2])
        val mb = sqrt(b[0] * b[0] + b[1] * b[1] + b[2] * b[2])
        if (ma == 0.0 || mb == 0.0) return 0.0
        var d = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (ma * mb)
        return Math.toDegrees(acos(d.coerceIn(-1.0, 1.0)))
    }
}

private var View.isVisible: Boolean
    get() = visibility == View.VISIBLE
    set(value) {
        visibility = if (value) View.VISIBLE else View.GONE
    }
