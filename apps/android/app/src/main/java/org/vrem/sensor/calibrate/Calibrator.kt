package org.vrem.sensor.calibrate

import kotlin.math.abs
import kotlin.math.acos
import kotlin.math.sqrt

/**
 * The self-characterisation protocol, ported from `node/noise/calibrate.py`.
 *
 * Feed it sensor frames ([observe]); it decides when the phone is at rest and
 * measures it. O(1) per sample, bounded memory. Rest is judged the same way
 * the detector judges quiet — the band-passed envelope against the floor gate
 * — so the calibration and the detector cannot disagree about what "still"
 * means.
 *
 * What it measures, and of what:
 *   accel_gain  = G0 / mean(|accel|) at rest   — DEVICE (survives moves)
 *   site_floor_mg  (in-band envelope RMS)      — SITE   (dies when it moves)
 *   gyro_state                                 — DEVICE
 *   drift_mg_per_day -> recalibrate_after_days — the measured expiry
 *
 * It never reports a magnitude, and it never reports the site floor as if it
 * were a device property. Whether the node may be *called* calibrated is a
 * human act recorded in the registry; this class produces the evidence for
 * that act, it cannot perform it.
 *
 * The golden-vector tests (`GoldenParityTest`) pin this port to the Python
 * implementation: same synthetic sequences -> same gain, floor, spread,
 * expiry, confidence and refusal codes. Any edit here that moves a number
 * must regenerate the vectors and say why in the test record.
 */
