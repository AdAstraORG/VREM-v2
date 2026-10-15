package org.vrem.sensor.node

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The record's job is to reach a human intact.
 *
 * These tests are about the two ways that goes wrong: a JSON codec that quietly
 * loses a key (the operator pastes a record the schema will refuse, and blames
 * the schema), and an export that says more than the measurement supports (the
 * app starts making calibration claims, which is the one thing the registry
 * reserves for a person).
 */
class CalibrationExporterTest {

    private fun calibrated() = mapOf(
        "status" to "calibrated",
        "measured_at_utc" to "2026-10-14T18:00:00Z",
        "measured_by" to "vrem-s-app (self-measurement; human acceptance happens at registration)",
        "confidence" to "medium",
        "device" to mapOf(
            "accel_gain" to 0.91812,
            "accel_gain_spread_frac" to 0.0021,
            "gyro_state" to "unknown",
            "gyro_floor_dps" to 0.41,
        ),
        "site" to mapOf("noise_floor_mg" to 0.5223, "site_floor_band" to "1-8"),
        "attitude" to mapOf(
            "reference_g" to listOf(0.0, 0.0, 1.0),
            "orientation_spread_deg" to 57.4,
        ),
        "expiry" to mapOf("drift_mg_per_day" to 275.2, "recalibrate_after_days" to 0.0019),
        "refused" to emptyList<String>(),
    )

    // -- the codec ---------------------------------------------------------

    @Test
    fun `the codec round-trips a frame without losing a key`() {
        val frame = NodeFrame.build(
            identity = NodeIdentity("vrem-ve-rt01", "Pixel 6a", latitude = 8.5936, longitude = -71.1473),
            consent = Consent("2026-10-01T00:00:00Z"),
            clock = ClockState(offsetEstimateMs = -2100, uptimeS = 86400),
            windowStartS = 1791932398.0,
            windowEndS = 1791932400.0,
            observations = listOf(FrameObservation("2026-10-13T19:00:00Z", 0.012345, 20)),
            health = Health(batteryPct = 87.0, charging = false, bufferedObservations = 3),
            sentAtS = 1791932401.0,
            frameId = "00000000-0000-4000-8000-000000000000",
        )
        val back = Json.decodeObject(Json.encode(frame))
        assertEquals(frame.keys, back.keys)
        assertEquals(
            Json.encode(frame),
            // Sorted keys mean encoding is a function of the value, not of
            // insertion order: two runs of the same daemon write the same WAL.
            Json.encode(Json.decodeObject(Json.encode(frame))),
        )
        @Suppress("UNCHECKED_CAST")
        assertEquals(frame["node"], back["node"])
    }

    @Test
    fun `an integral double is written as a float, not as an integer`() {
        // `peak_g: 1` would satisfy a schema's `type: number` but not its
        // meaning; and a Long that came back as a Double would quietly change
        // `samples: 20` into `20.0` on the next round trip.
        assertEquals("1.0", Json.encode(1.0))
        assertEquals(20L, Json.decode("20"))
        assertEquals(1.0, Json.decode("1.0"))
    }

    @Test
    fun `malformed input fails loudly rather than half-parsing`() {
        for (bad in listOf("{", "{\"a\":}", "[1,2", "tru", "")) {
            try {
                Json.decode(bad)
                throw AssertionError("expected $bad to be rejected")
            } catch (e: IllegalArgumentException) {
                assertNotNull(e.message)
            }
        }
    }

    @Test
    fun `escapes survive the round trip`() {
        val odd = mapOf("k" to "quote\" back\\slash\nnewline\ttab and áéí")
        val back = Json.decodeObject(Json.encode(odd))
        assertEquals(odd["k"], back["k"])
    }

    // -- the export --------------------------------------------------------

