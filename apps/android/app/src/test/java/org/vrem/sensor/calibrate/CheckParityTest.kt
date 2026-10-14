package org.vrem.sensor.calibrate

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Properties

/**
 * Golden-vector parity for `check()` — the drift alarm.
 *
 * `check()` is the alarm for *"the device changed under us"*: `|accel|` has sat
 * more than 1 % away from the value the gain was fitted against, for 30 s. It is
 * the cheap half of the protocol, and the half the Phase 2 background
 * re-calibration depends on — a re-fit that cannot notice the device changed is
 * fitting a different device, which is worse than not re-fitting at all. So it
 * is pinned from its first commit, alongside `result()`, rather than retrofitted
 * once something depended on it.
 *
 * The vectors are `golden/<name>.check.csv` + `<name>.check.expected.properties`,
 * written by `apps/android/golden/gen_golden.py` from `node/noise/calibrate.py`'s
 * own output. If this test fails, the **port** has drifted and the port is what
 * moves — same rule as `GoldenParityTest`, and for the same reason: those
 * thresholds are published, and regenerating the table to make a failure go
 * away unpins every one of them.
 *
 * Fire *indices* are asserted exactly rather than within a tolerance. The
 * traces run at 1 Hz, so every hold is an exact binary number of seconds and a
 * tolerance wide enough to be useful could also be wide enough to hide a port
 * that accumulated the hold differently.
 */
class CheckParityTest {

    private fun resource(name: String): java.io.InputStream =
        requireNotNull(javaClass.classLoader.getResourceAsStream("golden/$name")) {
            "missing golden resource golden/$name — run apps/android/golden/gen_golden.py"
        }

    private fun expected(name: String): Properties {
        val p = Properties()
        resource("$name.check.expected.properties").use { p.load(it) }
        return p
    }

    /** `exp("key")`: null when absent OR empty (empty = null by convention). */
    private operator fun Properties.invoke(name: String): String? =
        getProperty(name)?.takeIf { it.isNotEmpty() }

    private data class Row(val t: Double, val a: DoubleArray, val mean: Double?)

    private fun rows(name: String): List<Row> =
        resource("$name.check.csv").bufferedReader().useLines { lines ->
            lines.drop(1).filter { it.isNotBlank() }.map { line ->
                val v = line.split(",")
                Row(
                    v[0].toDouble(),
                    doubleArrayOf(v[1].toDouble(), v[2].toDouble(), v[3].toDouble()),
                    // Empty field = null, the generator's convention. This is the
                    // "no calibrated mean" case and it is a scenario, not a gap.
                    if (v.size < 5 || v[4].isEmpty()) null else v[4].toDouble(),
                )
            }.toList()
        }

    @Test
    fun `every check scenario fires exactly where the reference fires`() {
        val index = Properties()
        resource("index.properties").use { index.load(it) }
        val names = index.getProperty("check_scenarios").split(",").map { it.trim() }
        assertTrue("expected 4 check scenarios, found ${names.size}", names.size >= 4)

        for (name in names) {
            val exp = expected(name)
            val cal = Calibrator("vrem-ve-golden", rateHz = 20.0)
            val fired = mutableListOf<Triple<Double, Double, Double>>()   // t, off%, held
            var shown: Double? = null
            for (row in rows(name)) {
                val alert = cal.check(row.t, row.a[0], row.a[1], row.a[2], row.mean)
                if (alert != null) {
                    fired.add(Triple(row.t, alert.offFrac * 100, alert.heldS))
                    shown = alert.calibratedMean
                }
            }

            val wantT = (exp("fire_t") ?: "").split(",").filter { it.isNotEmpty() }.map { it.toDouble() }
            assertEquals("$name/fire count", wantT.size, fired.size)
            assertEquals("$name/fire times", wantT, fired.map { it.first })

            val wantOff = (exp("fire_off_pct") ?: "").split(",").filter { it.isNotEmpty() }.map { it.toDouble() }
            val wantHeld = (exp("fire_held_s") ?: "").split(",").filter { it.isNotEmpty() }.map { it.toDouble() }
            for (i in fired.indices) {
                assertEquals("$name/fire $i off_pct", wantOff[i], fired[i].second, 0.005)
                // held is printed as %.0f by the reference, so ±0.5 s is the
                // tightest assertion the printed form supports.
                assertEquals("$name/fire $i held_s", wantHeld[i], fired[i].third, 0.5)
            }

            // The number the reference printed inside its own message, so the
            // calibrated baseline in the vector is the one both sides used.
            val wantShown = exp("calibrated_shown")?.toDouble()
            if (wantShown == null) {
                assertNull("$name: a run that never fires names no baseline", shown)
            } else {
                assertNotNull(shown)
                assertEquals("$name/calibrated_shown", wantShown, shown!!, 5e-5)
            }
        }
    }

