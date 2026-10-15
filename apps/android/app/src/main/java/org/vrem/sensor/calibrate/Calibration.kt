package org.vrem.sensor.calibrate

/**
 * The calibration verdict — the Kotlin twin of `node/noise/calibrate.py`'s
 * `Calibration` dataclass, plus the registry-shaped record builder.
 *
 * The output is not a number. It is a number **plus a confidence plus a list
 * of refusals**, and `confidence == "none"` is a normal, expected result. A
 * protocol that offers only *confident* or *silent* pushes every device
 * toward false confidence.
 *
 * Refusals carry a stable machine-readable `code` (the same codes the golden
 * vectors assert and an operator queue can filter on) plus a human sentence
 * in Spanish. The codes map 1:1 to the Python module's refusal messages:
 *
 *   Python message prefix                        -> code
 *   "no rest window of at least ..."             -> no-rest-window
 *   "implied gain ... outside the plausible"     -> gain-implausible
 *   "|accel| varied by ..."                      -> gain-unstable
 *   "orientation-independence was NOT ..."       -> single-attitude
 *   "the gain differs by ... between attitudes"  -> fixed-bias-signature
 *   "gyro spent ... in its quiet state"          -> gyro-indeterminate
 *   "a mg/day drift rate was NOT measured ..."   -> drift-span-too-short
 */
