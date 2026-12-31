/**
 * Writing into folders the user also writes to. Nothing is replaced without a
 * backup, unless it is byte for byte what a previous install left there.
 */
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export type Json = Record<string, unknown>;

/** Lists, per plugin folder, the hash of every file the office wrote there. */
const OWNED = '.ai-office-files.json';
/** Folders that only hold code: what an older version left there must not run. */
const CODE_DIRS = ['hooks', 'mcp', 'scripts'];

export const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function invalid(file: string, problem: string): Error {
  return new Error(`${file} ${problem}. Fix or move it, then install again. Nothing was changed.`);
}

export async function readIfPresent(file: string): Promise<Buffer | undefined> {
  try {
    return await fs.readFile(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error(`Cannot read ${file}: ${(err as Error).message}. Nothing was changed.`);
  }
}

export function parseJsonObject(file: string, raw: Buffer): Json {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString('utf-8').replace(/^\uFEFF/, ''));
  } catch {
    throw invalid(file, 'is not valid JSON');
  }
  if (!isObject(parsed)) throw invalid(file, 'is not a JSON object');
  return parsed;
}

export const toJson = (value: unknown): Buffer => Buffer.from(JSON.stringify(value, null, 2) + '\n');

/**
 * Copies `file` to the first free `.bak`, `.bak.1`, ... and returns it. An
 * earlier backup is never overwritten; one with the same content is reused.
 */
export async function backup(file: string): Promise<string | undefined> {
  const current = await fs.readFile(file);
  for (let n = 0; ; n++) {
    const target = n === 0 ? `${file}.bak` : `${file}.bak.${n}`;
    try {
      await fs.copyFile(file, target, fs.constants.COPYFILE_EXCL);
      return target;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      if (current.equals(await fs.readFile(target))) return undefined;
    }
  }
}

/**
 * Temp file plus rename: a crash leaves the old file or the new one, never half
 * of one. A symlink keeps pointing where the user put it.
 */
