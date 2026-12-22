//! VREM server: HTTP + SSE surface, Rust feed poller, EEW estimator endpoint
//! and static host for the PWA bundle.

use std::collections::HashMap;
use std::fs;
use std::io::{self, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde_json::{json, Value};

use crate::config::{load_config, load_node_registry, Geography, LoadedConfig, SourceDescriptor};
use crate::eew_math::{analyze_waveform, EewConfig};
use crate::feed::{normalise_feature, AlertRecord, NormaliseContext};
use crate::http::{read_request, write_response, Request, Response};
use crate::store::{detection_record, RecordStore};
use crate::timeutil::{iso_from_ms, iso_now, now_ms, parse_iso_ms};

const SERVER_NAME: &str = "vrem-server";
const SERVER_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Clone, Debug, Default)]
struct Health {
    state: String,
    newest_datum_ms: i64,
    last_success_ms: i64,
    consecutive_failures: u32,
}

impl Health {
    fn new() -> Self {
        Self {
            state: "connecting".into(),
            ..Default::default()
        }
    }

    fn age_ms(&self, now: i64) -> Option<i64> {
        if self.newest_datum_ms == 0 {
            None
        } else {
            Some(now - self.newest_datum_ms)
        }
    }

    fn tick(&mut self, now: i64, stale_after_ms: i64, offline_after_ms: i64) {
        if self.state == "connecting" {
            return;
        }
        let next = match self.age_ms(now) {
            None => {
                if self.last_success_ms > 0 {
                    "stale"
                } else {
                    "connecting"
                }
            }
            Some(age) if age <= stale_after_ms => "live",
            Some(age) if age <= offline_after_ms => "stale",
            Some(_) => "offline",
        };
        self.state = next.into();
    }

    fn on_success(&mut self, now: i64, newest_datum_ms: i64, stale_after_ms: i64) {
        self.consecutive_failures = 0;
        self.last_success_ms = now;
        if newest_datum_ms != 0
            && (self.newest_datum_ms == 0 || newest_datum_ms > self.newest_datum_ms)
        {
            self.newest_datum_ms = newest_datum_ms;
        }
        let live = self.age_ms(now).map(|a| a <= stale_after_ms).unwrap_or(false);
        self.state = if live { "live" } else { "stale" }.into();
    }

    fn on_failure(&mut self, now: i64, offline_after_ms: i64) {
        self.consecutive_failures += 1;
        let failed_for = now - self.last_success_ms.max(0);
        if self.state == "connecting" || failed_for > offline_after_ms {
            self.state = "offline".into();
        }
    }
}

struct SseSub {
    id: u64,
    alerts_only: bool,
    tx: Sender<Value>,
}

pub struct AppState {
    pub root: PathBuf,
    pub web_dir: Option<PathBuf>,
    pub cfg: LoadedConfig,
    pub geo: Geography,
    pub store: RecordStore,
    pub eew_default: EewConfig,
    pub booted_ms: i64,
    subscribers: Mutex<Vec<SseSub>>,
    sub_counter: AtomicU64,
    health: Mutex<HashMap<String, Health>>,
    nodes: HashMap<String, Value>,
    felt_count: AtomicU64,
    felt_placed: AtomicU64,
}

impl AppState {
    pub fn load(root: PathBuf, web_dir: Option<PathBuf>) -> Result<Arc<Self>, String> {
        let cfg = load_config(&root)?;
        let geo = Geography::load(&root, &cfg.region);
        let store = RecordStore::new(cfg.region.clone());
        let nodes = load_node_registry(&root);
        let mut health = HashMap::new();
        for s in &cfg.registry.sources {
            health.insert(s.source_id.clone(), Health::new());
        }
        let mut eew_default = EewConfig::default();
        if let Ok(v) = std::env::var("VREM_EEW_PGA_LOG10_BIAS") {
            if let Ok(x) = v.parse() {
                eew_default.pga_log10_bias = x;
            }
        }
        if let Ok(v) = std::env::var("VREM_EEW_DISTANCE_SCALE") {
            if let Ok(x) = v.parse() {
                eew_default.distance_scale = x;
            }
        }
        if let Ok(v) = std::env::var("VREM_EEW_MAG_BIAS") {
            if let Ok(x) = v.parse() {
                eew_default.magnitude_bias = x;
            }
        }
        Ok(Arc::new(Self {
            root,
            web_dir,
            cfg,
            geo,
            store,
            eew_default,
            booted_ms: now_ms(),
            subscribers: Mutex::new(Vec::new()),
            sub_counter: AtomicU64::new(1),
            health: Mutex::new(health),
            nodes,
            felt_count: AtomicU64::new(0),
            felt_placed: AtomicU64::new(0),
        }))
    }

