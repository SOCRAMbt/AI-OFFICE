#!/usr/bin/env node
// AI-OFFICE SessionStart hook for Claude Code.
// Receives event JSON on stdin, exits 0. Kept dependency-free and side-effect-free.

let input = '';
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  // Nothing to inject at startup; presence of this hook marks the plugin active.
  process.exit(0);
});
process.stdin.resume();