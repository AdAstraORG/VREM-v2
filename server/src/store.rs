//! In-memory record store with the same update / cross-source merge semantics
//! as `net/src/store.ts`.

use std::collections::HashMap;
use std::sync::Mutex;

use serde_json::json;

use crate::config::RegionConfig;
use crate::feed::{AlertRecord, Magnitude, RawMagnitude, SourceRef};
use crate::timeutil::{iso_from_ms, parse_iso_ms};

const MAG_PRECEDENCE: &[&str] = &["mww", "mwc", "mwb", "mwr", "m", "ms", "mb", "ml", "md"];

fn mag_rank(t: &str) -> usize {
    MAG_PRECEDENCE
        .iter()
        .position(|x| *x == t.to_lowercase())
        .unwrap_or(MAG_PRECEDENCE.len())
}

pub struct IngestOutcome {
    pub action: &'static str,
    pub record: AlertRecord,
    pub age_suppressed: bool,
}

struct Inner {
    by_id: HashMap<String, AlertRecord>,
    by_source_event: HashMap<(String, String), String>,
    booted_ms: i64,
}

pub struct RecordStore {
    inner: Mutex<Inner>,
    region: RegionConfig,
}

impl RecordStore {
    pub fn new(region: RegionConfig) -> Self {
        Self {
            inner: Mutex::new(Inner {
                by_id: HashMap::new(),
                by_source_event: HashMap::new(),
                booted_ms: crate::timeutil::now_ms(),
            }),
            region,
        }
    }

    pub fn booted_at_ms(&self) -> i64 {
        self.inner.lock().map(|g| g.booted_ms).unwrap_or(0)
    }

    pub fn all(&self) -> Vec<AlertRecord> {
        let guard = match self.inner.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        let mut out: Vec<AlertRecord> = guard.by_id.values().cloned().collect();
        out.sort_by(|a, b| {
            let ta = parse_iso_ms(&b.event.origin_time_utc).unwrap_or(0);
            let tb = parse_iso_ms(&a.event.origin_time_utc).unwrap_or(0);
            ta.cmp(&tb)
        });
        out
    }

    pub fn len(&self) -> usize {
        self.inner.lock().map(|g| g.by_id.len()).unwrap_or(0)
    }

    pub fn ingest(&self, record: AlertRecord) -> IngestOutcome {
        let mut g = match self.inner.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        let now = crate::timeutil::now_ms();
        let first_source = record.sources.first().cloned();
        if let Some(src) = &first_source {
            let key = (src.source_id.clone(), src.source_event_id.clone());
            if let Some(existing_id) = g.by_source_event.get(&key).cloned() {
                let existing = g.by_id.get(&existing_id).cloned().unwrap();
                let merged = apply_update(existing, record);
                let changed = serde_json::to_string(&merged).ok()
                    != serde_json::to_string(g.by_id.get(&existing_id).unwrap()).ok();
                g.by_id.insert(existing_id, merged.clone());
                let suppressed = is_age_suppressed(&merged, now, &self.region);
                return IngestOutcome {
                    action: if changed { "updated" } else { "unchanged" },
                    record: merged,
                    age_suppressed: suppressed,
                };
            }
        }
        if let Some(anchor) = find_correlation(&g.by_id, &record, &self.region) {
            let merged = apply_merge(anchor, record);
            g.by_id.insert(merged.record_id.clone(), merged.clone());
            for s in &merged.sources {
                g.by_source_event
                    .insert((s.source_id.clone(), s.source_event_id.clone()), merged.record_id.clone());
            }
            let suppressed = is_age_suppressed(&merged, now, &self.region);
            return IngestOutcome {
                action: "merged",
                record: merged,
                age_suppressed: suppressed,
            };
        }
        let suppressed = is_age_suppressed(&record, now, &self.region);
        g.by_id.insert(record.record_id.clone(), record.clone());
        for s in &record.sources {
            g.by_source_event
                .insert((s.source_id.clone(), s.source_event_id.clone()), record.record_id.clone());
        }
        IngestOutcome {
            action: "inserted",
            record,
            age_suppressed: suppressed,
        }
    }

    pub fn insert_detection(&self, record: AlertRecord) -> IngestOutcome {
        self.ingest(record)
    }
}