    fn health_views(&self, now: i64) -> Vec<Value> {
        let guard = self.health.lock().unwrap_or_else(|p| p.into_inner());
        self.cfg
            .registry
            .sources
            .iter()
            .map(|s| {
                let h = guard.get(&s.source_id).cloned().unwrap_or_default();
                json!({
                    "source_id": s.source_id,
                    "name": s.name,
                    "role": s.role,
                    "enabled": s.enabled,
                    "state": if h.state.is_empty() { "connecting".to_string() } else { h.state.clone() },
                    "newest_datum_age_s": h.age_ms(now).map(|a| (a as f64 / 1000.0).round()),
                    "consecutive_failures": h.consecutive_failures,
                    "last_success_at_utc": if h.last_success_ms > 0 { Some(iso_from_ms(h.last_success_ms)) } else { None },
                })
            })
            .collect()
    }

    fn source_is_live(&self, source_id: &str) -> bool {
        let guard = self.health.lock().unwrap_or_else(|p| p.into_inner());
        guard
            .get(source_id)
            .map(|h| h.state == "live")
            .unwrap_or(false)
    }
}

fn may_trigger(record: &AlertRecord, state: &AppState) -> bool {
    record.sources.iter().any(|s| {
        (s.role == "anchor" || s.role == "confirm")
            && !s.source_id.starts_with("node:")
            && state.source_is_live(&s.source_id)
    })
}

fn broadcast(state: &AppState, evt: Value) {
    let evt_type = evt.get("type").and_then(|v| v.as_str()).unwrap_or("");
    let mut guard = state.subscribers.lock().unwrap_or_else(|p| p.into_inner());
    guard.retain(|sub| {
        if sub.alerts_only && evt_type != "alert" {
            return true;
        }
        sub.tx.send(evt.clone()).is_ok()
    });
}

fn publish_record(state: &AppState, record: AlertRecord, action: &str, snapshot: bool, force_alert: bool) {
    let mut meta = serde_json::Map::new();
    if !action.is_empty() {
        meta.insert("action".into(), json!(action));
    }
    if snapshot {
        meta.insert("snapshot".into(), json!(true));
    }
    broadcast(
        state,
        json!({"type": "record", "data": record, "meta": meta}),
    );
    if !snapshot && (force_alert || may_trigger(&record, state)) {
        broadcast(state, json!({"type": "alert", "data": record}));
    }
}

fn choose_endpoint(source: &SourceDescriptor) -> Option<String> {
    source
        .endpoints
        .iter()
        .find(|e| e.purpose == "events" && e.tier == "primary")
        .or_else(|| source.endpoints.iter().find(|e| e.purpose == "events"))
        .map(|e| e.url.clone())
}

