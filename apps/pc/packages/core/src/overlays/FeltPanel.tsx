/**
 * The "¿Lo sentiste?" entry point and its panel — the fork's felt-report UI
 * (docs/felt-reports.md). One button beside the nav cluster, one panel:
 * six MMI bands, an optional 280-character comment, an optional
 * explicitly-opted-in location, and the privacy stance stated at the moment
 * of consent. A location-less report is a first-class path — it counts in the
 * totals and appears nowhere on the map — and this panel never fabricates a
 * position to get one: on a platform without geolocation the row simply says
 * the report goes without.
 *
 * The submit path is `features/felt/felt.ts`'s `postFelt`; this component
 * renders kinds, not HTTP. The overlay itself lives on the map (the same
 * module's layers); the counts ride the map, not a second panel, so there is
 * exactly one place a number is shown from one aggregate.
 *
 * `?felt=1` opens the panel on boot — the deep link the screenshot harness
 * uses, which cannot click.
 */

import { useMemo, useState } from "react";
import { HeartHandshake, LocateFixed, X } from "lucide-react";

import { postFelt } from "@/features/felt/felt";
import { useRerenderOn } from "@/hooks/useTremEvent";
import {
  feltBandLabelKey,
  feltClientId,
  feltLocale,
  FELT_BANDS,
  makeFeltTranslator,
  type FeltBand,
  type FeltKey,
} from "@/vrem/felt";
import { ui } from "@/lib/variable.ui";

type LocState = "unset" | "locating" | "set" | "denied" | "failed";