fn apply_update(existing: AlertRecord, update: AlertRecord) -> AlertRecord {
    let mut merged = update;
    merged.record_id = existing.record_id;
    let mut raw = merged.event.magnitude.raw.clone();
    for r in existing.event.magnitude.raw {
        if !raw.iter().any(|x| x.source_id == r.source_id) {
            raw.push(r);
        }
    }
    merged.event.magnitude.raw = raw;
    if existing.status == "cancelled" {
        merged.status = "cancelled".into();
    }
    merged
}

fn apply_merge(anchor: AlertRecord, newcomer: AlertRecord) -> AlertRecord {
    let mut merged = anchor;
    let mut known: Vec<RawMagnitude> = merged.event.magnitude.raw.clone();
    let newcomer_raw = newcomer.event.magnitude.raw.clone();
    let mut sources: Vec<SourceRef> = merged.sources.clone();
    sources.extend(newcomer.sources.clone());
    merged.sources = sources;
    for r in newcomer.event.magnitude.raw {
        if !known.iter().any(|x| x.source_id == r.source_id && x.value == r.value) {
            known.push(r);
        }
    }
    let role_rank = |sid: &str, sources: &[SourceRef]| -> usize {
        sources
            .iter()
            .find(|s| s.source_id == sid)
            .map(|s| match s.role.as_str() {
                "anchor" => 0,
                "confirm" => 1,
                "verify" => 2,
                _ => 3,
            })
            .unwrap_or(9)
    };
    if let Some(best) = known.clone().into_iter().min_by(|a, b| {
        mag_rank(&a.mag_type)
            .cmp(&mag_rank(&b.mag_type))
            .then(role_rank(&a.source_id, &merged.sources).cmp(&role_rank(&b.source_id, &merged.sources)))
    }) {
        merged.event.magnitude.value = best.value;
        merged.event.magnitude.mag_type = best.mag_type;
    }
    merged.event.magnitude.raw = known;
    if newcomer.status == "cancelled" {
        merged.status = "cancelled".into();
    }
    let t1 = parse_iso_ms(&newcomer.event.origin_time_utc).unwrap_or(0);
    let t2 = parse_iso_ms(&merged.event.origin_time_utc).unwrap_or(0);
    let spread = ((t1 - t2).abs() as f64 / 1000.0 * 10.0).round() / 10.0;
    merged.correlation = Some(json!({
        "method": "origin-time window + epicentre radius + magnitude band (region.json:correlation)",
        "time_spread_s": spread,
        "notes": format!("{} sources correlated", merged.sources.len()),
    }));
    let _ = newcomer_raw;
    merged
}

fn find_correlation(
    by_id: &HashMap<String, AlertRecord>,
    record: &AlertRecord,
    region: &RegionConfig,
) -> Option<AlertRecord> {
    let t = parse_iso_ms(&record.event.origin_time_utc)?;
    let c = &region.correlation;
    for candidate in by_id.values() {
        let Some(ct) = parse_iso_ms(&candidate.event.origin_time_utc) else {
            continue;
        };
        if ((ct - t) as f64).abs() > c.origin_time_window_s * 1000.0 {
            continue;
        }
        let dlat = candidate.event.location.latitude - record.event.location.latitude;
        let dlon = candidate.event.location.longitude - record.event.location.longitude;
        if (dlat * dlat + dlon * dlon).sqrt() > c.epicentre_delta_deg {
            continue;
        }
        if (candidate.event.magnitude.value - record.event.magnitude.value).abs() > c.magnitude_delta {
            continue;
        }
        return Some(candidate.clone());
    }
    None
}

fn is_age_suppressed(record: &AlertRecord, now: i64, region: &RegionConfig) -> bool {
    let origin = parse_iso_ms(&record.event.origin_time_utc).unwrap_or(now);
    let age_s = (now - origin) as f64 / 1000.0;
    age_s > region.correlation.restart_freshness_guard_s
}

