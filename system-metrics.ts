import { execFile } from "node:child_process";
import { readFile, statfs } from "node:fs/promises";
import { cpus, freemem, hostname, loadavg, totalmem } from "node:os";
import type { DiskMetric, HostSystemMetrics, MemoryMetric } from "./contract.js";

export interface ProcCpuTicks {
  idle: number;
  total: number;
}

export interface SystemMetricsDeps {
  platform?: NodeJS.Platform;
  hostname?: string;
  readProcFile?: (path: string) => Promise<string>;
  readStatFs?: (
    path: string,
  ) => Promise<{ bsize: number; blocks: number; bfree: number; bavail: number }>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Windows/macOS sources; injectable for tests. */
  readCpuTicks?: () => ProcCpuTicks | null;
  readMemory?: () => { totalBytes: number; freeBytes: number };
  runCommand?: (file: string, args: string[]) => Promise<string>;
  readLoadAvg?: () => number;
  systemDrive?: string;
}

let prevCpuTicks: ProcCpuTicks | null = null;
let prevCpuPercent: number | null = null;

export function resetCpuSampleCacheForTest(): void {
  prevCpuTicks = null;
  prevCpuPercent = null;
}

export function parseProcStatCpu(content: string): ProcCpuTicks | null {
  const firstLine = content.split(/\r?\n/u).find((line) => line.startsWith("cpu "));
  if (!firstLine) return null;
  const parts = firstLine
    .trim()
    .split(/\s+/u)
    .slice(1)
    .map((token) => Number(token));
  if (parts.length < 4 || parts.some((n) => !Number.isFinite(n) || n < 0)) {
    return null;
  }
  const idle = (parts[3] ?? 0) + (parts[4] ?? 0);
  const total = parts.reduce((acc, value) => acc + value, 0);
  return { idle, total };
}

export function computeCpuPercentFromTicks(
  prev: ProcCpuTicks,
  next: ProcCpuTicks,
): number | null {
  const totalDelta = next.total - prev.total;
  const idleDelta = next.idle - prev.idle;
  if (!Number.isFinite(totalDelta) || totalDelta <= 0) return null;
  const busyRatio = 1 - Math.max(0, idleDelta) / totalDelta;
  return Math.max(0, Math.min(100, Math.round(busyRatio * 100)));
}

export function parseProcMeminfo(content: string): {
  ram: MemoryMetric | null;
  swap: MemoryMetric | null;
} {
  const valuesKb = new Map<string, number>();
  for (const line of content.split(/\r?\n/u)) {
    const match = /^([A-Za-z0-9_()]+):\s+(\d+)\s*kB/iu.exec(line.trim());
    if (!match) continue;
    valuesKb.set(match[1], Number(match[2]));
  }

  const memTotalKb = valuesKb.get("MemTotal");
  const memAvailableKb =
    valuesKb.get("MemAvailable") ??
    (() => {
      const free = valuesKb.get("MemFree");
      if (free === undefined) return undefined;
      return (
        free +
        (valuesKb.get("Buffers") ?? 0) +
        (valuesKb.get("Cached") ?? 0)
      );
    })();

  let ram: MemoryMetric | null = null;
  if (
    memTotalKb !== undefined &&
    memAvailableKb !== undefined &&
    memTotalKb > 0
  ) {
    const totalBytes = memTotalKb * 1024;
    const availBytes = Math.min(totalBytes, Math.max(0, memAvailableKb * 1024));
    const usedBytes = totalBytes - availBytes;
    ram = {
      usedBytes,
      totalBytes,
      usedPercent: Math.max(
        0,
        Math.min(100, Math.round((usedBytes / totalBytes) * 100)),
      ),
    };
  }

  const swapTotalKb = valuesKb.get("SwapTotal");
  const swapFreeKb = valuesKb.get("SwapFree");
  let swap: MemoryMetric | null = null;
  if (swapTotalKb !== undefined && swapFreeKb !== undefined && swapTotalKb > 0) {
    const totalBytes = swapTotalKb * 1024;
    const freeBytes = Math.min(totalBytes, Math.max(0, swapFreeKb * 1024));
    const usedBytes = totalBytes - freeBytes;
    swap = {
      usedBytes,
      totalBytes,
      usedPercent: Math.max(
        0,
        Math.min(100, Math.round((usedBytes / totalBytes) * 100)),
      ),
    };
  }

  return { ram, swap };
}

