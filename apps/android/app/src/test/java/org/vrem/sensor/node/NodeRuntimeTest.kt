package org.vrem.sensor.node

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * The daemon loop, end to end, with a scripted NET.
 *
 * Every assertion here is about a property that only shows up when the parts
 * are wired together: the frame is queued before it is sent, the queue drains
 * oldest-first, an outage ages the window into `backfill` without anybody
 * deciding it, and withdrawing consent stops uploads on the spot.
 *
 * No phone, no network, no clock: [NodeRuntime] takes its wall clock as an
 * argument and its transport as a collaborator, which is the whole reason the
 * Android shell is not in this file.
 */
class NodeRuntimeTest {

    @get:Rule
    val tmp = TemporaryFolder()

    private val identity = NodeIdentity(
        nodeId = "vrem-ve-rt01",
        model = "Pixel 6a",
        latitude = 8.5936,
        longitude = -71.1473,
        placement = "table",
    )
    private val granted = Consent(grantedAtUtc = "2026-10-01T00:00:00Z")

    /** A NET that answers a script and remembers what it was sent. */
    private class ScriptedNet(private val script: MutableList<PostResult>) : NodeTransport {
        val sent = mutableListOf<Map<String, Any?>>()
        override fun post(frame: Map<String, Any?>): PostResult {
            sent.add(frame)
            return if (script.isEmpty()) PostResult(200, receivedAtUtc = frame["sent_at_utc"] as? String)
            else script.removeAt(0)
        }
    }

    private fun runtime(
        net: NodeTransport,
        consent: Consent? = granted,
        postInterval: Double = 60.0,
    ): Pair<NodeRuntime, FrameWal> {
        val file = tmp.newFile("wal-${tmp.root.list()!!.size}-${System.nanoTime()}.jsonl")
        file.delete()
        val wal = FrameWal(file)
        return NodeRuntime(
            identity = identity,
            initialConsent = consent,
            wal = wal,
            transport = net,
            postIntervalS = postInterval,
            calibratedMean = 9.0025047,
        ) to wal
    }

    /** Feed `seconds` of a motionless phone with a standing DC offset. */
    private fun NodeRuntime.feed(t0: Double, seconds: Double, step: Double = 0.05) {
        var i = 0
        while (t0 + i * step < t0 + seconds) {
            val t = t0 + i * step
            onReading(
                t,
                linear = doubleArrayOf(0.0, 0.0, 0.098),
                accel = doubleArrayOf(0.0, 0.0, 9.0025047),
                gyro = doubleArrayOf(0.0, 0.0, 0.0),
            )
            i++
        }
    }

    @Test
    fun `a frame is queued before it is posted, and leaves only on success`() {
        val net = ScriptedNet(mutableListOf(PostResult(503, "net-error")))
        val (rt, wal) = runtime(net)
        rt.feed(1_700_000_000.0, 70.0)
        rt.tick(1_700_000_070.0)

        // The 503 must NOT have emptied the queue: the NET did not take it.
        assertEquals(1, wal.size())
        assertEquals(1, net.sent.size)
        val queued = wal.oldest()!!
        assertEquals("the frame is the one that was just closed", net.sent[0]["frame_id"], queued["frame_id"])

        // The backoff is honoured: an immediate retry does nothing.
        rt.tick(1_700_000_070.5)
        assertEquals(1, net.sent.size)

        // Once the backoff has passed and the NET accepts, the queue empties.
        rt.tick(1_700_000_200.0)
        assertEquals(2, net.sent.size)
        assertEquals("an accepted frame leaves the queue", 0, wal.size())
    }

    @Test
    fun `a window covers what the data covers, not when we reconnected`() {
        // The phone goes quiet for six hours and comes back. The window it
        // closes at the data's own end, so the frame reads `backfill` by
        // arithmetic. Nothing decided that; it is what |now - end| says.
        val net = ScriptedNet(mutableListOf())
        val (rt, wal) = runtime(net)
        val dataEnd = 1_700_000_000.0
        rt.feed(dataEnd, 70.0)
        // ... and then six hours of nothing at all, before the window closes.
        rt.closeWindow(dataEnd + 70.0 + 6 * 3600)
        val frame = wal.oldest()!!
        assertEquals("backfill", frame["delivery"])
        @Suppress("UNCHECKED_CAST")
        val window = frame["window"] as Map<String, Any?>
        // The data covered [dataEnd, dataEnd+70]; NOT the moment of reconnection.
        assertTrue(
            "the window must not be stretched to the reconnection: ${window["end_utc"]}",
            (window["end_utc"] as String) < org.vrem.sensor.calibrate.Calibration.isoUtc(dataEnd + 6 * 3600),
        )
    }

    @Test
    fun `a window closed on time is live`() {
        val net = ScriptedNet(mutableListOf())
        val (rt, wal) = runtime(net)
        val t0 = 1_700_000_000.0
        rt.feed(t0, 70.0)
        rt.closeWindow(t0 + 70.0)
        assertEquals("live", wal.oldest()!!["delivery"])
    }