const safeStore = {
  getItem: (k: string): string | null => {
    try {
      return window.localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  setItem: (k: string, v: string): void => {
    try {
      window.localStorage.setItem(k, v);
    } catch {
      /* unavailable: a fresh id per run, honestly */
    }
  },
};

export function FeltPanel() {
  const [open, setOpen] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).has("felt");
    } catch {
      return false;
    }
  });
  const [band, setBand] = useState<FeltBand | null>(null);
  const [comment, setComment] = useState("");
  const [point, setPoint] = useState<{ latitude: number; longitude: number } | null>(null);
  const [loc, setLoc] = useState<LocState>("unset");
  const [status, setStatus] = useState<{ key: FeltKey; vars?: Record<string, string | number> } | null>(null);
  const [sending, setSending] = useState(false);

  // The event line follows the info box: what is on screen is what a report
  // links to. Event-driven, not polled — the house hook.
  useRerenderOn("EewDisplayUpdate");

  const clientId = useMemo(() => feltClientId(safeStore, () => crypto.randomUUID()), []);
  const tr = makeFeltTranslator(feltLocale(document.documentElement.lang));
  const canLocate = typeof navigator !== "undefined" && "geolocation" in navigator;
  const eventId = ui.currentEew?.id ?? null;

  const locate = (): void => {
    if (!canLocate || loc === "locating") return;
    setLoc("locating");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setPoint({ latitude: pos.coords.latitude, longitude: pos.coords.longitude });
        setLoc("set");
      },
      (err) => {
        setPoint(null);
        setLoc(err.code === err.PERMISSION_DENIED ? "denied" : "failed");
      },
      { timeout: 10_000, maximumAge: 60_000 },
    );
  };

  const submit = (): void => {
    if (sending) return;
    if (!band) {
      setStatus({ key: "felt.bandQuestion" });
      return;
    }
    setSending(true);
    setStatus({ key: "felt.sending" });
    void postFelt({
      band,
      clientId,
      now: Date.now(),
      location: loc === "set" ? point : null,
      eventId,
      comment,
    }).then((out) => {
      switch (out.kind) {
        case "accepted":
          setStatus({ key: "felt.thanks" });
          setBand(null);
          setComment("");
          setPoint(null);
          setLoc("unset");
          break;
        case "duplicate":
          setStatus({ key: "felt.duplicate" });
          break;
        case "rate-limited":
          setStatus({ key: "felt.rateLimited" });
          break;
        case "refused":
          setStatus({ key: "felt.refused", vars: { reason: out.reason ?? "—" } });
          break;
        case "offline":
          setStatus({ key: "felt.offline" });
          break;
      }
      setSending(false);
    });
  };

  return (
    <>
      <button
        type="button"
        title={tr("felt.open")}
        aria-label={tr("felt.open")}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="absolute bottom-[44px] left-[3px] z-30 flex h-[30px] w-[30px] items-center justify-center rounded-[5px] border border-[#00000008] bg-[var(--panel-bg)] transition-colors hover:border-[#ffffff47] hover:bg-[#252424c7]"
        style={{ color: "var(--light)" }}
      >
        <HeartHandshake className="h-5 w-5" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={tr("felt.open")}
          className="absolute bottom-[84px] left-[3px] z-30 w-[248px] rounded-[6px] border border-[#ffffff14] bg-[var(--panel-bg)] p-3 text-[13px] shadow-xl"
          style={{ color: "var(--light)" }}
        >
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[13px] font-medium">{tr("felt.button")}</span>
            <button
              type="button"
              aria-label={tr("felt.close")}
              title={tr("felt.close")}
              onClick={() => setOpen(false)}
              className="flex h-[22px] w-[22px] items-center justify-center rounded-[4px] border border-[#00000008] bg-transparent hover:bg-[#252424c7]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <p className="mb-1 text-[11px] opacity-80">{tr("felt.bandQuestion")}</p>
          <div className="mb-2 flex flex-wrap gap-1">
            {FELT_BANDS.map((b) => (
              <button
                key={b}
                type="button"
                aria-pressed={band === b}
                onClick={() => setBand(band === b ? null : b)}
                className="rounded-[4px] border border-[#00000008] bg-[#25242480] px-1.5 py-0.5 text-[11px] hover:bg-[#252424c7] aria-[pressed=true]:outline aria-[pressed=true]:outline-1"
              >
                {tr(feltBandLabelKey(b))}
              </button>
            ))}
          </div>

          <textarea
            aria-label={tr("felt.comment")}
            placeholder={tr("felt.comment")}
            maxLength={280}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            className="mb-1 h-12 w-full resize-none rounded-[4px] border border-[#ffffff14] bg-[#141b2466] p-1.5 text-[12px]"
          />
          <p className="mb-1 text-right text-[10px] opacity-60">{tr("felt.commentCount", { n: comment.length })}</p>

          {canLocate ? (
            <button
              type="button"
              onClick={locate}
              disabled={loc === "locating"}
              className="mb-1 flex w-full items-center justify-center gap-1 rounded-[4px] border border-[#00000008] bg-[#25242480] px-1.5 py-1 text-[11px] hover:bg-[#252424c7] disabled:opacity-60"
            >
              <LocateFixed className="h-3.5 w-3.5" />
              {loc === "locating" ? tr("felt.locating") : tr("felt.locate")}
            </button>
          ) : null}
          <p className="mb-1 text-[10px] leading-snug opacity-75">
            {loc === "set"
              ? tr("felt.location.set")
              : loc === "denied"
                ? tr("felt.locateDenied")
                : loc === "failed"
                  ? tr("felt.locateFailed")
                  : tr("felt.location.none")}
          </p>
          <p className="mb-2 text-[10px] leading-snug opacity-75">
            {eventId ? tr("felt.event.linked") : tr("felt.event.none")}
          </p>

          <button
            type="button"
            onClick={submit}
            disabled={sending}
            className="w-full rounded-[4px] border border-[#ffffff24] bg-[#2d4a6b] px-2 py-1 text-[12px] font-medium hover:bg-[#3a5c85] disabled:opacity-60"
          >
            {sending ? tr("felt.sending") : tr("felt.send")}
          </button>
          <p className="mt-1 min-h-[1em] text-[11px]">{status ? tr(status.key, status.vars) : ""}</p>
        </div>
      )}
    </>
  );
}
