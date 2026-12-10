# Compatibilidad v5.x

Qué versiones de cada host soporta AI-OFFICE, y **qué se verificó de cada una**.

La regla de este proyecto: lo que no está probado, no está soportado. Un número de versión escrito a mano sin prueba de por medio es una promesa que nadie verificó.

---

## Arquitectura: Host Adapter Pattern

AI-OFFICE v5.x usa **Host Adapter Pattern**:

- **Core** (`ai-office-core`): 100% platform-agnostic, define `HostAdapter` interface (12 métodos)
- **Adapters** (uno por host): implementan `HostAdapter` usando la API nativa de cada host
- **CLI** (`ai-office-cli`): instalador/unificador multiplataforma

```
packages/
├── ai-office-core/              # Core engine (ZERO platform deps)
├── ai-office-host-opencode/     # OpenCode v2 plugin (@opencode/plugin v2)
├── ai-office-host-claudecode/   # Claude Code native plugin (.claude-plugin)
├── ai-office-host-codex/        # Codex CLI plugin (.codex-plugin + skills + hooks)
├── ai-office-host-antigravity/  # Antigravity plugin (plugin.json + skills + rules + agents + hooks)
└── ai-office-cli/               # Unified CLI (Commander.js)
```

---

## OpenCode v2

### Versión probada
| Componente | Versión | Verificación |
|---|---|---|
| `@opencode/plugin` | `^2.3.2` | Compilación `strict` + types reales; hook inexistente = no compila |
| OpenCode CLI | `>=2.1` | Plugin carga, registra 18 tools, responde en servicio real |
| Node.js | `>=22` | CI matriz `[22, 24]` en `ubuntu-latest`, `windows-latest`, `macos-latest` |

### Hooks v2 usados

| Hook | Propósito | Fallback si no soportado |
|---|---|---|
| `ctx.tool.transform` | Registra 18 tools | **Sin tools, la oficina no existe** |
| `ctx.tool.hook("execute.before")` | Guard de scope + tripwire | Scope = instrucción sin enforcement |
| `ctx.tool.hook("execute.after")` | Tripwire: detecta escrituras | No hay detección |
| `ctx.permission.hook("evaluate")` | Segunda capa: `deny` real | Solo guard propio |
| `ctx.session.hook("context")` | Estado viaja con cada llamada | Agente repregunta |
| `ctx.session.hook("compaction")` | Estado sobrevive compactación | Compactación pierde contexto |
| `ctx.event.subscribe` | Auto-continuación + costo | Sin auto-continuación ni costo |

### Entry point

El plugin se instala en `~/.config/opencode/plugins/oficina.js` (ESM) que resuelve el paquete `ai-office-host-opencode` en runtime (Bun no resuelve bare specifiers desde `~/.config/opencode/plugins/`).

---

## Claude Code

### Versión probada
| Componente | Verificación |
|---|---|
| Plugin format | `.claude-plugin/plugin.json` + skills + hooks + agents + commands |
| Hooks | `PreToolUse` (scope-check), `Stop` (next/auto-coordinate) |
| Capabilities | tools, skills, agents, commands, hooks, MCP |

### Hooks usados

| Hook | Propósito |
|---|---|
| `PreToolUse` (matcher: Edit|Write|Bash) | `scope-check` — bloquea escrituras fuera de scope (exit 2) |
| `Stop` | `next` — auto-coordinación, bloquea salida si hay trabajo pendiente (exit 2) |

---

## Codex CLI

### Versión probada
| Componente | Verificación |
|---|---|
| Plugin format | `.codex-plugin/plugin.json` + `skills/` + `hooks/` |
| Marketplace | `~/.agents/plugins/marketplace.json` (local plugin entry) |
| Skills | `ai-office` skill registrado via `hooks.json` + `session_start.mjs` |

### Hooks usados

| Hook | Propósito |
|---|---|
| `SessionStart` | `session_start.mjs` — inyecta contexto AI-OFFICE en la sesión |

---

## Antigravity

### Versión probada
| Componente | Verificación |
|---|---|
| Plugin format | `plugin.json` + `skills/` + `rules/` + `agents/` + `hooks.json` + `scripts/` |
| Install location | `<workspace>/.agents/plugins/ai-office/` (workspace) o `~/.gemini/config/plugins/ai-office/` (global) |
| Validation | `agy plugin validate --strict` (pendiente validación real) |

---

## Matriz de CI

```yaml
os:   [ubuntu-latest, windows-latest, macos-latest]
node: [22, 24]
```

En cada combinación: `typecheck`, `test`, `build`, `pack --dry-run`.
Smoke tests por host: `opencode`, `claude-code`, `codex`, `antigravity`.

---

## Requisitos del usuario

| Requisito | Por qué |
|---|---|
| Node.js `>=22` | `fs.promises`, `structuredClone`, ESM estable |
| Repo `agency-agents` (opcional) | Catálogo curado de 258 agentes; sin él usa factory genérica |
| npm CLI `>=11` (opcional) | Solo para `npm stage publish`; la oficina publica directo |

---

## Cómo se mantiene esta tabla

- Versiones salen de `package.json` real
- Verificadas en CI (matriz completa + smoke tests)
- `npm run docs:check` falla si la doc se desincroniza del código
- `npm run docs:sync` regenera bloques de hechos en `README.md` y `docs/QUE-ES.md`