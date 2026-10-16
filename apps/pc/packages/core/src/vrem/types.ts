/**
 * The NET's own types, re-exported rather than re-declared.
 *
 * The record and health shapes are NOT defined here. They are imported from
 * the server that produces them (`net/src/types.ts`), so a drift between the
 * wire format and this client's understanding of it is a compile error rather
 * than a runtime surprise on a screen whose whole job is to be trustworthy.
 * `web/src/types.ts` states the same rule for the same reason; this is that
 * pattern applied to the PC client.
 *
 * `net/src/types.ts` is read-only to this package and stays that way. When a
 * schema and a type disagree, the schema wins and the type is the bug — so the
 * fix for a drift is in `net/`, never here.
 */
export type {
  AlertRecord,
  DatumFreshness,
  HealthState,
  NodeCoverage,
  NodeHealthView,
  NodeTrust,
  RecordKind,
  RecordStatus,
  ScopeClass,
  SourceHealthView,
  SourceRef,
  SourceRole,
  StreamEvent,
} from "../../../../../../net/src/types";
