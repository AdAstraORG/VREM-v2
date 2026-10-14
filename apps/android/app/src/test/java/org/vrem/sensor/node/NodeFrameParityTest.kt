package org.vrem.sensor.node

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * The frame builder vs `node/fixtures/daemon-frame.json` — one dialect, both
 * sides of the wire.
 *
 * That fixture is pinned twice, deliberately. `node/test_daemon.py` pins the
 * Python builder to it, and `net/test/node.test.ts` pins the NET's
 * `validateFrame` to it. If the Kotlin builder produced a *different* frame,
 * the fixture would keep passing both of those tests while the phone on the
 * table uploaded something the NET refuses — a frame that is valid, committed,
 * and not what this app sends. So the app builds the same frame from the same
 * inputs and is asserted equal to the same file.
 *
 * This is port-parity discipline applied to the wire rather than to the maths:
 * **if this fails, the port moves.** Rewriting the fixture is A3's and A2's
 * call, not this test's.
 */
class NodeFrameParityTest {

    private companion object {
        /** Walk up from the module's working directory to the repo root. */
        fun repoFile(relative: String): File {
            var dir: File? = File(".").absoluteFile
            repeat(5) {
                val f = File(dir, relative)
                if (f.exists()) return f
                dir = dir?.parentFile
            }
            throw AssertionError("cannot find $relative above ${File(".").absolutePath}")
        }

        /** The fixture's exact inputs, from `node/test_daemon.py::test_fixture`. */
        fun fixtureFrame(): Map<String, Any?> {
            val identity = NodeIdentity(
                nodeId = "vrem-ve-test01",
                model = "Test Pixel",
                sensors = listOf("accelerometer"),
                latitude = 8.5936,
                longitude = -71.1473,
                placement = "table",
                softwareName = "vrem-node-daemon",
                softwareVersion = "0.1.0",
            )
            val obs = listOf(
                FrameObservation(tUtc = "2026-10-13T19:00:00Z", peakG = 0.012345, samples = 20),
            )
            val det = FrameDetection(
                detectionId = NodeFrame.detectionId("vrem-ve-test01", 1791932400000L),
                originTimeUtc = "2026-10-13T23:00:00Z",
                classification = "leve",
                pSnr = 5.2,
                tauCS = 12.5,
                magnitudeValue = 4.2,
                magnitudeAgeMs = 2000,
            )
            return NodeFrame.build(
                identity = identity,
                consent = Consent(grantedAtUtc = "2026-10-01T00:00:00Z"),
                clock = ClockState(offsetEstimateMs = -2100, uptimeS = 86400),
                windowStartS = 1791932398.0,
                windowEndS = 1791932400.0,
                observations = obs,
                detections = listOf(det),
                health = Health(bufferedObservations = 0, lastUploadUtc = "2026-10-13T18:59:00Z"),
                sentAtS = 1791932401.0,
                delivery = "live",
                frameId = "00000000-0000-4000-8000-000000000000",
            )
        }

        /** Structural equality, with numbers compared as doubles. */
        fun assertSameShape(expected: Any?, actual: Any?, path: String) {
            when (expected) {
                is Map<*, *> -> {
                    val got = actual as? Map<*, *>
                        ?: throw AssertionError("$path: expected an object, got $actual")
                    assertEquals("$path: key set", expected.keys.toSet(), got.keys.toSet())
                    for (k in expected.keys) assertSameShape(expected[k], got[k], "$path.$k")
                }
                is List<*> -> {
                    val got = actual as? List<*>
                        ?: throw AssertionError("$path: expected an array, got $actual")
                    assertEquals("$path: length", expected.size, got.size)
                    for (i in expected.indices) assertSameShape(expected[i], got[i], "$path[$i]")
                }
                null -> assertEquals("$path", null, actual)
                is String -> assertEquals("$path", expected, actual)
                is Boolean -> assertEquals("$path", expected, actual)
                else -> {
                    val e = (expected as Number).toDouble()
                    val a = (actual as? Number)?.toDouble()
                        ?: throw AssertionError("$path: expected a number ($expected), got $actual")
                    assertEquals("$path", e, a, 1e-12)
                }
            }
        }
    }

