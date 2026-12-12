# MANUAL-STEPS.md — AI-OFFICE Hardening Release (v5.1.0)

> **Ejecutar SOLO por Marcos (humano) tras merge + CI verde + gates locales verdes**
> **NO ejecutar por agente autónomo** (Regla 4: PROHIBIDO npm publish, deprecate, gh release, settings GitHub/npm)

---

## 1. Verificación Registry npm

```bash
npm whoami
for pkg in ai-office-core ai-office-cli ai-office-host-opencode ai-office-host-claudecode ai-office-host-codex ai-office-host-antigravity; do
  npm view $pkg version dist-tags deprecated repository.url --json
  npm owner ls $pkg
done
npm audit signatures
```

**Nota:** Auditorías discrepan sobre qué paquetes siguen publicados. Mirar salida REAL antes de deprecate.

---

## 2. Deprecar Paquetes Retirados (solo los no deprecados)

```bash
# Verificar estado actual primero:
npm view ai-office-host-cursor deprecated
npm view ai-office-host-gemini deprecated
npm view ai-office-host-grok deprecated
npm view oficina-opencode deprecated
npm view ai-office-m2710 deprecated
npm view ai-office deprecated

# Deprecar con mensaje claro (solo si no están ya deprecados):
npm deprecate ai-office-host-cursor@* "Deprecated: use ai-office-host-opencode, ai-office-host-claudecode, ai-office-host-codex, or ai-office-host-antigravity instead"
npm deprecate ai-office-host-gemini@* "Deprecated: use ai-office-host-opencode, ai-office-host-claudecode, ai-office-host-codex, or ai-office-host-antigravity instead"
npm deprecate ai-office-host-grok@* "Deprecated: use ai-office-host-opencode, ai-office-host-claudecode, ai-office-host-codex, or ai-office-host-antigravity instead"
npm deprecate oficina-opencode@* "Deprecated: renamed to ai-office-cli"
npm deprecate ai-office-m2710@* "Deprecated: renamed to ai-office-cli"
npm deprecate ai-office@* "Deprecated: renamed to ai-office-cli"
# Versión placeholder 0.0.0-stage donde se publicó
```

---

## 3. npm Trusted Publishing (OIDC) — 6 Paquetes

**En npmjs.com (UI) para CADA paquete:**
1. Package settings → "Publishing access" → "Trusted publishing"
2. Add: GitHub repo `marcos2710/AI-OFFICE-audit`, workflow `publish.yml`, environment `npm`
3. Requerir 2FA obligatorio
4. **Borrar secret `NPM_TOKEN`** de GitHub Actions secrets
5. Completar perfil: nombre, avatar, link a GitHub
5. **Username real: `marcos2710.` (con punto final)** — URL sin punto da 404
6. Evaluar reservar org/scope `@ai-office`

**En GitHub repo settings:**
- Environments → `npm` → Required reviewers (agregar Marcos)
- Branch protection: `main` → require status checks (CI), require review
- Tag protection: `v*` → require signed commits

---

## 4. GitHub Configuración

```bash
# About + Topics (desde 9.10):
gh repo edit --description "AI-OFFICE — Universal multi-agent orchestration for OpenCode, Claude Code, Codex and Google Antigravity. Coordinate AI teams with task ownership, shared state, quality gates and verifiable evidence."
gh repo edit --add-topic multi-agent,agent-orchestration,ai-agents,opencode,claude-code,codex,antigravity,typescript,cli,developer-tools

# Social preview (subir docs/assets/social-preview.png en Settings > General > Social preview)
# Private Vulnerability Reporting: Settings → Security > Code security > Private vulnerability reporting → Enable
# Discussions: Settings → Features > Discussions → Enable

# Issues/PRs a cerrar/resolver:
gh issue close 1 9 11 12  --repo marcos2710/AI-OFFICE-audit
gh pr close 24 28  --repo marcos2710/AI-OFFICE-audit

# Ramas muertas (borrar):
git push origin --delete fix/process-cwd release/v4.1 repair/v5.0.4
```

---

## 5. Corregir Releases Rotas (gh release edit)

```bash
# v5.0.1, v5.0.2, v5.0.4, v5.0.5 — problemas: \## suelto, caracteres corruptos, backticks escapados, " --target main" colado, markdown mezclado en párrafo Codex installer
gh release edit v5.0.1 --notes-file <(cat <<'EOF'
## v5.0.1 - Patch Release
### Fixes
- Fixed CLI installer for Codex plugin marketplace wiring
- Fixed scope guard false positives on Windows paths
- Updated dependencies
EOF
)

gh release edit v5.0.2 --notes-file <(cat <<'EOF'
## v5.0.2 - Patch Release
### Fixes
- Fixed Antigravity adapter detection priority
- Fixed plugin manifest version sync
- Security: removed fallback NPM_TOKEN
EOF
)

gh release edit v5.0.4 --notes-file <(cat <<'EOF'
## v5.0.4 - Patch Release
### Fixes
- Fixed cursor/gemini/grok retirement handling
- Fixed CLI --json output purity
- Updated documentation
EOF
)

gh release edit v5.0.5 --notes-file <(cat <<'EOF'
## v5.0.5 - Hardening Release
### Core
- Execution model: ExecutionStatus/ExecutionResult types
- Success derivation from verified result (exitCode + output)
- Idempotency guarantees, external ID persistence
- Central process helper (shell:false, AbortSignal, tree kill, secret redaction)

### Adapters
- **OpenCode**: Stable — native plugin, hooks, tripwire, auto-continuation
- **Claude Code**: Beta — installer copies files, hooks need real binary verification
- **Codex**: Beta — installer + marketplace.json, worker lifecycle needs binary
- **Antigravity**: Preview — installer + plugin.json, needs agy binary

### Installers
- 4-level output: COPIADO/REGISTRADO/HABILITADO/VERIFICADO
- Transcriptional updates with retired component purge
- ai-office run injects oficina protocol in all hosts

### Tests & CI
- E2E matrix per host (SKIP if no binary)
- Coverage thresholds per package (core 90%, adapters 80%)
- CI macOS Node 24 nightly/optional
- Publish.yml: OIDC only, attestations verified

### Breaking Changes
- Removed: ai-office-host-cursor, ai-office-host-gemini, ai-office-host-grok, oficina-opencode
- Minimum Node.js ≥ 22

### Migration
See [MIGRATION_GUIDE.md](docs/migration-guide.md)
EOF
)
```

---

## 6. Publicación (Solo vía OIDC, tras merge + CI verde)

```bash
# 1. Merge changeset de versión (minor → 5.1.0 si cambia contrato público)
git checkout main && git pull
# Changeset ya creado en PR, mergear

# 2. Crear tag/release (trigger publish.yml)
git tag v5.1.0 && git push origin v5.1.0

# 3. Verificar publish.yml corre SOLO vía OIDC (sin NPM_TOKEN)
# 4. Verificar pestaña Provenance en cada paquete en npmjs.com
```

---

## 7. Difusión (Solo con CI verde + README sin imágenes rotas + páginas npm completas)

- Show HN, Reddit r/programming, r/typescript, Twitter/X, LinkedIn
- Enlazar: GitHub repo, npm packages, docs