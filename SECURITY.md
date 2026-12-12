# Security Policy

## Supported Versions
| Version | Supported |
|---------|-----------|
| 5.x     | ✅ Yes    |
| < 5.0   | ❌ No     |

## Reporting a Vulnerability
Report security issues privately via GitHub Security Advisories or email security@ai-office.dev. Do NOT open public issues for vulnerabilities.

## Scope
AI-OFFICE is a multi-host agent orchestration framework. This policy covers:
- Core engine (`ai-office-core`)
- CLI (`ai-office-cli`)
- Host adapters: OpenCode, Claude Code, Codex, Antigravity

## Residual Risks
1. **Host-dependent risks**: Each host (OpenCode, Claude Code, Codex, Antigravity) has its own threat model. AI-OFFICE gates verify results but DO NOT replace OS-level sandboxing.
2. **Process execution**: CLI adapters use child_process with `shell:false`, AbortSignal, tree kill. However, a compromised host binary could bypass AI-OFFICE controls.
3. **Scope enforcement**: Central sandbox (canonicalization, symlinks) blocks out-of-scope writes. Bug in substring matching (fixed in v5.1.0+) could allow bypass via crafted command strings.
4. **Secret redaction**: Process helper redacts common secret patterns from logs. Not exhaustive — never log secrets intentionally.
5. **Idempotency**: Event deduplication by eventId prevents duplicate task creation. Relies on host providing stable event IDs.

## Controls Implemented
- Central process helper: `shell:false`, configurable timeout, AbortSignal, process tree termination, real `timedOut`, exit code capture, secret redaction
- Central scope sandbox: canonicalization, physical symlink resolution, fail-closed
- Host adapter capabilities: declared per adapter, no phantom operations
- Evidence-based gates: build, typecheck, test, lint, security grep, diff review — all must pass
- No long-lived tokens in repo: OIDC trusted publishing only, NPM_TOKEN removed

## Overrides (package.json)
| Override | Version | Justification | Removal Target |
|----------|---------|---------------|----------------|
| `effect` | ^4.1.0 | Verify if exists | TBD |
| `toml` | ^5.0.1 | Verify if exists | TBD |
| `glob` | 10 | Forced major | When compatible |
| `rimraf` | 5 | Forced major | When compatible |
| `cacache` | 18 | Forced major | When compatible |
|-----------|------|--------------|-----------------|

## Dependencias de desarrollo (riesgo residual conocido)

Las siguientes vulnerabilidades en `devDependencies` son **riesgo residual conocido** y están documentadas aquí:

- **playwright**: Solo se ejecuta en CI para E2E tests. No se incluye en el bundle publicado.
- **vitest**: Test runner solo para desarrollo.
- **eslint**: Linting solo para desarrollo.
- **knip**: Dead code detection solo para desarrollo.
- **semgrep**: Security scanning solo para CI.
- **typedoc**: Documentation generation solo para desarrollo.

**Justificación**: Estas herramientas no se ejecutan en producción y no afectan la superficie de ataque del paquete publicado.

> **Note**: SLSA 3 not claimed. Using **npm provenance** (OIDC trusted publishing + attestations).