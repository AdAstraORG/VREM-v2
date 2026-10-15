package org.vrem.sensor.node

import android.content.Context
import android.content.SharedPreferences
import org.vrem.sensor.calibrate.Calibration

/**
 * The node's own settings, on the phone.
 *
 * **Consent lives here because it is a decision, not a default.** There is no
 * value of any other key that can turn uploading on: the only thing that grants
 * it is [setConsent] being called from the consent screen with the moment the
 * owner ticked the box, and the only thing that revokes it is the same screen
 * being ticked back off. `granted_at_utc` and the policy version are recorded
 * at that moment, not at first run, because they are the evidence of *when* the
 * owner agreed — and an evidence field that is filled in automatically is not
 * evidence.
 *
 * Everything else — the node id, where the phone says it is, the NET's URL — is
 * configuration a volunteer types once, and is validated rather than trusted.
 */
class NodeSettings(context: Context) {

    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences("vrem-node", Context.MODE_PRIVATE)

    // -- consent ------------------------------------------------------------

    /** The grant, or null. Null means the node does not run. */
    fun consent(): Consent? {
        if (!prefs.getBoolean(KEY_GRANTED, false)) return null
        val at = prefs.getString(KEY_GRANTED_AT, null) ?: return null
        return Consent(grantedAtUtc = at, policyVersion = prefs.getInt(KEY_POLICY, 1))
    }

    fun setConsent(c: Consent?) {
        prefs.edit().apply {
            if (c == null) {
                remove(KEY_GRANTED)
                remove(KEY_GRANTED_AT)
                remove(KEY_POLICY)
            } else {
                putBoolean(KEY_GRANTED, true)
                putString(KEY_GRANTED_AT, c.grantedAtUtc)
                putInt(KEY_POLICY, c.policyVersion)
            }
        }.apply()
    }

    /**
     * Record a grant made right now.
     *
     * The stamp is the moment of the tap. `policy_version` is 1 because that is
     * the policy this app implements; a future policy ships as a new constant
     * and an old grant does not silently inherit it.
     */
    fun grantNow(policyVersion: Int = 1) {
        setConsent(Consent(Calibration.isoUtc(System.currentTimeMillis() / 1000.0), policyVersion))
    }

    // -- identity -----------------------------------------------------------

    var nodeId: String
        get() = prefs.getString(KEY_NODE_ID, "") ?: ""
        set(v) = prefs.edit().putString(KEY_NODE_ID, v.trim().lowercase()).apply()

    var model: String
        get() = prefs.getString(KEY_MODEL, defaultModel()) ?: defaultModel()
        set(v) = prefs.edit().putString(KEY_MODEL, v.trim()).apply()

    var latitude: Double
        get() = java.lang.Double.parseDouble(prefs.getString(KEY_LAT, "") ?: "0.0")
        set(v) = prefs.edit().putString(KEY_LAT, v.toString()).apply()

    var longitude: Double
        get() = java.lang.Double.parseDouble(prefs.getString(KEY_LON, "") ?: "0.0")
        set(v) = prefs.edit().putString(KEY_LON, v.toString()).apply()

    var placement: String
        get() = prefs.getString(KEY_PLACEMENT, "unknown") ?: "unknown"
        set(v) = prefs.edit().putString(KEY_PLACEMENT, v).apply()

    var label: String?
        get() = prefs.getString(KEY_LABEL, null)
        set(v) = prefs.edit().putString(KEY_LABEL, v?.trim()?.ifEmpty { null }).apply()

    /**
     * Whether the node may run at all.
     *
     * A missing position is not a default of 0,0 — the Gulf of Guinea is not a
     * default. `latitude == 0 && longitude == 0` is the one coordinate pair that
     * is never a real Venezuelan node, so it doubles as "not set".
     */
    fun hasPosition(): Boolean =
        (latitude != 0.0 || longitude != 0.0) &&
            latitude in -90.0..90.0 && longitude in -180.0..180.0

    /** The node_id pattern the schema demands. Checked here, not trusted. */
    fun nodeIdValid(): Boolean = Regex("^[a-z0-9][a-z0-9-]{2,63}$").matches(nodeId)

    fun placementValid(): Boolean =
        placement in listOf("floor", "table", "shelf", "wall", "ground", "unknown")

    // -- the NET ------------------------------------------------------------

    var netUrl: String
        get() = prefs.getString(KEY_NET_URL, DEFAULT_NET_URL) ?: DEFAULT_NET_URL
        set(v) = prefs.edit().putString(KEY_NET_URL, v.trim().trimEnd('/')).apply()

    /** The bearer token, stored on the phone and never displayed again. */
    var token: String?
        get() = prefs.getString(KEY_TOKEN, null)
        set(v) = prefs.edit().putString(KEY_TOKEN, v?.trim()?.ifEmpty { null }).apply()

    /**
     * The post interval the volunteer asked for, in seconds.
     *
     * Stored raw and clamped on the way into [NodeRuntime], because the bound
     * is a property of the transport rather than of the setting: a value
     * written by an older build, or by a future one, still cannot cross it.
     */
    var postIntervalS: Double
        get() = java.lang.Double.parseDouble(
            prefs.getString(KEY_POST_INTERVAL, "60") ?: "60",
        )
        set(v) = prefs.edit().putString(KEY_POST_INTERVAL, v.toString()).apply()

    /** The `|accel|` the current calibration fitted, or null if never fitted. */
    var calibratedMean: Double?
        get() = prefs.getString(KEY_CAL_MEAN, null)?.toDoubleOrNull()
        set(v) = prefs.edit().apply {
            if (v == null) remove(KEY_CAL_MEAN) else putString(KEY_CAL_MEAN, v.toString())
        }.apply()

    /** The last calibration record, so the export screen has something to show
     *  after the app is restarted. */
    var calibrationRecordJson: String?
        get() = prefs.getString(KEY_CAL_RECORD, null)
        set(v) = prefs.edit().putString(KEY_CAL_RECORD, v).apply()

    fun identity(): NodeIdentity = NodeIdentity(
        nodeId = nodeId,
        model = model,
        latitude = latitude,
        longitude = longitude,
        placement = placement,
        label = label,
    )

    private fun defaultModel(): String = "${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}".trim()

    companion object {
        const val DEFAULT_NET_URL = "https://net.vrem.org"

        private const val KEY_GRANTED = "consent_granted"
        private const val KEY_GRANTED_AT = "consent_granted_at_utc"
        private const val KEY_POLICY = "consent_policy_version"
        private const val KEY_NODE_ID = "node_id"
        private const val KEY_MODEL = "model"
        private const val KEY_LAT = "latitude"
        private const val KEY_LON = "longitude"
        private const val KEY_PLACEMENT = "placement"
        private const val KEY_LABEL = "label"
        private const val KEY_NET_URL = "net_url"
        private const val KEY_TOKEN = "token"
        private const val KEY_POST_INTERVAL = "post_interval_s"
        private const val KEY_CAL_MEAN = "calibrated_mean"
        private const val KEY_CAL_RECORD = "calibration_record"
    }
}