fn poll_source_once(state: &Arc<AppState>, source: &SourceDescriptor) -> Result<(usize, i64), String> {
    let raw_url = choose_endpoint(source).ok_or_else(|| "no events endpoint configured".to_string())?;
    let window_start = iso_from_ms(now_ms() - 3_600_000);
    let url = raw_url.replace("{window_start_iso}", &window_start);
    let timeout = if source.poll.timeout_s > 0.0 {
        source.poll.timeout_s
    } else {
        30.0
    };
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs_f64(timeout))
        .user_agent("VREM-server/0.2 (+https://github.com/xdfkenny/VREM-v2)")
        .build();
    let response = agent.get(&url).call().map_err(|e| e.to_string())?;
    let body: Value = response.into_json().map_err(|e| format!("invalid JSON: {e}"))?;
    let features = body
        .get("features")
        .and_then(|f| f.as_array())
        .cloned()
        .unwrap_or_default();
    let now = now_ms();
    let mut newest_datum_ms = 0i64;
    let mut ingested = 0usize;
    for feature in &features {
        let ctx = NormaliseContext {
            source,
            region: &state.cfg.region,
            geo: &state.geo,
            freshness: "live",
            retrieved_ms: now,
        };
        if let Ok(record) = normalise_feature(feature, &ctx) {
            if let Some(t) = parse_iso_ms(&record.event.origin_time_utc) {
                if t > newest_datum_ms {
                    newest_datum_ms = t;
                }
            }
            let outcome = state.store.ingest(record);
            if outcome.action != "unchanged" && !outcome.age_suppressed {
                publish_record(state, outcome.record.clone(), outcome.action, false, false);
            }
            ingested += 1;
        }
    }
    let mut guard = state.health.lock().unwrap_or_else(|p| p.into_inner());
    let h = guard.entry(source.source_id.clone()).or_default();
    h.on_success(now, newest_datum_ms, (source.freshness.stale_after_s * 1000.0) as i64);
    drop(guard);
    broadcast(
        state,
        json!({"type": "health", "data": state.health_views(now)}),
    );
    Ok((ingested, newest_datum_ms))
}

pub fn spawn_pollers(state: Arc<AppState>) {
    for source in state
        .cfg
        .registry
        .sources
        .iter()
        .filter(|s| s.enabled && s.kind == "event-catalogue")
        .cloned()
    {
        let st = Arc::clone(&state);
        thread::spawn(move || loop {
            let now = now_ms();
            match poll_source_once(&st, &source) {
                Ok((n, _)) => println!(
                    "{} [{}] poll ok: {} feature(s)",
                    iso_now(),
                    source.source_id,
                    n
                ),
                Err(e) => {
                    let mut guard = st.health.lock().unwrap_or_else(|p| p.into_inner());
                    let h = guard.entry(source.source_id.clone()).or_default();
                    h.on_failure(now, (source.freshness.offline_after_s * 1000.0) as i64);
                    eprintln!("{} [{}] poll failed: {e}", iso_now(), source.source_id);
                    drop(guard);
                    broadcast(
                        &st,
                        json!({"type": "health", "data": st.health_views(now)}),
                    );
                }
            }
            let interval = source.poll.interval_s.max(1.0);
            thread::sleep(Duration::from_secs_f64(interval));
        });
    }
    // Health ticks even when no poll completes: staleness is a clock property.
    let st = Arc::clone(&state);
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(30));
        let now = now_ms();
        {
            let mut guard = st.health.lock().unwrap_or_else(|p| p.into_inner());
            let lookup: HashMap<String, (i64, i64)> = st
                .cfg
                .registry
                .sources
                .iter()
                .map(|s| {
                    (
                        s.source_id.clone(),
                        (
                            (s.freshness.stale_after_s * 1000.0) as i64,
                            (s.freshness.offline_after_s * 1000.0) as i64,
                        ),
                    )
                })
                .collect();
            for (id, h) in guard.iter_mut() {
                if let Some((stale, offline)) = lookup.get(id) {
                    h.tick(now, *stale, *offline);
                }
            }
        }
        broadcast(&st, json!({"type": "health", "data": st.health_views(now)}));
    });
}

