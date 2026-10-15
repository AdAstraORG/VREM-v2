package org.vrem.sensor.node

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * The transport decisions, as tests.
 *
 * Three things live here because each one is a way the app could be *wrong in
 * a way nothing downstream would catch*:
 *
 *  * **Delivery classification.** `delivery` is set by the node and is the only
 *    thing that decides whether a frame may influence current state. A frame
 *    laundered from `backfill` to `live` makes a silent node look alive.
 *  * **The post-interval ceiling.** The NET's skew bound is 120 s; cross it and
 *    a frame the node believed was live is reclassified `backfill` and stops
 *    counting toward liveness. An adaptive interval that can exceed it is a
 *    silent liveness bug, so it is clamped in code and asserted here.
 *  * **The §8 table.** Every refusal the NET can send has exactly one correct
 *    response, and the wrong ones are all plausible.
 *
 * Kotlin twin of the assertions in `node/test_daemon.py`.
 */
class TransportBehaviourTest {

    // -- delivery ---------------------------------------------------------

    @Test
    fun `delivery is arithmetic, and the boundary is the NET's own`() {
        val now = 1_000_000.0
        assertEquals("live", NodeFrame.classifyDelivery(now, now))
        assertEquals("live", NodeFrame.classifyDelivery(now - 60, now))
        assertEquals("live", NodeFrame.classifyDelivery(now - NodeFrame.LIVE_WINDOW_S, now))
        assertEquals("backfill", NodeFrame.classifyDelivery(now - 121, now))
        // A clock running FAST is the smuggle case the bound exists for: a
        // window that ended in the "future" is just as un-livable as one that
        // ended an hour ago, and |now - end| is the same expression either way.
        assertEquals("live", NodeFrame.classifyDelivery(now + 60, now))
        assertEquals("backfill", NodeFrame.classifyDelivery(now + 200, now))
    }

    @Test
    fun `an outage-aged window reads backfill without anybody deciding so`() {
        // The daemon resumes after an outage and closes its window at the DATA's
        // own end, not at the moment it reconnected. That is the whole point:
        // the window covers what the data covers, so the arithmetic lands on
        // `backfill` without a decision being made anywhere.
        val dataEnd = 1_700_000_000.0
        val reconnectedAt = dataEnd + 6 * 3600        // six hours later
        assertEquals("backfill", NodeFrame.classifyDelivery(dataEnd, reconnectedAt))
    }

    // -- the post-interval ceiling ----------------------------------------

    @Test
    fun `no adaptive interval can cross the live bound`() {
        // This is the bug the brief names, asserted so it cannot come back: a
        // battery-aware or data-aware interval that grows past ~120 s makes the
        // node's own frames age past the NET's skew bound, get reclassified
        // `backfill`, and stop counting toward liveness. The node would look
        // perfectly healthy while being invisible.
        assertTrue(
            "the ceiling must sit strictly under the NET's skew bound",
            NodeFrame.MAX_POST_INTERVAL_S < NodeFrame.LIVE_WINDOW_S,
        )
        // 30 s of headroom is a full tick plus the close and the round-trip.
        assertEquals(90.0, NodeFrame.MAX_POST_INTERVAL_S, 1e-9)
    }

    @Test
    fun `an interval asking for too much is clamped, not obeyed`() {
        assertEquals(30.0, NodeFrame.clampPostInterval(5.0), 1e-9)
        assertEquals(30.0, NodeFrame.clampPostInterval(0.0), 1e-9)
        assertEquals(60.0, NodeFrame.clampPostInterval(60.0), 1e-9)
        assertEquals(90.0, NodeFrame.clampPostInterval(600.0), 1e-9)
        assertEquals(90.0, NodeFrame.clampPostInterval(Double.POSITIVE_INFINITY), 1e-9)
        // The invariant, stated as an invariant rather than as four examples.
        for (ask in listOf(-1.0, 0.0, 1.0, 59.9, 89.9, 90.0, 120.0, 3600.0, 1e9)) {
            val got = NodeFrame.clampPostInterval(ask)
            assertTrue(
                "asked $ask, got $got -- outside the live bound",
                got <= NodeFrame.MAX_POST_INTERVAL_S && got < NodeFrame.LIVE_WINDOW_S,
            )
        }
    }

