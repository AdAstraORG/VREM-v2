package org.vrem.sensor.calibrate

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Port of `node/noise/detect.py`'s Biquad and Envelope — the exact filters the
 * calibration protocol and the detector share, so the band the calibration
 * measures is the band the detector uses. RBJ cookbook, transposed direct
 * form II. Do not "improve" the coefficients: the golden-vector tests pin this
 * port to the Python implementation bit-for-bit (within float tolerance), and
 * the measured thresholds (floor gate, gain stability) only mean anything
 * against these same filters.
 */
class Biquad(kind: String, f0: Double, fs: Double, q: Double = 0.7071) {
    private val b0: Double
    private val b1: Double
    private val b2: Double
    private val a1: Double
    private val a2: Double
    private var z1 = 0.0
    private var z2 = 0.0

    init {
        val w0 = 2.0 * PI * f0 / fs
        val cw = cos(w0)
        val sw = sin(w0)
        val alpha = sw / (2.0 * q)
        val c = when (kind) {
            "lowpass" -> doubleArrayOf(
                (1.0 - cw) / 2.0, 1.0 - cw, (1.0 - cw) / 2.0,
                1.0 + alpha, -2.0 * cw, 1.0 - alpha,
            )
            "highpass" -> doubleArrayOf(
                (1.0 + cw) / 2.0, -(1.0 + cw), (1.0 + cw) / 2.0,
                1.0 + alpha, -2.0 * cw, 1.0 - alpha,
            )
            else -> throw IllegalArgumentException("unknown kind $kind")
        }
        this.b0 = c[0] / c[3]
        this.b1 = c[1] / c[3]
        this.b2 = c[2] / c[3]
        this.a1 = c[4] / c[3]
        this.a2 = c[5] / c[3]
    }

    fun step(x: Double): Double {
        val y = b0 * x + z1
        z1 = b1 * x - a1 * y + z2
        z2 = b2 * x - a2 * y
        return y
    }

    fun reset() {
        z1 = 0.0
        z2 = 0.0
    }
}

/** Rectify, then one-pole low-pass. The "energy" the stillness gate runs on. */
class Envelope(tauS: Double, fs: Double) {
    private val a = exp(-1.0 / maxOf(tauS * fs, 1e-9))
    private var y = 0.0

    fun step(x: Double): Double {
        y = (1.0 - a) * abs(x) + a * y
        return y
    }

    fun reset() {
        y = 0.0
    }
}
