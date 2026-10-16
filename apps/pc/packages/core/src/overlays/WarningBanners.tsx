import { AlertTriangle, WifiOff } from "lucide-react";

import { ui } from "@/lib/variable.ui";
import { useRerenderIf } from "@/hooks/useTremEvent";
import { t } from "@/vrem/i18n";

/** Top-right warning banners (ports warning-message-box): no-internet + unstable. */
export function WarningBanners() {
  useRerenderIf(() => `${ui.internetError}|${ui.unstable}`, "DataRts", "InternetErrorChange");
  if (!ui.internetError && !ui.unstable) return null;

  return (
    <div className="legacy-warning-banners pointer-events-none absolute right-[315px] top-[30px] z-40 flex flex-col items-center gap-[5px] p-[5px] text-[15px]">
      {ui.internetError && (
        <Banner
          icon={<WifiOff className="h-[25px] w-[25px]" />}
          title={t("ui.banners.net.title")}
          lines={[t("ui.banners.net.line1"), t("ui.banners.net.line2")]}
          tone="error"
        />
      )}
      {ui.unstable && (
        <Banner
          icon={<AlertTriangle className="h-[25px] w-[25px]" />}
          title={t("ui.banners.unstable.title")}
          lines={[t("ui.banners.unstable.line1"), t("ui.banners.unstable.line2")]}
          tone="warn"
        />
      )}
    </div>
  );
}

function Banner({
  icon,
  title,
  lines,
  tone,
}: {
  icon: React.ReactNode;
  title: string;
  lines: string[];
  tone: "error" | "warn";
}) {
  const accent = tone === "warn" ? "var(--rts-trigger-middle)" : "var(--rts-trigger-high)";
  return (
    <div
      className="min-w-[160px] rounded-[5px] border-2"
      style={{ backgroundColor: "var(--panel-bg)", borderColor: "#000000ab" }}
    >
      <div
        className="flex flex-col gap-[3px] rounded-[5px] px-2.5 py-[5px]"
        style={{ backgroundColor: "#000000ab" }}
      >
        <div className="flex items-center gap-2 font-bold" style={{ color: accent }}>
          {icon}
          <span>{title}</span>
        </div>
        <div className="flex flex-col text-[14px]" style={{ color: "var(--light)" }}>
          {lines.map((line) => (
            <span key={line}>{line}</span>
          ))}
        </div>
      </div>
    </div>
  );
}
