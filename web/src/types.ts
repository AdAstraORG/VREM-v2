/** Shared types for the client.
 *
 * The record and health shapes are NOT re-declared here. They are imported
 * from the NET that produces them (`net/src/types.ts`), so a drift between the
 * wire format and the client's understanding of it is a compile error rather
 * than a runtime surprise on a screen whose whole job is to be trustworthy.
 * `net/src/types.ts` is read-only to this package and stays that way. */

export type {
  AlertRecord,
  NodeHealthView,
  SourceHealthView,
  StreamEvent,
  HealthState,
  DatumFreshness,
  SourceRole,
  RecordStatus,
  ScopeClass,
  SourceRef,
} from "../../net/src/types";

/** The app's own language first, the international fallback second.
 *  `docs/legacy-fit.md` §3.2 is the reason this is not `zh-TW`-first: the old
 *  estate shipped Taiwan-facing software with Spanish bolted on. Venezuela is
 *  the product, so `es-VE` is the default and `en-US` is opt-in. */
export type Locale = "es-VE" | "en-US";

/** The four states of `docs/health-model.md`, applied to the client↔NET link.
 *  Same vocabulary as the server-side per-source state machine on purpose:
 *  an operator reading "stale" means the same thing wherever it is printed. */
export type FeedState = "connecting" | "live" | "stale" | "offline";

export interface Point {
  latitude: number;
  longitude: number;
}