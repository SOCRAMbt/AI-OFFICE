<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner.svg">
  <img src="docs/assets/banner.svg" width="880" alt="AI-OFFICE — a team of AI agents that can't say 'done' until the tests pass" />
</picture>

<br>

# AI-OFFICE

### Your AI agent says "done". AI-OFFICE makes it prove it.

> A multi-agent orchestrator where **no task closes until build, tests and security gates actually pass** — with evidence saved on disk.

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

[Quick Start](#quickstart) · [How it works](#how-it-works) · [Compatibility](#supported-agents) · [Why AI-OFFICE?](#why-not-just-one-agent) · [Roadmap](#roadmap)

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/demo.gif">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/demo.gif">
  <img src="docs/assets/demo.gif" width="880" alt="Agent claims done → test gate fails → team fixes it → gate passes" />
</picture>

<sub>↑ Agent claims "done" → test gate fails → team fixes it → gate passes → evidence saved</sub>

</div>

<br>

---

<br>

## Quickstart

```bash
npx ai-office-cli install        # detects your agent and installs AI-OFFICE
```

Or install it globally and run the `ai-office` binary directly:

```bash
npm install -g ai-office-cli
ai-office install
```

Then, inside your agent:

```
ai-office run "add input validation to the signup form"
```

**No task turns green until its gates pass**, and every acceptance criterion leaves evidence under `.oficina/artifacts/`.

---

## Supported agents

Native hosts orchestrate the host's own CLI/plugin — AI-OFFICE never calls a model API itself.

| Agent | Status | How it plugs in |
|:---|:---:|:---|
| **OpenCode** | ✅ **Stable** | Native plugin |
| **Claude Code** | 🟡 **Beta** | `.claude-plugin/plugin.json` + skills, agents, commands, hooks (CLI `claude`) |
| **Codex** | 🟡 **Beta** | `.codex-plugin/plugin.json` + skills, hooks (CLI `codex`) |
| **Antigravity** | 🟡 **Beta** | `plugin.json` + skills, rules, agents, hooks (CLI `agy`) |
| **Any agent** | ✅ | `proof-of-done` skill (instructions only) |

> **Retired:** Cursor, Grok (xAI) and Gemini CLI are no longer listed as supported. They have no real headless native surface (Cursor is config-only; Grok and Gemini expose only a model API, which AI-OFFICE deliberately does not call). Use the `proof-of-done` skill with them instead.

<details>
<summary><b>OpenCode</b> — native plugin, zero config</summary>

```bash
npx ai-office-cli install --platform opencode
```

Restart OpenCode and run `/office <task>`.
</details>

<details>
<summary><b>Claude Code</b> — native plugin</summary>

```bash
npx ai-office-cli install --platform claude-code
```

Run `ai-office run "<task>"` in any session.
</details>

<details>
<summary><b>Codex</b> — native plugin and CLI runner</summary>

```bash
npx ai-office-cli install --platform codex
```

Then ask Codex to use the `ai-office` skill, or run `ai-office run "add input validation"`.
</details>

<details>
<summary><b>Antigravity</b> — native plugin (new)</summary>

```bash
npx ai-office-cli install --platform antigravity
```

</details>

<details>
<summary><b>Just the skill</b> — any agent, no gates engine</summary>

```bash
npx skills add SOCRAMbt/ai-office --skill proof-of-done
```

Lightweight: rules only, no gates engine.
</details>

---

## How it works

```mermaid
flowchart LR
    A["/office <task>"] --> B["Commander plans cards"]
    B --> C["Specialists implement"]
    C --> D["Reviewer checks criteria"]
    D --> E{"Gates: build · tests · secrets"}
    E -- "fail" --> C
    E -- "pass" --> F["Done + evidence in .oficina/"]
```

## Why AI-OFFICE?

| Problem | AI-OFFICE Solution |
|---------|-------------------|
| Agents say "done" but tests fail | Gates: build, typecheck, lint, test, security, diff — **all must pass** |
| No evidence of what was done | Every card saves artifacts: `handoff.md`, `evidence.md`, `review.md`, `gates.md` |
| Agents step on each other | Leases + tripwire: exclusive locks + post-command detection |
| No shared memory | Bus + state + cards + roster persist in `.oficina/` |
| Hallucinated "done" | `evidence-required-before-done` invariant: fail-closed |

## Roadmap

- [ ] Real-host verification for Claude Code, Codex, Antigravity
- [ ] HostAdapter contract auto-documentation
- [ ] More built-in specialist roles

---

## What this is NOT

- ❌ Not an LLM framework — doesn't call model APIs
- ❌ Not a prompt library — it's an orchestration engine
- ❌ Not a chat interface — works inside your host (OpenCode, Claude Code, etc.)

## Privacy

AI-OFFICE does not operate its own backend nor send your code to an AI-OFFICE service. Your host agent may send prompts, code, and context to its model provider, depending on the host and provider.

## Links

- [CHANGELOG](CHANGELOG.md)
- [Documentation](docs/)
- [Security Policy](SECURITY.md)
- [Contributing](CONTRIBUTING.md)

---

<div align="center">
<sub>AI-OFFICE — Universal multi-agent orchestration for OpenCode, Claude Code, Codex and Google Antigravity.</sub>
</div>