/// Replay a saved GeoJSON feed through the real ingest path (deterministic).
pub fn replay_feed(state: &Arc<AppState>, path: &Path) -> Result<usize, String> {
    let text = fs::read_to_string(path).map_err(|e| format!("read {}: {e}", path.display()))?;
    let feed: Value = serde_json::from_str(&text).map_err(|e| format!("parse feed: {e}"))?;
    let features = feed
        .get("features")
        .and_then(|f| f.as_array())
        .cloned()
        .unwrap_or_default();
    let source = state
        .cfg
        .registry
        .sources
        .iter()
        .find(|s| s.source_id == "usgs")
        .or_else(|| state.cfg.registry.sources.iter().find(|s| s.enabled))
        .ok_or_else(|| "no source available for replay".to_string())?;
    let now = now_ms();
    let mut count = 0usize;
    for feature in &features {
        let ctx = NormaliseContext {
            source,
            region: &state.cfg.region,
            geo: &state.geo,
            freshness: "live",
            retrieved_ms: now,
        };
        let record = match normalise_feature(feature, &ctx) {
            Ok(r) => r,
            Err(reason) => {
                println!("{} replay skip: {}", iso_now(), reason.as_str());
                continue;
            }
        };
        let outcome = state.store.ingest(record);
        publish_record(state, outcome.record, "", true, true);
        count += 1;
    }
    // Health view for replay: mark the source live so snapshots include it.
    let mut guard = state.health.lock().unwrap_or_else(|p| p.into_inner());
    let h = guard.entry(source.source_id.clone()).or_default();
    h.last_success_ms = now;
    h.newest_datum_ms = now;
    h.state = "live".into();
    Ok(count)
}

pub fn run_server(state: Arc<AppState>, host: &str, port: u16) -> io::Result<()> {
    let listener = TcpListener::bind((host, port))?;
    println!(
        "{} {} v{} listening on {}:{} — {} sources, {} records held",
        iso_now(),
        SERVER_NAME,
        SERVER_VERSION,
        host,
        port,
        state.cfg.registry.sources.len(),
        state.store.len()
    );
    for stream in listener.incoming() {
        match stream {
            Ok(stream) => {
                let st = Arc::clone(&state);
                thread::spawn(move || {
                    if let Err(e) = handle_connection(st, stream) {
                        if e.kind() != io::ErrorKind::BrokenPipe && e.kind() != io::ErrorKind::ConnectionReset {
                            eprintln!("{} connection error: {e}", iso_now());
                        }
                    }
                });
            }
            Err(e) => eprintln!("{} accept error: {e}", iso_now()),
        }
    }
    Ok(())
}

fn handle_connection(state: Arc<AppState>, mut stream: TcpStream) -> io::Result<()> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(15)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));
    let req = match read_request(&mut stream)? {
        Some(r) => r,
        None => return Ok(()),
    };
    let head_only = req.method == "HEAD";
    if req.method == "OPTIONS" {
        let resp = Response::new(204, vec![])
            .header("access-control-allow-origin", "*")
            .header("access-control-allow-methods", "GET, POST, OPTIONS")
            .header("access-control-allow-headers", "content-type, authorization");
        return write_response(&mut stream, &resp, false);
    }
    if req.path == "/stream" && req.method == "GET" {
        return serve_sse(&state, &mut stream, &req, false);
    }
    if req.path == "/alerts" && req.method == "GET" {
        return serve_sse(&state, &mut stream, &req, true);
    }
    let resp = dispatch(&state, &req);
    write_response(&mut stream, &resp, head_only)
}

