# ai-office-host-gemini

> **RETIRED.** The direct Google Generative AI model API has been removed.
> AI-OFFICE orchestrates hosts, not model APIs. Google's native agentic host is
> **Antigravity** — use [`ai-office-host-antigravity`](../ai-office-host-antigravity).

## Why retired
- The host adapter must not embed a model SDK or read an API key.
- Google's native plugin surface (skills / rules / agents / hooks, driven by the
  `agy` CLI) is implemented in the Antigravity host package.
- This package keeps the `HostAdapter` contract so existing registrations do not
  break, but `promptSession` returns a clear "not supported" result.

## Migration
```bash
npx ai-office-cli install --platform=antigravity
```

## Links
- [Google Antigravity plugins](https://antigravity.google/docs/plugins/)
- [Migration guide](../../docs/migration-guide.md)