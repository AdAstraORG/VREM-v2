package org.vrem.sensor

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.vrem.sensor.node.FrameWal
import org.vrem.sensor.node.NodeFrame
import org.vrem.sensor.node.NodeSettings

/**
 * The consent screen — the only thing that can turn uploading on, and the only
 * thing that can turn it off.
 *
 * **Consent is a screen, not a config file.** `granted_at_utc` is stamped by the
 * moment the box is ticked and `policy_version` is recorded beside it, because
 * the schema's `granted_at_utc` is *evidence of when the owner agreed*, and
 * evidence written automatically by the app on first run is not evidence. There
 * is no value of any other key in this app that starts an upload.
 *
 * **Un-ticking stops it immediately.** The service polls the grant every second
 * and stops the moment it is gone; nothing already queued is uploaded on the
 * way out. A promise that takes effect "when the queue drains" is not a
 * promise, it is a delay.
 *
 * **Spanish first.** This is a Venezuelan volunteer-facing screen and it is
 * written for the person reading it, not for the schema it feeds.
 */
class ConsentActivity : Activity() {

    private lateinit var settings: NodeSettings
    private lateinit var consentBox: CheckBox
    private lateinit var statusText: TextView
    private lateinit var summaryText: TextView
    private lateinit var startButton: Button

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        settings = NodeSettings(this)
        buildView()
        refresh()
    }

    private fun buildView() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(40, 48, 40, 40)
        }
        root.addView(TextView(this).apply {
            text = "Nodo VREM-S"
            textSize = 26f
        })
        root.addView(TextView(this).apply {
            text = "Compartir los datos de movimiento de este teléfono con VREM, " +
                "la red comunitaria de alerta sísmica de Venezuela."
            textSize = 14f
        })

        // -- consent ---------------------------------------------------------
        consentBox = CheckBox(this).apply {
            text = "Autorizo compartir mis datos de sensor con VREM"
            textSize = 16f
            setOnCheckedChangeListener { _, checked ->
                if (checked) {
                    settings.grantNow(POLICY_VERSION)
                    statusText.text = "Consentimiento registrado: ${consentStamp()}"
                    enableStart()
                } else {
                    // Immediate: stop the service first, then forget the grant.
                    NodeService.stop(this@ConsentActivity)
                    settings.setConsent(null)
                    statusText.text = "Consentimiento retirado. El envío se detuvo."
                    startButton.isEnabled = false
                }
                refreshSummary()
            }
        }
        root.addView(consentBox)

        root.addView(TextView(this).apply {
            text = "Al marcar esta casilla se guarda el momento exacto de tu acuerdo " +
                "y la versión de la política (v$POLICY_VERSION). Al quitarla, el envío " +
                "se detiene de inmediato y no se envía nada de lo que ya estuviera en cola.\n\n" +
                "Lo que se comparte: aceleración del teléfono, una vez por segundo, " +
                "sin más precisión que la ubicación que tú escribas. Lo que NO se " +
                "comparte: tu nombre, tu dirección, tu identificador de teléfono, ni " +
                "la señal cruda a 50 Hz — esa se queda en el teléfono."
            textSize = 13f
        })

        statusText = TextView(this).apply { textSize = 13f }
        root.addView(statusText)

        // -- identity --------------------------------------------------------
        root.addView(TextView(this).apply { text = "Identidad del nodo"; textSize = 18f })
        root.addView(field("Identificador (vrem-ve-...)", settings.nodeId) { v ->
            settings.nodeId = v
        })
        root.addView(field("Latitud", settings.latitude.toString()) { v ->
            v.toDoubleOrNull()?.let { settings.latitude = it }
        })
        root.addView(field("Longitud", settings.longitude.toString()) { v ->
            v.toDoubleOrNull()?.let { settings.longitude = it }
        })
        root.addView(field("Modelo", settings.model) { v -> settings.model = v })
        root.addView(field("Colocación (table/floor/wall/...)", settings.placement) { v ->
            settings.placement = v
        })
        root.addView(field("Etiqueta libre (casa, Mérida)", settings.label ?: "") { v ->
            settings.label = v
        })

        // -- the NET ---------------------------------------------------------
        root.addView(TextView(this).apply { text = "Servidor VREM-NET"; textSize = 18f })
        root.addView(field("URL", settings.netUrl) { v -> settings.netUrl = v })
        root.addView(
            field("Token de registro", "") { v -> settings.token = v }.apply {
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            },
        )
        root.addView(field("Intervalo de envío (s)", settings.postIntervalS.toString()) { v ->
            // Clamped on the way in, not on the way out: the NET's 120 s skew
            // bound caps what a node may ask for, and asking for more is not a
            // configuration the transport can honour.
            settings.postIntervalS = v.toDoubleOrNull() ?: settings.postIntervalS
        })

        // -- battery ---------------------------------------------------------
        root.addView(TextView(this).apply { text = "Batería"; textSize = 18f })
        val batteryButton = Button(this).apply {
            text = if (NodeService.isIgnoringBatteryOptimisations(this@ConsentActivity)) {
                "Exención de ahorro: activa"
            } else {
                "Pedir exención de ahorro de batería"
            }
            setOnClickListener { requestBatteryExemption() }
        }
        root.addView(batteryButton)
        root.addView(TextView(this).apply {
            text = "Sin esta exención, Android suspende los sensores cuando la " +
                "pantalla se apaga y el nodo deja de medir durante las horas de " +
                "mayor importance. Todo lo demás funciona igual si no la concedes."
            textSize = 13f
        })

        startButton = Button(this).apply {
            text = "Iniciar el nodo"
            setOnClickListener { startNode() }
        }
        root.addView(startButton)

        summaryText = TextView(this).apply { textSize = 13f }
        root.addView(summaryText)

        setContentView(ScrollView(this).apply { addView(root) })
    }

    private fun field(label: String, value: String, onChange: (String) -> Unit): EditText =
        EditText(this).apply {
            setText(value)
            hint = label
            textSize = 15f
            setOnFocusChangeListener { _, hasFocus -> if (!hasFocus) onChange(text.toString()) }
        }

    private fun consentStamp(): String =
        settings.consent()?.let { "${it.grantedAtUtc} · política v${it.policyVersion}" } ?: "—"

    private fun refresh() {
        val c = settings.consent()
        consentBox.isChecked = c != null
        statusText.text = if (c == null) {
            "Sin consentimiento: el nodo está detenido."
        } else {
            "Consentimiento: ${c.grantedAtUtc} · política v${c.policyVersion}"
        }
        enableStart()
        refreshSummary()
    }

    /** The gate on starting, stated once so every path uses the same rules. */
    private fun problems(): List<String> {
        val out = mutableListOf<String>()
        if (!settings.nodeIdValid()) out.add("El identificador no cumple el formato (vrem-ve-..., 4–64 caracteres).")
        if (!settings.hasPosition()) out.add("Falta la posición: no hay dónde colocar el nodo.")
        if (!settings.placementValid()) out.add("Colocación inválida.")
        if (settings.latitude !in 8.0..12.5 || settings.longitude !in -74.0..-59.0) {
            out.add("La posición está fuera de Venezuela — el NET la rechazaría.")
        }
        return out
    }

    private fun enableStart() {
        val problems = problems()
        startButton.isEnabled = settings.consent() != null && problems.isEmpty()
    }

    private fun refreshSummary() {
        val problems = problems()
        val sb = StringBuilder()
        if (problems.isNotEmpty()) {
            sb.append("Antes de iniciar:\n")
            problems.forEach { sb.append("· ").append(it).append('\n') }
        } else if (settings.consent() == null) {
            sb.append("Marca la casilla de consentimiento para poder iniciar.")
        } else {
            sb.append("Listo. El nodo enviará una vez cada ")
                .append(NodeFrame.clampPostInterval(settings.postIntervalS).toInt())
                .append(" s como máximo.\n")
        }
        sb.append("\nIntervalo efectivo: ")
            .append(NodeFrame.clampPostInterval(settings.postIntervalS).toInt())
            .append(" s (el límite del NET es 90 s: más que eso y las tramas ")
            .append("envejecen y dejan de contar como datos actuales).")
        summaryText.text = sb.toString()
    }

    private fun startNode() {
        NodeService.start(this)
        statusText.text = "Nodo iniciado. Los datos se envían cada " +
            "${NodeFrame.clampPostInterval(settings.postIntervalS).toInt()} s."
        refreshSummary()
    }

    /**
     * Ask for the battery-optimisation exemption.
     *
     * Declining is fine and leaves everything else working, so the screen says
     * so rather than presenting the exemption as a condition. The only thing
     * lost by declining is continuity during idle hours, and it should be the
     * volunteer's call.
     */
    private fun requestBatteryExemption() {
        if (NodeService.isIgnoringBatteryOptimisations(this)) {
            statusText.text = "La exención de ahorro de batería ya está activa."
            return
        }
        val i = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:$packageName")
            }
        } else {
            Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
        }
        runCatching { startActivity(i) }.onFailure {
            // Some builds refuse the direct request; the settings list still
            // gets the volunteer there, which is what actually matters.
            runCatching {
                startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
            }.onFailure {
                statusText.text = "Este teléfono no deja abrir el ajuste de batería desde la app."
            }
        }
    }

    override fun onResume() {
        super.onResume()
        refresh()
    }

    companion object {
        /**
         * The policy this build implements. A future policy ships as a new
         * constant: an old grant does not silently inherit a policy it was
         * never shown.
         */
        const val POLICY_VERSION = 1
    }
}

/** Copy helper shared with the calibration screen. */
internal fun Activity.copyToClipboard(label: String, text: String) {
    val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    cm.setPrimaryClip(ClipData.newPlainText(label, text))
}