export function parseLoadAvg1m(content: string): number {
  const first = Number(content.trim().split(/\s+/u)[0]);
  return Number.isFinite(first) && first >= 0 ? Math.round(first * 100) / 100 : 0;
}

export function computeDiskMetricFromStatfs(
  mount: string,
  fs: { bsize: number; blocks: number; bfree: number; bavail: number },
): DiskMetric | null {
  if (!Number.isFinite(fs.blocks) || fs.blocks <= 0 || fs.bsize <= 0) {
    return null;
  }
  const totalBytes = fs.blocks * fs.bsize;
  const usedBytes = Math.max(0, (fs.blocks - fs.bfree) * fs.bsize);
  const availBytes = Math.max(0, fs.bavail * fs.bsize);
  const usableTotal = usedBytes + availBytes;
  const usedPercent =
    usableTotal > 0
      ? Math.max(0, Math.min(100, Math.round((usedBytes / usableTotal) * 100)))
      : 0;
  return {
    mount,
    usedBytes,
    totalBytes,
    usedPercent,
  };
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export async function readSystemMetrics(
  deps: SystemMetricsDeps = {},
): Promise<HostSystemMetrics> {
  const platform = deps.platform ?? process.platform;
  const hostLabel = deps.hostname ?? hostname();
  const observedAt = (deps.now ?? Date.now)();

  if (platform === "win32" || platform === "darwin") {
    return readPortableSystemMetrics(platform, hostLabel, observedAt, deps);
  }

  if (platform !== "linux") {
    return {
      status: "unsupported",
      platform,
      hostname: hostLabel,
      observedAt,
    };
  }

  const readProc = deps.readProcFile ?? ((path: string) => readFile(path, "utf8"));
  const readFs = deps.readStatFs ?? ((path: string) => statfs(path));
  const sleep = deps.sleep ?? defaultSleep;

  try {
    const [statBeforeRaw, meminfoRaw, loadavgRaw, rootFs] = await Promise.all([
      readProc("/proc/stat"),
      readProc("/proc/meminfo"),
      readProc("/proc/loadavg"),
      readFs("/").catch(() => null),
    ]);

    let cpuTicks = parseProcStatCpu(statBeforeRaw);
    let cpuPercent: number | null = null;
    if (cpuTicks && prevCpuTicks) {
      cpuPercent = computeCpuPercentFromTicks(prevCpuTicks, cpuTicks);
    }
    if (cpuPercent === null && cpuTicks) {
      await sleep(150);
      const statAfterRaw = await readProc("/proc/stat");
      const nextTicks = parseProcStatCpu(statAfterRaw);
      if (nextTicks) {
        cpuPercent = computeCpuPercentFromTicks(cpuTicks, nextTicks);
        cpuTicks = nextTicks;
      }
    }
    if (cpuTicks) {
      prevCpuTicks = cpuTicks;
    }
    if (cpuPercent !== null) {
      prevCpuPercent = cpuPercent;
    }

    const { ram, swap } = parseProcMeminfo(meminfoRaw);
    if (!ram) {
      return {
        status: "error",
        platform,
        hostname: hostLabel,
        message: "Could not parse /proc/meminfo on Linux host.",
        observedAt,
      };
    }

    const disk = rootFs ? computeDiskMetricFromStatfs("/", rootFs) : null;

    return {
      status: "ok",
      platform,
      hostname: hostLabel,
      cpuPercent: cpuPercent ?? prevCpuPercent ?? 0,
      loadAvg1m: parseLoadAvg1m(loadavgRaw),
      ram,
      swap,
      disk,
      observedAt,
    };
  } catch (cause) {
    return {
      status: "error",
      platform,
      hostname: hostLabel,
      message:
        cause instanceof Error
          ? cause.message
          : "Failed to read Linux system metrics.",
      observedAt,
    };
  }
}

function readOsCpuTicks(): ProcCpuTicks | null {
  let idle = 0;
  let total = 0;
  for (const cpu of cpus()) {
    const { user, nice, sys, irq } = cpu.times;
    idle += cpu.times.idle;
    total += user + nice + sys + irq + cpu.times.idle;
  }
  return total > 0 ? { idle, total } : null;
}

const defaultRunCommand = (file: string, args: string[]) =>
  new Promise<string>((resolve, reject) => {
    execFile(file, args, { timeout: 3000 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(String(stdout));
    });
  });

function memoryMetric(usedBytes: number, totalBytes: number): MemoryMetric | null {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null;
  const used = Math.max(0, Math.min(totalBytes, usedBytes));
  return {
    usedBytes: used,
    totalBytes,
    usedPercent: Math.round((used / totalBytes) * 100),
  };
}

/** Bytes in use (active + wired + compressed) from macOS `vm_stat` output. */
export function parseVmStatUsedBytes(content: string): number | null {
  const pageSize = Number(/page size of (\d+) bytes/u.exec(content)?.[1]);
  const pages = (label: string) =>
    Number(new RegExp(`^${label}:\\s+(\\d+)`, "mu").exec(content)?.[1]);
  const total =
    pages("Pages active") +
    pages("Pages wired down") +
    pages("Pages occupied by compressor");
  return Number.isFinite(pageSize * total) ? pageSize * total : null;
}

/** Parses `sysctl -n vm.swapusage`; null when swap is unused or unreadable. */
export function parseSwapUsage(content: string): MemoryMetric | null {
  const units: Record<string, number> = { K: 1024, M: 1024 ** 2, G: 1024 ** 3 };
  const bytes = (key: string) => {
    const match = new RegExp(`${key} = ([0-9.]+)([KMG])`, "u").exec(content);
    return match ? Number(match[1]) * units[match[2]!]! : Number.NaN;
  };
  const used = bytes("used");
  return Number.isFinite(used) ? memoryMetric(Math.round(used), bytes("total")) : null;
}

/** Windows and macOS metrics from node:os (plus vm_stat/sysctl on macOS). */
async function readPortableSystemMetrics(
  platform: "win32" | "darwin",
  hostLabel: string,
  observedAt: number,
  deps: SystemMetricsDeps,
): Promise<HostSystemMetrics> {
  const readTicks = deps.readCpuTicks ?? readOsCpuTicks;
  const sleep = deps.sleep ?? defaultSleep;
  const run = deps.runCommand ?? defaultRunCommand;
  const readFs = deps.readStatFs ?? ((path: string) => statfs(path));
  try {
    let ticks = readTicks();
    let cpuPercent: number | null = null;
    if (ticks && prevCpuTicks) {
      cpuPercent = computeCpuPercentFromTicks(prevCpuTicks, ticks);
    }
    if (cpuPercent === null && ticks) {
      await sleep(150);
      const next = readTicks();
      if (next) {
        cpuPercent = computeCpuPercentFromTicks(ticks, next);
        ticks = next;
      }
    }
    if (ticks) prevCpuTicks = ticks;
    if (cpuPercent !== null) prevCpuPercent = cpuPercent;

    const memory = (
      deps.readMemory ?? (() => ({ totalBytes: totalmem(), freeBytes: freemem() }))
    )();
    let usedBytes = memory.totalBytes - memory.freeBytes;
    let swap: MemoryMetric | null = null;
    if (platform === "darwin") {
      // freemem() counts reclaimable file cache as used on macOS.
      const [vmStat, swapUsage] = await Promise.all([
        run("/usr/bin/vm_stat", []).catch(() => ""),
        run("/usr/sbin/sysctl", ["-n", "vm.swapusage"]).catch(() => ""),
      ]);
      usedBytes = parseVmStatUsedBytes(vmStat) ?? usedBytes;
      swap = parseSwapUsage(swapUsage);
    }
    const ram = memoryMetric(usedBytes, memory.totalBytes);
    if (!ram) {
      return {
        status: "error",
        platform,
        hostname: hostLabel,
        message: "Could not read memory totals.",
        observedAt,
      };
    }

    const mount =
      platform === "win32"
        ? `${deps.systemDrive ?? process.env.SystemDrive ?? "C:"}\\`
        : "/";
    const fs = await readFs(mount).catch(() => null);
    const load = (deps.readLoadAvg ?? (() => loadavg()[0] ?? 0))();
    return {
      status: "ok",
      platform,
      hostname: hostLabel,
      cpuPercent: cpuPercent ?? prevCpuPercent ?? 0,
      // Windows has no load average; node reports 0.
      loadAvg1m: platform === "win32" ? 0 : Math.round(load * 100) / 100,
      ram,
      swap,
      disk: fs ? computeDiskMetricFromStatfs(mount, fs) : null,
      observedAt,
    };
  } catch (cause) {
    return {
      status: "error",
      platform,
      hostname: hostLabel,
      message:
        cause instanceof Error ? cause.message : "Failed to read system metrics.",
      observedAt,
    };
  }
}
