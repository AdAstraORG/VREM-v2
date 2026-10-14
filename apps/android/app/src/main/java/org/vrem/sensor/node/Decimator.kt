package org.vrem.sensor.node

import org.vrem.sensor.calibrate.Calibration

/**
 * Sensor frames in, 1 Hz peak-hold observations out.
 *
 * **The order is the whole point.** The peak is taken over the *full-rate*
 * stream and only then decimated, so a 0.4 g spike that lands between two
 * stored seconds still shows up. An averaged second reads that spike as
 * 0.02 g and the event disappears into the average — which is the same
 * anti-averaging guard `docs/node-transport.md` §6 asks for, and the reason
 * the node keeps its own full-rate buffer on disk while the wire carries one
 * summary per second.
 *
 * **Warmup is silence, not zero.** Observations are only produced once the
 * [ShakeFilter]'s baseline is warm. During warmup `observe()` honestly reports
 * 0.0 g, and emitting a `peak_g: 0` row would assert "no shaking" where the
 * truth is "not measuring yet" — a claim the node cannot support, on the one
 * channel whose entire value is that it is not lying. The gap is silence on
 * the wire, which is the one honest encoding.
 *
 * The **partial warm-flip second** is stated for what it is: a second that
 * straddles the moment the baseline became trustworthy reports only the samples
 * that came after it, and says so in its own `samples` count. There is no
 * attempt to reconstruct the part the filter could not see.
 *
 * Kotlin twin of `node/daemon.py`'s `Decimator`.
 */
class Decimator(rateHintHz: Double = 20.0) {
    private val filter = ShakeFilter(rateHz = rateHintHz)
    private var bucketS: Long? = null
    private var peak = 0.0
    private var samples = 0

    /** True until the DC baseline is trustworthy. */
    val warm: Boolean
        get() = filter.warm

    /**
     * Feed one full-rate reading (`linear` in m/s² at host time [tHostS]);
     * returns the observations for any second that closed.
     *
     * A reading with no linear channel carries no shaking measurement — the
     * accelerometer includes gravity, so its magnitude is not a shaking metric.
     * It is counted as a sample of the second (the second happened) and
     * contributes nothing to the peak.
     */
    fun observe(linear: DoubleArray?, tHostS: Double): List<Observation> {
        val corrected = if (linear != null && linear.size == 3) filter.observe(linear) else 0.0
        val closed = mutableListOf<Observation>()
        val s = Math.floor(tHostS).toLong()
        val open = bucketS
        if (open == null) {
            bucketS = s
        } else if (s != open) {
            if (samples > 0 && !filter.warm) closed.add(emit(open))
            bucketS = s
            peak = 0.0
            samples = 0
        }
        if (!filter.warm) {
            samples += 1
            if (corrected > peak) peak = corrected
        }
        return closed
    }

    /** Close the open bucket — used when a frame window has to end now. */
    fun flush(tHostS: Double): List<Observation> {
        val open = bucketS ?: return emptyList()
        val out = if (samples > 0 && !filter.warm) listOf(emit(open)) else emptyList()
        bucketS = Math.floor(tHostS).toLong()
        peak = 0.0
        samples = 0
        return out
    }

    private fun emit(bucketS: Long): Observation =
        Observation(Calibration.isoUtc(bucketS.toDouble()), round6(peak), samples)

    private fun round6(v: Double): Double = Math.round(v * 1e6) / 1e6

    /**
     * One decimated second, still waiting to be told who is asking.
     *
     * [nodeId] and the provenance stamp are filled in by the frame builder,
     * which is the only place that knows who this node is. [pgaG] stays null
     * when no PGA estimate was computed, because the NET will not invent one
     * either and a frame carrying a fabricated PGA is worse than one carrying
     * none.
     */
    data class Observation(
        val tUtc: String,
        val peakG: Double,
        val samples: Int,
        val pgaG: Double? = null,
        val snr: Double? = null,
        val nodeId: String? = null,
    )
}