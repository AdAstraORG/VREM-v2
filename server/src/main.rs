//! VREM server binary.
//!
//! Usage:
//!   vrem-server [--port 8787] [--host 0.0.0.0] [--root .] [--web-dir <pwa dist>]
//!               [--replay fixtures/usgs-2018-carupano.json] [--no-poll]
//!
//! Environment: VREM_NET_PORT, VREM_NET_HOST, VREM_ROOT, VREM_WEB_DIR,
//! VREM_NO_POLL, VREM_EEW_PGA_LOG10_BIAS, VREM_EEW_DISTANCE_SCALE,
//! VREM_EEW_MAG_BIAS.

use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;

use vrem_server::server::{replay_feed, run_server, spawn_pollers, AppState};

fn arg_value(args: &[String], name: &str) -> Option<String> {
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1))
        .cloned()
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--help" || a == "-h") {
        println!(
            "vrem-server {}\n\nFlags: --port <u16> --host <addr> --root <repo> --web-dir <dist> --replay <geojson> --no-poll",
            env!("CARGO_PKG_VERSION")
        );
        return ExitCode::SUCCESS;
    }
    let root = arg_value(&args, "--root")
        .or_else(|| std::env::var("VREM_ROOT").ok())
        .map(PathBuf::from)
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    let port: u16 = arg_value(&args, "--port")
        .or_else(|| std::env::var("VREM_NET_PORT").ok())
        .and_then(|s| s.parse().ok())
        .unwrap_or(8787);
    let host = arg_value(&args, "--host")
        .or_else(|| std::env::var("VREM_NET_HOST").ok())
        .unwrap_or_else(|| "0.0.0.0".to_string());
    let web_dir = arg_value(&args, "--web-dir")
        .or_else(|| std::env::var("VREM_WEB_DIR").ok())
        .map(PathBuf::from)
        .or_else(|| {
            let candidate = root.join("apps/pc/apps/web/dist");
            if candidate.is_dir() {
                Some(candidate)
            } else {
                let container = root.join("web");
                if container.is_dir() {
                    Some(container)
                } else {
                    None
                }
            }
        });
    let replay_path = arg_value(&args, "--replay");
    let no_poll = args.iter().any(|a| a == "--no-poll")
        || std::env::var("VREM_NO_POLL").map(|v| v == "1" || v == "true").unwrap_or(false);

    let state: Arc<AppState> = match AppState::load(root.clone(), web_dir) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("vrem-server: failed to load config from {}: {e}", root.display());
            return ExitCode::FAILURE;
        }
    };
    if let Some(file) = replay_path {
        let path = PathBuf::from(&file);
        match replay_feed(&state, &path) {
            Ok(n) => println!(
                "{} replayed {} records from {}",
                vrem_server::timeutil::iso_now(),
                n,
                path.display()
            ),
            Err(e) => {
                eprintln!("vrem-server: replay failed: {e}");
                return ExitCode::FAILURE;
            }
        }
    }
    if !no_poll {
        spawn_pollers(Arc::clone(&state));
    } else {
        println!("{} pollers disabled", vrem_server::timeutil::iso_now());
    }
    match run_server(state, &host, port) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("vrem-server: {e}");
            ExitCode::FAILURE
        }
    }
}
