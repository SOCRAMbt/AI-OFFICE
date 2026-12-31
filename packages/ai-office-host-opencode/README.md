# ai-office-host-opencode

OpenCode plugin adapter for [AI-OFFICE](https://github.com/SOCRAMbt/AI-OFFICE#readme): work cards with scope limits, review, evidence and quality gates.

## Status

On OpenCode 2.6.7, with a real model, one card has gone from plan to `done` with worker, independent review and test gate, and a second session got its own run while the first was open. Not observed there: two sessions finishing cards at the same time.

## Install

```bash
npx ai-office-cli install --platform opencode
```

This writes the plugin entry to `~/.config/opencode/plugins/oficina.js` (or `<dir>/.opencode/plugins/oficina.js` with `--target <dir>`). Then install its dependencies in that config folder and restart OpenCode:

```bash
cd ~/.config/opencode
npm install
```

The installer pins both office packages in that folder to the version of the CLI. Check them with `npx ai-office-cli doctor`.

Requires Node.js 22 or later and OpenCode with the `@opencode/plugin` v2 SDK.

## What it registers

18 tools:

`oficina_plan`, `oficina_assign`, `oficina_dispatch`, `oficina_spawn`, `oficina_brief`, `oficina_next`, `oficina_submit`, `oficina_review`, `oficina_evidence`, `oficina_gate`, `oficina_status`, `oficina_board`, `oficina_mesa`, `oficina_ficha`, `oficina_bus`, `oficina_bus_cleanup`, `oficina_escalate`, `oficina_stop`.

Hooks:

| Hook | Purpose |
|------|---------|
| `tool.hook("execute.before")` | Scope guard, tripwire snapshot, coordinator write lock |
| `tool.hook("execute.after")` | Tripwire check |
| `permission.hook("evaluate")` | Deny out-of-scope operations |
| `session.hook("context")` | Adds run state to each model call |
| `session.hook("compaction")` | Keeps run state through compaction |
| `event.subscribe` (`session.execution.succeeded`, `session.idle`) | On turn end: sends a worker back to what it owes, frees finished seats, resumes the coordinator while cards are open and no seated agent is running, up to a limit |

## Working a card

Ask OpenCode to use the `oficina` tools. A card is `done` only after an approved review, evidence for each acceptance criterion and a passing gate. `ai-office run` is not available for OpenCode.

## Links

- [Documentation](https://github.com/SOCRAMbt/AI-OFFICE#readme)
- [Security Policy](https://github.com/SOCRAMbt/AI-OFFICE/blob/main/SECURITY.md)
- [Issues](https://github.com/SOCRAMbt/AI-OFFICE/issues)

## License

MIT
