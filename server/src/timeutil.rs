//! Minimal UTC time helpers (no chrono dependency).

use std::time::{SystemTime, UNIX_EPOCH};

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Howard Hinnant's civil-from-days + days-from-civil. Pure integer math, UTC.
pub fn iso_from_ms(ms: i64) -> String {
    let ms_part = ms.rem_euclid(1000);
    let secs = ms.div_euclid(1000);
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    let (y, m, d) = civil_from_days(days);
    let hh = sod / 3600;
    let mm = (sod % 3600) / 60;
    let ss = sod % 60;
    format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}.{ms_part:03}Z")
}

pub fn iso_now() -> String {
    iso_from_ms(now_ms())
}

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let y = if m <= 2 { y + 1 } else { y };
    (y, m, d)
}

fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let mp = if m > 2 { m - 3 } else { m + 9 } as u64;
    let doy = (153 * mp + 2) / 5 + d as u64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe as i64 - 719_468
}

/// Parse ISO-8601 `YYYY-MM-DDTHH:MM:SS[.fff]Z` (also +00:00) to epoch ms.
pub fn parse_iso_ms(s: &str) -> Option<i64> {
    let s = s.trim();
    if s.len() < 20 {
        return None;
    }
    let y: i64 = s[0..4].parse().ok()?;
    let mo: u32 = s[5..7].parse().ok()?;
    let d: u32 = s[8..10].parse().ok()?;
    let hh: i64 = s[11..13].parse().ok()?;
    let mm: i64 = s[14..16].parse().ok()?;
    let ss: i64 = s[17..19].parse().ok()?;
    let rest = &s[19..];
    let mut frac_ms = 0i64;
    if let Some(stripped) = rest.strip_prefix('.') {
        let digits: String = stripped.chars().take_while(|c| c.is_ascii_digit()).collect();
        if !digits.is_empty() {
            let mut padded = digits.clone();
            while padded.len() < 3 {
                padded.push('0');
            }
            frac_ms = padded[..3].parse().unwrap_or(0);
        }
    }
    let days = days_from_civil(y, mo, d);
    Some(days * 86_400_000 + hh * 3_600_000 + mm * 60_000 + ss * 1000 + frac_ms)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn epoch_and_iso_round_trip() {
        let ms = 1_534_887_107_600i64; // 2018-08-21T21:31:47.600Z
        assert_eq!(iso_from_ms(ms), "2018-08-21T21:31:47.600Z");
        assert_eq!(parse_iso_ms("2018-08-21T21:31:47.600Z").unwrap(), ms);
        assert_eq!(parse_iso_ms("2020-02-29T00:00:00Z").unwrap(), 1_582_934_400_000);
    }

    #[test]
    fn now_is_sane() {
        assert!(now_ms() > 1_700_000_000_000);
        assert!(parse_iso_ms(&iso_now()).unwrap() > 1_700_000_000_000);
    }
}
