import { z } from "zod";

export const normalizedWindowSchema = z.object({
  key: z.string().min(1),
  id: z.string().min(1),
  kind: z.enum(["five-hour", "daily", "weekly", "custom"]),
  label: z.string().min(1),
  compactLabel: z.string().min(1),
  usedPercent: z.number().nonnegative(),
  resetsAt: z.string().nullable(),
  model: z.string().nullable(),
  cost: z
    .object({
      usedUsdCents: z.number().nonnegative(),
      limitUsdCents: z.number().positive(),
    })
    .nullable(),
});

export type NormalizedWindow = z.infer<typeof normalizedWindowSchema>;

export const usageStatusSchema = z.enum([
  "ok",
  "not_installed",
  "unauthenticated",
  "expired",
  "error",
]);

export type UsageStatus = z.infer<typeof usageStatusSchema>;

export const accountObservationSchema = z.object({
  resourceKey: z.string().min(1),
  providerId: z.string().min(1),
  providerName: z.string().min(1),
  logoUrl: z.string().nullable(),
  icon: z
    .union([z.object({ glyph: z.string() }), z.string()])
    .nullable()
    .default(null),
  iconTint: z
    .object({ light: z.string(), dark: z.string() })
    .nullable()
    .default(null),
  sourcePluginId: z.string().min(1),
  hostId: z.string().nullable(),
  hostName: z.string().nullable(),
  accountKey: z.string().nullable(),
  accountEmail: z.string().nullable(),
  accountLabel: z.string().nullable(),
  planLabel: z.string().nullable(),
  status: usageStatusSchema,
  errorMessage: z.string().nullable(),
  observedAt: z.number().int().nonnegative().nullable(),
  windows: z.array(normalizedWindowSchema),
});

export type AccountObservation = z.infer<typeof accountObservationSchema>;

export const preferencesSchema = z.object({
  showAllMachines: z.boolean().default(true),
  groupByMachine: z.boolean().default(true),
  includeMachineName: z.boolean().default(true),
  hideUnavailable: z.boolean().default(true),
  showRailRings: z.boolean().default(true),
  showRailServerLoad: z.boolean().default(true),
  showRailServerDot: z.boolean().default(true),
  showCardServerLoad: z.boolean().default(true),
  railOrder: z.array(z.string()).default([]),
  railBottomOffset: z.number().min(0).max(2000).default(0),
  showServerMetrics: z.boolean().optional(),
  hiddenProviders: z.array(z.string()).default([]),
  hiddenWindows: z.array(z.string()).default([]),
  hiddenAccounts: z.array(z.string()).default([]),
});

export type LimitsPreferences = z.infer<typeof preferencesSchema>;

export const DEFAULT_PREFERENCES: LimitsPreferences = {
  showAllMachines: true,
  groupByMachine: true,
  includeMachineName: true,
  hideUnavailable: true,
  showRailRings: true,
  showRailServerLoad: true,
  showRailServerDot: true,
  showCardServerLoad: true,
  railOrder: [],
  railBottomOffset: 0,
  hiddenProviders: [],
  hiddenWindows: [],
  hiddenAccounts: [],
};

/**
 * Apply a saved user order of rail entry IDs while preserving the default order
 * for any newly discovered items not yet present in `savedOrder`.
 */
export function applyRailOrder<T extends { id: string }>(
  items: readonly T[],
  savedOrder: readonly string[],
): T[] {
  if (savedOrder.length === 0) return [...items];
  const rank = new Map(savedOrder.map((id, idx) => [id, idx]));
  return items
    .map((item, idx) => ({ item, idx, order: rank.get(item.id) }))
    .sort((a, b) => {
      if (a.order !== undefined && b.order !== undefined) {
        return a.order - b.order;
      }
      if (a.order !== undefined) return -1;
      if (b.order !== undefined) return 1;
      return a.idx - b.idx;
    })
    .map((entry) => entry.item);
}

