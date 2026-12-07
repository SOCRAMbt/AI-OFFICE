
## [5.0.5] - 2026-12-07

### Fixed
- **Cap de workers — revive pass**: la propia reserva del dispatch contaba
  contra el tope en el revive (bloqueaba revivir cuando la reserva alcanzaba
  `maxParallelAgents`). `DISP-002` ahora pasa: el revive descuenta lo que el
  dispatch ya concedió (`othersUsed`/`ownBudget`) y cuenta `revivedCount`.
  Suite core completa: **552/552**.
- **Reserva por `reservationId` + `endSession` libera slots** (C1): ledger de
  reservas identidad por identidad; cerrar una sesión devuelve su slot al tope
  global. Scope guard macOS: `canonicalizePhysical` + `fs.realpath` resuelven
  symlinks antes de comparar rutas.
- **CLI `hook scope-check` / `hook tripwire` reales** (C3): usan `checkScope`
  de `ai-office-core/sandbox` con env `OFICINA_TOOL_NAME` / `OFICINA_FILE_PATH`
  / `OFICINA_SESSION_ID` / `OFICINA_OPERATION`; exit 2 = operación bloqueada,
  exit 1 = configuración inválida (fail-fast **antes** de tocar el office, sin
  efectos secundarios). Corrige `binding.cwd` inexistente y el `loadCard`
  duplicado.
- **Instalador Codex completo** (C3): `install --platform codex` ya no escribe
  un SKILL.md con comandos fantasma (`status|mesa|next|gate` — no existen).
  Copia el plugin oficial completo (`.codex-plugin/`, `skills/`, `hooks/`) al
  layout local `~/.codex/plugins/ai-office/` y lo registra en
  `~/.agents/plugins/marketplace.json` (docs oficiales: developers.openai.com
  plugins/build/plugins). Eliminado `writeCodexConfig`.
- **`install --json` salida pura**: sin spinner ni chalk en stdout; el error
  humano va a stderr y el JSON queda parseable en una sola línea.

### Changed
- **CI — `npm audit` real**: job de seguridad corre
  `npm audit --omit=dev --audit-level=high` además de Semgrep.
- **`publish.yml` — job `verify`**: tras publicar los 9 workspaces,
  `scripts/verify-release.mjs` confirma en el registry que cada paquete quedó
  en la versión esperada y que `dist-tags.latest` apunta a ella (reintentos
  por propagación).
- **Sync de manifests de plugin**: `scripts/sync-plugin-versions.mjs` alinea
  `.claude-plugin/plugin.json` y `.codex-plugin/plugin.json` con la versión del
  workspace (`--check` enganchado en `docs:check`); Antigravity ya tenía su
  sync propio.
- **Docs**: TypeDoc regenerado; README usa el nombre real del skill de Codex
  (`ai-office`); `check-docs.ts` mantiene las 8 reglas semánticas (panel
  retirado, comandos inexistentes, paquetes/versiones viejos).

## [5.0.4] - 2026-12-06

### Fixed
- **CI reproducible**: `package-lock.json` tenía 603/612 entradas sin
  `resolved`+`integrity` (npm 10 local lo toleraba, npm 11 / Node 24 no →
  `npm ci` rojo en 9/9 runners). Regenerado con npm real: 606/625 con
  integridad (19 = symlinks de workspace locales), 9 workspaces, sin fantasmas.
- **Cap global atómico de workers**: nueva reserva transaccional
  (`reserveWorkerSlots`) bajo lock de corrida + mutex in-process; cuenta TODA
  sesión worker viva (con o sin cardId), coordinador excluido; ningún dispatch,
  retry, complemento ni default de tool supera el tope persistido
  (`--max-parallel-agents`, default 2; `--maxagents` alias deprecado).
- **Tests de path Windows**: `materializeAgent` ya no escapa al `.git` del home
  (usa `projectRoot` si tiene package.json/.git); los 2 tests pre-existentes de
  dispatch ahora pasan en Windows.
