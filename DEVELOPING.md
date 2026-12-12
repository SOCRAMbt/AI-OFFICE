# Developing AI-OFFICE

## Prerequisites
- Node.js ≥ 22 (LTS)
- pnpm ≥ 9 (or npm ≥ 10)
- Git

## Quick Start
```bash
git clone https://github.com/marcos2710/AI-OFFICE-audit
cd AI-OFFICE-audit
npm ci
npm run build
npm run test
```

## Monorepo Structure
```
ai-office-audit/
├── packages/
│   ├── ai-office-core              # Core engine (ZERO platform deps)
│   ├── ai-office-cli               # Unified CLI (bin: ai-office)
│   ├── ai-office-host-opencode     # OpenCode adapter (Stable)
│   ├── ai-office-host-claudecode   # Claude Code adapter (Beta)
│   ├── ai-office-host-codex        # Codex adapter (Beta)
│   └── ai-office-host-antigravity  # Antigravity adapter (Preview)
├── .github/workflows/              # CI/CD
├── docs/                           # Documentation
└── .agents/skills/                 # Vendorized skills (excluded from npm)
```

## Commands
| Command | Description |
|---------|-------------|
| `npm run build` | Build all 6 packages (Turbo) |
| `npm run typecheck` | TypeScript strict check all |
| `npm run lint` | ESLint (flat config) all |
| `npm run test` | Vitest all packages (555+ tests) |
| `npm run test:watch` | Watch mode |
| `npm run coverage` | Coverage report |
| `npm run docs:check` | Verify docs sync |
| `npx knip` | Dead code detection |
| `npm run smoke` | Quick integration test |

## Running a Single Host
```bash
# OpenCode (native plugin)
npx ai-office install --platform opencode
# Then in OpenCode: /office "your task"

# Claude Code (copies plugin files)
npx ai-office install --platform claude-code

# Codex (copies plugin + marketplace.json)
npx ai-office install --platform codex

# Antigravity (copies plugin)
npx ai-office install --platform antigravity
```

## Testing
- Unit: `npm run test` (all packages)
- E2E per host: `npm run test:e2e:opencode` etc. (SKIP if binary missing)
- Coverage: `npm run coverage` (core 90%, adapters 80%)

## Release Process
1. Changeset: `npx changeset` → `npx changeset version`
2. Merge to main → CI must pass
3. Tag: `git tag vX.Y.Z && git push origin vX.Y.Z`
4. `publish.yml` publishes via OIDC (no NPM_TOKEN)
5. Verify provenance on npm

## Debugging
- Logs: `DEBUG=oficina:* npx ai-office ...`
- State: `.oficina/state.json`
- Artifacts: `.oficina/artifacts/<card-id>/`

## Common Issues
| Issue | Solution |
|-------|----------|
| `npm ci` fails | Delete `node_modules` + `package-lock.json`, re-run |
| Type errors after edit | `npm run build` (rebuilds dist) |
| Scope guard blocks valid path? | Check `card.scope.mayTouch` includes directory with `/` suffix |
| Tests flaky on macOS | Path normalization (`/var` vs `/private/var`) — see T-06 |