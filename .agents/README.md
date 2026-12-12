# .agents/skills/ — Vendorized Skills Catalog

This directory contains a **vendorized copy** of the [Agency-Agents skills catalog](https://github.com/agency-agents/skills) (~13 skills, ~274 files, ~8 MB) for offline/air-gapped use by AI-OFFICE agents.

## What's Here
Each subdirectory is a complete skill with its own `SKILL.md`, scripts, and assets:
- `agent-communication` — Inter-agent communication patterns
- `airflow-and-workflow-orchestration` — Workflow orchestration design
- `code-review` — Multi-axis code review workflows
- `design-taste-frontend` — Anti-slop frontend design (tasteskill v2)
- `emil-design-eng` — Emil Kowalski's UI polish philosophy
- `frontend-design` — Distinctive visual design guidance
- `hallmark` — Designed-not-generated websites
- `hexagonal-architecture` — Ports & adapters architecture
- `premium` — Apple-inspired premium aesthetic
- `react-bits` — Animated React components
- `scroll-world` — Higgsfield scroll-scrubbed landing pages
- `threejs-postprocessing` — Three.js post-processing effects
- `vitest` — Vitest testing framework patterns

## Usage
AI-OFFICE agents load skills from here when the public registry is unavailable. The `skills` CLI can also use this as a local source.

## Not for npm
**This directory is excluded from all npm packages.** It's vendorized for runtime use only. See each package's `files` field / `.npmignore`.

## Updating
To update: replace this entire directory with a fresh clone of the Agency-Agents skills catalog at the desired version tag.

## Proposal
Consider moving this to a separate repo (`ai-office-skills-vendor`) to reduce clone size and allow independent versioning.