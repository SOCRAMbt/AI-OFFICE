# ai-office-host-claudecode

Claude Code adapter for AI-OFFICE (Host Adapter Pattern).

## Install
```bash
npx ai-office-cli install --platform=claude-code
```

## Configuration
- Workspace: project root
- Plugin format: `.claude-plugin/plugin.json` + skills + hooks + agents + commands

## Usage
```bash
# In Claude Code session
/office "your task"
```

## Hooks Used
| Hook | Purpose |
|---|---|
| `PreToolUse` (matcher: Edit|Write|Bash) | `scope-check` blocks out-of-scope writes (exit 2) |
| `Stop` | `next` auto-coordination, blocks exit if pending work (exit 2) |

## API
Implements all 14 `HostAdapter` methods.

## Links
- [Migration guide](../../docs/migration-guide.md)
- [Issues](https://github.com/SOCRAMbt/AI-OFFICE/issues)