import { useState, useSyncExternalStore } from "react";
import { Download, RefreshCw, WifiOff } from "lucide-react";

import { t } from "@/vrem/i18n";

import { applyPwaUpdate, getPwaSnapshot, promptPwaInstall, subscribePwa } from "./register";

function usePwa() {
  return useSyncExternalStore(subscribePwa, getPwaSnapshot, getPwaSnapshot);
}

/** Top-centre status: offline notice or a ready-to-apply update. */
export function PwaOverlay() {
  const pwa = usePwa();
  const [busy, setBusy] = useState(false);

  if (pwa.updateReady) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="fixed left-1/2 top-[calc(env(safe-area-inset-top)+10px)] z-[4800] flex max-w-[92vw] -translate-x-1/2 items-center gap-3 rounded-xl border border-primary/40 bg-card/95 px-4 py-2.5 text-sm text-card-foreground shadow-xl backdrop-blur"
      >
        <RefreshCw className="h-4 w-4 shrink-0 text-primary" aria-hidden />
        <div className="min-w-0">
          <p className="font-semibold leading-tight">{t("ui.pwa.update.title")}</p>
          <p className="text-xs text-muted-foreground">{t("ui.pwa.update.body")}</p>
        </div>
        <button
          type="button"
          onClick={() => {
            setBusy(true);
            applyPwaUpdate();
          }}
          disabled={busy}
          className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground transition hover:brightness-110 disabled:opacity-60"
        >
          {t("ui.pwa.update.action")}
        </button>
      </div>
    );
  }

  if (!pwa.online) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="fixed left-1/2 top-[calc(env(safe-area-inset-top)+10px)] z-[4700] flex -translate-x-1/2 items-center gap-2 rounded-full border border-warning/40 bg-card/95 px-3 py-1.5 text-xs font-medium text-foreground shadow-lg backdrop-blur"
      >
        <WifiOff className="h-3.5 w-3.5 text-warning" aria-hidden />
        {t("ui.pwa.offline")}
      </div>
    );
  }

  return null;
}

/**
 * Install control for the web shell. Rendered inside NavBar; hidden until the
 * browser fires `beforeinstallprompt` (Chrome/Edge/Android) and on desktop
 * Tauri builds.
 */
export function PwaInstallButton() {
  const pwa = usePwa();
  if (!pwa.installAvailable) return null;
  return (
    <button
      type="button"
      title={t("ui.pwa.install")}
      aria-label={t("ui.pwa.install")}
      onClick={() => void promptPwaInstall()}
      className="flex h-[30px] w-[30px] items-center justify-center rounded-[5px] border border-[#00000008] bg-[var(--panel-bg)] transition-colors hover:border-[#ffffff47] hover:bg-[#252424c7]"
      style={{ color: "var(--light)" }}
    >
      <Download className="h-5 w-5" />
    </button>
  );
}
