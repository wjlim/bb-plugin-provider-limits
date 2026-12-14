# Provider Limits

A BB plugin that monitors subscription and quota limits across all discovered AI usage providers and connected BB machines in one customizable sidebar widget and CLI command.

## Features

- **Universal provider discovery:** Automatically discovers any enabled BB provider exposing `provider-usage.v1` usage RPCs (Codex, OpenCode, Claude Code, Cursor, and future plugins) without hardcoding provider IDs.
- **Native multi-window Antigravity collector:** Queries Antigravity quota endpoints directly on every connected host to display `5h · Gemini`, `7d · Gemini`, `5h · Claude/GPT`, and `7d · Claude/GPT` windows with reset timers and subscription tier badges, deduplicating against `provider-acp`.
- **Machine-first grouping & sorting:** Shows the local machine first followed by connected remote servers (`All` mode), or switches to a single host or provider-grouped view.
- **Left vertical rail indicators:** Displays compact split quota rings above Settings (left arc = shorter `5h`/`1d` window, right arc = `7d` window growing upward from the bottom; single-window plans use a full ring; Antigravity rings track Gemini) plus a 4-bar Linux server load square.
- **Linux server load monitoring:** Collects CPU, RAM, Swap, Disk, and 1-minute load average on connected Linux hosts (skipping Windows/macOS) for both the card and the left rail.
- **Full Settings customization:** Independently toggle every card section, left-rail indicator, provider, account, and individual quota line.
- **CLI integration:** Inspect quotas and Linux server load via `bb provider-limits [--machine <name-or-id>] [--all] [--refresh] [--json]`.

## Development

```bash
npm run typecheck
npm test
bb plugin build
bb plugin publish --check
```

## Notes

- Requires active local credentials on each connected host for the providers you want to monitor.
- To avoid showing two usage cards in the sidebar footer, you can optionally disable BB's built-in **Provider usage** display plugin in Settings (leave your agent plugins enabled).

## License

MIT, see [LICENSE](LICENSE).
