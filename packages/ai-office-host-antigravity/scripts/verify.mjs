#!/usr/bin/env node
// AI-OFFICE Stop hook for Antigravity.
//
// Runs with cwd = plugin root (e.g. <ws>/.agents/plugins/ai-office or a global
// install). Reads the Antigravity event JSON on stdin and writes a decision on
// stdout, then exits 0.
//
// This is a REAL gate check, not a no-op that fakes a guarantee:
//   1. Walk up from cwd to locate the workspace `.oficina/state.json`.
//   2. If there is NO AI-OFFICE office in scope (global install, unrelated
//      project), there is nothing to verify -> allow the stop. This keeps the
//      hook from ever bricking a non-office workspace.
//   3. If an office IS found, block the stop while the office still has work
//      that is not verified:
//        - top-level `pendingGates` is non-empty, OR
//        - the active card (in_progress / review / rework) has no recorded
//          result yet.
//      The block decision carries a human-readable reason so the agent knows
//      exactly what to finish before stopping.
//
// Contract note: the plugin is validated STRUCTURALLY against the Antigravity
// plugin docs; the exact `decision: "block"` Stop schema is pending
// `agy plugin validate --strict` (see README). The shape below mirrors the
// documented headless-hook convention and degrades safely: if the host ignores
// an unknown decision field it simply allows the stop.

import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const MAX_DEPTH = 8;

/** Walk up from `start` looking for a directory that contains .oficina/state.json. */
function findOfficeRoot(start) {
  let dir = path.resolve(start);
  for (let i = 0; i < MAX_DEPTH; i++) {
    if (existsSync(path.join(dir, '.oficina', 'state.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** Decide whether the office still has unverified work. Returns null if clear. */
function blockingReason(state) {
  if (!state || typeof state !== 'object') return null;

  // 1) Explicit pending gates from the orchestrator win.
  if (Array.isArray(state.pendingGates) && state.pendingGates.length > 0) {
    return `AI-OFFICE: ${state.pendingGates.length} gate(s) pending verification: ` +
      state.pendingGates.join(', ');
  }

  // 2) An active (non-terminal) card without a recorded result is unverified.
  const cards = state.cards && typeof state.cards === 'object' ? state.cards : {};
  const activeStates = new Set(['in_progress', 'review', 'rework']);
  const unverified = [];
  for (const [id, card] of Object.entries(cards)) {
    if (!card || typeof card !== 'object') continue;
    if (activeStates.has(card.state) && !card.result) unverified.push(id);
  }
  if (unverified.length > 0) {
    return `AI-OFFICE: card(s) still active without a verified result: ` +
      unverified.join(', ') + '. Finish the work and record evidence before stopping.';
  }

  return null;
}

function readStdin() {
  return new Promise((resolve) => {
    let input = '';
    process.stdin.on('data', (chunk) => { input += chunk; });
    process.stdin.on('end', () => resolve(input));
    process.stdin.resume();
  });
}

function main() {
  void readStdin().then(() => {
    let decision = {};
    try {
      const officeRoot = findOfficeRoot(process.cwd());
      if (officeRoot) {
        const state = JSON.parse(readFileSync(path.join(officeRoot, '.oficina', 'state.json'), 'utf-8'));
        const reason = blockingReason(state);
        if (reason) {
          // Block: ask the agent to keep working until the office is verified.
          decision = { decision: 'block', reason };
        }
      }
      // No office in scope, or office verified -> {} allows the stop.
    } catch (err) {
      // Fail OPEN on any read/parse error: never trap the user in a broken hook.
      // (A corrupt state file must not brick the agent's ability to stop.)
      decision = {};
      process.stderr.write(`[ai-office verify] allow-stop after error: ${err && err.message}\n`);
    }
    process.stdout.write(JSON.stringify(decision));
    process.exit(0);
  });
}

main();