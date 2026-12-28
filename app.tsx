import {
  definePluginApp,
  experimental_Icon,
  experimental_ProviderIcon,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import * as React from "react";
import { createPortal } from "react-dom";
import { Button } from "./components/ui/button.js";
import { Checkbox } from "./components/ui/checkbox.js";
import { cn } from "./lib/utils.js";
import {
  applyRailOrder,
  buildAccountToggleKey,
  describeSvgArc,
  reorderIds,
  selectPrimaryQuotaWindows,
  selectRailRingSpec,
  type AccountObservation,
  type LimitsPreferences,
  type NormalizedWindow,
  type RailRingSpec,
} from "./limits-model.js";
import type { rpcContract, ServerMetricsSummary } from "./server.js";

const ProviderIcon = experimental_ProviderIcon;
const BbIcon = experimental_Icon;

const ALL_TAB_ID = "__all__";
const AUTO_REFRESH_MS = 180_000;
const RAIL_QUOTA_REFRESH_MS = 60_000;
const SYSTEM_METRICS_REFRESH_MS = 15_000;
const MACHINE_STORAGE_KEY = "bb.provider-limits.selected-machine.v1";
const OPEN_MACHINE_EVENT = "bb:provider-limits:select-machine";
const QUOTAS_REFRESHED_EVENT = "bb:provider-limits:quotas-refreshed";

interface SnapshotData {
  machines: Array<{ id: string; name: string; status: string; isLocal?: boolean }>;
  preferences: LimitsPreferences;
  allObservations: AccountObservation[];
  visibleProviders: Array<{
    providerId: string;
    providerName: string;
    logoUrl: string | null;
    icon: AccountObservation["icon"];
    iconTint: AccountObservation["iconTint"];
    accounts: Array<{
      observation: AccountObservation;
      displayAccountLabel: string;
      visibleWindows: NormalizedWindow[];
    }>;
  }>;
  servers: ServerMetricsSummary[];
}

function ProviderLimitsFooterIcon({ className }: { className?: string }) {
  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={cn("size-3.5", className)}
    >
      <path d="M12 14l3.5-3.5" />
      <path d="M4.2 15.5a8.5 8.5 0 1 1 15.6 0" />
      <path d="M6.5 19h11" />
    </svg>
  );
}

function AntigravityMark({ className }: { className?: string }) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M14.1452 14.6818C14.9937 15.3182 16.2664 14.894 15.0997 13.7273C11.5998 10.3333 12.3421 1 7.99366 1C3.64518 1 4.3876 10.3333 0.887603 13.7273C-0.385123 15 0.993664 15.3182 1.84215 14.6818C5.13002 12.4545 4.9179 8.5303 7.99366 8.5303C11.0694 8.5303 10.8573 12.4545 14.1452 14.6818Z"
        fill="currentColor"
      />
    </svg>
  );
}

function formatCompactCountdown(resetsAt: string | null): string | null {
  if (!resetsAt) return null;
  const resetDate = new Date(resetsAt);
  if (Number.isNaN(resetDate.getTime())) return null;

  const diffMs = resetDate.getTime() - Date.now();
  if (diffMs <= 0) return "now";

  const totalMinutes = Math.round(diffMs / 60_000);
  if (totalMinutes < 60) return `${Math.max(1, totalMinutes)}m`;

  const totalHours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  if (totalHours < 24) {
    return remMinutes === 0 ? `${totalHours}h` : `${totalHours}h ${remMinutes}m`;
  }

  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours === 0 ? `${days}d` : `${days}d ${remHours}h`;
}

function formatResetTooltip(resetsAt: string | null): string | undefined {
  if (!resetsAt) return undefined;
  const resetDate = new Date(resetsAt);
  if (Number.isNaN(resetDate.getTime())) return undefined;
  return `Resets ${resetDate.toLocaleString()}`;
}

function progressToneClass(usedPercent: number): string {
  if (usedPercent >= 95) return "bg-destructive";
  if (usedPercent >= 80) return "bg-warning";
  return "bg-foreground";
}

function ringStrokeToneClass(usedPercent: number): string {
  if (usedPercent >= 95) return "text-destructive";
  if (usedPercent >= 80) return "text-warning";
  return "text-sidebar-foreground/90";
}

function formatGiB(bytes: number): string {
  const gib = bytes / (1024 * 1024 * 1024);
  if (gib >= 100) return `${Math.round(gib)}G`;
  if (gib >= 10) return `${gib.toFixed(0)}G`;
  return `${gib.toFixed(1)}G`;
}

function platformLabel(platform: string): string {
  if (platform === "win32") return "Windows";
  if (platform === "darwin") return "macOS";
  return platform === "linux" ? "Linux" : "unknown OS";
}