export async function writeAtomic(file: string, content: Buffer): Promise<void> {
  const target = await fs.realpath(file).catch(() => file);
  const mode = await fs.stat(target).then((s) => s.mode, () => undefined);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const tmp = `${target}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmp, content, { flag: 'wx' });
    if (mode !== undefined) await fs.chmod(tmp, mode);
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rename(tmp, target);
        return;
      } catch (err) {
        // Windows: an editor or antivirus may hold the target for a moment.
        const code = (err as NodeJS.ErrnoException).code;
        if (attempt >= 5 || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) throw err;
        await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
      }
    }
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

/** Writes only when the content differs, after backing up what was there. */
export async function replaceFile(file: string, content: Buffer, backups: string[]): Promise<void> {
  const current = await readIfPresent(file);
  if (current?.equals(content)) return;
  if (current !== undefined) {
    const made = await backup(file);
    if (made) backups.push(made);
  }
  await writeAtomic(file, content);
}

/** Combines what the user has (`current`) with what this version ships. */
export type Merge = (file: string, current: Json | undefined, shipped: Json) => Json;

interface PlannedFile {
  rel: string;
  file: string;
  content: Buffer;
  current: Buffer | undefined;
  /** The user may have entries in it, so it is always backed up. */
  shared: boolean;
}

export interface PluginPlan {
  dest: string;
  files: PlannedFile[];
  owned: Record<string, string>;
  legacy: string[];
}

const sha = (content: Buffer): string => createHash('sha256').update(content).digest('hex');

/** Every file under `root/item`, as `/`-separated paths relative to `root`. */
async function filesOf(root: string, item: string): Promise<string[]> {
  const full = path.join(root, item);
  if (!(await fs.stat(full)).isDirectory()) return [item];
  const nested = await Promise.all((await fs.readdir(full)).map((name) => filesOf(root, `${item}/${name}`)));
  return nested.flat();
}

/** Reads and validates everything. Writes nothing, so a bad file aborts early. */
export async function planPlugin(
  pluginRoot: string,
  dest: string,
  items: readonly string[],
  merges: Record<string, Merge> = {},
  legacy: string[] = [],
): Promise<PluginPlan> {
  const ownedFile = path.join(dest, OWNED);
  const ownedRaw = await readIfPresent(ownedFile);
  const owned = (ownedRaw === undefined ? {} : parseJsonObject(ownedFile, ownedRaw)) as Record<string, string>;

  const files: PlannedFile[] = [];
  for (const item of items) {
    for (const rel of await filesOf(pluginRoot, item)) {
      const file = path.join(dest, rel);
      const source = await fs.readFile(path.join(pluginRoot, rel));
      const current = await readIfPresent(file);
      const merge = merges[rel];
      let content: Buffer = source;
      if (merge) {
        const before = current === undefined ? undefined : parseJsonObject(file, current);
        const after = merge(file, before, parseJsonObject(path.join(pluginRoot, rel), source));
        // Equal data keeps the user's own formatting.
        content = current !== undefined && isDeepStrictEqual(before, after) ? current : toJson(after);
      }
      files.push({ rel, file, content, current, shared: merge !== undefined });
    }
  }
  return { dest, files, owned, legacy };
}

export async function applyPlugin({ dest, files, owned, legacy }: PluginPlan): Promise<string[]> {
  const backups: string[] = [];
  const next: Record<string, string> = {};

  for (const { rel, file, content, current, shared } of files) {
    next[rel] = sha(content);
    if (current?.equals(content)) continue;
    if (current !== undefined && (shared || sha(current) !== owned[rel])) {
      const made = await backup(file);
      if (made) backups.push(made);
    }
    await writeAtomic(file, content);
  }

  // Code this version no longer ships. Only files the office owns are touched:
  // anything else in these folders is the user's.
  for (const rel of new Set([...Object.keys(owned), ...legacy])) {
    const parts = rel.split('/');
    // The list is a file in the user's folder: never follow it outside.
    if (next[rel] !== undefined || !CODE_DIRS.includes(parts[0] ?? '') || parts.includes('..') || rel.includes('\\')) {
      continue;
    }
    const file = path.join(dest, ...parts);
    const current = await readIfPresent(file);
    if (current === undefined) continue;
    if (sha(current) !== owned[rel]) {
      const made = await backup(file);
      if (made) backups.push(made);
    }
    await fs.rm(file);
  }

  const list = toJson(next);
  if (!(await readIfPresent(path.join(dest, OWNED)))?.equals(list)) {
    await writeAtomic(path.join(dest, OWNED), list);
  }
  return backups;
}

// ---------------------------------------------------------------------------
// Merges
// ---------------------------------------------------------------------------

/**
 * The exact commands any version of the office shipped. Anything else, however
 * similar the script name, is the user's.
 */
const OFFICE_COMMANDS = [
  /^node "\$\{PLUGIN_ROOT\}\/hooks\/desk\.mjs" --handler=[a-z-]+$/,
  /^node \.\/hooks\/desk\.mjs (PreToolUse|PostToolUse|PreInvocation|Stop)$/,
  /^node "\$\{PLUGIN_ROOT\}\/hooks\/session_start\.mjs"$/,
  /^node \$\{PLUGIN_ROOT\}\/hooks\/session_start\.mjs$/,
  /^node \.\/(hooks\/session_start|scripts\/session_start|scripts\/verify)\.mjs$/,
];

const isOfficeHook = (hook: unknown): boolean => {
  const command = isObject(hook) ? hook.command : undefined;
  return typeof command === 'string' && OFFICE_COMMANDS.some((shipped) => shipped.test(command));
};

/** The group without the office's hooks, or nothing when those were all it had. */
function withoutOffice(group: unknown): unknown[] {
  if (isOfficeHook(group)) return [];
  if (!isObject(group) || !Array.isArray(group.hooks)) return [group];
  const hooks = group.hooks.filter((hook) => !isOfficeHook(hook));
  if (hooks.length === group.hooks.length) return [group];
  return hooks.length === 0 ? [] : [{ ...group, hooks }];
}

function objectAt(file: string, parent: Json | undefined, key: string): Json {
  const value = parent?.[key];
  if (value === undefined) return {};
  if (!isObject(value)) throw invalid(file, `has a "${key}" entry that is not an object`);
  return value;
}

/** Shipped groups, plus the groups the user added to the same event. */
function mergeEvents(file: string, current: Json, shipped: Json): Json {
  const merged: Json = { ...current, ...shipped };
  for (const [event, groups] of Object.entries(current)) {
    if (!Array.isArray(groups)) continue;
    const mine = groups.flatMap(withoutOffice);
    const ours = shipped[event] ?? [];
    if (!Array.isArray(ours)) throw invalid(file, `has an unexpected "${event}" entry`);
    merged[event] = [...ours, ...mine];
    if ((merged[event] as unknown[]).length === 0) delete merged[event];
  }
  return merged;
}

/** Keeps other servers, and what the user added to the office server. */
export function mergeServers(server: string, args?: string[]): Merge {
  return (file, current, shipped) => {
    const mine = objectAt(file, current, 'mcpServers');
    const theirs = objectAt(file, shipped, 'mcpServers');
    return {
      ...current,
      mcpServers: {
        ...mine,
        [server]: {
          ...objectAt(file, mine, server),
          ...objectAt(file, theirs, server),
          ...(args ? { args } : {}),
        },
      },
    };
  };
}

/** Codex `hooks/hooks.json`: `{ hooks: { <event>: [groups] } }`. */
export const mergeCodexHooks: Merge = (file, current, shipped) => ({
  ...current,
  ...shipped,
  hooks: mergeEvents(file, objectAt(file, current, 'hooks'), objectAt(file, shipped, 'hooks')),
});

/** Antigravity `hooks.json`: `{ <name>: { enabled, <event>: [groups] } }`. */
export const mergeAntigravityHooks: Merge = (file, current, shipped) => {
  const mine = objectAt(file, current, 'ai-office');
  const office = mergeEvents(file, mine, objectAt(file, shipped, 'ai-office'));
  // A plugin the user turned off stays off.
  if (mine.enabled !== undefined) office.enabled = mine.enabled;
  return { ...current, 'ai-office': office };
};
