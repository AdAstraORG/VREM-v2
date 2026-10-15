package org.vrem.sensor.node

/**
 * The one place a D6 reason code is named in Spanish.
 *
 * **Why this file exists.** Two screens disclose the reasons: the verdict a
 * volunteer reads first (`CalibrationActivity`) and the export they carry to
 * the registry (`CalibrationExporter`). Before this object they each rendered
 * reasons their own way, and they disagreed about which reasons exist: the
 * verdict screen listed refusals only, so on a refused record that also carried
 * a `drift-span-too-short` caveat the caveat silently vanished — and its
 * fallback branch told the volunteer "la ganancia valió para cada actitud
 * probada" on a record whose own caveat says otherwise.
 *
 * Two maps would relocate that drift rather than remove it. Both surfaces read
 * these labels, so a code cannot be named on one screen and unnamed on the
 * other.
 *
 * **The screen renders codes and these labels; it never renders producer
 * prose.** Measured: refusals arrive in English and caveats in Spanish, so the
 * old block showed English inside an otherwise Spanish screen, and prose is
 * pinned by nothing — the codes are the stable contract between the reference,
 * the generator, the docstring and the running `Calibrator`. The record itself
 * still carries both languages verbatim for whoever pastes it into
 * `config/nodes.json`; this is the SCREEN's map.
 *
 * **A code with no label is an ERROR, never a silent fallback.** A reason that
 * disappears from the screen because nobody wrote its name down is D6's
 * false-confidence failure wearing a different hat.
 */
object ReasonLabels {

    private val ES: Map<String, String> = mapOf(
        "no-rest-window" to
            "el teléfono nunca estuvo quieto: no hay ventana de reposo, así que no hay ganancia que decir",
        "gain-implausible" to
            "la ganancia deducida no es plausible: no se puede afirmar una escala",
        "gain-unstable" to
            "la ganancia cambió entre ventanas de reposo: no es un error de escala, es otra cosa",
        "single-attitude" to
            "solo se midió una actitud: la ganancia vale únicamente para esa orientación",
        "fixed-bias-signature" to
            "la ganancia difiere entre actitudes: es un sesgo fijo del dispositivo, no una escala",
        "gyro-indeterminate" to
            "el giróscopo no se calló ni gritó: no se ofrece conclusión sobre el giróscopo",
        "drift-span-too-short" to
            "no se midió una deriva por día: la sesión fue demasiado corta para ponerla por día",
    )

    /** Every code the protocol can emit. The coverage test compares against
     *  this, and the test spells the list out separately on purpose. */
    val CODES: Set<String> get() = ES.keys

    /** The Spanish label for [code], or a loud failure naming it. */
    fun labelEs(code: String): String = ES[code]
        ?: throw IllegalArgumentException(
            "sin etiqueta en español para el código de razón '$code'. Las etiquetas son " +
                "la única prosa que las pantallas renderizan: una razón sin nombre " +
                "desaparecería en silencio, que es exactamente la falsa confianza de D6.",
        )

    /** The stable code of a `"code: prose"` record entry. */
    fun codeOf(entry: String): String = entry.substringBefore(":").trim()

    /** `"· code — etiqueta"`, the one line format both screens use. */
    fun bulletEs(code: String): String = "· $code — ${labelEs(code)}"

    /**
     * The disclosure bullets for a run, in the one order both screens use.
     *
     * Both surfaces render through THIS, which is what makes them agree:
     * `CalibrationActivity`'s verdict cannot be unit-tested (it is an Activity
     * with a 100 ms tick), so rather than leave that surface unpinned I made it
     * call a function that IS tested. A regression in the verdict screen would
     * have to be a regression here, where the tests are.
     *
     * Refusals first, then caveats -- D6's two lists, never one of them.
     */
    fun bullets(refusalCodes: List<String>, caveatCodes: List<String>): List<String> =
        (refusalCodes + caveatCodes).map { bulletEs(it) }

    /** Record entries (`"code: prose"`, as `toRecord()` writes them). */
    fun bulletsFromRecord(reasons: List<*>?): List<String> =
        bullets(reasons.orEmpty().map { codeOf(it.toString()) }, emptyList())
}
