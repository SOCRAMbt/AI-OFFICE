# ai-office-cli

## Unreleased

### Fixed
- `install` backs up a file before replacing it, and never overwrites an earlier backup.
- `install` keeps your marketplace plugins, MCP servers, hook groups and disabled flag, and stops on malformed JSON before writing.
- Reinstalling the Antigravity plugin no longer deletes the `hooks`, `mcp` and `scripts` folders; only files the office wrote are removed.

## 5.6.1 - 2026-12-30

### Changed
- Version alignment only.

## 5.6.0 - 2026-12-30

### Changed
- `install` copies the new Codex and Antigravity plugin files.

## 5.5.0 - 2026-12-29

### Added
- Shared desk rules in `ai-office-core` (identity, role policy, scope guard, tickets, independent reviewer).
- Every briefing lists installed skills that match the card, or asks the agent to create the missing ones.
- `ai-office doctor` and pinned, reproducible OpenCode installs.

### Fixed
- Evidence must point to something real, and a gate with every phase not applicable no longer closes a code card.
- A new run no longer keeps the previous run's sessions, bus or seats.
- The office is never rooted in the home folder or a disk root.
- The Antigravity Stop hook no longer takes the office from the home folder.

## 5.4.0 - 2026-12-29

### Changed
- `install` prints the remaining manual steps for every host.
- The global options `--config-dir` and `--verbose`, which did nothing, were removed.
- `config` lists install locations without `--list`.

### Fixed
- `run` failed on every host. It now works through the `claude`, `codex` or `agy` CLI and says it is not available for OpenCode.
- `install --platform codex` could overwrite an unreadable or invalid `marketplace.json`. It now stops and changes nothing.
- `--target ~` and `~/path` are expanded by the CLI.
- The generated OpenCode plugin no longer creates `.oficina/` in projects with no run.

## 5.3.0 - 2026-12-28

### Fixed
- `install --platform claude-code` generated hooks that called `npx ai-office`, a package this project does not own.
- The `ai-office` bin entry is kept when publishing with newer npm versions.
- `install --platform antigravity --target ~` installs to the global folder when the shell has already expanded `~`.

### Removed
- The `ai-office hook` command.