    @Test
    fun `the re-arm is what stops the alarm becoming a log flood`() {
        // The sustained scenario is one uninterrupted deviation that the alarm
        // reports three times, 30 s apart — not once per sample. A port without
        // the re-arm would report 90 times over the same run and the golden
        // fire list would be a different shape entirely.
        val exp = expected("check-sustained")
        val cal = Calibrator("vrem-ve-golden", rateHz = 20.0)
        var fires = 0
        for (row in rows("check-sustained")) {
            if (cal.check(row.t, row.a[0], row.a[1], row.a[2], row.mean) != null) fires++
        }
        assertEquals("fires per 120 s of one sustained deviation",
            exp.getProperty("fires").toInt(), fires)
        assertTrue("the re-arm is not doing anything if this fires once", fires > 1)
    }

    @Test
    fun `falling back inside the bar resets the hold`() {
        // check-reset's fires are at 65 s and 95 s. A port that started the
        // clock on the *first* deviation (t=10) and never reset would fire at
        // 40 s and 70 s instead — so this is asserted directly rather than left
        // to the table, because the failure it catches is the one the table's
        // tolerance cannot see.
        val exp = expected("check-reset")
        val cal = Calibrator("vrem-ve-golden", rateHz = 20.0)
        val fired = rows("check-reset").mapNotNull {
            cal.check(it.t, it.a[0], it.a[1], it.a[2], it.mean)?.let { a -> it.t }
        }
        assertEquals("the reference's fire times", listOf(65.0, 95.0), fired)
        assertEquals(exp.getProperty("fires").toInt(), fired.size)
    }

    @Test
    fun `without a calibrated mean there is nothing to check against`() {
        // Silence, not a verdict. The reference returns None before it ever
        // looks at the sample, so a phone that has never been calibrated cannot
        // raise a drift alarm no matter how far its |accel| has moved.
        val cal = Calibrator("vrem-ve-golden", rateHz = 20.0)
        for (t in 0 until 120) {
            val far = 9.80665 * 2.0
            assertNull(cal.check(t.toDouble(), 0.0, 0.0, far, null))
            // ... and a non-positive mean is treated the same way rather than
            // dividing by it.
            assertNull(cal.check(t.toDouble(), 0.0, 0.0, far, 0.0))
            assertNull(cal.check(t.toDouble(), 0.0, 0.0, far, -1.0))
        }
    }

    @Test
    fun `an alert says what moved, by how much, and for how long`() {
        val cal = Calibrator("vrem-ve-golden", rateHz = 20.0)
        val base = 9.0025047                     // |accel| at gain 0.918
        val shifted = base * 1.02
        var alert: Calibrator.DriftAlert? = null
        for (t in 0..40) {
            alert = cal.check(t.toDouble(), 0.0, 0.0, shifted, base) ?: alert
        }
        assertNotNull("a 2 % deviation held for 30 s must alarm", alert)
        assertEquals("the deviation, as a fraction", 0.02, alert!!.offFrac, 1e-3)
        assertEquals("how long it had been held", 30.0, alert.heldS, 0.5)
        assertEquals("the baseline it moved away from", base, alert.calibratedMean, 1e-6)
        // The sentence a volunteer reads in the log names all three numbers and
        // the action, so it is usable without the code around it.
        val msg = alert.message
        assertTrue(msg, msg.contains("recalibre"))
        assertTrue(msg, msg.contains("%.2f".format(alert.offFrac * 100)))
        assertTrue(msg, msg.contains("%.4f".format(base)))
        assertTrue(msg, msg.contains("%.0f".format(alert.heldS)))
    }
}