/// Build a community-detection O1 record from a node detection payload.
pub fn detection_record(
    node_id: &str,
    detection: &serde_json::Value,
    now_ms: i64,
    region: &RegionConfig,
) -> Option<AlertRecord> {
    let origin = detection.get("origin_time_utc")?.as_str()?;
    let origin_ms = parse_iso_ms(origin)?;
    let mag = detection
        .pointer("/magnitude/value")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let lat = detection.pointer("/location/latitude").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let lon = detection.pointer("/location/longitude").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let depth = detection.pointer("/location/depth_km").and_then(|v| v.as_f64()).unwrap_or(10.0);
    let issued = iso_from_ms(now_ms);
    Some(AlertRecord {
        schema_version: 3,
        record_id: crate::feed::uuid_v4(),
        kind: "community-detection".into(),
        status: "provisional".into(),
        event: crate::feed::EventData {
            origin_time_utc: iso_from_ms(origin_ms),
            location: crate::feed::Location {
                latitude: lat,
                longitude: lon,
                depth_km: depth,
                depth_constrained: None,
                epicentre_uncertainty_km: None,
            },
            magnitude: Magnitude {
                value: mag,
                mag_type: "M".into(),
                uncalibrated: true,
                provenance: json!({
                    "kind": "model",
                    "model_ref": detection.get("method").and_then(|v| v.as_str()).unwrap_or("onsite-eew-single-station"),
                    "calibrated": false,
                }),
                raw: vec![],
            },
            place: Some(crate::feed::Place {
                raw: String::new(),
                scope_class: "unknown".into(),
                state_code: None,
                state_name_es: None,
                nearest_state_km: None,
            }),
        },
        sources: vec![SourceRef {
            source_id: format!("node:{node_id}"),
            source_event_id: detection
                .get("detection_id")
                .and_then(|v| v.as_str())
                .unwrap_or("node-detection")
                .to_string(),
            retrieved_at_utc: issued.clone(),
            freshness: "live".into(),
            role: "verify".into(),
        }],
        correlation: None,
        derived: json!({"region_version": region.region_version}),
        issued_at_utc: issued,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn region() -> RegionConfig {
        let root = std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/.."));
        crate::config::load_config(root).unwrap().region
    }

    fn rec(id: &str, source: &str, event: &str, mag: f64, t: &str) -> AlertRecord {
        let fixed: AlertRecord = serde_json::from_value(json!({
            "schema_version": 3, "record_id": id, "kind": "authoritative-event", "status": "provisional",
            "event": {
                "origin_time_utc": t,
                "location": {"latitude": 10.7, "longitude": -63.2, "depth_km": 10.0},
                "magnitude": {"value": mag, "type": "mb", "uncalibrated": false, "provenance": {"kind":"source","source_ref":"x"}, "raw": [{"source_id": source, "value": mag, "type": "mb"}]},
                "place": {"raw": "", "scope_class": "venezuela-mainland", "state_code": null, "state_name_es": null, "nearest_state_km": null}
            },
            "sources": [{"source_id": source, "source_event_id": event, "retrieved_at_utc": t, "freshness": "live", "role": "anchor"}],
            "derived": {}, "issued_at_utc": t
        })).unwrap();
        fixed
    }

    #[test]
    fn same_source_event_updates_in_place() {
        let store = RecordStore::new(region());
        let out = store.ingest(rec("a", "usgs", "ev1", 5.0, "2026-12-22T00:00:00.000Z"));
        assert_eq!(out.action, "inserted");
        let out2 = store.ingest(rec("b", "usgs", "ev1", 5.2, "2026-12-22T00:00:00.000Z"));
        assert_eq!(out2.action, "updated");
        assert_eq!(out2.record.record_id, "a");
        assert_eq!(out2.record.event.magnitude.value, 5.2);
        assert_eq!(store.len(), 1);
    }

    #[test]
    fn cross_source_correlates_into_one_record() {
        let store = RecordStore::new(region());
        store.ingest(rec("a", "usgs", "ev1", 5.0, "2026-12-22T00:00:00.000Z"));
        let out = store.ingest(rec("b", "emsc", "ev2", 5.1, "2026-12-22T00:00:20.000Z"));
        assert_eq!(out.action, "merged");
        assert_eq!(store.len(), 1);
        assert_eq!(out.record.sources.len(), 2);
        assert!(out.record.correlation.is_some());
    }
}
