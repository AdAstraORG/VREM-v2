package org.vrem.sensor.node

import org.vrem.sensor.calibrate.Calibration

/**
 * Turning a calibration into something a human can carry to a registry.
 *
 * **What this is for.** `schemas/node-registry.schema.json#/$defs/calibrationRecord`
 * is the object that replaces the old bare `calibrated` boolean, and
 * `config/nodes.json` ships empty. Somebody has to write the number down, and
 * `calibrate.py`'s `to_record()` already emits exactly that shape — so the
 * record's job is to reach the human intact, not to be interpreted again on the
 * way.
 *
 * **What this deliberately does not do.** It does not decide. Writing
 * `status: "calibrated"` into the registry is a *calibration claim*, not a
 * config choice — it asserts a measurement is good enough to compare against a
 * catalogue. That is why the registry file ships empty and why nothing here
 * offers a one-tap "register this node". The app can make the claim easy to
 * transcribe and honest to read; the human makes it.
 *
 * **QR is not implemented, and the reason is a constraint rather than an
 * oversight.** A QR encoder is not in the Android platform and adding one would
 * be a new runtime dependency, which the project's no-new-dependencies rule
 * forbids without written justification. The JSON below is what an operator
 * needs, it is short, and it goes into `config/nodes.json` by copy-paste.
 */
object CalibrationExporter {

    /**
     * The registry entry, ready to paste inside a `nodes[]` array.
     *
     * `measured_by` is filled in by the human and left as a visible placeholder
     * rather than a default: the schema describes it as "a human act with a name
     * attached", and an app-supplied default name would make the field mean
     * nothing.
     */
    fun registryEntry(record: Map<String, Any?>, measuredBy: String? = null): String {
        val out = LinkedHashMap<String, Any?>()
        out["calibration"] = LinkedHashMap<String, Any?>(record).apply {
            if (measuredBy != null) this["measured_by"] = measuredBy
        }
        return Json.encodePretty(out)
    }

    /**
 * The screen's reasons, by stable code and Spanish label.
 *
 * The labels live in [ReasonLabels], shared with the verdict screen so the two
 * surfaces cannot disagree about which reasons exist or how they read. This
 * object no longer owns a map: when it did, the verdict screen kept its own,
 * and they drifted.
 */
    private fun reasonLines(reasons: List<*>?): List<String> = ReasonLabels.bulletsFromRecord(reasons)

    /**
     * A one-screen summary, in the volunteer's own language.
     *
     * For the case where the person holding the phone is not the person with
     * the registry file: this says what was measured, how confident the
     * protocol is, and — when it is not — exactly what it refused. A refusal
     * shown as "no" and a refusal shown as "the phone was never still, and the
     * gain differed 2.1% between attitudes" are different things to transcribe.
     *
     * "LO QUE NO AFIRMA" lists refusals AND caveats. It listed only refusals,
     * which made the section read as a clean bill of health on exactly the
     * records that need it most: a calibrated record may not carry `refused`
     * at all (D6), so its ONLY reasons are caveats — and on those the section
     * showed nothing. That is D6's false-confidence failure reproduced on the
     * one surface a volunteer actually reads.
     */
    fun summary(record: Map<String, Any?>, nodeId: String? = null): String {
        val sb = StringBuilder()
        val usable = record["status"] == "calibrated"
        sb.append(if (usable) "CALIBRACIÓN LOGRADA" else "CALIBRACIÓN NO LOGRADA")
        sb.append('\n')
        sb.append("nodo: ").append(nodeId ?: record["node_id"] ?: "(sin id configurado)")
        sb.append('\n')
        sb.append("medido: ").append(record["measured_at_utc"] ?: "—")
        sb.append('\n')
        sb.append("confianza del protocolo: ")
            .append(record["confidence"]?.toString()?.uppercase() ?: "—")
            .append('\n')

        @Suppress("UNCHECKED_CAST")
        val device = record["device"] as? Map<String, Any?>
        @Suppress("UNCHECKED_CAST")
        val site = record["site"] as? Map<String, Any?>
        @Suppress("UNCHECKED_CAST")
        val attitude = record["attitude"] as? Map<String, Any?>
        @Suppress("UNCHECKED_CAST")
        val expiry = record["expiry"] as? Map<String, Any?>

        val gain = (device?.get("accel_gain") as? Number)?.toDouble()
        sb.append("ganancia: ")
            .append(if (gain != null) "%.5f".format(gain) else "—")
            .append('\n')
        val spread = (device?.get("accel_gain_spread_frac") as? Number)?.toDouble()
        sb.append("dispersión entre ventanas: ")
            .append(if (spread != null) "%.4f%%".format(spread * 100) else "—")
            .append('\n')
        val floor = (site?.get("noise_floor_mg") as? Number)?.toDouble()
        sb.append("piso del sitio: ")
            .append(if (floor != null) "%.3f mg (%s Hz)".format(floor, site?.get("site_floor_band")) else "—")
            .append('\n')
        val deg = (attitude?.get("orientation_spread_deg") as? Number)?.toDouble()
        sb.append("actitudes cubiertas: ")
            .append(if (deg != null) "%.1f° de separación".format(deg) else "—")
            .append('\n')
        val recalc = (expiry?.get("recalibrate_after_days") as? Number)?.toDouble()
        sb.append("caduca en: ")
            .append(if (recalc != null) "%.1f días".format(recalc) else "—")
            .append('\n')

        @Suppress("UNCHECKED_CAST")
        val refused = record["refused"] as? List<*>
        @Suppress("UNCHECKED_CAST")
        val caveats = record["caveats"] as? List<*>
        val reasons = reasonLines(refused) + reasonLines(caveats)
        if (reasons.isNotEmpty()) {
            sb.append("\nLO QUE NO AFIRMA:\n")
            for (line in reasons) sb.append(line).append('\n')
        }
        sb.append("\nPara registrarlo: pegue este registro en config/nodes.json y ")
            .append("ESCRIBA SU NOMBRE en measured_by. El registro empieza vacío a ")
            .append("propósito: escribir \"calibrated\" es una decisión humana, no un ajuste.")
        return sb.toString()
    }

    /**
     * Copy the record where it can be pasted into `config/nodes.json`.
     *
     * Sorted keys and a stable layout, because a diff of somebody's registry
     * should show what changed rather than how a phone was feeling that day.
     */
    fun json(record: Map<String, Any?>): String = Json.encodePretty(record)

    /** The stamp a record carries, so an operator can tell two of them apart. */
    fun stamp(record: Map<String, Any?>, nodeId: String? = null): String =
        "${nodeId ?: record["node_id"] ?: "?"} · ${record["measured_at_utc"] ?: "?"} · " +
            "${record["confidence"] ?: "?"}"

    /** True when the record is one a human may put in the registry as-is. */
    fun transcribable(record: Map<String, Any?>): Boolean =
        record["status"] == "refused" || (record["confidence"] as? String) in listOf("low", "medium", "high")

    /** The record `calibrate.py`'s `to_record()` and this port both emit. */
    fun recordOf(cal: Calibration): Map<String, Any?> = cal.toRecord()
}