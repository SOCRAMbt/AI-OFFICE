#!/usr/bin/env node
// AI-OFFICE SessionStart hook for Codex.
// Reads event JSON on stdin, loads AI-OFFICE state, and injects context into the session.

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

function main() {
  let input = '';
  process.stdin.on('data', (chunk) => { input += chunk; });
  process.stdin.on('end', () => {
    try {
      const event = input ? JSON.parse(input) : {};
      const projectRoot = event?.projectRoot || process.cwd();
      const officeRoot = findOfficeRoot(projectRoot);
      if (!officeRoot) {
        // No AI-OFFICE office in scope; just exit successfully
        process.exit(0);
        return;
      }

      const statePath = path.join(officeRoot, '.oficina', 'state.json');
      const state = JSON.parse(readFileSync(statePath, 'utf-8'));

      // Build context injection
      let context = `## AI-OFFICE Context\n\n`;
      context += `**Run ID:** ${state.runId || 'unknown'}\n`;
      context += `**Objective:** ${state.objective || 'none'}\n`;
      context += `**Mode:** ${state.mode || 'full'}\n`;
      context += `**Cards:** ${Object.keys(state.cards || {}).length}\n`;
      context += `**Active workers:** ${Object.values(state.sessions || {}).filter(s => s.cardId).length}\n\n`;

      const activeCards = Object.entries(state.cards || {})
        .filter(([, c]) => c && ['in_progress', 'review', 'rework'].includes(c.state))
        .map(([id, c]) => `- ${id}: ${c.title} (${c.state})`);
      if (activeCards.length > 0) {
        context += `**Active cards:**\n${activeCards.join('\n')}\n`;
      } else {
        context += `**Active cards:** none\n`;
      }

      // Output context as a system message for the agent
      const response = {
        decision: 'continue',
        systemMessage: context
      };
      process.stdout.write(JSON.stringify(response));
    } catch (err) {
      // Fail open: never block the session on hook errors
      process.stderr.write(`[ai-office session-start] error: ${err && err.message}\n`);
    }
    process.exit(0);
  });
}

main();