    // -- the §8 table -----------------------------------------------------

    @Test
    fun `every refusal maps to the action the contract names`() {
        assertEquals(
            UploadDecision.Action.REMOVE,
            UploadDecision.decide(200, null, null).action,
        )
        assertEquals(
            "a duplicate is SUCCESS, not a retry",
            UploadDecision.Action.REMOVE_DUPLICATE,
            UploadDecision.decide(409, "duplicate", null).action,
        )
        assertEquals(
            UploadDecision.Action.RESEND_AS_BACKFILL,
            UploadDecision.decide(400, "live-frame-too-old", null).action,
        )
        assertEquals(
            UploadDecision.Action.SPLIT,
            UploadDecision.decide(400, "too-many-observations", null).action,
        )
        assertEquals(
            UploadDecision.Action.SPLIT,
            UploadDecision.decide(413, "frame-too-large", null).action,
        )
        assertEquals(
            UploadDecision.Action.DROP_EXPIRED,
            UploadDecision.decide(400, "window-out-of-bounds", null).action,
        )
        assertEquals(
            UploadDecision.Action.DROP_BUG,
            UploadDecision.decide(400, "malformed-frame", null).action,
        )
        assertEquals(
            "consent-missing is a refusal to send, not a transport problem",
            UploadDecision.Action.DROP_BUG,
            UploadDecision.decide(400, "consent-missing", null).action,
        )
        assertEquals(
            UploadDecision.Action.DROP_BUG,
            UploadDecision.decide(422, "site-out-of-region", null).action,
        )
        assertEquals(
            UploadDecision.Action.STOP,
            UploadDecision.decide(403, "revoked", null).action,
        )
        assertEquals(
            UploadDecision.Action.WAIT,
            UploadDecision.decide(429, "rate-limited", 17.0).action,
        )
        assertEquals(
            "5xx retries with the same id: idempotency makes that safe forever",
            UploadDecision.Action.RETRY_LATER,
            UploadDecision.decide(500, "net-error", null).action,
        )
        assertEquals(
            "no answer at all is a tunnel, not a bug",
            UploadDecision.Action.RETRY_LATER,
            UploadDecision.decide(null, null, null).action,
        )
    }

    @Test
    fun `only success-shaped answers let a frame leave the queue`() {
        // The rule the WAL exists to enforce: anything the NET did not accept
        // is still owed to it. Enumerated here so a new branch cannot quietly
        // become success-shaped.
        val successShaped = setOf(UploadDecision.Action.REMOVE, UploadDecision.Action.REMOVE_DUPLICATE)
        for (status in listOf(200, 400, 401, 403, 409, 413, 422, 429, 500, 502, 503)) {
            for (reason in listOf(null, "duplicate", "revoked", "rate-limited", "malformed-frame")) {
                val action = UploadDecision.decide(status, reason, null).action
                if (status == 200 || status == 409) {
                    assertTrue("$status/$reason must be success-shaped", action in successShaped)
                } else {
                    assertTrue(
                        "$status/$reason gave a success-shaped action ($action) — the frame would leave the queue unaccepted",
                        action !in successShaped,
                    )
                }
            }
        }
    }

    @Test
    fun `a 429 is obeyed, not negotiated`() {
        assertEquals(17.0, UploadDecision.decide(429, "rate-limited", 17.0).retryAfterS, 1e-9)
        // Retry-After absent: the documented default is honoured rather than
        // inventing a shorter wait, which is how a node gets limited harder.
        assertEquals(30.0, UploadDecision.decide(429, "rate-limited", null).retryAfterS, 1e-9)
        assertEquals(90.0, UploadDecision.decide(429, "rate-limited", 90.0).retryAfterS, 1e-9)
    }

