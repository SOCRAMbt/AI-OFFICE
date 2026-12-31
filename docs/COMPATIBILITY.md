# Compatibility

The desk rules (identity, card scope, bus, tickets, independent review, gates) live in `ai-office-core` and are wired into all four hosts. Automated tests run against simulated hosts. They are not proof that a real host behaves the same way.

| Host | What the adapter wires up | Live verification |
|------|---------------------------|-------------------|
| **Claude Code** | Office tools with per-agent identity, card scope, bus delivery, help after finishing, independent review, subagent limits, test gate | 2.1.358 with 5.6.1 (2026-12-30): two workers in parallel, bus questions and answers, agent limit held. Cards stayed open because headless mode could not approve shell commands. 5.6.0 did not work on a real host |
| **OpenCode** | Same desk through the plugin API; idle continuation and help after finishing | 2.6.7 with 5.6 (2026-12-30): two workers spawned in parallel, both files written, bus used, one card reached review. That run hit a 15 minute limit before closing; a later run on `main` closed a card with its tests passing |
| **Codex** | Office MCP server, hooks, agent templates | Not verified (CLI not available) |
| **Antigravity** | Office MCP server, hooks, worker and reviewer agents | Not verified (no real host run) |

"Not tested = not certified."
