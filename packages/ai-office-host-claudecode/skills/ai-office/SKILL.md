---
name: ai-office
description: >-
  Run an AI-OFFICE work card end to end inside Claude Code. Use when the user
  asks to work a card, run the office loop, or drive a task through gates and
  evidence. Orchestrates the host (Claude Code sessions, tools, subagents) and
  never calls a model API directly.
---

# AI-OFFICE

AI-OFFICE orchestrates work through the host. The model and authentication are
chosen by Claude Code, not by this skill.

## Steps

1. Read the card under `.oficina/artifacts/<card-id>/card.md`.
2. Plan the work as an ordered checklist of verifiable slices.
3. Execute each slice with the native Claude Code tools (Read, Write, Edit,
   Bash, Glob, Grep).
4. For independent slices, delegate to a subagent via the `reviewer` agent.
5. Record real command output as evidence; never claim success without it.
6. Stop at the gate: do not self-approve a card.

## Rules

- Stay inside the card scope. Request help instead of editing out of scope.
- No secrets, no network calls to model providers.
- Evidence over assertions.