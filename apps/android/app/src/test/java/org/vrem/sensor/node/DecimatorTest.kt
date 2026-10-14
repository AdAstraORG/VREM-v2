package org.vrem.sensor.node

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The decimator's two promises: a short spike survives, and warmup is silence.
 *
 * Both are about *what the node claims*. An averaged second would report a
 * 0.4 g spike as 0.02 g — an event that existed becomes an event that did not
 * happen. A `peak_g: 0` row during warmup would assert a quiet the node cannot
 * know, which is the same class of error with the opposite sign.
 *
 * Times here start at the epoch on purpose: the assertions are about intervals
 * and sample counts, and a date in the assertions is a date somebody has to
 * read twice.
 */
class DecimatorTest {

    /** A motionless reading carrying a standing DC offset on z, in m/s². */
    private fun at(g: Double) = doubleArrayOf(0.0, 0.0, g)

    private fun iso(epochSeconds: Double) = org.vrem.sensor.calibrate.Calibration.isoUtc(epochSeconds)

    @Test
    fun `warmup says nothing rather than saying zero`() {
        val d = Decimator(rateHintHz = 20.0)
        var closed = 0
        // 2.0 s of samples at 20 Hz: warmup_n is 40, so none of these is trusted.
        for (i in 0 until 39) closed += d.observe(at(0.098), i * 0.05).size
        assertTrue("nothing may be emitted before the baseline is warm", closed == 0)
        assertTrue("the filter must still say it is warming", d.warm)
        // One more sample and the baseline lands — and still nothing is emitted
        // for the second that closed during warmup.
        assertEquals(0, d.observe(at(0.098), 39 * 0.05).size)
        assertTrue(!d.warm)
    }

    @Test
    fun `the warm-flip second states its real coverage`() {
        // dt is deliberately NOT 1/20: at exactly 20 Hz the baseline lands
        // exactly on a second boundary and the question never arises. At
        // 0.048 s the flip happens at t=1.92, inside second 1, so the second
        // that closes is genuinely partial.
        val d = Decimator(rateHintHz = 20.0)
        val dt = 0.048
        var emitted: Decimator.Observation? = null
        var closedAt = 0.0
        for (i in 0 until 80) {
            val t = i * dt
            val out = d.observe(at(0.098), t)
            if (out.isNotEmpty()) { emitted = out[0]; closedAt = t; break }
        }
        val o = requireNotNull(emitted) { "the first warm second never closed" }
        assertEquals("the stamp is the second it closed", iso(1.0), o.tUtc)
        assertTrue("a partial second still has samples", o.samples > 0)
        // A full second at 20 Hz is 20 samples. Fewer than that means the
        // observation is not padding the gap it could not measure — which is
        // the whole claim.
        assertTrue(
            "a partial second must not claim a full second's coverage (${o.samples})",
            o.samples < 20,
        )
        assertTrue("it closed at the next boundary", closedAt >= 2.0)
    }

    @Test
    fun `a spike between two stored seconds survives the decimation`() {
        val d = Decimator(rateHintHz = 20.0)
        for (i in 0 until 41) d.observe(at(0.098), i * 0.05)
        // One 0.4 g sample inside second 2, everything else the same offset.
        var closed: List<Decimator.Observation> = emptyList()
        for (i in 41..80) {
            val lin = if (i == 42) at(0.098 + 0.4 * ShakeFilter.G0) else at(0.098)
            closed = d.observe(lin, i * 0.05)
            if (closed.isNotEmpty()) break
        }
        assertEquals(1, closed.size)
        assertEquals("a full second at 20 Hz", 20, closed[0].samples)
        assertTrue(
            "a 0.4 g spike must not average away (peak ${closed[0].peakG} g)",
            closed[0].peakG > 0.3,
        )
    }

    @Test
    fun `a DC offset is not shaking`() {
        // The whole reason the ShakeFilter came with the port: 0.098 g of
        // standing offset on a motionless phone, reported as peak_g, would be
        // a permanent low-level "earthquake" on every second of every day.
        val d = Decimator(rateHintHz = 20.0)
        for (i in 0 until 200) d.observe(at(0.098), i * 0.05)
        var peak = 0.0
        var emitted = 0
        for (i in 200 until 400) {
            for (o in d.observe(at(0.098), i * 0.05)) {
                peak = maxOf(peak, o.peakG)
                emitted += 1
            }
        }
        assertTrue("the run must actually have produced seconds", emitted > 0)
        assertTrue(
            "a motionless phone with a 0.098 g DC offset read ${peak} g of shaking",
            peak < 0.01,
        )
    }

    @Test
    fun `a flush closes the open bucket without inventing one`() {
        val d = Decimator(rateHintHz = 20.0)
        for (i in 0 until 41) d.observe(at(0.098), i * 0.05)
        val flushed = d.flush(3.0)
        assertEquals(1, flushed.size)
        assertEquals(iso(2.0), flushed[0].tUtc)
        // Flushing an empty bucket emits nothing rather than a zero row.
        assertEquals(0, d.flush(4.0).size)
    }

    @Test
    fun `the observation is stamped by the frame builder, not by the decimator`() {
        // The decimator does not know who the node is; the builder does. Kept
        // apart so a decimator can never stamp an observation with the wrong
        // source_ref — the NET refuses a measured observation whose source_ref
        // is not the node_id, and that refusal is correct.
        val d = Decimator(rateHintHz = 20.0)
        for (i in 0 until 41) d.observe(at(0.098), i * 0.05)
        val o = d.flush(3.0).first()
        assertNull(o.nodeId)
        assertNull(o.pgaG)
        assertNull(o.snr)
        assertNotNull(o.tUtc)
    }

    @Test
    fun `a reading with no linear channel contributes no peak`() {
        // The accelerometer includes gravity, so its magnitude is not a shaking
        // metric. Counting the sample keeps the second honest; contributing the
        // value would put 1 g on the wire as shaking.
        val d = Decimator(rateHintHz = 20.0)
        for (i in 0 until 41) d.observe(at(0.098), i * 0.05)
        var closed: List<Decimator.Observation> = emptyList()
        for (i in 41..80) {
            closed = d.observe(null, i * 0.05)
            if (closed.isNotEmpty()) break
        }
        assertEquals(1, closed.size)
        assertEquals(0.0, closed[0].peakG, 1e-9)
    }
}