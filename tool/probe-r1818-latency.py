#!/usr/bin/env python3
"""R1818 tail-latency probe — INGREDIENTS.md §2.1 / legacy-fit.md §5.4 ("Step 0").

sensor-inventory.md measured AM.R1818's latency by querying the public FDSN
archive with a fixed window and concluded "~55-60 min". slagg's FdsnUpstream
polls the stream *tail*, where latency = the poll interval. If the tail is
seconds, the "phone is our only real-time-capable sensor" premise is wrong.

This probe asks dataselect for three windows on every cycle and logs how much
data comes back:

  tail    [now-20s,  now]        any bytes -> latency <= ~20 s
  near    [now-100s, now-40s]    any bytes -> latency <= ~100 s
  archive [now-3300s, now-3000s] baseline inside the known ~1 h behaviour

Stdlib only. Run for hours before drawing conclusions:

    python tool/probe-r1818-latency.py            # default output ../probes/
"""

import csv
import os
import sys
import time
from datetime import datetime, timedelta, timezone
from urllib import error, request

STATION = "network=AM&station=R1818&channel=EHZ&location=--"
BASE = "https://data.raspberryshake.org/fdsnws/dataselect/1/query"
WINDOWS = {
    "tail": (20, 0),
    "near": (100, 40),
    "archive": (3300, 3000),
}
CYCLE_S = 120
TIMEOUT_S = 30


def probe_window(now: datetime, age_end_s: int, age_start_s: int) -> tuple[str, int]:
    start = (now - timedelta(seconds=age_end_s)).strftime("%Y-%m-%dT%H:%M:%S")
    end = (now - timedelta(seconds=age_start_s)).strftime("%Y-%m-%dT%H:%M:%S")
    url = f"{BASE}?{STATION}&start={start}&end={end}"
    try:
        with request.urlopen(url, timeout=TIMEOUT_S) as resp:
            body = resp.read()
            return resp.status, len(body)
    except error.HTTPError as e:
        # 404/204: no data in the window. That is a measurement, not a failure.
        return e.code, 0
    except (error.URLError, TimeoutError, OSError) as e:
        print(f"network error: {e}", file=sys.stderr, flush=True)
        return "error", -1


def main() -> None:
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
        os.path.dirname(__file__), "..", "..", "probes", "r1818-latency.csv")
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    new_file = not os.path.exists(out)
    print(f"probing AM.R1818 every {CYCLE_S}s -> {out}", flush=True)
    with open(out, "a", newline="") as f:
        w = csv.writer(f)
        if new_file:
            w.writerow(["utc", *sum(([f"{k}_status", f"{k}_bytes"] for k in WINDOWS), [])])
        f.flush()
        while True:
            now = datetime.now(timezone.utc)
            row = [now.strftime("%Y-%m-%dT%H:%M:%SZ")]
            for key, (age_end, age_start) in WINDOWS.items():
                status, nbytes = probe_window(now, age_end, age_start)
                row += [status, nbytes]
                time.sleep(2)  # be polite between windows
            w.writerow(row)
            f.flush()
            print(" ".join(map(str, row)), flush=True)
            time.sleep(CYCLE_S)


if __name__ == "__main__":
    main()
