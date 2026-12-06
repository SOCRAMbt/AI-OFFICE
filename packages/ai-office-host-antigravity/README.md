# ai-office-host-antigravity

Google Antigravity host adapter for AI-OFFICE. Orchestrates the native `agy` CLI
and ships a native Antigravity plugin. There is **no model SDK and no API key**:
the model and authentication belong to Antigravity.

> This is **not** the Gemini CLI and does **not** use `~/.gemini/commands`.

## Install
```bash
npx ai-office-cli install --platform=antigravity
```

## Native plugin (verified against official docs)
```
plugin.json                 # manifest ($schema antigravity.google/schemas/v1/plugin.json)
skills/ai-office/SKILL.md   # /ai-office workflow
rules/AGENTS.md             # always-on plugin rule
agents/reviewer.md          # reviewer subagent
hooks.json                  # SessionStart + Stop lifecycle hooks
scripts/                    # hook helper scripts (run with cwd = plugin root)
```

Validate and install locally with the Antigravity CLI:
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

## Registration note
The core `PlatformType` union does not yet include `'antigravity'`, so this
package does not self-register into the AdapterFactory. The principal adds
`'antigravity'` to core and wires `registerAdapter('antigravity', createAntigravityAdapter)`.

## Links
- [Antigravity plugins](https://antigravity.google/docs/plugins/)
- [Build plugins](https://antigravity.google/docs/build-plugins/)
- [Migration guide](../../docs/migration-guide.md)