Earlier 5.0.x releases are described in the [root changelog](https://github.com/SOCRAMbt/AI-OFFICE/blob/main/CHANGELOG.md).

## 5.2.0 (never published to npm)

Historical entry. Its host verification table overstated what had been tested; see each package README for the current status.

### Minor Changes

- # AI-OFFICE v5.1.0 - Hardening Release
  
  ## Overview
  Complete hardening release making AI-OFFICE's promises demonstrable across all 4 native hosts: OpenCode, Claude Code, Codex, and Antigravity (agy).
  
  ## Core Engine (ai-office-core)
  - **Session vs Execution state separation**: New `ExecutionStatus` type and `ExecutionResult` interface with proper status tracking
  - **Derived success**: `success` now computed from verified result (status=completed + exitCode=0 + valid output), never from session existence
  - **Idempotency**: Same event no longer creates duplicate tasks or incorporates same result twice
  - **Central process execution helper**: All 3 CLI adapters use shared helper with `shell:false`, configurable timeout, stdout/stderr limits, AbortSignal cancellation, process tree termination, real `timedOut` flag, exit code recording, secret redaction
  - **Scope centralization**: All adapter filesystem access routes through core sandbox (canonicalization, symlinks); removed weaker per-adapter checks
  - **External ID persistence**: Host thread/session/execution IDs persisted and distinguished from local AI-OFFICE IDs
  
  ## Adapters (all 4)
  - **Claude Code**: Fixed hooks (`PreToolUse`, `PostToolUse`, `Stop`) - now properly parse stdin JSON, validate fields, extract context/identifiers from state/event (not flags), respond with correct exit codes
  - **Codex**: Complete worker lifecycle (`codex exec --json --sandbox workspace-write`), local ID vs Codex thread differentiation, SessionStart hook test
  - **Antigravity**: `agy plugin validate --strict` support, `verify.mjs` Stop hook with `decision:"block"` format, Preview status (real-host pending)
  - **OpenCode**: Reference adapter, contract tests added, README corrected (13 methods)
  
  ## CLI (ai-office-cli)
  - **4-level installation status**: copied / registered / enabled / verified (vs old conflation)
  - **Atomic updates**: Replace only controlled subdirectory, purge retired components, transactional
  - **Path handling**: `~/` treated correctly, allowed destinations defined, others rejected
  - **Host verification**: `claude plugin list`, `codex plugin marketplace list`, `agy plugin validate` when binaries exist
  - **Skill injection**: `oficina` protocol/skill injected into Codex, Claude Code, Antigravity (was OpenCode-only)
  - **Command validation test**: Extracts commands from README code blocks and verifies against `--help`
  
  ## Tests & Evidence
  - Placeholder `expect(true).toBe(true)` tests replaced with real assertions
  - New unit tests: success=false with exit≠0, spawn error, timeout, cancellation, empty/invalid output; Claude hooks with real events; installers (invalid JSON, `~/`, update/purge); symlinks & absolute paths outside root
  - E2E matrix per host with explicit SKIP when binary missing
  - Benchmarks: invalid run marked, format bug fixed, simulated labeled
  - Coverage thresholds aligned with measured reality per package
  
  ## CI/CD & Publishing
  - `macos-latest` + Node 24 moved to nightly job with `continue-on-error`
  - Actions unified (v5, pinned by SHA), `semgrep ci` replaces discontinued action
  - `publish.yml`: only from release tags, requires green CI on same SHA, OIDC/trusted publishing only, provenance verification, workspace-derived matrix
  - Traffic Monitor removed (403s for 98 runs)
  - Overrides audited: dead removed, remaining justified in SECURITY.md
  - Changesets adopted for versioning/CHANGELOG
  
  ## Documentation (Phases 7-10 complete)
  - All secondary docs rewritten: SECURITY.md, THREAT_MODEL.md, SEGURIDAD-REPO.md, DEVELOPING.md, CONTRIBUTING.md, COMPATIBILITY.md, GARANTIAS.md, CODE_OF_CONDUCT.md, SUPPORT.md
  - README/ROOT: Honest host labels (OpenCode Stable, others Beta/Preview/Experimental per actual verification), privacy clarified, images fixed, badges live-only
  - Package READMEs: keywords, provenance, absolute links, honest status labels
  - Landing page: multi-host, EN/ES selector, no hardcoded counters
  - Social preview: multi-host, `npx ai-office-cli install`
  - MANUAL-STEPS.md: exact commands for registry, deprecation, OIDC, GitHub, releases, diffusion
  
  ## Removed
  - Cursor, Gemini, Grok hosts (code, config, CI, docs) - historical marked
  - Dashboard references (retired)
  - Duplicate root commands/agents folders (source of truth is `packages/ai-office-cli/assets/`)
  - `.agents/skills/` documented as vendorized, excluded from npm packages
  
  ## Host Verification Status
  | Host | Status | Evidence |
  |------|--------|----------|
  | OpenCode | **Stable** | Native plugin, all hooks work, full E2E verified |
  | Claude Code | **Beta** | Adapter complete, hooks implemented, unit tests pass, real-host pending |
  | Codex | **Beta** | Adapter complete, JSON-RPC lifecycle, unit tests pass, real-host pending |
  | Antigravity | **Preview** | Adapter complete, agy plugin validate, unit tests pass, real-host pending |

### Patch Changes

- Updated dependencies
  - ai-office-core@5.2.0
  - ai-office-host-antigravity@5.2.0
  - ai-office-host-claudecode@5.2.0
  - ai-office-host-codex@5.2.0
  - ai-office-host-opencode@5.2.0

## 4.1.0

### Minor Changes

- cf5ffeb: Initial release of AI-OFFICE multi-platform architecture with Host Adapter Pattern.
  
  ## Features
  
  - **Core Engine**: Platform-agnostic agent orchestration (Office, OfficeFactory, State, Cards, Gates, Bus, Roster, Leases)
  - **Host Adapter Pattern**: Universal interface for platform integration (12 methods)
  - **6 Platform Adapters**: OpenCode, Cursor, Codex, Claude Code, Grok, Gemini
  - **Unified CLI**: `ai-office install|run|detect|config` with auto-detection
  - **AdapterFactory**: Auto-detection via env vars + dynamic registration
  - **Zero platform deps in core**: Only peerDependencies in adapters
  - **Backward compatible**: v2.ts thin wrapper maintains OpenCode compatibility
  
  ## Architecture
  
  ```
  packages/
  ├── ai-office-core/              # Core engine (zero platform deps)
  │   └── src/host/                # HostAdapter, AdapterFactory, PlatformType
  ├── ai-office-host-opencode/     # OpenCode adapter (v2.ts logic moved here)
  ├── ai-office-host-cursor/       # Cursor adapter (VS Code Extension API)
  ├── ai-office-host-codex/        # Codex adapter (JSON-RPC over stdio)
  ├── ai-office-host-claudecode/   # Claude Code adapter (Anthropic SDK)
  ├── ai-office-host-grok/         # Grok adapter (OpenAI-compatible)
  ├── ai-office-host-gemini/       # Gemini adapter (Google GenAI)
  ├── ai-office-cli/               # Unified CLI (Commander.js)
  ```
  
  ## Breaking Changes
  
  None - fully backward compatible with existing OpenCode plugin.
  
  ## Migration
  
  See `docs/migration-guide.md` for migration from OpenCode-only setup.

### Patch Changes

- Updated dependencies [cf5ffeb]
  - ai-office-core@4.1.0
  - ai-office-host-opencode@4.1.0
  - ai-office-host-cursor@4.1.0
  - ai-office-host-codex@4.1.0
  - ai-office-host-claudecode@4.1.0
  - ai-office-host-grok@4.1.0
  - ai-office-host-gemini@4.1.0
