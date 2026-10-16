/**
 * The app-push wiring: VREM alert frames → desktop notification + banner.
 *
 * Where it hooks, and why there:
 *
 *   - `rememberAlert` is called by the transport (`features/data/dataHttp.ts`)
 *     for every `eew` frame it dispatches, because the frame still carries the
 *     record there — the ladder needs the record (scope class, provenance,
 *     derived escalations), which TREM's `EewData` has no field for. Remembering
 *     is passive: it decides nothing.
 *   - the announcements themselves are read from the mitt bus
 *     (`EewRelease` / `EewUpdate`), AFTER the state machine has deduplicated
 *     serials, expired old reports and gated authors. Announcing from the
 *     transport instead would re-announce every replayed frame on a
 *     reconnect. `EewCancel` needs no listener of its own: a cancellation
 *     arrives as an update whose status is 3, and a first-seen cancellation is
 *     a release with status 3 — the status is the decision's input, the event
 *     name is not.
 *
 * Failure discipline mirrors the NET-side publisher (docs/push.md §7): the
 * notification sink is fire-and-forget (`sendDesktopNotification` already
 * guards permissions and never throws), and nothing here throws into the bus —
 * `events.ts` would contain it, but a notification that costs the bus an error
 * log per frame is still a defect.
 *
 * In the browser shell there is no OS notification to send
 * (`sendDesktopNotification` no-ops outside Tauri); the banner is the surface,
 * which is why the banner is applied on EVERY shell, not as a Tauri extra.
 */

import { events } from "@/lib/events";
import { createLogger } from "@/lib/logger";
import { sendDesktopNotification } from "@/lib/notificationClient";
import type { EewData } from "@/lib/types";

import type { MappedAlert } from "../record";
import { EEW_STATUS } from "../record";
import { renderClientAlert } from "./ladder";
import { decideAnnounce, renderFor, type AnnouncedAlert } from "./policy";
import { bannerApply } from "./store";

const log = createLogger("app-push");

/** Bounded memory, same bound as `AlertSerial`: a long session cannot grow it
 * without end, and the least-recently-seen record is the one evicted. */
const MAX_REMEMBERED = 256;

const remembered = new Map<string, AnnouncedAlert>();

/** The transport's hook: one frame's mapping, remembered for announce time. */
export function rememberAlert(mapped: MappedAlert): void {
  const id = mapped.eew.id;
  const prior = remembered.get(id);
  remembered.delete(id); // re-insert to keep insertion order = recency
  remembered.set(id, prior ?? { record: mapped.record, notifiedAlert: false, notifiedCancel: false });
  while (remembered.size > MAX_REMEMBERED) {
    const oldest = remembered.keys().next().value;
    if (oldest === undefined) break;
    remembered.delete(oldest);
  }
}

/** The OS-notification sink. A seam, not indirection: tests collect instead of
 * waking the operating system, and nothing else about the path changes. */
let notifySink: (title: string, body: string) => void = (title, body) => void sendDesktopNotification(title, body);

export function setNotifySinkForTests(sink: (title: string, body: string) => void): void {
  notifySink = sink;
}

/** One state-machine announcement through the whole path: decide, notify,
 * banner. Shared by the bus handlers, the preview harness and the tests, so
 * the preview exercises the production path with nothing stubbed but the OS. */
export function announceEew(data: EewData): void {
  const prior = remembered.get(data.id);
  if (!prior) {
    // Defensive: the transport remembers every frame it dispatches, so this
    // means an announcement for a frame this client never saw. Say so rather
    // than render a record we do not have.
    log.warn(`announcement for unknown record ${data.id} — skipped`);
    return;
  }
  const decision = decideAnnounce(data.status, prior);

  if (decision.notify === "alert") {
    const r = renderClientAlert(prior.record, "alert");
    notifySink(`${r.glyph} ${r.title}`, r.body);
    prior.notifiedAlert = true;
    log.info(`notified: ${r.title}`);
  } else if (decision.notify === "cancel") {
    const r = renderClientAlert(prior.record, "cancel");
    notifySink(`${r.glyph} ${r.title}`, r.body);
    prior.notifiedCancel = true;
    log.info(`notified cancellation: ${r.title}`);
  }

  if (decision.banner !== "ignore") {
    const rendered = data.status === EEW_STATUS.CANCEL ? renderClientAlert(prior.record, "cancel") : renderFor(decision, prior.record);
    bannerApply(data.id, decision, prior.record);
    log.debug(`banner ${decision.banner}: ${rendered.title}`);
  }
}

export function initAppPush(): void {
  events.on("EewRelease", ({ data }) => announceEew(data));
  events.on("EewUpdate", ({ data }) => announceEew(data));
}
