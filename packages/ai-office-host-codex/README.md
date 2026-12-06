# ai-office-host-codex

Codex host adapter for AI-OFFICE. Orchestrates the native `codex` CLI and ships a
native Codex plugin. There is **no model SDK and no OpenAI API key**: the model
and authentication are chosen by Codex.

## Install
```bash
npx ai-office-cli install --platform=codex
```

## Native plugin
The plugin uses the native Codex manifest format (not `codex exec --json`):

```
.codex-plugin/plugin.json   # manifest (name, version, skills, hooks)
skills/ai-office/SKILL.md   # /ai-office workflow
hooks/hooks.json            # SessionStart lifecycle hook
```

`codex exec` is only the headless runtime the adapter drives; the plugin itself
is the manifest + skills above. Install via a repo/personal marketplace, or load
the folder directly in the Codex plugin browser.

## Configuration
- No API key. Sign in to Codex once; the CLI handles auth.
- Optional model override is passed through to `codex exec --model <id>`.

## Usage
```bash
ai-office run "prompt"
```

## API
Implements the `HostAdapter` interface by spawning `codex exec` (JSONL output).

## Links
- [Codex plugins](https://developers.openai.com/codex/plugins)
- [Build plugins](https://developers.openai.com/plugins/build/plugins)
- [Migration guide](../../docs/migration-guide.md)