package org.vrem.sensor.node

import kotlin.math.abs
import kotlin.math.sqrt

/**
 * Per-axis DC-offset tracker for the linear acceleration channel — the Kotlin
 * twin of `node/shake_filter.py`'s `ShakeFilter`.
 *
 * **Why this is in the app at all.** Android's `linear_acceleration` is
 * gravity-*subtracted*, not gravity-free: it is the raw channel minus a
 * low-pass estimate of gravity, and that estimate does not track perfectly. On
 * the device this was tuned against, a motionless phone lying on a desk read a
 * steady **+0.092 g on z**. A magnitude-5 at 50 km produces about 0.08 g, so any
 * shaking threshold below that fires continuously, and every peak read from an
 * un-corrected channel is meaningless. On the phone, that error does not land
 * in a database — it lands in `peak_g` on a frame somebody reads as shaking.
 * So the correction travels with the node rather than staying on the server.
 *
 * Four things carry the measurement, and all four are load-bearing:
 *
 * 1. **Trimmed-median baseline** over a trailing window (15 % trimmed from each
 *    side) — robust to the burst that poisoned a real deployment.
 * 2. **Freeze** — once shaking is detected the baseline stops adapting, so a
 *    sustained event cannot pull the estimate up toward its own value and
 *    report itself quieter the longer it lasts. And it *must* release.
 * 3. **Envelope gating, not instantaneous** — the median of an oscillation is
 *    near zero, so deciding on one sample lets the baseline track the waveform
 *    and under-report a real event by ~10×.
 * 4. **A recovery guard** that can override the freeze — because the freeze
 *    creates a deadlock: *bad baseline → phantom motion → frozen baseline → no
 *    adaptation*. Recovery is the only thing that breaks it.
 *
 * Every threshold below is a **measured** value, and it is a constructor
 * parameter rather than a constant so a different sensor can be re-tuned
 * without editing the algorithm. The sample-count thresholds are expressed in
 * **seconds** and derived from [rateHz], which is the whole point: at 20 Hz
 * the derived counts are exactly the measured legacy values (240/240/10/10),
 * and on a 50 Hz sensor they keep their durations instead of silently
 * changing meaning.
 *
 * Stdlib only, like the module it ports.
 */
