# ai-office-host-antigravity

Google Antigravity host adapter for AI-OFFICE. Orchestrates the native `agy` CLI
and ships a native Antigravity plugin. There is **no model SDK and no API key**:
the model and authentication belong to Antigravity.

> This is **not** the Gemini CLI and does **not** use `~/.gemini/commands`.

## Install
```bash
npx ai-office-cli install --platform=antigravity
```

## Native plugin (validated structurally; `agy plugin validate --strict` pending)
```
plugin.json                 # manifest ($schema antigravity.google/schemas/v1/plugin.json)
skills/ai-office/SKILL.md   # /ai-office workflow
rules/AGENTS.md             # always-on plugin rule
agents/reviewer.md          # reviewer subagent
hooks.json                  # SessionStart + Stop lifecycle hooks
scripts/                    # hook helper scripts (run with cwd = plugin root)
```

The plugin layout is validated **structurally** against the official docs
(manifest `$schema`, skill/rule/subagent frontmatter, hook script references).
It is **not yet certified** by the Antigravity toolchain. The remaining manual
step — run once against a real Antigravity install — is:

```bash
agy plugin validate --strict ./packages/ai-office-host-antigravity
agy plugin install ./packages/ai-office-host-antigravity
```

Or place the folder in `.agents/plugins/` (workspace) / `~/.gemini/config/plugins/`
(global) for manual installation.

## Configuration
- No API key. Sign in to Antigravity once; the CLI handles auth.
- Optional model override is host-selected.

## Usage
```bash
ai-office run "prompt"
```

## Registration
The core `PlatformType` union includes `'antigravity'` and the adapter is wired
into the `AdapterFactory` via `registerAdapter('antigravity', createAntigravityAdapter)`.
The CLI exposes it as `install --platform antigravity` and in the interactive selector.

## Links
- [Antigravity plugins](https://antigravity.google/docs/plugins/)
- [Build plugins](https://antigravity.google/docs/build-plugins/)
- [Migration guide](../../docs/migration-guide.md)