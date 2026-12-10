# Migration Guide: Legacy → Multi-platform AI-OFFICE v5.x

## Overview

This guide helps you migrate from legacy AI-OFFICE versions to the current multi-platform architecture with Host Adapter Pattern (v5.x).

## What Changed

### Before (v3.x - OpenCode only, `oficina-opencode`)
- Single package `oficina-opencode` with OpenCode plugin only
- Core engine embedded in the plugin
- No multi-platform support

### After (v5.x - Multi-platform, `ai-office-*`)
```
packages/
├── ai-office-core/              # Core engine (100% platform-agnostic)
│   └── src/host/                # HostAdapter interface + AdapterFactory
├── ai-office-host-opencode/     # OpenCode adapter (native plugin)
├── ai-office-host-claudecode/   # Claude Code adapter (native plugin)
├── ai-office-host-codex/        # Codex adapter (native plugin)
├── ai-office-host-antigravity/  # Antigravity adapter (native plugin)
└── ai-office-cli/               # Unified CLI (Commander.js)
```

**Retired (use `proof-of-done` skill instead):**
- `ai-office-host-cursor` (no headless native surface)
- `ai-office-host-gemini` (superseded by Antigravity)
- `ai-office-host-grok` (legacy; Grok Build integration under evaluation)

## Breaking Changes

- `oficina-opencode` is **deprecated** — use `ai-office-host-opencode` + `ai-office-core` + `ai-office-cli`
- Package names changed from `oficina-opencode` to `ai-office-*`
- Core engine is now in `ai-office-core` (separate package)
- CLI is now `ai-office-cli` (binary: `ai-office`)

## Migration Steps

### 1. Update Package Dependencies

**Before:**
```json
{
  "dependencies": {
    "oficina-opencode": "^3.x"
  }
}
```

**After:**
```json
{
  "dependencies": {
    "ai-office-core": "^5.x",
    "ai-office-host-opencode": "^5.x",
    "ai-office-cli": "^5.x"
  }
}
```

### 2. Update Plugin Entry (if custom)

**Before (legacy v2.ts):**
```typescript
import { Plugin } from "@opencode/plugin";
import { OfficeFactory } from "./core/officeFactory";
// ... all logic inline
```

**After (thin wrapper):**
```typescript
import { Plugin } from "@opencode/plugin";
import { OfficeFactory } from "ai-office-core";
import { OpenCodeAdapter } from "ai-office-host-opencode";

export default Plugin.define({
  id: "oficina",
  async setup(ctx) {
    const cwd = ctx.location?.directory ?? process.cwd();
    const adapter = new OpenCodeAdapter();
    await adapter.initialize({ projectRoot: cwd });
    adapter.setContext(ctx);

    const factory = new OfficeFactory({ host: adapter });
    adapter.setOfficeFactory(factory);

    const office = factory.getPrimary(cwd);
    await office.init();

    await adapter.registerTools(office);
    await adapter.registerScopeGuardHooks();
    await adapter.registerContextHooks();

    return () => adapter.shutdown();
  }
});
```

### 3. Use Unified CLI

```bash
# Install globally
npm install -g ai-office-cli

# Install for current platform (auto-detect)
ai-office install

# Run prompts
ai-office run "Implement feature X"
```

## Current Platform Support (v5.x)

| Platform | Package | Status | Install Command |
|----------|---------|--------|-----------------|
| OpenCode | `ai-office-host-opencode` | ✅ Active | `ai-office install --platform opencode` |
| Claude Code | `ai-office-host-claudecode` | ✅ Active | `ai-office install --platform claude-code` |
| Codex | `ai-office-host-codex` | ✅ Active | `ai-office install --platform codex` |
| Antigravity | `ai-office-host-antigravity` | ✅ Active | `ai-office install --platform antigravity` |
| Cursor | `ai-office-host-cursor` | ❌ Retired | Use `proof-of-done` skill |
| Gemini | `ai-office-host-gemini` | ❌ Retired | Use Antigravity |
| Grok | `ai-office-host-grok` | ❌ Retired/Experimental | Under evaluation |

