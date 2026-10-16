// tool/replay/verify.ts — verify the replay/verification catalog end to end.
//
// The catalog (data/replay/catalog.json) holds curated upstream responses with
// provenance. This script is the one command that proves the claim: for every
// entry it
//   1. checks the provenance — sha256 of the saved bytes, the required fields,
//      the source's existence in the registry, and honest validators (an ETag
//      or Last-Modified recorded, or a note saying why both are absent);
//   2. replays the feed through the NET's REAL --replay path and captures what
//      the NET would have said, then compares it byte-for-byte against the
//      entry's golden once run-stamps are normalised.
//
// Usage:
//   bun tool/replay/verify.ts             verify (the gate's command)
//   bun tool/replay/verify.ts --update    rebuild the goldens — review the diff
//                                         like code; it is a published claim.
//
// How the replay is observed (the harness, stated so nobody has to guess):
//   - net/src/index.ts is imported IN-PROCESS with "--replay <feed>" pushed
//     onto argv — that module-scope block is the seam itself, not a copy.
//   - The harness fetch is LOOPBACK-ONLY. Two reasons: a live upstream could
//     interleave its own records into the store (pollers run at boot), and the
//     booted NET carries a real push publisher whose fallback is the PUBLIC
//     ntfy.sh — a gate run must never publish anything. With loopback-only,
//     the store holds exactly what the replay put there.
//   - GET /records returns store.all(), i.e. exactly the replay's product
//     (probed: bun's fetch client stalls reading the open-ended /stream SSE);
//     the tap on the seam's own "replayed N records" line and
//     mayTrigger (imported from the same module, evaluated with the seam's
//     isLive=()=>true) close the loop on record and alert counts.
//   - Normalisation blanks what a run manufactures — record_id (a random
//     UUID) and the retrieved/issued stamps — leaving what the event itself
//     determines. That residual is what the golden pins.
//
// Exit 0 = every check green; exit 1 = any failure. Never fixes anything.
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..", "..");
const CATALOG = join(ROOT, "data", "replay", "catalog.json");
const UPDATE = process.argv.includes("--update");

let pass = 0;
let fail = 0;
const ok = (what: string) => {
  console.log(`  ok   ${what}`);
  pass++;
};
const bad = (what: string, why?: string) => {
  console.log(`  FAIL ${what}${why ? ` — ${why}` : ""}`);
  fail++;
};
const expect = (cond: boolean, what: string, why?: string) => (cond ? ok(what) : bad(what, why));

// --- the harness seams (minimal, documented above) ---------------------------
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (loopbackOnly(href)) return realFetch(input, init);
  throw new Error(`replay-verify: network is loopback-only by design (blocked ${href})`);
}) as typeof fetch;
function loopbackOnly(url: string): boolean {
  const h = new URL(url).hostname;
  return h === "127.0.0.1" || h === "localhost" || h === "[::1]";
}

const VOLATILE = new Set(["record_id", "retrieved_at_utc", "issued_at_utc"]);
function normalise(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(normalise);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      out[k] = VOLATILE.has(k) ? "" : normalise(val);
    }
    return out;
  }
  return v;
}

function freePort(): number {
  for (;;) {
    const p = 20000 + Math.floor(Math.random() * 20000);
    try {
      const s = Bun.listen({ hostname: "127.0.0.1", port: p, socket: { data() {}, close() {}, error() {} } });
      s.stop(true);
      return p;
    } catch {
      /* port taken, try another */
    }
  }
}

// --- read the catalog ---------------------------------------------------------
if (!(await Bun.file(CATALOG).exists())) {
  console.error(`replay-verify: no catalog at ${CATALOG}`);
  process.exit(1);
}
const catalog = (await Bun.file(CATALOG).json()) as {
  catalog_version: number;
  entries: Array<Record<string, unknown>>;
};
console.log(`replay-verify: catalog v${catalog.catalog_version}, ${catalog.entries.length} entr(ies)`);

const registry = (await Bun.file(join(ROOT, "config", "sources.json")).json()) as {
  sources: Array<{ source_id: string }>;
};
const registryIds = new Set(registry.sources.map((s) => s.source_id));

