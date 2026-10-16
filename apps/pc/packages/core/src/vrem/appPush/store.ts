/**
 * The banner store — a framework-free holder for the one banner view, shaped
 * for React's `useSyncExternalStore` (get + subscribe) and for tests that run
 * without a DOM. All transitions go through `applyAnnouncement` (policy.ts);
 * this file only holds the state and tells listeners it moved.
 */

import { applyAnnouncement, EMPTY_BANNER, renderFor, type AnnounceDecision, type BannerView } from "./policy";

let view: BannerView = EMPTY_BANNER;
const listeners = new Set<() => void>();

function set(next: BannerView): void {
  if (next === view) return;
  view = next;
  for (const fn of [...listeners]) fn();
}

/** React `getSnapshot`. */
export function bannerView(): BannerView {
  return view;
}

/** React `subscribe`. */
export function subscribeBanner(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** One announcement applied through the reducer. */
export function bannerApply(recordId: string, decision: AnnounceDecision, record: Parameters<typeof renderFor>[1]): void {
  set(applyAnnouncement(view, decision.banner, renderFor(decision, record), recordId));
}

/** The user closed the banner. The event it described is not forgotten — an
 * update for the same record stays dismissed — but the next alert is a new
 * event and shows again. */
export function dismissBanner(): void {
  if (!view.visible) return;
  set({ ...view, visible: false });
}

/** Clean slate — the preview harness and tests start from here. */
export function bannerReset(): void {
  set(EMPTY_BANNER);
}
