# ai-office-host-opencode

OpenCode adapter for AI-OFFICE (Host Adapter Pattern).

## Install
```bash
npx ai-office-cli install --platform=opencode
```

## Configuration
- Env: `OPENCODE_CONFIG_DIR`, `OPENCODE_SESSION_ID` (session/detection only — no provider API keys)
- Workspace: project root

## Usage
```bash
ai-office run "prompt"
```

## Plugin SDK
This adapter targets the canonical OpenCode plugin SDK **`@opencode/plugin` v2**
(`Plugin.define({ id, setup(ctx) })`). The legacy `@opencode-ai/plugin` (v1) package
is no longer a peer, dev, or override dependency. See the
[V1 → V2 migration guide](https://opencode.ai/docs/build/plugins/migrate-v1) if you
are porting an old plugin.

## API
Implements all 14 `HostAdapter` methods: createSession, promptSession, getAvailableTools, checkScope, spawnSubagent, getSubagentResult, getModel, setModel, initialize, shutdown, readFile, writeFile, execCommand.

## Troubleshooting
- OpenCode ctx not available in tests â†’ use mock factory (see tests/OpenCodeAdapter.test.ts).

## Links
- [Migration guide](../../docs/migration-guide.md)
- [Issues](https://github.com/SOCRAMbt/AI-OFFICE/issues)
