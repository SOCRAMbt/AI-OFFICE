/**
 * What the hooks and the MCP server share. Both are separate processes, so
 * everything lives on disk: the secret and the heartbeats in the plugin data
 * folder (outside the project), the seats under `.oficina/codex/`.
 */
import path from 'node:path';
import os from 'node:os';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Office, issueTicket, readJson, ticketSessionKey, withLock, writeJsonAtomic } from 'ai-office-core';
import type { OfficeState, SeatKind } from 'ai-office-core';

/** One entry of `hooks.json` each. Dispatch needs a live beat from all of them. */
export const HANDLERS = [
  'session-start',
  'pre-office',
  'pre-patch',
  'pre-shell',
  'pre-spawn',
  'post-tool',
  'subagent-start',
  'subagent-stop',
  'stop',
] as const;

export const CALLER_KEY = '__caller';

/** Stamped by the `pre-office` hook; whatever the model typed is overwritten. */
export interface Caller {
  session: string;
  agent: string | null;
  cwd: string;
  tool_use_id: string;
  mac: string;
}

const sha = (text: string | Buffer): string => createHash('sha256').update(text).digest('hex');

/**
 * Not `PLUGIN_DATA`: it is not verified that Codex exports it to the plugin's
 * MCP server, and both processes must read the same secret.
 */
export function dataDir(): string {
  return (
    process.env.AI_OFFICE_CODEX_DATA ||
    path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'ai-office')
  );
}

/** Creates `file` with `text` once. False when it already exists. */
function createOnce(file: string, text: string): boolean {
  mkdirSync(path.dirname(file), { recursive: true });
  try {
    writeFileSync(file, text, { flag: 'wx', mode: 0o600 });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
}

function mac(parts: unknown[]): string {
  const file = path.join(dataDir(), 'secret');
  createOnce(file, randomBytes(32).toString('hex'));
  return createHmac('sha256', readFileSync(file, 'utf8')).update(JSON.stringify(parts)).digest('hex');
}

function sameMac(given: unknown, parts: unknown[]): boolean {
  const expected = Buffer.from(mac(parts));
  const actual = Buffer.from(String(given ?? ''));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const sealed = (c: Omit<Caller, 'mac'>, tool: string): unknown[] => [c.session, c.agent, c.cwd, c.tool_use_id, tool];

export function seal(caller: Omit<Caller, 'mac'>, tool: string): Caller {
  return { ...caller, mac: mac(sealed(caller, tool)) };
}

/** Why the call is refused, or undefined. A seal is good for one call. */
export function refuseSeal(caller: Caller | undefined, tool: string): string | undefined {
  if (!caller?.session || !sameMac(caller.mac, sealed(caller, tool))) {
    return 'AI-OFFICE hooks did not sign this call, so the caller cannot be identified. Trust the plugin hooks (/hooks) and retry.';
  }
  const used = path.join(dataDir(), 'seen', sha(`${caller.session}\0${caller.tool_use_id}`));
  return createOnce(used, '') ? undefined : 'Replayed call: that signature was already used.';
}

export const scriptHash = (script: string): string => {
  try {
    return sha(readFileSync(script));
  } catch {
    return 'missing';
  }
};

const beatFile = (session: string, handler: string): string =>
  path.join(dataDir(), 'beats', sha(session).slice(0, 32), `${handler}.json`);

/** A handler proves it runs, for this session and with this bundle. */
export function beat(handler: string, session: string, hash: string): void {
  const file = beatFile(session, handler);
  const text = JSON.stringify({ handler, session_id: session, scriptHash: hash, mac: mac([handler, session, hash]) });
  try {
    if (readFileSync(file, 'utf8') === text) return;
  } catch {
    mkdirSync(path.dirname(file), { recursive: true });
  }
  writeFileSync(file, text, { mode: 0o600 });
}

export function missingBeats(session: string, hash: string): string[] {
  return HANDLERS.filter((handler) => {
    try {
      const found = JSON.parse(readFileSync(beatFile(session, handler), 'utf8')) as { mac?: unknown };
      return !sameMac(found.mac, [handler, session, hash]);
    } catch {
      return true;
    }
  });
}

/* ── Seats ─────────────────────────────────────────────────────────────────── */

export interface Member {
  agentId: string;
  cardId: string | null;
  kind: SeatKind;
  runId: string;
  /** Times SubagentStop already sent this agent back to work. */
  blocks: number;
  /** Teammate cards it was already sent to help with. */
  assisted: string[];
}

export interface Registry {
  /** Keyed by Codex `agent_id`. */
  members: Record<string, Member>;
  /** Bus message ids already pushed, by agent id or coordinator session. */
  notified: Record<string, string[]>;
  /** Sessions that already launched their probe subagent. */
  probed: string[];
  /** Stop bookkeeping: blocks since the board last changed. */
  stop: { board: string; blocks: number };
}

const empty = (): Registry => ({ members: {}, notified: {}, probed: [], stop: { board: '', blocks: 0 } });

const registryFile = (office: Office): string => path.join(office.paths.officeDir, 'codex', 'registry.json');

export async function readRegistry(office: Office): Promise<Registry> {
  const result = await readJson<Registry>(registryFile(office));
  return result.ok ? { ...empty(), ...result.value } : empty();
}

export function updateRegistry<T>(office: Office, mutate: (registry: Registry) => T): Promise<T> {
  const file = registryFile(office);
  return withLock(`${file}.lock`, async () => {
    const registry = await readRegistry(office);
    const result = mutate(registry);
    await writeJsonAtomic(file, registry);
    return result;
  });
}

export const sessionKey = (agent: string): string => `codex:${agent}`;

/** `runKey` selects the run of one session (engine `findRunKey`); without it, the default run. */
export function createOffice(projectDir: string, runKey?: string): Office {
  return new Office({
    cwd: projectDir,
    runKey,
    agentsDir: path.join('.oficina', 'agents'),
    // The server cannot launch a subagent. It issues a ticket; the coordinator
    // launches it with `spawn_agent` and the subagent joins with the ticket.
    spawner: async ({ prompt, agentId, cardId }) => {
      if (!agentId) return false;
      const office = createOffice(projectDir, runKey);
      await office.init();
      const ticket = await issueTicket(office, { kind: 'work', agentId, cardId: cardId || null, prompt });
      return { id: ticketSessionKey(ticket.id) };
    },
  });
}

/**
 * The member of `agent` in the current run. With `bind`, a member whose slot was
 * freed on stop takes it again (resumed with `send_input`).
 */
export async function memberOf(office: Office, agent: string, bind: boolean): Promise<Member | undefined> {
  const member = (await readRegistry(office)).members[agent];
  if (!member) return undefined;
  const state: OfficeState = await office.loadState();
  if (member.runId !== state.runId) return undefined;
  const seat = state.sessions[sessionKey(agent)];
  // A delivered worker keeps a released seat; a rework gives it its writes back.
  const reopened = seat?.released && ['todo', 'in_progress', 'rework'].includes(state.cards[member.cardId ?? '']?.state ?? '');
  if (bind && (!seat || reopened)) {
    await office.runUnderLock(async (fresh) => {
      office.bindSession(fresh, sessionKey(agent), member.agentId, member.cardId, member.kind);
      await office.saveState(fresh);
    });
  }
  return member;
}

const CLOSED = new Set(['done', 'escalated', 'blocked_escalated']);

export const openCards = (state: OfficeState) =>
  state.order.map((id) => state.cards[id]!).filter((c) => c && !CLOSED.has(c.state));
