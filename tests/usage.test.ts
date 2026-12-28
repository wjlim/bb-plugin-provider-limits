import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  normalizeQuotaWindows,
  readAntigravityUsage,
  resolveAccountEmail,
} from "../antigravity-usage.ts";
import {
  applyRailOrder,
  buildAccountToggleKey,
  buildWindowKey,
  DEFAULT_PREFERENCES,
  describeSvgArc,
  filterVisibleObservations,
  normalizeExternalWindows,
  reconcileAntigravityObservations,
  reorderIds,
  selectJuniorQuotaWindow,
  selectObservationsForScope,
  selectRailRingSpec,
  type AccountObservation,
} from "../limits-model.ts";
import {
  computeCpuPercentFromTicks,
  computeDiskMetricFromStatfs,
  parseLoadAvg1m,
  parseProcMeminfo,
  parseProcStatCpu,
  readSystemMetrics,
  parseVmStatUsedBytes,
  parseSwapUsage,
  resetCpuSampleCacheForTest,
} from "../system-metrics.ts";

function makeJwtWithEmail(email: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ email })).toString("base64url");
  return `${header}.${payload}.sig`;
}

function makeObservation(
  overrides: Partial<AccountObservation> = {},
): AccountObservation {
  const providerId = overrides.providerId ?? "codex";
  return {
    resourceKey: overrides.resourceKey ?? `${providerId}:default`,
    providerId,
    providerName: overrides.providerName ?? providerId,
    logoUrl: overrides.logoUrl ?? null,
    icon: overrides.icon ?? null,
    iconTint: overrides.iconTint ?? null,
    sourcePluginId: overrides.sourcePluginId ?? `bb--${providerId}`,
    hostId: "hostId" in overrides ? overrides.hostId ?? null : "host_1",
    hostName: "hostName" in overrides ? overrides.hostName ?? null : "Desktop",
    accountKey:
      "accountKey" in overrides ? overrides.accountKey ?? null : "user@example.com",
    accountEmail:
      "accountEmail" in overrides
        ? overrides.accountEmail ?? null
        : "user@example.com",
    accountLabel: overrides.accountLabel ?? "Desktop",
    planLabel: overrides.planLabel ?? "Pro",
    status: overrides.status ?? "ok",
    errorMessage: overrides.errorMessage ?? null,
    observedAt: overrides.observedAt ?? 1_700_000_000_000,
    windows: overrides.windows ?? [],
  };
}

test("resolveAccountEmail reads direct email and JWT payload", () => {
  assert.equal(resolveAccountEmail(null), null);
  assert.equal(
    resolveAccountEmail({ id_token_email: "direct@example.com" }),
    "direct@example.com",
  );
  assert.equal(
    resolveAccountEmail({ id_token: makeJwtWithEmail("jwt@example.com") }),
    "jwt@example.com",
  );
});

test("normalizeQuotaWindows maps all 4 Antigravity windows cleanly", () => {
  const windows = normalizeQuotaWindows(
    {
      groups: [
        {
          displayName: "Gemini",
          buckets: [
            {
              bucketId: "0:gemini-5h",
              window: "5h",
              remainingFraction: 0.47,
              resetTime: "2026-12-01T10:00:00Z",
            },
            {
              bucketId: "1:gemini-weekly",
              window: "weekly",
              remainingFraction: 0.86,
              resetTime: "2026-12-07T10:00:00Z",
            },
          ],
        },
        {
          displayName: "Claude / GPT",
          buckets: [
            {
              bucketId: "2:3p-5h",
              window: "5h",
              remainingFraction: 1,
              resetTime: null,
            },
            {
              bucketId: "3:3p-weekly",
              window: "weekly",
              remainingFraction: 0.9,
              resetTime: "2026-12-07T10:00:00Z",
            },
          ],
        },
      ],
    },
    null,
  );

  assert.equal(windows.length, 4);
  assert.deepEqual(
    windows.map((w) => ({ id: w.id, kind: w.kind, model: w.model, used: w.usedPercent })),
    [
      { id: "0:gemini-5h", kind: "five-hour", model: "Gemini", used: 53 },
      { id: "1:gemini-weekly", kind: "weekly", model: "Gemini", used: 14 },
      { id: "2:3p-5h", kind: "five-hour", model: "Claude/GPT", used: 0 },
      { id: "3:3p-weekly", kind: "weekly", model: "Claude/GPT", used: 10 },
    ],
  );
});

