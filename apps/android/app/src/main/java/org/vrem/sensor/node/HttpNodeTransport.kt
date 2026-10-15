package org.vrem.sensor.node

import java.io.BufferedReader
import java.net.HttpURLConnection
import java.net.URL

/**
 * The one POST, over `HttpURLConnection`.
 *
 * **No new runtime dependency.** `java.net` is in the Android platform, so the
 * node needs nothing installed on a volunteer's phone — the same rule D4 sets
 * for the Python daemon, and the reason this is 60 lines instead of a library
 * call. The existing `Java-WebSocket` dependency stays what it was: the
 * `node ↔ local-dashboard` protocol, which is a different direction and still
 * LAN-only.
 *
 * `docs/node-transport.md` §1 chose POST over a socket for reasons that are all
 * visible here: idempotency via `frame_id`, a buffer-and-reconnect story with
 * no state machine on the wire, and TLS that works on every network in
 * Venezuela.
 *
 * **A failure here is data, not silence.** No answer at all is returned as
 * `status: null`, which the runtime treats as "keep the frame and try later" —
 * a phone in a tunnel, not an error to swallow and not a reason to drop a
 * volunteer's data.
 */
class HttpNodeTransport(
    private val netUrl: String,
    private val token: String?,
    private val timeoutS: Int = 15,
) : NodeTransport {

    override fun post(frame: Map<String, Any?>): PostResult {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(netUrl.trimEnd('/') + "/ingest/node").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = timeoutS * 1000
                readTimeout = timeoutS * 1000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                token?.let { setRequestProperty("Authorization", "Bearer $it") }
            }
            val body = Json.encode(frame).toByteArray(Charsets.UTF_8)
            conn.setFixedLengthStreamingMode(body.size)
            conn.outputStream.use { it.write(body) }

            val status = conn.responseCode
            val text = readBody(conn, status)
            val parsed = runCatching { Json.decodeObject(text) }.getOrNull()
            PostResult(
                status = status,
                reason = parsed?.get("reason")?.toString(),
                retryAfterS = (parsed?.get("retry_after_s") as? Number)?.toDouble(),
                receivedAtUtc = parsed?.get("received_at_utc")?.toString(),
            )
        } catch (e: Exception) {
            // No answer at all. The frame stays queued and goes out again with
            // the SAME frame_id, which is what makes retrying forever safe.
            PostResult(null, reason = "network", retryAfterS = null, receivedAtUtc = null)
        } finally {
            conn?.disconnect()
        }
    }

    private fun readBody(conn: HttpURLConnection, status: Int): String {
        val stream = if (status in 200..299) conn.inputStream else conn.errorStream
        return stream?.bufferedReader()?.use(BufferedReader::readText).orEmpty()
    }
}