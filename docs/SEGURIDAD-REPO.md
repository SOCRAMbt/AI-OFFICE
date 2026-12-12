# Checklist de Seguridad del Repositorio

| Medida | Estado | Detalle |
|--------|--------|---------|
| **Dependencias** | | |
| Lockfile commitido (`package-lock.json`) | ✅ Configurado en código | `npm ci` reproduce exacto |
| `npm audit` en CI | ✅ Configurado en código | GitHub Actions `ci.yml` |
| Overrides auditados y justificados | ⚠️ Configuración externa por verificar | Ver SECURITY.md tabla; `effect`, `toml` verificar `npm view` |
| **Publicación** | | |
| OIDC Trusted Publishing (6 packages) | ⚠️ Configuración externa por verificar | Configurar en npmjs.com por paquete |
| 2FA obligatorio en npm | ⚠️ Configuración externa por verificar | Requerir en org/settings |
| `NPM_TOKEN` eliminado | ✅ Configurado en código | `publish.yml` usa solo OIDC |
| Provenance + attestations | ⚠️ Configuración externa por verificar | Verificar en registry post-publish |
| **CI/CD** | | |
| Actions pinned por SHA | ❌ Pendiente | `checkout@v4`, `setup-node@v4` → pin SHA |
| `semgrep ci` oficial (no discontinuado) | ❌ Pendiente | Reemplazar `returntocorp/semgrep-action@v1` |
| Permissions por job (mínimos) | ❌ Pendiente | `ci.yml` agregar `permissions:` por job |
| macOS Node 24 nightly/optional | ❌ Pendiente | Sacar de matriz obligatoria |
| **Código** | | |
| Scope enforcement centralizado | ✅ Configurado en código | `sandbox.ts` `checkScope` |
| Process helper seguro (`shell:false`, AbortSignal, tree kill) | ❌ Pendiente | Fase 2.7 — crear `process.ts` |
| Secret redaction en logs | ❌ Pendiente | Fase 2.7 — implementar |
| Idempotencia eventos | ❌ Pendiente | Fase 2.5 — dedup por eventId |
| **Hosts** | | |
| OpenCode hooks funcionales | ✅ Configurado en código | Plugin nativo, tripwire, auto-continuation |
| Claude Code hooks reales | ❌ Pendiente | Fase 3.1 — JSON stdin adapter |
| Codex lifecycle + SessionStart | ⚠️ Preview | Falta binary `codex` |
| Antigravity `agy validate` | ⚠️ Preview | Falta binary `agy` |
| **Repositorio** | | |
| Branch protection `main` | ⚠️ Configuración externa por verificar | Requerir CI verde + review |
| Tag protection `v*` | ⚠️ Configuración externa por verificar | Requerir signed commits |
| Private Vulnerability Reporting | ⚠️ Configuración externa por verificar | GitHub Settings → Enable |
| Dependabot PRs #24, #28 resueltos | ⚠️ Pendiente | Documentar fix: regenerar lockfile en rama |