test("readAntigravityUsage fetches email, plan tier, and all quota windows", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bb-provider-limits-"));
  const tokenPath = join(dir, "antigravity-oauth-token");
  try {
    await writeFile(
      tokenPath,
      JSON.stringify({
        token: {
          access_token: "test-access-token",
          expiry: new Date(Date.now() + 3_600_000).toISOString(),
        },
        id_token: makeJwtWithEmail("member1@example.com"),
      }),
      "utf8",
    );

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/v1internal:loadCodeAssist")) {
        return new Response(
          JSON.stringify({
            cloudaicompanionProject: "projects/demo-proj",
            paidTier: { id: "g1-pro-tier", name: "Google AI Pro" },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/v1internal:retrieveUserQuotaSummary")) {
        return new Response(
          JSON.stringify({
            groups: [
              {
                displayName: "Gemini",
                buckets: [
                  { bucketId: "g-5h", window: "5h", remainingFraction: 0.7 },
                  { bucketId: "g-7d", window: "weekly", remainingFraction: 0.92 },
                ],
              },
              {
                displayName: "Claude/GPT",
                buckets: [
                  { bucketId: "c-5h", window: "5h", remainingFraction: 1.0 },
                  { bucketId: "c-7d", window: "weekly", remainingFraction: 0.95 },
                ],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/v1internal:retrieveUserQuota")) {
        return new Response(JSON.stringify({ buckets: [] }), { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    };

    const result = await readAntigravityUsage({
      tokenPath,
      fetcher: mockFetch,
      baseUrl: "https://mock.local",
    });

    assert.equal(result.status, "ok");
    if (result.status !== "ok") throw new Error("expected ok");
    assert.equal(result.accountEmail, "member1@example.com");
    assert.equal(result.planLabel, "Google AI Pro");
    assert.equal(result.windows.length, 4);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("selectObservationsForScope aggregates multi-machine distinct accounts and deduplicates shared ones", () => {
  const agDesktop = makeObservation({
    providerId: "Antigravity",
    providerName: "Antigravity",
    resourceKey: "ag:host_desktop",
    hostId: "host_desktop",
    hostName: "Desktop",
    accountKey: "alice@example.com",
    accountEmail: "alice@example.com",
  });
  const agServer = makeObservation({
    providerId: "Antigravity",
    providerName: "Antigravity",
    resourceKey: "ag:host_server",
    hostId: "host_server",
    hostName: "Server",
    accountKey: "bob@example.com",
    accountEmail: "bob@example.com",
  });
  const codexDesktop = makeObservation({
    providerId: "codex",
    providerName: "Codex",
    resourceKey: "codex:host_desktop",
    hostId: "host_desktop",
    hostName: "Desktop",
    accountKey: "shared@example.com",
    accountEmail: "shared@example.com",
  });
  const codexServer = makeObservation({
    providerId: "codex",
    providerName: "Codex",
    resourceKey: "codex:host_server",
    hostId: "host_server",
    hostName: "Server",
    accountKey: "shared@example.com",
    accountEmail: "shared@example.com",
  });

  const allScoped = selectObservationsForScope(
    [agDesktop, agServer, codexServer, codexDesktop],
    "host_desktop",
    true,
  );
  assert.equal(allScoped.length, 3);
  assert.equal(
    allScoped.find((o) => o.providerId === "codex")?.hostId,
    "host_desktop",
  );

  const singleScoped = selectObservationsForScope(
    [agDesktop, agServer, codexDesktop, codexServer],
    "host_server",
    false,
  );
  assert.equal(singleScoped.length, 2);
  assert.deepEqual(
    singleScoped.map((o) => o.accountEmail).sort(),
    ["bob@example.com", "shared@example.com"],
  );
});

test("filterVisibleObservations enforces hideUnavailable, per-provider, per-account, and per-window toggles", () => {
  const agWindows = normalizeExternalWindows("Antigravity", [
    { kind: "five-hour", id: "0:gemini-5h", label: "5h · Gemini", usedPercent: 40, resetsAt: null, model: "Gemini" },
    { kind: "weekly", id: "1:gemini-7d", label: "7d · Gemini", usedPercent: 12, resetsAt: null, model: "Gemini" },
    { kind: "five-hour", id: "2:3p-5h", label: "5h · Claude/GPT", usedPercent: 0, resetsAt: null, model: "Claude/GPT" },
    { kind: "weekly", id: "3:3p-7d", label: "7d · Claude/GPT", usedPercent: 0, resetsAt: null, model: "Claude/GPT" },
  ]);

  const agDesktop = makeObservation({
    providerId: "Antigravity",
    providerName: "Antigravity",
    hostId: "host_1",
    hostName: "Desktop",
    accountKey: "one@example.com",
    accountEmail: "one@example.com",
    windows: agWindows,
  });
  const agServer = makeObservation({
    providerId: "Antigravity",
    providerName: "Antigravity",
    hostId: "host_2",
    hostName: "Server",
    accountKey: "two@example.com",
    accountEmail: "two@example.com",
    windows: agWindows,
  });
  const opencodeUnavailable = makeObservation({
    providerId: "acp-opencode",
    providerName: "OpenCode",
    hostId: "host_1",
    hostName: "Desktop",
    accountKey: null,
    accountEmail: null,
    status: "error",
    errorMessage: "Usage unavailable.",
    windows: [],
  });

  const hiddenWindowKey = buildWindowKey("Antigravity", {
    kind: "five-hour",
    model: "Claude/GPT",
    label: "5h · Claude/GPT",
    usedPercent: 0,
    resetsAt: null,
  });
  const hiddenAccountKey = buildAccountToggleKey(agServer);

  const filtered = filterVisibleObservations(
    [agDesktop, agServer, opencodeUnavailable],
    {
      ...DEFAULT_PREFERENCES,
      hiddenAccounts: [hiddenAccountKey],
      hiddenWindows: [hiddenWindowKey],
    },
  );

  assert.equal(filtered.visibleProviders.length, 1);
  const agProvider = filtered.visibleProviders[0];
  assert.equal(agProvider.accounts.length, 1);
  assert.equal(agProvider.accounts[0].displayAccountLabel, "Desktop · one@example.com");
  assert.equal(agProvider.accounts[0].visibleWindows.length, 3);
  assert.ok(
    !agProvider.accounts[0].visibleWindows.some((w) => w.key === hiddenWindowKey),
  );

  const includingUnavailable = filterVisibleObservations(
    [opencodeUnavailable],
    {
      ...DEFAULT_PREFERENCES,
      hideUnavailable: false,
    },
  );
  assert.equal(includingUnavailable.visibleProviders.length, 1);
  assert.equal(includingUnavailable.visibleProviders[0].providerId, "acp-opencode");
});

test("reconcileAntigravityObservations deduplicates acp-antigravity across two machines while preserving email, plan, and logo", () => {
  const acpBeast = makeObservation({
    resourceKey: 'provider-acp::["host_beast","acp-antigravity"]',
    providerId: "acp-antigravity",
    providerName: "Antigravity",
    logoUrl: "/api/v1/system/providers/acp-antigravity/logo?h=abc",
    iconTint: { light: "#111", dark: "#eee" },
    sourcePluginId: "provider-acp",
    hostId: "host_beast",
    hostName: "Beast",
    accountKey: null,
    accountEmail: null,
    accountLabel: null,
    planLabel: null,
    windows: normalizeExternalWindows("acp-antigravity", [
      { kind: "five-hour", id: "0:5h", label: "5h", usedPercent: 7.58, model: "Gemini" },
    ]),
  });
  const acpServer = makeObservation({
    resourceKey: 'provider-acp::["host_srv","acp-antigravity"]',
    providerId: "acp-antigravity",
    providerName: "Antigravity",
    logoUrl: "/api/v1/system/providers/acp-antigravity/logo?h=abc",
    iconTint: { light: "#111", dark: "#eee" },
    sourcePluginId: "provider-acp",
    hostId: "host_srv",
    hostName: "vmi2771771",
    accountKey: null,
    accountEmail: null,
    accountLabel: null,
    planLabel: null,
    windows: normalizeExternalWindows("acp-antigravity", [
      { kind: "weekly", id: "0:7d", label: "7d", usedPercent: 33.4, model: "Gemini" },
    ]),
  });
  const directBeast = makeObservation({
    resourceKey: "provider-limits::host_beast",
    providerId: "Antigravity",
    providerName: "Antigravity",
    logoUrl: null,
    sourcePluginId: "provider-limits",
    hostId: "host_beast",
    hostName: "Beast",
    accountKey: "ultra@example.com",
    accountEmail: "ultra@example.com",
    accountLabel: null,
    planLabel: "Google AI Ultra",
    windows: normalizeExternalWindows("Antigravity", [
      { kind: "five-hour", id: "gemini-5h", label: "5h", usedPercent: 8, model: "Gemini" },
    ]),
  });
  const directServer = makeObservation({
    resourceKey: "provider-limits::host_srv",
    providerId: "Antigravity",
    providerName: "Antigravity",
    logoUrl: null,
    sourcePluginId: "provider-limits",
    hostId: "host_srv",
    hostName: "vmi2771771",
    accountKey: "pro@example.com",
    accountEmail: "pro@example.com",
    accountLabel: null,
    planLabel: "Google AI Pro · Trial",
    windows: normalizeExternalWindows("Antigravity", [
      { kind: "weekly", id: "gemini-weekly", label: "7d", usedPercent: 33, model: "Gemini" },
    ]),
  });
  const codex = makeObservation({
    providerId: "codex",
    providerName: "Codex",
    hostId: "host_srv",
    hostName: "vmi2771771",
  });

  const reconciled = reconcileAntigravityObservations([
    codex,
    acpBeast,
    acpServer,
    directBeast,
    directServer,
  ]);
  const scoped = selectObservationsForScope(reconciled, "host_beast", true);
  const { visibleProviders } = filterVisibleObservations(scoped, DEFAULT_PREFERENCES);

  assert.equal(visibleProviders.length, 2);
  const ag = visibleProviders.find((p) => p.providerId === "Antigravity");
  assert.ok(ag, "expected a single Antigravity provider group");
  assert.equal(ag.logoUrl, "/api/v1/system/providers/acp-antigravity/logo?h=abc");
  assert.equal(ag.accounts.length, 2);
  assert.deepEqual(
    ag.accounts.map((a) => ({
      label: a.displayAccountLabel,
      plan: a.observation.planLabel,
      source: a.observation.sourcePluginId,
    })),
    [
      { label: "Beast · ultra@example.com", plan: "Google AI Ultra", source: "provider-limits" },
      { label: "vmi2771771 · pro@example.com", plan: "Google AI Pro · Trial", source: "provider-limits" },
    ],
  );
});

test("reconcileAntigravityObservations falls back to acp-antigravity per host when direct collector fails", () => {
  const acpServer = makeObservation({
    resourceKey: 'provider-acp::["host_srv","acp-antigravity"]',
    providerId: "acp-antigravity",
    providerName: "Antigravity",
    logoUrl: "/api/v1/system/providers/acp-antigravity/logo?h=abc",
    sourcePluginId: "provider-acp",
    hostId: "host_srv",
    hostName: "vmi2771771",
    accountKey: null,
    accountEmail: null,
    accountLabel: null,
    planLabel: null,
    windows: normalizeExternalWindows("acp-antigravity", [
      { kind: "weekly", id: "0:7d", label: "7d", usedPercent: 33.4, model: "Gemini" },
    ]),
  });
  const directBeast = makeObservation({
    resourceKey: "provider-limits::host_beast",
    providerId: "Antigravity",
    providerName: "Antigravity",
    sourcePluginId: "provider-limits",
    hostId: "host_beast",
    hostName: "Beast",
    accountKey: "ultra@example.com",
    accountEmail: "ultra@example.com",
    planLabel: "Google AI Ultra",
    windows: normalizeExternalWindows("Antigravity", [
      { kind: "five-hour", id: "gemini-5h", label: "5h", usedPercent: 8, model: "Gemini" },
    ]),
  });
  const directServerFailed = makeObservation({
    resourceKey: "provider-limits::host_srv",
    providerId: "Antigravity",
    providerName: "Antigravity",
    sourcePluginId: "provider-limits",
    hostId: "host_srv",
    hostName: "vmi2771771",
    accountKey: "host:host_srv",
    accountEmail: null,
    planLabel: null,
    status: "error",
    errorMessage: "token missing",
    windows: [],
  });

  const reconciled = reconcileAntigravityObservations([
    acpServer,
    directBeast,
    directServerFailed,
  ]);
  const { visibleProviders } = filterVisibleObservations(reconciled, DEFAULT_PREFERENCES);

  assert.equal(visibleProviders.length, 1);
  const ag = visibleProviders[0];
  assert.equal(ag.providerId, "Antigravity");
  assert.equal(ag.accounts.length, 2);
  const srvAcc = ag.accounts.find((a) => a.observation.hostId === "host_srv");
  assert.ok(srvAcc);
  assert.equal(srvAcc.observation.sourcePluginId, "provider-acp");
  assert.equal(srvAcc.visibleWindows[0]?.key, "Antigravity::weekly:gemini");
});

test("selectJuniorQuotaWindow prioritizes primary Gemini pool and 5h over daily", () => {
  const windows = normalizeExternalWindows("Antigravity", [
    { kind: "weekly", id: "7d-g", label: "7d · Gemini", usedPercent: 6, model: "Gemini" },
    { kind: "five-hour", id: "5h-g", label: "5h · Gemini", usedPercent: 12, model: "Gemini" },
    { kind: "five-hour", id: "5h-c", label: "5h · Claude/GPT", usedPercent: 45, model: "Claude/GPT" },
  ]);
  const junior = selectJuniorQuotaWindow(windows, "Antigravity");
  assert.ok(junior);
  assert.equal(junior.kind, "five-hour");
  assert.equal(junior.model, "Gemini");
  assert.equal(junior.usedPercent, 12);

  const mixedShort = normalizeExternalWindows("Codex", [
    { kind: "daily", id: "1d", label: "1d", usedPercent: 80 },
    { kind: "five-hour", id: "5h", label: "5h", usedPercent: 15 },
    { kind: "weekly", id: "7d", label: "7d", usedPercent: 40 },
  ]);
  assert.equal(selectJuniorQuotaWindow(mixedShort, "Codex")?.kind, "five-hour");

  const weeklyOnly = normalizeExternalWindows("Antigravity", [
    { kind: "weekly", id: "7d-g", label: "7d · Gemini", usedPercent: 33, model: "Gemini" },
  ]);
  assert.equal(selectJuniorQuotaWindow(weeklyOnly, "Antigravity")?.kind, "weekly");
  assert.equal(selectJuniorQuotaWindow([]), null);
});

test("Linux system metrics parsers and readLinuxSystemMetrics handle /proc, statfs, and non-Linux hosts", async () => {
  const cpuBefore = parseProcStatCpu("cpu  1000 0 200 8800 0 0 0 0 0 0\ncpu0 500 0 100 4400 0 0 0 0 0 0\n");
  const cpuAfter = parseProcStatCpu("cpu  1200 0 300 9500 0 0 0 0 0 0\n");
  assert.ok(cpuBefore && cpuAfter);
  assert.equal(computeCpuPercentFromTicks(cpuBefore, cpuAfter), 30);

  const { ram, swap } = parseProcMeminfo(
    "MemTotal:       8000000 kB\nMemFree:         500000 kB\nMemAvailable:   3200000 kB\nSwapTotal:      2000000 kB\nSwapFree:       1500000 kB\n",
  );
  assert.equal(ram?.usedPercent, 60);
  assert.equal(swap?.usedPercent, 25);
  assert.equal(parseLoadAvg1m("0.42 0.35 0.28 1/123 456"), 0.42);

  const disk = computeDiskMetricFromStatfs("/", {
    bsize: 4096,
    blocks: 1000,
    bfree: 600,
    bavail: 550,
  });
  assert.equal(disk?.usedPercent, 42);

  const otherResult = await readSystemMetrics({
    platform: "freebsd",
    hostname: "Beast",
  });
  assert.equal(otherResult.status, "unsupported");

  resetCpuSampleCacheForTest();
  let winTicks = 0;
  const winResult = await readSystemMetrics({
    platform: "win32",
    hostname: "Beast",
    systemDrive: "C:",
    sleep: async () => {},
    readCpuTicks: () =>
      ++winTicks === 1 ? { idle: 800, total: 1000 } : { idle: 1500, total: 2000 },
    readMemory: () => ({ totalBytes: 1000, freeBytes: 250 }),
    readStatFs: async () => ({ bsize: 1, blocks: 100, bfree: 50, bavail: 50 }),
  });
  if (winResult.status !== "ok") throw new Error("expected ok");
  assert.equal(winResult.cpuPercent, 30);
  assert.equal(winResult.ram.usedPercent, 75);
  assert.equal(winResult.swap, null);
  assert.equal(winResult.disk?.mount, "C:\\");
  assert.equal(winResult.disk?.usedPercent, 50);

  const vmStat =
    "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages active:   10.\nPages wired down:   5.\nPages occupied by compressor:   5.\n";
  assert.equal(parseVmStatUsedBytes(vmStat), 20 * 16384);
  assert.equal(
    parseSwapUsage("total = 2048.00M  used = 1024.00M  free = 1024.00M")?.usedPercent,
    50,
  );
  assert.equal(parseSwapUsage("total = 0.00M  used = 0.00M  free = 0.00M"), null);

  resetCpuSampleCacheForTest();
  let statCalls = 0;
  const linuxResult = await readSystemMetrics({
    platform: "linux",
    hostname: "vmi2771771",
    now: () => 1_797_271_429_000,
    sleep: async () => {},
    readProcFile: async (path) => {
      if (path === "/proc/stat") {
        statCalls += 1;
        return statCalls === 1
          ? "cpu  1000 0 200 8800 0 0 0 0 0 0\n"
          : "cpu  1250 0 250 9500 0 0 0 0 0 0\n";
      }
      if (path === "/proc/meminfo") {
        return "MemTotal: 8000000 kB\nMemAvailable: 4000000 kB\nSwapTotal: 2000000 kB\nSwapFree: 1000000 kB\n";
      }
      if (path === "/proc/loadavg") {
        return "1.15 0.90 0.80 2/200 999\n";
      }
      throw new Error(`unexpected path ${path}`);
    },
    readStatFs: async () => ({
      bsize: 4096,
      blocks: 1000,
      bfree: 400,
      bavail: 400,
    }),
  });

  assert.equal(linuxResult.status, "ok");
  if (linuxResult.status !== "ok") throw new Error("expected ok");
  assert.equal(linuxResult.cpuPercent, 30);
  assert.equal(linuxResult.ram.usedPercent, 50);
  assert.equal(linuxResult.swap?.usedPercent, 50);
  assert.equal(linuxResult.disk?.usedPercent, 60);
  assert.equal(linuxResult.loadAvg1m, 1.15);
});

test("selectRailRingSpec tracks Gemini on Antigravity Ultra (ignoring 3P Claude/GPT) and computes arc geometry", () => {
  const ultraWindows = normalizeExternalWindows("Antigravity", [
    { kind: "five-hour", id: "5h-g", label: "5h · Gemini", usedPercent: 4, model: "Gemini" },
    { kind: "weekly", id: "7d-g", label: "7d · Gemini", usedPercent: 6, model: "Gemini" },
    { kind: "five-hour", id: "5h-c", label: "5h · Claude/GPT", usedPercent: 0, model: "Claude/GPT" },
    { kind: "weekly", id: "7d-c", label: "7d · Claude/GPT", usedPercent: 75, model: "Claude/GPT" },
  ]);
  const splitSpec = selectRailRingSpec(ultraWindows, "Antigravity");
  assert.ok(splitSpec);
  assert.equal(splitSpec.mode, "split");
  if (splitSpec.mode !== "split") throw new Error("expected split");
  assert.equal(splitSpec.left.kind, "five-hour");
  assert.equal(splitSpec.left.model, "Gemini");
  assert.equal(splitSpec.left.usedPercent, 4);
  assert.equal(splitSpec.right.kind, "weekly");
  assert.equal(splitSpec.right.model, "Gemini");
  assert.equal(splitSpec.right.usedPercent, 6);

  // Fallback when user explicitly hides all Gemini windows in Settings.
  const only3p = ultraWindows.filter((w) => w.model !== "Gemini");
  const fallbackSpec = selectRailRingSpec(only3p, "Antigravity");
  assert.ok(fallbackSpec);
  assert.equal(fallbackSpec.mode, "split");
  if (fallbackSpec.mode !== "split") throw new Error("expected split fallback");
  assert.equal(fallbackSpec.right.model, "Claude/GPT");
  assert.equal(fallbackSpec.right.usedPercent, 75);

  const weeklyOnly = normalizeExternalWindows("Codex", [
    { kind: "weekly", id: "7d", label: "7d", usedPercent: 50 },
  ]);
  const singleSpec = selectRailRingSpec(weeklyOnly, "Codex");
  assert.ok(singleSpec);
  assert.equal(singleSpec.mode, "single");
  if (singleSpec.mode !== "single") throw new Error("expected single");
  assert.equal(singleSpec.window.usedPercent, 50);

  // Single-mode 50% sweeps counter-clockwise from bottom (14, 25.4) up the right side to top (14, 2.6).
  assert.equal(
    describeSvgArc(14, 14, 11.4, 90, -90, 0),
    "M 14 25.4 A 11.4 11.4 0 0 0 14 2.6",
  );
  // Single-mode 75% sweeps > 180deg (largeArc = 1) to left center (2.6, 14).
  assert.equal(
    describeSvgArc(14, 14, 11.4, 90, -180, 0),
    "M 14 25.4 A 11.4 11.4 0 1 0 2.6 14",
  );
  // Split left 50% sweeps clockwise from bottom-left (100deg) to 9 o'clock (2.6, 14).
  assert.ok(describeSvgArc(14, 14, 11.4, 100, 180, 1).endsWith(" 0 1 2.6 14"));
  // Split right 50% sweeps counter-clockwise from bottom-right (80deg) to 3 o'clock (25.4, 14).
  assert.ok(describeSvgArc(14, 14, 11.4, 80, 0, 0).endsWith(" 0 0 25.4 14"));
});

test("applyRailOrder and reorderIds persist custom rail ordering and append new entries cleanly", () => {
  const entries = [
    { id: "server:srv1" },
    { id: "ring:codex" },
    { id: "ring:ag-beast" },
    { id: "ring:ag-srv1" },
  ];
  assert.deepEqual(
    applyRailOrder(entries, []).map((e) => e.id),
    ["server:srv1", "ring:codex", "ring:ag-beast", "ring:ag-srv1"],
  );

  const reordered = reorderIds(
    entries.map((e) => e.id),
    "server:srv1",
    "ring:ag-beast",
  );
  assert.deepEqual(reordered, [
    "ring:codex",
    "ring:ag-beast",
    "server:srv1",
    "ring:ag-srv1",
  ]);

  const withNewEntry = [...entries, { id: "ring:new-provider" }];
  assert.deepEqual(
    applyRailOrder(withNewEntry, reordered).map((e) => e.id),
    [
      "ring:codex",
      "ring:ag-beast",
      "server:srv1",
      "ring:ag-srv1",
      "ring:new-provider",
    ],
  );
});
