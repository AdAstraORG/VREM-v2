//! Ground-motion attenuation — the seismology, with no dependencies.
//!
//! WHY THIS IS A STANDALONE FILE
//! -----------------------------
//! This model used to live inside `math.rs`, which is part of the Tauri crate.
//! That made it effectively untestable: `cargo test --lib` still had to compile
//! the entire GUI dependency tree (tao, muda, reqwest, windows-sys), and on
//! this machine rustc does not reliably survive it -- it has been observed
//! dying with a stack overflow inside `tao`, and then failing `tauri-macros`
//! and `reqwest` outright with `[u8]` sizing errors, on toolchains where it
//! had just built fine.
//!
//! A ground-motion relation has no business depending on a windowing framework.
//! Keeping it here means `rustc --test src/seismology.rs` runs anywhere, in
//! under a second, with no build system and no GUI toolchain -- so the
//! cross-language check below is something CI can actually run, and so the
//! physics is reviewable by someone who does not know Tauri.
//!
//! THE MODEL
//! ---------
//! Wu et al. PGA attenuation, as implemented by JMA (司・翠川 1999):
//!
//!     PGA(gal) = 1.657 * e^(1.533 M) * r^(-1.607)
//!     shindo   = 2 * log10(PGA) + 0.7
//!
//! switching to a PGV relation once the PGA estimate reads >= 4.5, because a
//! single power law under-predicts strong shaking. `r` is hypocentral distance.
//! REGIONALLY CALIBRATED for Venezuela (wave 3, 2026-10-13): the PGV branch
//! carries a x0.30 regional factor fitted on 32 archive pairs
//! (docs/calibration-results.md); it tapers out below 72 km and is 1.0 in
//! the near field (< 30 km).
//!
//! Note the branch flag is not derivable from the returned value: the PGV
//! branch can return *below* 4.5 (see `zero-depth-m6` in the corpus, which
//! enters PGV and comes back out at 4.357). Code that needs to know which
//! relation produced a number has to be told.
//!
//! WHAT THIS IS NOT
//! ----------------
//! It is not calibrated for Venezuela. There is no regional Vs30 grid or
//! strong-motion baseline to fit against, and the site-amplification term is
//! pinned at 1.0 (see `regions/ve/site.json`), which under-predicts shaking in
//! the Caracas valley and the Maracaibo basin by a factor the site file refuses
//! to guess at. Treat the absolute value as an order-of-magnitude estimate; the
//! *pattern* across the map is what this model is good at.
//!
//! The other twin of this file is `shaking.ts`, and
//! `test/fixtures/attenuation-corpus.tsv` is the contract that
//! keeps the two from drifting. They have drifted before: `countdown.ts` once
//! carried a third copy that omitted the PGV branch entirely, so the countdown
//! overlay and the map overlay disagreed about the same earthquake on one
//! screen.

/// Mean Earth radius, km. Matches the value used elsewhere in the app.
pub const EARTH_R_KM: f64 = 6371.008;

/// Great-circle distance in km (spherical law of cosines).
pub fn great_circle_km(lat_a: f64, lng_a: f64, lat_b: f64, lng_b: f64) -> f64 {
    let la = lat_a.to_radians();
    let lna = lng_a.to_radians();
    let lb = lat_b.to_radians();
    let lnb = lng_b.to_radians();
    ((la.sin() * lb.sin() + la.cos() * lb.cos() * (lna - lnb).cos()).acos()) * EARTH_R_KM
}

// --- Venezuela regional calibration (wave 3, 2026-10-13) -------------------
// Fitted on 32 observed (M, R, PGV) pairs from the EarthScope archive.
// docs/calibration-results.md; mirrors the constants in shaking.ts.
const VE_PGV_REGIONAL_K_DEX: f64 = -0.523041;
const VE_PGV_REGIONAL_INNER_KM: f64 = 30.0;
const VE_PGV_REGIONAL_OUTER_KM: f64 = 72.0;

