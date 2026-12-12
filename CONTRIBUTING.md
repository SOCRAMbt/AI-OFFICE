# Contributing to AI-OFFICE

## Code Style
- **ESLint flat config**: `eslint.config.mjs` (no Prettier)
- **TypeScript strict**: `strict: true`, no `any` without justification
- **Conventional Commits**: `feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`, `ci:`, `build:`
  - No language enforcement (English/Spanish OK)
  - Scope optional but recommended: `feat(core):`, `fix(claude-adapter):`

## Pull Request Process
1. Fork → branch → changes → tests pass → PR
2. PR must pass: build, typecheck, lint, test, docs:check
3. No self-review — request review from maintainer
4. Squash merge (maintainer does)

## Telemetry
- **No telemetry** collected by AI-OFFICE core
- Hosts (OpenCode, Claude Code, etc.) may have their own telemetry — see their docs
- CI logs are public in GitHub Actions

## Security
- Report vulnerabilities via GitHub Security Advisories
- No `NPM_TOKEN` in repo — OIDC only
- Dependencies: `npm audit` in CI, overrides justified in SECURITY.md