    @Test
    fun `the exported entry is shaped for the registry, not for the wire`() {
        val out = CalibrationExporter.registryEntry(calibrated())
        val parsed = Json.decodeObject(out)
        // `config/nodes.json` entries carry the record under `calibration`.
        // Pasting the bare record into an entry gets it wrong, and the schema
        // catches it later rather than now.
        assertEquals(setOf("calibration"), parsed.keys)
        @Suppress("UNCHECKED_CAST")
        val cal = parsed["calibration"] as Map<String, Any?>
        assertEquals("calibrated", cal["status"])
        assertEquals("medium", cal["confidence"])
    }

    @Test
    fun `measured_by is left for a human to write`() {
        // The schema calls it "a human act with a name attached". An app that
        // filled it in would make the field mean nothing at all.
        @Suppress("UNCHECKED_CAST")
        val withoutName = Json.decodeObject(CalibrationExporter.registryEntry(calibrated()))["calibration"] as Map<*, *>
        assertNotNull(withoutName["measured_by"])
        @Suppress("UNCHECKED_CAST")
        val withName = Json.decodeObject(
            CalibrationExporter.registryEntry(calibrated(), "A. Voluntaria"),
        )["calibration"] as Map<*, *>
        assertEquals("A. Voluntaria", withName["measured_by"])
    }

    @Test
    fun `a refused record is still a record, and says what it refused`() {
        val refused = calibrated().toMutableMap().apply {
            this["status"] = "refused"
            this["confidence"] = "none"
            this["refused"] = listOf(
                "single-attitude: la independencia de orientación NO fue demostrada",
            )
        }
        // "Never measured" is the record being ABSENT. A refused measurement is
        // a record with status refused, and the two need different next
        // actions, so the exporter must not collapse them.
        val out = CalibrationExporter.summary(refused, "vrem-ve-rt01")
        assertTrue(out, out.contains("NO LOGRADA"))
        assertTrue(out, out.contains("LO QUE NO AFIRMA"))
        // CHANGED by N21: this used to assert `out.contains("orientación")`,
        // i.e. that the producer's RAW PROSE was rendered. The screen now shows
        // the stable code plus a Spanish label instead, so the assertion is
        // rewritten to the new contract rather than left passing by accident —
        // the label happens to contain "orientación" too, which is exactly the
        // kind of coincidence that lets a retired assertion look alive.
        assertTrue(
            "the screen names the reason by its stable code",
            out.contains("single-attitude"),
        )
        assertTrue(
            "the screen does not render the producer's raw prose",
            !out.contains("la independencia de orientación NO fue demostrada"),
        )
        assertTrue(CalibrationExporter.transcribable(refused))
    }

    @Test
    fun `the summary never claims more than the record supports`() {
        val out = CalibrationExporter.summary(calibrated(), "vrem-ve-rt01")
        // It states the decision as the registry's, not the app's.
        assertTrue(out, out.contains("ESCRIBA SU NOMBRE"))
        assertTrue(out, out.contains("decisión humana"))
        assertTrue("the gain is the number the operator needs", out.contains("0.91812"))
        assertTrue("the floor is the number that expires when the phone moves", out.contains("0.522"))
        assertTrue("the attitude spread is what caps the confidence", out.contains("57.4"))
        assertTrue("the expiry is the honest part", out.contains("caduca en"))
    }

    @Test
    fun `the export refuses to invent a calibration from a confidence-less run`() {
        assertTrue(
            "confidence none pairs only with status refused, and is still recordable",
            CalibrationExporter.transcribable(mapOf("status" to "refused", "confidence" to "none")),
        )
        assertTrue(
            "a calibrated claim at confidence none is not a calibration",
            !CalibrationExporter.transcribable(mapOf("status" to "calibrated", "confidence" to "none")),
        )
    }

    // -- N21: the disclosure block ------------------------------------------
    //
    // Every code the protocol can emit, with prose shaped exactly as
    // `toRecord()` writes it. The list is spelled out here on purpose: the test
    // that proves the labels cover the contract must read the contract, not a
    // copy of whatever the map happens to contain.

    private val allSevenCodes = listOf(
        "no-rest-window", "gain-implausible", "gain-unstable", "single-attitude",
        "fixed-bias-signature", "gyro-indeterminate", "drift-span-too-short",
    )

