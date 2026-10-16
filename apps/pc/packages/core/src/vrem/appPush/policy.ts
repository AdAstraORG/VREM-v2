/**
 * The announce policy — what a state-machine announcement means for THIS
 * client's surfaces, as pure functions.
 *
 * The NET already applied its trigger policy (`mayTrigger`) before anything
 * here runs; what the client adds is the docs/push.md §6 discipline, client
 * half:
 *
 *   - an **alert** (TREM status 1 — the stream's `alert` event, or an update
 *     that escalated to one) announces once per record: OS notification (on
 *     desktop) + banner.
 *   - an **advisory** (status 0 — a `record` frame, e.g. a first provisional
 *     report, or a revision) never wakes anyone: the NET did not call it
 *     alert-worthy, and §6 rule 2 says revisions ride the stream. It only
 *     refreshes a banner that is already showing.
 *   - a **cancellation** (status 3) retracts exactly once, and only something
 *     we actually announced — "there is no louder way to say nothing".
 *     Repeating a cancellation announces nothing new.
 *
 * The banner half lives in a reducer so dismissal is representable: a user
 * who closed the banner said "stop showing me THIS event", so an update or a
 * cancellation of that event must not resurrect it — but a NEW event opens a
 * fresh banner, because it is not the event they dismissed.
 */

import { EEW_STATUS } from "../record";
import { renderClientAlert, type ClientAlert } from "./ladder";
import type { AlertRecord } from "../types";

/** One record this client has seen, and what it already announced. */
export interface AnnouncedAlert {
  record: AlertRecord;
  notifiedAlert: boolean;
  notifiedCancel: boolean;
}

export type NotifyAction = "alert" | "cancel" | null;
export type BannerAction = "show" | "update" | "cancel" | "ignore";

export interface AnnounceDecision {
  notify: NotifyAction;
  banner: BannerAction;
}

/**
 * The decision for one announcement. `status` is TREM's how-loudly code
 * (0 warn, 1 alert, 3 cancel — `vrem/record.ts`), which is what the state
 * machine already deduplicated and gated.
 */
export function decideAnnounce(status: number, prior: AnnouncedAlert | undefined): AnnounceDecision {
  if (status === EEW_STATUS.CANCEL) {
    if (!prior || prior.notifiedCancel) return { notify: null, banner: "ignore" };
    // A cancellation retracts an alert (a notification, once) and closes the
    // banner if it is up. A record we never alerted on has nothing to retract.
    return { notify: prior.notifiedAlert ? "cancel" : null, banner: "cancel" };
  }
  if (status === EEW_STATUS.ALERT) {
    // Announce the escalation once; later alert frames of the same record
    // refresh the banner text without another notification.
    if (prior?.notifiedAlert) return { notify: null, banner: "update" };
    return { notify: "alert", banner: "show" };
  }
  // Advisory: never a notification; refresh only a banner that is showing.
  return { notify: null, banner: prior ? "update" : "ignore" };
}

/** The words for one decision — the contract grammar, at the decision's kind. */
export function renderFor(decision: AnnounceDecision, record: AlertRecord): ClientAlert {
  return renderClientAlert(record, decision.notify === "cancel" ? "cancel" : "alert");
}

// --- the banner reducer -------------------------------------------------------

export interface BannerView {
  visible: boolean;
  recordId: string | null;
  title: string;
  body: string;
  priority: number;
  glyph: string;
  cancelled: boolean;
}

export const EMPTY_BANNER: BannerView = {
  visible: false,
  recordId: null,
  title: "",
  body: "",
  priority: 0,
  glyph: "",
  cancelled: false,
};

/** Pure banner transition: (state, decision, rendered) → next state.
 * The visibility rules are the dismissal contract spelled out:
 *   - "show" replaces whatever is showing — the newest alert is the current
 *     threat, and it is not the event the user dismissed.
 *   - "update" and "cancel" only ever touch a banner that is on screen for
 *     the same record; a dismissed or replaced banner stays as the user left
 *     it.
 */
export function applyAnnouncement(state: BannerView, action: BannerAction, rendered: ClientAlert, recordId: string): BannerView {
  switch (action) {
    case "show":
      return { visible: true, recordId, title: rendered.title, body: rendered.body, priority: rendered.priority, glyph: rendered.glyph, cancelled: false };
    case "update":
      if (!state.visible || state.recordId !== recordId) return state;
      return { ...state, title: rendered.title, body: rendered.body, priority: rendered.priority, glyph: rendered.glyph };
    case "cancel":
      if (!state.visible || state.recordId !== recordId) return state;
      return { ...state, title: rendered.title, body: rendered.body, priority: rendered.priority, glyph: rendered.glyph, cancelled: true };
    case "ignore":
      return state;
  }
}
