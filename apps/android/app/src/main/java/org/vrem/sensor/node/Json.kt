package org.vrem.sensor.node

/**
 * A minimal, deterministic JSON reader/writer.
 *
 * **Why this and not `org.json`.** Two reasons, both about the tests rather
 * than the phone. First, `android.jar` stubs `org.json` out for JVM unit
 * tests, so a codec built on it cannot be exercised off-device — and the
 * frame builder is precisely the thing that must be exercised off-device,
 * because `node/fixtures/daemon-frame.json` is pinned on both sides of the
 * wire. Second, the WAL needs bytes it can rewrite without reordering keys:
 * two runs of the same daemon must produce the same file, or a diff of the
 * queue means nothing. Sorting keys makes that true by construction.
 *
 * Numbers decode as [Long] when the token is integral and [Double] otherwise,
 * so `schema_version` stays an integer and `peak_g` stays a float without the
 * caller guessing. Encoding writes `Double` in shortest round-trip form and
 * gives an integral double a `.0` so it cannot be mistaken for an integer.
 *
 * Stdlib only (D4's rule, carried across from the Python daemon).
 */
object Json {

    // -- writing -----------------------------------------------------------

    /** Compact, key-sorted. The WAL line and the POST body. */
    fun encode(value: Any?): String = StringBuilder().also { write(it, value, null, 0) }.toString()

    /** Two-space indent, key-sorted — the shape `node/fixtures/daemon-frame.json` is written in. */
    fun encodePretty(value: Any?): String = StringBuilder().also { write(it, value, "  ", 0) }.toString()

    private fun write(sb: StringBuilder, value: Any?, indent: String?, depth: Int) {
        when (value) {
            null -> sb.append("null")
            is Boolean -> sb.append(if (value) "true" else "false")
            is String -> quote(sb, value)
            is Int, is Long -> sb.append(value.toString())
            is Double -> sb.append(number(value))
            is Float -> sb.append(number(value.toDouble()))
            is Map<*, *> -> {
                val keys = value.keys.map { it.toString() }.sorted()
                if (keys.isEmpty()) { sb.append("{}"); return }
                sb.append('{')
                keys.forEachIndexed { i, k ->
                    if (i > 0) sb.append(',')
                    newline(sb, indent, depth + 1)
                    quote(sb, k)
                    sb.append(':')
                    if (indent != null) sb.append(' ')
                    write(sb, value[k], indent, depth + 1)
                }
                newline(sb, indent, depth)
                sb.append('}')
            }
            is Iterable<*> -> {
                val items = value.toList()
                if (items.isEmpty()) { sb.append("[]"); return }
                sb.append('[')
                items.forEachIndexed { i, v ->
                    if (i > 0) sb.append(',')
                    newline(sb, indent, depth + 1)
                    write(sb, v, indent, depth + 1)
                }
                newline(sb, indent, depth)
                sb.append(']')
            }
            is DoubleArray -> write(sb, value.toList(), indent, depth)
            else -> throw IllegalArgumentException("Json cannot encode ${value.javaClass.name}")
        }
    }

    private fun newline(sb: StringBuilder, indent: String?, depth: Int) {
        if (indent == null) return
        sb.append('\n')
        repeat(depth) { sb.append(indent) }
    }

    private fun number(d: Double): String {
        require(!d.isNaN() && !d.isInfinite()) { "JSON has no literal for $d" }
        // An integral double must still LOOK like a float on the wire, so a
        // schema's `type: integer` is never satisfied by accident.
        if (d == Math.floor(d) && Math.abs(d) < 1e15) return "${d.toLong()}.0"
        return d.toString()
    }

    private fun quote(sb: StringBuilder, s: String) {
        sb.append('"')
        for (c in s) {
            when (c) {
                '"' -> sb.append("\\\"")
                '\\' -> sb.append("\\\\")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                else -> if (c < ' ') sb.append("\\u%04x".format(c.code)) else sb.append(c)
            }
        }
        sb.append('"')
    }

    // -- reading -----------------------------------------------------------

    /** Parse one JSON document. Throws [IllegalArgumentException] on malformed input. */
    fun decode(text: String): Any? {
        val p = Parser(text)
        p.skipWs()
        val v = p.value()
        p.skipWs()
        if (!p.atEnd()) throw IllegalArgumentException("trailing text at ${p.pos}")
        return v
    }

