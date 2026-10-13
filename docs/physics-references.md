# Physics references — the model, checked against the primary literature

**Verified 2026-10-13** against the published sources, one claim at a time.
This is D3's "state the method behind every number" pillar applied to our own
physics: every constant in `physics/shaking.ts`, `physics/countdown.ts` and
the τc picker is traced to where it was published, with the verdict and the
caveats stated. Verified ≠ calibrated: these checks say we implemented the
published relations faithfully, **not** that the relations fit Venezuela
(they do not yet — see [`ground-motion.md`](./ground-motion.md) and the
`calibrated: false` stamps D5 put on every model output).

---

## The verdict table

| # | Claim in code | Source | Verdict |
|---|---|---|---|
| 1 | `PGA(gal) = 1.657 · e^(1.533·M_L) · r^(−1.607)` | Taiwan EEW operational relation — appears verbatim in *Earthquake early warning technology progress in Taiwan* (Wu / Hsiao et al.), the VSN-method chain | ✅ **verified verbatim** — see attribution note below |
| 2 | `I = 2·log10(PGA) + 0.7` (PGA in gal) | Classic Japanese empirical intensity–PGA relation (Kawasumi-lineage; used across the Japanese EEW literature) | ✅ verified — with a stated nuance (below) |
| 3 | PGV branch above I 4.5, `I = 2.68 + 1.72·log10(PGV)` (PGV cm/s) | **Midorikawa et al. (1999)**; cited as the operational conversion in J-SHIP / J-RISQ documentation | ✅ verified |
| 4 | `log10 PGV600 = 0.58·Mw + 0.0038·D − 1.29 − log10(X + 0.0028·10^(0.5·Mw)) − 0.002·X` | **Si & Midorikawa (1999)** in its JMA-EEW operational form — exactly as presented in the Kyoto DPRI EEW materials | ✅ verified (the `−1.29` constant is the operational JMA form, not a typo) |
| 5 | `PGV = PGV600 × 1.31` site correction | JMA-EEW chain applies site amplification on top of PGV600 before intensity | ⚠️ **in family, primary not pinned** — the chain is confirmed; the exact factor (1.31) should be traced to its technical note (Kunugi-type references) when someone has the source at hand |
| 6 | Fault length `L = 10^(0.5·M − 1.85)`; half-length subtracted from hypocentral distance | **Utsu (1977)**, the classic Japanese scaling — cited verbatim in Tajima et al. (2018, PEPS) | ✅ verified |
| 7 | τc picker: `M = 3.09·log10(τc) + 5.3` | **Wu & Kanamori (2008, GRL)** — the Taiwan onsite-EEW regression (the Southern-California variant is 3.24/5.3) | ✅ verified |
| 8 | `countdown.ts`: iasp91 travel-time interpolation | The iasp91 reference model (Kennett & Engdahl 1991); the table itself is byte-identical between the legacy estate and TREM-Lite | ✅ verified (1-D average model; local structure shifts arrivals by seconds — already stated in `ground-motion.md`) |
| 9 | `mmi.ts`: shindo bands → MMI | **No exact conversion exists** — one is instrumental, the other an ordinal damage scale. The table is monotonic and aligned on descriptive bands, by design, and says so in its own header | ✅ by design; the honest limitation is already documented |

## The two nuances worth writing down

### Attribution (fixed in `shaking.ts` this commit)

The old header attributed the PGA relation to "Wu et al. as implemented by JMA
1999, Si・Midorikawa" — that conflates two lineages. The e-form PGA relation is
the **Taiwan EEW operational relation** (Wu-group lineage, used by the VSN
method). Si & Midorikawa (1999) belongs to the **PGV branch** — which is
exactly where the code uses it. The comment now names each part's lineage.

### `+0.7` is the empirical constant; JMA's official 1996 constant is `+0.94`

JMA's current instrumental intensity is computed from a band-pass-filtered,
vector-composited acceleration: `I = 2·log10(a) + 0.94`. Our input is an
**unfiltered, modelled PGA**, not an instrument trace, so the older empirical
form (`+0.7`) is the coherent companion — it is the form the Taiwan chain and
the Japanese EEW literature pair with modelled PGA. If VREM ever computes
intensity from a real filtered instrument trace, the 0.94/filtered path is the
one to switch to. Until then: verified, with the distinction stated.

### The `1.31` site factor

It only affects the PGV branch (shindo ≥ 4.5 → roughly MMI ≥ VIII in our
table), and its uncertainty is worth quantifying: intensity shifts by
`1.72·log10(1.31) ≈ 0.21` bands if the factor is wrong by itself. Flagged
above; closing it is a half-day of library work against the JMA technical
note, not a blocker for anything Phase 2 does.

---

## Sources

- *Earthquake early warning technology progress in Taiwan* — the PGA e-form:
  <https://www.academia.edu/25898981/Earthquake_early_warning_technology_progress_in_Taiwan>
- Wu, Shin & Chang (2001, BSSA 91(5):1218) — the companion log-form (for the
  record; **not** the form we implement):
  <https://pubs.geoscienceworld.org/ssa/bssa/article-abstract/91/5/1218/102921/Near-Real-Time-Mapping-of-Peak-Ground-Acceleration>
- Kyoto DPRI EEW materials — the JMA-EEW operational Si-Midorikawa form with
  the `−1.29` constant:
  <http://www.eqh.dpri.kyoto-u.ac.jp/src/eew/slides/P15.pdf>
- Midorikawa et al. (1999) `I = 2.68 + 1.72·log10 PGV` as used by J-SHIP/J-RISQ:
  <https://www.j-map.bosai.go.jp/j-map/result/tn_245/html/html/5-1.html>
- JMA instrumental intensity, official `+0.94` computation (the 0.7/0.94 nuance):
  <https://www.jma.go.jp/jma/kishou/know/jishin/kyoshin/kaisetsu/calc_sindo.html>
- Tajima et al. (2018, PEPS) citing Utsu (1977) `log L = 0.5M − 1.85`:
  <https://link.springer.com/article/10.1186/s40645-018-0221-6>
- Wu & Kanamori (2008, GRL) τc–ML regression (via the Berkeley EEW list and the
  onsite-EEW trigger-criterion literature):
  <https://seismo.berkeley.edu/research/eew_pubs.html>

## Bottom line

**Every constant traces to a published relation, and the two known divergences
from the most official forms (0.7 vs 0.94; the 1.31 factor's primary source)
are stated here rather than discovered later.** The implementation is a
faithful assembly of the operational forms used by the Taiwan and JMA EEW
systems — which is what this project should have copied, and did.
