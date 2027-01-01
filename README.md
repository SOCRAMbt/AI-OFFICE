<div align="center">

<img src="docs/assets/banner.svg" width="100%" alt="AI-OFFICE: done means the tests pass">

[![CI](https://img.shields.io/github/actions/workflow/status/SOCRAMbt/AI-OFFICE/ci.yml?style=for-the-badge&label=CI)](https://github.com/SOCRAMbt/AI-OFFICE/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/ai-office-cli?style=for-the-badge&color=cb3837)](https://www.npmjs.com/package/ai-office-cli)
[![Stars](https://img.shields.io/github/stars/SOCRAMbt/AI-OFFICE?style=for-the-badge&color=ffd23f)](https://github.com/SOCRAMbt/AI-OFFICE/stargazers)
[![License: MIT](https://img.shields.io/badge/license-MIT-2ea44f?style=for-the-badge)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22-339933?style=for-the-badge)](https://nodejs.org)

### Make your coding agent prove it finished. One project, four hosts.

**[Claude Code](#claude-code) · [OpenCode](#opencode) · [Codex](#codex) · [Antigravity](#antigravity)** · [Español](README.es.md)

</div>

## Start in 30 seconds (Claude Code)

```bash
claude plugin marketplace add SOCRAMbt/AI-OFFICE
claude plugin install ai-office@ai-office
```

Open a new session and type `/ai-office:run fix the failing test`.

<p align="center"><img src="docs/assets/demo.gif" width="900" alt="A real session: the gate fails, Claude fixes the bug, the gate passes"><br><sub>A real Claude Code session, replayed and abridged.</sub></p>

<p align="center"><a href="https://github.com/SOCRAMbt/AI-OFFICE"><img src="docs/assets/star.svg" width="900" alt="Star AI-OFFICE on GitHub"></a><br><sub>One click on **Star** (top right) helps other people find it.</sub></p>

<p align="center">🤥 Has an agent ever lied to you? [Hang it on the Wall of Lies](https://github.com/SOCRAMbt/AI-OFFICE/issues/63).</p>

<p align="center"><img src="docs/assets/staff.svg" width="900" alt="The staff: one desk per contributor, and one free desk"><br><sub>Merge one pull request and you get a desk here. <a href="https://github.com/SOCRAMbt/AI-OFFICE/issues/62">Pick a task</a>.</sub></p>

> **Status:** the Claude Code office was run end to end with real models (2.1.358): two agents, two cards, independent review, gate. In OpenCode (2.6.7) one card was closed end to end with its tests passing (code on `main`, not released to npm yet). Codex and Antigravity have the same office, tested only against a simulated host.

<div align="center">

<img src="docs/assets/office.svg" width="100%" alt="Two agents work at two desks; a third is denied at the door until a desk is free">

<br>

<img src="docs/assets/receipt.svg" width="100%" alt="A receipt printing the gate result of a run">

</div>

## Asking is not enforcing

| | A rule in your prompt | AI-OFFICE in Claude Code |
|:---|:---|:---|
| "Don't finish with failing tests" | The model can forget it | A hook runs the test and blocks the finish |
| "Use at most 2 agents" | A suggestion | The third one is denied |
| "Stay in your files" | A request | The write outside the card is rejected |
| "Have someone review it" | The author says it looks fine | Only a separate reviewer can record the verdict |
| "Show me it works" | A paragraph saying it does | `gate.log` with the exit code |
| When it cannot be done | It may still say "done" | The run says **NOT VERIFIED** |

## Pick your host

<img src="docs/assets/hosts.svg" width="100%" alt="Claude Code, OpenCode, Codex, Antigravity">

| Capability | Claude Code | OpenCode | Codex | Antigravity |
|:---|:---:|:---:|:---:|:---:|
| Refuses to call unverified work done | ✅ finish | ✅ card close | 🧪 | 🧪 |
| Limits parallel agents | ✅ | ✅ | 🧪 | 🧪 |
| Task cards, roles, message bus | ✅ | ✅ | 🧪 | 🧪 |
| Evidence saved on disk | ✅ | ✅ | 🧪 | 🧪 |
| Verified in a live session | ✅ | ➖ loads and spawns | ❌ | ❌ |
| Last live run | 2026-12-30 | 2026-12-31 | — | — |
| Plugin version in that run | 5.6.1 | `main`, unreleased | — | — |

✅ enforced by code · 🧪 built and tested, not yet run in the real host · ➖ partial · ❌ not yet

---

## Claude Code

**Install**

```bash
claude plugin marketplace add SOCRAMbt/AI-OFFICE
claude plugin install ai-office@ai-office
```

**Use.** Open a new session in your project:

```text
/ai-office:run --maxagents 2 fix the failing checkout test
```

| Flag | Default | Effect |
|:---|:---:|:---|
| `--maxagents N` | `2` | Subagents at once. The next one is **denied**. `0` disables them. |
| `--maxtotal N` | — | Subagents for the whole run. |
| `--gate "cmd"` | `npm test` | Command that must exit 0 before Claude can finish. Times out after 9 minutes. |

Without `--gate`, your `package.json` needs a `test` script, or the run ends **NOT VERIFIED**. Flags go **before** the task. `--maxagents2` and `--maxagents=2` also work.

```text
/ai-office:run --maxagents 1 --maxtotal 3 --gate "pytest -q" fix the failing checkout test
```

**The office.** `/ai-office:run` plans the task into cards, seats one subagent per card and drives them to done. `/ai-office:mesa` shows the desk.

| Hooks enforce | How |
|:---|:---|
| Identity | Each agent is known by Claude Code's `agent_id`, not by what it claims |
| Scope | A worker writes only inside its card. Shell commands are also checked after they run |
| Message bus | New messages are pushed to their recipient; nobody leaves with a request unanswered |
| Review | A separate reviewer subagent records the verdict; the author and the coordinator cannot |
| Done | Evidence per criterion, approval and gates, in that order |

- Nothing is enforced until you type `/ai-office:run`.
- After 3 failed gates Claude is released and the run is reported as **NOT VERIFIED**.
- Evidence: `.oficina/artifacts/cc-<session>/gate.log`.
- The gate runs your command in your shell. Use it only in projects you trust.

**Uninstall**: `claude plugin uninstall ai-office@ai-office`

---

## OpenCode

**Install**

```bash
npx ai-office-cli install --platform opencode
cd ~/.config/opencode
npm install ai-office-core ai-office-host-opencode @opencode/plugin
```

This installs for every project. Add `--target <dir>` to install into `<dir>/.opencode/` instead, and run `npm install` there.

**Use.** Restart OpenCode and ask in plain words:

```text
Use the oficina tools to plan and run: add input validation to the signup form.
Limit it to 2 parallel agents.
```

| Stage | Tools |
|:---|:---|
| Plan and staff | `oficina_plan` `oficina_dispatch` `oficina_spawn` `oficina_assign` `oficina_next` |
| Coordinate | `oficina_brief` `oficina_ficha` `oficina_bus` `oficina_bus_cleanup` `oficina_escalate` |
| Verify | `oficina_submit` `oficina_evidence` `oficina_gate` `oficina_review` |
| Watch and stop | `oficina_status` `oficina_board` `oficina_mesa` `oficina_stop` |

- A card cannot close without a passing gate, evidence for each criterion (`oficina_evidence`) and an approved review filed under a reviewer id other than the owner's: `oficina_submit`, `oficina_review`, `oficina_gate`.
- If your `test` script only runs assertions, make it print a count such as `1 passed`, or the gate does not count it as a test run.
- Parallel agents default to 2 (`maxParallelAgents`).
- State and evidence live in `.oficina/`.

**Uninstall**: delete `~/.config/opencode/plugins/oficina.js`, then run `npm uninstall ai-office-core ai-office-host-opencode @opencode/plugin` in `~/.config/opencode`.

---

## Codex

> **Beta.** Passes package tests against a simulated host. No step has run inside a real Codex CLI.

**Install**

```bash
npx ai-office-cli install --platform codex --target ~
codex plugin add ai-office@local-plugins
```

`--target ~` installs for every project; without it the plugin goes into the current repo. If you already had a `marketplace.json`, use its name instead of `local-plugins`. Then run `/hooks` inside Codex and approve the AI-OFFICE handlers: an untrusted hook does not run.

**Use.** Ask in plain words:

```text
Use the ai-office skill to plan and run this with a team: add input validation to the signup form.
```

The plugin brings the `oficina_*` tools, hooks for identity, card scope, agent limits and message delivery, and worker and reviewer agents. See [the package README](packages/ai-office-host-codex) for its limits.

**Uninstall**: delete `~/.codex/plugins/ai-office` and its entry in `~/.agents/plugins/marketplace.json`.

---

## Antigravity

> **Beta.** Passes package tests against a simulated host. Not run in a real Antigravity app or CLI.

**Install**

```bash
# this project
npx ai-office-cli install --platform antigravity

# every project
npx ai-office-cli install --platform antigravity --target ~
```

**Use.** Ask in plain words:

```text
Use the ai-office skill to build this with a team.
```

The plugin brings the `oficina_*` tools, hooks for identity, card scope, subagent tickets and message delivery, and worker and reviewer agents. Hooks fail open if Node cannot start. See [the package README](packages/ai-office-host-antigravity) for its limits.

**Uninstall**: delete the `ai-office` folder in `.agents/plugins/` or `~/.gemini/config/plugins/`.

---

## Command line

| Command | What it does |
|:---|:---|
| `ai-office install --platform <name> [--target <dir>]` | Installs for one host. `codex` and `antigravity` default to the current repo, `opencode` and `claude-code` to your home. `--target ~` is global. |
| `ai-office run "<prompt>"` | Sends one prompt to the `claude`, `codex` or `agy` CLI. No gates, no agent limits. Not available for OpenCode. |
| `ai-office detect` | Reports the host from environment variables in this shell. |
| `ai-office config` | Lists install locations. |

## How it works

```mermaid
flowchart LR
    A["Your task"] --> B["Plan and limits"]
    B --> C["Agent works"]
    C --> D{"Gate"}
    D -- "FAIL" --> C
    D -- "PASS" --> E["Done + evidence"]
    D -- "3 fails (Claude Code)" --> F["NOT VERIFIED"]
```

A passing gate proves your tests pass. It does not prove they are good, or that nobody edited them. Review the diff.

## Any other agent

```bash
npx skills add SOCRAMbt/AI-OFFICE --skill proof-of-done
```

## Packages

| Package | Role |
|:---|:---|
| [`ai-office-cli`](packages/ai-office-cli) | Installer and command line |
| [`ai-office-core`](packages/ai-office-core) | Engine: state, gates, bus |
| [`ai-office-host-claudecode`](packages/ai-office-host-claudecode) | Claude Code |
| [`ai-office-host-opencode`](packages/ai-office-host-opencode) | OpenCode |
| [`ai-office-host-codex`](packages/ai-office-host-codex) | Codex |
| [`ai-office-host-antigravity`](packages/ai-office-host-antigravity) | Antigravity |

## Development

```bash
git clone https://github.com/SOCRAMbt/AI-OFFICE && cd AI-OFFICE
npm ci && npm run build && npm test
```

<div align="center">

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Architecture](docs/ARCHITECTURE.md) · [Troubleshooting](docs/TROUBLESHOOTING.md) · [Changelog](CHANGELOG.md) · MIT

</div>

<details>
<summary>Project facts</summary>

The agent catalog counted below is not bundled. It is read from a separate `agency-agents` checkout in your project or home folder.

<!-- BEGIN GENERATED: facts -->
| | |
|---|---|
| **Package** | `ai-office` v5.6.1 |
| **Tools** | 18 |
| **Hooks** | 7 |
| **Plugin API** | `@opencode/plugin@2.3.2` |
| **Node** | >=22 |
| **Catalog** | 258 resolvable agents in 18 divisions |
| **Divisions** | academic, design, engineering, finance, game-development, gis, healthcare, marketing, paid-media, product, project-management, research, sales, spatial-computing, specialized, strategy, support, testing |
<!-- Catalog source: agency-agents @ 4e3ac3c -->
<!-- END GENERATED: facts -->

</details>
