//! Configuration and geographic scoping loaded from the repository's data
//! files (`config/sources.json`, `data/region/venezuela.json`, ...).

use std::collections::HashMap;
use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct EndpointConfig {
    pub purpose: String,
    pub url: String,
    #[serde(default)]
    pub tier: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct FreshnessConfig {
    pub stale_after_s: f64,
    pub offline_after_s: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PollConfig {
    pub interval_s: f64,
    #[serde(default)]
    pub timeout_s: f64,
    #[serde(default)]
    pub backoff_max_s: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SourceDescriptor {
    pub source_id: String,
    pub name: String,
    #[serde(default)]
    pub authority: String,
    pub kind: String,
    #[serde(default)]
    pub formats: Vec<String>,
    #[serde(default)]
    pub endpoints: Vec<EndpointConfig>,
    #[serde(default)]
    pub expected_latency_s: f64,
    pub freshness: FreshnessConfig,
    pub role: String,
    pub poll: PollConfig,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub coverage: Value,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SourceRegistry {
    pub registry_version: u32,
    pub sources: Vec<SourceDescriptor>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Thresholds {
    pub min_magnitude_keep: f64,
    pub min_magnitude_alert: f64,
    pub min_magnitude_alert_neighbour: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CorrelationConfig {
    pub origin_time_window_s: f64,
    pub epicentre_delta_deg: f64,
    pub magnitude_delta: f64,
    pub restart_freshness_guard_s: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PlaceNaming {
    pub adm1_polygons: String,
    pub municipios: String,
    pub adm2_polygons: String,
    pub coastline: String,
    pub nearest_fallback_km: f64,
    pub locale_base: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RegionConfig {
    pub region_version: u32,
    pub name: String,
    /// [west, south, east, north]
    pub bbox: [f64; 4],
    pub thresholds: Thresholds,
    pub correlation: CorrelationConfig,
    pub place_naming: PlaceNaming,
}

#[derive(Clone, Debug)]
pub struct LoadedConfig {
    pub registry: SourceRegistry,
    pub region: RegionConfig,
}

pub fn load_config(root: &Path) -> Result<LoadedConfig, String> {
    let sources_path = root.join("config/sources.json");
    let region_path = root.join("data/region/venezuela.json");
    let registry: SourceRegistry = serde_json::from_str(
        &fs::read_to_string(&sources_path)
            .map_err(|e| format!("read {}: {e}", sources_path.display()))?,
    )
    .map_err(|e| format!("parse {}: {e}", sources_path.display()))?;
    let region: RegionConfig = serde_json::from_str(
        &fs::read_to_string(&region_path)
            .map_err(|e| format!("read {}: {e}", region_path.display()))?,
    )
    .map_err(|e| format!("parse {}: {e}", region_path.display()))?;
    Ok(LoadedConfig { registry, region })
}

#[derive(Clone, Debug, Serialize)]
pub struct PlaceAssignment {
    pub scope_class: String,
    pub state_code: Option<String>,
    pub state_name_es: Option<String>,
    pub nearest_state_km: Option<f64>,
}

struct PolyFeature {
    name: String,
    geometry: Value,
}

struct NamedPlace {
    state: String,
    lat: f64,
    lon: f64,
}

pub struct Geography {
    states: Vec<PolyFeature>,
    land: Vec<PolyFeature>,
    places: Vec<NamedPlace>,
    bbox: [f64; 4],
    fallback_km: f64,
}

const ISO_BY_NAME: &[(&str, &str)] = &[
    ("distrito capital", "VE-A"),
    ("anzoategui", "VE-B"),
    ("apure", "VE-C"),
    ("aragua", "VE-D"),
    ("barinas", "VE-E"),
    ("bolivar", "VE-F"),
    ("carabobo", "VE-G"),
    ("cojedes", "VE-H"),
    ("falcon", "VE-I"),
    ("guarico", "VE-J"),
    ("lara", "VE-K"),
    ("merida", "VE-L"),
    ("miranda", "VE-M"),
    ("monagas", "VE-N"),
    ("nueva esparta", "VE-O"),
    ("portuguesa", "VE-P"),
    ("sucre", "VE-R"),
    ("tachira", "VE-S"),
    ("trujillo", "VE-T"),
    ("yaracuy", "VE-U"),
    ("zulia", "VE-V"),
    ("dependencias federales", "VE-W"),
    ("la guaira", "VE-X"),
    ("delta amacuro", "VE-Y"),
    ("amazonas", "VE-Z"),
];

fn normalise_name(name: &str) -> String {
    name.to_lowercase()
        .replace(['á', 'à', 'ä', 'â'], "a")
        .replace(['é', 'è', 'ë', 'ê'], "e")
        .replace(['í', 'ì', 'ï', 'î'], "i")
        .replace(['ó', 'ò', 'ö', 'ô'], "o")
        .replace(['ú', 'ù', 'ü', 'û'], "u")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn iso_for(name: &str) -> Option<&'static str> {
    let key = normalise_name(name);
    ISO_BY_NAME
        .iter()
        .find(|(n, _)| *n == key)
        .map(|(_, code)| *code)
}

fn point_in_ring(ring: &[Vec<f64>], lat: f64, lon: f64) -> bool {
    if ring.len() < 3 {
        return false;
    }
    let mut inside = false;
    let mut j = ring.len() - 1;
    for i in 0..ring.len() {
        let xi = ring[i][0];
        let yi = ring[i][1];
        let xj = ring[j][0];
        let yj = ring[j][1];
        let intersects = (yi > lat) != (yj > lat)
            && lon < ((xj - xi) * (lat - yi)) / (yj - yi + f64::EPSILON) + xi;
        if intersects {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn point_in_rings(rings: &[Vec<Vec<f64>>], lat: f64, lon: f64) -> bool {
    if rings.is_empty() || !point_in_ring(&rings[0], lat, lon) {
        return false;
    }
    for ring in &rings[1..] {
        if point_in_ring(ring, lat, lon) {
            return false;
        }
    }
    true
}

fn point_in_geometry(geometry: &Value, lat: f64, lon: f64) -> bool {
    let Some(gtype) = geometry.get("type").and_then(|v| v.as_str()) else {
        return false;
    };
    let Some(coords) = geometry.get("coordinates") else {
        return false;
    };
    match gtype {
        "Polygon" => serde_json::from_value::<Vec<Vec<Vec<f64>>>>(coords.clone())
            .map(|r| point_in_rings(&r, lat, lon))
            .unwrap_or(false),
        "MultiPolygon" => {
            let Ok(polys) = serde_json::from_value::<Vec<Vec<Vec<Vec<f64>>>>>(coords.clone()) else {
                return false;
            };
            polys.iter().any(|poly| point_in_rings(poly, lat, lon))
        }
        _ => false,
    }
}

fn read_poly_features(path: &Path) -> Vec<PolyFeature> {
    let Ok(text) = fs::read_to_string(path) else {
        return vec![];
    };
    let Ok(root) = serde_json::from_str::<Value>(&text) else {
        return vec![];
    };
    let mut out = vec![];
    if let Some(features) = root.get("features").and_then(|f| f.as_array()) {
        for f in features {
            let name = f
                .pointer("/properties/NAME")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if let Some(geometry) = f.get("geometry") {
                out.push(PolyFeature {
                    name,
                    geometry: geometry.clone(),
                });
            }
        }
    }
    out
}

impl Geography {
    pub fn load(root: &Path, region: &RegionConfig) -> Geography {
        let data = root.join("data");
        let states = read_poly_features(&data.join(&region.place_naming.adm1_polygons));
        let land = read_poly_features(&data.join(&region.place_naming.coastline));
        let mut places = Vec::new();
        if let Ok(text) = fs::read_to_string(data.join(&region.place_naming.municipios)) {
            if let Ok(root) = serde_json::from_str::<Value>(&text) {
                if let Some(states_obj) = root.as_object() {
                    for (state, municipios) in states_obj {
                        if let Some(m) = municipios.as_object() {
                            for info in m.values() {
                                let lat = info.get("lat").and_then(|v| v.as_f64());
                                let lon = info.get("lon").and_then(|v| v.as_f64());
                                if let (Some(lat), Some(lon)) = (lat, lon) {
                                    places.push(NamedPlace {
                                        state: state.clone(),
                                        lat,
                                        lon,
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }
        Geography {
            states,
            land,
            places,
            bbox: region.bbox,
            fallback_km: region.place_naming.nearest_fallback_km,
        }
    }

    pub fn classify(&self, lat: f64, lon: f64) -> PlaceAssignment {
        let [west, south, east, north] = self.bbox;
        if lon < west || lon > east || lat < south || lat > north {
            return PlaceAssignment {
                scope_class: "outside".into(),
                state_code: None,
                state_name_es: None,
                nearest_state_km: None,
            };
        }
        if let Some(f) = self
            .states
            .iter()
            .find(|f| point_in_geometry(&f.geometry, lat, lon))
        {
            return PlaceAssignment {
                scope_class: "venezuela-mainland".into(),
                state_code: iso_for(&f.name).map(|s| s.to_string()),
                state_name_es: Some(f.name.clone()),
                nearest_state_km: Some(0.0),
            };
        }
        let foreign_land = self
            .land
            .iter()
            .any(|f| point_in_geometry(&f.geometry, lat, lon));
        let mut nearest: Option<(String, f64)> = None;
        for p in &self.places {
            let km = crate::attenuation::great_circle_km(lat, lon, p.lat, p.lon);
            let better = match &nearest {
                Some((_, best)) => km < *best,
                None => true,
            };
            if better {
                nearest = Some((p.state.clone(), km));
            }
        }
        if !foreign_land {
            if let Some((state, km)) = &nearest {
                if *km <= self.fallback_km {
                    return PlaceAssignment {
                        scope_class: "venezuela-offshore".into(),
                        state_code: iso_for(state).map(|s| s.to_string()),
                        state_name_es: Some(state.clone()),
                        nearest_state_km: Some((km * 10.0).round() / 10.0),
                    };
                }
            }
        }
        PlaceAssignment {
            scope_class: "neighbour".into(),
            state_code: None,
            state_name_es: None,
            nearest_state_km: nearest.map(|(_, km)| (km * 10.0).round() / 10.0),
        }
    }
}

/// Load `config/nodes.json` registrations (only node_id → trust/token hash).
pub fn load_node_registry(root: &Path) -> HashMap<String, Value> {
    let path = root.join("config/nodes.json");
    let mut out = HashMap::new();
    let Ok(text) = fs::read_to_string(&path) else {
        return out;
    };
    let Ok(v) = serde_json::from_str::<Value>(&text) else {
        return out;
    };
    if let Some(nodes) = v.get("nodes").and_then(|n| n.as_array()) {
        for n in nodes {
            if let Some(id) = n.get("node_id").and_then(|x| x.as_str()) {
                out.insert(id.to_string(), n.clone());
            }
        }
    }
    out
}
