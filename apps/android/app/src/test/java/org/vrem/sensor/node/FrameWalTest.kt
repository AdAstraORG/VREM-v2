package org.vrem.sensor.node

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * The WAL is the recovery story, so it is tested as one.
 *
 * Every assertion below is about a way the queue can lose data or reorder it:
 * a phone killed mid-post, a frame the NET never accepted, a split that puts a
 * younger window out ahead of an older one. None of those show up as a crash —
 * they show up as data that silently stopped arriving, which is the failure
 * mode the whole "buffer locally, upload on reconnect" design exists to
 * prevent.
 */
class FrameWalTest {

    @get:Rule
    val tmp = TemporaryFolder()

    private fun frame(id: String, endS: Double, seconds: Int = 1): Map<String, Any?> = NodeFrame.build(
        identity = NodeIdentity("vrem-ve-wal01", "Pixel", latitude = 8.59, longitude = -71.14),
        consent = Consent("2026-10-01T00:00:00Z"),
        clock = ClockState(),
        windowStartS = endS - seconds,
        windowEndS = endS,
        observations = (1..seconds).map {
            FrameObservation("2026-10-13T19:00:%02dZ".format(it), 0.01 * it, 20)
        },
        sentAtS = endS,
        frameId = id,
    )

    private fun ids(frames: List<Map<String, Any?>>) = frames.map { it["frame_id"] }

    @Test
    fun `frames persist before the first POST and survive a restart`() {
        val file = tmp.newFile("wal.jsonl")
        file.delete()
        val wal = FrameWal(file)
        assertEquals(0, wal.size())
        assertTrue(wal.append(frame("a", 100.0), "2026-10-13T19:00:00Z"))
        assertTrue(wal.append(frame("b", 160.0), "2026-10-13T19:01:00Z"))

        // A new instance == the app was killed and restarted.
        val recovered = FrameWal(file)
        assertEquals(2, recovered.recoveredFrames)
        assertEquals(0, recovered.tornLines)
        assertEquals(listOf("a", "b"), ids(recovered.frames()))
        assertEquals("2026-10-13T19:00:00Z", recovered.queuedAt("a"))
    }

    @Test
    fun `the queue drains oldest first, always`() {
        val file = tmp.newFile("wal.jsonl")
        file.delete()
        val wal = FrameWal(file)
        wal.append(frame("a", 100.0), "t0")
        wal.append(frame("b", 160.0), "t1")
        wal.append(frame("c", 220.0), "t2")
        assertEquals("a", wal.oldest()!!["frame_id"])
        wal.remove("a")
        assertEquals("b", wal.oldest()!!["frame_id"])
        // ... and the order survives a restart mid-drain.
        assertEquals(listOf("b", "c"), ids(FrameWal(file).frames()))
    }

    @Test
    fun `only success-shaped answers take a frame out`() {
        val file = tmp.newFile("wal.jsonl")
        file.delete()
        val wal = FrameWal(file)
        wal.append(frame("a", 100.0), "t0")

        // 409 duplicate is success-shaped: the NET already has this frame.
        assertTrue(UploadDecision.decide(409, "duplicate", null).successShaped)
        wal.remove("a")
        assertEquals(0, wal.size())

        // ... and a 500 is not, even though the node would love it to be.
        wal.append(frame("a", 100.0), "t0")
        assertTrue(!UploadDecision.decide(500, "net-error", null).successShaped)
        assertEquals("an unaccepted frame is still owed to the NET", 1, wal.size())
    }

    @Test
    fun `a torn last line loses exactly one frame and says so`() {
        val file = tmp.newFile("wal.jsonl")
        file.delete()
        FrameWal(file).apply {
            append(frame("a", 100.0), "t0")
            append(frame("b", 160.0), "t1")
        }
        // A kill mid-append leaves half a line of its own.
        file.appendText("\n{\"queued_at_utc\":\"t2\",\"fra")

        val recovered = FrameWal(file)
        assertEquals("the intact frames are recovered", 2, recovered.size())
        assertEquals("the torn line is counted, not hidden", 1, recovered.tornLines)
        assertEquals(listOf("a", "b"), ids(recovered.frames()))
    }

    @Test
    fun `a split replaces one frame in place, keeping the queue in time order`() {
        val file = tmp.newFile("wal.jsonl")
        file.delete()
        val wal = FrameWal(file)
        wal.append(frame("old", 100.0, seconds = 4), "t0")
        wal.append(frame("young", 160.0), "t1")

        val parts = UploadDecision.split(wal.oldest()!!)
        assertEquals(2, parts.size)
        assertTrue(wal.replace("old", parts))

        val queue = ids(wal.frames())
        assertEquals("the halves took the parent's place, not the back", 3, queue.size)
        assertEquals("the younger frame must still be last", "young", queue.last())
        assertNotEquals(queue[0], queue[1])
        assertEquals(queue, ids(FrameWal(file).frames()))
    }

    @Test
    fun `past the retention bound the OLDEST go, and the drop is counted`() {
        val file = tmp.newFile("wal.jsonl")
        file.delete()
        var dropped = 0
        val wal = FrameWal(file)
        wal.onDropped = { dropped += it }
        // One frame past the bound, so exactly one is dropped.
        for (i in 0..FrameWal.WAL_MAX_FRAMES) wal.append(frame("f$i", 100.0 + i), "t$i")
        assertEquals(FrameWal.WAL_MAX_FRAMES, wal.size())
        assertEquals(1, dropped)
        assertEquals("f1", wal.oldest()!!["frame_id"])
    }

    @Test
    fun `the queue file is stable bytes for the same queue`() {
        // Two runs of the same daemon must produce the same line for the same
        // frame, or a diff of the queue means nothing. This is why the codec
        // sorts keys.
        val a = tmp.newFile("a.jsonl")
        a.delete()
        FrameWal(a).append(frame("x", 100.0), "t0")
        val b = tmp.newFile("b.jsonl")
        b.delete()
        FrameWal(b).apply {
            append(frame("y", 160.0), "t1")
            append(frame("x", 100.0), "t0")
        }
        assertEquals(a.readLines().first(), b.readLines().last())
    }
}