    @Test
    fun `the frame builder reproduces the fixture the NET validates`() {
        val committed = Json.decodeObject(repoFile("node/fixtures/daemon-frame.json").readText())
        assertSameShape(committed, fixtureFrame(), "frame")
    }

    @Test
    fun `the frame is built as observations, never as an alert`() {
        // A frame asserts "these are the numbers my instrument produced over
        // this window". It has no status, no magnitude-of-record, no location
        // of an event: conflating the two is how a community sensor starts
        // inventing earthquakes.
        val frame = fixtureFrame()
        for (forbidden in listOf("event", "status", "alert", "records", "sources")) {
            assertTrue("a frame must not carry '$forbidden'", !frame.containsKey(forbidden))
        }
        assertEquals("live", frame["delivery"])
    }

    @Test
    fun `a magnitude rides stamped uncalibrated, with its method named`() {
        val mag = fixtureFrame()["detections"] as List<*>
        val magnitude = (mag[0] as Map<*, *>)["magnitude"] as Map<*, *>
        // The honest default is STATED, not omitted (provenance v2).
        assertEquals(true, magnitude["uncalibrated"])
        val prov = magnitude["provenance"] as Map<*, *>
        assertEquals("model", prov["kind"])
        assertEquals("wu-kanamori-single-station@1", prov["model_ref"])
        assertEquals("a number with no model name is not auditable", false, prov["calibrated"])
        // And it is stamped on the detection as a whole, because an instrument
        // is asserting it.
        assertEquals(
            "vrem-ve-test01",
            ((mag[0] as Map<*, *>)["provenance"] as Map<*, *>)["source_ref"],
        )
    }

    @Test
    fun `every observation is stamped with the instrument that produced it`() {
        @Suppress("UNCHECKED_CAST")
        val obs = fixtureFrame()["observations"] as List<Map<String, Any?>>
        for (o in obs) {
            val prov = o["provenance"] as Map<*, *>
            assertEquals("measured", prov["kind"])
            assertEquals("vrem-ve-test01", prov["source_ref"])
            assertTrue("samples must be an integer count", (o["samples"] as Number).toLong() >= 1)
        }
    }

    @Test
    fun `consent is in the frame, because there is no path without it`() {
        @Suppress("UNCHECKED_CAST")
        val node = fixtureFrame()["node"] as Map<String, Any?>
        val consent = node["consent"] as Map<String, Any?>
        assertEquals(true, consent["granted"])
        assertEquals("sensing", consent["scope"])
        assertEquals("2026-10-01T00:00:00Z", consent["granted_at_utc"])
        assertEquals(1L, (consent["policy_version"] as Number).toLong())
    }

    @Test
    fun `no honest key is added that the NET does not know`() {
        // `additionalProperties: false` is load-bearing on the NET side: a stray
        // key here is a refused frame there. This is the guard that keeps the
        // builder's shape equal to the contract's shape.
        val allowed = setOf(
            "schema_version", "frame_id", "sent_at_utc", "node", "clock",
            "delivery", "window", "observations", "detections", "health",
        )
        assertEquals(allowed, fixtureFrame().keys)
        val obsKeys = setOf("t_utc", "peak_g", "pga_g", "samples", "snr", "sensor", "provenance")
        @Suppress("UNCHECKED_CAST")
        for (o in fixtureFrame()["observations"] as List<Map<String, Any?>>) {
            assertTrue("unexpected observation key: ${o.keys - obsKeys}", (o.keys - obsKeys).isEmpty())
        }
        val detKeys = setOf(
            "detection_id", "origin_time_utc", "method", "classification",
            "p_snr", "tau_c_s", "magnitude", "provenance",
        )
        @Suppress("UNCHECKED_CAST")
        for (d in fixtureFrame()["detections"] as List<Map<String, Any?>>) {
            assertTrue("unexpected detection key: ${d.keys - detKeys}", (d.keys - detKeys).isEmpty())
        }
    }
}