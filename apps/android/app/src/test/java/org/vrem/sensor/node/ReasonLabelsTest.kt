package org.vrem.sensor.node

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The labels both screens read, and the guarantee that they are the same ones.
 *
 * `CalibrationActivity`'s verdict and `CalibrationExporter`'s summary are two
 * surfaces a volunteer sees. They disagreed: each had its own reason rendering,
 * and the verdict screen listed refusals only while also telling a caveated
 * record it had "no objections". Two maps would relocate that drift. These
 * tests hold the shared source to the contract instead.
 */
class ReasonLabelsTest {

    private val allSevenCodes = listOf(
        "no-rest-window", "gain-implausible", "gain-unstable", "single-attitude",
        "fixed-bias-signature", "gyro-indeterminate", "drift-span-too-short",
    )

    @Test
    fun `every reason code has a Spanish label, and there are no others`() {
        assertEquals(
            "an eighth entry is a code nobody renders; a missing one is a reason " +
                "nobody can name, and it throws at the screen",
            allSevenCodes.toSet(),
            ReasonLabels.CODES,
        )
    }

    @Test
    fun `the code is read from the record's own code prefix`() {
        assertEquals(
            "single-attitude",
            ReasonLabels.codeOf("single-attitude: la independencia de orientación NO fue demostrada"),
        )
        assertEquals("no-rest-window", ReasonLabels.codeOf("no-rest-window"))
    }

    @Test
    fun `a record bullet is the code plus the label, never the prose`() {
        val line = ReasonLabels.bulletEs("single-attitude")
        assertTrue("the code is shown", line.contains("single-attitude"))
        assertTrue(
            "the label is shown",
            line.contains(ReasonLabels.labelEs("single-attitude")),
        )
    }

    @Test
    fun `record entries render without their prose`() {
        val out = ReasonLabels.bulletsFromRecord(
            listOf("gain-unstable: |accel| varied a 3.93% between windows")
        )
        assertEquals(1, out.size)
        assertTrue(out[0].contains("gain-unstable"))
        assertTrue("no producer prose", !out[0].contains("varied a 3.93%"))
    }

    @Test
    fun `a missing list is no bullets, not a crash`() {
        val none: List<String> = emptyList()
        assertEquals(none, ReasonLabels.bulletsFromRecord(null))
        assertEquals(none, ReasonLabels.bulletsFromRecord(emptyList<Any>()))
    }

    @Test
    fun `both reason lists are disclosed together, refusals then caveats`() {
        // THE composition `CalibrationActivity`'s verdict screen makes. That
        // screen cannot be unit-tested (an Activity, a 100 ms tick), so it is
        // pinned HERE instead: if it ever stops calling this, or starts passing
        // only one list, this is the assertion that has to change first.
        val out = ReasonLabels.bullets(
            listOf("gain-unstable", "fixed-bias-signature"),
            listOf("drift-span-too-short"),
        )
        assertEquals(3, out.size)
        for (code in listOf("gain-unstable", "fixed-bias-signature", "drift-span-too-short")) {
            assertTrue("caveat/refusal $code must be named", out.any { it.contains(code) })
        }
        assertTrue("refusals come first", out[0].contains("gain-unstable"))
        assertTrue("the caveat is last", out[2].contains("drift-span-too-short"))
    }

    @Test
    fun `an unnamed code throws instead of disappearing`() {
        // The failure this prevents: a reason that vanishes from the screen
        // because nobody wrote its label, leaving the disclosure section
        // claiming there is nothing to declare.
        try {
            ReasonLabels.labelEs("a-code-nobody-wrote-down")
            throw AssertionError("expected an unnamed code to fail loudly")
        } catch (e: IllegalArgumentException) {
            assertTrue(
                "the message must name the offending code",
                e.message!!.contains("a-code-nobody-wrote-down"),
            )
        }
    }
}
