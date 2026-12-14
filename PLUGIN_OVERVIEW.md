## Overview

Provider Limits brings every AI subscription quota and connected Linux server load into one customizable BB sidebar card, compact left-rail indicators above Settings, and the `bb provider-limits` CLI command. It automatically discovers installed BB usage-reporting plugins and includes native multi-window quota collection for Antigravity accounts.

## Key Capabilities

- **Machine-first multi-machine view:** Groups subscriptions with the local machine first followed by connected remote servers, or switches to a single host or provider-grouped layout on demand.
- **Left-rail split quota rings & server square:** Displays compact rings above Settings (left half = shorter `5h`/`1d` period, right half = `7d` period filling upward from the bottom; single-period plans fill a full circle) alongside a 4-bar Linux server load square.
- **Linux server load monitoring:** Tracks CPU, RAM, Swap, Disk, and 1m load average on connected Linux hosts inside both the sidebar card and the left rail (automatically skipped on Windows and macOS).
- **Full Antigravity quota breakdown:** Reads `5h · Gemini`, `7d · Gemini`, `5h · Claude/GPT`, and `7d · Claude/GPT` windows plus subscription tiers directly on each host, deduplicating with `provider-acp` while keeping Antigravity rail rings focused on Gemini.
- **Universal provider discovery & granular toggles:** Collects limits from Codex, Claude Code, OpenCode, Cursor, and any `provider-usage.v1` plugin, with Settings switches for every rail element, server bar, provider, account, and quota row.
- **CLI & real-time updates:** Run `bb provider-limits --json` from any terminal or agent thread, or refresh live from the sidebar card.
