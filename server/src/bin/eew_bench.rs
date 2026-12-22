//! EEW validation + throughput benchmark.
//!
//!   cargo run --release --manifest-path server/Cargo.toml --bin eew-bench
//!
//! Prints one JSON object with the 72-case grid metrics and processing speed.

use std::time::Instant;

use serde_json::json;
use vrem_server::eew_math::{analyze_waveform, EewConfig, StationInfo};
use vrem_server::eew_synth::{grid_cases, synthetic_p};

fn main() {
    let noise = 5e-5;
    let cases = grid_cases();
    let mut total = 0usize;
    let mut detected = 0usize;
    let mut mag_ok = 0usize;
    let mut mag_alert_ok = 0usize;
    let mut dist_ok = 0usize;
    let mut az_ok = 0usize;
    let mut alert_ok = 0usize;
    let mut strict_ok = 0usize;
    let mut sum_abs_m = 0.0f64;
    let mut sum_abs_az = 0.0f64;
    let mut sum_rel_r = 0.0f64;
    let mut samples = 0usize;
    let started = Instant::now();
    for (mag, dist, az, inc, sr, jitter, seed) in &cases {
        total += 1;
        let (z, n, e) = synthetic_p(*mag, *dist, *az, *inc, *sr, noise, *jitter, *seed);
        samples += z.len();
        let mut cfg = EewConfig::default();
        cfg.min_pd_cm = 1e-4;
        cfg.station = Some(StationInfo {
            id: Some("BENCH".into()),
            latitude: 10.5,
            longitude: -66.9,
        });
        if let Some(est) = analyze_waveform(&z, &n, &e, *sr, cfg) {
            detected += 1;
            let dm = (est.magnitude - *mag).abs();
            let daz = ((est.back_azimuth_deg - *az + 540.0) % 360.0) - 180.0;
            let dr = (est.hypocentral_distance_km - *dist).abs() / *dist;
            let mag_alert = dm <= 0.5 || (*mag > 6.5 && est.magnitude >= 6.4);
            sum_abs_m += dm;
            sum_abs_az += daz.abs();
            sum_rel_r += dr;
            if dm <= 0.5 {
                mag_ok += 1;
            }
            if mag_alert {
                mag_alert_ok += 1;
            }
            if dr <= 0.4 {
                dist_ok += 1;
            }
            if daz.abs() <= 30.0 {
                az_ok += 1;
            }
            if mag_alert && dr <= 0.4 && daz.abs() <= 30.0 {
                alert_ok += 1;
            }
            if dm <= 0.5 && dr <= 0.4 && daz.abs() <= 30.0 {
                strict_ok += 1;
            }
        }
    }
    let elapsed = started.elapsed();
    let elapsed_ms = elapsed.as_secs_f64() * 1000.0;
    let processed_samples_per_s = if elapsed.as_secs_f64() > 0.0 {
        samples as f64 / elapsed.as_secs_f64()
    } else {
        0.0
    };
    let out = json!({
        "grid": {
            "total": total,
            "detected": detected,
            "alert_ok": alert_ok,
            "alert_accuracy": alert_ok as f64 / total.max(1) as f64,
            "strict_ok": strict_ok,
            "magnitude_ok_strict": mag_ok,
            "magnitude_ok_alert_saturation_rule": mag_alert_ok,
            "distance_ok": dist_ok,
            "azimuth_ok": az_ok,
            "mae_magnitude": sum_abs_m / detected.max(1) as f64,
            "mae_azimuth_deg": sum_abs_az / detected.max(1) as f64,
            "mae_relative_distance": sum_rel_r / detected.max(1) as f64,
        },
        "performance": {
            "total_samples_processed": samples,
            "elapsed_ms": elapsed_ms,
            "samples_per_second": processed_samples_per_s,
            "realtime_factor_at_50hz": processed_samples_per_s / 50.0,
        },
        "criteria": {
            "alert": "detected && |dM|<=0.5 (or M>6.5 reads >=6.4) && |dR|/R<=0.40 && |dAz|<=30deg",
            "note": "synthetic physics-consistency grid; not a field calibration",
        }
    });
    println!("{}", serde_json::to_string_pretty(&out).unwrap());
}
