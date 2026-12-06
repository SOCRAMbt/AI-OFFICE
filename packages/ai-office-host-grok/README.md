# ai-office-host-grok

> **RETIRED.** The OpenAI-compatible client pointed at the x.ai model API has been
> removed. AI-OFFICE orchestrates hosts, not model APIs.

## Why retired
- xAI's only documented programmatic surface is the x.ai model API, which is out
  of scope (no direct model APIs, no keys).
- The "Grok Build" host exposes a rules/plugin **configuration** surface
  (`.grok/rules/*.md`, `.cursor/rules`, `.cursor-plugin/marketplace.json`) but no
  documented **headless prompt-execution** API that AI-OFFICE can drive.
- Rather than fabricate a format, this package keeps the `HostAdapter` contract
  so existing registrations do not break; `promptSession` returns a clear
  "not supported" result.

## Use instead
Any supported host: `codex`, `claude-code`, `antigravity`, or `opencode`.

## Links
- [xAI docs](https://docs.x.ai/)
- [Migration guide](../../docs/migration-guide.md)