    @Test
    fun `live-frame-too-old re-sends the SAME frame as backfill`() {
        // The idempotency key must survive the reclassification, or the NET
        // sees two frames where there is one — and the node has no way to tell
        // that apart from a genuine second frame.
        val net = ScriptedNet(mutableListOf(PostResult(400, "live-frame-too-old")))
        val (rt, wal) = runtime(net)
        rt.feed(1_700_000_000.0, 70.0)
        rt.closeWindow(1_700_000_070.0)
        val id = wal.oldest()!!["frame_id"]
        rt.drain(1_700_000_070.0)
        assertEquals(1, wal.size())
        assertEquals("the same frame is still queued", id, wal.oldest()!!["frame_id"])
        assertEquals("backfill", wal.oldest()!!["delivery"])
        // ... and it goes out again with that same id.
        rt.drain(1_700_000_072.0)
        assertEquals(2, net.sent.size)
        assertEquals(id, net.sent[0]["frame_id"])
        assertEquals(id, net.sent[1]["frame_id"])
    }

    @Test
    fun `a revoked registration pauses and never becomes a restart loop`() {
        val net = ScriptedNet(mutableListOf(PostResult(403, "revoked")))
        val (rt, wal) = runtime(net)
        rt.feed(1_700_000_000.0, 70.0)
        rt.closeWindow(1_700_000_070.0)
        rt.drain(1_700_000_070.0)
        assertNotNull(rt.pausedReason)
        assertTrue(!rt.isRunning())
        // Ticking must not send again, and must not queue more.
        val queued = wal.size()
        rt.feed(1_700_000_071.0, 5.0)
        rt.tick(1_700_000_200.0)
        assertEquals(1, net.sent.size)
        assertEquals(queued, wal.size())
    }

    @Test
    fun `withdrawing consent stops uploads immediately`() {
        val net = ScriptedNet(mutableListOf())
        val (rt, wal) = runtime(net)
        rt.feed(1_700_000_000.0, 70.0)
        rt.closeWindow(1_700_000_070.0)
        assertEquals(1, wal.size())

        // The owner un-ticks the box. Not "when the queue drains" — now.
        rt.setConsent(null)
        assertTrue(!rt.isRunning())
        rt.feed(1_700_000_071.0, 70.0)
        rt.tick(1_700_000_200.0)
        assertEquals("nothing may be sent after consent is withdrawn", 0, net.sent.size)
        assertEquals("and nothing new may be queued", 1, wal.size())

        // Re-granting resumes. The frame from before is still owed to the NET,
        // and it is still tagged backfill because it aged.
        rt.setConsent(granted)
        rt.tick(1_700_000_300.0)
        assertEquals(1, net.sent.size)
    }

    @Test
    fun `the post interval cannot be talked past the live bound`() {
        val net = ScriptedNet(mutableListOf())
        val (rt, _) = runtime(net)
        assertEquals(60.0, rt.postIntervalS, 1e-9)
        rt.postIntervalS = 600.0
        assertEquals(NodeFrame.MAX_POST_INTERVAL_S, rt.postIntervalS, 1e-9)
        rt.postIntervalS = 1.0
        assertEquals(NodeFrame.POST_INTERVAL_FLOOR_S, rt.postIntervalS, 1e-9)
    }

    @Test
    fun `the drift alarm runs in the background, not on a screen`() {
        val net = ScriptedNet(mutableListOf())
        val (rt, _) = runtime(net)
        val t0 = 1_700_000_000.0
        rt.feed(t0, 30.0)
        assertNull("a phone sitting on its fitted gain does not alarm", rt.driftAlert)

        // The device changes under us: |accel| sits 3 % high and stays there.
        var i = 0
        while (i < 60 * 20) {
            rt.onReading(
                t0 + 30.0 + i * 0.05,
                linear = doubleArrayOf(0.0, 0.0, 0.098),
                accel = doubleArrayOf(0.0, 0.0, 9.0025047 * 1.03),
                gyro = doubleArrayOf(0.0, 0.0, 0.0),
            )
            i++
        }
        assertNotNull("a 3% shift held for 30 s must alarm in the background", rt.driftAlert)
        assertTrue(rt.driftAlert!!.contains("recalibre"))
    }

    @Test
    fun `the health block reports what the node is, inside the frame`() {
        // A node at 3% battery sending backfills is telling us something a
        // green connection would hide. It travels in the frame for that reason.
        val net = ScriptedNet(mutableListOf())
        val (rt, wal) = runtime(net)
        rt.batteryPct = 3.0
        rt.charging = false
        rt.feed(1_700_000_000.0, 70.0)
        rt.closeWindow(1_700_000_070.0)
        @Suppress("UNCHECKED_CAST")
        val health = wal.oldest()!!["health"] as Map<String, Any?>
        assertEquals(3.0, (health["battery_pct"] as Number).toDouble(), 1e-9)
        assertEquals(false, health["charging"])
        assertNotNull(health["buffered_observations"])
    }

    @Test
    fun `a frame with nothing to say is not sent`() {
        // Silence carries no information about the ground. A frame with zero
        // observations would assert a quiet the node did not measure, and the
        // schema refuses one anyway.
        val net = ScriptedNet(mutableListOf())
        val (rt, wal) = runtime(net)
        assertNull(rt.closeWindow(1_700_000_000.0))
        assertEquals(0, wal.size())
        rt.tick(1_700_000_500.0)
        assertEquals(0, net.sent.size)
    }

    @Test
    fun `without consent the runtime refuses to measure at all`() {
        val net = ScriptedNet(mutableListOf())
        val (rt, wal) = runtime(net, consent = null)
        rt.feed(1_700_000_000.0, 70.0)
        rt.closeWindow(1_700_000_070.0)
        rt.tick(1_700_000_200.0)
        assertEquals(0, wal.size())
        assertEquals(0, net.sent.size)
    }
}