/**
 * Move `fromId` to the position of `toId` inside `ids`, returning a new array.
 */
export function reorderIds(
  ids: readonly string[],
  fromId: string,
  toId: string,
): string[] {
  const fromIdx = ids.indexOf(fromId);
  const toIdx = ids.indexOf(toId);
  if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) {
    return [...ids];
  }
  const next = [...ids];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  return next;
}

const SHORT_HORIZON_PRIORITY: Partial<Record<NormalizedWindow["kind"], number>> = {
  "five-hour": 0,
  daily: 1,
};

function pickHighestUsage(
  windows: readonly NormalizedWindow[],
): NormalizedWindow | null {
  let best: NormalizedWindow | null = null;
  for (const w of windows) {
    if (!best || w.usedPercent > best.usedPercent) {
      best = w;
    }
  }
  return best;
}

/**
 * Filter a subscription's visible windows down to its primary quota pool for
 * compact indicators (rail rings, tab alert tones):
 * 1. If the provider exposes model-agnostic windows (`model === null`), prefer
 *    those over secondary per-model sub-quotas.
 * 2. For Antigravity (or any set containing Gemini windows alongside 3P
 *    Claude/GPT windows), prefer Gemini unless the user hid all Gemini lines.
 * 3. Otherwise keep the first model group in display order so different model
 *    pools are never mixed across left/right halves of one ring.
 */
export function selectPrimaryQuotaWindows(
  windows: readonly NormalizedWindow[],
  providerId?: string,
): NormalizedWindow[] {
  if (windows.length <= 1) return [...windows];

  const general = windows.filter((w) => !w.model);
  if (general.length > 0) return general;

  const gemini = windows.filter(
    (w) => w.model?.trim().toLowerCase() === "gemini",
  );
  if (
    gemini.length > 0 &&
    (!providerId || isAntigravityProviderId(providerId))
  ) {
    return gemini;
  }

  const firstModel = windows[0]?.model?.trim().toLowerCase();
  if (!firstModel) return [...windows];
  return windows.filter((w) => w.model?.trim().toLowerCase() === firstModel);
}

export type RailRingSpec =
  | {
      mode: "split";
      left: NormalizedWindow;
      right: NormalizedWindow;
    }
  | {
      mode: "single";
      window: NormalizedWindow;
    };

/**
 * Select rail ring metrics for a subscription account:
 * - Restricts to the primary quota pool (e.g. Gemini for Antigravity, never
 *   mixing in 3P Claude/GPT unless Gemini itself was hidden).
 * - When both a shorter horizon (5h/daily) and a weekly (7d) horizon exist,
 *   returns "split" (left = shorter period, right = longer 7d period).
 * - Otherwise returns "single" for a single full-circle indicator.
 */
export function selectRailRingSpec(
  windows: readonly NormalizedWindow[],
  providerId?: string,
): RailRingSpec | null {
  const pool = selectPrimaryQuotaWindows(windows, providerId);
  if (pool.length === 0) return null;

  let shortBest: NormalizedWindow | null = null;
  let shortPriority = Number.MAX_SAFE_INTEGER;
  const weeklyWindows: NormalizedWindow[] = [];
  const customWindows: NormalizedWindow[] = [];

  for (const w of pool) {
    const shortPrio = SHORT_HORIZON_PRIORITY[w.kind];
    if (shortPrio !== undefined) {
      if (
        shortPrio < shortPriority ||
        (shortPrio === shortPriority &&
          shortBest !== null &&
          w.usedPercent > shortBest.usedPercent)
      ) {
        shortBest = w;
        shortPriority = shortPrio;
      }
      continue;
    }
    if (w.kind === "weekly") {
      weeklyWindows.push(w);
    } else {
      customWindows.push(w);
    }
  }

  const longBest = pickHighestUsage(weeklyWindows);
  if (shortBest && longBest) {
    return {
      mode: "split",
      left: shortBest,
      right: longBest,
    };
  }

  const single = longBest ?? shortBest ?? pickHighestUsage(customWindows);
  return single ? { mode: "single", window: single } : null;
}

