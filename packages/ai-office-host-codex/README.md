# ai-office-host-codex

Codex adapter for AI-OFFICE (Host Adapter Pattern).

## Install
```bash
npx ai-office-cli install --platform=codex
```

## Configuration
- Plugin format: `.codex-plugin/plugin.json` + `skills/` + `hooks/`
- Marketplace: `~/.agents/plugins/marketplace.json` (local plugin entry)
- Skills: `ai-office` skill registered via `hooks.json` + `session_start.mjs`

## Usage
```bash
# Ask Codex to use the skill `oficina`
ai-office run "your task"
```

## Hooks Used
| Hook | Purpose |
|---|---|
| `SessionStart` | `session_start.mjs` — injects AI-OFFICE context into session |

## API
Implements all 14 `HostAdapter` methods via JSON-RPC over stdio.

## Links
- [Migration guide](../../docs/migration-guide.md)
- [Issues](https://github.com/SOCRAMbt/AI-OFFICE/issues)