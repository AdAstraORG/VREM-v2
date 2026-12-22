//! GeoJSON feed normalisation — the Rust port of `net/src/normalise.ts`.
//! Everything becomes the O1 alert record or it is skipped with a reason.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::config::{Geography, RegionConfig, SourceDescriptor};
use crate::timeutil::{iso_from_ms, parse_iso_ms};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RawMagnitude {
    pub source_id: String,
    pub value: f64,
    #[serde(rename = "type")]
    pub mag_type: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Magnitude {
    pub value: f64,
    #[serde(rename = "type")]
    pub mag_type: String,
    pub uncalibrated: bool,
    pub provenance: Value,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub raw: Vec<RawMagnitude>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Location {
    pub latitude: f64,
    pub longitude: f64,
    pub depth_km: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub depth_constrained: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub epicentre_uncertainty_km: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Place {
    pub raw: String,
    pub scope_class: String,
    pub state_code: Option<String>,
    pub state_name_es: Option<String>,
    pub nearest_state_km: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct EventData {
    pub origin_time_utc: String,
    pub location: Location,
    pub magnitude: Magnitude,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place: Option<Place>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SourceRef {
    pub source_id: String,
    pub source_event_id: String,
    pub retrieved_at_utc: String,
    pub freshness: String,
    pub role: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AlertRecord {
    pub schema_version: u32,
    pub record_id: String,
    pub kind: String,
    pub status: String,
    pub event: EventData,
    pub sources: Vec<SourceRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correlation: Option<Value>,
    #[serde(default)]
    pub derived: Value,
    pub issued_at_utc: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SkipReason {
    Outside,
    BelowThreshold,
    NotEarthquake,
    Incomplete,
}

impl SkipReason {
    pub fn as_str(&self) -> &'static str {
        match self {
            SkipReason::Outside => "outside",
            SkipReason::BelowThreshold => "below-threshold",
            SkipReason::NotEarthquake => "not-earthquake",
            SkipReason::Incomplete => "incomplete",
        }
    }
}

pub fn uuid_v4() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(1);
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let now = crate::timeutil::now_ms() as u64;
    let pid = std::process::id() as u64;
    let mut x = now ^ (n.wrapping_mul(0x9E37_79B9_7F4A_7C15)) ^ (pid << 32);
    let mut next = || {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        x
    };
    let a = next();
    let b = next();
    let mut bytes = [0u8; 16];
    bytes[..8].copy_from_slice(&a.to_be_bytes());
    bytes[8..].copy_from_slice(&b.to_be_bytes());
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
        bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
    )
}

pub fn detect_dialect(feature: &Value) -> &'static str {
    let props = feature.get("properties");
    if props.and_then(|p| p.get("magType")).is_some() {
        "usgs"
    } else if props.and_then(|p| p.get("magtype")).is_some() {
        "emsc"
    } else {
        "unknown"
    }
}

fn num(v: Option<&Value>) -> Option<f64> {
    match v? {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.parse::<f64>().ok(),
        _ => None,
    }
}

struct RawFields {
    event_id: String,
    lat: f64,
    lon: f64,
    depth: f64,
    mag: f64,
    mag_type: String,
    time_ms: i64,
    place_raw: String,
    status: String,
    evtype: Option<String>,
}

fn usgs_fields(feature: &Value) -> Option<RawFields> {
    let p = feature.get("properties")?;
    let coords = feature.pointer("/geometry/coordinates")?.as_array()?;
    let lon = num(coords.get(0))?;
    let lat = num(coords.get(1))?;
    let depth = num(coords.get(2)).unwrap_or(0.0);
    let mag = num(p.get("mag"))?;
    let time_ms = num(p.get("time"))? as i64;
    let event_id = feature
        .get("id")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .or_else(|| p.get("code").and_then(|v| v.as_str()).map(|s| s.to_string()))
        .unwrap_or_else(|| format!("{lat},{lon},{time_ms}"));
    let status = match p.get("status").and_then(|v| v.as_str()) {
        Some("reviewed") => "confirmed",
        Some("deleted") => "cancelled",
        _ => "provisional",
    }
    .to_string();
    Some(RawFields {
        event_id,
        lat,
        lon,
        depth,
        mag,
        mag_type: p
            .get("magType")
            .and_then(|v| v.as_str())
            .unwrap_or("m")
            .to_string(),
        time_ms,
        place_raw: p.get("place").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        status,
        evtype: p.get("type").and_then(|v| v.as_str()).map(|s| s.to_string()),
    })
}

fn emsc_fields(feature: &Value) -> Option<RawFields> {
    let p = feature.get("properties")?;
    let mag = num(p.get("mag"))?;
    let lat = num(p.get("lat"))?;
    let lon = num(p.get("lon"))?;
    let depth = num(p.get("depth")).unwrap_or(0.0);
    let time_str = p.get("time")?.as_str()?;
    let time_ms = parse_iso_ms(time_str)?;
    let event_id = feature
        .get("id")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .or_else(|| p.get("unid").and_then(|v| v.as_str()).map(|s| s.to_string()))
        .unwrap_or_else(|| format!("{lat},{lon},{time_ms}"));
    Some(RawFields {
        event_id,
        lat,
        lon,
        depth,
        mag,
        mag_type: p
            .get("magtype")
            .and_then(|v| v.as_str())
            .unwrap_or("m")
            .to_string(),
        time_ms,
        place_raw: p
            .get("flynn_region")
            .and_then(|v| v.as_str())
            .or_else(|| p.get("place").and_then(|v| v.as_str()))
            .unwrap_or("")
            .to_string(),
        status: "provisional".into(),
        evtype: p.get("evtype").and_then(|v| v.as_str()).map(|s| s.to_string()),
    })
}

pub struct NormaliseContext<'a> {
    pub source: &'a SourceDescriptor,
    pub region: &'a RegionConfig,
    pub geo: &'a Geography,
    pub freshness: &'a str,
    pub retrieved_ms: i64,
}

/// Returns the record or the reason it was skipped. Same rules as
/// `net/src/normalise.ts`: scoping first, threshold by scope class, no
/// relabelling of source magnitude types, USGS depth==10 flagged.
pub fn normalise_feature(
    feature: &Value,
    ctx: &NormaliseContext,
) -> Result<AlertRecord, SkipReason> {
    let dialect = detect_dialect(feature);
    let raw = match dialect {
        "usgs" => usgs_fields(feature),
        "emsc" => emsc_fields(feature),
        _ => None,
    }
    .ok_or(SkipReason::Incomplete)?;

    if let Some(t) = &raw.evtype {
        if t != "earthquake" && t != "ke" {
            return Err(SkipReason::NotEarthquake);
        }
    }
    let scope = ctx.geo.classify(raw.lat, raw.lon);
    if scope.scope_class == "outside" {
        return Err(SkipReason::Outside);
    }
    let min_keep = if scope.scope_class == "neighbour" {
        ctx.region.thresholds.min_magnitude_alert_neighbour
    } else {
        ctx.region.thresholds.min_magnitude_keep
    };
    if !raw.mag.is_finite() || raw.mag < min_keep {
        return Err(SkipReason::BelowThreshold);
    }
    let depth_constrained = dialect == "usgs" && raw.depth == 10.0;
    let retrieved_iso = iso_from_ms(ctx.retrieved_ms);
    let record = AlertRecord {
        schema_version: 3,
        record_id: uuid_v4(),
        kind: "authoritative-event".into(),
        status: raw.status,
        event: EventData {
            origin_time_utc: iso_from_ms(raw.time_ms),
            location: Location {
                latitude: raw.lat,
                longitude: raw.lon,
                depth_km: raw.depth.clamp(0.0, 800.0),
                depth_constrained: if depth_constrained { Some(true) } else { None },
                epicentre_uncertainty_km: None,
            },
            magnitude: Magnitude {
                value: raw.mag,
                mag_type: raw.mag_type.clone(),
                uncalibrated: false,
                provenance: json!({
                    "kind": "source",
                    "source_ref": format!("{}:{}", ctx.source.source_id, raw.event_id),
                }),
                raw: vec![RawMagnitude {
                    source_id: ctx.source.source_id.clone(),
                    value: raw.mag,
                    mag_type: raw.mag_type,
                }],
            },
            place: Some(Place {
                raw: raw.place_raw,
                scope_class: scope.scope_class,
                state_code: scope.state_code,
                state_name_es: scope.state_name_es,
                nearest_state_km: scope.nearest_state_km,
            }),
        },
        sources: vec![SourceRef {
            source_id: ctx.source.source_id.clone(),
            source_event_id: raw.event_id,
            retrieved_at_utc: retrieved_iso.clone(),
            freshness: ctx.freshness.to_string(),
            role: ctx.source.role.clone(),
        }],
        correlation: None,
        derived: json!({}),
        issued_at_utc: retrieved_iso,
    };
    Ok(record)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{load_config, Geography};
    use std::path::Path;

    fn repo_root() -> &'static Path {
        Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/.."))
    }

    #[test]
    fn normalises_the_2018_carupano_fixture() {
        let root = repo_root();
        let cfg = load_config(root).expect("config");
        let geo = Geography::load(root, &cfg.region);
        let text = std::fs::read_to_string(root.join("net/test/fixtures/usgs-2018-carupano.json")).unwrap();
        let feed: Value = serde_json::from_str(&text).unwrap();
        let feature = &feed["features"][0];
        let source = cfg
            .registry
            .sources
            .iter()
            .find(|s| s.source_id == "usgs")
            .unwrap();
        let ctx = NormaliseContext {
            source,
            region: &cfg.region,
            geo: &geo,
            freshness: "live",
            retrieved_ms: 1_534_887_120_000,
        };
        let rec = normalise_feature(feature, &ctx).expect("record");
        assert_eq!(rec.schema_version, 3);
        assert_eq!(rec.kind, "authoritative-event");
        assert_eq!(rec.status, "confirmed");
        assert_eq!(rec.event.magnitude.value, 7.3);
        assert_eq!(rec.event.magnitude.mag_type, "mww");
        assert!(!rec.event.magnitude.uncalibrated);
        assert_eq!(rec.event.origin_time_utc, "2018-08-21T21:31:47.600Z");
        let place = rec.event.place.unwrap();
        // The epicentre sits just offshore the Paria coast: same classification
        // as net/src/geo.ts (offshore, nearest state Sucre).
        assert_eq!(place.scope_class, "venezuela-offshore");
        assert_eq!(place.state_code.as_deref(), Some("VE-R"));
        assert_eq!(place.state_name_es.as_deref(), Some("Sucre"));
        assert_eq!(rec.sources[0].source_id, "usgs");
        assert_eq!(rec.sources[0].source_event_id, "us1000gez7");
    }

    #[test]
    fn outside_bbox_is_skipped() {
        let root = repo_root();
        let cfg = load_config(root).unwrap();
        let geo = Geography::load(root, &cfg.region);
        let source = cfg.registry.sources.iter().find(|s| s.source_id == "usgs").unwrap();
        let feature = json!({
            "type": "Feature",
            "id": "x1",
            "properties": {"mag": 7.0, "magType": "mww", "time": 1_534_887_107_600i64, "place": "Japan", "status": "reviewed", "type": "earthquake"},
            "geometry": {"type": "Point", "coordinates": [140.0, 36.0, 10.0]}
        });
        let ctx = NormaliseContext { source, region: &cfg.region, geo: &geo, freshness: "live", retrieved_ms: 1_534_887_120_000 };
        assert_eq!(normalise_feature(&feature, &ctx).unwrap_err(), SkipReason::Outside);
    }
}

