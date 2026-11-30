# ai-office-host-codex

Codex adapter for AI-OFFICE. It runs bounded tasks with `codex exec --json`
and parses the JSONL event stream; it does not depend on an unsupported
JSON-RPC mode.

## Install
```bash
npx ai-office-cli install --platform=codex
```

## Configuration
- Env: `OPENAI_API_KEY`
- Requires `codex` binary on PATH.

## Usage
```bash
ai-office run "prompt"
```

## API
Implements all 14 `HostAdapter` methods.

## Troubleshooting
- `codex exec` fails → ensure the Codex CLI is installed, authenticated, and
  available on `PATH`.

## Links
- [Migration guide](../../docs/migration-guide.md)
