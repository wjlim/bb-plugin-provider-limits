import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const hostQuotaWindowSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["five-hour", "daily", "weekly", "custom"]),
  label: z.string().min(1),
  model: z.string().nullable(),
  usedPercent: z.number().nonnegative(),
  resetsAt: z.string().nullable(),
});

export type HostQuotaWindow = z.infer<typeof hostQuotaWindowSchema>;

export const hostUsageStateSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ok"),
    accountEmail: z.string().nullable(),
    planLabel: z.string().nullable(),
    windows: z.array(hostQuotaWindowSchema),
  }),
  z.object({
    status: z.literal("not_installed"),
    accountEmail: z.null(),
    planLabel: z.null(),
  }),
  z.object({
    status: z.literal("unauthenticated"),
    accountEmail: z.null(),
    planLabel: z.null(),
  }),
  z.object({
    status: z.literal("expired"),
    accountEmail: z.null(),
    planLabel: z.null(),
  }),
  z.object({
    status: z.literal("error"),
    accountEmail: z.null(),
    planLabel: z.null(),
    message: z.string(),
  }),
]);

export type HostUsageState = z.infer<typeof hostUsageStateSchema>;

export const memoryMetricSchema = z.object({
  usedBytes: z.number().nonnegative(),
  totalBytes: z.number().nonnegative(),
  usedPercent: z.number().min(0).max(100),
});

export type MemoryMetric = z.infer<typeof memoryMetricSchema>;

export const diskMetricSchema = z.object({
  mount: z.string().min(1),
  usedBytes: z.number().nonnegative(),
  totalBytes: z.number().nonnegative(),
  usedPercent: z.number().min(0).max(100),
});

export type DiskMetric = z.infer<typeof diskMetricSchema>;

export const hostSystemMetricsSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ok"),
    platform: z.string(),
    hostname: z.string(),
    cpuPercent: z.number().min(0).max(100),
    loadAvg1m: z.number().nonnegative(),
    ram: memoryMetricSchema,
    swap: memoryMetricSchema.nullable(),
    disk: diskMetricSchema.nullable(),
    observedAt: z.number().int().nonnegative(),
  }),
  z.object({
    status: z.literal("unsupported"),
    platform: z.string(),
    hostname: z.string(),
    observedAt: z.number().int().nonnegative(),
  }),
  z.object({
    status: z.literal("error"),
    platform: z.string(),
    hostname: z.string(),
    message: z.string(),
    observedAt: z.number().int().nonnegative(),
  }),
]);

export type HostSystemMetrics = z.infer<typeof hostSystemMetricsSchema>;

export const usageHostContract = defineRpcContract({
  "usage.readAntigravity": {
    input: z.object({}).strict(),
    output: hostUsageStateSchema,
    experimental_retryable: true,
    experimental_description:
      "Read Antigravity 5-hour and weekly quota windows from the target host.",
  },
  "system.readMetrics": {
    input: z.object({}).strict(),
    output: hostSystemMetricsSchema,
    experimental_retryable: true,
    experimental_description:
      "Read CPU, RAM, swap, and system disk utilization from a Linux, Windows, or macOS host.",
  },
});