export function selectJuniorQuotaWindow(
  windows: readonly NormalizedWindow[],
  providerId?: string,
): NormalizedWindow | null {
  const spec = selectRailRingSpec(windows, providerId);
  if (!spec) return null;
  return spec.mode === "split" ? spec.left : spec.window;
}

function polarPoint(cx: number, cy: number, r: number, angleDeg: number): {
  x: number;
  y: number;
} {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: Number((cx + r * Math.cos(rad)).toFixed(3)),
    y: Number((cy + r * Math.sin(rad)).toFixed(3)),
  };
}

/**
 * Build an SVG path `A` command from startDeg to endDeg in screen coords
 * (0° = 3 o'clock, 90° = 6 o'clock, 180° = 9 o'clock, -90° = 12 o'clock).
 */
export function describeSvgArc(
  cx: number,
  cy: number,
  r: number,
  startDeg: number,
  endDeg: number,
  sweep: 0 | 1,
): string {
  const start = polarPoint(cx, cy, r, startDeg);
  const end = polarPoint(cx, cy, r, endDeg);
  const span = sweep === 1 ? endDeg - startDeg : startDeg - endDeg;
  const largeArc = Math.abs(span) > 180 ? 1 : 0;
  return `M ${start.x} ${start.y} A ${r} ${r} 0 ${largeArc} ${sweep} ${end.x} ${end.y}`;
}

export interface RawExternalWindow {
  kind?: "five-hour" | "daily" | "weekly" | "custom";
  id?: string;
  label: string;
  usedPercent: number;
  resetsAt?: string | null;
  model?: string | null;
  cost?: { usedUsdCents: number; limitUsdCents: number } | null;
}

export function formatWindowLabels(w: RawExternalWindow): {
  label: string;
  compactLabel: string;
} {
  const kind = w.kind ?? "custom";
  const model = w.model?.trim() || null;

  if (kind === "five-hour") {
    return {
      label: model ? `Five-hour limit · ${model}` : "Five-hour limit",
      compactLabel: model ? `5h · ${model}` : "5h",
    };
  }
  if (kind === "weekly") {
    return {
      label: model ? `Weekly · ${model}` : "Weekly limit",
      compactLabel: model ? `7d · ${model}` : "7d",
    };
  }
  if (kind === "daily") {
    return {
      label: model ? `Daily · ${model}` : "Daily limit",
      compactLabel: model ? `1d · ${model}` : "1d",
    };
  }
  return {
    label: w.label,
    compactLabel: w.label,
  };
}

export function buildWindowKey(providerId: string, window: RawExternalWindow): string {
  const rawId = (window.id ?? "").replace(/^\d+:/, "").trim();
  const base =
    window.kind && window.kind !== "custom"
      ? `${window.kind}:${(window.model ?? "").trim().toLowerCase()}`
      : (rawId || window.label).trim().toLowerCase();
  return `${providerId}::${base}`;
}

export function buildAccountToggleKey(obs: Pick<AccountObservation, "providerId" | "accountKey" | "accountEmail" | "hostId" | "resourceKey">): string {
  const identity =
    obs.accountKey ??
    obs.accountEmail ??
    (obs.hostId ? `host:${obs.hostId}` : obs.resourceKey);
  return `${obs.providerId}::${identity}`;
}

export function normalizeExternalWindows(
  providerId: string,
  windows: readonly RawExternalWindow[],
): NormalizedWindow[] {
  return windows.map((w, idx) => {
    const { label, compactLabel } = formatWindowLabels(w);
    return {
      key: buildWindowKey(providerId, w),
      id: w.id ?? `${providerId}-${idx}`,
      kind: w.kind ?? "custom",
      label,
      compactLabel,
      usedPercent: w.usedPercent,
      resetsAt: w.resetsAt ?? null,
      model: w.model ?? null,
      cost: w.cost ?? null,
    };
  });
}

