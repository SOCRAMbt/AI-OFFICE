---
name: ai-office
description: >-
  Work an AI-OFFICE card end to end inside Antigravity. Use when the user asks to
  run the office loop, work a card, or drive a task through gates and evidence.
  Orchestrates the Antigravity host (sessions, tools, subagents) and never calls
  a model API directly.
---

# AI-OFFICE (Antigravity)

AI-OFFICE orchestrates work through the host. The model and authentication are
chosen by Antigravity, not by this skill. This is not the Gemini CLI and does
not use `~/.gemini/commands`.

## Steps

1. Read the card under `.oficina/artifacts/<card-id>/card.md`.
2. Plan the work as an ordered checklist of verifiable slices.
3. Execute each slice with the native Antigravity tools.
4. Delegate independent slices to the `reviewer` subagent.
5. Record real command output as evidence; never claim success without it.
6. Stop at the gate: do not self-approve a card.

## Rules

- Stay inside the card scope. Request help instead of editing out of scope.
- No secrets, no network calls to model providers.
- Evidence over assertions.