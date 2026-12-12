# ai-office-cli

Unified CLI for AI-OFFICE multi-agent orchestration.

## Overview

The `ai-office` CLI installs and manages AI-OFFICE across multiple AI hosts:
- **OpenCode** (Stable) — native plugin
- **Claude Code** (Beta) — local plugin copy
- **Codex** (Beta) — local plugin + marketplace.json
- **Antigravity** (Beta) — local plugin copy

AI-OFFICE never calls model APIs itself — it orchestrates agents inside your host.

## Installation

```bash
# Global (recommended)
npm install -g ai-office-cli

# Or use npx
npx ai-office-cli install
```

## Commands

| Command | Description |
|---------|-------------|
| `ai-office install` | Detects your host and installs AI-OFFICE |
| `ai-office install --platform <name>` | Install for specific host |
| `ai-office run "<task>"` | Run multi-agent workflow |
| `ai-office detect` | Detect available hosts |
| `ai-office config` | Show configuration |
| `ai-office hook` | Internal hook handlers |

### Platform Options

| Platform | Flag | Host Binary |
|----------|------|-------------|
| OpenCode | `--platform opencode` | `opencode` |
| Claude Code | `--platform claude-code` | `claude` |
| Codex | `--platform codex` | `codex` |
| Antigravity | `--platform antigravity` | `agy` |

## Requirements

- Node.js ≥ 22
- Host CLI installed and authenticated
- Git

## How it works

```
ai-office install --platform opencode
  → Creates ~/.config/opencode/plugins/oficina.js (native plugin)
  → Registers tools, hooks, auto-continuation

ai-office install --platform claude-code
  → Copies .claude-plugin/ + skills + hooks + agents + commands
  → Creates hooks for scope-check + auto-continuation

ai-office install --platform codex
  → Copies .codex-plugin/ + skills + hooks
  → Wires ~/.agents/plugins/marketplace.json

ai-office install --platform antigravity
  → Copies plugin.json + skills + rules + agents + hooks
  → Creates ~/.gemini/config/plugins/ai-office/
```

## Privacy

AI-OFFICE does not operate its own backend nor send your code to an AI-OFFICE service. Your host agent may send prompts, code, and context to its model provider, depending on the host and provider.

## Links

- [CHANGELOG](CHANGELOG.md)
- [Documentation](https://github.com/marcos2710/AI-OFFICE-audit/tree/main/docs)
- [Security Policy](https://github.com/marcos2710/AI-OFFICE-audit/blob/main/SECURITY.md)
- [Contributing](https://github.com/marcos2710/AI-OFFICE-audit/blob/main/CONTRIBUTING.md)

## Keywords

`cli`, `agent-orchestration`, `opencode`, `claude-code`, `codex`, `antigravity`, `multi-agent`, `typescript`

## License

MIT