## Configuration

### Platform-Specific Config

| Platform | Config Location | Format |
|----------|-----------------|--------|
| OpenCode | `~/.config/opencode/plugins/oficina.js` | JS Plugin (SDK v2) |
| Claude Code | `~/.claude/plugins/ai-office/` | `.claude-plugin/` + skills + hooks |
| Codex | `~/.codex/plugins/ai-office/` | `.codex-plugin/` + skills + hooks |
| Antigravity | `<workspace>/.agents/plugins/ai-office/` | plugin.json + skills + rules + agents + hooks |

### Auto-Install

```bash
ai-office install                    # Auto-detect platform
ai-office install --platform opencode  # Explicit platform
```

## API Changes

### Office Class

**Before:**
```typescript
const office = new Office({ cwd, spawner, client });
```

**After:**
```typescript
const adapter = await AdapterFactory.create('opencode', { projectRoot: cwd });
const factory = new OfficeFactory({ host: adapter });
const office = factory.getPrimary(cwd);
```

### Spawning Subagents

**Before:**
```typescript
await office.spawnAgent(sessionID, agentName, prompt, description, { agentId, cardId });
```

**After:**
```typescript
// Via adapter (preferred)
await adapter.spawnSubagent({
  name: agentName,
  description,
  systemPrompt: prompt,
  prompt: '',
  parentSessionId: sessionID,
  cardId,
  model: adapter.getModel()
});

// Or via office (backward compatible)
await office.spawnAgent(sessionID, agentName, prompt, description, { agentId, cardId });
```

## Platform Detection

```typescript
import { AdapterFactory, detectPlatform } from 'ai-office-core/host';

// Auto-detect (priority: ANTIGRAVITY_* > OPENCODE_* > CODEX_* > CLAUDE_CODE_*)
const platform = detectPlatform();

// Explicit
const adapter = await AdapterFactory.create('opencode', { projectRoot: cwd });
```

## Testing

### Mock Adapters

```typescript
import { HostAdapter } from 'ai-office-core/host';

class MockAdapter implements HostAdapter {
  async createSession(config) { return { id: 'test', ... }; }
  async promptSession(sessionId, prompt) { return { text: 'mock', status: 'active' }; }
  // ... implement all 12 methods
}

// Use in tests
const factory = new OfficeFactory({ host: new MockAdapter() });
```

## Troubleshooting

### Platform Not Detected

```bash
# Check environment variables
echo $OPENCODE_CONFIG_DIR
echo $OPENCODE_SESSION_ID
echo $CODEX_SESSION_ID
echo $CLAUDE_CODE_ENTRYPOINT
echo $ANTIGRAVITY_SESSION_ID
echo $ANTIGRAVITY_CLI
```

### Adapter Not Registered

```typescript
import 'ai-office-host-opencode'; // Ensures registration
import { AdapterFactory } from 'ai-office-core/host';

const adapter = await AdapterFactory.create('opencode', config);
```

### Build Errors

```bash
# Clear cache and rebuild
rm -rf node_modules package-lock.json
npm install
npm run build
```

## Rollback Plan

If issues arise, you can use the deprecated packages temporarily:

```bash
# DEPRECATED - only for emergency rollback
npm install oficina-opencode@3.4.3
```

**Note:** `oficina-opencode@3.4.3` is deprecated. Migrate to `ai-office-*` packages as soon as possible.

## Support

- **Documentation**: See `docs/api/host-adapter.md` for full API
- **Issues**: GitHub Issues for bug reports
- **Discussions**: GitHub Discussions for questions

## Version Compatibility

- Node.js: **>=22** (22, 24 tested in CI)
- Active hosts: **4** (opencode, claude-code, codex, antigravity)
- Default max parallel workers: **2** (`--maxagents 2`)
- CLI binary: `ai-office` (from `ai-office-cli`)