fn serve_sse(state: &Arc<AppState>, stream: &mut TcpStream, req: &Request, alerts_only: bool) -> io::Result<()> {
    let last_event_id = req.headers.get("last-event-id").cloned();
    let _ = last_event_id;
    stream.write_all(
        b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncache-control: no-cache, no-transform\r\nconnection: keep-alive\r\nx-accel-buffering: no\r\n\r\n",
    )?;
    stream.flush()?;
    let _ = stream.set_write_timeout(Some(Duration::from_secs(20)));
    let (tx, rx) = mpsc::channel::<Value>();
    let id = state.sub_counter.fetch_add(1, Ordering::Relaxed);
    {
        let mut guard = state.subscribers.lock().unwrap_or_else(|p| p.into_inner());
        guard.push(SseSub {
            id,
            alerts_only,
            tx,
        });
    }
    if !alerts_only {
        let records: Vec<AlertRecord> = state.store.all().into_iter().take(50).collect();
        for rec in records {
            let evt = json!({"type": "record", "data": rec, "meta": {"snapshot": true}});
            if write_sse(stream, &evt).is_err() {
                remove_sub(state, id);
                return Ok(());
            }
        }
    }
    let health = json!({"type": "health", "data": state.health_views(now_ms())});
    if write_sse(stream, &health).is_err() {
        remove_sub(state, id);
        return Ok(());
    }
    loop {
        match rx.recv_timeout(Duration::from_secs(15)) {
            Ok(evt) => {
                if write_sse(stream, &evt).is_err() {
                    break;
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if stream
                    .write_all(format!(": ping {}\n\n", now_ms()).as_bytes())
                    .and_then(|_| stream.flush())
                    .is_err()
                {
                    break;
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    remove_sub(state, id);
    Ok(())
}

fn remove_sub(state: &AppState, id: u64) {
    let mut guard = state.subscribers.lock().unwrap_or_else(|p| p.into_inner());
    guard.retain(|s| s.id != id);
}

fn write_sse(stream: &mut TcpStream, evt: &Value) -> io::Result<()> {
    let kind = evt.get("type").and_then(|v| v.as_str()).unwrap_or("message");
    let data = serde_json::to_string(evt).unwrap_or_else(|_| "{}".into());
    stream.write_all(format!("event: {kind}\ndata: {data}\n\n").as_bytes())?;
    stream.flush()
}

fn parse_body_json(req: &Request) -> Result<Value, Response> {
    serde_json::from_slice(&req.body).map_err(|e| Response::error(400, "malformed-json", &e.to_string()))
}

fn merge_json(base: &mut Value, overlay: &Value) {
    match (base, overlay) {
        (Value::Object(b), Value::Object(o)) => {
            for (k, v) in o {
                match b.get_mut(k) {
                    Some(existing) if existing.is_object() && v.is_object() => merge_json(existing, v),
                    _ => {
                        b.insert(k.clone(), v.clone());
                    }
                }
            }
        }
        (base, overlay) => *base = overlay.clone(),
    }
}

#[derive(serde::Deserialize)]
struct StationInput {
    #[serde(default)]
    id: Option<String>,
    latitude: f64,
    longitude: f64,
}

fn handle_eew_estimate(state: &AppState, req: &Request) -> Response {
    if req.body.len() > 16 * 1024 * 1024 {
        return Response::error(413, "payload-too-large", "waveform body exceeds 16 MiB");
    }
    let body = match parse_body_json(req) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let sr = body.get("sr_hz").and_then(|v| v.as_f64()).unwrap_or(100.0);
    if !(sr.is_finite() && sr >= 1.0 && sr <= 10_000.0) {
        return Response::error(400, "invalid-sr", "sr_hz must be between 1 and 10000");
    }
    let read_vec = |key: &str, required: bool| -> Result<Vec<f64>, Response> {
        match body.get(key) {
            Some(Value::Array(items)) => {
                let mut out = Vec::with_capacity(items.len());
                for item in items {
                    match item.as_f64() {
                        Some(x) if x.is_finite() => out.push(x),
                        _ => return Err(Response::error(400, "invalid-samples", &format!("{key} must contain finite numbers"))),
                    }
                }
                Ok(out)
            }
            None if !required => Ok(Vec::new()),
            _ => Err(Response::error(400, "missing-samples", &format!("{key} array is required"))),
        }
    };
    let z = match read_vec("z", true) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let n = match read_vec("n", false) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let e = match read_vec("e", false) {
        Ok(v) => v,
        Err(r) => return r,
    };
    if z.len() < 10 {
        return Response::error(400, "too-few-samples", "need at least 10 samples on z");
    }
    if (!n.is_empty() && n.len() != z.len()) || (!e.is_empty() && e.len() != z.len()) {
        return Response::error(400, "channel-length-mismatch", "z, n and e must have the same length");
    }
    let zeros = vec![0.0; z.len()];
    let n_ref: &[f64] = if n.is_empty() { &zeros } else { &n };
    let e_ref: &[f64] = if e.is_empty() { &zeros } else { &e };
    let mut cfg_val = serde_json::to_value(&state.eew_default).unwrap_or_else(|_| json!({}));
    if let Some(overrides) = body.get("config") {
        merge_json(&mut cfg_val, overrides);
    }
    if let Some(station) = body.get("station") {
        if let Ok(st) = serde_json::from_value::<StationInput>(station.clone()) {
            if let Some(obj) = cfg_val.as_object_mut() {
                obj.insert(
                    "station".into(),
                    json!({"id": st.id, "latitude": st.latitude, "longitude": st.longitude}),
                );
            }
        } else {
            return Response::error(400, "invalid-station", "station needs latitude and longitude");
        }
    }
    let cfg: EewConfig = match serde_json::from_value(cfg_val) {
        Ok(c) => c,
        Err(e) => return Response::error(400, "invalid-config", &e.to_string()),
    };
    match analyze_waveform(&z, n_ref, e_ref, sr, cfg) {
        Some(estimate) => Response::json(200, &json!({"ok": true, "detected": true, "estimate": estimate})),
        None => Response::json(200, &json!({"ok": true, "detected": false, "estimate": null})),
    }
}

fn handle_ingest_node(state: &AppState, req: &Request) -> Response {
    if req.body.len() > 256 * 1024 {
        return Response::error(413, "frame-too-large", "node frame exceeds 256 KiB");
    }
    let body = match parse_body_json(req) {
        Ok(v) => v,
        Err(_) => return Response::error(400, "malformed-frame", "body is not JSON"),
    };
    let node_id = body
        .pointer("/node/node_id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if node_id.is_empty() {
        return Response::error(400, "invalid-frame", "node.node_id is required");
    }
    let consent_ok = body
        .pointer("/node/consent/granted")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if !consent_ok {
        return Response::error(400, "consent-missing", "node.consent.granted must be true");
    }
    let now = now_ms();
    let observations = body
        .get("observations")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    let detections = body
        .get("detections")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let trust = if state.nodes.contains_key(&node_id) {
        "observed"
    } else {
        "unregistered"
    };
    if trust != "unregistered" {
        for det in detections {
            if let Some(rec) = detection_record(&node_id, &det, now, &state.cfg.region) {
                let outcome = state.store.insert_detection(rec);
                broadcast(
                    state,
                    json!({
                        "type": "detection",
                        "data": outcome.record,
                        "meta": {"origin": "node", "age_suppressed": outcome.age_suppressed}
                    }),
                );
            }
        }
    }
    Response::json(
        200,
        &json!({
            "status": 200,
            "accepted": true,
            "duplicate": false,
            "node_id": node_id,
            "trust": trust,
            "observations_accepted": observations,
            "received_at_utc": iso_from_ms(now),
        }),
    )
}

fn handle_felt(state: &AppState, req: &Request) -> Response {
    if req.body.len() > 4096 {
        return Response::error(413, "report-too-large", "felt report exceeds 4 KiB");
    }
    let body = match parse_body_json(req) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let obj = match body.as_object() {
        Some(o) => o,
        None => return Response::error(400, "invalid-report", "body must be an object"),
    };
    let nonce = obj.get("nonce").and_then(|v| v.as_str()).unwrap_or("");
    let client_id = obj.get("client_id").and_then(|v| v.as_str()).unwrap_or("");
    let intensity = obj.get("intensity").and_then(|v| v.as_str()).unwrap_or("");
    let bands = ["not-felt", "weak", "light", "moderate", "strong", "severe"];
    if nonce.is_empty() || client_id.is_empty() || !bands.contains(&intensity) {
        return Response::error(400, "invalid-report", "nonce, client_id and a valid intensity band are required");
    }
    state.felt_count.fetch_add(1, Ordering::Relaxed);
    if obj.get("location").is_some() {
        state.felt_placed.fetch_add(1, Ordering::Relaxed);
    }
    // Felt reports are observations, never alerts. Broadcast them under their
    // own event name; the full municipio aggregate lives in the Bun NET and
    // the PWA still renders basic totals from this server.
    broadcast(
        state,
        json!({
            "type": "felt",
            "data": {"nonce": nonce, "client_id": client_id, "intensity": intensity, "received_at_utc": iso_now()}
        }),
    );
    Response::json(
        200,
        &json!({"status": 200, "accepted": true, "received_at_utc": iso_now()}),
    )
}

fn dispatch(state: &Arc<AppState>, req: &Request) -> Response {
    let method = req.method.as_str();
    let path = req.path.as_str();
    match (method, path) {
        ("GET", "/health") => Response::json(
            200,
            &json!({
                "ok": true,
                "server": SERVER_NAME,
                "version": SERVER_VERSION,
                "booted_at": iso_from_ms(state.booted_ms),
                "sources": state.health_views(now_ms()),
                "eew": {
                    "model_ref": "vrem-eew-e3ws-physics@2",
                    "endpoint": "POST /eew/estimate",
                    "native": true,
                },
            }),
        ),
        ("GET", "/records") => {
            let limit = req
                .query
                .get("limit")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(50)
                .min(500);
            let records: Vec<AlertRecord> = state.store.all().into_iter().take(limit).collect();
            Response::json(200, &json!({"records": records}))
        }
        ("POST", "/eew/estimate") | ("POST", "/eew/analyze") => handle_eew_estimate(state, req),
        ("GET", "/eew/info") => Response::json(
            200,
            &json!({
                "name": "VREM native single-station EEW",
                "model_ref": "vrem-eew-e3ws-physics@2",
                "method": "STA/LTA + AIC pick; Pd/PGV/PGA/tau_c/tau_p; 3C polarization; tau_c magnitude; PGA attenuation inversion; spherical epicentre",
                "window_s": state.eew_default.window_s,
                "magnitude_uncalibrated": true,
                "depth_assumed_default_km": state.eew_default.depth_assumed_km,
                "accepted_body": {
                    "sr_hz": "sample rate (default 100)",
                    "z": "vertical acceleration samples m/s^2 (required)",
                    "n": "north acceleration samples m/s^2 (optional, zeros if omitted)",
                    "e": "east acceleration samples m/s^2 (optional, zeros if omitted)",
                    "station": {"latitude": "deg", "longitude": "deg", "id": "optional"},
                    "config": "optional partial EewConfig overrides",
                },
                "reproduce_benchmark": "cargo test --manifest-path server/Cargo.toml -- --nocapture",
            }),
        ),
        ("POST", "/ingest/node") => handle_ingest_node(state, req),
        ("GET", "/node/health") => Response::json(200, &json!({"nodes": [], "outages": []})),
        ("GET", "/node/observations") => Response::json(
            200,
            &json!({
                "node_id": req.query.get("node_id"),
                "coverage": "unknown",
                "observations": [],
            }),
        ),
        ("POST", "/felt") => handle_felt(state, req),
        ("GET", "/felt/aggregate") => Response::json(
            200,
            &json!({
                "half_life_s": 3600,
                "window_s": 21600,
                "generated_for_ms": now_ms(),
                "total_reports": state.felt_count.load(Ordering::Relaxed),
                "placed_reports": state.felt_placed.load(Ordering::Relaxed),
                "places": [],
                "provenance": {"kind": "model", "model_ref": "felt-bedrock@1", "calibrated": false},
            }),
        ),
        ("GET", "/push/health") => Response::json(200, &json!([])),
        ("GET", "/") if state.web_dir.as_ref().map(|d| d.join("index.html").is_file()).unwrap_or(false) => {
            serve_static(state, req)
        }
        ("GET", "/") | ("GET", "/api") => Response::json(
            200,
            &json!({
                "name": "VREM-NET (Rust)",
                "version": SERVER_VERSION,
                "registry_version": state.cfg.registry.registry_version,
                "region": state.cfg.region.name,
                "endpoints": [
                    "/stream (SSE: record|alert|health|detection)",
                    "/alerts (SSE: alert only)",
                    "/records?limit=50",
                    "/health",
                    "POST /eew/estimate (native single-station EEW)",
                    "GET /eew/info",
                    "POST /ingest/node",
                    "/node/health",
                    "/node/observations?node_id=",
                    "POST /felt",
                    "/felt/aggregate",
                    "/push/health"
                ],
                "rule": "N clients must never become N upstream requests (D1)",
            }),
        ),
        ("GET", _) | ("HEAD", _) => serve_static(state, req),
        _ => Response::error(404, "not-found", "route not found"),
    }
}

fn content_type_for(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "webmanifest" => "application/manifest+json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "ico" => "image/x-icon",
        "txt" => "text/plain; charset=utf-8",
        "xml" => "application/xml; charset=utf-8",
        "wasm" => "application/wasm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "woff2" => "font/woff2",
        "map" => "application/json",
        _ => "application/octet-stream",
    }
}

fn file_response(path: &Path, cache_control: &str) -> Response {
    match fs::read(path) {
        Ok(bytes) => Response::new(200, bytes)
            .header("content-type", content_type_for(path))
            .header("cache-control", cache_control)
            .header("x-content-type-options", "nosniff"),
        Err(_) => Response::error(404, "not-found", "file not found"),
    }
}

fn safe_join(base: &Path, request_path: &str) -> Option<PathBuf> {
    let clean = request_path.trim_start_matches('/');
    for part in clean.split('/') {
        if part == ".." || part.contains('\\') {
            return None;
        }
    }
    let candidate = base.join(clean);
    if candidate.starts_with(base) {
        Some(candidate)
    } else {
        None
    }
}

fn serve_static(state: &AppState, req: &Request) -> Response {
    let path = req.path.as_str();
    if let Some(name) = path.strip_prefix("/data/") {
        if !name.ends_with(".json") || name.contains('/') || name.contains("..") {
            return Response::error(404, "not-found", "invalid data file");
        }
        return file_response(&state.root.join("data").join(name), "public, max-age=300");
    }
    let Some(web_dir) = &state.web_dir else {
        if path == "/" {
            return Response::json(200, &json!({"name": "VREM-NET (Rust)", "version": SERVER_VERSION}));
        }
        return Response::error(404, "not-found", "no web bundle mounted");
    };
    let rel = if path == "/" { "index.html" } else { path.trim_start_matches('/') };
    let Some(file) = safe_join(web_dir, rel) else {
        return Response::error(400, "invalid-path", "bad path");
    };
    if file.is_file() {
        let cache = if rel.starts_with("assets/") {
            "public, max-age=31536000, immutable"
        } else if rel == "sw.js" || rel == "index.html" || rel.ends_with(".webmanifest") {
            "no-cache, no-store, must-revalidate"
        } else {
            "public, max-age=3600"
        };
        return file_response(&file, cache);
    }
    // SPA fallback for extension-less navigation routes.
    if !rel.contains('.') {
        let index = web_dir.join("index.html");
        if index.is_file() {
            return file_response(&index, "no-cache, no-store, must-revalidate");
        }
    }
    Response::error(404, "not-found", "file not found")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state() -> Arc<AppState> {
        let root = PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/.."));
        AppState::load(root, None).unwrap()
    }

    #[test]
    fn health_states_transition() {
        let mut h = Health::new();
        h.on_success(1_000_000, 999_000, 60_000);
        assert_eq!(h.state, "live");
        h.tick(1_060_000, 60_000, 300_000);
        assert_eq!(h.state, "stale");
        h.tick(1_400_000, 60_000, 300_000);
        assert_eq!(h.state, "offline");
    }

    #[test]
    fn replay_fixture_populates_store_and_snapshot() {
        let st = state();
        let fixture = st.root.join("net/test/fixtures/usgs-2018-carupano.json");
        let n = replay_feed(&st, &fixture).unwrap();
        assert_eq!(n, 1);
        let all = st.store.all();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].event.magnitude.value, 7.3);
    }
}
