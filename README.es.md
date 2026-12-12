<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner.svg">
  <img src="docs/assets/banner.svg" width="880" alt="AI-OFFICE — un equipo de agentes de IA que no dice 'terminé' hasta que los tests pasan" />
</picture>

<br>

# AI-OFFICE

### Tu agente de IA dice "terminé". AI-OFFICE hace que lo demuestre.

> Un orquestador multi-agente donde **ninguna tarea se cierra hasta que build, tests y security gates realmente pasan** — con evidencia guardada en disco.

[![npm](https://img.shields.io/npm/v/ai-office-cli?color=cb3837&label=npm&style=for-the-badge&logo=npm&logoColor=white)](https://www.npmjs.com/package/ai-office-cli)
[![CI](https://img.shields.io/github/actions/workflow/status/marcos2710/AI-OFFICE-audit/ci.yml?style=for-the-badge&logo=github&label=CI)](https://github.com/marcos2710/AI-OFFICE-audit/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-2ea44f?style=for-the-badge&logo=opensourceinitiative&logoColor=white)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org)

<!-- BEGIN GENERATED: facts -->
| | |
|---|---|
| **Paquete** | `ai-office` v5.0.5 |
| **Tools** | 18 |
| **Hooks** | 7 |
| **API de plugin** | `@opencode/plugin@2.3.2` |
| **Node** | >=22 |
| **Catálogo** | 258 agentes resolubles en 18 divisiones |
| **Divisiones** | academic, design, engineering, finance, game-development, gis, healthcare, marketing, paid-media, product, project-management, research, sales, spatial-computing, specialized, strategy, support, testing |
<!-- Catalog source: agency-agents @ 4e3ac3c -->
<!-- END GENERATED: facts -->

<br>

[Inicio Rápido](#inicio-rápido) · [Cómo funciona](#cómo-funciona) · [Compatibilidad](#agentes-soportados) · [¿Por qué AI-OFFICE?](#por-qué-no-solo-un-agente) · [Roadmap](#roadmap)

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/demo.gif">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/demo.gif">
  <img src="docs/assets/demo.gif" width="880" alt="El agente dice 'terminé' → gate de test falla → el equipo lo arregla → gate pasa" />
</picture>

<sub>↑ El agente dice "terminé" → gate de test falla → el equipo lo arregla → gate pasa → evidencia guardada</sub>

</div>

<br>

---

<br>

## Inicio Rápido

```bash
npx ai-office-cli install        # detecta tu agente e instala AI-OFFICE
```

O instálalo globalmente y ejecuta el binario `ai-office` directamente:

```bash
npm install -g ai-office-cli
ai-office install
```

Luego, dentro de tu agente:

```
ai-office run "agregar validación de entrada al formulario de registro"
```

**Ninguna tarea se pone en verde hasta que sus gates pasan**, y cada criterio de aceptación deja evidencia bajo `.oficina/artifacts/`.

---

## Agentes soportados

Los hosts nativos orquestan el propio CLI/plugin del host — AI-OFFICE nunca llama a una API de modelo por sí mismo.

| Agente | Estado | Cómo se conecta |
|:---|:---:|:---|
| **OpenCode** | ✅ **Stable** | Plugin nativo |
| **Claude Code** | 🟡 **Beta** | `.claude-plugin/plugin.json` + skills, agents, commands, hooks (CLI `claude`) |
| **Codex** | 🟡 **Beta** | `.codex-plugin/plugin.json` + skills, hooks (CLI `codex`) |
| **Antigravity** | 🟡 **Beta** | `plugin.json` + skills, rules, agents, hooks (CLI `agy`) |
| **Cualquier agente** | ✅ | Skill `proof-of-done` (solo instrucciones) |

> **Retirados:** Cursor, Grok (xAI) y Gemini CLI ya no están listados como soportados. No tienen superficie headless nativa real (Cursor es solo config; Grok y Gemini solo exponen una API de modelo, que AI-OFFICE deliberadamente no llama). Usa el skill `proof-of-done` con ellos en su lugar.

<details>
<summary><b>OpenCode</b> — plugin nativo, cero config</summary>

```bash
npx ai-office-cli install --platform opencode
```

Reinicia OpenCode y ejecuta `/office <task>`.
</details>

<details>
<summary><b>Claude Code</b> — plugin nativo</summary>

```bash
npx ai-office-cli install --platform claude-code
```

Ejecuta `ai-office run "<task>"` en cualquier sesión.
</details>

<details>
<summary><b>Codex</b> — plugin nativo y CLI runner</summary>

```bash
npx ai-office-cli install --platform codex
```

Luego pide a Codex que use el skill `ai-office`, o ejecuta `ai-office run "agregar validación de entrada"`.
</details>

<details>
<summary><b>Antigravity</b> — plugin nativo (nuevo)</summary>

```bash
npx ai-office-cli install --platform antigravity
```

</details>

<details>
<summary><b>Solo el skill</b> — cualquier agente, sin motor de gates</summary>

```bash
npx skills add SOCRAMbt/ai-office --skill proof-of-done
```

Ligero: solo reglas, sin motor de gates.
</details>

---

## Cómo funciona

```mermaid
flowchart LR
    A["/office <task>"] --> B["Commander planifica cards"]
    B --> C["Especialistas implementan"]
    C --> D["Revisor verifica criterios"]
    D --> E{"Gates: build · tests · secrets"}
    E -- "fail" --> C
    E -- "pass" --> F["Done + evidence en .oficina/"]
```

## ¿Por qué AI-OFFICE?

| Problema | Solución AI-OFFICE |
|----------|-------------------|
| Los agentes dicen "terminé" pero los tests fallan | Gates: build, typecheck, lint, test, security, diff — **todos deben pasar** |
| No hay evidencia de lo que se hizo | Cada card guarda artefactos: `handoff.md`, `evidence.md`, `review.md`, `gates.md` |
| Los agentes se pisan entre sí | Leases + tripwire: locks exclusivos + detección post-comando |
| No hay memoria compartida | Bus + state + cards + roster persisten en `.oficina/` |
| "Terminé" alucinado | `evidence-required-before-done` invariante: fail-closed |

## Roadmap

- [ ] Verificación en host real para Claude Code, Codex, Antigravity
- [ ] Auto-documentación del contrato HostAdapter
- [ ] Más roles especializados built-in

---

## Qué NO es AI-OFFICE

- ❌ No es un framework de LLMs — no llama APIs de modelos
- ❌ No es una librería de prompts — es un motor de orquestación
- ❌ No es una interfaz de chat — funciona dentro de tu host (OpenCode, Claude Code, etc.)

## Privacidad

AI-OFFICE no opera su propio backend ni envía tu código a un servicio AI-OFFICE. El agente de tu host puede enviar prompts, código y contexto a su proveedor de modelos, según el host y el proveedor.

## Enlaces

- [CHANGELOG](CHANGELOG.md)
- [Documentación](docs/)
- [Política de Seguridad](SECURITY.md)
- [Contribuir](CONTRIBUTING.md)

---

<div align="center">
<sub>AI-OFFICE — Orquestación multi-agente universal para OpenCode, Claude Code, Codex y Google Antigravity.</sub>
</div>