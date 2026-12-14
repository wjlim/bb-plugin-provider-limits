import { readFile, statfs } from "node:fs/promises";
import { hostname } from "node:os";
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

export async function readLinuxSystemMetrics(
  deps: SystemMetricsDeps = {},
): Promise<HostSystemMetrics> {
  const platform = deps.platform ?? process.platform;
  const hostLabel = deps.hostname ?? hostname();
  const observedAt = (deps.now ?? Date.now)();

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