class ShakeFilter(
    rateHz: Double = 20.0,
    windowS: Double = 30.0,
    warmupS: Double = 2.0,
    val trim: Double = 0.15,
    freezeAboveG: Double = 0.05,
    freezeBelowG: Double = 0.02,
    baselineTrustG: Double = 0.08,
    recoverAtG: Double = 0.15,
    stableS: Double = 4.0,
    recoverExcursionG: Double = 1.0,
    steadyG: Double = 0.02,
    releaseS: Double = 0.5,
    recoverS: Double = 0.5,
    recoverWindowS: Double = 12.0,
    envS: Double = 12.0,
) {
    private val rate = maxOf(rateHz, 1.0)
    private val windowS = windowS
    private val warmupN = maxOf(1, (warmupS * rateHz).toInt())

    // The four sample-count windows, expressed in seconds by the caller and
    // derived here. At the measured 20 Hz these are exactly the legacy counts.
    val envN = maxOf(1, (envS * rateHz).toInt())
    val recoverWindow = maxOf(1, (recoverWindowS * rateHz).toInt())
    val recoverN = maxOf(1, (recoverS * rateHz).toInt())
    val releaseN = maxOf(1, (releaseS * rateHz).toInt())

    private val freezeAboveG = freezeAboveG
    private val freezeBelowG = freezeBelowG
    private val baselineTrustG = baselineTrustG
    private val recoverAtG = recoverAtG
    private val stableS = stableS
    private val recoverExcursionG = recoverExcursionG
    private val steadyG = steadyG
    private val windowCap = (windowS * rate).toInt()

    private var seen = 0
    private val buf = arrayOf(ArrayDeque<Double>(), ArrayDeque<Double>(), ArrayDeque<Double>())
    /** Post-warmup samples only: the baseline sanity check rebuilds from these. */
    private val recent = arrayOf(ArrayDeque<Double>(), ArrayDeque<Double>(), ArrayDeque<Double>())
    private var base: DoubleArray? = null
    private var frozen = false

    /** True until enough samples have arrived to trust the baseline. */
    val warm: Boolean
        get() = base == null || seen < warmupN

    /** The current per-axis DC offset, or null before the baseline exists. */
    val baseline: DoubleArray?
        get() = base?.copyOf()

    var peakG = 0.0
        private set

    fun reset() {
        seen = 0
        for (a in 0..2) { buf[a].clear(); recent[a].clear() }
        base = null
        frozen = false
        peakG = 0.0
    }

    /**
     * Feed one device reading (linear acceleration, m/s²); returns the
     * DC-corrected shaking in g.
     *
     * During warmup — before a baseline exists — this reports **0.0** rather
     * than the raw magnitude. Reporting the uncorrected value would put the
     * whole DC offset (~0.09 g, and up to 0.7 g transiently) into the frame as
     * if it were shaking, which is worse than reporting nothing. The decimator
     * turns that silence into a gap on the wire rather than into a zero row,
     * because `peak_g: 0` would assert a quiet the node cannot know.
     */
    fun observe(linear: DoubleArray): Double {
        // Feed the post-warmup buffer BEFORE the sanity check, so recovery has
        // enough recent data on the very first sample after warmup. `_recent`
        // must be at least as long as the longest window it feeds, or the
        // steadiness test could never fill its window and would report "not
        // steady" forever -- which silently disables recovery exactly when it
        // is needed.
        val cap = maxOf(windowCap, envN, recoverWindow)
        if (warm) {
            seen += 1
            for (a in 0..2) push(buf[a], linear[a], windowCap)
            if (seen >= warmupN) {
                base = DoubleArray(3) { a -> trimmedMedian(buf[a], trim) }
            }
            return 0.0
        }
        for (a in 0..2) push(recent[a], linear[a], cap)

        var corrected = shakingCorrected(linear, base!!)
        val b = base!!
        // Sanity-check the baseline against the live reading. A baseline should
        // sit near the current value; if it is wildly far, it was captured
        // during a spike and is worthless. Trusting it would leave the device
        // permanently reporting motion that is not there -- and the freeze
        // would then lock that in for the rest of the session.
        if (corrected > recoverAtG && stableFor() >= stableS) {
            // Recovery is allowed to override the freeze. That combination is
            // the stuck state this whole check exists to break.
            if (recent[0].size >= recoverN) {
                // A window long enough to contain at least one full cycle of
                // the slowest thing we care about: a short window can sit
                // entirely inside a trough of a real oscillation and halve the
                // reported amplitude.
                val w = maxOf(recoverN, recoverWindow)
                val fresh = DoubleArray(3) { a -> trimmedMedian(tail(a, w, linear[a]), trim) }
                var excursion2 = 0.0
                for (a in 0..2) {
                    var dev = 0.0
                    for (v in tail(a, w, linear[a])) dev = maxOf(dev, abs(v - fresh[a]))
                    excursion2 += (dev / G0) * (dev / G0)
                }
                // One guard, one threshold. An earlier revision also ran an
                // excursion check over a different window; the two could
                // contradict each other and block recovery forever.
                if (sqrt(excursion2) < recoverExcursionG) {
                    base = fresh
                    frozen = false
                    corrected = shakingCorrected(linear, fresh)
                    // Anything the bad baseline inflated is not a real peak.
                    peakG = corrected
                }
            }
        }
        peakG = maxOf(peakG, corrected)

        // Gate the baseline on the ENVELOPE, not the instantaneous value. A
        // median of an oscillating signal sits near zero, so an oscillation
        // around the true offset cannot be told apart from DC by looking at one
        // sample. `_recent` ONLY: `_buf` stops growing while the baseline is
        // frozen, so including it would let the baseline ride up to a peak.
        var envelope = 0.0
        if (recent[0].isNotEmpty()) {
            var sum = 0.0
            for (a in 0..2) {
                var dev = 0.0
                for (v in tail0(a, envN)) dev = maxOf(dev, abs(v - base!![a]))
                sum += (dev / G0) * (dev / G0)
            }
            envelope = sqrt(sum)
        } else {
            // Before any post-warmup samples exist there is no envelope to
            // speak of, so fall back to this sample's own deviation. Without
            // this the baseline tracks the opening second of an event and sits
            // at a peak of it, which doubles the reported amplitude.
            var sum = 0.0
            for (a in 0..2) {
                val d = (linear[a] - base!![a]) / G0
                sum += d * d
            }
            envelope = sqrt(sum)
        }

        // React to BOTH, and react to the instantaneous one immediately: the
        // envelope needs a full window to build, and if the baseline may track
        // during that time it drifts onto a peak of the oscillation.
        val shakingNow = frozen || envelope > freezeAboveG || corrected > freezeAboveG
        if (shakingNow) {
            // Holding the window frozen in time is the whole point: filling it
            // with event samples makes the next median over it the DC level of
            // the event rather than of the instrument.
            frozen = true
        } else {
            val drift = (0..2).maxOf { a -> abs(linear[a] - base!![a]) }
            if (drift <= baselineTrustG) {
                for (a in 0..2) push(buf[a], linear[a], windowCap)
                base = DoubleArray(3) { a -> trimmedMedian(buf[a], trim) }
            }
        }

        // Release the freeze once the signal drops back below a lower bar, so a
        // long event does not permanently stop the baseline adapting. The trap
        // this avoids: a burst lifts the baseline partway, the freeze locks it
        // in, and the node now reads a permanent phantom that never gets small
        // enough to release. "Below the bar" is not the same as "small".
        if (frozen) {
            var sum = 0.0
            for (a in 0..2) {
                if (recent[a].isEmpty()) return corrected
                val w = tail0(a, releaseN)
                val mid = trimmedMedian(w, trim)
                var dev = 0.0
                for (v in w) dev = maxOf(dev, abs(v - mid))
                sum += (dev / G0) * (dev / G0)
            }
            if (sqrt(sum) < freezeBelowG) frozen = false
        }
        return corrected
    }

    /**
     * Seconds the RAW signal has stayed inside [steadyG] of its own centre.
     *
     * The only reliable way to tell a poisoned baseline from a real earthquake
     * on a single station: a bad baseline makes a motionless device look like
     * it is moving, but the raw channel is still sitting still. The window must
     * span a full cycle, and the test is peak deviation from the window's own
     * median — NOT a per-sample step. A 10 s period at 0.25 g changes only
     * 0.0078 g between consecutive 20 Hz samples, so a sample-to-sample test
     * calls a genuine earthquake "steady" for 6 s and recovery fires mid-event.
     */
    private fun stableFor(): Double {
        if (recent[0].size < recoverWindow) return 0.0
        var sum = 0.0
        for (a in 0..2) {
            val w = tail0(a, recoverWindow)
            if (w.isEmpty()) return 0.0
            val mid = trimmedMedian(w, trim)
            var dev = 0.0
            for (v in w) dev = maxOf(dev, abs(v - mid))
            sum += (dev / G0) * (dev / G0)
        }
        return if (sqrt(sum) < steadyG) stableS else 0.0
    }

    /** |linear − baseline|, in g. */
    private fun shakingCorrected(linear: DoubleArray, baseline: DoubleArray): Double {
        var sum = 0.0
        for (a in 0..2) {
            val d = linear[a] - baseline[a]
            sum += d * d
        }
        return sqrt(sum) / G0
    }

    /** The last [n] samples of an axis, with [extra] appended. */
    private fun tail(a: Int, n: Int, extra: Double): DoubleArray {
        val w = tail0(a, n)
        return DoubleArray(w.size + 1) { i -> if (i < w.size) w[i] else extra }
    }

    private fun tail0(a: Int, n: Int): DoubleArray {
        val q = recent[a]
        val take = minOf(n, q.size)
        val out = DoubleArray(take)
        for (i in 0 until take) out[i] = q[q.size - take + i]
        return out
    }

    private fun push(q: ArrayDeque<Double>, v: Double, cap: Int) {
        q.addLast(v)
        while (q.size > cap) q.removeFirst()
    }

    companion object {
        const val G0 = 9.80665

        /** Median with the tails removed, so one spike cannot set the baseline. */
        fun trimmedMedian(values: ArrayDeque<Double>, trim: Double): Double =
            trimmedMedian(values.toList(), trim)

        private fun trimmedMedian(values: List<Double>, trim: Double): Double {
            val n = values.size
            if (n < 5) return median(values)
            val cut = (n * trim).toInt()
            if (n - 2 * cut < 1) return median(values)
            val sorted = values.sorted()
            return median(sorted.subList(cut, n - cut))
        }

        private fun trimmedMedian(values: DoubleArray, trim: Double): Double {
            val n = values.size
            if (n < 5) return median(values.asList())
            val cut = (n * trim).toInt()
            if (n - 2 * cut < 1) return median(values.asList())
            val sorted = values.sortedArray()
            return median(sorted.asList().subList(cut, n - cut))
        }

        private fun median(values: List<Double>): Double {
            if (values.isEmpty()) return 0.0
            val s = values.sorted()
            val n = s.size
            val mid = n / 2
            return if (n % 2 == 1) s[mid] else (s[mid - 1] + s[mid]) / 2.0
        }
    }
}