export const ANTIGRAVITY_CANONICAL_PROVIDER_ID = "Antigravity";

export function isAntigravityProviderId(providerId: string): boolean {
  const normalized = providerId.trim().toLowerCase();
  return normalized === "antigravity" || normalized === "acp-antigravity";
}

function normalizeAntigravityObservation(
  obs: AccountObservation,
  fallbackLogoUrl: string | null,
  fallbackIconTint: AccountObservation["iconTint"],
): AccountObservation {
  const logoUrl = obs.logoUrl ?? fallbackLogoUrl;
  const iconTint = obs.iconTint ?? fallbackIconTint;
  if (obs.providerId === ANTIGRAVITY_CANONICAL_PROVIDER_ID) {
    return {
      ...obs,
      logoUrl,
      iconTint,
    };
  }
  return {
    ...obs,
    providerId: ANTIGRAVITY_CANONICAL_PROVIDER_ID,
    providerName: "Antigravity",
    logoUrl,
    iconTint,
    windows: obs.windows.map((w) => ({
      ...w,
      key: buildWindowKey(ANTIGRAVITY_CANONICAL_PROVIDER_ID, w),
    })),
  };
}

/**
 * Reconcile Antigravity observations coming from both the built-in direct
 * collector ("Antigravity") and BB's provider-acp ("acp-antigravity").
 * Prefers the richer direct observation per host (keeps email + plan tier),
 * falls back to provider-acp when direct collection fails, and shares catalog
 * branding so only one Antigravity provider group is ever shown.
 */
export function reconcileAntigravityObservations(
  observations: readonly AccountObservation[],
): AccountObservation[] {
  let sharedLogoUrl: string | null = null;
  let sharedIconTint: AccountObservation["iconTint"] = null;
  const antigravityByHost = new Map<string, AccountObservation[]>();
  const nonAntigravity: AccountObservation[] = [];

  for (const obs of observations) {
    if (!isAntigravityProviderId(obs.providerId)) {
      nonAntigravity.push(obs);
      continue;
    }
    if (!sharedLogoUrl && obs.logoUrl) sharedLogoUrl = obs.logoUrl;
    if (!sharedIconTint && obs.iconTint) sharedIconTint = obs.iconTint;
    const hostKey = obs.hostId ?? obs.resourceKey;
    const bucket = antigravityByHost.get(hostKey);
    if (bucket) bucket.push(obs);
    else antigravityByHost.set(hostKey, [obs]);
  }

  const reconciledAntigravity: AccountObservation[] = [];
  for (const group of antigravityByHost.values()) {
    const direct = group.find(
      (o) =>
        o.providerId === ANTIGRAVITY_CANONICAL_PROVIDER_ID &&
        o.sourcePluginId !== "provider-acp",
    );
    const external = group.find((o) => o !== direct);

    const hostLogoUrl = external?.logoUrl ?? direct?.logoUrl ?? sharedLogoUrl;
    const hostIconTint = external?.iconTint ?? direct?.iconTint ?? sharedIconTint;

    if (
      direct &&
      (direct.status === "ok" || !external || external.status !== "ok")
    ) {
      reconciledAntigravity.push(
        normalizeAntigravityObservation(direct, hostLogoUrl, hostIconTint),
      );
    } else if (external) {
      reconciledAntigravity.push(
        normalizeAntigravityObservation(external, hostLogoUrl, hostIconTint),
      );
    }
  }

  return [...nonAntigravity, ...reconciledAntigravity];
}

/**
 * Select observations for either all connected machines (deduplicating identical
 * accounts per provider) or a single chosen host.
 */
