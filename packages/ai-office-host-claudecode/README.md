# ai-office-host-claudecode

Claude Code host adapter for AI-OFFICE. Orchestrates the **native** `claude` CLI
and ships a native Claude Code plugin. There is **no model SDK and no API key**:
authentication and model selection belong to Claude Code itself.

## Install
```bash
npx ai-office-cli install --platform=claude-code
```

## Native plugin
The package ships a Claude Code plugin at the standard path:

```
.claude-plugin/plugin.json   # manifest (name, version, description)
skills/ai-office/SKILL.md    # /ai-office workflow
agents/reviewer.md           # reviewer subagent
commands/office.md           # /office:<card-id> command
hooks/hooks.json             # SessionStart lifecycle hook
```

Load it in Claude Code with `--plugin-dir` (development) or install it from a
marketplace. The plugin drives the host; it never calls a model provider.

## Configuration
- No API key. Sign in to Claude Code once; the CLI handles auth.
- Optional model override is passed through to `claude --model <id>`.

## Usage
```bash
ai-office run "prompt"
```

## API
Implements the `HostAdapter` interface by spawning the `claude` CLI in headless
print mode (`claude -p ... --output-format json`).

## Troubleshooting
- `claude` not found -> install Claude Code and ensure it is on `PATH`.

## Links
- [Claude Code plugins](https://code.claude.com/docs/en/plugins/overview)
- [Migration guide](../../docs/migration-guide.md)