for (const e of catalog.entries) {
  const entry = e as {
    event_id: string;
    source_id: string;
    upstream_url: string;
    fetched_at_utc: string;
    feed: string;
    provenance: string;
    golden: string;
    expect: { records: number; alerts: number };
  };
  console.log(`\n== ${entry.event_id} (${entry.source_id}) ==`);
  const feedAbs = join(ROOT, "data", "replay", entry.feed);
  const provAbs = join(ROOT, "data", "replay", entry.provenance);
  const goldenAbs = join(ROOT, "data", "replay", entry.golden);

  // --- 1. provenance ---------------------------------------------------------
  const feedBytes = new Uint8Array(await Bun.file(feedAbs).arrayBuffer());
  const sha = createHash("sha256").update(feedBytes).digest("hex");
  expect(sha.length === 64, "feed readable and hashed");
  if (!(await Bun.file(provAbs).exists())) {
    bad("provenance.json exists", provAbs);
    continue;
  }
  const prov = (await Bun.file(provAbs).json()) as Record<string, any>;
  expect(prov.event_id === entry.event_id, "provenance event_id matches the catalog");
  expect(prov.source_id === entry.source_id, "provenance source_id matches the catalog");
  expect(prov.upstream_url === entry.upstream_url, "provenance upstream_url matches the catalog");
  expect(prov.fetched_at_utc === entry.fetched_at_utc, "provenance fetched_at_utc matches the catalog");
  expect(!Number.isNaN(Date.parse(prov.fetched_at_utc ?? "x")), "fetched_at_utc parses as an instant");
  expect(sha === prov.sha256, "sha256(feed) equals the recorded provenance hash", `${sha} vs ${prov.sha256}`);
  expect(registryIds.has(entry.source_id), "source_id exists in config/sources.json");
  expect(String(entry.upstream_url).startsWith("https://"), "upstream_url is https");
  expect(
    typeof prov.etag === "string" || typeof prov.last_modified === "string" ||
      (typeof prov.validators_note === "string" && prov.validators_note.length > 0),
    "validators recorded, or their absence explained",
  );
  const feed = (await Bun.file(feedAbs).json()) as { type?: string; features?: unknown[] };
  expect(feed.type === "FeatureCollection" && Array.isArray(feed.features) && feed.features.length > 0,
    "feed is a non-empty FeatureCollection");

  // --- 2. the real replay ----------------------------------------------------
  const port = freePort();
  let replayedCount = -1;
  const origLog = console.log;
  console.log = (...a: unknown[]) => {
    const m = /replayed (\d+) records/.exec(a.join(" "));
    if (m) replayedCount = Number(m[1]);
    origLog(...a);
  };
  process.env.VREM_NET_PORT = String(port);
  delete process.env.VREM_P2P_SEEDS;
  process.argv.push("--replay", feedAbs);
  const net = await import("file:///" + join(ROOT, "net", "src", "index.ts").replace(/\\/g, "/"));
  console.log = origLog;
  expect(typeof replayedCount === "number" && replayedCount >= 0,
    "the NET's --replay seam ran (its own completion line was seen)");

  // What the NET said is what its store holds: loopback-only fetch keeps the
  // boot-time pollers from adding anything, so store.all() is exactly the
  // replay's product. GET /records serves store.all() as plain JSON — the
  // same data the /stream snapshot sends, chosen over SSE deliberately: probed
  // for real, bun's fetch client does not deliver the snapshot frames of a
  // never-ending event-stream response (the read hangs until the server's
  // idle timeout resets the socket). /records cannot hang.
  const res = await realFetch(`http://127.0.0.1:${port}/records?limit=500`);
  expect(!!res.ok, "GET /records on the booted NET");
  const body = (await res.json()) as { records: any[] };
  const snapshotRecords: any[] = body.records ?? [];
  expect(Array.isArray(body.records), "GET /records returns the record array");
  expect(replayedCount === (snapshotRecords?.length ?? -1),
    "the seam's own count equals the snapshot's record count", `seam=${replayedCount} snapshot=${snapshotRecords?.length}`);
  expect(snapshotRecords.length === entry.expect.records,
    "record count matches the catalog's expectation", `got ${snapshotRecords.length}, expect ${entry.expect.records}`);

  const normalised = snapshotRecords.map(normalise);
  let alerting = 0;
  for (const r of snapshotRecords) {
    // The seam evaluates mayTrigger(record, () => true) in replay mode; this
    // is the same imported function with the same argument.
    if (net.mayTrigger(r as never, () => true)) alerting++;
  }
  expect(alerting === entry.expect.alerts,
    "alert decisions match the catalog's expectation (mayTrigger, isLive=()=>true)",
    `got ${alerting}, expect ${entry.expect.alerts}`);

  // --- 3. the golden ----------------------------------------------------------
  const goldenPayload = { normalised_by: "tool/replay/verify.ts", records: normalised };
  if (UPDATE) {
    await Bun.write(goldenAbs, JSON.stringify(goldenPayload, null, 2) + "\n");
    ok(`golden written (${normalised.length} record(s)) — review the diff like code`);
  } else {
    if (!(await Bun.file(goldenAbs).exists())) {
      bad("golden exists", `${goldenAbs} — run with --update after reviewing the normalised records`);
    } else {
      const golden = (await Bun.file(goldenAbs).json()) as typeof goldenPayload;
      const a = JSON.stringify(golden.records);
      const b = JSON.stringify(normalised);
      const at = [...a].findIndex((ch, i) => ch !== b[i]);
      if (a === b) {
        ok(`golden matches byte-for-byte after run-stamp normalisation (${normalised.length} record(s))`);
      } else {
        bad("golden matches", `diverges at offset ${at} — run with --update ONLY if the change is intended`);
      }
    }
  }
}

console.log("");
if (fail === 0) {
  console.log(`replay-verify: ALL GREEN (${pass} assertions, ${catalog.entries.length} entr(ies))`);
  process.exit(0);
}
console.log(`replay-verify: FAILED (${fail} of ${pass + fail} assertions)`);
process.exit(1);