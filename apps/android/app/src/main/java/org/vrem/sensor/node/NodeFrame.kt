package org.vrem.sensor.node

import org.vrem.sensor.calibrate.Calibration
import java.util.UUID

/** Who the phone says it is, and where it says it is. */
data class NodeIdentity(
    /** Stable handle, matching the registry. NOT a secret. */
    val nodeId: String,
    /** e.g. `Pixel 6a`. The thresholds a phone supports are hardware-specific. */
    val model: String,
    val sensors: List<String> = listOf("accelerometer", "gyroscope", "linear_acceleration"),
    val latitude: Double,
    val longitude: Double,
    val elevationM: Double? = null,
    /** `floor`/`table`/`shelf`/`wall`/`ground`/`unknown`. Mounting matters. */
    val placement: String = "unknown",
    /** Free text the owner writes. Deliberately vague; never an address field. */
    val label: String? = null,
    val softwareName: String = "vrem-s-app",
    val softwareVersion: String = "0.2.0",
)

/**
 * Consent, as the app captured it.
 *
 * **This is an app screen, not a config file.** `grantedAtUtc` and
 * [policyVersion] are stamped by the moment the owner ticks the box, and
 * [NodeService] refuses to build a frame at all without one. The schema makes
 * `granted: true` the only accepted value, so there is no path by which shaking
 * data leaves a device whose owner has not agreed — and un-ticking the box
 * stops uploads immediately, without waiting for the frames already in the
 * queue to age out.
 */
data class Consent(
    val grantedAtUtc: String,
    val policyVersion: Int = 1,
    val scope: String = "sensing",
) {
    fun toMap(): Map<String, Any?> = mapOf(
        "granted" to true,
        "scope" to scope,
        "granted_at_utc" to grantedAtUtc,
        "policy_version" to policyVersion.toLong(),
    )
}

/** The node's own clock state. `none` is a valid, honest answer. */
data class ClockState(
    val source: String = "none",
    val synced: Boolean = false,
    /** The node's best guess, ms. Diagnostic — the NET measures the truth. */
    val offsetEstimateMs: Long = 0,
    /** Seconds since boot. Monotonic, and the one clock a phone gets right. */
    val uptimeS: Long = 0,
)

/** The node's self-report. Travels inside the frame on purpose. */
data class Health(
    val batteryPct: Double? = null,
    val charging: Boolean? = null,
    val storageFreeMb: Double? = null,
    val bufferedObservations: Int? = null,
    val lastUploadUtc: String? = null,
)

/** One decimated second, in the shape the schema wants. */
data class FrameObservation(
    val tUtc: String,
    val peakG: Double,
    val samples: Int,
    val pgaG: Double? = null,
    val snr: Double? = null,
    val sensor: String = "linear_acceleration",
)

/**
 * One node detection — the node's OWN verdict about its own data.
 *
 * [magnitudeValue] is a single-station Wu & Kanamori estimate, so it rides the
 * frame stamped `uncalibrated: true` with a `model` provenance stamp naming
 * the method and version. `calibrated: false` is **stated, not omitted**:
 * only the registry may flip it, and only by a human edit.
 */
data class FrameDetection(
    val detectionId: String,
    val originTimeUtc: String,
    val classification: String,
    val pSnr: Double? = null,
    val tauCS: Double? = null,
    val magnitudeValue: Double? = null,
    val magnitudeAgeMs: Long = 0,
    val method: String = "onsite-eew-single-station",
)

/**
 * The frame builder — `schemas/node-frame.schema.json` v1, exactly.
 *
 * Pure: every input is an argument, so the frame can be built with no network,
 * no device and no clock, and pinned to `node/fixtures/daemon-frame.json` on
 * the JVM. The schema's `additionalProperties: false` is load-bearing on the
 * NET side — a stray key here is a refused frame there — so this builder's
 * shape IS the contract's shape, and the one thing this class must never do is
 * add a field the NET does not know.
 *
 * Kotlin twin of `node/daemon.py`'s `build_frame` / `detection_to_frame`.
 */
object NodeFrame {

    /** The method a single-station magnitude came from, named and versioned. */
    const val MODEL_REF = "wu-kanamori-single-station@1"

    /** Node-local id, stable across retries so the store's dedup sees a
     *  republication rather than a second event. */
    fun detectionId(nodeId: String, eventMs: Long): String = "$nodeId-$eventMs"