export function selectObservationsForScope(
  observations: readonly AccountObservation[],
  selectedMachineId: string | null,
  showAllMachines: boolean,
): AccountObservation[] {
  const targetMachineId =
    selectedMachineId && selectedMachineId !== "all" ? selectedMachineId : null;

  // When showAllMachines is false, restrict to the selected host (if any).
  const scoped =
    !showAllMachines && targetMachineId
      ? observations.filter(
          (obs) => obs.hostId === null || obs.hostId === targetMachineId,
        )
      : observations;

  // Prioritize the selected machine's observation first so deduplication preserves it.
  const ordered = [...scoped].sort((a, b) => {
    if (targetMachineId) {
      const aSelected = a.hostId === targetMachineId ? 0 : 1;
      const bSelected = b.hostId === targetMachineId ? 0 : 1;
      if (aSelected !== bSelected) return aSelected - bSelected;
    }
    return 0;
  });

  const result: AccountObservation[] = [];
  const seenAccountIndex = new Map<string, number>();

  for (const obs of ordered) {
    const dedupeIdentity = obs.accountKey ?? obs.accountEmail;
    if (!dedupeIdentity) {
      // Keep distinct host errors/unauthenticated rows per host when not yet deduplicable.
      const hostKey = `${obs.providerId}::host:${obs.hostId ?? obs.resourceKey}`;
      if (!seenAccountIndex.has(hostKey)) {
        seenAccountIndex.set(hostKey, result.length);
        result.push(obs);
      }
      continue;
    }

    const key = `${obs.providerId}::${dedupeIdentity}`;
    const existingIdx = seenAccountIndex.get(key);
    if (existingIdx === undefined) {
      seenAccountIndex.set(key, result.length);
      result.push(obs);
    } else if (result[existingIdx].status !== "ok" && obs.status === "ok") {
      result[existingIdx] = obs;
    }
  }

  return result;
}

export function formatAccountDisplayLabel(
  obs: AccountObservation,
  prefs: LimitsPreferences,
  totalAccountsForProvider: number,
): string {
  const baseEmail = obs.accountEmail ?? obs.accountLabel ?? obs.providerName;
  if (
    prefs.includeMachineName &&
    obs.hostName &&
    (prefs.showAllMachines || totalAccountsForProvider > 1)
  ) {
    if (obs.accountEmail) {
      return `${obs.hostName} · ${obs.accountEmail}`;
    }
    if (obs.accountLabel && obs.accountLabel !== obs.hostName) {
      return `${obs.hostName} · ${obs.accountLabel}`;
    }
    return obs.hostName;
  }
  return baseEmail;
}

export function filterVisibleObservations(
  observations: readonly AccountObservation[],
  prefs: LimitsPreferences,
): {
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
} {
  const hiddenProviders = new Set(prefs.hiddenProviders);
  const hiddenWindows = new Set(prefs.hiddenWindows);
  const hiddenAccounts = new Set(prefs.hiddenAccounts);

  const byProvider = new Map<string, AccountObservation[]>();
  for (const obs of observations) {
    if (hiddenProviders.has(obs.providerId)) continue;
    if (prefs.hideUnavailable && obs.status !== "ok") continue;
    if (hiddenAccounts.has(buildAccountToggleKey(obs))) continue;

    const list = byProvider.get(obs.providerId);
    if (list) list.push(obs);
    else byProvider.set(obs.providerId, [obs]);
  }

  const visibleProviders = [...byProvider.entries()].map(([, list]) => {
    const first = list[0];
    return {
      providerId: first.providerId,
      providerName: first.providerName,
      logoUrl: first.logoUrl,
      icon: first.icon,
      iconTint: first.iconTint,
      accounts: list.map((obs) => ({
        observation: obs,
        displayAccountLabel: formatAccountDisplayLabel(obs, prefs, list.length),
        visibleWindows: obs.windows.filter((w) => !hiddenWindows.has(w.key)),
      })),
    };
  });

  return { visibleProviders };
}
