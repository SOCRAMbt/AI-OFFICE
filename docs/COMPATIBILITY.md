# Compatibility Matrix — AI-OFFICE v5.1.0+

| Host | AI-OFFICE Version | Host Version Tested | OS | Install Verified | Hooks Verified | Delegation Verified | Persistence Verified | Known Limitations | Last Verified |
|------|-------------------|---------------------|----|------------------|----------------|---------------------|---------------------|-------------------|---------------|
| **OpenCode** | ≥5.1.0 | @opencode/plugin 2.3.2 | Linux, macOS, Windows | ✅ Native plugin | ✅ PreToolUse, PostToolUse, Stop, Tripwire, Auto-continuation | ✅ Subagent spawn, result recovery | ✅ State + artifacts | None | 2026-12-11 |
| **Claude Code** | ≥5.1.0 | Claude Code 1.x | Linux, macOS, Windows | ✅ Copies files | ❌ **NOT VERIFIED** — Hooks need JSON stdin adapter (Phase 3.1) | ❌ **NOT VERIFIED** — No binary `claude` for test | ❌ **NOT VERIFIED** | Hooks require env vars, no stdin JSON parsing, Stop hook broken | 2026-12-11 |
| **Codex** | ≥5.1.0 | Codex CLI 1.x | Linux, macOS | ✅ Copies + marketplace.json | ❌ **NOT VERIFIED** — SessionStart hook needs binary | ❌ **NOT VERIFIED** — Worker lifecycle needs binary | ❌ **NOT VERIFIED** | No binary `codex` for verification | 2026-12-11 |
| **Antigravity** | ≥5.1.0 | agy CLI 1.x | Linux, macOS | ✅ Copies + plugin.json | ❌ **NOT VERIFIED** — `agy plugin validate` needs binary | ❌ **NOT VERIFIED** | ❌ **NOT VERIFIED** | No binary `agy` for verification | 2026-12-11 |

## Legend
- ✅ **Verified**: Tested in CI or locally with real binary
- ❌ **Not Verified**: No binary available for testing; integration labeled Beta/Preview
- 🔄 **In Progress**: Work tracked in GitHub issue/PR

## Installation vs Verification
| Host | Install Mechanism | Verified Inside Real Host |
|------|-------------------|---------------------------|
| OpenCode | Native plugin (`~/.config/opencode/plugins/oficina/`) | **YES** |
| Claude Code | Local plugin copy (`.claude/plugins/ai-office/`) | **NO** — copies files only |
| Codex | Local plugin + marketplace.json (`.agents/plugins/`) | **NO** — copies files only |
| Antigravity | Local plugin copy (`.agents/plugins/ai-office/`) | **NO** — copies files only |

> **Honesty Policy**: "Not tested = not certified". Only OpenCode is Stable. Others are Beta/Preview until real-host verification.