# Threat Model — AI-OFFICE

## Assets
- Project source code & config (read/write via agents)
- AI-OFFICE state (`.oficina/` — cards, roster, leases, bus, artifacts)
- Host sessions/threads (OpenCode, Claude Code, Codex, Antigravity)
- npm packages (publish via OIDC)
- GitHub repository (CI/CD, issues, releases)

## Trust Boundaries
```
┌─────────────────────────────────────────────────────────────┐
│                    User / Administrator                     │
│  (Trusted: defines objectives, approves releases)           │
└──────────────────────────┬──────────────────────────────────┘
                           │
                           ▼
┌─────────────────────────────────────────────────────────────┐
│                      AI-OFFICE Core                         │
│  (Office, Factory, State, Cards, Gates, Bus, Roster,       │
│   Leases, Tools, Sandbox, Process Helper)                   │
│  Trusted: enforces scope, gates, evidence, idempotency      │
└──────────────────────────┬──────────────────────────────────┘
                           │ HostAdapter Interface
           ┌───────────────┼───────────────┐
           ▼               ▼               ▼
    ┌─────────────┐ ┌─────────────┐ ┌─────────────┐
    │  OpenCode   │ │ Claude Code │ │   Codex     │
    │  Adapter    │ │  Adapter    │ │  Adapter    │
    │  (Stable)   │ │   (Beta)    │ │   (Beta)    │
    └─────────────┘ └─────────────┘ └─────────────┘
           ▼               ▼               ▼
    ┌─────────────┐ ┌─────────────┐ ┌─────────────┐
    │ OpenCode    │ │ Claude Code │ │   Codex     │
    │  Host       │ │   Host      │ │   Host      │
    │  (External) │ │  (External) │ │ (External)  │
    └─────────────┘ └─────────────┘ └─────────────┘
```

## Threat Actors
| Actor | Motivation | Capability |
|-------|------------|------------|
| Malicious host binary | Supply chain | Full host control |
| Compromised agent (prompt injection) | Data exfil, sabotage | Agent's declared scope |
| Malicious npm package | Dependency confusion | Post-install scripts |
| CI/CD compromise | Credential theft | GitHub Actions secrets |
| Insider (admin) | Sabotage | Full repo access |

## Scenarios & Controls

| # | Scenario | Impact | Control |
|---|----------|--------|---------|
| 1 | Agent writes outside declared scope | Code corruption, secret theft | **Central sandbox** (canonicalization + physical symlinks + fail-closed) |
| 2 | Two agents write same file concurrently | Data corruption, lost updates | **Leases** (exclusive per card) + **Tripwire** (detect unexpected changes) |
| 3 | Worker hangs / never completes | Resource exhaustion, stalled cards | **Timeouts** (process helper), **Reconciliation** (auto-repair orphan leases/cards) |
| 4 | False success (exit≠0 reported as success) | Broken code deployed | **Success derivation**: ONLY `status=completed AND exitCode=0 AND validOutput` |
| 5 | Corrupted state (`.oficina/`) | Incorrect routing, lost work | **Reconciliation** (validates state vs artifacts vs filesystem), **Atomic writes** |
| 6 | Duplicate event processing | Double task creation, double evidence | **Idempotency**: eventId deduplication in bus/queue |
| 7 | Secrets in logs/output | Credential leakage | **Process helper**: secret redaction (API keys, tokens, passwords) |
| 8 | Host binary compromised | Full bypass of AI-OFFICE controls | **OS-level sandbox required** — gates verify results, NOT substitute for sandbox |
| 9 | Malicious npm dependency | Post-install compromise | **No `shell:true`**, **lockfile integrity**, **OIDC publish** |
| 10 | Prompt injection in agent | Scope bypass, data exfil | **Scope enforcement at sandbox level** (not prompt-based), **No self-review** |

## Critical Clarification
**Gates verify results. They do NOT substitute for an OS-level sandbox.**
- AI-OFFICE scope/tripwire gates run *inside* the host process
- A compromised host binary or kernel exploit bypasses all AI-OFFICE controls
- For high-security environments: run hosts in containers/VMs with seccomp, gVisor, or Firecracker