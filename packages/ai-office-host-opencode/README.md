# ai-office-host-opencode

OpenCode native plugin for AI-OFFICE.

## Overview

This package provides the native OpenCode plugin for AI-OFFICE. It implements the HostAdapter interface using the official `@opencode/plugin` SDK v2.

## Features

- **Native plugin** — loads as `~/.config/opencode/plugins/oficina.js`
- **18 tools registered** — full AI-OFFICE toolset
- **7 hooks** — PreToolUse, PostToolUse, Stop, scope-check, tripwire, auto-continuation
- **Zero config** — auto-detects OpenCode session

## Installation

Installed automatically via `ai-office-cli`:

```bash
npx ai-office-cli install --platform opencode
```

## Architecture

Implements `HostAdapter` from `ai-office-core` using `@opencode/plugin` v2:

- `ctx.tool.transform` — registers 18 tools
- `ctx.tool.hook("execute.before")` — scope guard + tripwire arm
- `ctx.tool.hook("execute.after")` — tripwire check
- `ctx.permission.hook("evaluate")` — deny at framework level
- `ctx.session.hook("context")` — state travels with each call
- `ctx.session.hook("compaction")` — state survives compaction
- `ctx.event.subscribe` — auto-continuation + cost tracking

## Entry Point

The plugin installs to `~/.config/opencode/plugins/oficina.js` (ESM) which resolves `ai-office-host-opencode` at runtime.

## Keywords

`opencode`, `plugin`, `agent-orchestration`, `multi-agent`, `typescript`

## License

MIT