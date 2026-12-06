<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner-light.svg">
  <img src="docs/assets/banner.svg" width="880" alt="AI-OFFICE — un equipo de agentes de IA que no puede decir 'listo' hasta que los tests pasen" />
</picture>

<br>

# AI-OFFICE

### Tu agente de IA dice "listo". AI-OFFICE lo obliga a demostrarlo.

> Un orquestador multi-agente donde **ninguna tarea se cierra hasta que build, tests y gates de seguridad pasen de verdad** — con evidencia guardada en disco.

[![npm](https://img.shields.io/npm/v/ai-office-cli?color=cb3837&label=npm&style=for-the-badge&logo=npm&logoColor=white)](https://www.npmjs.com/package/ai-office-cli)
[![CI](https://img.shields.io/github/actions/workflow/status/SOCRAMbt/ai-office/ci.yml?style=for-the-badge&logo=github&label=CI)](https://github.com/SOCRAMbt/ai-office/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-2ea44f?style=for-the-badge&logo=opensourceinitiative&logoColor=white)](LICENSE)
[![Stars](https://img.shields.io/github/stars/SOCRAMbt/ai-office?style=for-the-badge&color=ffd33d&logo=github)](https://github.com/SOCRAMbt/ai-office/stargazers)
[![Node](https://img.shields.io/badge/node-%3E%3D22-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org)

<!-- BEGIN GENERATED: facts -->
| | |
|---|---|
| **Paquete** | `ai-office` v5.0.3 |
| **Tools** | 18 |
| **Hooks** | 7 |
| **API de plugin** | `@opencode/plugin@1.19.6` |
| **Node** | >=22 |
| **Catálogo** | 258 agentes resolubles en 18 divisiones |
| **Divisiones** | academic, design, engineering, finance, game-development, gis, healthcare, marketing, paid-media, product, project-management, research, sales, spatial-computing, specialized, strategy, support, testing |
<!-- Catalog source: agency-agents @ 4e3ac3c -->
<!-- END GENERATED: facts -->

<br>

[Inicio rápido](#inicio-rápido) · [Cómo funciona](#cómo-funciona) · [Compatibilidad](#agentes-compatibles) · [¿Por qué AI-OFFICE?](#por-qué-no-un-solo-agente) · [Hoja de ruta](#hoja-de-ruta)

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/demo-dark.gif">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/demo-light.gif">
  <img src="docs/assets/demo.gif" width="880" alt="El agente dice listo → el gate de tests falla → el equipo lo arregla → el gate pasa" />
</picture>

<sub>↑ El agente dice "listo" → el gate de tests falla → el equipo lo arregla → el gate pasa → evidencia guardada</sub>

</div>

<br>

---

<br>

## Inicio rápido

```bash
npx ai-office-cli install        # detecta tu agente e instala AI-OFFICE
```

O instalalo globalmente y ejecutá el binario `ai-office` directo:

```bash
npm install -g ai-office-cli
ai-office install
```

Después, dentro de tu agente:

```
/office agregar validación de entrada al formulario de registro
```

**Ninguna tarea se pone verde hasta que sus gates pasen**, y cada criterio de aceptación deja evidencia en `.oficina/artifacts/`.

---

## Agentes compatibles

Los hosts nativos orquestan el CLI/plugin del propio host — AI-OFFICE nunca llama a una API de modelo por su cuenta.

| Agente | Estado | Cómo se integra |
|:---|:---:|:---|
| **OpenCode** | ✅ Estable | Plugin nativo |
| **Claude Code** | ✅ Nativo | `.claude-plugin/plugin.json` + skills, agents, commands, hooks (CLI `claude`) |
| **Codex** | ✅ Nativo | `.codex-plugin/plugin.json` + skills, hooks (CLI `codex`) |
| **Antigravity** | ✅ Nativo (nuevo) | `plugin.json` + skills, rules, agents, hooks (CLI `agy`) |
| **Cualquier agente** | ✅ | Skill `proof-of-done` (solo instrucciones) |

> **Retirados:** Cursor, Grok (xAI) y Gemini CLI ya no figuran como soportados. No tienen una superficie nativa headless real (Cursor es solo config; Grok y Gemini exponen solo una API de modelo, que AI-OFFICE deliberadamente no llama). Usá la skill `proof-of-done` con ellos.

<details>
<summary><b>OpenCode</b> — plugin nativo, cero config</summary>

```bash
npx ai-office-cli install --platform opencode
```
Reiniciá OpenCode y ejecutá `/office <tarea>`.
</details>

<details>
<summary><b>Claude Code</b> — plugin nativo</summary>

```bash
npx ai-office-cli install --platform claude-code
```
Ejecutá `/office <tarea>` en cualquier sesión.
</details>

<details>
<summary><b>Codex</b> — plugin nativo y runner CLI</summary>

```bash
npx ai-office-cli install --platform codex
```
Después pedile a Codex que use la skill `oficina`, o ejecutá `ai-office run "agregar validación de entrada"`.
</details>

<details>
<summary><b>Antigravity</b> — plugin nativo (nuevo)</summary>

```bash
npx ai-office-cli install --platform antigravity
```
</details>

<details>
<summary><b>Solo la skill</b> — cualquier agente, sin motor de gates</summary>

```bash
npx skills add SOCRAMbt/ai-office --skill proof-of-done
```
Liviano: solo reglas, sin motor de gates.
</details>

---

## Cómo funciona

```mermaid
flowchart LR
    A["/office <tarea>"] --> B["Commander planea cards"]
    B --> C["Especialistas implementan"]
    C --> D["Reviewer verifica criterios"]
    D --> E{"Gates: build · tests · secretos"}
    E -- "falla" --> C
    E -- "pasa" --> F["Listo + evidencia en .oficina/"]

    style A fill:#4f46e5,stroke:#4f46e5,color:#fff
    style F fill:#16a34a,stroke:#16a34a,color:#fff
    style E fill:#d97706,stroke:#d97706,color:#fff
```

| Rol | Qué hace |
|:---|:---|
| **Commander** | Divide el objetivo en cards pequeñas y elige especialistas de un catálogo de 258 roles |
| **Especialistas** | Implementan dentro de un scope estricto — una card, un agente, un artefacto |
| **Reviewer** | Un agente *distinto* verifica cada card contra sus criterios de aceptación |
| **Gates** | Comandos reales (`npm test`, `tsc`, escaneo de secretos) — código de salida 0 o la card vuelve |
| **Evidencia** | Cada criterio obtiene prueba guardada en `.oficina/artifacts/` |

---

## ¿Por qué no un solo agente?

| | Un solo agente | AI-OFFICE |
|:---|:---|:---|
| Dice "listo" cuando los tests fallan | Frecuente | **Bloqueado por los gates** |
| Revisión independiente | No | **Obligatoria** |
| Rastro de auditoría | Historial del chat | **Archivos de evidencia por criterio** |
| Enforce de scope | Sistema de honor | **El guard rechaza escrituras fuera de scope** |
| Costo en tokens | 1× | ~2–3× (seamos honestos) |

---

## Qué obtenés

| Funcionalidad | Descripción |
|:---|:---|
| 🎯 **Commander** | Descompone objetivos en cards verificables con criterios de aceptación |
| 🔍 **Revisión independiente** | Reviewer ≠ implementador — enforced por el motor |
| ⚡ **Quality gates** | Build, typecheck, lint, tests, secretos, diff — códigos de salida reales |
| 📋 **Grafo de evidencia** | Cada criterio necesita prueba antes de que una card pueda cerrarse |
| 🛡️ **Guard de scope** | Los agentes no pueden escribir fuera de sus archivos autorizados |
| 💬 **Bus de mensajes** | Los agentes piden ayuda, declinan y coordinan en disco |
| 🔄 **Recuperación** | Reanudar después de un crash — estado persistido en `.oficina/` |
| 🧪 **Skill proof-of-done** | Versión liviana para cualquier agente, sin motor de gates |

---

## Comandos

| Comando | Qué hace |
|:---|:---|
| `/office <tarea>` | Corrida completa con equipo |
| `/office lite <tarea>` | Un implementador + un reviewer |
| `/office --max-parallel-agents 2 <tarea>` | Limita el equipo a 2 workers activos (el coordinador no cuenta para el tope) |
| `ai-office run "<tarea>"` | Ejecuta una tarea desde el CLI sin el slash command |
| `ai-office report` | Reporte compartible de la última corrida |

El tope de workers activos es **2** por defecto cuando no se pasa `--max-parallel-agents` (`--maxagents N` es un alias deprecado del mismo campo). El coordinador siempre queda excluido del conteo: `--max-parallel-agents 2` significa dos workers más vos.

---

## Preguntas frecuentes

<details>
<summary><b>¿Funciona offline / con modelos locales?</b></summary>

Sí. AI-OFFICE es agnóstico al modelo: orquesta el agente que le apuntes. Los modelos locales funcionan siempre que el agente soporte tool calls.
</details>

<details>
<summary><b>¿Cuánto más cuesta en tokens?</b></summary>

Aproximadamente 2–3× una corrida de un solo agente, por el pase del reviewer y los reintentos de gates. El modo `/office lite` se acerca a 1.5×.
</details>

<details>
<summary><b>¿Se envía mi código a algún lado?</b></summary>

No. Todo corre localmente. Las únicas llamadas de red son las que tu agente ya hace a su proveedor de LLM.
</details>

<details>
<summary><b>¿Qué lenguajes y frameworks soporta?</b></summary>

Cualquiera. AI-OFFICE no se mete con tu stack: ejecuta tus comandos de build y test y verifica los códigos de salida.
</details>

<details>
<summary><b>¿Puedo usarlo sin instalar nada?</b></summary>

Sí. La skill `proof-of-done` es un conjunto de reglas que podés soltar en el contexto de cualquier agente. Sin motor de gates — solo la disciplina.
</details>

---

## Hoja de ruta

- [x] Motor core: máquina de estados, cards, gates, bus, leases, recuperación
- [x] Plugin nativo de OpenCode (estable)
- [x] Hosts nativos: Claude Code, Codex, Antigravity
- [x] CLI unificada con auto-detección
- [x] Grafo de evidencia por criterio de aceptación
- [x] Tracking de costo y enforce de presupuesto
- [ ] Servidor MCP (`@ai-office/mcp`) — una sola implementación para todos los agentes
- [ ] Suite de benchmarks con resultados reales (no simulados)

---

## Contribuir

Bugs e ideas → [issues](https://github.com/SOCRAMbt/ai-office/issues) · Setup de desarrollo → [DEVELOPING.md](DEVELOPING.md)

Good first issues → [label](https://github.com/SOCRAMbt/ai-office/labels/good%20first%20issue)

---

<div align="center">
<sub>MIT · Hecho en Buenos Aires · <a href="docs/ARCHITECTURE.md">Arquitectura</a> · <a href="SECURITY.md">Seguridad</a> · <a href="docs/GARANTIAS.md">Garantías</a></sub>
</div>