#!/usr/bin/env node
// Sync plugin.json "version" from the workspace root package.json.
//
// The Antigravity plugin manifest must carry the SAME version as the published
// workspace, not a hardcoded number. This runs as part of `build` and `prepack`
// so the manifest version always tracks the workspace version at pack time.
//
// Usage: node ./scripts/sync-plugin-version.mjs [--check]
//   --check  exit 1 if plugin.json is out of sync (used by tests/CI), no write.

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginPath = path.join(pkgDir, 'plugin.json');
const workspacePkgPath = path.resolve(pkgDir, '..', '..', 'package.json');

const check = process.argv.includes('--check');

const workspaceVersion = JSON.parse(readFileSync(workspacePkgPath, 'utf-8')).version;
const manifest = JSON.parse(readFileSync(pluginPath, 'utf-8'));

if (!workspaceVersion) {
  process.stderr.write('[sync-plugin-version] workspace package.json has no version\n');
  process.exit(1);
}

if (manifest.version === workspaceVersion) {
  // stderr: `npm pack --json` parses STDOUT as JSON — stray stdout from this
  // prepack script breaks consumers (verify-consumer, publish preflight).
  process.stderr.write(`plugin.json version already ${workspaceVersion}\n`);
  process.exit(0);
}

if (check) {
  process.stderr.write(
    `[sync-plugin-version] plugin.json version ${manifest.version} != workspace ${workspaceVersion}. ` +
    `Run: node ./scripts/sync-plugin-version.mjs\n`,
  );
  process.exit(1);
}

const previous = manifest.version;
manifest.version = workspaceVersion;
writeFileSync(pluginPath, JSON.stringify(manifest, null, 2) + '\n', 'utf-8');
process.stderr.write(`plugin.json version ${previous} -> ${workspaceVersion}\n`);