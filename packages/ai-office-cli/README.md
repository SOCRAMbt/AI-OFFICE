# ai-office-cli

Unified CLI for AI-OFFICE multi-agent orchestration.

## Overview

The `ai-office` CLI installs and manages AI-OFFICE across multiple AI hosts:
- **OpenCode** — native plugin
- **Claude Code** — marketplace plugin
- **Codex** (beta) — local plugin + marketplace.json
- **Antigravity** (beta) — local plugin copy

Claude Code and OpenCode are the hosts checked against a real CLI, with limits: see each host package. Codex and Antigravity have not been verified against a real CLI.

AI-OFFICE never calls model APIs itself — it orchestrates agents inside your host.

**Published 5.3.0:** `ai-office run` fails on every host, and `install --platform codex` can overwrite a `marketplace.json` it cannot read. Both are fixed in the source but not yet released; see the [CHANGELOG](https://github.com/SOCRAMbt/AI-OFFICE/blob/main/packages/ai-office-cli/CHANGELOG.md).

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
| `ai-office install` | Asks which host and installs AI-OFFICE |
| `ai-office install --platform <name> [--target <dir>]` | Install for one host |
| `ai-office run "<prompt>" [--dir <dir>]` | Send one prompt to the `claude`, `codex` or `agy` CLI |
| `ai-office receipt [--dir <dir>]` | Read the latest recorded Claude Code test gate receipt without starting a host |
| `ai-office detect` | Report the host from environment variables in this shell (not which CLIs are installed) |
| `ai-office config` | List install locations |

`run` is a plain headless prompt: no gates, no agent limits, no multi-agent workflow. It needs that CLI installed and signed in, creates `.oficina/` in the working directory, and is not available for OpenCode.

### Shareable test gate receipt (text)

After starting a run with the Claude Code `/ai-office:run` hook, use `ai-office receipt` from
that project (or `--dir <project>`). It reports only the latest receipt-enabled run by its
recorded start time, showing `PASSED` for its successful test gate or `NOT VERIFIED` for
an incomplete or failed gate. Missing, conflicting or invalid receipts also report `NOT VERIFIED`.
Exit code is 0 only for a recorded successful gate, otherwise 1. Starting another run invalidates
its previous result; a late gate from an earlier run cannot overwrite the new receipt.
This is **gate evidence only**, not proof that the entire run, its cards or reviews passed.
Older `gate.log` files are not treated as proof. No raw commands, prompts, identifiers, paths,
file contents or test output are included. This first version is text-only and Claude Code-only.
If an old session's receipt is corrupt, remove only its `.oficina/artifacts/cc-<session>/gate-receipt.json`
file (or the obstructing empty directory at that exact path), not the other artifacts, then start a new run.
Receipt writes are best-effort and never disable the limits or test gate. If a prior receipt
cannot be replaced or invalidated (for example, a fully read-only artifacts directory), the CLI
may still show that old recorded pass: restore write access and start a new run before sharing it.

### Where `install` writes

| Platform | Without `--target` | `--target <dir>` | `--target ~` |
|----------|--------------------|------------------|--------------|
| `opencode` | `~/.config/opencode/plugins/oficina.js` | `<dir>/.opencode/plugins/oficina.js` | same as without |
| `claude-code` | `~/.claude/plugins/ai-office-marketplace/` | `<dir>/.claude/plugins/ai-office-marketplace/` | same as without |
| `codex` (beta) | current repo: `.codex/plugins/ai-office/` + `.agents/plugins/marketplace.json` | the same under `<dir>` | the same under home |
| `antigravity` (beta) | current repo: `.agents/plugins/ai-office/` | `<dir>/.agents/plugins/ai-office/` | `~/.gemini/config/plugins/ai-office/` |

### What `install` does with your files

- A file you changed is copied to `.bak` (then `.bak.1`, `.bak.2`, ...) before it is replaced. An earlier backup is never overwritten. The command lists the backups it made (`backups` with `--json`).
- Your own entries are kept: other plugins in a `marketplace.json`, other MCP servers and environment variables, your own hook groups, and a plugin you turned off.
- Files you added inside the plugin folder stay. Code that a newer version no longer ships is removed only if the office wrote it; a changed copy is backed up first.
- A file that cannot be read or is not valid JSON stops the install before anything is written.
- Each plugin folder has a `.ai-office-files.json` listing what the office wrote there. The first install over an older version has no list, so it backs up every file that differs.

Each install prints the remaining steps:

- **OpenCode**: `npm install` in the config directory. The installer pins `ai-office-core` and `ai-office-host-opencode` there to the version of the CLI. `ai-office doctor [--target <dir>]` compares what is installed with the CLI.
- **Claude Code**: `claude plugin marketplace add <folder>`, then `claude plugin install ai-office@ai-office`.
- **Codex**: `codex plugin add ai-office@<marketplace name>`, then trust the hook in `/hooks`. Other plugins in `marketplace.json` are kept; if the file cannot be read, nothing is changed.

## Requirements

- Node.js ≥ 22
- The host you install for, installed and signed in

## Privacy

AI-OFFICE does not operate its own backend nor send your code to an AI-OFFICE service. Your host agent may send prompts, code, and context to its model provider, depending on the host and provider.

## Links

- [CHANGELOG](https://github.com/SOCRAMbt/AI-OFFICE/blob/main/packages/ai-office-cli/CHANGELOG.md)
- [Documentation](https://github.com/SOCRAMbt/AI-OFFICE/tree/main/docs)
- [Security Policy](https://github.com/SOCRAMbt/AI-OFFICE/blob/main/SECURITY.md)
- [Contributing](https://github.com/SOCRAMbt/AI-OFFICE/blob/main/CONTRIBUTING.md)

## Keywords

`cli`, `agent-orchestration`, `opencode`, `claude-code`, `codex`, `antigravity`, `multi-agent`, `typescript`

## License

MIT