data class Calibration(
    val nodeId: String,
    var measuredAt: Double? = null,
    // -- device --
    var accelGain: Double? = null,
    var accelMagnitudeMean: Double? = null,
    var accelGainSpreadFrac: Double? = null,
    var gyroState: String = "unknown",          // quiet | loud | unknown
    var gyroFloorDps: Double? = null,
    // -- site --
    var siteFloorMg: Double? = null,
    // -- expiry --
    var driftMgPerDay: Double? = null,
    var recalibrateAfterDays: Double? = null,
    // -- evidence --
    var restSeconds: Double = 0.0,
    var restWindows: Int = 0,
    /** Every candidate rest window the run SAW, including the ones discarded
     *  for being shorter than `minRestS`. [restWindows] counts only the RETAINED
     *  ones, so alone it cannot say whether a run produced 2 windows because it
     *  was still twice, or because jitter fragmented one long stillness into
     *  five sub-30 s pieces dropped without comment -- which is exactly what
     *  separated run 4 (4 windows) from run 5 (2) on the same phone under the
     *  same procedure. N26: a dropped window is DATA, not a refusal, so it is
     *  published as a number rather than as a new caveat code. */
    var windowsSeen: Int = 0,
    var orientationSpreadDeg: Double? = null,
    var confidence: String = "none",            // none | low | medium | high
    val refusals: MutableList<Refusal> = mutableListOf(),
    /** Reasons that QUALIFY a usable calibration without invalidating it
     *  (D6): the gain stands, its scope is stated. May appear on either
     *  status; `refused[]` appears only on refused records. */
    val caveats: MutableList<Refusal> = mutableListOf(),
    /** What the device was resting on when the gain was fitted (unit gravity). */
    var referenceG: DoubleArray? = null,
) {
    data class Refusal(val code: String, val message: String)

    /** True only when a gain was actually measured and trusted. */
    val usable: Boolean
        get() = accelGain != null && confidence != "none"

    /**
     * The record as `schemas/node-frame.schema.json#/$defs/calibrationRecord`
     * expects it — the object a human transcribes into `config/nodes.json`.
     * Pure Kotlin (no org.json) so the JVM golden tests can assert on it.
     *
     * status: `calibrated` when the measurement is usable, `refused` when it
     * is not. ABSENCE of the whole object means "never measured" and is
     * encoded by the caller simply not writing one — a refused measurement is
     * a record with status `refused`, which is a different state with a
     * different next action.
     */
    fun toRecord(): Map<String, Any?> {
        // N22: an object that measured NOTHING produces NO RECORD -- the empty
        // map -- which is what the schema already states in `status`'s own
        // description: "Distinct from this object's ABSENCE, which means never
        // measured". `measuredAt == null` is the discriminator, and it must not
        // be a truthiness test: the first observation lands at `0.0`, which is
        // falsy and is a real measurement.
        //
        // Measured before this: a run that observed nothing emitted
        // {status, measured_by, confidence, refused} -- an object that LOOKS
        // like a record and that the schema refuses for missing the required
        // `measured_at_utc`. That is D6's false confidence in its purest form:
        // asserting a measurement happened when none did. The reference's
        // `to_record()` now returns {} for the same case, so the port matches
        // it rather than inventing a second answer.
        // One expression on purpose: `measuredAt` is a `var`, so a separate
        // `if (measuredAt == null)` then a read is a race the compiler
        // correctly refuses to smart-cast. The elvis tests and reads together.
        val stamp: Double = measuredAt ?: return emptyMap()
        val rec = linkedMapOf<String, Any?>()
        rec["status"] = if (usable) "calibrated" else "refused"
        // Family 3 (the orchestrator's ruling) and the reference agree: an
        // unmeasured thing is OMITTED -- never null, never "". `measured_at_utc`
        // is set on every path that reaches here, so the old
        // `?: ""` fallback is unreachable and would have been absence encoded
        // as a value.
        rec["measured_at_utc"] = isoUtc(stamp)
        rec["measured_by"] = "vrem-s-app (self-measurement; human acceptance happens at registration)"
        rec["confidence"] = confidence

        val device = mutableMapOf<String, Any?>()
        accelGain?.let { device["accel_gain"] = it }
        accelGainSpreadFrac?.let { device["accel_gain_spread_frac"] = it }
        if (gyroState != "unknown") device["gyro_state"] = gyroState
        gyroFloorDps?.let { device["gyro_floor_dps"] = it }
        // Each of these carries its own `required` inside the schema, so an
        // empty `{}` was not merely untidy -- it was a present-but-invalid
        // object. On a refused record device, site and attitude were ALL `{}`.
        if (device.isNotEmpty()) rec["device"] = device

        val site = mutableMapOf<String, Any?>()
        siteFloorMg?.let {
            site["noise_floor_mg"] = it
            site["site_floor_band"] = "1-8"
        }
        if (site.isNotEmpty()) rec["site"] = site

        val attitude = mutableMapOf<String, Any?>()
        referenceG?.let { attitude["reference_g"] = it.toList() }
        orientationSpreadDeg?.let { attitude["orientation_spread_deg"] = it }
        if (attitude.isNotEmpty()) rec["attitude"] = attitude

        // `expiry` is the PRIORITY, not the edge case: a six-minute guided
        // session cannot measure a per-day drift rate -- which is precisely why
        // `drift-span-too-short` exists -- so `expiry: {}` was the shape of the
        // product's MAIN path, not a corner of it.
        val expiry = mutableMapOf<String, Any?>()
        driftMgPerDay?.let { expiry["drift_mg_per_day"] = it }
        recalibrateAfterDays?.let { expiry["recalibrate_after_days"] = it }
        if (expiry.isNotEmpty()) rec["expiry"] = expiry

        // D6 (docs/phase1-decisions.md): status is binary and derived;
        // `refused[]` belongs to refused records ONLY — a calibrated record
        // never carries a refusal, because a consumer reading only `status`
        // and one reading only `refused[]` must not see different verdicts.
        // The scoping reasons travel in `caveats[]` instead.
        if (!usable) rec["refused"] = refusals.map { "${it.code}: ${it.message}" }
        if (caveats.isNotEmpty()) rec["caveats"] = caveats.map { "${it.code}: ${it.message}" }
        return rec
    }

    companion object {
        /** `YYYY-MM-DDTHH:MM:SSZ`, computed without java.time so the pure-JVM
         *  golden tests and the Android app share one implementation. */
        fun isoUtc(epochSeconds: Double): String {
            val totalSec = Math.floor(epochSeconds).toLong()
            val days = Math.floorDiv(totalSec, 86400L)
            val secs = Math.floorMod(totalSec, 86400L)
            val (y, m, d) = civilFromDays(days)
            return "%04d-%02d-%02dT%02d:%02d:%02dZ".format(
                y, m, d, secs / 3600, (secs % 3600) / 60, secs % 60,
            )
        }

        /** Howard Hinnant's days→civil algorithm; no timezone, no locale. */
        private fun civilFromDays(z0: Long): Triple<Int, Int, Int> {
            val z = z0 + 719468
            val era = Math.floorDiv(z, 146097L)
            val doe = Math.floorMod(z, 146097L)
            val yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365
            val y = yoe + era * 400
            val doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
            val mp = (5 * doy + 2) / 153
            val d = doy - (153 * mp + 2) / 5 + 1
            val m = if (mp < 10) mp + 3 else mp - 9
            return Triple(((if (m <= 2) y + 1 else y)).toInt(), m.toInt(), d.toInt())
        }

        /**
         * The inverse of [isoUtc]: `YYYY-MM-DDTHH:MM:SSZ` → epoch seconds.
         *
         * `null` on anything it does not recognise, rather than a guess. A
         * frame's `window` bounds are computed from the node's own stamps, so
         * a stamp it cannot read is a bug worth seeing rather than a window
         * silently clamped to the epoch.
         */
        fun parseIsoUtc(s: String): Double? {
            if (s.length != 20 || s[4] != '-' || s[7] != '-' || s[10] != 'T' ||
                s[13] != ':' || s[16] != ':' || s[19] != 'Z'
            ) return null
            val y = s.substring(0, 4).toIntOrNull() ?: return null
            val mo = s.substring(5, 7).toIntOrNull() ?: return null
            val d = s.substring(8, 10).toIntOrNull() ?: return null
            val h = s.substring(11, 13).toIntOrNull() ?: return null
            val mi = s.substring(14, 16).toIntOrNull() ?: return null
            val se = s.substring(17, 19).toIntOrNull() ?: return null
            if (mo !in 1..12 || d !in 1..31 || h !in 0..23 || mi !in 0..59 || se !in 0..60) return null
            val yAdj = (if (mo <= 2) y - 1 else y).toLong()
            val era = Math.floorDiv(yAdj, 400L)
            val yoe = yAdj - era * 400
            val mp = (if (mo > 2) mo - 3 else mo + 9).toLong()
            val doy = (153 * mp + 2) / 5 + d - 1
            val doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
            val days = era * 146097L + doe - 719468L
            return days * 86400.0 + h * 3600 + mi * 60 + se
        }
    }
}