    private fun recordWith(
        reasons: List<String>,
        status: String = "refused",
        caveats: List<String> = emptyList(),
    ): Map<String, Any?> {
        // Declared `MutableMap<String, Any?>` on purpose: `mapOf(...)` with two
        // Strings infers `Map<String, String>`, and the `refused` list then
        // fails to fit. That mistake cost one compile cycle.
        val rec = mutableMapOf<String, Any?>(
            "status" to status,
            "confidence" to if (status == "calibrated") "low" else "none",
        )
        if (status == "refused") rec["refused"] = reasons
        if (caveats.isNotEmpty()) rec["caveats"] = caveats
        return rec
    }

    @Test
    fun `every D6 reason code the protocol can emit has a Spanish label`() {
        // Points at the SHARED source now, not at an exporter-private map: the
        // verdict screen reads these labels too, and a test against a copy would
        // pass while the two surfaces drifted.
        assertEquals(
            "the shared label source must cover exactly the seven codes -- an " +
                "eighth entry is a code nobody renders, a missing one is a reason " +
                "nobody can name",
            allSevenCodes.toSet(),
            ReasonLabels.CODES,
        )
    }

    @Test
    fun `a calibrated record shows its caveats, which are its only reasons`() {
        // THE N21 defect. A calibrated record may not carry `refused` at all
        // (D6), so its reasons are caveats -- and the section listed only
        // refusals, so this record read as a clean bill of health.
        val rec = recordWith(
            reasons = emptyList(),
            status = "calibrated",
            caveats = listOf(
                "single-attitude: solo se midió una actitud, la ganancia vale para esta",
                "drift-span-too-short: no se midió una tasa de deriva en mg/día",
            ),
        )
        val out = CalibrationExporter.summary(rec, "vrem-ve-rt01")
        assertTrue("the section must appear", out.contains("LO QUE NO AFIRMA"))
        for (code in listOf("single-attitude", "drift-span-too-short")) {
            assertTrue("caveat $code must be named", out.contains(code))
        }
        // Spanish labels, and not the producer's prose.
        assertTrue("labels are Spanish", out.contains("solo se midió una actitud"))
        assertTrue(
            "raw caveat prose is not rendered",
            !out.contains("no se midió una tasa de deriva en mg/día"),
        )
    }

    @Test
    fun `every code renders as its code plus a label, and none of them silently`() {
        for (code in allSevenCodes) {
            val rec = recordWith(listOf("$code: whatever prose the producer chose today"))
            val out = CalibrationExporter.summary(rec, "n1")
            assertTrue("code $code must be named", out.contains(code))
            assertTrue(
                "code $code must not render the producer's prose",
                !out.contains("whatever prose the producer chose today"),
            )
        }
    }

    @Test
    fun `refusals and caveats are disclosed together, in one section`() {
        // A record may carry both (D6: caveats may appear on either status), and
        // the section must not show one and hide the other.
        val rec = recordWith(
            reasons = listOf("no-rest-window: no window"),
            status = "refused",
            caveats = listOf("drift-span-too-short: no drift"),
        )
        val out = CalibrationExporter.summary(rec, "n1")
        assertTrue(out.contains("no-rest-window"))
        assertTrue(out.contains("drift-span-too-short"))
        assertEquals(
            "both reasons are disclosed, in one section, with no prose",
            1, Regex("LO QUE NO AFIRMA").findAll(out).count(),
        )
    }

    @Test
    fun `a reason with no label is an error, never a line that quietly disappears`() {
        // The failure mode this guards is D6's false confidence wearing a
        // different hat: a reason that vanishes from the volunteer's screen
        // because nobody wrote its label down, leaving "LO QUE NO AFIRMA"
        // claiming there is nothing to declare.
        val rec = recordWith(listOf("brand-new-code: a reason nobody has named yet"))
        try {
            CalibrationExporter.summary(rec, "n1")
            throw AssertionError("expected an unmapped code to fail loudly, not render silently")
        } catch (e: IllegalArgumentException) {
            assertTrue(
                "the message must name the offending code",
                e.message!!.contains("brand-new-code"),
            )
        }
    }
}