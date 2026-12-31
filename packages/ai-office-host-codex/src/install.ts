/**
 * What an installer copies for the Codex plugin. Codex does not load agents from
 * a plugin, so the templates are also copied to the user's or the repo's agents
 * folder, without ever replacing a file the user owns or changed.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** Every entry of the package that makes up the plugin. */
export const PLUGIN_ITEMS = ['.codex-plugin', '.mcp.json', 'mcp', 'hooks', 'skills', 'agents'] as const;

const MANIFEST = '.ai-office-agents.json';

export function agentsDir(target: string, options: { home?: string; env?: NodeJS.ProcessEnv } = {}): string {
  const home = options.home ?? os.homedir();
  const env = options.env ?? process.env;
  if (path.resolve(target) !== path.resolve(home)) return path.join(target, '.codex', 'agents');
  return path.join(env.CODEX_HOME || path.join(home, '.codex'), 'agents');
}

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
/** Undefined only when the file does not exist: any other error must not look like "free to write". */
const read = (file: string): Promise<string | undefined> =>
  readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });

async function manifestOf(dest: string): Promise<Record<string, string>> {
  return JSON.parse((await read(path.join(dest, MANIFEST))) ?? '{}') as Record<string, string>;
}

export async function installAgents(pluginDir: string, dest: string): Promise<{ written: string[]; skipped: string[] }> {
  await mkdir(dest, { recursive: true });
  const owned = await manifestOf(dest);
  const written: string[] = [];
  const skipped: string[] = [];
  for (const name of (await readdir(path.join(pluginDir, 'agents'))).filter((f) => f.endsWith('.toml')).sort()) {
    const file = path.join(dest, `ai-office-${name}`);
    const text = await readFile(path.join(pluginDir, 'agents', name), 'utf8');
    const current = await read(file).catch(() => null);
    if (current === null || (current !== undefined && current !== text && sha(current) !== owned[path.basename(file)])) {
      skipped.push(file);
      continue;
    }
    // An identical file that was not ours stays the user's: uninstall keeps it.
    if (current === text) continue;
    await writeFile(file, text, 'utf8');
    owned[path.basename(file)] = sha(text);
    written.push(file);
  }
  await writeFile(path.join(dest, MANIFEST), JSON.stringify(owned, null, 2), 'utf8');
  return { written, skipped };
}

export async function uninstallAgents(dest: string): Promise<{ removed: string[] }> {
  const removed: string[] = [];
  for (const [name, hash] of Object.entries(await manifestOf(dest))) {
    const file = path.join(dest, path.basename(name));
    const current = await read(file).catch(() => undefined);
    if (current === undefined || sha(current) !== hash) continue;
    await rm(file);
    removed.push(file);
  }
  await rm(path.join(dest, MANIFEST), { force: true });
  return { removed: removed.sort() };
}
