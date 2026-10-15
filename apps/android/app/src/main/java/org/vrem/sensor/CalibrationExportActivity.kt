package org.vrem.sensor

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.vrem.sensor.node.CalibrationExporter
import org.vrem.sensor.node.Json
import org.vrem.sensor.node.NodeSettings

/**
 * Getting the calibration record off the phone and into a human's hands.
 *
 * **The record's job is to be transcribed, not to be trusted.** Writing
 * `status: "calibrated"` into `config/nodes.json` asserts that a measurement is
 * good enough to compare against a catalogue, and that is a human decision with
 * a name attached — which is why `config/nodes.json` ships empty and why there
 * is no button here that writes a registry file. What this screen offers is
 * the record, a plain-language summary of it, and two ways to hand it over.
 *
 * **QR is not here, and the reason is stated rather than hidden.** A QR encoder
 * is not part of the Android platform and adding one would be a new runtime
 * dependency, which the project's rule forbids without written justification.
 * The JSON is short, it is what `config/nodes.json` needs, and copy/paste and
 * a share intent both work without it.
 */
class CalibrationExportActivity : Activity() {

    private lateinit var settings: NodeSettings
    private lateinit var summaryText: TextView
    private lateinit var jsonText: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        settings = NodeSettings(this)
        buildView()
    }

    private fun buildView() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(40, 48, 40, 40)
            gravity = Gravity.CENTER_HORIZONTAL
        }
        root.addView(TextView(this).apply {
            text = "Registro de calibración"
            textSize = 26f
        })

        val record = record()
        if (record == null) {
            root.addView(TextView(this).apply {
                text = "Todavía no hay una calibración guardada en este teléfono.\n\n" +
                    "Ejecute «Calibrar dispositivo» primero. La calibración guiada " +
                    "necesita dos actitudes en reposo; con una sola, la ganancia vale " +
                    "solo para esa actitud y el protocolo lo dice así."
                textSize = 15f
            })
            root.addView(Button(this).apply {
                text = "Ir a calibrar"
                setOnClickListener {
                    startActivity(Intent(this@CalibrationExportActivity, CalibrationActivity::class.java))
                }
            })
            setContentView(root)
            return
        }

        summaryText = TextView(this).apply { textSize = 14f }
        root.addView(summaryText)
        jsonText = TextView(this).apply {
            textSize = 11f
            setTextIsSelectable(true)
        }

        root.addView(Button(this).apply {
            text = "Copiar el registro (JSON)"
            setOnClickListener {
                copyToClipboard("calibration", CalibrationExporter.json(record))
                jsonText.text = "Copiado. Péguelo dentro del objeto \"calibration\" " +
                    "de su entrada en config/nodes.json."
            }
        })
        root.addView(Button(this).apply {
            text = "Copiar el resumen para el operador"
            setOnClickListener {
                copyToClipboard(
                    "calibration-resumen",
                    CalibrationExporter.summary(record, settings.nodeId),
                )
                jsonText.text = "Resumen copiado."
            }
        })
        root.addView(Button(this).apply {
            text = "Compartir"
            setOnClickListener { share() }
        })

        root.addView(TextView(this).apply {
            text = "Este registro NO se registra solo. Escriba usted su nombre en " +
                "measured_by antes de pegarlo: el campo existe para que quede un " +
                "nombre, y un nombre puesto por la app no significa nada."
            textSize = 13f
        })
        root.addView(jsonText)

        setContentView(ScrollView(this).apply { addView(root) })
        refresh()
    }

    private fun record(): Map<String, Any?>? {
        val raw = settings.calibrationRecordJson ?: return null
        return runCatching { Json.decodeObject(raw) }.getOrNull()
    }

    private fun refresh() {
        val record = record() ?: return
        var text = CalibrationExporter.summary(record, settings.nodeId)
        if (!CalibrationExporter.transcribable(record)) {
            text += "\n\n(El protocolo no concedió confianza a esta medición: se puede " +
                "registrar como \"refused\" con sus motivos, que es un estado " +
                "distinto de \"nunca medido\".)"
        }
        summaryText.text = text
    }

    private fun share() {
        val record = record() ?: return
        val body = CalibrationExporter.summary(record, settings.nodeId) +
            "\n\n--- registro (JSON) ---\n" + CalibrationExporter.json(record)
        startActivity(
            Intent.createChooser(
                Intent(Intent.ACTION_SEND).apply {
                    type = "text/plain"
                    putExtra(Intent.EXTRA_SUBJECT, "Calibración VREM-S · ${settings.nodeId}")
                    putExtra(Intent.EXTRA_TEXT, body)
                },
                "Enviar el registro",
            ),
        )
    }
}