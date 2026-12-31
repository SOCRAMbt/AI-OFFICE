/**
 * The OpenCode install: one entry file that only re-exports the plugin, and a
 * `package.json` that pins the office packages to the version of this CLI.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { invalid, isObject, replaceFile } from './safe-write.js';

export const OPENCODE_ENTRY = [
  '// AI-OFFICE plugin for OpenCode. All of it lives in the package; do not add logic here.',
  "export { default } from 'ai-office-host-opencode/v2';",
  '',
].join('\n');

/** Packages the entry needs, all released together with the CLI. */
export const OPENCODE_PACKAGES = ['ai-office-core', 'ai-office-host-opencode'];

interface Manifest {
  dependencies?: Record<string, string>;
  [key: string]: unknown;
}

async function readIfPresent(file: string): Promise<string | undefined> {
  try {
    return await fs.readFile(file, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

function parseManifest(file: string, raw: string): Manifest {
  try {
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, '')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Manifest;
  } catch {
    // reported below
  }
  throw new Error(`${file} is not a JSON object. Fix or move it, then install again. Nothing was changed.`);
}

/** Installs into an OpenCode config directory. */
export async function writeOpenCodeInstall(
  configDir: string,
  version: string,
): Promise<{ entry: string; backups: string[] }> {
  const entry = path.join(configDir, 'plugins', 'oficina.js');
  const manifestFile = path.join(configDir, 'package.json');

  // Read everything before writing anything.
  await readIfPresent(entry);
  const previousManifest = await readIfPresent(manifestFile);
  // Without its own package.json, `npm install` walks up and installs into a
  // parent project.
  const manifest: Manifest =
    previousManifest === undefined ? { private: true } : parseManifest(manifestFile, previousManifest);
  if (manifest.dependencies !== undefined && !isObject(manifest.dependencies)) {
    throw invalid(manifestFile, 'has a "dependencies" entry that is not an object');
  }
  const outdated = OPENCODE_PACKAGES.some((name) => manifest.dependencies?.[name] !== version);

  const backups: string[] = [];
  await replaceFile(entry, Buffer.from(OPENCODE_ENTRY), backups);
  if (outdated) {
    manifest.dependencies = {
      ...manifest.dependencies,
      ...Object.fromEntries(OPENCODE_PACKAGES.map((name) => [name, version])),
    };
    await replaceFile(manifestFile, Buffer.from(JSON.stringify(manifest, null, 2) + '\n'), backups);
  }
  return { entry, backups };
}

export interface Finding {
  item: string;
  expected: string;
  found: string;
}

/** What differs between an OpenCode install and this CLI. Reads only. */
export async function diagnoseOpenCode(configDir: string, version: string): Promise<Finding[]> {
  const findings: Finding[] = [];
  const entry = await readIfPresent(path.join(configDir, 'plugins', 'oficina.js'));
  if (entry?.trim() !== OPENCODE_ENTRY.trim()) {
    findings.push({
      item: 'plugins/oficina.js',
      expected: 'the re-export of ai-office-host-opencode/v2',
      found: entry === undefined ? 'missing' : 'another file',
    });
  }
  for (const name of OPENCODE_PACKAGES) {
    const raw = await readIfPresent(path.join(configDir, 'node_modules', name, 'package.json'));
    const installed = raw === undefined ? 'not installed' : String((JSON.parse(raw) as { version?: string }).version);
    if (installed !== version) findings.push({ item: name, expected: version, found: installed });
  }
  return findings;
}
