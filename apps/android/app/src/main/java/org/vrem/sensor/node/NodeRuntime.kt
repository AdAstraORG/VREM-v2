package org.vrem.sensor.node

import org.vrem.sensor.calibrate.Calibration
import org.vrem.sensor.calibrate.Calibrator

/** What the NET answered. `status` null means no answer at all. */
data class PostResult(val status: Int?, val reason: String? = null, val retryAfterS: Double? = null, val receivedAtUtc: String? = null)

/** The one call the runtime makes to the outside world. Injectable so the
 *  whole loop is testable on the JVM, with no network and no device. */
interface NodeTransport {
    fun post(frame: Map<String, Any?>): PostResult
}

/** What the runtime is doing, for the notification and the service log. */
data class RuntimeStatus(
    val running: Boolean,
    val queuedFrames: Int,
    val lastDelivery: String?,
    val pausedReason: String?,
    val driftAlert: String?,
    val calibrationConfidence: String?,
    val calibrationUsable: Boolean,
    val lastUploadUtc: String?,
    val batteryPct: Double?,
    val charging: Boolean?,
    val observationsSent: Long,
)

/**
 * The node daemon, in the phone.
 *
 * **No Android in here.** [NodeService] is a thin shell over this: it owns the
 * sensor registration, the notification and the wall clock, and hands raw
 * readings plus a wall-clock reading in. Everything that decides — what an
 * observation is, when a window closes, which frames leave the queue, whether
 * the device has changed under us — lives here so it can be driven by the JVM
 * tests with a scripted [NodeTransport] and no phone attached.
 *
 * The loop it closes is the same one `node/daemon.py` closes, and the decisions
 * are ported rather than reinvented:
 *
 *  * **Peak-hold over the full-rate stream, then decimate** — in [Decimator].
 *  * **The window covers what the data covers, not when we reconnected.** The
 *    window is the first observation's second to the last one's, so an
 *    outage-aged frame reads `backfill` by arithmetic instead of by a decision.
 *  * **Frames persist before the first POST** and leave only on `200` or
 *    `409 duplicate`.
 *  * **Every §8 refusal gets the action the contract names.**
 *  * **A magnitude would ride stamped uncalibrated.** This runtime does not
 *    detect — detection on the node is A3's picker, not yet in the app — so
 *    `detections` is empty and `detections[]` stays optional. The stamping rule
 *    is implemented and tested in `NodeFrame` so it cannot be added later
 *    unstated.
 *  * **`check()` runs in the background.** Continuous re-calibration is the
 *    point of Phase 2, and an alarm that only exists on a screen is not one.
 */