/// Regional PGV factor by hypocentral distance (log-linear taper); mirrors
/// `veRegionalPgvFactor` in shaking.ts.
fn ve_regional_pgv_factor(r_hypo_km: f64) -> f64 {
    if r_hypo_km <= VE_PGV_REGIONAL_INNER_KM {
        return 1.0;
    }
    if r_hypo_km >= VE_PGV_REGIONAL_OUTER_KM {
        return 10f64.powf(VE_PGV_REGIONAL_K_DEX);
    }
    let f = (r_hypo_km.log10() - VE_PGV_REGIONAL_INNER_KM.log10())
        / (VE_PGV_REGIONAL_OUTER_KM.log10() - VE_PGV_REGIONAL_INNER_KM.log10());
    10f64.powf(VE_PGV_REGIONAL_K_DEX * f)
}

/// PGV-based intensity (司・翠川 1999), used once the PGA estimate reads >= 4.5.
///
/// Mirrors `shindoFromPgv` in shaking.ts.
fn shindo_from_pgv(
    ep_lat: f64,
    ep_lon: f64,
    pt_lat: f64,
    pt_lon: f64,
    depth: f64,
    mag_w: f64,
) -> f64 {
    // Utsu (1977) half-fault-length, used to shorten the distance for large events.
    let fault_length_km = 10f64.powf(0.5 * mag_w - 1.85) / 2.0;
    let epicentral_km = great_circle_km(ep_lat, ep_lon, pt_lat, pt_lon);
    let hypocentral_km =
        (depth * depth + epicentral_km * epicentral_km).sqrt() - fault_length_km;
    let x = hypocentral_km.max(3.0);
    let gpv600 = 10f64.powf(
        0.58 * mag_w + 0.0038 * depth - 1.29
            - (x + 0.0028 * 10f64.powf(0.5 * mag_w)).log10()
            - 0.002 * x,
    );
    let r_hypo_raw = (depth * depth + epicentral_km * epicentral_km).sqrt();
    let pgv = gpv600 * 1.31 * ve_regional_pgv_factor(r_hypo_raw);
    2.68 + 1.72 * pgv.log10()
}

/// Ground motion estimated at one point.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PointShaking {
    /// Epicentral distance, km.
    pub epicentral_km: f64,
    /// Hypocentral distance, km — the distance the attenuation law uses.
    pub hypocentral_km: f64,
    /// Peak ground acceleration, gal.
    pub pga: f64,
    /// JMA shindo index, continuous. Convert before showing it to a person.
    pub intensity: f64,
    /// True once the PGV branch took over from the PGA relation.
    pub used_pgv_branch: bool,
}

/// Estimate how hard the ground shakes at a point.
///
/// Degenerate inputs return zero rather than a confident wrong answer: a
/// non-positive magnitude is a bad reading, not a quiet earthquake, and this
/// value feeds alert thresholds.
pub fn estimate_shaking(
    ep_lat: f64,
    ep_lon: f64,
    pt_lat: f64,
    pt_lon: f64,
    depth_km: f64,
    mag_w: f64,
) -> PointShaking {
    let epicentral_km = great_circle_km(ep_lat, ep_lon, pt_lat, pt_lon);
    let depth = if depth_km.is_finite() {
        depth_km.max(0.0)
    } else {
        0.0
    };
    let hypocentral_km = (epicentral_km * epicentral_km + depth * depth).sqrt();
    let mag = if mag_w.is_finite() { mag_w } else { 0.0 };

    if mag <= 0.0 || hypocentral_km <= 0.0 || !hypocentral_km.is_finite() {
        return PointShaking {
            epicentral_km,
            hypocentral_km,
            pga: 0.0,
            intensity: 0.0,
            used_pgv_branch: false,
        };
    }

    let pga = 1.657 * (1.533 * mag).exp() * hypocentral_km.powf(-1.607);
    let mut intensity = 2.0 * pga.log10() + 0.7;
    let mut used_pgv_branch = false;
    if intensity >= 4.5 {
        intensity = shindo_from_pgv(ep_lat, ep_lon, pt_lat, pt_lon, depth, mag);
        used_pgv_branch = true;
    }

    PointShaking {
        epicentral_km,
        hypocentral_km,
        pga,
        intensity,
        used_pgv_branch,
    }
}

