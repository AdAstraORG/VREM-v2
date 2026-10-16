import { formatTime } from "@/domain/utils";
import { streamStatus } from "@/features/data/dataHttp";
import { restartForUpdate } from "@/features/update/update";
import { now } from "@/lib/ntp";
import { ui } from "@/lib/variable.ui";
import { variable } from "@/lib/variable";
import { useRerenderOn, useTick } from "@/hooks/useTremEvent";
import { t } from "@/vrem/i18n";

/**
 * Bottom-left clock + connection state (ports the #time element of loop.js).
 *
 * Disconnected, the clock stops at the last data it received, in red: it then
 * reads when the connection was lost. A downloaded update waiting for a
 * restart is a one-line note above it, positioned out of the layout so it
 * takes no room from anything; a click restarts now.
 *
 * Right of the time, small and unboxed so they stay out of the way, a light
 * for each realtime stream: EEW (the CWA EEW stream) and RTS (the station
 * stream). Green when it works, red when it does not — not connected, silent past its
 * heartbeat, or, for RTS while the map is live, no station data. Grey during
 * a replay, when the streams are closed on purpose. Hovering says which.
 */
function StatusLight({ label, state, why }: { label: string; state: "ok" | "down" | "paused"; why: string }) {
  return (
    <span className="legacy-status-light" data-state={state} title={why}>
      <span className="legacy-status-dot" aria-hidden />
      {label}
    </span>
  );
}

/** The clock's pill: static, so the once-a-second render reuses one object. */
const PILL = { backgroundColor: "var(--panel-bg)", borderColor: "#00000008" };

export function TimeBar() {
  useTick(1000);
  useRerenderOn("UpdateReady");
  const replay = variable.play_mode === 2 || variable.play_mode === 3;
  const error = ui.internetError;
  const lost = variable.cache.last_data_time;

  // Legacy .connect chip colours: error -> --danger, replay -> --warning, else --light.
  const timeColor = error ? "#ce3333" : replay ? "#ffca00" : "var(--light)";

  const eew = streamStatus("eew");
  const rts = streamStatus("trem");
  const rtsWhy = rts.ok ? (error ? t("ui.timebar.rts.stale") : "") : rts.why;
  const light = (ok: boolean) => (replay ? "paused" : ok ? "ok" : "down");
  const title = (name: string, ok: boolean, why: string) =>
    replay ? t("ui.timebar.replay.paused", { name }) : ok ? t("ui.timebar.ok", { name }) : t("ui.timebar.down", { name, why });

  // Legacy `.connect #time` sits INSIDE the nav-bar row right after the buttons,
  // so this renders as an inline pill (NavBar owns the absolute positioning).
  return (
    <>
      <div
        className="relative flex min-w-[145px] items-center justify-around rounded-[5px] border-2 p-[3px]"
        style={PILL}
      >
        {ui.updateReady && (
          <button
            type="button"
            onClick={restartForUpdate}
            title={t("ui.timebar.restart")}
            className="absolute bottom-full left-0 mb-[3px] whitespace-nowrap rounded-[4px] bg-[var(--panel-bg)] px-[5px] py-[1px] text-[11px] font-medium text-[#8fd18f] hover:text-white"
          >
            {t("ui.timebar.update.ready", { version: ui.updateReady })}
          </button>
        )}
        <span
          className="text-[15px] font-bold tabular-nums"
          style={{ color: timeColor }}
          title={error ? t("ui.timebar.lost.at") : undefined}
        >
          {formatTime(error && lost ? lost : now())}
        </span>
      </div>
      <div className="legacy-status-lights">
        <StatusLight
          label="EEW"
          state={light(eew.ok)}
          why={title("EEW", eew.ok, eew.why)}
        />
        <StatusLight
          label="RTS"
          state={light(!rtsWhy)}
          why={title("RTS", !rtsWhy, rtsWhy)}
        />
      </div>
    </>
  );
}