    /** [decode] as an object, or a failure the caller can state. */
    @Suppress("UNCHECKED_CAST")
    fun decodeObject(text: String): Map<String, Any?> =
        decode(text) as? Map<String, Any?> ?: throw IllegalArgumentException("not a JSON object")

    private class Parser(private val s: String) {
        var pos = 0

        fun atEnd() = pos >= s.length

        fun skipWs() {
            while (pos < s.length && s[pos].isWhitespace()) pos++
        }

        fun value(): Any? {
            skipWs()
            if (atEnd()) fail("unexpected end of input")
            return when (val c = s[pos]) {
                '{' -> obj()
                '[' -> arr()
                '"' -> str()
                't' -> lit("true", true)
                'f' -> lit("false", false)
                'n' -> lit("null", null)
                else -> if (c == '-' || c in '0'..'9') num() else fail("unexpected '$c'")
            }
        }

        private fun lit(word: String, v: Any?): Any? {
            if (!s.startsWith(word, pos)) fail("expected $word")
            pos += word.length
            return v
        }

        private fun obj(): Map<String, Any?> {
            val out = LinkedHashMap<String, Any?>()
            pos++                       // '{'
            skipWs()
            if (!atEnd() && s[pos] == '}') { pos++; return out }
            while (true) {
                skipWs()
                if (atEnd() || s[pos] != '"') fail("expected a key")
                val k = str()
                skipWs()
                if (atEnd() || s[pos] != ':') fail("expected ':'")
                pos++
                out[k] = value()
                skipWs()
                if (atEnd()) fail("unterminated object")
                when (s[pos]) {
                    ',' -> pos++
                    '}' -> { pos++; return out }
                    else -> fail("expected ',' or '}'")
                }
            }
        }

        private fun arr(): List<Any?> {
            val out = ArrayList<Any?>()
            pos++                       // '['
            skipWs()
            if (!atEnd() && s[pos] == ']') { pos++; return out }
            while (true) {
                out.add(value())
                skipWs()
                if (atEnd()) fail("unterminated array")
                when (s[pos]) {
                    ',' -> pos++
                    ']' -> { pos++; return out }
                    else -> fail("expected ',' or ']'")
                }
            }
        }

        private fun str(): String {
            pos++                       // opening quote
            val sb = StringBuilder()
            while (true) {
                if (atEnd()) fail("unterminated string")
                when (val c = s[pos++]) {
                    '"' -> return sb.toString()
                    '\\' -> {
                        if (atEnd()) fail("unterminated escape")
                        when (val e = s[pos++]) {
                            '"' -> sb.append('"')
                            '\\' -> sb.append('\\')
                            '/' -> sb.append('/')
                            'b' -> sb.append('\b')
                            'f' -> sb.append('\u000C')
                            'n' -> sb.append('\n')
                            'r' -> sb.append('\r')
                            't' -> sb.append('\t')
                            'u' -> {
                                if (pos + 4 > s.length) fail("short \\u escape")
                                sb.append(s.substring(pos, pos + 4).toInt(16).toChar())
                                pos += 4
                            }
                            else -> fail("bad escape \\$e")
                        }
                    }
                    else -> sb.append(c)
                }
            }
        }

        private fun num(): Any {
            val start = pos
            if (!atEnd() && s[pos] == '-') pos++
            while (!atEnd() && s[pos] in '0'..'9') pos++
            var integral = true
            if (!atEnd() && s[pos] == '.') {
                integral = false
                pos++
                while (!atEnd() && s[pos] in '0'..'9') pos++
            }
            if (!atEnd() && (s[pos] == 'e' || s[pos] == 'E')) {
                integral = false
                pos++
                if (!atEnd() && (s[pos] == '+' || s[pos] == '-')) pos++
                while (!atEnd() && s[pos] in '0'..'9') pos++
            }
            val text = s.substring(start, pos)
            if (text.isEmpty() || text == "-") fail("bad number")
            return if (integral) text.toLong() else text.toDouble()
        }

        private fun fail(why: String): Nothing =
            throw IllegalArgumentException("JSON: $why at offset $pos")
    }
}