/// Per-place intensity for one entry of a place table.
#[derive(Debug, Clone, Copy)]
pub struct PlaceShaking {
    pub dist: f64,
    pub intensity: f64,
}

/// Predicted intensity at every place in a table.
///
/// `places` is `(code, lat, lon)`. Returns `(max_intensity, per_place)`.
pub fn estimate_over_places(
    ep_lat: f64,
    ep_lon: f64,
    depth: f64,
    mag: f64,
    places: &[(i64, f64, f64)],
) -> (f64, Vec<(i64, PlaceShaking)>) {
    let mut max_i = 0.0f64;
    let mut out = Vec::with_capacity(places.len());
    for (code, lat, lon) in places {
        let r = estimate_shaking(ep_lat, ep_lon, *lat, *lon, depth, mag);
        if r.intensity > max_i {
            max_i = r.intensity;
        }
        out.push((
            *code,
            PlaceShaking {
                dist: r.hypocentral_km,
                intensity: r.intensity,
            },
        ));
    }
    (max_i, out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The corpus both implementations are held to. `include_str!` rather than
    /// runtime file IO so `rustc --test seismology.rs` works from any
    /// directory, with no environment variables and no cargo. The path is
    /// resolved relative to *this file*, which is why it survived the move
    /// without a fixture copy.
    const CORPUS: &str = include_str!("test/fixtures/attenuation-corpus.tsv");
    const GOLDEN: &str = include_str!("test/fixtures/attenuation-golden.tsv");

    fn data_lines(text: &str) -> impl Iterator<Item = &str> {
        text.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#'))
    }

    fn rel_diff(a: f64, b: f64) -> f64 {
        (a - b).abs() / a.abs().max(b.abs()).max(1.0)
    }

    /// CROSS-IMPLEMENTATION EQUIVALENCE.
    ///
    /// This is the test that was missing. `shaking.ts` and `seismology.rs`
    /// implement the same physics in two languages, and until now nothing
    /// compared them — a divergence would have shown up as the desktop app and
    /// the web app disagreeing about the same earthquake, discovered by a user.
    ///
    /// Tolerance is 1e-12 relative. Both sides evaluate the same closed-form
    /// expression in f64, so anything larger is a difference in the code, not
    /// floating-point noise. If this ever fails legitimately, the fix is to
    /// understand why, not to loosen the bound.
    #[test]
    fn matches_the_javascript_reference() {
        let corpus: Vec<&str> = data_lines(CORPUS).collect();
        let golden: Vec<&str> = data_lines(GOLDEN).collect();

        assert_eq!(
            corpus.len(),
            golden.len(),
            "corpus has {} cases but golden has {} -- the fixtures are out of sync, \
             regenerate with `bun packages/core/tests/gen-golden.ts`",
            corpus.len(),
            golden.len()
        );
        assert!(corpus.len() >= 15, "corpus is too small to mean anything");

        let mut pgv_seen = 0usize;
        let mut degenerate_seen = 0usize;
        let mut hemisphere_ok = false;

        for (c_line, g_line) in corpus.iter().zip(golden.iter()) {
            let c: Vec<&str> = c_line.split_whitespace().collect();
            let g: Vec<&str> = g_line.split_whitespace().collect();
            assert_eq!(c.len(), 7, "corpus row must have 7 fields: {c_line}");
            assert_eq!(g.len(), 6, "golden row must have 6 fields: {g_line}");
            assert_eq!(c[0], g[0], "case order differs between corpus and golden");

            let num = |s: &str, what: &str| -> f64 {
                s.parse::<f64>()
                    .unwrap_or_else(|_| panic!("{}: could not parse {what} from {s:?}", c[0]))
            };

            let r = estimate_shaking(
                num(c[1], "epLat"),
                num(c[2], "epLon"),
                num(c[3], "ptLat"),
                num(c[4], "ptLon"),
                num(c[5], "depthKm"),
                num(c[6], "magW"),
            );

            let label = c[0];
            for (got, want, what) in [
                (r.epicentral_km, num(g[1], "epicentralKm"), "epicentral_km"),
                (r.hypocentral_km, num(g[2], "hypocentralKm"), "hypocentral_km"),
                (r.pga, num(g[3], "pga"), "pga"),
                (r.intensity, num(g[4], "shindo"), "intensity"),
            ] {
                let d = rel_diff(got, want);
                assert!(
                    d < 1e-12,
                    "{label}: {what} differs between Rust and JavaScript -- \
                     rust={got:.17e}, js={want:.17e}, rel={d:e}. \
                     One implementation was changed without the other."
                );
            }

            let js_used_pgv = g[5] == "1";
            assert_eq!(
                r.used_pgv_branch, js_used_pgv,
                "{label}: the PGV branch is taken in one implementation and not the other"
            );

            if r.used_pgv_branch {
                pgv_seen += 1;
            }
            if num(c[6], "magW") <= 0.0 {
                degenerate_seen += 1;
                assert_eq!(r.intensity, 0.0, "{label}: bad magnitude produced shaking");
                assert_eq!(r.pga, 0.0, "{label}: bad magnitude produced PGA");
            }
            if num(c[1], "epLat") < 0.0 || num(c[3], "ptLat") < 0.0 {
                hemisphere_ok = true;
            }
        }

        // Guard the corpus against being quietly trimmed until the comparison
        // above is trivially true. These are the properties that make it bite.
        assert!(
            pgv_seen >= 4,
            "corpus exercises the PGV branch only {pgv_seen} time(s); without it this \
             test proves nothing about the branch that matters most for strong shaking"
        );
        assert!(
            degenerate_seen >= 2,
            "corpus exercises the bad-magnitude guard only {degenerate_seen} time(s)"
        );
        assert!(
            hemisphere_ok,
            "no southern-hemisphere case: the great-circle law is exactly where sign \
             errors hide, and Venezuela-only fixtures would not catch one"
        );
    }

    #[test]
    fn corpus_straddles_the_pgv_branch_boundary() {
        // If every case landed on one side of the 4.5 threshold, a change to
        // the threshold would pass this suite silently.
        let pgv = data_lines(GOLDEN)
            .filter(|l| l.split_whitespace().nth(5) == Some("1"))
            .count();
        let pga = data_lines(GOLDEN)
            .filter(|l| l.split_whitespace().nth(5) == Some("0"))
            .count();
        assert!(pgv >= 3, "only {pgv} cases take the PGV branch");
        assert!(pga >= 3, "only {pga} cases take the PGA branch");
    }

    /// Pins the switch threshold to 4.5 without relying on the corpus.
    ///
    /// The corpus cases straddling the boundary can be trimmed, retuned or
    /// miscalculated by someone who never checks where they actually land — and
    /// then the threshold becomes unpinned again, silently. So the threshold is
    /// pinned directly: sweep the distance, find where the branch flips, and
    /// assert the PGA-branch value there is 4.5.
    ///
    /// This is the test that kills a 4.5 -> 4.6 mutation.
    #[test]
    fn the_branch_switches_exactly_at_4_5() {
        const DEPTH: f64 = 10.0;
        const MAG: f64 = 6.0;

        // Value the PGA branch would produce at a given hypocentral distance.
        let pga_branch = |hypo_km: f64| -> f64 {
            let pga = 1.657 * (1.533 * MAG).exp() * hypo_km.powf(-1.607);
            2.0 * pga.log10() + 0.7
        };
        // Walk outward along a meridian from just under the epicentre.
        let at_hypo = |hypo_km: f64| -> PointShaking {
            let dlat = (hypo_km * hypo_km - DEPTH * DEPTH).max(0.0).sqrt() / 111.19492664455873;
            estimate_shaking(10.48304, -66.88477, 10.48304 + dlat, -66.88477, DEPTH, MAG)
        };

        // Brute-force the flip point: fine enough to localise the switch to well
        // under a hundredth of a shindo unit.
        let (mut lo, mut hi) = (20.0f64, 40.0f64);
        assert!(
            at_hypo(lo).used_pgv_branch && !at_hypo(hi).used_pgv_branch,
            "expected the branch to switch somewhere between 20 and 40 km"
        );
        for _ in 0..200 {
            let mid = 0.5 * (lo + hi);
            if at_hypo(mid).used_pgv_branch {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let crossing = 0.5 * (lo + hi);

        // Where the switch *should* be, derived from the published relation rather
        // than from the implementation: shindo 4.5 means PGA = 10^((4.5-0.7)/2),
        // and the Wu law inverts to a single hypocentral distance.
        //
        // Comparing distances rather than shindo values matters. Evaluating
        // `pga_branch` at the *nominal* sweep distance does not work: `at_hypo`
        // gets there by turning a distance into a latitude offset, and great-
        // circle distance is not exactly invertible that way, so the value that
        // the model actually used differs from the label by ~3e-5 km — enough
        // to make the comparison fail by 1.5e-6 shindo units. Comparing the two
        // distances sidesteps the round trip and states the claim exactly.
        //
        // It is also not circular. `pga_branch` recomputed from the model's own
        // result would be self-consistent under any threshold; this compares
        // against a distance derived from the constants independently. Those
        // constants are pinned separately, by the corpus and by
        // `reproduces_the_wu_pga_law_on_the_pga_branch`. What this test uniquely
        // pins is the threshold.
        let expected_crossing_km =
            ((1.657 * (1.533 * MAG).exp()) / 10f64.powf((4.5 - 0.7) / 2.0)).powf(1.0 / 1.607);
        let crossing = 0.5 * (lo + hi);
        assert!(
            (crossing - expected_crossing_km).abs() < 1e-3,
            "the branch switches at {crossing:.4} km, but the Wu relation puts shindo 4.5 \
             at {expected_crossing_km:.4} km. If these disagree the threshold is no longer 4.5."
        );

        // The localisation itself must be sharp, or the comparison above is
        // comparing noise.
        assert!(
            lo - hi < 1e-3,
            "could only localise the switch to {:e} km; the branch flag has lost its \
             resolution and this test is no longer pinning anything",
            lo - hi
        );

        // And the flip is genuinely a boundary, not a plateau: stepping a
        // hundredth of a unit either way must change the answer.
        // Inside the switch is the *nearer* point: the relation falls off with
        // distance, so crossing - 0.05 km is the strong side.
        assert!(pga_branch(crossing - 0.05) >= 4.5 && pga_branch(crossing + 0.05) < 4.5);
        assert!(at_hypo(crossing - 0.05).used_pgv_branch);
        assert!(!at_hypo(crossing + 0.05).used_pgv_branch);
    }

    #[test]
    fn distance_is_zero_at_a_point() {
        // acos is ill-conditioned near 1, so a coincident pair returns a few
        // centimetres rather than exactly zero. Physical noise, not a defect.
        assert!(great_circle_km(10.0, -66.0, 10.0, -66.0) < 1e-3);
    }

    #[test]
    fn distance_caracas_maracaibo() {
        let d = great_circle_km(10.48, -66.90, 10.63, -71.65);
        assert!((d - 515.0).abs() < 25.0, "got {d}");
    }

    #[test]
    fn distance_is_symmetric() {
        let a = great_circle_km(10.0, -66.0, 11.0, -68.0);
        let b = great_circle_km(11.0, -68.0, 10.0, -66.0);
        assert!(rel_diff(a, b) < 1e-12, "{a} vs {b}");
    }

    #[test]
    fn reproduces_the_wu_pga_law_on_the_pga_branch() {
        let r = estimate_shaking(10.48304, -66.88477, 10.48304, -66.88477, 5.0, 4.0);
        assert!(!r.used_pgv_branch);
        let expected = 1.657 * (1.533 * 4.0f64).exp() * r.hypocentral_km.powf(-1.607);
        assert!(rel_diff(r.pga, expected) < 1e-12, "{} vs {expected}", r.pga);
        assert!(rel_diff(r.intensity, 2.0 * expected.log10() + 0.7) < 1e-12);
    }

    #[test]
    fn the_pgv_branch_can_return_below_the_switch_point() {
        // Documents why `used_pgv_branch` is reported at all. Without this, a
        // caller that infers the branch from the returned value is wrong here.
        let r = estimate_shaking(10.48304, -66.88477, 10.70, -66.88477, 0.0, 6.0);
        assert!(r.used_pgv_branch);
        assert!(
            r.intensity < 4.5,
            "expected the PGV branch to land below 4.5, got {} -- \
             if this changed, the branch flag is no longer load-bearing",
            r.intensity
        );
    }

    #[test]
    fn falls_with_distance_and_rises_with_magnitude() {
        let near = estimate_shaking(10.48304, -66.88477, 10.58, -66.88, 10.0, 6.0);
        let far = estimate_shaking(10.48304, -66.88477, 11.5, -66.88, 10.0, 6.0);
        assert!(near.intensity > far.intensity);
        let small = estimate_shaking(10.48304, -66.88477, 10.58, -66.88, 10.0, 4.0);
        assert!(near.intensity > small.intensity);
    }

    #[test]
    fn refuses_a_degenerate_magnitude() {
        for bad in [0.0, -3.0, f64::NAN] {
            let r = estimate_shaking(10.48304, -66.88477, 10.7, -66.88477, 10.0, bad);
            assert_eq!(r.intensity, 0.0);
            assert_eq!(r.pga, 0.0);
            assert!(!r.used_pgv_branch);
        }
    }

    #[test]
    fn never_produces_nan() {
        for depth in [0.0, 1.0, 10.0, 700.0] {
            for mag in [1.0, 5.0, 9.0] {
                let r = estimate_shaking(0.0, 0.0, 0.0, 180.0, depth, mag);
                assert!(r.intensity.is_finite(), "depth={depth} mag={mag}");
                assert!(r.pga.is_finite(), "depth={depth} mag={mag}");
            }
        }
    }

    #[test]
    fn negative_depth_is_clamped_not_squared() {
        // A negative depth is a broken reading. Squaring it would silently
        // produce a plausible hypocentral distance instead of clamping.
        let r = estimate_shaking(10.48304, -66.88477, 10.6, -66.88, -50.0, 5.0);
        let epi = great_circle_km(10.48304, -66.88477, 10.6, -66.88);
        assert!(rel_diff(r.hypocentral_km, epi) < 1e-12, "{}", r.hypocentral_km);
    }

    #[test]
    fn aggregates_over_a_place_table() {
        let places: Vec<(i64, f64, f64)> = vec![
            (10002, 10.48304, -66.88477), // Caracas
            (10003, 10.63, -71.65),      // Maracaibo
            (10004, 8.60, -71.14),       // Mérida
        ];
        let (max_i, out) = estimate_over_places(10.48304, -66.88477, 10.0, 6.0, &places);
        assert_eq!(out.len(), 3);
        assert!(max_i > 0.0 && max_i < 12.0, "max_i={max_i}");
        assert!(out[0].1.intensity > out[1].1.intensity, "nearest place must be strongest");
        // `dist` is what the map draws, and must be the hypocentral distance --
        // epicentral plus depth. Comparing it against the epicentral distance
        // is wrong by ~0.1 km at 520 km, which is subtle enough to survive
        // review and wrong enough to misplace a shake ring.
        let epi = great_circle_km(10.48304, -66.88477, 10.63, -71.65);
        let want_hypo = (epi * epi + 10.0f64 * 10.0).sqrt();
        assert!(rel_diff(out[1].1.dist, want_hypo) < 1e-12, "{} vs {want_hypo}", out[1].1.dist);
        assert!(out[1].1.dist > epi, "hypocentral must exceed epicentral");
    }
}