    /** One POST body. */
    fun build(
        identity: NodeIdentity,
        consent: Consent,
        clock: ClockState,
        windowStartS: Double,
        windowEndS: Double,
        observations: List<FrameObservation>,
        detections: List<FrameDetection> = emptyList(),
        health: Health = Health(),
        sentAtS: Double,
        delivery: String = "live",
        frameId: String? = null,
    ): Map<String, Any?> {
        require(observations.isNotEmpty()) { "a frame with no observations is not a measurement" }
        val nodeId = identity.nodeId

        val site = mutableMapOf<String, Any?>(
            "latitude" to identity.latitude,
            "longitude" to identity.longitude,
            "placement" to identity.placement,
        )
        identity.elevationM?.let { site["elevation_m"] = it }
        identity.label?.let { site["label"] = it }

        return linkedMapOf(
            "schema_version" to 1L,
            "frame_id" to (frameId ?: UUID.randomUUID().toString()),
            "sent_at_utc" to Calibration.isoUtc(sentAtS),
            "node" to linkedMapOf<String, Any?>(
                "node_id" to nodeId,
                "software" to linkedMapOf<String, Any?>(
                    "name" to identity.softwareName,
                    "version" to identity.softwareVersion,
                ),
                "hardware" to linkedMapOf<String, Any?>(
                    "model" to identity.model,
                    "sensors" to identity.sensors,
                ),
                "site" to site,
                "consent" to consent.toMap(),
            ),
            "clock" to linkedMapOf<String, Any?>(
                "source" to clock.source,
                "synced" to clock.synced,
                "offset_estimate_ms" to clock.offsetEstimateMs,
                "uptime_s" to clock.uptimeS,
            ),
            "delivery" to delivery,
            "window" to linkedMapOf<String, Any?>(
                "start_utc" to Calibration.isoUtc(windowStartS),
                "end_utc" to Calibration.isoUtc(windowEndS),
            ),
            "observations" to observations.map { observation(it, nodeId) },
            "detections" to detections.map { detection(it, nodeId) },
            "health" to healthMap(health),
        )
    }

    private fun observation(o: FrameObservation, nodeId: String): Map<String, Any?> {
        val out = linkedMapOf<String, Any?>(
            "t_utc" to o.tUtc,
            "peak_g" to o.peakG,
            "samples" to o.samples.toLong(),
            "sensor" to o.sensor,
            // An instrument reported this. There is no path through this
            // builder that yields an unstamped number.
            "provenance" to linkedMapOf<String, Any?>(
                "kind" to "measured",
                "source_ref" to nodeId,
            ),
        )
        o.pgaG?.let { out["pga_g"] = it }
        o.snr?.let { out["snr"] = it }
        return out
    }

    private fun detection(d: FrameDetection, nodeId: String): Map<String, Any?> {
        val out = linkedMapOf<String, Any?>(
            "detection_id" to d.detectionId,
            "origin_time_utc" to d.originTimeUtc,
            "method" to d.method,
            "classification" to d.classification,
            "provenance" to linkedMapOf<String, Any?>(
                "kind" to "measured",
                "source_ref" to nodeId,
            ),
        )
        d.pSnr?.let { out["p_snr"] = it }
        d.tauCS?.let { out["tau_c_s"] = it }
        d.magnitudeValue?.let { value ->
            out["magnitude"] = linkedMapOf<String, Any?>(
                "value" to value,
                // Unconditional. A single-station estimate is exactly the number
                // that must never dress up as a measurement.
                "uncalibrated" to true,
                "provenance" to linkedMapOf<String, Any?>(
                    "kind" to "model",
                    "model_ref" to MODEL_REF,
                    "calibrated" to false,
                    "age_ms" to d.magnitudeAgeMs,
                ),
            )
        }
        return out
    }

    private fun healthMap(h: Health): Map<String, Any?> {
        val out = linkedMapOf<String, Any?>()
        h.batteryPct?.let { out["battery_pct"] = it }
        h.charging?.let { out["charging"] = it }
        h.storageFreeMb?.let { out["storage_free_mb"] = it }
        h.bufferedObservations?.let { out["buffered_observations"] = it.toLong() }
        h.lastUploadUtc?.let { out["last_upload_utc"] = it }
        return out
    }

    /**
     * `live` or `backfill` — decided by the NODE, on its own clock, by
     * arithmetic.
     *
     * [LIVE_WINDOW_S] is the NET's own skew bound: a window that ended further
     * from *now* than this is history, not current state, and sending it as
     * `live` is a claim about the present that the NET would refuse as
     * malformed rather than believe. A backfill is retained and tagged, and
     * contributes to neither coverage nor health — so an outage-aged frame
     * can never make a silent node look alive.
     */
    fun classifyDelivery(windowEndS: Double, nowS: Double): String =
        if (Math.abs(nowS - windowEndS) <= LIVE_WINDOW_S) "live" else "backfill"

    /**
     * The live/backfill boundary, in seconds.
     *
     * **It is also the ceiling on the post interval, and the two must not be
     * confused.** A frame's `sent_at_utc` can lag its `window.end_utc` by the
     * whole post interval plus the upload round-trip; cross the 120 s bound and
     * the NET reclassifies the frame as `backfill`, which stops it counting
     * toward liveness. So [MAX_POST_INTERVAL_S] sits strictly below it, with
     * room for the window that closes on the far side of the tick.
     */
    const val LIVE_WINDOW_S = 120.0

    /** 90 s: 120 − 30 s of headroom for the tick, the close and the round-trip. */
    const val MAX_POST_INTERVAL_S = 90.0

    /** Clamp an adaptive interval into the window the skew bound leaves us. */
    fun clampPostInterval(seconds: Double): Double =
        seconds.coerceIn(POST_INTERVAL_FLOOR_S, MAX_POST_INTERVAL_S)

    /**
     * Below this there is no point posting: the transport's own cadence is one
     * frame per minute, and a faster node spends battery to be re-read by the
     * NET's rate limiter rather than to be believed.
     */
    const val POST_INTERVAL_FLOOR_S = 30.0
}