class NodeRuntime(
    private val identity: NodeIdentity,
    initialConsent: Consent?,
    private val wal: FrameWal,
    private val transport: NodeTransport,
    rateHintHz: Double = 20.0,
    postIntervalS: Double = 60.0,
    /** The calibrated mean |accel| the drift alarm watches, m/s². Null until a
     *  calibration has produced one — and null means no alarm, not a default. */
    @Volatile var calibratedMean: Double? = null,
    /** Seconds since boot — monotonic, and the one clock a phone gets right.
     *  Injected so the runtime stays free of `android.os` and runs on the JVM. */
    private val uptimeSeconds: () -> Long = { 0L },
) {
    /**
     * The owner's grant. Null means no: nothing is measured, nothing is queued
     * and nothing is sent. It is not a flag on the transport, it is the thing
     * the transport needs before it is allowed to exist.
     */
    @Volatile
    var consent: Consent? = initialConsent
        private set
    private val decimator = Decimator(rateHintHz)
    private val calibrator = Calibrator(identity.nodeId, rateHz = rateHintHz)

    /**
     * The post interval, clamped to the live bound.
     *
     * Battery- and data-aware adaptation may ask for anything; it does not get
     * to ask for more than [NodeFrame.MAX_POST_INTERVAL_S]. Past the NET's
     * 120 s skew bound the node's own frames age into `backfill` and stop
     * counting toward liveness — a node that is invisible while reporting a
     * healthy connection is the worst failure this design has.
     */
    var postIntervalS: Double = NodeFrame.clampPostInterval(postIntervalS)
        set(value) {
            field = NodeFrame.clampPostInterval(value)
        }

    private val pending = ArrayList<FrameObservation>()
    private var windowStartS: Double? = null
    private var lastCloseS = 0.0
    private var nextAttemptS = 0.0
    private var backoffS = 2.0
    private var clockOffsetMs = 0L
    private var lastUploadS: Double? = null
    private var observationsSent = 0L

    /** Paused by a `403`. A restart loop would just be a refusal loop. */
    @Volatile
    var pausedReason: String? = null
        private set

    @Volatile
    var lastDelivery: String? = null
        private set

    @Volatile
    var driftAlert: String? = null
        private set

    /** Clear the latched drift banner — called when a fresh calibration lands. */
    fun clearDriftAlert() {
        driftAlert = null
    }

    @Volatile
    var batteryPct: Double? = null

    @Volatile
    var charging: Boolean? = null

    fun isRunning(): Boolean = consent != null && pausedReason == null

    /**
     * One device reading. [tHostS] is the phone's wall clock; [linear] is the
     * gravity-subtracted channel in m/s², or null when the device has none.
     */
    fun onReading(tHostS: Double, linear: DoubleArray?, accel: DoubleArray?, gyro: DoubleArray?) {
        if (!isRunning()) return
        for (o in decimator.observe(linear, tHostS)) pending.add(o.toFrameObservation())
        if (windowStartS == null) windowStartS = Math.floor(tHostS)

        // The background re-calibration. It runs on every sample, costs one
        // band-pass chain, and needs no screen: a device that drifts is
        // detected while it drifts rather than the next time somebody opens the
        // app. `check()` watches |accel|, which a genuine earthquake does not
        // move, so this cannot be tripped by the ground.
        if (accel != null && accel.size == 3) {
            calibrator.observe(
                tHostS,
                accel,
                linear ?: doubleArrayOf(0.0, 0.0, 0.0),
                gyro ?: doubleArrayOf(0.0, 0.0, 0.0),
            )
            val mean = calibratedMean
            if (mean != null) {
                // Latched, not momentary: the alarm re-arms every DRIFT_ALERT_S
                // while the deviation persists, so a naive "last sample said"
                // would have cleared the banner 19 times out of 20 and the
                // volunteer would learn to ignore it. It stays until a
                // calibration clears it.
                calibrator.check(tHostS, accel[0], accel[1], accel[2], mean)?.let {
                    driftAlert = it.message
                }
            }
        }
    }

    /**
     * Close the window when its interval is up, and try to drain once.
     *
     * One attempt per tick keeps the loop responsive; this class owns the
     * cadence and the backoff, and the caller owns nothing but the clock.
     */
    fun tick(nowS: Double) {
        if (!isRunning()) return
        if (nowS - lastCloseS >= postIntervalS) closeWindow(nowS)
        drain(nowS)
    }

    /**
     * Close the window and queue a frame.
     *
     * The window claims what the frame actually covers: first observation to
     * last. A runtime resuming after an outage closes at the data's own end,
     * which is exactly how the frame honestly reads as `backfill` rather than
     * claiming to be current.
     */
    fun closeWindow(nowS: Double): Map<String, Any?>? {
        val granted = consent ?: run { lastCloseS = nowS; return null }
        val obs = ArrayList(pending)
        pending.clear()
        // The decimator's open bucket is part of this window, not the next one:
        // leaving it out would drop the last partial second of every window.
        for (o in decimator.flush(nowS)) obs.add(o.toFrameObservation())
        if (obs.isEmpty()) {
            lastCloseS = nowS
            return null
        }
        val startS = epochOf(obs.first().tUtc)
        val endS = epochOf(obs.last().tUtc)
        val delivery = NodeFrame.classifyDelivery(endS, nowS)
        lastDelivery = delivery
        val frame = NodeFrame.build(
            identity = identity,
            consent = granted,
            clock = ClockState(offsetEstimateMs = clockOffsetMs, uptimeS = uptimeS()),
            windowStartS = startS,
            windowEndS = endS,
            observations = obs,
            health = Health(
                batteryPct = batteryPct,
                charging = charging,
                bufferedObservations = wal.size() + 1,
                lastUploadUtc = lastUploadS?.let { Calibration.isoUtc(it) },
            ),
            sentAtS = nowS,
            delivery = delivery,
        )
        // Persist BEFORE the first POST. The WAL is the recovery story.
        if (!wal.append(frame, Calibration.isoUtc(nowS))) {
            lastCloseS = nowS
            return null
        }
        windowStartS = null
        lastCloseS = nowS
        return frame
    }

    /** One POST, the WAL's oldest first, one refusal at a time. */
    fun drain(nowS: Double) {
        if (pausedReason != null) return
        if (nowS < nextAttemptS) return
        val frame = wal.oldest() ?: return
        val frameId = frame["frame_id"] as? String ?: return
        val result = transport.post(frame)
        val verdict = UploadDecision.decide(result.status, result.reason, result.retryAfterS)
        apply(verdict, frameId, frame, result, nowS)
    }

    /** The §8 table, applied. Split out so a test can drive it directly. */
    private fun apply(
        v: UploadDecision.Verdict,
        frameId: String,
        frame: Map<String, Any?>,
        result: PostResult,
        nowS: Double,
    ) {
        when (v.action) {
            UploadDecision.Action.REMOVE -> {
                clockOffsetMs = UploadDecision.measureOffsetMs(
                    frame["window"]?.let { (it as Map<*, *>)["end_utc"] }?.toString() ?: "",
                    result.receivedAtUtc ?: "",
                ) ?: clockOffsetMs
                wal.remove(frameId)
                lastUploadS = nowS
                observationsSent += 1
                nextAttemptS = 0.0
                backoffS = 2.0
            }
            UploadDecision.Action.REMOVE_DUPLICATE -> {
                wal.remove(frameId)
                lastUploadS = nowS
                observationsSent += 1
                nextAttemptS = 0.0
            }
            UploadDecision.Action.RESEND_AS_BACKFILL -> {
                // SAME frame_id: the idempotency key must survive the
                // reclassification, or the NET sees two frames where there is
                // one. What changes is only the node's claim about recency —
                // and it is a correction, made by the node, in the direction of
                // claiming LESS.
                @Suppress("UNCHECKED_CAST")
                (frame as MutableMap<String, Any?>)["delivery"] = "backfill"
                wal.replace(frameId, listOf(frameId to frame))
                nextAttemptS = nowS + v.retryAfterS
            }
            UploadDecision.Action.SPLIT -> {
                val parts = UploadDecision.split(frame)
                if (parts.isEmpty()) wal.remove(frameId) else wal.replace(frameId, parts)
                nextAttemptS = 0.0
            }
            UploadDecision.Action.DROP_EXPIRED -> {
                wal.remove(frameId)
                nextAttemptS = 0.0
            }
            UploadDecision.Action.DROP_BUG -> {
                wal.remove(frameId)
                nextAttemptS = 0.0
            }
            UploadDecision.Action.STOP -> {
                pausedReason = v.reason
            }
            UploadDecision.Action.WAIT -> nextAttemptS = nowS + v.retryAfterS
            UploadDecision.Action.RETRY_LATER -> {
                backoffS = UploadDecision.backoffS(backoffS)
                nextAttemptS = nowS + backoffS
            }
        }
    }

    /**
     * Consent, as the app screen sets it.
     *
     * Un-ticking stops uploads **immediately**: the runtime refuses to read a
     * sample and refuses to drain, so the frames already queued simply stop
     * going. It does not age them out and it does not upload them once more on
     * the way — a promise that takes effect "when the queue drains" is not a
     * promise, it is a delay.
     */
    fun setConsent(c: Consent?) {
        consent = c
        if (c == null) {
            pending.clear()
            pausedReason = null
            nextAttemptS = 0.0
        }
    }

    /** The background calibration's current verdict, or null if never run. */
    fun calibration(): Calibration? = if (calibrator.samples > 0) calibrator.result() else null

    fun status(): RuntimeStatus = RuntimeStatus(
        running = isRunning(),
        queuedFrames = wal.size(),
        lastDelivery = lastDelivery,
        pausedReason = pausedReason,
        driftAlert = driftAlert,
        calibrationConfidence = calibration()?.confidence,
        calibrationUsable = calibration()?.usable ?: false,
        lastUploadUtc = lastUploadS?.let { Calibration.isoUtc(it) },
        batteryPct = batteryPct,
        charging = charging,
        observationsSent = observationsSent,
    )

    /** Seconds since boot — monotonic, and the one clock a phone gets right. */
    private fun uptimeS(): Long = uptimeSeconds()

    private fun Decimator.Observation.toFrameObservation() =
        FrameObservation(tUtc = tUtc, peakG = peakG, samples = samples)

    /** `YYYY-MM-DDTHH:MM:SSZ` → epoch seconds, for the window bounds. */
    private fun epochOf(iso: String): Double =
        Calibration.parseIsoUtc(iso) ?: error("node emitted an unreadable stamp: $iso")
}