---
name: ai-office
description: >-
  Work an AI-OFFICE card end to end inside Codex. Use when the user asks to run
  the office loop, work a card, or drive a task through gates and evidence.
  Orchestrates the Codex host (sessions, tools, skills) and never calls a model
  API directly.
---

# AI-OFFICE (Codex)

AI-OFFICE orchestrates work through the host. The model and authentication are
chosen by Codex, not by this skill.

## Steps

1. Read the card under `.oficina/artifacts/<card-id>/card.md`.
2. Plan the work as an ordered checklist of verifiable slices.
3. Execute each slice with the native Codex tools.
4. Record real command output as evidence; never claim success without it.
5. Stop at the gate: do not self-approve a card.

## Rules

- Stay inside the card scope. Request help instead of editing out of scope.
- No secrets, no network calls to model providers.
- Evidence over assertions.