- **Antigravity instalable E2E**: `scripts/` se empaqueta (`files[]`); `install
  --platform antigravity` copia el plugin COMPLETO al target oficial; CLI con
  antigravity en selector/help/configPaths/detect/config --list.
- **Claude Code**: `.claude-plugin/plugin.json` con versión leída del package en
  runtime (no hardcodeada).
- **Detección de versión de plugin**: `docsync` ahora lee `@opencode/plugin` de
  `peerDependencies` (antes sólo `dependencies` → 'desconocida').

### Changed
- **Plataformas retiradas**: `cursor`, `grok`, `gemini` dejan de ser destinos
  instalables (sin superficie nativa headless real). Sus paquetes conservan el
  contrato `HostAdapter` como **deprecated** (declarados, no instalables). La
  CLI las rechaza con "retirado: usá la skill proof-of-done".
- **OpenCode**: SDK canónico `@opencode/plugin` v2; `@opencode-ai/plugin`
  removido de peer/dev/overrides.
- **CI**: `ci.yml` cubre push/PR a main/develop/release/**; matriz `smoke-hosts`
  (Node 22/24 × opencode/claude-code/codex/antigravity) que lee
  `process.env.PLATFORM`; `fail-fast: false`. `publish.yml` con job `preflight`
  obligatorio (Node 22: ci+build+`verify:consumer`) antes de publicar.
- **Docs**: dashboard visual eliminado de docs vivas (index.html, TypeDoc,
  QUE-ES, DESIGN, AGENTS, issue forms, .npmignore); landing a `ai-office-cli`
  v5.0.x; `check-docs.ts` ampliado (README.es, READMEs de paquete, docs vivas)
  con test fail-a-propósito.
- **CLI**: superficie honesta (opencode/claude-code/codex/antigravity); sin
  propagación de API keys de proveedor.

## [5.0.3] - 2026-12-05

### Fixed
- **Empaquetado**: los manifests públicos ya no arrastran `workspace:*`. Las
  dependencias internas usan semver resolubles (`^5.0.3`), de modo que el
  tarball publicado instala sin `EUNSUPPORTEDPROTOCOL` (defecto de
  `ai-office-host-opencode@5.0.2`).
- **Lockfile** regenerado desde cero: sin workspaces fantasma
  (`ai-office-protocol`, `ai-office-runtime`, `plugins/*`), sin el paquete
  inexistente `ai-office-mcp` y sin cifras obsoletas (`4.1.0`).
- **Nuevo host nativo** `ai-office-host-antigravity` (plugin + skills/rules/
  agents/hooks, CLI `agy`).

### Changed
- Cada paquete público declara `license: MIT`, `engines.node >=22`,
  `repository`, `homepage`, `bugs` y `files` coherentes (incluye `LICENSE`).
- `publish.yml` enumera los workspaces públicos en una matriz y publica cada
  uno con provenance OIDC; **no** publica desde la raíz (`private: true`).
- `ci.yml` prueba la release con `npm pack --dry-run` por paquete y verifica
  que ningún tarball lleve `workspace:*` (ya no publica desde la raíz).
- `docs:check` cubre `README.md`, `README.es.md`, los README de cada paquete y
  los workflows (`scripts/check-docs.ts` + `sync-docs --check`).

### Docs
- `README.md` / `README.es.md`: comando npm real (`npx ai-office-cli`), versión
  5.0.3, Node mínimo 22, hosts soportados reales (OpenCode, Claude Code, Codex,
  Antigravity) y tope de agentes en paralelo (`--maxagents`, coordinador
  excluido). Retirados Cursor/Grok/Gemini; sin afirmaciones de dashboard.

## [3.3.2] - 2026-11-20

### Security
- Fix Zod CVE GHSA-mrhx-c7xc-m3w5 (zod <4.6.6) by pinning zod@^4.6.7 in overrides
- Fix 24 transitive vulnerabilities via npm overrides (glob, minimatch, rimraf, cacache, make-fetch-happen, pacote, sigstore, tuf-js)
- Fix canonicalizePhysical ENOENT/EPERM ambiguity with broken symlink detection
- Add GitHub/GitLab/npm/AWS token detection to SECRET_PATTERNS

### Fixed
- Replace 11 silent catch(() => {}) with logged warnings in atomic.ts, fsx.ts, v1.ts
- Fix race condition in stale lock rename (HIGH-05)
- Increase withLock default timeout from 10s to 30s
- Add command-not-found pre-check in runPhase (exitCode 127)
- Fix detectTooling to respect package.json#packageManager over lockfile
- Fix globToRegex to not escape brackets (glob character classes work)
- Fix canonicalizePhysical to handle broken symlinks (ELOOP)
- Fix scanForSecrets to skip minified lines (>10k chars)
- Increase agentId hash from 8 to 12 chars (collision resistance)
- Fix materializeAgent to find git root before writing .opencode/agents

### Changed
- Add isolate: true to vitest.config.ts
- Add plugin dependencies to skills-lock.json
- Document residual risks in SECURITY.md

## [3.3.1] — 2026-11-18

**Publicación del saneamiento total: contenido del repo listo para promoción.**

- README reescrito: mucho más corto, en castellano claro; mantiene el formato con 1 comando, GIF demo, badges (npm/CI/stars/provenance) y sección «Encontraste un error o querés colaborar» con los templates nuevos
- `docs/index.html` (landing en Pages) + `docs/PROMOCION.md` (canales y textos de difusión listos) + `docs/LANZAMIENTO.md` (calendario Show HN / Product Hunt / X / Reddit) + `docs/GOOD-FIRST-ISSUES.md`
- `docs/.nojekyll` — GitHub Pages vuelve a buildear (Jekyll fallaba con la codificación)
- Exclusión mínima del tarball (assets de marketing) — `tests/packaging.test.ts` verde de nuevo
- `DESIGN.md` reparado (UTF-8 doblemente codificado) y `.gitleaks.toml` con allowlist quirúrgico para los 2 fixtures iniciales falsos de Stripe
- Sin cambios de código funcional; suite 574/574


## [3.3.0] — 2026-11-15

**`/oficina --maxagents N` + sistema oficial de reportes/recomendaciones.**

### Comando `/oficina`: flags `--maxagents` / `--lite` / `--full` (presupuesto de créditos bien claro)

- **Nuevo flag `--maxagents N`** (también `--maxagentes N`): fija el tope de agentes simultáneos para la corrida (1-14). Lo persiste `oficina_plan` en `state.maxAgents` y **el dispatch clampa contra él** — `oficina_dispatch` usa `min(pedido, límites, tope persistido)`, así que nadie despacha más de lo que el usuario ordenó, aunque el modelo lo intente.
- **Sin flag = tope conservador fijo de 3** (`CONSERVATIVE_MAX_AGENTS`): una corrida sin presupuesto explícito nunca arma una oficina grande. `oficina_plan` registra la decisión en state (`maxagents N: default conservador (sin flag)`) y emite un `NOTICE` en el bus (`maxagents-default`).
- **El modelo que planifica puede elegir menos, nunca más**: la recomendación es analizar el objetivo y pasar el número más bajo razonable (≤ 3) cuando no hay flag; si hay flag, pasa ese número exacto y el usuario manda.
- Gaps cerrados: antes el tope venía de un `default(10)` invisible; ahora el tope por defecto sirve, y el cap real es del state, no del parámetro.
- **Tests**: `tests/maxAgents.test.ts` (+3): default conservador 3 con 6 cards disponibles (cap en plan, en dispatch, spawn ≤ 3), flag 5 (spawn ≤ 5) y flag 1 (spawn ≤ 1) — el tope se respeta aunque el modelo pida más.
- `commands/oficina.md` + `skills/oficina/SKILL.md` documentan los flags, la regla del default conservador y la decisión cantada en el plan inicial. `--maxagents` se come del texto antes de planificar.

### Sistema de reportes y recomendaciones (repo y proyecto)

- **`.github/ISSUE_TEMPLATE/bug_report.yml`** (formulario completo: versión, entrada, pasos, logs, entorno) y **`recomendacion.yml`** (recomendaciones/ideas/colaboración — no hace falta traer solución).
- **`.github/ISSUE_TEMPLATE/config.yml`**: enlaces de contacto (seguridad, nueva idea, tracking IA, npm) y blank issues abiertos.
- **`.github/PULL_REQUEST_TEMPLATE.md`**: checklist mínima (typecheck/test/docs:check/tests de regresión/sin secretos/SKILL actualizado).
- **`CONTRIBUTING.md`**: nueva sección "Si sos humano" con los tres caminos (bug / recomendación / PR).
- **README**: nueva sección "Encontraste un error o querés colaborar" con links a los templates e issues.
- **SKILL.md**: pie de página "Reportar errores, proponer mejoras o colaborar" — el camino explícito desde dentro de una corrida en OpenCode.

### Compatibilidad

- Sin cambios en tools existentes (el flag se agrega como parámetro opcional); rosters/corridas viejos sin `maxAgents` siguen funcionando (caen al comportamiento previo: args de dispatch, 10).

### Notas

- Suite: 574/574 verde.
- Release con publicación npm (provenance), tag `v3.3.0` y global OpenCode actualizado.


## [3.2.6] — 2026-11-14

**Fix definitivo del arranque en frío: la oficina never cae a fallback nunca más por falta de un delegador.**

### El problema que parecía recurrente

Raíz real: en un root sin agentes, `oficina_dispatch` requiere un agente del roster con `canDelegate`. Roster vacío => toda llamada rechazada => la sesión cae "en fallback" (subagentes genéricos) y demo info reporta "no está desplegado". En cada sesión nueva. Siempre.

### Fix definitivo

- `src/core/bootstrap.ts` (nuevo): `bootstrapIntegratorIfNeeded(office, ctxAgentId)`. Si ningún agente del roster tiene `canDelegate` Y la identidad del host está en `TRUSTED_HOST_AGENTS` (build|general|plan|oficina-*), la oficina **se auto-despliega** un "Integrator (builtin)" builtin con `canDelegate: true` y nombre de sesión (`build` en la práctica de Marcos).
- El wrapper de `buildTools` ejecuta este bootstrap **antes** de cada tool. Idempotente: si ya hay delegator, no-op.
- Identidad preservada: sólo hosts confiables (OpenCode directs) auto-despliegan; sesiones con ids arbitrarios NO (siguen recibiendo rechazo con `Solo agentes con canDelegate`).
- Funciona para ambos entries (v1 y v2) porque ambos pasan por `buildTools`.

### Tests

- `tests/coldStart.test.ts` (+3): auto-despliegue en `oficina_plan`, auto-despliegue en `oficina_dispatch`, trust boundary (no confiable no auto-despliega).
- Suite: 571/571 verde.

### Resuelto para Marcos (el issue de "que no sea exclusivo")

Con 3.2.6, cualquier ventana OpenCode confiable levanta automáticamente su oficina en su propio root: no hace falta desplegar nada. `/oficina` desde cualquier sesión, en cualquier directorio, autogenera el delegator.


## [3.2.5] — 2026-11-14

**Fix: los subagentes heredan el modelo del tap padre.**

### El problema

Marcos: «Cuando eligo Inkling 2 Small y corro `/oficina`, qué modelo se asigna a cada agente de la oficina?» — la respuesta era: **el que OpenCode resuelva para el agente `general` por defecto**, no el elegido en la tap. En su máquina eso resolvió hacia Google AI Studio (sus `GOOGLE_API_KEY`/`GEMINI_API_KEY` en el env) y los 10 agentes murieron en ráfaga por cuota.

### Fix (`src/core/childModel.ts` + `src/v2.ts`)

- Antes de `ctx.session.create({ agent: "general", ... })`, el spawner lee `ctx.session.get({ sessionID })` (modelo del padre) y lo pasa en `create(..., model: { id, providerID, variant? })`.
- `childModelFrom()` valida la forma del modelo (`id` + `providerID` no vacíos, `variant` opcional); si el host no reporta modelo, se conserva el default histórico.
- Fallback defensivo: si `session.get` falla o el modelo es inválido, spawn procede sin modelo (comportamiento v3.2.4).

### Tests

- `tests/childModel.test.ts` — herencia de modelo (id/providerID/variant), sin modelo, modelos malformados → undefined (sin romper spawn).
- Suite: 568/568 verde.

### Notas

- El plugin **no elige** modelos — hace que el tap decida. Si el usuario abre una ventana con Zen y corre `/oficina`, los agentes de la oficina corren con Zen.
- No cambia comportamiento sin un modelo en el padre (GOOGLE_API_KEY sueltos en el env ya no afectarán a sesiones Zen).


## [3.2.4] — 2026-11-14

**Fix multi-ventana: cada ventana OpenCode corre SU oficina** — no una sola oficina para todas las ventanas.

### Problema

El plugin v2 instanciaba UNA `Office` en el plugin-load time, atada al directorio de quien cargó el plugin. Todas las ventanas compartían ese raíz: ninguna otra ventana podía ser "su oficina". Peor: `tools/index.ts` creaba oficinas "alternative" con `new Office({ cwd, limits })` SIN `spawner`/`client` — oficinas zombied readers: `oficina_dispatch` materializaba fichas pero nada arrancaba → 0 sesiones vivas → "la oficina no funciona en mi otra ventana".

### Fix

- **`OfficeFactory`** (`src/core/officeFactory.ts`, nuevo): una `Office` por `path.resolve(cwd)`. `get(dir)` cacheada; propaga `spawner` (+host hooks) a TODAS las oficinas (antes solo la base la tenía).
- **Tools root-aware** (`buildTools` + `officeOf`): resuelve la oficina por `ctx.directory` y cae a `hooks.getOffice` — el entry v2 inyecta la fábrica en las tools.
- **Scope guard / tripwire** (eje `violencia/tripwireFor/scopeOf`): resolve el proyecto root desde `ctx.session.get({sessionID}).location.directory` (con cache) y aplica el scope al `projectRoot` de ESA oficina, no de la base.
- **Dashboard per-root**: `ensureDashboard(sessionDir)` arranca un dashboard por directorio (puertos negociados incrementalmente). No abre browser por root salvo que lo pida el comando de inicio activo.
- **Auto-continuacion y system-prompt hooks** root-aware por sessionID (cada ventana inyecta el prompt de su oficina, no el de la base).

### Tests

- 5 tests nuevos en `tests/officeFactory.test.ts`: cache per-dir, oficinas distintas, estado aislado, `limits` compartido del host, y la integración `oficina_plan(directory=tmpA)` escribe `.oficina/` sólo en `tmpA` (la base queda intacta).
- Suite: **564/564 verde**.


## [3.2.3] — 2026-11-14

**Fix DISP-002 — dispatch reviva owners pre-asignados (plan-time con roster viejo).**

### Problema

`oficina_plan` enruta owner a las cards usando el roster disponible (que arrastra zombies de corridas anteriores — ids que ya no tienen sesión viva). Después, `oficina_dispatch` iteraba cards "sin owner" y las que tenían owner pre-asignado quedaban con `continue` → **0 agentes despachados, 0 sesiones arrancadas**. La sesión del usuario reemplazaba el equipo por subagentes genéricos "a mano", rompiendo la visibilidad de la oficina (mesa/bus/gates).

### Fix

- **`reviveOwner`** (`src/core/dispatch.ts`): para owner pre-asignado presente en el roster, reconstruye la ficha con el scope de la card, calca el briefing, re-materializa `.opencode/agents/oficina-<rol>.md` (mismo id, no duplica), y devuelve el payload de despacho con `reused: true`. La entrada del roster se refresca a `working` + `currentCard`.
- **Pase de revival en `oficina_dispatch`** (`src/tools/index.ts`): tras el despacho normal y los reviewers, toda card `todo|in_progress|rework` con owner que existe en el roster pero **sin sesión enlazada** se arranca vía spawn (idempotente: si hay binding existente no duplica). El output muestra esos agentes con la etiqueta `(reutilizado)` en "Arrancados (con sesión viva)".
- Si el owner pre-asignado falta en el roster, `reviveOwner` no se llama y la card cae al flujo normal.

### Tests

- 2 tests de regresión (`tests/identity-security.test.ts` > `DISP-002`): revive con spawn simulado (spawnCalls asserted ownerId+cardId) + idempotencia (segundo dispatch no spawnea de nuevo) + owner ghost → revive no-op y la card se reasigna por el flujo normal.
- Suite completa: **559/559 verde**.


## [3.2.2] — 2026-11-14

Dashboard **AI-OFFICE v3.3.0** recreado desde la referencia visual + corrección del crash del server por OOM.

### Dashboard v3.3.0

- Rediseño completo de `dashboard/dashboard.html` al look AI-OFFICE v3.3.0: topbar (Run + copiar, Mode violeta, Status pulsante, Started/Duration ticking, Escalate/Stop Run), AGENTS con waveforms animadas, **mesa redonda cenital** (CSS/SVG, cero assets), Message Bus con Live/SSE, GATES agregando el último resultado por fase, **CIRCUIT BREAKER con estado real** derivado de `failureHistory`/`blocked_escalated`, RECENT ACTIVITY desde `state.decisions`, TASK BOARD 5 columnas con chips de rama/paperclip/done-check/chip Typecheck, barra de métricas (progreso %, duración, throughput tasks/h; Tokens honesto `—` porque el host OpenCode no expone conteo).
- **Agentes exactos, cero relleno**: la mesa y el panel muestran exactamente los agentes que la corrida despachó (0 es 0, 3 es 3, 10 es 10). Los tamaños se adaptan con la densidad (`low|mid|high`) según la cantidad.
- **Estados vacíos honestos**: sin corrida — mesa vacía, «Bus en silencio», gates/actividad/board vacíos, métricas 0/0.
- Layout de 4 columnas como la referencia (AGENTS | Mesa | Message Bus | Gates+Activity).
- `POST /api/dashboard-message`: el operador puede enviar mensajes al bus del dashboard (canal `bus/dashboard/`, wx, 500 chars).
- `/api/state` agrega `decisions`, `server.uptimeSec`, `server.rssMB`; `/api/gates` incluye `mtime` para tiempos relativos (2m/3m…).
- `dashboard/scripts/seed-demo.mjs`: fixture sintético rico (RUN-2025-05-18-0017, 5 agentes, 17 cards) para verlo en acción sin corrida real; git-ignored; `npm run dashboard:demo`.
- Interacciones funcionales verificadas con Playwright (0 errores de consola): modal Escalate con payload `oficina_escalate` copiable, modal Stop Run, `+ New Card` copiando card JSON, agrupar por owner, colapsar paneles, filtro solo-activas, copiar Run ID.

### Fix: server no más OOM

- `fs.watch({ recursive: true })` en Windows acumulaba heap (~2GB en ~16 min → FATAL out-of-memory). Reemplazado por watchers **no recursivos** sobre `OFICINA/` (renames atómicos de state/roster/memory), `bus/` y cada canal, con **debounce de 120ms** y limpieza de clientes SSE muertos en cada write.

### Plugin: el dashboard y el usuario

- `skills/oficina/SKILL.md` nueva sección **«1.5 Dashboard: ábrelo y avisá al usuario (OBLIGATORIO)»**: abrir el dashboard al iniciar una corrida, tomar la URL de `<PROJECT_ROOT>/.oficina/dashboard.json` (no asumir 7333), avisar al usuario en el primer mensaje con ubicación + confirmación (`Dashboard en vivo: <url> …`), y nunca pantalla/agente de relleno.
- `commands/oficina.md` Paso 0 reforzado con el mismo formato obligatorio.
- `docs` sync: SKILL.md versión → 3.2.2. `dashboard/README-DASHBOARD.md` reescrito para v3.3.0.
- `.gitignore`: `.oficina-demo/`.

### Verificación

- `npm test` 557/557 · `docs:check` ok · escenarios Playwright empty/three/twelve (0, 3 y 12 agentes) sin errores de consola.


## [3.2.1] — 2026-11-19

Merge verificado del fork `bochaah/AI-OFFICE` → rama `fix/engine-remediation` (commit `7d29ef8`, base `4539f87`) con las 6 fases de remediación de motor. Suite: 557/557 verde (incl. 28 tests nuevos en `phase1.test.ts`/`phase2.test.ts`/`phase4.test.ts`/`phase5.test.ts`).

### Seguridad / Sandbox

- `.opencode/agents/**` agregado a sensitive patterns (protegido de scopes amplios).
- Protección `.oficina/state.json`, roster, leases y memory.md de escrituras fuera de scope (solo artifacts/fichas/board.md/context.md).
- VT-FAT NTFS ADS (`:` después de drive letter) detectado y rechazado.
- Glob matching es case-insensitive en Windows + segmentos de ruta normalizados (trailing dots/spaces eliminados).
- Symlink resolution anclado a physical root (junction path), no solo léxico.
- `safeId` refactor: rechaza IDs reservados Windows (con/prn/aux/nul/com1-9/lpt1-9), colons y trailing dots/spaces; `safeJoin` usa `path.join` en vez de concat con `/`.
- `pathsFromPatch` corregido para `/dev/null` con prefijos `a/`/`b/` constituyendo file-change hunks.
- Tripwire: sigue a symlinks externos, incluye dotfiles-e (`.opencode`).
- Shell parser: detecta PowerShell cmdlets, .NET I/O, `curl -OutFile`, `irm`, `tee`, interpreters extra (`bun`,`deno`, `tsx`, `pwsh`), heredoc, `--eval`, `-File`, `/c`.
- Tests sandbox normalizados a `junction` en Windows (trySymlink helper).
- `spawn` browser abre solo `^https?://localhost:\d+`; error handler registrado.
- Path traversal + stored XSS cerrados en servidor dashboard y kanban export.
- `.cmd` package scripts se abren con `shell: true`; catalog scanner normaliza CRLF (Windows).
- `defaultRunner` usa `npm.cmd` en Windows para evitar ENOENT.

### Concurrencia / Estado

- `withLock` (directorio `mkdir`) usa `meta.json` con pid; staleness real verificada por `process.kill(pid, 0)` (no solo mtime). Lease heartbeat y release ahora dentro de `.locks/<taskId>.lock` (en vez de write-then-check).
- `LeaseStore.forceRelease` agregado para recovery (borrado forzado bajo el lock, sin importar propietario).
- `EvidenceStore.add` bajo `withLock` (evidencia no pierde actualizaciones).
- `EvidenceStore.file` usa `safeId` (path traversal bloqueado).
- `Office.savePlan`, `deploy`, `halt`, `resume`, `closeCard`, `claimCard`, `claimNext`, `submitWork`, `submitReview`, `assignReviewers`, `routeHelpRequest`, `spawnAgent` cableados a `withRunLock` con mutaciones atómicas, en vs runLock universal.
- `selectNextCard` respeta owner único: cards en progreso/rework solo van al agente que las posee; cards `todo` se enrutan por preferencia de owner (propiedad→id) para evitar starvation.
- `decideRetry` invoca al límite de rechazos → card pasa a `escalated` (sin auto-aprobación).
- Cáda card en `review` pasa a `rework` si falla el gate o faltan evidencias al cerrar.
- `isRunComplete` → transición a `delivered` al cerrar la última card.
- `Object.assign(state, freshState)` sobre la llamada exterior (el llamador mantiene coherencia sin re-cargar).
- `spawnAgent` devuelve `{ id }` → `v2.spawner` retorna `child.id` → v2.ts registra `bindSession(childSessionId, agentId, cardId)`; subagentes heredan scope de verdad.
- `validateAgentIdentity` permite `general`/`build`/`plan`-`oficina-`*: los hosts OpenCode v2 sólo exponen este tipo de identidad; identidad real se verifica por binding de sesión (child → agentId).

### Protocolo / Dispatch

- `routeHelpRequest` rutea a peers declarados (`peers` en ficha) en vez de broadcast; `helpedPeers`/`peers` propagados desde ficha → roster; `fichaFromEntry` restaura `peers`.
- `oficina_bus` `action=help` usa `requestHelp` con targets calculados en vez de broadcast silencioso.
- `claimCard` acepta card existente por `sessionID` para trazabilidad; peer binding respetado.
- `parser`.

### Tests / Packaging

- 28 tests nuevos en `phase1.test.ts`/`phase2.test.ts`/`phase4.test.ts`/`phase5.test.ts` (~1.200 líneas) sobre: Zod default en v2, scope binding estricto, concurrent lease acquire, escalate-on-3-rejects, roster reset ante runId distinto, dashboard server hardening.
- `migration.test.ts` continúa pasando; `sandbox-83.test.ts` Windows rueda sobre junctions ahora.
- Fase de verificación completa pasa en Windows: typecheck, build, `npm test` 557/557, `bench:selection` PASS.
- Empaqueta 240 archivos / ~2,2 MB; `packaging.test.ts` en verde.
# Changelog

## [3.2.0] — 2026-11-13

Blueprint Maestro y Directiva de Operación. Evolución arquitectónica del motor, cerrada y publicada.

### Nuevo

- **Modo Célula (`/oficina lite`)**: 1 Ejecutor + 1 Revisor Cruzado, invariante `owner ≠ reviewer`; auto-triage determinístico que degrada desde `/oficina` para objetivos chicos y aislados (1 card, ≤140 chars, ≤3 criterios, sin palabras transversales). `state.mode: "full" | "lite"`.
- **Circuit Breaker** (`BLOCKED_ESCALATED`): fingerprint del error normalizado; 3 fallos idénticos consecutivos ó 5 intentos totales bloquean la card (lease liberado atómicamente, `blocked.md` con la causa raíz); el resto del DAG sigue sin bloquearse.
- **Matching ≥ 0.70** (`DEFAULT_LIMITS.minCatalogCoverage`). Los agentes fabricados persisten con `generated_by: factory`, `created_for_task`, `stack_tags` en `.opencode/agents/` y en el catálogo vivo.
- **Traits de dominio**: directorio `traits/` (typescript-strict, vitest-testing, windows-powershell, postgres-migrations, markdown-docs, react-hooks). El dispatch detecta el stack del repo (deps/tsconfig/OS) e inyecta solo los traits relevantes bajo `## Active Environment & Stack Traits`.
- **Memoria episódica**: `.oficina/memory.md` (rotación FIFO, tope 150 líneas) que registra fallos de gate, fingerprints de circuitos disparados y cierres de card; se inyecta en el dispatch y se sirve en `/api/memory`.
- **Escrituras atómicas NTFS/POSIX**: `writeAtomic` con tmp único `<target>.<pid>.<rand>.tmp` + rename con reintentos ante EPERM/EBUSY; `allocateSeq` y leases usan locks wx con TTL (breaker de locks vencidos).
- **Dashboard v3.2.0**: estética Linear/Grafana oscura (sin CDNs), Kanban Queued/In Progress/In Review/Done/Blocked con estado del Circuit Breaker, Live Gates detalados por card, bus inspector filtrable, roster con heartbeat stale, visor de memory.md, SSE con cursor + `Last-Event-ID`, loopback únicamente (independiente de 3.1.5).
- Pruebas HTTP de integración del servidor del dashboard (state/memory/artifacts/gates/events) + tests de Circuit Breaker, lite mode, traits, memory, wx-lock. 513 tests pasan.

### Cambios rotos / guía de migración

- `CardState` gana `blocked_escalated`; transiciones válidas actualizadas; estados de v3.1.x cargan sin pérdida (schema aditivo, `version: 2`).
- `minCatalogCoverage` 0.6 → 0.7: corridas que dependían de un match borderline ahora caerán al factory (documentado; el umbral es deliberado).
- `LeaseStore` gana `remove()` — adquisición/liberación usan locks `wx` (en vez de mkdir) en seq y leases.
- `commands/oficina.md` documenta `/oficina lite` y `--full`.