class Calibrator(
    private val nodeId: String = "unknown",
    rateHz: Double = 20.0,
    private val minRestS: Double = 30.0,
    band: Pair<Double, Double> = Pair(1.0, 8.0),
    private val floorGateG: Double = 0.00766,
    gyroQuietDps: Double = GYRO_QUIET_DPS,
) {
    private val gyroQuietDps: Double = gyroQuietDps
    private val fs = maxOf(rateHz, 1.0)
    private val hp = Array(3) { Biquad("highpass", band.first, fs) }
    private val lp = Array(3) { Biquad("lowpass", band.second, fs) }
    private val env = Array(3) { Envelope(0.25, fs) }

    private var t0: Double? = null
    private var lastT: Double? = null
    private var stillSince: Double? = null
    private var driftSince: Double? = null

    // per-window accumulators. The accel and linear VECTORS are summed as well
    // as the |accel| scalar, because the gravity direction `accel - linear` is
    // what tells the protocol whether it ever saw a second attitude.
    private var wN = 0
    private var wAccel = 0.0
    private var wGyro2 = 0.0
    private var wEnv2 = 0.0
    private val wAvec = DoubleArray(3)
    private val wLvec = DoubleArray(3)

    // committed windows, oldest first, capped: a node daemon runs for months
    // and a plain list would grow forever. The OLDEST are evicted, which is
    // the right end — if a device's gain drifts over a year, recent windows
    // describe it better.
    private val windows = ArrayDeque<RestWindow>()
    var windowsSeen = 0
        private set
    var restSecondsSeen = 0.0
        private set
    var samples = 0L
        private set
    private var gyroQuietS = 0.0
    private var gyroLoudS = 0.0

    /**
     * The drift alarm, fired. The three numbers are what the golden vectors
     * pin; [message] is the same sentence the reference formats from them,
     * carried so an operator log reads in the app's language.
     */
    data class DriftAlert(
        /** `|mag - calibrated_mean| / calibrated_mean`, as a fraction. */
        val offFrac: Double,
        /** Seconds the deviation had persisted when the alarm fired. */
        val heldS: Double,
        /** The `|accel|` the gain was fitted against, m/s². */
        val calibratedMean: Double,
    ) {
        /** `device-changed: |accel| lleva … — recalibre` — one line, for a log. */
        val message: String
            get() = ("device-changed: |accel| lleva %.2f%% de diferencia con el " +
                "valor calibrado de %.4f m/s^2 desde hace %.0f s — recalibre" +
                " (código drift-alert)")
                .format(offFrac * 100, calibratedMean, heldS)
    }

    /** One qualifying rest period. Field order mirrors the Python tuple. */
    data class RestWindow(
        val tStart: Double,
        val tEnd: Double,
        val seconds: Double,
        val n: Int,
        val accelMean: Double,     // |accel| mean
        val gyroRmsDps: Double,
        val envRmsG: Double,       // envelope RMS, in g
        val accelVector: DoubleArray,
        val linearVector: DoubleArray,
    ) {
        /** Unit gravity direction `accel - linear`; null if degenerate. */
        fun up(): DoubleArray? {
            val v = DoubleArray(3) { accelVector[it] - linearVector[it] }
            val m = sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
            if (m <= 0.0) return null
            return DoubleArray(3) { v[it] / m }
        }
    }

    private fun commitWindow(tStart: Double, tEnd: Double) {
        if (wN <= 0) return
        val seconds = tEnd - tStart
        windowsSeen += 1
        restSecondsSeen += seconds
        if (seconds >= minRestS) {
            val n = wN
            windows.addLast(
                RestWindow(
                    tStart, tEnd, seconds, n,
                    wAccel / n,
                    sqrt(wGyro2 / n),
                    sqrt(wEnv2 / n),
                    DoubleArray(3) { wAvec[it] / n },
                    DoubleArray(3) { wLvec[it] / n },
                ),
            )
            while (windows.size > WINDOW_MAX) windows.removeFirst()
        }
        wN = 0
        wAccel = 0.0
        wGyro2 = 0.0
        wEnv2 = 0.0
        wAvec.fill(0.0)
        wLvec.fill(0.0)
    }

    /**
     * One sensor sample. `a` = accelerometer (m/s²), `l` = linear acceleration
     * (m/s², the gravity-removed channel), `g` = gyroscope (rad/s).
     * Timestamps are seconds; gaps larger than 1 s fall back to the nominal
     * sample period, matching the Python's dt rule.
     */
    fun observe(t: Double, a: DoubleArray, l: DoubleArray, g: DoubleArray = DoubleArray(3)) {
        samples += 1
        if (t0 == null) t0 = t
        var dt = 1.0 / 20.0
        lastT?.let { last ->
            val d = t - last
            if (d > 0.0 && d < 1.0) dt = d
        }
        lastT = t

        val accelMag = sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2])
        val gyroDps = Math.toDegrees(sqrt(g[0] * g[0] + g[1] * g[1] + g[2] * g[2]))
        var env2 = 0.0
        for (i in 0..2) {
            val v = env[i].step(lp[i].step(hp[i].step(l[i])))
            env2 += v * v
        }
        val env = sqrt(env2)

        if (gyroDps <= gyroQuietDps) gyroQuietS += dt else gyroLoudS += dt

        val still = env / G0 < floorGateG
        if (still) {
            if (stillSince == null) stillSince = t
            wN += 1
            wAccel += accelMag
            wGyro2 += gyroDps * gyroDps
            wEnv2 += (env / G0) * (env / G0)
            for (i in 0..2) {
                wAvec[i] += a[i]
                wLvec[i] += l[i]
            }
        } else {
            stillSince?.let {
                commitWindow(it, t)
                stillSince = null
            }
        }
    }

    /** The retained rest windows, with tilt vs the first, for diagnosis. */
    fun windows(): List<Map<String, Any?>> {
        var ref: DoubleArray? = null
        return windows.map { w ->
            val up = w.up()
            val tilt: Double? = if (up == null) null else run {
                val r = ref
                if (r == null) {
                    ref = up
                    0.0
                } else {
                    Math.toDegrees(acos(clampDot(up, r)))
                }
            }
            mapOf(
                "t_start" to w.tStart,
                "t_end" to w.tEnd,
                "seconds" to w.seconds,
                "accel_mean" to w.accelMean,
                "implied_gain" to (if (w.accelMean != 0.0) G0 / w.accelMean else null),
                "gyro_rms_dps" to w.gyroRmsDps,
                "env_rms_mg" to w.envRmsG * 1000.0,
                "tilt_deg" to tilt,
                "samples" to w.n,
            )
        }
    }

    /**
     * How far apart the attitudes of the rest windows were, in degrees.
     *
     * Uses the mean resultant length of the per-window gravity unit vectors:
     * identical attitudes give ~0 deg, a spread of attitudes gives more. The
     * resultant is `|mean(u_i)|` and must NOT be normalised — its length IS
     * the whole measurement. (The Python module's own history: an earlier
     * revision normalised it, the check read 0.0° for three deliberately
     * different attitudes, and the refusal could never fire.)
     */
    fun orientationSpreadDeg(): Double? {
        val ups = windows.mapNotNull { it.up() }
        if (ups.size < 2) return if (ups.isNotEmpty()) 0.0 else null
        val resultant = DoubleArray(3)
        for (u in ups) for (i in 0..2) resultant[i] += u[i]
        val r = sqrt(resultant.map { it / ups.size }.sumOf { it * it })
        return Math.toDegrees(acos(r.coerceIn(-1.0, 1.0)))
    }

    /**
     * Has the device changed under us since it was calibrated?
     *
     * The cheap half of the protocol, and the half Phase 2 leans on hardest: a
     * node that cannot detect its own invalidation keeps reporting a stale gain
     * forever, and a stale gain is worse than no gain because it carries the
     * authority of having been measured. A background re-fit that cannot notice
     * it is fitting a different device is worse than no re-fit at all — so this
     * is the alarm, and it has golden vectors of its own (`check-*.check.csv`),
     * not a retrofit.
     *
     * Two decisions worth stating, both ported from the reference:
     *
     *  * It watches `|accel|`, not the band-passed signal. A genuine ground
     *    motion does *not* change `|accel|` at rest — the phone is still lying
     *    there, gravity is still 1 g — so an earthquake cannot trip this alarm.
     *    What trips it is the sensor's own scale changing.
     *  * The alarm re-arms after firing rather than repeating every sample. A
     *    per-sample repeat is a log flood, and a node that cries wolf at 20 Hz
     *    gets muted.
     *
     * Unlike the refusal messages, [DriftAlert] is a structured return rather
     * than a bare string: the golden vectors pin the *numbers* — the deviation
     * fraction and how long it was held — and parsing them back out of a
     * formatted sentence would pin the sentence instead. The reference returns
     * that sentence; this returns the fields it was built from, plus the same
     * sentence as [DriftAlert.message].
     *
     * Returns null while the calibration is still good.
     */
    fun check(t: Double, ax: Double, ay: Double, az: Double, calibratedMean: Double? = null): DriftAlert? {
        if (calibratedMean == null || calibratedMean <= 0.0) return null
        val mag = sqrt(ax * ax + ay * ay + az * az)
        val off = abs(mag - calibratedMean) / calibratedMean
        if (off <= DRIFT_ALERT_FRAC) {
            driftSince = null
            return null
        }
        if (driftSince == null) {
            driftSince = t
            return null
        }
        val held = t - driftSince!!
        if (held >= DRIFT_ALERT_S) {
            // re-arm: one alert per DRIFT_ALERT_S while the deviation persists
            driftSince = t
            return DriftAlert(offFrac = off, heldS = held, calibratedMean = calibratedMean)
        }
        return null
    }

    /** Close the last window and produce the verdict. */
    fun result(): Calibration {
        stillSince?.let { still ->
            lastT?.let { last -> commitWindow(still, last) }
            stillSince = null
        }

        val cal = Calibration(nodeId = nodeId, measuredAt = lastT)
        val good = windows.toList()
        cal.restWindows = good.size
        // N26: publish what was SEEN next to what was kept, before the
        // early return below, so the all-rejected case reports it too.
        cal.windowsSeen = windowsSeen
        cal.restSeconds = good.sumOf { it.seconds }

        if (good.isEmpty()) {
            cal.refusals.add(
                Calibration.Refusal(
                    "no-rest-window",
                    "no rest window of at least %.0f s was observed (%d shorter windows seen, %.0f s total) — the phone was never demonstrably still, so nothing can be said about it"
                        .format(minRestS, windowsSeen, restSecondsSeen),
                ),
            )
            cal.confidence = "none"
            return cal
        }

        val means = good.map { it.accelMean }
        val mean = means.sum() / means.size
        val spread = if (mean != 0.0) {
            sqrt(means.sumOf { (it - mean) * (it - mean) } / means.size) / mean
        } else 1.0
        cal.accelMagnitudeMean = mean
        cal.accelGainSpreadFrac = spread
        cal.accelGain = if (mean != 0.0) G0 / mean else null
        cal.orientationSpreadDeg = orientationSpreadDeg()
        good.first().up()?.let { cal.referenceG = it.copyOf() }

        // gyro state: a device property, and it has two of them
        val totalG = gyroQuietS + gyroLoudS
        if (totalG > 0.0) {
            val quietFrac = gyroQuietS / totalG
            cal.gyroFloorDps = good.map { it.gyroRmsDps }.sum() / good.size
            cal.gyroState = when {
                quietFrac >= GYRO_QUIET_FRAC -> "quiet"
                quietFrac <= GYRO_LOUD_FRAC -> "loud"
                else -> {
                    cal.caveats.add(
                        Calibration.Refusal(
                            "gyro-indeterminate",
                            "el giroscopio pasó el %.0f%% del tiempo en su estado silencioso — ni silencioso (necesita %.0f%%) ni ruidoso (necesita %.0f%% o menos), así que no se ofrece conclusión alguna del giroscopio"
                                .format(quietFrac * 100, GYRO_QUIET_FRAC * 100, GYRO_LOUD_FRAC * 100),
                        ),
                    )
                    "unknown"
                }
            }
        }

        // site floor: the in-band envelope RMS over the rest windows, in mg.
        // Pooled as a true RMS (sqrt of the mean square), not a mean of
        // RMSes — averaging RMSes across unequal windows would weight a short
        // window as heavily as a long one.
        val nTot = good.sumOf { it.n }
        val envMs = if (nTot > 0) good.sumOf { it.envRmsG * it.envRmsG * it.n } / nTot else 0.0
        cal.siteFloorMg = sqrt(envMs) * 1000.0

        // -- expiry --------------------------------------------------------
        // A static correction is sufficient at any instant and does not stay
        // sufficient: the residual it leaves is the drift of the offset since
        // the fit, so the drift rate IS the expiry date.
        //
        // N25: and the guard below must state WHY it skips the fit. Before N25,
        // `good.size < 3` fell through to nothing: a two-window run — an
        // ordinary outcome, and the shape run 5 of the A9 Pro landed on —
        // carried a bare omission of the expiry where a three-window run
        // carried the reason. A reason that is never generated at all is the
        // defect this round kept killing, one level deeper. The code is the
        // same cause-agnostic one (docs/phase1-decisions.md: "no expiry was
        // measurable"); the message names the specific cause.
        if (good.size >= 3) {
            val tDays = good.map { (it.tStart - good[0].tStart) / 86400.0 }
            val span = tDays.last()
            if (span < DRIFT_MIN_SPAN_DAYS) {
                // Refusal, not silence: absence with a stated reason is what
                // this protocol does everywhere it cannot tell. The span is
                // reported in the unit that makes it legible — a guided
                // session is ~6 min, and "0.0 h" would read as a broken
                // measurement rather than as the reason.
                val hrs = span * 24.0
                val spanS = if (hrs >= 1.0) "%.1f h".format(hrs) else "%.0f min".format(hrs * 60)
                cal.caveats.add(
                    Calibration.Refusal(
                        "drift-span-too-short",
                        "no se midió una tasa de deriva en mg/día: las %d ventanas de reposo abarcan %s, menos del %d día que 'por día' necesita. Una pendiente ajustada sobre minutos y reportada por día es una extrapolación, no una medición, así que no se ofrece fecha de vencimiento — un teléfono dejado en su sitio durante la noche es lo que mide esto, no una sesión guiada"
                            .format(good.size, spanS, DRIFT_MIN_SPAN_DAYS.toInt()),
                    ),
                )
            } else {
                val offs = good.map { (it.accelMean - G0) / G0 * 1000.0 }
                val mt = tDays.sum() / tDays.size
                val mo = offs.sum() / offs.size
                val den = tDays.sumOf { (it - mt) * (it - mt) }
                if (den > 0.0) {
                    val slope = tDays.zip(offs).sumOf { (t, o) -> (t - mt) * (o - mo) } / den
                    cal.driftMgPerDay = slope
                    val floor = cal.siteFloorMg
                    if (abs(slope) > 0.05 && floor != null && floor > 0.0) {
                        cal.recalibrateAfterDays = floor / abs(slope)
                    }
                }
            }
        } else {
            // N25: 1 or 2 rest windows — one point is not a trend, and two give
            // a line with no residual to check — so no per-day rate can be
            // fitted. The absence is STATED, not silent.
            val noun = if (good.size == 1) "ventana" else "ventanas"
            val verb = if (good.size == 1) "se retuvo" else "se retuvieron"
            cal.caveats.add(
                Calibration.Refusal(
                    "drift-span-too-short",
                    "no se midió una tasa de deriva en mg/día: solo %d %s de reposo %s, menos de las 3 que una tasa por día necesita. Una pendiente ajustada sobre tan pocos puntos es una extrapolación, no una medición, así que no se ofrece fecha de vencimiento — un teléfono dejado en su sitio durante la noche es lo que mide esto, no una sesión guiada"
                        .format(good.size, noun, verb),
                ),
            )
        }

        // -- refusals ------------------------------------------------------
        var gain = cal.accelGain
        if (gain != null && (gain < GAIN_PLAUSIBLE.first || gain > GAIN_PLAUSIBLE.second)) {
            cal.refusals.add(
                Calibration.Refusal(
                    "gain-implausible",
                    "la ganancia implícita %.4f está fuera del rango plausible [%.2f, %.2f] — esto es un sensor roto o mal escalado, no una calibración".format(gain, GAIN_PLAUSIBLE.first, GAIN_PLAUSIBLE.second),
                ),
            )
            cal.accelGain = null
        }
        if (spread > GAIN_STABLE_FRAC) {
            cal.refusals.add(
                Calibration.Refusal(
                    "gain-unstable",
                    "|accel| varió un %.2f%% entre ventanas de reposo, por encima del %.0f%% que lo hace una constante — el dispositivo no estuvo demostrablemente quieto".format(spread * 100, GAIN_STABLE_FRAC * 100),
                ),
            )
        }

        // The orientation claim is the one that is easiest to inherit for free
        // and hardest to earn, so it is refused explicitly rather than assumed.
        val osd = cal.orientationSpreadDeg
        val sameAttitude = osd != null && osd < ORIENTATION_MIN_SPREAD_DEG
        if (sameAttitude) {
            val why = if (good.size == 1) {
                "cada ventana de reposo fue la misma ventana, así que nunca hubo una segunda actitud contra la que comparar"
            } else {
                "las %d ventanas de reposo estuvieron dentro de %.1f° de una misma actitud".format(good.size, osd)
            }
            cal.caveats.add(
                Calibration.Refusal(
                    "single-attitude",
                    "la independencia de orientación NO fue demostrada: $why. La ganancia vale SOLO para esta actitud. Un error de escala y un sesgo fijo se ven idénticos en una actitud — levantar el teléfono y apoyarlo de otro modo es lo que los separa, y aquí no ocurrió",
                ),
            )
        } else if (spread > GAIN_STABLE_FRAC) {
            // Large attitude spread AND large |accel| spread is not noise, it
            // is a signature: a scale error yields ONE gain at every attitude,
            // a fixed bias yields a different gain at each.
            cal.refusals.add(
                Calibration.Refusal(
                    "fixed-bias-signature",
                    "la ganancia difiere un %.2f%% entre actitudes que difieren %.0f° — la firma de un sesgo que NO rota con el dispositivo, no un error de escala. Esta ganancia depende de la actitud: vuelva a medirla siempre que el teléfono se mueva".format(spread * 100, osd ?: 0.0),
                ),
            )
        }

        // -- confidence ----------------------------------------------------
        // The ladder is computed first, then the orientation cap is applied as
        // a CAP and never as a floor: a single attitude means "no better than
        // low", it does not mean "at least low".
        var conf = when {
            cal.accelGain == null -> "none"
            good.size >= 5 && spread <= 0.001 && cal.restSeconds >= 300 -> "high"
            good.size >= 3 && spread <= 0.003 && cal.restSeconds >= 120 -> "medium"
            spread <= GAIN_STABLE_FRAC -> "low"
            else -> "none"
        }
        if (sameAttitude && conf != "none") conf = "low"
        cal.confidence = conf
        return cal
    }

    companion object {
        const val G0 = 9.80665

        /** How many qualifying rest windows are retained. */
        const val WINDOW_MAX = 512

        /** A gain outside this range is a broken sensor, not a calibration. */
        val GAIN_PLAUSIBLE = Pair(0.80, 1.20)

        /** Per-window |accel| means must agree to 1% — "constant" stops being fair past that. */
        const val GAIN_STABLE_FRAC = 0.01

        /** Gyro quiet/loud dead-band thresholds (dps). */
        const val GYRO_QUIET_DPS = 1.0
        const val GYRO_QUIET_FRAC = 0.75
        const val GYRO_LOUD_FRAC = 0.10

        /** The shortest span over which a slope may be REPORTED as mg/day. */
        const val DRIFT_MIN_SPAN_DAYS = 1.0

        /** Below this attitude spread the protocol refuses orientation-independence. */
        const val ORIENTATION_MIN_SPREAD_DEG = 5.0

        /** Deviation of |accel| from the calibrated value that means the device
         *  changed under us rather than the ground moving — `check()`'s bar. */
        const val DRIFT_ALERT_FRAC = 0.01

        /** How long that deviation must persist before it is called drift. Below
         *  it, the offset is ordinary scatter and an event never lasts long
         *  enough to be mistaken for one. */
        const val DRIFT_ALERT_S = 30.0

        private fun clampDot(u: DoubleArray, r: DoubleArray): Double =
            (u[0] * r[0] + u[1] * r[1] + u[2] * r[2]).coerceIn(-1.0, 1.0)
    }
}
