---
description: Work an AI-OFFICE card end to end through gates and evidence.
argument-hint: <card-id>
---

Work the AI-OFFICE card `$1` (or the card named in the arguments) inside Claude
Code. Read `.oficina/artifacts/$1/card.md`, execute the work in verifiable
slices using the native tools, delegate independent slices to the `reviewer`
subagent, and record real command output as evidence. Do not self-approve.