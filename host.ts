import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { readAntigravityUsage } from "./antigravity-usage.js";
import {
  hostSystemMetricsSchema,
  hostUsageStateSchema,
  usageHostContract,
} from "./contract.js";
import { readLinuxSystemMetrics } from "./system-metrics.js";

export default experimental_defineHostEntry({
  contract: usageHostContract,
  handlers: {
    async "usage.readAntigravity"() {
      const state = await readAntigravityUsage({ agyCli: "agy" });
      return hostUsageStateSchema.parse(state);
    },
    async "system.readMetrics"() {
      const metrics = await readLinuxSystemMetrics();
      return hostSystemMetricsSchema.parse(metrics);
    },
  },
});
