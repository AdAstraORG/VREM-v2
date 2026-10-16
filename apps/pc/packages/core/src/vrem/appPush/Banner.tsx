/**
 * The in-app alert banner — the push contract rendered inside the app.
 *
 * The desktop shell also gets OS notifications (away-surface); the banner is
 * the in-app surface on BOTH shells, and the ONLY one in the browser, where
 * there is no notification API to fall back to. One event at a time: the
 * newest alert is the current threat, and the banner says so in the contract's
 * own words — the same title and headline line the phone's push carries.
 *
 * Severity styling comes from the ladder priority (§4): 5 wakes the page in
 * alert red, 4 warns in amber, 3 informs, and a cancellation (2) closes in
 * green — the palette the app already speaks (`--eew-alert`, `--eew-warn`,
 * `--rts-trigger-*`).
 */

import { useSyncExternalStore } from "react";

import { t } from "@/vrem/i18n";

import { bannerView, dismissBanner, subscribeBanner } from "./store";

const TONES: Record<number, { border: string; accent: string }> = {
  5: { border: "var(--eew-alert)", accent: "var(--eew-alert)" },
  4: { border: "var(--eew-warn)", accent: "var(--eew-warn)" },
  3: { border: "var(--rts-trigger-middle)", accent: "var(--rts-trigger-middle)" },
  2: { border: "var(--rts-trigger-low)", accent: "var(--rts-trigger-low)" },
};

export function AlertBanner() {
  const view = useSyncExternalStore(subscribeBanner, bannerView);
  if (!view.visible) return null;
  const tone = TONES[view.priority] ?? TONES[3];
  const headline = view.body.split("\n")[0] ?? "";

  return (
    <div
      data-testid="vrem-alert-banner"
      role="alert"
      data-priority={String(view.priority)}
      data-cancelled={view.cancelled ? "true" : "false"}
      data-record-id={view.recordId ?? ""}
      className="pointer-events-auto absolute left-1/2 top-[12px] z-50 w-[min(560px,calc(100vw-24px))] -translate-x-1/2 rounded-[6px] border-2 shadow-lg"
      style={{ backgroundColor: "var(--panel-bg)", borderColor: tone.border }}
    >
      <div className="flex items-start gap-2 px-3 py-2" style={{ color: "var(--light)" }}>
        <span aria-hidden="true" className="text-[20px] leading-6">
          {view.glyph}
        </span>
        <div className="flex min-w-0 flex-col">
          <span data-testid="vrem-alert-banner-title" className="text-[16px] font-bold leading-6" style={{ color: tone.accent }}>
            {view.title}
          </span>
          <span data-testid="vrem-alert-banner-line" className="text-[14px] leading-5">
            {headline}
          </span>
        </div>
        <button
          type="button"
          data-testid="vrem-alert-banner-dismiss"
          aria-label={t("ui.apppush.dismiss")}
          onClick={dismissBanner}
          className="ml-auto rounded px-1.5 text-[14px] opacity-70 hover:opacity-100"
        >
          ✕
        </button>
      </div>
    </div>
  );
}
