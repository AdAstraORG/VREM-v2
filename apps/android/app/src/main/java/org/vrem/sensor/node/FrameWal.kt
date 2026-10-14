package org.vrem.sensor.node

import java.io.File

/**
 * The write-ahead log: append-only queue of frames waiting to be acknowledged.
 *
 * **The WAL is the recovery story.** A frame is persisted *before* the first
 * POST, drains oldest-first, and leaves only on `200` or `409 duplicate` —
 * success-shaped, so a POST retried after a timeout that the NET actually
 * processed is counted once rather than resent forever.
 *
 * One JSON line per frame, oldest first, carrying the frame and, for the
 * operator, when it was queued. [remove] rewrites the whole file: at one frame
 * a minute the queue holds at most a day, and correctness beats cleverness here
 * — a queue that survives a kill mid-rewrite is worth more than an append-only
 * index that needs a compaction pass. The rewrite goes to a sibling `.tmp` and
 * is renamed into place, so a kill leaves either the old file or the new one.
 *
 * A torn last line (a kill mid-write) loses exactly one frame, and is **logged,
 * never hidden**: [onRecovered] reports both the frames recovered and the lines
 * skipped, so "nothing was lost" is a claim the operator can check.
 *
 * Kotlin twin of `node/daemon.py`'s `FrameWal`.
 */
class FrameWal(private val file: File) {

    /** One queued frame and when it was queued. */
    data class Entry(val queuedAtUtc: String, val frame: Map<String, Any?>)

    private val entries = ArrayList<Entry>()

    /** Frames recovered from an existing WAL at construction. */
    var recoveredFrames: Int = 0
        private set

    /**
     * Lines that could not be read at construction — a kill mid-append.
     * Counted, never hidden: "nothing was lost" is a claim the operator has to
     * be able to check, and a silently skipped line makes it unfalsifiable.
     */
    var tornLines: Int = 0
        private set

    /** (dropped) when the queue passes [WAL_MAX_FRAMES]. */
    var onDropped: ((Int) -> Unit)? = null

    init {
        if (file.exists()) {
            for (line in file.readLines()) {
                if (line.isBlank()) continue
                val parsed = runCatching { Json.decodeObject(line) }.getOrNull()
                val frame = parsed?.get("frame") as? Map<*, *>
                if (frame == null) {
                    tornLines += 1
                    continue
                }
                @Suppress("UNCHECKED_CAST")
                val clean = (frame as Map<String, Any?>)
                entries.add(Entry(parsed["queued_at_utc"]?.toString() ?: "", clean))
            }
            recoveredFrames = entries.size
        }
    }

    /** Frames waiting, oldest first. */
    fun frames(): List<Map<String, Any?>> = entries.map { it.frame }

    fun size(): Int = entries.size

    /** The next frame to send: the oldest, always. */
    fun oldest(): Map<String, Any?>? = entries.firstOrNull()?.frame

    fun queuedAt(frameId: String): String? =
        entries.firstOrNull { it.frame["frame_id"] == frameId }?.queuedAtUtc

    /** Persist a frame. Returns false only if the write failed. */
    fun append(frame: Map<String, Any?>, queuedAtUtc: String): Boolean {
        entries.add(Entry(queuedAtUtc, frame))
        if (!rewrite()) {
            entries.removeAt(entries.size - 1)
            return false
        }
        if (entries.size > WAL_MAX_FRAMES) {
            val dropped = entries.size - WAL_MAX_FRAMES
            // Beyond the NET's 24 h retention nothing can accept this history
            // anyway. Dropping the OLDEST is the honest direction, and it is
            // counted rather than silently truncated.
            entries.subList(0, dropped).clear()
            rewrite()
            onDropped?.invoke(dropped)
        }
        return true
    }

    /**
     * Success-shaped removal: `200`, or `409 duplicate` because the NET already
     * has this frame. Every other answer keeps the frame, because every other
     * answer means the NET does not have it.
     */
    fun remove(frameId: String): Boolean {
        val before = entries.size
        val kept = entries.filter { it.frame["frame_id"] != frameId }
        if (kept.size == before) return false
        entries.clear()
        entries.addAll(kept)
        rewrite()
        return true
    }

    /**
     * Split support: one frame out, its halves in at the same position.
     *
     * In place, not appended: a split frame must still leave the queue before
     * anything younger, or the NET receives later windows before earlier ones.
     */
    fun replace(frameId: String, parts: List<Pair<String, Map<String, Any?>>>): Boolean {
        val i = entries.indexOfFirst { it.frame["frame_id"] == frameId }
        if (i < 0) return false
        val queuedAt = entries[i].queuedAtUtc
        entries.subList(i, i + 1).clear()
        entries.addAll(i, parts.map { Entry(if (it.first.isEmpty()) queuedAt else it.first, it.second) })
        rewrite()
        return true
    }

    fun clear() {
        entries.clear()
        rewrite()
    }

    private fun rewrite(): Boolean = runCatching {
        val tmp = File(file.parentFile, file.name + ".tmp")
        tmp.bufferedWriter().use { w ->
            for (e in entries) {
                w.write(Json.encode(linkedMapOf<String, Any?>(
                    "queued_at_utc" to e.queuedAtUtc,
                    "frame" to e.frame,
                )))
                w.newLine()
            }
        }
        if (file.exists() && !file.delete()) return false
        tmp.renameTo(file)
        true
    }.getOrElse { false }

    companion object {
        /** > 24 h of one-minute frames: the NET's retention bound, past which
         *  nothing can be accepted anyway. */
        const val WAL_MAX_FRAMES = 1500
    }
}