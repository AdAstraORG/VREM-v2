//! VREM server library: attenuation, native single-station EEW, feed
//! normalisation, in-memory record store and the HTTP/SSE surface.

pub mod attenuation;
pub mod config;
pub mod eew_math;
pub mod eew_synth;
pub mod feed;
pub mod http;
pub mod server;
pub mod store;
pub mod timeutil;
