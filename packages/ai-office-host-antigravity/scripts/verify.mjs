#!/usr/bin/env node
// AI-OFFICE Stop hook for Antigravity.
// Runs with cwd = plugin root. Reads event JSON on stdin, exits 0.
// Returns {} to allow the agent to stop (no forced continuation).

let input = '';
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  process.stdout.write(JSON.stringify({}));
  process.exit(0);
});
process.stdin.resume();