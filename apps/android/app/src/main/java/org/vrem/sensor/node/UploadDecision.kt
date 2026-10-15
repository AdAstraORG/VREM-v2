package org.vrem.sensor.node

import java.util.UUID

/**
 * What to do after the NET answered. The whole of `docs/node-transport.md` §8,
 * as code.
 *
 * Every branch is a contract row, because a contract a client cannot act on is
 * a contract that has only written a status code. `live-frame-too-old` means
 * re-send as backfill; `429` means honour `Retry-After`; `revoked` means stop
 * and say why, not restart and be refused again. Anything else is a bug to fix
 * or a network to ride out, and the difference between those two is decided by
 * whether re-sending the same bytes could ever help.
 *
 * Kotlin twin of `node/daemon.py`'s `Uploader.decide`.
 */
object UploadDecision {

    /** What the uploader does with the frame it just tried. */
    enum class Action {
        /** Accepted — leave the queue. */
        REMOVE,

        /** Already accepted; the idempotency key matched. Leave the queue. */
        REMOVE_DUPLICATE,

        /** The node is buffering: re-send the same frame_id as `backfill`. */
        RESEND_AS_BACKFILL,

        /** Too big or too many observations: split the window, same position. */
        SPLIT,

        /** Older than the retention bound. Nothing can accept this history. */
        DROP_EXPIRED,

        /** Malformed, unconsented, or out of region: a software bug to fix. */
        DROP_BUG,

        /** Withdrawn registration: pause. Never a restart loop. */
        STOP,

        /** Back off by `retryAfterS`. */
        WAIT,

        /** Retry later with the SAME frame_id; idempotency makes that safe. */
        RETRY_LATER,
    }

    /** What [decide] concluded, with the delay it wants, if any. */
    data class Verdict(val action: Action, val retryAfterS: Double = 0.0, val reason: String = "") {
        /** True when the frame should leave the queue. */
        val successShaped: Boolean
            get() = action == Action.REMOVE || action == Action.REMOVE_DUPLICATE
    }

    /**
     * `status` null means no answer at all — which is not an error, it is a
     * phone in a tunnel, and it is the case idempotency exists for.
     */
    fun decide(status: Int?, reason: String?, retryAfterS: Double?): Verdict = when {
        status == 200 ->
            // `duplicate: true` inside a 200 is SUCCESS too: the NET already
            // has this frame, and the correct response is to move on rather
            // than retry harder.
            Verdict(Action.REMOVE)

        status == 409 ->
            Verdict(Action.REMOVE_DUPLICATE)

        status == 400 && reason == "live-frame-too-old" ->
            // Same frame_id: the idempotency key must survive the
            // reclassification, or the NET sees two frames where there is one.
            Verdict(Action.RESEND_AS_BACKFILL, retryAfterS = 1.0)

        status == 400 && reason == "too-many-observations" ->
            Verdict(Action.SPLIT)

        // §8 puts `frame-too-large` at 413, and `net/src/node.ts`'s status map
        // agrees (400 for too-many-observations, 413 for frame-too-large). The
        // Python daemon only ever checks 400, so a phone that split only on
        // `frame-too-large` would spin on a 413. Both statuses are matched by
        // REASON, which is the stable half of the pair.
        status == 413 && reason == "frame-too-large" ->
            Verdict(Action.SPLIT)

        status == 400 && reason == "window-out-of-bounds" ->
            // Older than the retention bound. Dropping is the only honest act
            // left; hiding it is not.
            Verdict(Action.DROP_EXPIRED)

        status == 400 || status == 422 ->
            // malformed-frame / consent-missing / site-out-of-region: sending
            // the same bytes again is spam, not persistence.
            Verdict(Action.DROP_BUG)

        status == 403 ->
            // Revoked. Exiting would let a service manager restart the refusal
            // loop, so the node pauses and says why instead.
            Verdict(
                Action.STOP,
                reason = "revoked: registro retirado — regístrese de nuevo o quite " +
                    "este nodo. NO se reanudará solo.",
            )

        status == 429 ->
            // Retry-After carries the seconds. Honoured even when absent: the
            // documented default is 30, and inventing a shorter wait to be
            // polite is how a node gets limited harder.
            Verdict(Action.WAIT, retryAfterS = retryAfterS ?: 30.0)

        else ->
            // 5xx, and no answer at all. Retry with the SAME frame_id.
            Verdict(Action.RETRY_LATER)
    }

    /** Exponential, capped. Applied to the 5xx/no-answer branch only. */
    fun backoffS(currentS: Double): Double = minOf(300.0, maxOf(2.0, currentS * 2))

    /**
     * Split a frame the NET refused for size into halves, in place.
     *
     * Each half keeps the parent's `node`, `clock`, `delivery`, `detections`
     * and `health` — they describe the node, not the window — and takes a fresh
     * `frame_id`, because the parent's idempotency key names a frame the NET
     * refused and reusing it would read as a duplicate of something it never
     * accepted. Each half's `window` is the observations it actually carries,
     * so the NET's clock bound is checked against real data rather than
     * against the parent's claim.
     */
    fun split(frame: Map<String, Any?>): List<Pair<String, Map<String, Any?>>> {
        @Suppress("UNCHECKED_CAST")
        val obs = (frame["observations"] as? List<Map<String, Any?>>) ?: emptyList()
        val half = obs.size / 2
        if (half == 0) return emptyList()
        return listOf(obs.subList(0, half), obs.subList(half, obs.size)).map { chunk ->
            val copy = LinkedHashMap(frame)
            copy["frame_id"] = UUID.randomUUID().toString()
            copy["observations"] = chunk
            copy["window"] = linkedMapOf<String, Any?>(
                "start_utc" to chunk.first()["t_utc"],
                "end_utc" to chunk.last()["t_utc"],
            )
            "split-${chunk.first()["t_utc"]}" to copy
        }
    }

    /**
     * offset = window end − NET arrival, the NET's own definition, seen from
     * the node's side.
     *
     * Diagnostic only: it goes back in the NEXT frame's
     * `clock.offset_estimate_ms`, labelled as the node's guess, next to the
     * NET's own measurement. The node never pushes it anywhere.
     */
    fun measureOffsetMs(windowEndUtc: String, receivedAtUtc: String): Long? {
        val end = parseIso(windowEndUtc) ?: return null
        val received = parseIso(receivedAtUtc) ?: return null
        return Math.round((end - received) * 1000.0)
    }

    /** `YYYY-MM-DDTHH:MM:SSZ` → epoch seconds. Days-from-civil, inverted. */
    private fun parseIso(s: String): Double? = runCatching {
        val y = s.substring(0, 4).toInt()
        val mo = s.substring(5, 7).toInt()
        val d = s.substring(8, 10).toInt()
        val h = s.substring(11, 13).toInt()
        val mi = s.substring(14, 16).toInt()
        val se = s.substring(17, 19).toInt()
        val days = daysFromCivil(y, mo, d)
        days * 86400.0 + h * 3600 + mi * 60 + se
    }.getOrNull()

    private fun daysFromCivil(y0: Int, m: Int, d: Int): Long {
        val y = (if (m <= 2) y0 - 1 else y0).toLong()
        val era = Math.floorDiv(y, 400L)
        val yoe = y - era * 400
        val mp = (if (m > 2) m - 3 else m + 9).toLong()
        val doy = (153 * mp + 2) / 5 + d - 1
        val doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        return era * 146097L + doe - 719468L
    }
}