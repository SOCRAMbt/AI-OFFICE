# ai-office-host-codex

Codex plugin and adapter for AI-OFFICE (Host Adapter Pattern).

> **Beta, not verified against a real Codex CLI.** Everything below follows the
> official docs and source of `rust-v0.180.0` and is tested with fixtures, a
> fake `codex` executable and the plugin's own two programs. On Codex CLI 0.180.0
> (Windows) the local install, the listing of the `oficina_*` tools and the
> discovery of the nine hooks were checked. No model turn has run with the
> plugin, so nothing about enforcement is proven. Please report mismatches.

## Install
```bash
npx ai-office-cli install --platform=codex
```

Copying the files is not enough. Finish by hand:

1. Install the plugin: run `/plugins` inside Codex, or
   `codex plugin add ai-office@<marketplace>` (the installer's default marketplace
   name is `local-plugins`; check with `codex plugin marketplace list`).
2. Trust the hooks: run `/hooks` inside Codex and approve all nine AI-OFFICE
   handlers. An untrusted hook does not run, and an update that changes a hook
   must be approved again.

## What the plugin contains
- `.codex-plugin/plugin.json`, `.mcp.json` — manifest and MCP server
- `mcp/server.mjs` — the `oficina_*` tools on the shared desk engine
- `hooks/hooks.json`, `hooks/desk.mjs` — nine handlers: identity, card scope,
  shell tripwire, agent limits, bus delivery and "you are not done"
- `agents/*.toml` — worker and reviewer templates. Codex does not load agents
  from a plugin, so an installer copies them with `ai-office-host-codex/install`
  to `$CODEX_HOME/agents` (or `<repo>/.codex/agents`)
- `skills/ai-office/` — the `ai-office` skill

## How a run works
1. `oficina_plan` — this session becomes the only coordinator of the run. Another
   session in the same project gets its own run in `.oficina/runs/<key>/`, with
   its own agent limits.
2. `oficina_doctor` — a probe turn that makes every hook run once.
3. `oficina_dispatch` — refused while any of the nine handlers has not been seen
   in this session with the installed bundle. `oficina_status` reports
   `enforcement: on|off`.
4. `spawn_agent` with the ticket; the subagent calls `oficina_join`.
5. Evidence, review by a different agent (`oficina_call`), `oficina_gate`.

## Limits
- Hooks are a guardrail, not a boundary. If you disable them or do not trust
  them, nothing is enforced. A handler disabled after its heartbeat is not noticed.
- `write_stdin` to an open shell, hosted tools and some specialised tool paths do
  not pass through hooks.
- Interpreter writes are detected after the fact (tripwire), not prevented.
- The call signature uses a secret in `$CODEX_HOME/ai-office/`. A sandbox with
  broad read access lets the model read it.
- With `spawn_agent` v2 the message may be encrypted. The launch then reserves
  any waiting ticket; the subagent still cannot write without joining.
- `oficina_gate` runs the repository's own build and test commands in the MCP
  server, outside the Codex sandbox.
- If the coordinator session is lost while a run is open, another session cannot
  take over that run: resume the original session, or plan a new run.
- Two sessions whose cards cover the same files are not kept apart.

## Not verified without the Codex CLI
Whether the hooks fire and block once trusted; the tool names hooks receive
(including the MCP tool names); `onFailure: "block"`; `agent_id` in
real hook input; which `spawn_agent` form is used; `codex exec` with trusted
hooks and `codex exec resume`; approval prompts for MCP tools; continuation
limits for `Stop`; custom agent loading; whether hooks run 
outside the model sandbox (N8); whether `codex resume`, `fork` or compaction keep the
coordinator's `session_id` (N9).

## Adapter API
`CodexAdapter` implements the `HostAdapter` interface. Each prompt is one
`codex exec --json --sandbox workspace-write -- <prompt>` process (JSONL events,
not a JSON-RPC server); later prompts of a session add `resume <thread_id>`.

- The working directory must be inside a Git repository.
- `--model` is passed only when you set a model; otherwise Codex uses its default.
- `spawnSubagent` returns while the run is in progress (two at a time by default);
  `getSubagentResult` waits for it.
- File access stays inside the project, after resolving symlinks and junctions.
- `execCommand` is killed after 120 s by default.
- On Windows the npm `codex.cmd` shim is resolved to its target and run without a shell.

The adapter runs outside the desk: it is not how a team run is made.

## Links
- [Codex non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode)
- [Codex hooks](https://learn.chatgpt.com/docs/hooks)
- [CHANGELOG](https://github.com/SOCRAMbt/AI-OFFICE/blob/main/packages/ai-office-host-codex/CHANGELOG.md)
- [Issues](https://github.com/SOCRAMbt/AI-OFFICE/issues)
