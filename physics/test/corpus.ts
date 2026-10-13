/**
 * The shared attenuation corpus, parsed.
 *
 * This lives apart from `gen-golden.ts` on purpose. The generator has a
 * top-level `writeFile`, so importing anything from it runs the whole thing --
 * meaning a test that imported the parser would silently rewrite the golden
 * file it was about to assert against, and a suite that regenerates its own
 * fixtures cannot fail for the reason anyone would expect it to.
 *
 * That is not hypothetical: it produced a failure in `alert-engine.test.ts`,
 * in a different file entirely, that reproduced maybe one run in thirty and
 * vanished when the file was run alone.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

export interface CorpusCase {
  name: string;
  epLat: number;
  epLon: number;
  ptLat: number;
  ptLon: number;
  depthKm: number;
  magW: number;
}

export const FIXTURES_DIR = path.join(import.meta.dir, "fixtures");

/**
 * Parse the corpus shared with `seismology.rs`.
 *
 * Whitespace-separated with `#` comments, because the Rust side reads the same
 * bytes with `split_whitespace` and no serde dependency. Keep it that way: the
 * whole point is that both implementations are held to one file.
 */
export function parseCorpus(text: string): CorpusCase[] {
  const cases: CorpusCase[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const f = line.split(/\s+/);
    if (f.length !== 7) {
      throw new Error(`corpus line has ${f.length} fields, expected 7: ${line}`);
    }
    const c: CorpusCase = {
      name: f[0],
      epLat: Number(f[1]),
      epLon: Number(f[2]),
      ptLat: Number(f[3]),
      ptLon: Number(f[4]),
      depthKm: Number(f[5]),
      magW: Number(f[6]),
    };
    for (const [k, v] of Object.entries(c)) {
      if (k !== "name" && !Number.isFinite(v as number)) {
        throw new Error(`corpus line has a non-numeric ${k}: ${line}`);
      }
    }
    cases.push(c);
  }
  if (cases.length === 0) throw new Error("corpus is empty");
  return cases;
}

export function loadCorpus(): CorpusCase[] {
  return parseCorpus(readFileSync(path.join(FIXTURES_DIR, "attenuation-corpus.tsv"), "utf8"));
}

export interface GoldenRow {
  name: string;
  epicentralKm: number;
  hypocentralKm: number;
  pga: number;
  shindo: number;
  usedPgvBranch: boolean;
}

export function loadGolden(): GoldenRow[] {
  return readFileSync(path.join(FIXTURES_DIR, "attenuation-golden.tsv"), "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => {
      const f = l.split(/\s+/);
      if (f.length !== 6) {
        throw new Error(`golden line has ${f.length} fields, expected 6: ${l}`);
      }
      const row = {
        name: f[0],
        epicentralKm: Number(f[1]),
        hypocentralKm: Number(f[2]),
        pga: Number(f[3]),
        shindo: Number(f[4]),
        usedPgvBranch: f[5] === "1",
      };
      for (const [k, v] of Object.entries(row)) {
        if (k !== "name" && k !== "usedPgvBranch" && !Number.isFinite(v as number)) {
          throw new Error(`golden line has a non-numeric ${k}: ${l}`);
        }
      }
      return row;
    });
}