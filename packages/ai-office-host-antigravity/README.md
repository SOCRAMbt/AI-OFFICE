# ai-office-host-antigravity

Antigravity adapter for AI-OFFICE (Host Adapter Pattern).

> **Not verified by a real run.** Tool names and hook, plugin and MCP formats
> were checked against the files the Antigravity 2.36 app ships and records. No
> run with a model has happened, and the `agy` adapter is tested only with a fake
> executable. Please report mismatches.

## Install
```bash
npx ai-office-cli install --platform=antigravity
```

Then validate the installed plugin by hand, where `<dir>` is the plugin folder:

```bash
agy plugin validate --strict <dir>
```

- Workspace: `<workspace>/.agents/plugins/ai-office/`
- Global: `~/.gemini/config/plugins/ai-office/`

## What the plugin contains
`plugin.json`, `skills/`, `rules/`, `agents/`, `hooks.json`, `hooks/desk.mjs`,
`mcp_config.json` and `mcp/server.mjs`.

- **Office tools.** The MCP server `ai-office_office` exposes the core
  `oficina_*` tools plus `oficina_join` and `oficina_call`. The `PreToolUse` hook
  stamps each call with the conversation that made it, backed by a one-use note
  on disk. Calls with no stamp, an invented one or a replayed one are refused.
  Only the coordinator conversation can use `oficina_stop`; if that conversation
  is lost, the user has to recover the run outside Antigravity.
- **Scope.** Workers write only inside their card. `.oficina/` and host config are
  protected. Reviewers are read-only. Shell writes that no static check can see
  are detected afterwards and block closing the card.
- **Subagents.** While a run is open, `invoke_subagent` needs an office ticket per
  entry and respects the run's limit; `define_subagent` is denied.
- **Several sessions.** Each conversation that plans gets its own run; a second
  one in the same project is not refused. A conversation without a run is only
  kept out of `.oficina/`.
- **Bus and Stop.** New messages are injected before the agent thinks. `Stop`
  keeps a member or the coordinator working while the office is owed something,
  with a cap, and never after a user cancel, an error or a halt.

A project without a run is left alone.

## Usage
Ask: *"Use the ai-office skill to build this with a team."*

## Limits
- **Antigravity hooks fail open.** A hook that fails or times out inside Node
  answers `deny`. If Node itself cannot start, native writes are **not** blocked.
  Office tools then refuse ordinary calls, but the caller stamp is not a
  security boundary: a model that writes the note file itself with those native
  writes can pass as any conversation. The same applies if the host ignored the
  hook's `overwrite`. Only a mandatory organization hook closes the first gap.
- A shell command that writes and mentions `.gemini` is denied during a run.
  Writes to `~/.gemini` that the command does not show (a script file, a path
  built at run time) are **not** detected.
- Whether hooks run inside subagents, whether `overwrite` reaches MCP arguments,
  how the app treats a `PreToolUse` answer of `{}`, and whether agent templates
  accept these tool lists are **not verified** by a run.
- `~/.gemini/**` is protected while a run is open.
- MCP calls may ask for approval. Allow `mcp(ai-office_office/*)` yourself if you
  want; the installer does not change your permissions.

## Adapter API
`AntigravityAdapter` implements the `HostAdapter` interface. Each prompt is one
`agy -p <prompt> --output-format json` process. `agy` has no system-prompt flag,
so a system prompt is prepended to the prompt. A run succeeds only with exit code
0 and `status: "SUCCESS"`.

Authenticate once in an interactive `agy` session first. In headless mode,
actions that need approval are denied while the run still succeeds; grant them in
`permissions.allow` of your Antigravity CLI settings.

## Links
- [Headless mode](https://antigravity.google/docs/cli/headless)
- [Hooks](https://antigravity.google/docs/hooks)
- [Plugins](https://antigravity.google/docs/build-plugins)
- [CHANGELOG](https://github.com/SOCRAMbt/AI-OFFICE/blob/main/packages/ai-office-host-antigravity/CHANGELOG.md)
- [Issues](https://github.com/SOCRAMbt/AI-OFFICE/issues)