    @Test
    fun `revocation pauses loudly and never becomes a restart loop`() {
        val v = UploadDecision.decide(403, "revoked", null)
        assertEquals(UploadDecision.Action.STOP, v.action)
        assertTrue("a pause with no stated reason is not a pause", v.reason.isNotEmpty())
        // It is emphatically NOT "retry later": a service manager that restarts
        // the app would otherwise turn a withdrawn registration into a refusal
        // loop the volunteer cannot see the cause of.
        assertTrue(v.reason.contains("revoked"))
        assertTrue(v.reason, v.reason.contains("NO"))
    }

    @Test
    fun `the backoff grows and is capped`() {
        assertEquals(4.0, UploadDecision.backoffS(2.0), 1e-9)
        assertEquals(300.0, UploadDecision.backoffS(1000.0), 1e-9)
        assertEquals(300.0, UploadDecision.backoffS(1e9), 1e-9)
        assertTrue(UploadDecision.backoffS(2.0) >= 2.0)
    }

    // -- splitting --------------------------------------------------------

    @Test
    fun `a split keeps the halves in order, each claiming only its own window`() {
        val obs = (1..4).map {
            FrameObservation("2026-10-13T19:00:0${it}Z", 0.01 * it, 20)
        }
        val frame = NodeFrame.build(
            identity = NodeIdentity("vrem-ve-x1", "Pixel", latitude = 8.59, longitude = -71.14),
            consent = Consent("2026-10-01T00:00:00Z"),
            clock = ClockState(),
            windowStartS = 1.0, windowEndS = 4.0,
            observations = obs,
            sentAtS = 4.0,
            frameId = "parent-frame",
        )
        val parts = UploadDecision.split(frame)
        assertEquals(2, parts.size)
        val first = parts[0].second
        val second = parts[1].second
        @Suppress("UNCHECKED_CAST")
        val w0 = first["window"] as Map<String, Any?>
        @Suppress("UNCHECKED_CAST")
        val w1 = second["window"] as Map<String, Any?>
        assertEquals("2026-10-13T19:00:01Z", w0["start_utc"])
        assertEquals("2026-10-13T19:00:02Z", w0["end_utc"])
        assertEquals("2026-10-13T19:00:03Z", w1["start_utc"])
        assertEquals("2026-10-13T19:00:04Z", w1["end_utc"])
        // A fresh idempotency key per half: the parent's names a frame the
        // NET refused, and reusing it would read as a duplicate of something it
        // never accepted.
        assertTrue(first["frame_id"] != frame["frame_id"])
        assertTrue(second["frame_id"] != frame["frame_id"])
        assertTrue(first["frame_id"] != second["frame_id"])
        // And the parts describe the SAME node, which is what the parent did.
        assertEquals(frame["node"], first["node"])
        assertEquals(frame["clock"], second["clock"])
    }

    @Test
    fun `a frame too small to split is not split into nothing`() {
        val frame = NodeFrame.build(
            identity = NodeIdentity("vrem-ve-x1", "Pixel", latitude = 8.59, longitude = -71.14),
            consent = Consent("2026-10-01T00:00:00Z"),
            clock = ClockState(),
            windowStartS = 1.0, windowEndS = 1.0,
            observations = listOf(FrameObservation("2026-10-13T19:00:00Z", 0.01, 20)),
            sentAtS = 1.0,
        )
        assertTrue(UploadDecision.split(frame).isEmpty())
    }

    // -- the clock offset -------------------------------------------------

    @Test
    fun `the node measures its offset the way the NET defines it`() {
        // offset = window end − NET arrival, seen from the node's side. It goes
        // back in the NEXT frame as the node's guess, never anywhere else.
        assertEquals(
            -2000L,
            UploadDecision.measureOffsetMs("2026-10-13T23:00:00Z", "2026-10-13T23:00:02Z")
                ?: fail("a two-second skew must be measurable"),
        )
        assertEquals(
            0L,
            UploadDecision.measureOffsetMs("2026-10-13T23:00:00Z", "2026-10-13T23:00:00Z")!!,
        )
        // A frame the NET never stamped has no offset to measure, and inventing
        // one would be the node grading its own homework.
        assertNull(UploadDecision.measureOffsetMs("2026-10-13T23:00:00Z", "not-a-timestamp"))
    }

    private fun fail(why: String): Long = throw AssertionError(why)
}