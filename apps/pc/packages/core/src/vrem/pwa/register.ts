/**
 * PWA runtime — install prompt, offline state and service-worker updates.
 *
 * Deliberately framework-free: React reads it through useSyncExternalStore in
 * `PwaControls.tsx`. Runs only in browser mode (`!inTauri`); the desktop shell
 * is Tauri, which uses the OS webview and never touches this module.
 */
import { inTauri } from "@/lib/env";
import { createLogger } from "@/lib/logger";

const log = createLogger("pwa");

export interface PwaSnapshot {
  supported: boolean;
  online: boolean;
  standalone: boolean;
  installAvailable: boolean;
  updateReady: boolean;
  offlineReady: boolean;
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

const initial: PwaSnapshot = {
  supported: false,
  online: true,
  standalone: false,
  installAvailable: false,
  updateReady: false,
  offlineReady: false,
};

let snapshot: PwaSnapshot = { ...initial };
const listeners = new Set<() => void>();
let started = false;
let deferredPrompt: BeforeInstallPromptEvent | null = null;
let waitingWorker: ServiceWorker | null = null;
let reloading = false;

function emit(patch: Partial<PwaSnapshot>): void {
  const next = { ...snapshot, ...patch };
  if (
    next.supported === snapshot.supported &&
    next.online === snapshot.online &&
    next.standalone === snapshot.standalone &&
    next.installAvailable === snapshot.installAvailable &&
    next.updateReady === snapshot.updateReady &&
    next.offlineReady === snapshot.offlineReady
  ) {
    return;
  }
  snapshot = next;
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      /* a listener must never break the app */
    }
  }
}

export function getPwaSnapshot(): PwaSnapshot {
  return snapshot;
}

export function subscribePwa(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Resolve the service worker URL for any Vite `base` (`/` or `/sub/path/`). */
export function serviceWorkerUrl(base: string): string {
  const clean = base.endsWith("/") ? base : `${base}/`;
  return `${clean}sw.js`;
}

export function isStandaloneDisplay(): boolean {
  if (typeof window === "undefined") return false;
  const media = typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches;
  const iosStandalone = (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
  return media || iosStandalone;
}

/** One-time setup; safe to call on every boot (idempotent). */
export function initPwa(): void {
  if (started || inTauri || typeof window === "undefined") return;
  started = true;
  const supported =
    "serviceWorker" in navigator &&
    (window.isSecureContext || location.hostname === "localhost" || location.hostname === "127.0.0.1");
  emit({
    supported,
    online: navigator.onLine,
    standalone: isStandaloneDisplay(),
  });

  window.addEventListener("online", () => emit({ online: true }));
  window.addEventListener("offline", () => emit({ online: false }));
  const media = window.matchMedia("(display-mode: standalone)");
  media.addEventListener?.("change", () => emit({ standalone: isStandaloneDisplay() }));

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    emit({ installAvailable: true });
  });
  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    emit({ installAvailable: false });
    log.info("PWA instalada");
  });

  if (!supported) return;

  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!reloading) return;
    reloading = false;
    location.reload();
  });

  void navigator.serviceWorker
    .register(serviceWorkerUrl(import.meta.env.BASE_URL), { scope: import.meta.env.BASE_URL })
    .then((reg) => {
      const markUpdate = (worker: ServiceWorker) => {
        waitingWorker = worker;
        emit({ updateReady: true });
      };
      if (reg.waiting && navigator.serviceWorker.controller) markUpdate(reg.waiting);
      reg.addEventListener("updatefound", () => {
        const worker = reg.installing;
        if (!worker) return;
        worker.addEventListener("statechange", () => {
          if (worker.state === "installed" && navigator.serviceWorker.controller) markUpdate(worker);
        });
      });
      // Ask once per boot; no timer polling, no wakeups.
      void reg.update().catch(() => {});
      return navigator.serviceWorker.ready;
    })
    .then(() => {
      emit({ offlineReady: true });
      log.info("Service worker listo: la app abre sin conexión");
    })
    .catch((err) => {
      log.warn("PWA no disponible en este navegador:", err);
    });
}

/** Show the browser's install prompt (must be called from a user gesture). */
export async function promptPwaInstall(): Promise<"accepted" | "dismissed" | "unavailable"> {
  const event = deferredPrompt;
  if (!event) return "unavailable";
  deferredPrompt = null;
  try {
    await event.prompt();
    const choice = await event.userChoice;
    emit({ installAvailable: false });
    return choice.outcome;
  } catch (err) {
    log.warn("No se pudo abrir el diálogo de instalación:", err);
    return "unavailable";
  }
}

/** Activate the waiting service worker and reload once it takes over. */
export function applyPwaUpdate(): void {
  if (!waitingWorker) {
    location.reload();
    return;
  }
  reloading = true;
  waitingWorker.postMessage({ type: "SKIP_WAITING" });
}