function formatServerTooltip(srv: ServerMetricsSummary): string {
  if (srv.status !== "ok") {
    return `${srv.hostName} (${platformLabel(srv.platform)})\n${srv.errorMessage ?? "Metrics unavailable"}`;
  }
  const loadPart = srv.loadAvg1m !== null ? ` · load ${srv.loadAvg1m.toFixed(2)}` : "";
  const header = `${srv.hostName} (${platformLabel(srv.platform)}${loadPart})`;
  const line1 = [
    `CPU ${srv.cpuPercent ?? 0}%`,
    srv.ram
      ? `RAM ${srv.ram.usedPercent}% (${formatGiB(srv.ram.usedBytes)}/${formatGiB(srv.ram.totalBytes)})`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const line2 = [
    srv.swap
      ? `Swap ${srv.swap.usedPercent}% (${formatGiB(srv.swap.usedBytes)}/${formatGiB(srv.swap.totalBytes)})`
      : srv.platform === "win32" ? null : "Swap off",
    srv.disk
      ? `Disk ${srv.disk.usedPercent}% (${formatGiB(srv.disk.usedBytes)}/${formatGiB(srv.disk.totalBytes)})`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return [header, line1, line2].filter(Boolean).join("\n");
}

function ServerLoadBars({ srv }: { srv: ServerMetricsSummary }) {
  if (srv.status !== "ok") {
    return (
      <div className="text-[10px] leading-[14px] text-muted-foreground">
        {srv.errorMessage ?? "metrics unavailable"}
      </div>
    );
  }

  const metrics = [
    { key: "cpu", label: "CPU", percent: srv.cpuPercent ?? 0, off: false },
    { key: "ram", label: "RAM", percent: srv.ram?.usedPercent ?? 0, off: !srv.ram },
    { key: "swap", label: "SWP", percent: srv.swap?.usedPercent ?? 0, off: !srv.swap },
    { key: "disk", label: "DSK", percent: srv.disk?.usedPercent ?? 0, off: !srv.disk },
  ];

  return (
    <div className="grid grid-cols-4 gap-2.5">
      {metrics.map((m) => {
        const clamped = Math.max(0, Math.min(100, Math.round(m.percent)));
        return (
          <div key={m.key} className="min-w-0 space-y-1.5">
            <div className="flex items-baseline justify-between gap-1 text-[9px] leading-[12px]">
              <span className="text-muted-foreground">{m.label}</span>
              <span className="tabular-nums text-sidebar-foreground">
                {m.off ? (m.key === "swap" && srv.platform === "win32" ? "n/a" : "off") : `${clamped}%`}
              </span>
            </div>
            <div
              aria-hidden="true"
              className="h-1 w-full overflow-hidden rounded-full bg-sidebar-border"
            >
              {!m.off && (
                <div
                  className={cn(
                    "h-full rounded-full transition-all",
                    progressToneClass(clamped),
                  )}
                  style={{ width: `${Math.max(3, clamped)}%` }}
                />
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ServerMetricsStrip({
  servers,
}: {
  servers: readonly ServerMetricsSummary[];
}) {
  if (servers.length === 0) return null;

  return (
    <div className="mb-2.5 space-y-2 border-b border-sidebar-border pb-2.5">
      {servers.map((srv) => {
        const tooltip = formatServerTooltip(srv);
        return (
          <div key={srv.hostId} title={tooltip} className="space-y-2">
            <div className="flex items-center justify-between gap-2 text-[10px] leading-[14px]">
              <span className="flex min-w-0 items-center gap-1.5 font-medium text-sidebar-foreground">
                <BbIcon name="Server" aria-hidden="true" className="size-3 shrink-0" />
                <span className="truncate">{srv.hostName}</span>
              </span>
              {srv.status === "ok" && srv.loadAvg1m !== null && (
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  load {srv.loadAvg1m.toFixed(2)}
                </span>
              )}
            </div>
            <ServerLoadBars srv={srv} />
          </div>
        );
      })}
    </div>
  );
}

function toneForAccounts(
  providerId: string,
  accounts: readonly { visibleWindows: readonly NormalizedWindow[] }[],
): "critical" | "warning" | null {
  let hasWarning = false;
  for (const acc of accounts) {
    const primaryWindows = selectPrimaryQuotaWindows(
      acc.visibleWindows,
      providerId,
    );
    for (const w of primaryWindows) {
      if (w.usedPercent >= 95) return "critical";
      if (w.usedPercent >= 80) hasWarning = true;
    }
  }
  return hasWarning ? "warning" : null;
}

function formatUnavailableReason(obs: AccountObservation): string {
  if (obs.status === "not_installed") return "CLI not installed.";
  if (obs.status === "unauthenticated") return "Sign in required.";
  if (obs.status === "expired") return "Session expired.";
  return obs.errorMessage?.trim() || "Usage unavailable.";
}

function ProviderGlyph({
  provider,
  tinted = true,
  className = "size-3.5",
}: {
  provider: {
    providerId: string;
    logoUrl: string | null;
    icon: AccountObservation["icon"];
    iconTint: AccountObservation["iconTint"];
  };
  tinted?: boolean;
  className?: string;
}) {
  return (
    <ProviderIcon
      providerKind="agent"
      provider={{
        id: provider.providerId,
        logoUrl: provider.logoUrl,
        icon: provider.icon,
        strings: tinted ? { iconTint: provider.iconTint } : { iconTint: null },
      }}
      fallback="Bot"
      className={className}
    />
  );
}

function readStoredMachineId(): string | null {
  try {
    return window.localStorage.getItem(MACHINE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStoredMachineId(machineId: string | null): void {
  try {
    if (machineId) {
      window.localStorage.setItem(MACHINE_STORAGE_KEY, machineId);
    } else {
      window.localStorage.removeItem(MACHINE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

function MachinePicker({
  machines,
  activeMachineId,
  showAllMachines,
  onSelect,
}: {
  machines: SnapshotData["machines"];
  activeMachineId: string | null;
  showAllMachines: boolean;
  onSelect: (machineId: string | null) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const containerRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (machines.length === 0) return null;

  const selectedMachine =
    activeMachineId !== null
      ? machines.find((m) => m.id === activeMachineId) ?? machines[0]
      : null;
  const isAllMode = showAllMachines && activeMachineId === null;
  const buttonLabel = isAllMode ? "All" : (selectedMachine?.name ?? machines[0]?.name ?? "Host");

  return (
    <div ref={containerRef} className="relative flex min-w-0 max-w-full">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        title={
          isAllMode
            ? "Showing all connected machines"
            : `Showing machine: ${selectedMachine?.name ?? machines[0]?.name ?? ""}`
        }
        onClick={() => setOpen((prev) => !prev)}
        className="flex h-6 min-w-0 max-w-full items-center overflow-hidden rounded-md px-1.5 text-[10px] leading-[14px] font-medium text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
      >
        <span className="block min-w-0 flex-1 truncate">{buttonLabel}</span>
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 top-7 z-50 min-w-40 rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md"
        >
          <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
            Machine filter
          </div>
          {showAllMachines && (
            <>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={isAllMode}
                onClick={() => {
                  onSelect(null);
                  setOpen(false);
                }}
                className="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left text-xs hover:bg-state-hover hover:text-foreground"
              >
                <span className="truncate font-medium">All machines</span>
                {isAllMode && (
                  <BbIcon
                    name="Check"
                    aria-hidden="true"
                    className="size-3.5 shrink-0"
                  />
                )}
              </button>
              <div className="my-1 h-px bg-border" />
            </>
          )}
          {machines.map((machine) => {
            const selected = isAllMode
              ? false
              : machine.id === (selectedMachine?.id ?? machines[0]?.id);
            return (
              <button
                key={machine.id}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                onClick={() => {
                  onSelect(machine.id);
                  setOpen(false);
                }}
                className="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left text-xs hover:bg-state-hover hover:text-foreground"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate">{machine.name}</span>
                  {machine.isLocal && machines.length > 1 && (
                    <span className="shrink-0 text-[10px] text-muted-foreground">
                      Local
                    </span>
                  )}
                </span>
                {selected && (
                  <BbIcon
                    name="Check"
                    aria-hidden="true"
                    className="size-3.5 shrink-0"
                  />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function SidebarLimitsCard({ dismiss }: { dismiss(): void }) {
  const rpc = useRpc<typeof rpcContract>();
  const [machineId, setMachineId] = React.useState<string | null>(() =>
    readStoredMachineId(),
  );
  const [selectedTab, setSelectedTab] = React.useState<string>(ALL_TAB_ID);
  const [snapshot, setSnapshot] = React.useState<SnapshotData | null>(null);
  const [liveServers, setLiveServers] = React.useState<ServerMetricsSummary[] | null>(
    null,
  );
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [errorText, setErrorText] = React.useState<string | null>(null);
  const mountedRef = React.useRef(true);
  const hasSnapshotRef = React.useRef(false);
  const machineIdRef = React.useRef(machineId);
  const showCardServersRef = React.useRef(true);

  machineIdRef.current = machineId;

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadSnapshot = React.useCallback(
    async (opts: { force?: boolean; targetMachineId?: string | null } = {}) => {
      const effectiveMachineId =
        opts.targetMachineId !== undefined
          ? opts.targetMachineId
          : machineIdRef.current;
      if (opts.force) {
        setRefreshing(true);
      } else if (!hasSnapshotRef.current) {
        setLoading(true);
      }
      try {
        const next = await rpc.call("limits_snapshot", {
          machineId: effectiveMachineId,
          force: opts.force ?? false,
        });
        if (opts.force) {
          window.dispatchEvent(new Event(QUOTAS_REFRESHED_EVENT));
        }
        if (!mountedRef.current) return;
        hasSnapshotRef.current = true;
        showCardServersRef.current = next.preferences.showCardServerLoad;
        setSnapshot(next);
        setLiveServers(next.servers);
        setErrorText(null);

        const hasValidSelected =
          effectiveMachineId !== null &&
          next.machines.some((m) => m.id === effectiveMachineId);
        if (effectiveMachineId !== null && !hasValidSelected) {
          const fallbackId = next.preferences.showAllMachines
            ? null
            : (next.machines[0]?.id ?? null);
          machineIdRef.current = fallbackId;
          setMachineId(fallbackId);
          writeStoredMachineId(fallbackId);
        } else if (
          !effectiveMachineId &&
          next.machines.length > 0 &&
          !next.preferences.showAllMachines
        ) {
          const fallbackId = next.machines[0]?.id ?? null;
          machineIdRef.current = fallbackId;
          setMachineId(fallbackId);
          writeStoredMachineId(fallbackId);
        }
      } catch (err) {
        if (!mountedRef.current) return;
        setErrorText(err instanceof Error ? err.message : String(err));
      } finally {
        if (mountedRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [rpc],
  );

  React.useEffect(() => {
    void loadSnapshot({ force: false });
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadSnapshot({ force: false });
      }
    }, AUTO_REFRESH_MS);
    const metricsTimer = window.setInterval(() => {
      if (
        document.visibilityState !== "visible" ||
        !showCardServersRef.current
      ) {
        return;
      }
      void rpc
        .call("limits_machineMetrics", { force: false })
        .then((res) => {
          if (mountedRef.current) {
            setLiveServers(res.servers);
          }
        })
        .catch(() => {});
    }, SYSTEM_METRICS_REFRESH_MS);
    const onFocus = () => {
      void loadSnapshot({ force: false });
    };
    const onOpenMachine = (event: Event) => {
      const detail = (event as CustomEvent<{ machineId?: string | null }>).detail;
      const nextId = detail?.machineId ?? null;
      machineIdRef.current = nextId;
      setMachineId(nextId);
      writeStoredMachineId(nextId);
      void loadSnapshot({ force: false, targetMachineId: nextId });
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener(OPEN_MACHINE_EVENT, onOpenMachine);
    return () => {
      window.clearInterval(timer);
      window.clearInterval(metricsTimer);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(OPEN_MACHINE_EVENT, onOpenMachine);
    };
  }, [loadSnapshot, rpc]);

  useRealtime("limits-changed", () => {
    void loadSnapshot({ force: false });
  });

  const visibleProviders = snapshot?.visibleProviders ?? [];
  const activeProvider = visibleProviders.find((p) => p.providerId === selectedTab);
  const providersToRender = activeProvider ? [activeProvider] : visibleProviders;
  const allServers = liveServers ?? snapshot?.servers ?? [];
  const showCardServers = snapshot?.preferences.showCardServerLoad ?? true;
  const groupByMachine = snapshot?.preferences.groupByMachine ?? true;
  const effectiveSelectedMachineId =
    snapshot?.preferences.showAllMachines
      ? machineId
      : (machineId ?? snapshot?.machines[0]?.id ?? null);
  const serversToRender = !showCardServers
    ? []
    : effectiveSelectedMachineId === null
      ? allServers
      : allServers.filter((srv) => srv.hostId === effectiveSelectedMachineId);

  React.useEffect(() => {
    if (snapshot && selectedTab !== ALL_TAB_ID && !activeProvider) {
      setSelectedTab(ALL_TAB_ID);
    }
  }, [snapshot, selectedTab, activeProvider]);

  const handleSelectMachine = (nextId: string | null) => {
    setMachineId(nextId);
    writeStoredMachineId(nextId);
    void loadSnapshot({ force: false, targetMachineId: nextId });
  };

  const handleSelectAllTab = () => {
    setSelectedTab(ALL_TAB_ID);
    if (snapshot?.preferences.showAllMachines && machineId !== null) {
      handleSelectMachine(null);
    }
  };

  return (
    <div className="flex min-h-0 flex-col">
      <div
        data-provider-limits-header=""
        className="flex h-9 min-w-0 shrink-0 items-center gap-1 border-b border-sidebar-border px-1.5"
      >
        <div
          role="tablist"
          aria-label="Provider limits"
          className="flex min-w-0 shrink items-center gap-0.5 overflow-x-auto"
        >
          <button
            type="button"
            role="tab"
            title={
              snapshot?.preferences.showAllMachines
                ? "Show all providers across all machines"
                : "Show all providers for the selected machine"
            }
            aria-label="All"
            aria-selected={!activeProvider}
            onClick={handleSelectAllTab}
            className={cn(
              "relative flex h-6 shrink-0 items-center justify-center rounded-md px-2 text-[10px] leading-[14px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
              !activeProvider
                ? "bg-sidebar-accent text-sidebar-foreground"
                : "text-muted-foreground hover:text-sidebar-foreground",
            )}
          >
            All
          </button>

          {visibleProviders.map((provider) => {
            const selected = activeProvider === provider;
            const tone = toneForAccounts(provider.providerId, provider.accounts);
            return (
              <button
                key={provider.providerId}
                type="button"
                role="tab"
                title={provider.providerName}
                aria-label={provider.providerName}
                aria-selected={selected}
                onClick={() => setSelectedTab(provider.providerId)}
                className={cn(
                  "relative flex h-6 w-7 shrink-0 items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
                  selected
                    ? "bg-sidebar-accent text-sidebar-foreground"
                    : "group/tab text-muted-foreground hover:text-sidebar-foreground",
                )}
              >
                <ProviderGlyph
                  provider={provider}
                  tinted={selected}
                  className={cn(
                    "size-3.5",
                    !selected && "opacity-60 group-hover/tab:opacity-100",
                  )}
                />
                {tone && !selected && activeProvider && (
                  <span
                    aria-hidden="true"
                    className={cn(
                      "absolute right-0.5 top-0.5 size-1.5 rounded-full ring-2 ring-sidebar",
                      tone === "critical"
                        ? "bg-destructive"
                        : "bg-warning",
                    )}
                  />
                )}
              </button>
            );
          })}
        </div>

        <div className="flex min-w-0 flex-1 justify-end">
          {snapshot && (
            <MachinePicker
              machines={snapshot.machines}
              activeMachineId={machineId}
              showAllMachines={snapshot.preferences.showAllMachines}
              onSelect={handleSelectMachine}
            />
          )}
        </div>

        <button
          type="button"
          title="Refresh limits"
          aria-label="Refresh limits"
          disabled={refreshing}
          onClick={() => void loadSnapshot({ force: true })}
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring disabled:opacity-50"
        >
          <BbIcon
            name="RotateCcw"
            aria-hidden="true"
            className={cn("size-3.5", refreshing && "animate-spin")}
          />
        </button>

        <button
          type="button"
          title="Collapse provider limits"
          aria-label="Collapse provider limits"
          onClick={dismiss}
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
        >
          <BbIcon
            name="ChevronDown"
            aria-hidden="true"
            className="size-4"
          />
        </button>
      </div>

      <div
        role="tabpanel"
        className="min-h-0 max-h-96 overflow-y-auto p-2.5"
      >
        {errorText && (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning/10 px-2 py-1 text-[10px] leading-[14px] text-foreground">
            <span className="truncate">Couldn&apos;t refresh. {errorText}</span>
            <button
              type="button"
              onClick={() => void loadSnapshot({ force: true })}
              className="shrink-0 font-medium underline underline-offset-2"
            >
              Retry
            </button>
          </div>
        )}

        {loading && !snapshot ? (
          <div className="py-1 text-[10px] leading-[14px] text-muted-foreground">
            Loading provider limits...
          </div>
        ) : groupByMachine && snapshot ? (
          <MachineGroupedCardBody
            machines={snapshot.machines}
            providers={providersToRender}
            servers={serversToRender}
            showServers={showCardServers && !activeProvider}
          />
        ) : (
          <>
            <ServerMetricsStrip servers={serversToRender} />
            {providersToRender.length === 0 ? (
              serversToRender.length === 0 && (
                <div className="py-1.5 text-[10px] leading-[14px] text-muted-foreground">
                  No visible limits. Adjust providers or quota rows in Settings.
                </div>
              )
            ) : (
              <div className="grid grid-cols-[max-content_minmax(0,1fr)_max-content_max-content] items-center gap-x-3 gap-y-2.5">
                {providersToRender.map((provider, providerIdx) => (
                  <div
                    key={provider.providerId}
                    className={cn(
                      "col-span-full grid grid-cols-subgrid gap-y-1.5",
                      providerIdx > 0 && "border-t border-sidebar-border pt-2.5",
                    )}
                  >
                    {provider.accounts.map((account, accIdx) => (
                      <AccountQuotaRows
                        key={`${account.observation.resourceKey}-${account.observation.hostId ?? "shared"}-${accIdx}`}
                        provider={provider}
                        account={account}
                        showMachinePrefix={true}
                        className={accIdx > 0 ? "pt-1.5" : undefined}
                      />
                    ))}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

type VisibleProviderEntry = SnapshotData["visibleProviders"][number];
type VisibleAccountEntry = VisibleProviderEntry["accounts"][number];

function AccountQuotaRows({
  provider,
  account,
  showMachinePrefix,
  className,
}: {
  provider: VisibleProviderEntry;
  account: VisibleAccountEntry;
  showMachinePrefix: boolean;
  className?: string;
}) {
  const obs = account.observation;
  const headerLabel = showMachinePrefix
    ? account.displayAccountLabel
    : (obs.accountEmail ?? obs.accountLabel ?? provider.providerName);

  return (
    <>
      <div
        className={cn(
          "col-span-full flex h-5 min-w-0 items-center gap-1.5",
          className,
        )}
      >
        <ProviderGlyph
          provider={provider}
          tinted={true}
          className="size-3 shrink-0"
        />
        <span
          title={headerLabel}
          className="min-w-0 flex-1 truncate text-[10px] leading-[14px] font-medium text-sidebar-foreground"
        >
          {headerLabel}
        </span>
        {obs.planLabel && (
          <span className="shrink-0 rounded-sm bg-sidebar-border/60 px-1 py-0.5 text-[10px] leading-none text-muted-foreground">
            {obs.planLabel}
          </span>
        )}
      </div>

      {obs.status !== "ok" ? (
        <div className="col-span-full text-[10px] leading-[14px] text-muted-foreground">
          {formatUnavailableReason(obs)}
        </div>
      ) : account.visibleWindows.length === 0 ? (
        <div className="col-span-full text-[10px] leading-[14px] text-muted-foreground">
          All quota lines hidden in Settings.
        </div>
      ) : (
        account.visibleWindows.map((win) => {
          const clamped = Math.max(0, Math.min(100, Math.round(win.usedPercent)));
          const countdown = formatCompactCountdown(win.resetsAt);
          return (
            <div
              key={win.key}
              title={formatResetTooltip(win.resetsAt)}
              className="col-span-full grid h-5 grid-cols-subgrid items-center text-[10px] leading-[14px]"
            >
              <span className="max-w-24 truncate text-muted-foreground">
                {win.compactLabel}
              </span>
              <div
                aria-hidden="true"
                className="h-1 min-w-0 overflow-hidden rounded-full bg-sidebar-border"
              >
                <div
                  className={cn(
                    "h-full rounded-full transition-all",
                    progressToneClass(win.usedPercent),
                  )}
                  style={{ width: `${Math.max(2, clamped)}%` }}
                />
              </div>
              <span className="text-right tabular-nums text-sidebar-foreground">
                {clamped}%
              </span>
              <span className="min-w-8 text-right tabular-nums text-muted-foreground">
                {countdown ?? "—"}
              </span>
            </div>
          );
        })
      )}
    </>
  );
}

function MachineGroupedCardBody({
  machines,
  providers,
  servers,
  showServers,
}: {
  machines: SnapshotData["machines"];
  providers: VisibleProviderEntry[];
  servers: readonly ServerMetricsSummary[];
  showServers: boolean;
}) {
  const serverByHostId = new Map(servers.map((s) => [s.hostId, s]));
  const itemsByHost = new Map<
    string,
    Array<{ provider: VisibleProviderEntry; account: VisibleAccountEntry }>
  >();

  for (const provider of providers) {
    for (const account of provider.accounts) {
      const key = account.observation.hostId ?? "__shared__";
      const list = itemsByHost.get(key);
      if (list) list.push({ provider, account });
      else itemsByHost.set(key, [{ provider, account }]);
    }
  }

  const sections: Array<{
    key: string;
    name: string;
    isLocal: boolean;
    server: ServerMetricsSummary | null;
    items: Array<{ provider: VisibleProviderEntry; account: VisibleAccountEntry }>;
  }> = [];

  for (const m of machines) {
    const items = itemsByHost.get(m.id) ?? [];
    const srv = showServers ? (serverByHostId.get(m.id) ?? null) : null;
    if (items.length > 0 || srv) {
      sections.push({
        key: m.id,
        name: m.name,
        isLocal: Boolean(m.isLocal),
        server: srv,
        items,
      });
    }
    itemsByHost.delete(m.id);
  }

  for (const [hostKey, items] of itemsByHost.entries()) {
    sections.push({
      key: hostKey,
      name: hostKey === "__shared__" ? "Shared" : hostKey,
      isLocal: false,
      server: showServers ? (serverByHostId.get(hostKey) ?? null) : null,
      items,
    });
  }

  if (sections.length === 0) {
    return (
      <div className="py-1.5 text-[10px] leading-[14px] text-muted-foreground">
        No visible limits. Adjust providers or quota rows in Settings.
      </div>
    );
  }

  return (
    <div className="grid grid-cols-[max-content_minmax(0,1fr)_max-content_max-content] items-center gap-x-3 gap-y-2.5">
      {sections.map((section, sectionIdx) => {
        const showSectionHeader = sections.length > 1 || section.server !== null;
        return (
          <div
            key={section.key}
            className={cn(
              "col-span-full grid grid-cols-subgrid gap-y-1.5",
              sectionIdx > 0 && "border-t border-sidebar-border pt-2.5",
            )}
          >
            {showSectionHeader && (
              <div
                title={
                  section.server
                    ? formatServerTooltip(section.server)
                    : section.name
                }
                className="col-span-full space-y-2 pb-0.5"
              >
                <div className="flex items-center justify-between gap-2 text-[10px] leading-[14px]">
                  <span className="flex min-w-0 items-center gap-1.5 font-semibold text-sidebar-foreground">
                    <BbIcon
                      name={section.isLocal ? "Laptop" : "Server"}
                      aria-hidden="true"
                      className="size-3 shrink-0 text-muted-foreground"
                    />
                    <span className="truncate">{section.name}</span>
                  </span>
                  {section.server?.status === "ok" &&
                  section.server.loadAvg1m !== null ? (
                    <span className="shrink-0 tabular-nums text-muted-foreground">
                      load {section.server.loadAvg1m.toFixed(2)}
                    </span>
                  ) : (
                    section.isLocal &&
                    sections.length > 1 && (
                      <span className="shrink-0 text-[9px] uppercase tracking-wider text-muted-foreground">
                        Local
                      </span>
                    )
                  )}
                </div>
                {section.server && <ServerLoadBars srv={section.server} />}
              </div>
            )}

            {section.items.map(({ provider, account }, itemIdx) => (
              <AccountQuotaRows
                key={`${account.observation.resourceKey}-${section.key}-${itemIdx}`}
                provider={provider}
                account={account}
                showMachinePrefix={false}
                className={
                  itemIdx > 0
                    ? "border-t border-sidebar-border/50 pt-2"
                    : section.server
                      ? "pt-1.5"
                      : undefined
                }
              />
            ))}
          </div>
        );
      })}
    </div>
  );
}

function toggleArrayItem(items: readonly string[], key: string, visible: boolean): string[] {
  const next = new Set(items);
  if (visible) {
    next.delete(key);
  } else {
    next.add(key);
  }
  return [...next];
}

function ToggleSwitch({
  checked,
  disabled = false,
  onCheckedChange,
}: {
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        "relative inline-flex h-4 w-7 shrink-0 cursor-pointer items-center rounded-full border border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40",
        checked ? "bg-primary" : "bg-input",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none block size-3 rounded-full bg-background shadow-sm transition-transform",
          checked ? "translate-x-3" : "translate-x-0.5",
        )}
      />
    </button>
  );
}

function SettingRow({
  title,
  description,
  checked,
  disabled = false,
  indented = false,
  onCheckedChange,
}: {
  title: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  indented?: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-4 py-2.5 first:pt-0 last:pb-0",
        indented && "pl-4",
        disabled && "opacity-55",
      )}
    >
      <div className="min-w-0 space-y-0.5">
        <div className="text-xs font-medium text-foreground">{title}</div>
        <div className="text-[11px] leading-snug text-muted-foreground">
          {description}
        </div>
      </div>
      <ToggleSwitch
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
    </div>
  );
}

function SettingsPanel() {
  const rpc = useRpc<typeof rpcContract>();
  const [snapshot, setSnapshot] = React.useState<SnapshotData | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const suppressNextRealtimeRef = React.useRef(false);

  const loadSnapshot = React.useCallback(
    async (force = false) => {
      if (force) setRefreshing(true);
      try {
        const next = await rpc.call("limits_snapshot", {
          machineId: null,
          force,
        });
        setSnapshot(next);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [rpc],
  );

  React.useEffect(() => {
    void loadSnapshot(false);
  }, [loadSnapshot]);

  useRealtime("limits-changed", () => {
    if (suppressNextRealtimeRef.current) {
      suppressNextRealtimeRef.current = false;
      return;
    }
    void loadSnapshot(false);
  });

  const updatePrefs = React.useCallback(
    async (patch: Partial<LimitsPreferences>) => {
      setSnapshot((prev) =>
        prev ? { ...prev, preferences: { ...prev.preferences, ...patch } } : prev,
      );
      suppressNextRealtimeRef.current = true;
      try {
        const saved = await rpc.call("limits_updatePreferences", patch);
        setSnapshot((prev) => (prev ? { ...prev, preferences: saved } : prev));
      } catch {
        suppressNextRealtimeRef.current = false;
        void loadSnapshot(false);
      }
    },
    [loadSnapshot, rpc],
  );

  const discoveredProviders = React.useMemo(() => {
    if (!snapshot) return [];
    const grouped = new Map<
      string,
      {
        providerId: string;
        providerName: string;
        logoUrl: string | null;
        icon: AccountObservation["icon"];
        iconTint: AccountObservation["iconTint"];
        accounts: Map<
          string,
          { toggleKey: string; label: string; status: string; hostId: string | null }
        >;
        windows: Map<string, { key: string; label: string; compactLabel: string }>;
      }
    >();

    for (const obs of snapshot.allObservations) {
      let entry = grouped.get(obs.providerId);
      if (!entry) {
        entry = {
          providerId: obs.providerId,
          providerName: obs.providerName,
          logoUrl: obs.logoUrl,
          icon: obs.icon,
          iconTint: obs.iconTint,
          accounts: new Map(),
          windows: new Map(),
        };
        grouped.set(obs.providerId, entry);
      }

      const accKey = buildAccountToggleKey(obs);
      if (!entry.accounts.has(accKey)) {
        const labelParts = [
          obs.hostName,
          obs.accountEmail ?? obs.accountLabel ?? null,
        ].filter(Boolean);
        entry.accounts.set(accKey, {
          toggleKey: accKey,
          label:
            labelParts.length > 0
              ? labelParts.join(" · ")
              : `${obs.providerName} account`,
          status: obs.status,
          hostId: obs.hostId,
        });
      }

      for (const w of obs.windows) {
        if (!entry.windows.has(w.key)) {
          entry.windows.set(w.key, {
            key: w.key,
            label: w.label,
            compactLabel: w.compactLabel,
          });
        }
      }
    }
    return [...grouped.values()];
  }, [snapshot]);

  if (loading || !snapshot) {
    return (
      <div className="text-sm text-muted-foreground">
        Loading provider limits configuration...
      </div>
    );
  }

  const prefs = snapshot.preferences;
  const hiddenProviders = new Set(prefs.hiddenProviders);
  const hiddenAccounts = new Set(prefs.hiddenAccounts);
  const hiddenWindows = new Set(prefs.hiddenWindows);
  const localMachineIds = new Set(
    snapshot.machines.filter((m) => m.isLocal).map((m) => m.id),
  );
  const hasMultipleMachines = snapshot.machines.length > 1;

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border p-4">
        <div className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Card &amp; Machines
        </div>
        <div className="divide-y divide-border/60">
          <SettingRow
            title="Show all connected machines"
            description="Aggregate subscriptions across every online machine instead of filtering to one host."
            checked={prefs.showAllMachines}
            onCheckedChange={(value) => void updatePrefs({ showAllMachines: value })}
          />
          <SettingRow
            title="Group by machine"
            description="Show the local machine first, followed by connected remote servers."
            checked={prefs.groupByMachine}
            onCheckedChange={(value) => void updatePrefs({ groupByMachine: value })}
          />
          <SettingRow
            title="Include machine name in account labels"
            description="Prefix account rows with host name when grouped by provider."
            checked={prefs.includeMachineName}
            disabled={prefs.groupByMachine}
            onCheckedChange={(value) =>
              void updatePrefs({ includeMachineName: value })
            }
          />
          <SettingRow
            title="Hide unavailable accounts"
            description="Skip unauthenticated, expired, or uninstalled providers."
            checked={prefs.hideUnavailable}
            onCheckedChange={(value) => void updatePrefs({ hideUnavailable: value })}
          />
          <SettingRow
            title="Machine load in card"
            description="Show CPU, RAM, Swap, Disk bars and 1m load average for every connected machine."
            checked={prefs.showCardServerLoad}
            onCheckedChange={(value) =>
              void updatePrefs({ showCardServerLoad: value })
            }
          />
        </div>
      </div>

      <div className="rounded-lg border border-border p-4">
        <div className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Left Vertical Rail
        </div>
        <div className="divide-y divide-border/60">
          <SettingRow
            title="Subscription quota rings"
            description="Split ring (left: 5h/1d, right: 7d) or full ring for single-period plans. Antigravity rings track Gemini."
            checked={prefs.showRailRings}
            onCheckedChange={(value) => void updatePrefs({ showRailRings: value })}
          />
          <SettingRow
            title="Mark remote server rings"
            description="Add a corner dot on rings belonging to remote machines."
            checked={prefs.showRailServerDot}
            disabled={!prefs.showRailRings}
            indented={true}
            onCheckedChange={(value) =>
              void updatePrefs({ showRailServerDot: value })
            }
          />
          <SettingRow
            title="Machine load square"
            description="Compact 4-bar indicator (CPU, RAM, Swap, Disk) above Settings."
            checked={prefs.showRailServerLoad}
            onCheckedChange={(value) =>
              void updatePrefs({ showRailServerLoad: value })
            }
          />
          {(prefs.railOrder.length > 0 || prefs.railBottomOffset > 0) && (
            <div className="flex items-center justify-between gap-4 pt-2.5">
              <div className="min-w-0 space-y-0.5">
                <div className="text-xs font-medium text-foreground">
                  Custom rail order &amp; position
                </div>
                <div className="text-[11px] leading-snug text-muted-foreground">
                  Drag indicators to reorder or drag the top handle to reposition.
                </div>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  void updatePrefs({ railOrder: [], railBottomOffset: 0 })
                }
              >
                Reset
              </Button>
            </div>
          )}
        </div>
      </div>

      <div className="flex items-center justify-between gap-4 pt-1">
        <div className="text-sm font-medium text-foreground">
          Providers, accounts &amp; quota lines ({discoveredProviders.length})
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={refreshing}
          onClick={() => void loadSnapshot(true)}
        >
          <BbIcon
            name="RotateCcw"
            className={cn("size-3.5", refreshing && "animate-spin")}
          />
          {refreshing ? "Refreshing..." : "Refresh"}
        </Button>
      </div>

      <div className="space-y-3">
        {discoveredProviders.length === 0 ? (
          <div className="rounded-lg border border-border p-4 text-xs text-muted-foreground">
            No usage providers discovered yet. Click Refresh once your agents are connected.
          </div>
        ) : (
          <div className="space-y-3">
            {discoveredProviders.map((provider) => {
              const providerVisible = !hiddenProviders.has(provider.providerId);
              return (
                <div
                  key={provider.providerId}
                  className="space-y-3 rounded-lg border border-border p-4"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <ProviderGlyph
                        provider={provider}
                        tinted={true}
                        className="size-4"
                      />
                      <span className="text-sm font-medium text-foreground">
                        {provider.providerName}
                      </span>
                    </div>
                    <ToggleSwitch
                      checked={providerVisible}
                      onCheckedChange={(checked) =>
                        void updatePrefs({
                          hiddenProviders: toggleArrayItem(
                            prefs.hiddenProviders,
                            provider.providerId,
                            checked,
                          ),
                        })
                      }
                    />
                  </div>

                  {provider.accounts.size > 0 && (
                    <div
                      className={cn(
                        "space-y-1.5 border-t border-border/60 pt-2.5",
                        !providerVisible && "opacity-55",
                      )}
                    >
                      <div className="text-[11px] font-medium text-muted-foreground">
                        Accounts
                      </div>
                      {[...provider.accounts.values()].map((acc) => {
                        const checked = !hiddenAccounts.has(acc.toggleKey);
                        const isLocal =
                          hasMultipleMachines &&
                          acc.hostId !== null &&
                          localMachineIds.has(acc.hostId);
                        return (
                          <label
                            key={acc.toggleKey}
                            className="flex cursor-pointer items-center justify-between gap-2 text-xs"
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <Checkbox
                                checked={checked}
                                onCheckedChange={(value) =>
                                  void updatePrefs({
                                    hiddenAccounts: toggleArrayItem(
                                      prefs.hiddenAccounts,
                                      acc.toggleKey,
                                      value === true,
                                    ),
                                  })
                                }
                              />
                              <span className="truncate text-foreground">
                                {acc.label}
                              </span>
                              {isLocal && (
                                <span className="shrink-0 rounded-sm bg-muted px-1 py-0.5 text-[10px] leading-none text-muted-foreground">
                                  Local
                                </span>
                              )}
                            </span>
                            {acc.status !== "ok" && (
                              <span className="shrink-0 text-muted-foreground">
                                ({acc.status})
                              </span>
                            )}
                          </label>
                        );
                      })}
                    </div>
                  )}

                  {provider.windows.size > 0 && (
                    <div
                      className={cn(
                        "space-y-1.5 border-t border-border/60 pt-2.5",
                        !providerVisible && "opacity-55",
                      )}
                    >
                      <div className="text-[11px] font-medium text-muted-foreground">
                        Quota lines
                      </div>
                      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                        {[...provider.windows.values()].map((w) => {
                          const checked = !hiddenWindows.has(w.key);
                          return (
                            <label
                              key={w.key}
                              className="flex cursor-pointer items-center gap-2 text-xs"
                            >
                              <Checkbox
                                checked={checked}
                                onCheckedChange={(value) =>
                                  void updatePrefs({
                                    hiddenWindows: toggleArrayItem(
                                      prefs.hiddenWindows,
                                      w.key,
                                      value === true,
                                    ),
                                  })
                                }
                              />
                              <span className="text-foreground">
                                {w.compactLabel}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

const RING_CENTER = 14;
const RING_RADIUS = 11.4;
const SPLIT_GAP_DEG = 10;
const SPLIT_SPAN_DEG = 180 - 2 * SPLIT_GAP_DEG;

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function formatRingTooltip(
  accountLabel: string,
  planLabel: string | null,
  spec: RailRingSpec,
): string {
  const header = planLabel ? `${accountLabel} [${planLabel}]` : accountLabel;
  if (spec.mode === "split") {
    const leftPct = clampPercent(spec.left.usedPercent);
    const rightPct = clampPercent(spec.right.usedPercent);
    const leftCd = formatCompactCountdown(spec.left.resetsAt);
    const rightCd = formatCompactCountdown(spec.right.resetsAt);
    const leftLine = `${spec.left.compactLabel}: ${leftPct}%${leftCd ? ` (${leftCd})` : ""}`;
    const rightLine = `${spec.right.compactLabel}: ${rightPct}%${rightCd ? ` (${rightCd})` : ""}`;
    return `${header}\n${leftLine}\n${rightLine}`;
  }
  const pct = clampPercent(spec.window.usedPercent);
  const cd = formatCompactCountdown(spec.window.resetsAt);
  return `${header}\n${spec.window.compactLabel}: ${pct}%${cd ? ` (${cd})` : ""}`;
}

function QuotaRingSvg({ spec }: { spec: RailRingSpec }) {
  if (spec.mode === "split") {
    const leftPct = clampPercent(spec.left.usedPercent);
    const rightPct = clampPercent(spec.right.usedPercent);
    const leftStart = 90 + SPLIT_GAP_DEG;
    const leftTrackEnd = 270 - SPLIT_GAP_DEG;
    const leftFillEnd = leftStart + (leftPct / 100) * SPLIT_SPAN_DEG;
    const rightStart = 90 - SPLIT_GAP_DEG;
    const rightTrackEnd = -90 + SPLIT_GAP_DEG;
    const rightFillEnd = rightStart - (rightPct / 100) * SPLIT_SPAN_DEG;

    return (
      <svg
        width={26}
        height={26}
        viewBox="0 0 28 28"
        aria-hidden="true"
        className="size-[26px] shrink-0"
      >
        <path
          d={describeSvgArc(
            RING_CENTER,
            RING_CENTER,
            RING_RADIUS,
            leftStart,
            leftTrackEnd,
            1,
          )}
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          className="text-sidebar-foreground/20"
        />
        <path
          d={describeSvgArc(
            RING_CENTER,
            RING_CENTER,
            RING_RADIUS,
            rightStart,
            rightTrackEnd,
            0,
          )}
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          className="text-sidebar-foreground/20"
        />
        {leftPct > 0 && (
          <path
            d={describeSvgArc(
              RING_CENTER,
              RING_CENTER,
              RING_RADIUS,
              leftStart,
              leftFillEnd,
              1,
            )}
            fill="none"
            strokeWidth="2.2"
            strokeLinecap="round"
            stroke="currentColor"
            className={cn("transition-all", ringStrokeToneClass(leftPct))}
          />
        )}
        {rightPct > 0 && (
          <path
            d={describeSvgArc(
              RING_CENTER,
              RING_CENTER,
              RING_RADIUS,
              rightStart,
              rightFillEnd,
              0,
            )}
            fill="none"
            strokeWidth="2.2"
            strokeLinecap="round"
            stroke="currentColor"
            className={cn("transition-all", ringStrokeToneClass(rightPct))}
          />
        )}
      </svg>
    );
  }

  const pct = clampPercent(spec.window.usedPercent);
  const fullCircle = pct >= 99.5;
  const endDeg = 90 - (pct / 100) * 360;

  return (
    <svg
      width={26}
      height={26}
      viewBox="0 0 28 28"
      aria-hidden="true"
      className="size-[26px] shrink-0"
    >
      <circle
        cx={RING_CENTER}
        cy={RING_CENTER}
        r={RING_RADIUS}
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        className="text-sidebar-foreground/20"
      />
      {fullCircle ? (
        <circle
          cx={RING_CENTER}
          cy={RING_CENTER}
          r={RING_RADIUS}
          fill="none"
          strokeWidth="2.2"
          stroke="currentColor"
          className={cn("transition-all", ringStrokeToneClass(pct))}
        />
      ) : pct > 0 ? (
        <path
          d={describeSvgArc(
            RING_CENTER,
            RING_CENTER,
            RING_RADIUS,
            90,
            endDeg,
            0,
          )}
          fill="none"
          strokeWidth="2.2"
          strokeLinecap="round"
          stroke="currentColor"
          className={cn("transition-all", ringStrokeToneClass(pct))}
        />
      ) : null}
    </svg>
  );
}

function findRailHostContainer(): HTMLElement | null {
  const nav = document.querySelector<HTMLElement>(
    'nav[data-testid="sidebar-navigation-rail"]',
  );
  if (!nav) return null;
  const navStyle = window.getComputedStyle(nav);
  if (navStyle.display === "flex" && navStyle.flexDirection === "column") {
    return nav;
  }
  return nav.querySelector<HTMLElement>(":scope > div") ?? nav;
}

function computeMaxRailBottomOffset(slotEl: HTMLElement): number {
  const nav = slotEl.closest<HTMLElement>(
    'nav[data-testid="sidebar-navigation-rail"]',
  );
  if (!nav) return 0;
  const navRect = nav.getBoundingClientRect();
  const railList = nav.querySelector<HTMLElement>(
    '[data-testid="app-nav-rail"] > div',
  );
  let occupiedTop = 8;
  if (railList) {
    const listTopInNav = Math.max(
      0,
      railList.getBoundingClientRect().top - navRect.top,
    );
    occupiedTop = listTopInNav + railList.scrollHeight + 10;
  }
  // Account for any other third-party widgets injected into the same rail nav.
  let siblingWidgetsHeight = 0;
  for (const child of Array.from(nav.children)) {
    if (child === slotEl) continue;
    if (
      child.querySelector('[data-testid="app-nav-rail"]') ||
      child.getAttribute("aria-hidden") === "true"
    ) {
      continue;
    }
    siblingWidgetsHeight += (child as HTMLElement).offsetHeight;
  }
  const slotHeight = slotEl.offsetHeight;
  return Math.max(
    0,
    Math.floor(navRect.height - occupiedTop - siblingWidgetsHeight - slotHeight),
  );
}

function RailIndicatorsOverlay({
  onOpenMachine,
}: {
  onOpenMachine: (machineId: string | null) => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [snapshot, setSnapshot] = React.useState<SnapshotData | null>(null);
  const [servers, setServers] = React.useState<ServerMetricsSummary[]>([]);
  const [portalEl, setPortalEl] = React.useState<HTMLDivElement | null>(null);
  const [dragOrder, setDragOrder] = React.useState<string[] | null>(null);
  const [draggingItemId, setDraggingItemId] = React.useState<string | null>(null);
  const [dragBottomOffset, setDragBottomOffset] = React.useState<number | null>(
    null,
  );
  const [draggingModule, setDraggingModule] = React.useState(false);
  const mountedRef = React.useRef(true);
  const quotaRequestRef = React.useRef(0);
  const pollStateRef = React.useRef({ rings: true, servers: true });
  const suppressClickIdRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  React.useEffect(() => {
    let slotEl: HTMLDivElement | null = null;

    const syncMount = () => {
      const target = findRailHostContainer();
      if (!target) {
        if (slotEl && slotEl.isConnected) {
          slotEl.remove();
        }
        setPortalEl((prev) => (prev === null ? prev : null));
        return;
      }

      if (!slotEl) {
        slotEl = document.createElement("div");
        slotEl.setAttribute("data-bb-plugin", "provider-limits");
        slotEl.setAttribute("data-bb-plugin-root", "");
        slotEl.setAttribute("data-bb-plugin-scope-provider-limits", "");
        slotEl.setAttribute("data-provider-limits-rail-slot", "true");
        slotEl.style.display = "none";
        slotEl.className =
          "group/rail mt-auto flex min-h-0 max-h-[45%] w-full shrink-0 flex-col items-center gap-1.5 overflow-y-auto overflow-x-hidden px-1 pb-2 pt-0.5 [scrollbar-width:none]";
      }

      if (slotEl.parentElement !== target) {
        target.appendChild(slotEl);
      }
      setPortalEl((prev) => (prev === slotEl ? prev : slotEl));
    };

    syncMount();
    const observer = new MutationObserver(() => {
      if (
        slotEl &&
        slotEl.isConnected &&
        slotEl.parentElement?.closest('nav[data-testid="sidebar-navigation-rail"]') !== null
      ) {
        return;
      }
      syncMount();
    });
    observer.observe(document.body, { childList: true, subtree: true });

    return () => {
      observer.disconnect();
      if (slotEl && slotEl.isConnected) {
        slotEl.remove();
      }
    };
  }, []);

  const refreshQuotas = React.useCallback(async () => {
    const request = ++quotaRequestRef.current;
    try {
      const next = await rpc.call("limits_snapshot", {
        machineId: null,
        force: false,
      });
      if (!mountedRef.current || request !== quotaRequestRef.current) return;
      pollStateRef.current = {
        rings: next.preferences.showRailRings,
        servers: next.preferences.showRailServerLoad,
      };
      setSnapshot(next);
      setServers(next.servers);
    } catch {
      // Keep last known rail indicators on transient fetch failures.
    }
  }, [rpc]);

  const refreshMetrics = React.useCallback(async () => {
    try {
      const res = await rpc.call("limits_machineMetrics", { force: false });
      if (!mountedRef.current) return;
      pollStateRef.current.servers = res.preferences.showRailServerLoad;
      setServers(res.servers);
    } catch {
      // Ignore transient host polling errors.
    }
  }, [rpc]);

  const persistRailPrefs = React.useCallback(
    async (patch: { railOrder?: string[]; railBottomOffset?: number }) => {
      setSnapshot((prev) =>
        prev ? { ...prev, preferences: { ...prev.preferences, ...patch } } : prev,
      );
      try {
        const saved = await rpc.call("limits_updatePreferences", patch);
        if (mountedRef.current) {
          setSnapshot((prev) => (prev ? { ...prev, preferences: saved } : prev));
        }
      } catch {
        // Ignore transient save errors; next refresh will sync.
      }
    },
    [rpc],
  );

  React.useEffect(() => {
    void refreshQuotas();
    const quotaTimer = window.setInterval(() => {
      if (
        document.visibilityState === "visible" &&
        (pollStateRef.current.rings || pollStateRef.current.servers)
      ) {
        void refreshQuotas();
      }
    }, RAIL_QUOTA_REFRESH_MS);
    const metricsTimer = window.setInterval(() => {
      if (
        document.visibilityState === "visible" &&
        pollStateRef.current.servers
      ) {
        void refreshMetrics();
      }
    }, SYSTEM_METRICS_REFRESH_MS);
    const onFocus = () => {
      if (pollStateRef.current.rings || pollStateRef.current.servers) {
        void refreshQuotas();
      }
      if (pollStateRef.current.servers) {
        void refreshMetrics();
      }
    };
    window.addEventListener("focus", onFocus);
    const onQuotasRefreshed = () => void refreshQuotas();
    window.addEventListener(QUOTAS_REFRESHED_EVENT, onQuotasRefreshed);
    return () => {
      window.clearInterval(quotaTimer);
      window.clearInterval(metricsTimer);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(QUOTAS_REFRESHED_EVENT, onQuotasRefreshed);
    };
  }, [refreshMetrics, refreshQuotas]);

  useRealtime("limits-changed", () => {
    void refreshQuotas();
  });

  const showRings = snapshot ? snapshot.preferences.showRailRings : false;
  const showServers = snapshot ? snapshot.preferences.showRailServerLoad : false;
  const showServerDot = snapshot ? snapshot.preferences.showRailServerDot : false;
  const localMachineIds = new Set(
    (snapshot?.machines ?? []).filter((m) => m.isLocal).map((m) => m.id),
  );
  const hasMultipleMachines = (snapshot?.machines.length ?? 0) > 1;
  const machineRank = new Map(
    (snapshot?.machines ?? []).map((m, idx) => [m.id, idx]),
  );

  const rawRingItems =
    snapshot && showRings
      ? snapshot.visibleProviders.flatMap((provider, providerOrder) =>
          provider.accounts.flatMap((account) => {
            const obs = account.observation;
            if (obs.status !== "ok") return [];
            const spec = selectRailRingSpec(
              account.visibleWindows,
              provider.providerId,
            );
            if (!spec) return [];
            return [
              {
                key: `${obs.resourceKey}-${obs.hostId ?? "shared"}`,
                provider,
                providerOrder,
                hostId: obs.hostId,
                machineOrder:
                  obs.hostId !== null
                    ? (machineRank.get(obs.hostId) ?? Number.MAX_SAFE_INTEGER - 1)
                    : Number.MAX_SAFE_INTEGER,
                isRemoteMachine:
                  obs.hostId !== null && !localMachineIds.has(obs.hostId),
                spec,
                tooltip: formatRingTooltip(
                  account.displayAccountLabel,
                  obs.planLabel,
                  spec,
                ),
              },
            ];
          }),
        )
      : [];

  const ringItems =
    snapshot?.preferences.groupByMachine
      ? [...rawRingItems].sort((a, b) => {
          if (a.machineOrder !== b.machineOrder) {
            return a.machineOrder - b.machineOrder;
          }
          return a.providerOrder - b.providerOrder;
        })
      : rawRingItems;

  // Rail squares are for Linux servers only: idle desktops draw near-empty
  // bars there. Every machine still appears in the card.
  const visibleServers = showServers
    ? servers.filter((srv) => srv.platform === "linux")
    : [];

  type RailEntry =
    | { id: string; kind: "server"; srv: ServerMetricsSummary }
    | { id: string; kind: "ring"; item: (typeof ringItems)[number] };

  const defaultEntries: RailEntry[] = [
    ...visibleServers.map(
      (srv): RailEntry => ({ id: `server:${srv.hostId}`, kind: "server", srv }),
    ),
    ...ringItems.map(
      (item): RailEntry => ({ id: `ring:${item.key}`, kind: "ring", item }),
    ),
  ];

  const activeOrder = dragOrder ?? snapshot?.preferences.railOrder ?? [];
  const orderedEntries = applyRailOrder(defaultEntries, activeOrder);
  const orderedIds = orderedEntries.map((e) => e.id);
  const hasRailContent = orderedEntries.length > 0;
  const desiredBottomOffset =
    dragBottomOffset ?? snapshot?.preferences.railBottomOffset ?? 0;

  // Determine if servers and rings sit in two clean contiguous groups (so we can draw one subtle divider).
  let kindTransitions = 0;
  for (let i = 1; i < orderedEntries.length; i++) {
    if (orderedEntries[i].kind !== orderedEntries[i - 1].kind) {
      kindTransitions += 1;
    }
  }
  const showGroupDivider = kindTransitions === 1;

  React.useEffect(() => {
    if (!portalEl) return;
    portalEl.style.display = hasRailContent ? "" : "none";
    if (!hasRailContent) {
      portalEl.style.marginBottom = "";
      return;
    }

    const syncOffset = () => {
      const maxOffset = computeMaxRailBottomOffset(portalEl);
      const clamped = Math.max(0, Math.min(desiredBottomOffset, maxOffset));
      portalEl.style.marginBottom = clamped > 0 ? `${clamped}px` : "";
    };

    syncOffset();
    const nav = portalEl.closest<HTMLElement>(
      'nav[data-testid="sidebar-navigation-rail"]',
    );
    const railList = nav?.querySelector<HTMLElement>(
      '[data-testid="app-nav-rail"] > div',
    );
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => syncOffset())
        : null;
    if (ro) {
      if (nav) ro.observe(nav);
      if (railList) ro.observe(railList);
      ro.observe(portalEl);
    }
    const mo = railList
      ? new MutationObserver(() => syncOffset())
      : null;
    if (mo && railList) {
      mo.observe(railList, { childList: true, subtree: true });
    }
    window.addEventListener("resize", syncOffset);
    return () => {
      ro?.disconnect();
      mo?.disconnect();
      window.removeEventListener("resize", syncOffset);
    };
  }, [desiredBottomOffset, hasRailContent, orderedEntries.length, portalEl]);

  const handleModuleDragStart = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !portalEl) return;
    event.preventDefault();
    const startY = event.clientY;
    const maxOffset = computeMaxRailBottomOffset(portalEl);
    const startOffset = Math.max(0, Math.min(desiredBottomOffset, maxOffset));
    let latestOffset = startOffset;
    let moved = false;
    setDraggingModule(true);

    const onMove = (moveEvent: PointerEvent) => {
      const deltaY = startY - moveEvent.clientY;
      if (Math.abs(deltaY) >= 2) moved = true;
      const curMax = computeMaxRailBottomOffset(portalEl);
      latestOffset = Math.max(0, Math.min(Math.round(startOffset + deltaY), curMax));
      setDragBottomOffset(latestOffset);
    };

    const onEnd = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      setDraggingModule(false);
      setDragBottomOffset(null);
      if (moved && latestOffset !== (snapshot?.preferences.railBottomOffset ?? 0)) {
        void persistRailPrefs({ railBottomOffset: latestOffset });
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  };

  const handleItemPointerDown = (
    event: React.PointerEvent<HTMLButtonElement>,
    entryId: string,
  ) => {
    if (event.button !== 0 || !portalEl || orderedIds.length < 2) return;
    const startY = event.clientY;
    let currentOrder = [...orderedIds];
    let moved = false;

    const onMove = (moveEvent: PointerEvent) => {
      if (!moved && Math.abs(moveEvent.clientY - startY) < 5) {
        return;
      }
      if (!moved) {
        moved = true;
        setDraggingItemId(entryId);
        setDragOrder(currentOrder);
      }
      const nodes = Array.from(
        portalEl.querySelectorAll<HTMLElement>("[data-rail-item-id]"),
      );
      let hoverId: string | null = null;
      for (const node of nodes) {
        const rect = node.getBoundingClientRect();
        if (moveEvent.clientY >= rect.top && moveEvent.clientY <= rect.bottom) {
          hoverId = node.getAttribute("data-rail-item-id");
          break;
        }
      }
      if (!hoverId && nodes.length > 0) {
        const firstRect = nodes[0].getBoundingClientRect();
        const lastRect = nodes[nodes.length - 1].getBoundingClientRect();
        if (moveEvent.clientY < firstRect.top) {
          hoverId = nodes[0].getAttribute("data-rail-item-id");
        } else if (moveEvent.clientY > lastRect.bottom) {
          hoverId = nodes[nodes.length - 1].getAttribute("data-rail-item-id");
        }
      }
      if (hoverId && hoverId !== entryId) {
        const nextOrder = reorderIds(currentOrder, entryId, hoverId);
        if (nextOrder.some((id, idx) => id !== currentOrder[idx])) {
          currentOrder = nextOrder;
          setDragOrder(nextOrder);
        }
      }
    };

    const onEnd = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      if (moved) {
        suppressClickIdRef.current = entryId;
        window.setTimeout(() => {
          if (suppressClickIdRef.current === entryId) {
            suppressClickIdRef.current = null;
          }
        }, 0);
        setDraggingItemId(null);
        setDragOrder(null);
        void persistRailPrefs({ railOrder: currentOrder });
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  };

  if (!portalEl || !snapshot || !hasRailContent) {
    return null;
  }

  return createPortal(
    <>
      <button
        type="button"
        title="Drag to move up/down in free space · Double-click to reset"
        aria-label="Move limits block vertically"
        onPointerDown={handleModuleDragStart}
        onDoubleClick={() => void persistRailPrefs({ railBottomOffset: 0 })}
        className="flex h-2.5 w-full shrink-0 cursor-grab items-center justify-center focus-visible:outline-none active:cursor-grabbing"
      >
        <span
          aria-hidden="true"
          className={cn(
            "h-[3px] w-4 rounded-full transition-opacity",
            draggingModule
              ? "bg-sidebar-foreground/60 opacity-100"
              : "bg-sidebar-foreground/25 opacity-0 group-hover/rail:opacity-100 hover:bg-sidebar-foreground/55",
          )}
        />
      </button>

      {orderedEntries.map((entry, idx) => {
        const dividerBefore =
          showGroupDivider && idx > 0 && entry.kind !== orderedEntries[idx - 1].kind;
        const isDragging = draggingItemId === entry.id;

        if (entry.kind === "server") {
          const srv = entry.srv;
          const bars =
            srv.status === "ok"
              ? [
                  { key: "cpu", val: srv.cpuPercent ?? 0, off: false },
                  { key: "ram", val: srv.ram?.usedPercent ?? 0, off: !srv.ram },
                  { key: "swap", val: srv.swap?.usedPercent ?? 0, off: !srv.swap },
                  { key: "disk", val: srv.disk?.usedPercent ?? 0, off: !srv.disk },
                ]
              : [];
          return (
            <React.Fragment key={entry.id}>
              {dividerBefore && (
                <div
                  aria-hidden="true"
                  className="h-px w-3.5 shrink-0 bg-sidebar-border/80"
                />
              )}
              <button
                type="button"
                data-rail-item-id={entry.id}
                title={formatServerTooltip(srv)}
                aria-label={formatServerTooltip(srv)}
                onPointerDown={(e) => handleItemPointerDown(e, entry.id)}
                onClick={() => {
                  if (suppressClickIdRef.current === entry.id) {
                    suppressClickIdRef.current = null;
                    return;
                  }
                  onOpenMachine(srv.hostId);
                }}
                className={cn(
                  "flex size-7 shrink-0 touch-none items-end justify-center gap-[2px] rounded-[7px] border border-sidebar-foreground/15 bg-sidebar-accent/35 p-[5px] transition-all hover:bg-sidebar-accent/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
                  isDragging && "scale-105 cursor-grabbing opacity-80 ring-1 ring-sidebar-foreground/40",
                )}
              >
                {srv.status === "ok" ? (
                  bars.map((bar) => {
                    const clamped = Math.max(0, Math.min(100, Math.round(bar.val)));
                    return (
                      <span
                        key={bar.key}
                        className="flex h-full w-[3px] items-end overflow-hidden rounded-[1.5px] bg-sidebar-foreground/12"
                      >
                        {!bar.off && (
                          <span
                            className={cn(
                              "w-full rounded-[1.5px] transition-all",
                              progressToneClass(clamped),
                            )}
                            style={{
                              height: `${clamped > 0 ? Math.max(12, clamped) : 0}%`,
                            }}
                          />
                        )}
                      </span>
                    );
                  })
                ) : (
                  <BbIcon
                    name="Server"
                    aria-hidden="true"
                    className="size-3.5 self-center text-muted-foreground"
                  />
                )}
              </button>
            </React.Fragment>
          );
        }

        const item = entry.item;
        return (
          <React.Fragment key={entry.id}>
            {dividerBefore && (
              <div
                aria-hidden="true"
                className="h-px w-3.5 shrink-0 bg-sidebar-border/80"
              />
            )}
            <button
              type="button"
              data-rail-item-id={entry.id}
              title={item.tooltip}
              aria-label={item.tooltip}
              onPointerDown={(e) => handleItemPointerDown(e, entry.id)}
              onClick={() => {
                if (suppressClickIdRef.current === entry.id) {
                  suppressClickIdRef.current = null;
                  return;
                }
                onOpenMachine(
                  snapshot.preferences.showAllMachines ? null : item.hostId,
                );
              }}
              className={cn(
                "relative flex size-7 shrink-0 touch-none items-center justify-center rounded-full transition-all hover:bg-sidebar-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
                isDragging && "scale-105 cursor-grabbing opacity-80 ring-1 ring-sidebar-foreground/40",
              )}
            >
              <QuotaRingSvg spec={item.spec} />
              <span className="pointer-events-none absolute flex size-3 items-center justify-center overflow-hidden">
                <ProviderGlyph
                  provider={item.provider}
                  tinted={true}
                  className="size-3"
                />
              </span>
              {showServerDot && hasMultipleMachines && item.isRemoteMachine && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute bottom-0 right-0 size-1.5 rounded-full bg-sky-400/90 ring-[1.5px] ring-sidebar"
                />
              )}
            </button>
          </React.Fragment>
        );
      })}
    </>,
    portalEl,
  );
}

export default definePluginApp((app) => {
  app.experimental_icons.register({
    name: "provider-limits-gauge",
    component: ProviderLimitsFooterIcon,
  });

  app.slots.experimental_providerIcon({
    providerKind: "agent",
    providerId: "Antigravity",
    icon: AntigravityMark,
  });

  const footerController = app.experimental_sidebarFooter.register({
    kind: "disclosure",
    id: "provider-limits",
    label: "Provider limits",
    icon: "provider-limits-gauge",
    component: SidebarLimitsCard,
  });

  app.slots.experimental_appOverlay({
    id: "rail-indicators",
    component: () => (
      <RailIndicatorsOverlay
        onOpenMachine={(targetMachineId) => {
          writeStoredMachineId(targetMachineId);
          window.dispatchEvent(
            new CustomEvent(OPEN_MACHINE_EVENT, {
              detail: { machineId: targetMachineId },
            }),
          );
          footerController.open();
        }}
      />
    ),
  });

  app.slots.settingsSection({
    id: "provider-limits",
    title: "Provider Limits",
    description:
      "Configure multi-machine aggregation, provider visibility, accounts, and individual quota lines.",
    component: SettingsPanel,
  });
});
