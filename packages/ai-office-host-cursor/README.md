# ai-office-host-cursor

> **RETIRED.** Cursor exposes a native rules/plugin **configuration** surface but
> no documented **headless prompt-execution** API. The previous adapter fabricated
> a `vscode.chat` API that does not exist; it has been removed.

## Verified native surface (config-only)
- `.cursor/rules/*.mdc` — project rules (frontmatter: `description`, `globs`, `alwaysApply`).
- `.cursor-plugin/marketplace.json` — plugin marketplace catalog.
- `AGENTS.md` — plain agent instructions.

These are loaded by the Cursor Agents Window (interactive). AI-OFFICE needs a
headless execution surface to drive `promptSession`, which Cursor does not
document. Rather than fabricate a format, this package keeps the `HostAdapter`
contract so existing registrations do not break; `promptSession` returns a clear
"not supported" result.

## Use instead
Any supported headless host: `codex`, `claude-code`, `antigravity`, or `opencode`.

## Links
- [Cursor rules](https://cursor.com/docs/context/rules)
- [Migration guide](../../docs/migration-guide.md)