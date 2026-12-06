#!/usr/bin/env node
// AI-OFFICE SessionStart hook for Codex. Reads event JSON on stdin, exits 0.
// Dependency-free and side-effect-free.

let input = '';
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => { process.exit(0); });
process.stdin.resume();