/**
 * The office as Antigravity reaches it. The hooks and the MCP server are
 * separate processes, so everything they share lives under `.oficina/`.
 */
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { Office, issueTicket, locateOffice, readJson, ticketSessionKey, writeJsonAtomic } from 'ai-office-core';

/** Injected by the PreToolUse hook; whatever the model sent is overwritten. */
export interface Caller {
  /** `conversationId` of the conversation that made the call. */
  session: string;
  /** `rootConversationId`; a subagent's differs from its own id. */
  root: string;
  /** Project the office lives in. */
  workspace: string;
  /** Names the one-use note the hook left on disk. Not a secret or a signature. */
  nonce: string;
}

export const CALLER_KEY = '__caller';
export const OFFICE_SERVER = 'ai-office_office';

/** Name the core trusts to deploy the first delegator. */
export const COORDINATOR = 'build';

/** `runKey` selects the run of one session (engine `findRunKey`); without it, the default run. */
export function createOffice(projectDir: string, runKey?: string): Office {
  return new Office({
    cwd: projectDir,
    runKey,
    agentsDir: path.join('.oficina', 'agents'),
    // Only Antigravity can start a subagent: the engine leaves a ticket and the
    // coordinator launches it with invoke_subagent.
    spawner: async ({ agentId, cardId, prompt }) => {
      if (!agentId) return false;
      const office = createOffice(projectDir, runKey);
      await office.init();
      const ticket = await issueTicket(office, { kind: 'work', agentId, cardId: cardId || null, prompt });
      return { id: ticketSessionKey(ticket.id) };
    },
  });
}

/** The project of an event: the workspace that already has an office, else the first one. */
export function projectOf(workspaces: string[], cwd: string): string {
  const starts = workspaces.length > 0 ? workspaces : [cwd];
  for (const start of starts) {
    const found = locateOffice(start);
    if (found) return found;
  }
  return starts[0]!;
}

/** Office id the coordinator reads the bus with. */
export async function coordinatorId(office: Office): Promise<string> {
  const roster = await office.loadRoster((await office.loadState()).runId);
  return Object.values(roster.agents).find((a) => a.canDelegate)?.id ?? COORDINATOR;
}

const stampFile = (workspace: string, nonce: string): string =>
  path.join(workspace, '.oficina', 'agy', 'stamps', `${nonce}.json`);

export async function stamp(workspace: string, session: string, root: string): Promise<Caller> {
  const nonce = randomUUID();
  await writeJsonAtomic(stampFile(workspace, nonce), { session, root });
  return { session, root, workspace, nonce };
}

/**
 * A call is trusted only if a note for it is on disk, and each note works once.
 * This rejects a missing, invented or replayed `__caller`. It is not proof that
 * the hook wrote it: the host runs hooks fail-open, so with them dead a model
 * that writes the note itself with its native tools passes as anyone.
 */
export async function redeem(caller: unknown): Promise<Caller | null> {
  const c = caller as Partial<Caller> | undefined;
  if (!c?.session || !c.root || !c.workspace || !/^[0-9a-f-]{36}$/.test(c.nonce ?? '')) return null;
  const file = stampFile(c.workspace, c.nonce!);
  const saved = await readJson<{ session: string; root: string }>(file);
  if (!saved.ok || saved.value.session !== c.session || saved.value.root !== c.root) return null;
  try {
    await rm(file);
  } catch {
    return null;
  }
  return c as Caller;
}
