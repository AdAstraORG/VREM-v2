/**
 * Deterministic upstream for the app-push LIVE visual QA.
 *
 * The client drops any record whose origin is older than 240 s, and the NET
 * replays a file only at boot — which a reconnecting page loses the race
 * against. So the live proof does not replay: it POLLS. This process stands
 * in for USGS and flips its answer once:
 *
 *   t=0 … FLIP_MS   empty feed  (the NET boots, the page connects, all quiet)
 *   t≥FLIP_MS       one Carúpano-shaped M7.3 whose origin is NOW
 *
 * The ETag changes with the flip, so the poller takes the full body, the
 * normaliser makes a record, `mayTrigger` passes, and the alert broadcasts to
 * every connected client — the exact live path, with only the upstream
 * swapped. Everything downstream is production code.
 *
 * Run (from anywhere):  bun run probes/screens/app-push-fake-usgs.ts [port]
 * The runner (tool-assisted, not committed) points a TEMP copy of the NET's
 * config/sources.json at http://127.0.0.1:<port>/all_hour.geojson with a 5 s
 * interval, so the flip lands within one poll of the flip moment.
 */
import { mkdirSync, writeFileSync } from "node:fs";

const port = Number(process.argv[2] ?? process.env["FAKE_USGS_PORT"] ?? 8791);
const flipMs = Number(process.env["FAKE_USGS_FLIP_MS"] ?? 15_000);
const startedAt = Date.now();

function feature(): unknown {
  // The client expires records at 240 s of origin age; the event is born 20 s
  // ago at flip time and stays fresh for the whole shot.
  const originMs = Date.now() - 20_000;
  return {
    id: "us6000apppush",
    properties: {
      mag: 7.3,
      magType: "mww",
      time: originMs,
      place: "43 km NNE of Carupano, Venezuela",
      status: "reviewed",
      type: "earthquake",
    },
    geometry: { coordinates: [-62.9019, 10.7731, 146.8] },
  };
}

const server = Bun.serve({
  port,
  fetch(req) {
    const flipped = Date.now() - startedAt >= flipMs;
    const body = JSON.stringify(flipped ? { type: "FeatureCollection", features: [feature()] } : { type: "FeatureCollection", features: [] });
    return new Response(body, {
      headers: {
        "content-type": "application/json",
        // A different validator per phase: the flip must be a full fetch, not
        // a 304.
        etag: flipped ? '"apppush-alive"' : '"apppush-empty"',
      },
    });
  },
});

// The runner tails this file to know when the flip has landed.
mkdirSync("probes/screens", { recursive: true });
writeFileSync("probes/screens/app-push-fake-usgs.state", `${server.port} ${startedAt} ${flipMs}\n`);
console.log(`fake USGS on :${port} — flips to the M7.3 feed at t+${flipMs} ms`);
