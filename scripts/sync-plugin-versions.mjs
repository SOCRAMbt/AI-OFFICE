#!/usr/bin/env node
// Sync plugin manifest versions from the workspace root package.json.
//
// The Claude Code (`.claude-plugin/plugin.json`) and Codex
// (`.codex-plugin/plugin.json`) manifests must carry the SAME version as the
// published workspace, not a hardcoded number.
//
// Usage:
//   node scripts/sync-plugin-versions.mjs           # write in-sync versions
//   node scripts/sync-plugin-versions.mjs --check   # exit 1 if out of sync

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');

const MANIFESTS = [
  'packages/ai-office-host-claudecode/.claude-plugin/plugin.json',
  'packages/ai-office-host-codex/.codex-plugin/plugin.json',
];

const workspaceVersion = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf-8')).version;
if (!workspaceVersion) {
  process.stderr.write('[sync-plugin-versions] root package.json has no version\n');
  process.exit(1);
}

let outOfSync = 0;
for (const rel of MANIFESTS) {
  const manifestPath = path.join(root, rel);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'));

  if (manifest.version === workspaceVersion) {
    process.stdout.write(`ok  ${rel} @ ${workspaceVersion}\n`);
    continue;
  }

  if (check) {
    process.stderr.write(
      `[sync-plugin-versions] ${rel} version ${manifest.version} != workspace ${workspaceVersion}. ` +
        `Run: node scripts/sync-plugin-versions.mjs\n`,
    );
    outOfSync += 1;
    continue;
  }

  const previous = manifest.version;
  manifest.version = workspaceVersion;
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf-8');
  process.stdout.write(`sync ${rel}: ${previous} -> ${workspaceVersion}\n`);
}

process.exit(outOfSync > 0 ? 1 : 0);
