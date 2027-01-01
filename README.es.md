<div align="center">

<img src="docs/assets/banner.es.svg" width="100%" alt="AI-OFFICE: terminado significa que los tests pasan">

[![CI](https://img.shields.io/github/actions/workflow/status/SOCRAMbt/AI-OFFICE/ci.yml?style=for-the-badge&label=CI)](https://github.com/SOCRAMbt/AI-OFFICE/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/ai-office-cli?style=for-the-badge&color=cb3837)](https://www.npmjs.com/package/ai-office-cli)
[![Stars](https://img.shields.io/github/stars/SOCRAMbt/AI-OFFICE?style=for-the-badge&color=ffd23f)](https://github.com/SOCRAMbt/AI-OFFICE/stargazers)
[![License: MIT](https://img.shields.io/badge/license-MIT-2ea44f?style=for-the-badge)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22-339933?style=for-the-badge)](https://nodejs.org)

### Que tu agente de código demuestre que terminó. Un proyecto, cuatro hosts.

**[Claude Code](#claude-code) · [OpenCode](#opencode) · [Codex](#codex) · [Antigravity](#antigravity)** · [English](README.md)

</div>

## Empieza en 30 segundos (Claude Code)

```bash
claude plugin marketplace add SOCRAMbt/AI-OFFICE
claude plugin install ai-office@ai-office
```

Abre una sesión nueva y escribe `/ai-office:run arregla el test que falla`.

<p align="center"><img src="docs/assets/demo.gif" width="900" alt="Una sesión real: el gate falla, Claude arregla el bug, el gate pasa"><br><sub>Una sesión real de Claude Code, reproducida y resumida.</sub></p>

<p align="center"><a href="https://github.com/SOCRAMbt/AI-OFFICE"><img src="docs/assets/star.es.svg" width="900" alt="Dale una estrella a AI-OFFICE en GitHub"></a><br><sub>Un clic en **Star** (arriba a la derecha) ayuda a que otros la encuentren.</sub></p>

<p align="center">🤥 ¿Un agente te mintió alguna vez? [Colgá la mentira en el Muro](https://github.com/SOCRAMbt/AI-OFFICE/issues/63).</p>

<p align="center"><img src="docs/assets/staff.svg" width="900" alt="El equipo: un escritorio por colaborador y uno libre"><br><sub>Si te unimos un PR, tenés escritorio acá. <a href="https://github.com/SOCRAMbt/AI-OFFICE/issues/62">Elegí una tarea</a>.</sub></p>

> **Estado:** la oficina en Claude Code se probó de punta a punta con modelos reales (2.1.358): dos agentes, dos cards, review independiente y gate. En OpenCode (2.6.7) una card se cerró de punta a punta con sus tests en verde (código en `main`, todavía sin publicar en npm). Codex y Antigravity tienen la misma oficina, probada solo contra un host simulado.

<div align="center">

<img src="docs/assets/office.es.svg" width="100%" alt="Dos agentes trabajan en dos escritorios; el tercero no pasa hasta que se libera uno">

<br>

<img src="docs/assets/receipt.es.svg" width="100%" alt="Un recibo que imprime el resultado del gate">

</div>

## Pedirlo no es imponerlo

| | Una regla en el prompt | AI-OFFICE en Claude Code |
|:---|:---|:---|
| "No termines con tests rotos" | El modelo puede olvidarla | Un hook ejecuta el test y bloquea el cierre |
| "Usa máximo 2 agentes" | Es una sugerencia | El tercero se deniega |
| "Muéstrame que funciona" | Un párrafo que dice que sí | `gate.log` con código de salida |
| "No salgas de tus archivos" | Un pedido | La escritura fuera de la card se rechaza |
| "Que alguien lo revise" | El autor dice que se ve bien | Solo un reviewer aparte puede registrar el veredicto |
| Cuando no se logra | Puede decir "listo" igual | La corrida dice **NOT VERIFIED** |

## Elige tu host

<img src="docs/assets/hosts.es.svg" width="100%" alt="Claude Code, OpenCode, Codex, Antigravity">

| Capacidad | Claude Code | OpenCode | Codex | Antigravity |
|:---|:---:|:---:|:---:|:---:|
| Se niega a dar por hecho lo no verificado | ✅ al terminar | ✅ al cerrar la card | 🧪 | 🧪 |
| Limita agentes en paralelo | ✅ | ✅ | 🧪 | 🧪 |
| Cards, roles y bus de mensajes | ✅ | ✅ | 🧪 | 🧪 |
| Evidencia guardada en disco | ✅ | ✅ | 🧪 | 🧪 |
| Verificado en una sesión real | ✅ | ➖ carga y lanza subagente | ❌ | ❌ |
| Última corrida real | 2026-12-30 | 2026-12-31 | — | — |
| Versión del plugin en esa corrida | 5.6.1 | `main`, sin publicar | — | — |

✅ se cumple por código · 🧪 construido y con tests, falta probarlo en el host real · ➖ parcial · ❌ todavía no

---

## Claude Code

**Instalación**

```bash
claude plugin marketplace add SOCRAMbt/AI-OFFICE
claude plugin install ai-office@ai-office
```

**Uso.** Abre una sesión nueva en tu proyecto:

```text
/ai-office:run --maxagents 2 arregla el test que falla en el checkout
```

| Flag | Por defecto | Efecto |
|:---|:---:|:---|
| `--maxagents N` | `2` | Subagentes a la vez. El siguiente se **deniega**. `0` los desactiva. |
| `--maxtotal N` | — | Subagentes en toda la corrida. |
| `--gate "cmd"` | `npm test` | Comando que debe salir con 0 para que Claude pueda terminar. Corta a los 9 minutos. |

Sin `--gate`, tu `package.json` necesita un script `test`; si no, la corrida termina **NOT VERIFIED**. Las flags van **antes** de la tarea. También valen `--maxagents2` y `--maxagents=2`.

```text
/ai-office:run --maxagents 1 --maxtotal 3 --gate "pytest -q" arregla el test que falla en el checkout
```

- Nada se impone hasta que escribes `/ai-office:run`.
- Tras 3 gates fallidos Claude queda libre y la corrida se informa como **NOT VERIFIED**.
- Evidencia: `.oficina/artifacts/cc-<sesión>/gate.log`.
- El gate ejecuta tu comando en tu shell. Úsalo solo en proyectos de confianza.

**La oficina.** `/ai-office:run` divide la tarea en cards, sienta un subagente por card y los lleva hasta done. `/ai-office:mesa` muestra la mesa.

| Lo que imponen los hooks | Cómo |
|:---|:---|
| Identidad | Cada agente se conoce por el `agent_id` de Claude Code, no por lo que dice ser |
| Scope | Un worker solo escribe dentro de su card. Los comandos de shell además se verifican después |
| Bus de mensajes | Los mensajes nuevos se le empujan al destinatario; nadie se va con un pedido sin responder |
| Review | Un subagente reviewer aparte registra el veredicto; ni el autor ni el coordinador pueden |
| Done | Evidencia por criterio, aprobación y gates, en ese orden |

**Desinstalar**: `claude plugin uninstall ai-office@ai-office`

---

## OpenCode

**Instalación**

```bash
npx ai-office-cli install --platform opencode
cd ~/.config/opencode
npm install ai-office-core ai-office-host-opencode @opencode/plugin
```

Esto instala para todos los proyectos. Con `--target <dir>` se instala en `<dir>/.opencode/`; ejecuta `npm install` ahí.

**Uso.** Reinicia OpenCode y pide con tus palabras:

```text
Usa las tools de oficina para planificar y ejecutar: agregar validación al formulario de registro.
Limítalo a 2 agentes en paralelo.
```

| Etapa | Tools |
|:---|:---|
| Planificar y asignar | `oficina_plan` `oficina_dispatch` `oficina_spawn` `oficina_assign` `oficina_next` |
| Coordinar | `oficina_brief` `oficina_ficha` `oficina_bus` `oficina_bus_cleanup` `oficina_escalate` |
| Verificar | `oficina_submit` `oficina_evidence` `oficina_gate` `oficina_review` |
| Observar y frenar | `oficina_status` `oficina_board` `oficina_mesa` `oficina_stop` |

- Una card no se cierra sin un gate en verde, evidencia por cada criterio (`oficina_evidence`) y un review aprobado registrado con un id de revisor distinto del owner: `oficina_submit`, `oficina_review`, `oficina_gate`.
- Si tu script `test` solo hace asserts, haz que imprima un conteo como `1 passed`; si no, el gate no lo cuenta como tests ejecutados.
- Por defecto hay 2 agentes en paralelo (`maxParallelAgents`).
- El estado y la evidencia viven en `.oficina/`.

**Desinstalar**: borra `~/.config/opencode/plugins/oficina.js` y ejecuta `npm uninstall ai-office-core ai-office-host-opencode @opencode/plugin` en `~/.config/opencode`.

---

## Codex

> **Beta.** Pasa los tests del paquete contra un host simulado. Ningún paso se ejecutó en un Codex CLI real.

**Instalación**

```bash
npx ai-office-cli install --platform codex --target ~
codex plugin add ai-office@local-plugins
```

`--target ~` instala para todos los proyectos; sin esa opción el plugin va al repo actual. Si ya tenías un `marketplace.json`, usa su nombre en lugar de `local-plugins`. Después ejecuta `/hooks` en Codex y aprueba los hooks de AI-OFFICE: un hook sin aprobar no se ejecuta.

**Uso.** Pide con tus palabras:

```text
Usa la skill ai-office para planificar y hacer esto en equipo: agregar validación al formulario de registro.
```

El plugin trae las tools `oficina_*`, hooks de identidad, scope de cards, límite de agentes y entrega de mensajes, y agentes worker y reviewer. Los límites están en [el README del paquete](packages/ai-office-host-codex).

**Desinstalar**: borra `~/.codex/plugins/ai-office` y su entrada en `~/.agents/plugins/marketplace.json`.

---

## Antigravity

> **Beta.** Pasa los tests del paquete contra un host simulado. No se ejecutó en una app o CLI de Antigravity reales.

**Instalación**

```bash
# este proyecto
npx ai-office-cli install --platform antigravity

# todos los proyectos
npx ai-office-cli install --platform antigravity --target ~
```

**Uso.** Pide con tus palabras:

```text
Usa la skill ai-office para construir esto en equipo.
```

El plugin trae las tools `oficina_*`, hooks de identidad, scope de cards, tickets de subagentes y entrega de mensajes, y agentes worker y reviewer. Si Node no arranca, los hooks no bloquean nada. Los límites están en [el README del paquete](packages/ai-office-host-antigravity).

**Desinstalar**: borra la carpeta `ai-office` en `.agents/plugins/` o `~/.gemini/config/plugins/`.

---

## Línea de comandos

| Comando | Qué hace |
|:---|:---|
| `ai-office install --platform <nombre> [--target <dir>]` | Instala para un host. `codex` y `antigravity` usan el repo actual por defecto; `opencode` y `claude-code`, tu carpeta personal. `--target ~` es global. |
| `ai-office run "<prompt>"` | Envía un prompt al CLI `claude`, `codex` o `agy`. Sin gates ni límites de agentes. No disponible para OpenCode. |
| `ai-office detect` | Indica el host según las variables de entorno de esta terminal. |
| `ai-office config` | Lista las rutas de instalación. |

## Cómo funciona

```mermaid
flowchart LR
    A["Tu tarea"] --> B["Plan y límites"]
    B --> C["El agente trabaja"]
    C --> D{"Gate"}
    D -- "FAIL" --> C
    D -- "PASS" --> E["Terminado + evidencia"]
    D -- "3 fallos (Claude Code)" --> F["NOT VERIFIED"]
```

Un gate en verde prueba que tus tests pasan. No prueba que sean buenos, ni que nadie los haya editado. Revisa el diff.

## Cualquier otro agente

```bash
npx skills add SOCRAMbt/AI-OFFICE --skill proof-of-done
```

## Paquetes

| Paquete | Función |
|:---|:---|
| [`ai-office-cli`](packages/ai-office-cli) | Instalador y línea de comandos |
| [`ai-office-core`](packages/ai-office-core) | Motor: estado, gates, bus |
| [`ai-office-host-claudecode`](packages/ai-office-host-claudecode) | Claude Code |
| [`ai-office-host-opencode`](packages/ai-office-host-opencode) | OpenCode |
| [`ai-office-host-codex`](packages/ai-office-host-codex) | Codex |
| [`ai-office-host-antigravity`](packages/ai-office-host-antigravity) | Antigravity |

## Desarrollo

```bash
git clone https://github.com/SOCRAMbt/AI-OFFICE && cd AI-OFFICE
npm ci && npm run build && npm test
```

<div align="center">

[Contribuir](CONTRIBUTING.md) · [Seguridad](SECURITY.md) · [Arquitectura](docs/ARCHITECTURE.md) · [Cambios](CHANGELOG.md) · MIT

</div>

<details>
<summary>Datos del proyecto</summary>

El catálogo de agentes que se cuenta abajo no viene incluido. Se lee de un checkout aparte de `agency-agents` en tu proyecto o tu carpeta personal.

<!-- BEGIN GENERATED: facts -->
| | |
|---|---|
| **Paquete** | `ai-office` v5.6.1 |
| **Tools** | 18 |
| **Hooks** | 7 |
| **API de plugin** | `@opencode/plugin@2.3.2` |
| **Node** | >=22 |
| **Catálogo** | 258 agentes resolubles en 18 divisiones |
| **Divisiones** | academic, design, engineering, finance, game-development, gis, healthcare, marketing, paid-media, product, project-management, research, sales, spatial-computing, specialized, strategy, support, testing |
<!-- Catalog source: agency-agents @ 4e3ac3c -->
<!-- END GENERATED: facts -->

</details>
