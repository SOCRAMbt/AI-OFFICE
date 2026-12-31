/**
 * Claude Code identity registry, shared by the MCP server and the hooks.
 *
 * Both run as separate processes, so everything lives on disk under
 * `.oficina/cc/` and every mutation happens under a lock.
 */
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Office, withLock, readJson, writeJsonAtomic, exists, issueTicket, joinTicket, ticketSessionKey } from 'ai-office-core';
import type { OfficeState, SeatKind } from 'ai-office-core';

/** Where Claude Code offices materialize agents. `.opencode/` belongs to OpenCode. */
export const AGENTS_DIR = path.join('.oficina', 'agents');

/** Office identity of the main Claude Code session. */
export const COORDINATOR = 'build';

/** `work` edits inside its card scope; `review` and `help` are read-only. */
export type TicketKind = SeatKind;

export interface Ticket {
  id: string;
  kind: TicketKind;
  agentId: string;
  cardId: string | null;
  name: string;
  prompt: string;
}

export interface Member {
  agentId: string;
  cardId: string | null;
  kind: TicketKind;
  /** Run this member was seated in. */
  runId?: string;
  /** How many times SubagentStop already sent this agent back to work. */
  blocks: number;
  /** Bus message ids already pushed into its context. */
  notified: string[];
  /** Teammate cards this member was already sent to help with. */
  assisted?: string[];
  /** Who it wrote to since it was last sent to help. */
  sent?: string[];
  /** Times it was held back for not sending its findings. */
  nagged?: number;
}

export interface Registry {
  /** Claude Code session id of the coordinator. */
  coordinator: string | null;
  tickets: Record<string, Ticket>;
  /** Keyed by Claude Code `agent_id`. */
  members: Record<string, Member>;
  coordinatorNotified: string[];
  /** Stop-hook bookkeeping: blocks since the board last changed. */
  stop: { board: string; blocks: number };
}

const empty = (): Registry => ({
  coordinator: null,
  tickets: {},
  members: {},
  coordinatorNotified: [],
  stop: { board: '', blocks: 0 },
});

export const sessionKey = (ccAgentId: string): string => `cc:${ccAgentId}`;
export const ticketKey = ticketSessionKey;

/** Matches the line the coordinator passes as the `Agent` prompt. */
export const TICKET_PATTERN = /AI-OFFICE ticket (tk-[0-9a-f]{12})/;

export function createOffice(projectDir: string, runKey?: string): Office {
  return new Office({
    cwd: projectDir,
    runKey,
    agentsDir: AGENTS_DIR,
    // The server process cannot launch a subagent itself. It records a ticket;
    // the coordinator launches it with the Agent tool and the hook fills in
    // the briefing.
    spawner: async ({ agentName, prompt, agentId, cardId }) => {
      if (!agentId) return false;
      const office = createOffice(projectDir, runKey);
      await office.init();
      const ticket = await addTicket(office, {
        kind: 'work',
        agentId,
        cardId: cardId || null,
        name: agentName,
        prompt,
      });
      return { id: ticketKey(ticket.id) };
    },
  });
}

const registryFile = (office: Office): string => path.join(office.paths.officeDir, 'cc', 'registry.json');

export async function readRegistry(office: Office): Promise<Registry> {
  const result = await readJson<Registry>(registryFile(office));
  return result.ok ? { ...empty(), ...result.value } : empty();
}

/** True when this project already has a Claude Code office. Creates nothing. */
export function hasRegistry(office: Office): boolean {
  return exists(registryFile(office));
}

export async function updateRegistry<T>(office: Office, mutate: (registry: Registry) => T): Promise<T> {
  const file = registryFile(office);
  return withLock(`${file}.lock`, async () => {
    const registry = await readRegistry(office);
    const result = mutate(registry);
    await writeJsonAtomic(file, registry);
    return result;
  });
}

/**
 * Adds a ticket, replacing an unlaunched one for the same agent, card and kind.
 * The engine owns the ticket; the registry mirrors it for the Agent hook.
 */
export async function addTicket(office: Office, input: Omit<Ticket, 'id'>): Promise<Ticket> {
  const { name, ...request } = input;
  const issued = await issueTicket(office, request);
  const live = (await office.loadState()).tickets ?? {};
  return updateRegistry(office, (registry) => {
    // Tickets of a previous run are dead.
    for (const id of Object.keys(registry.tickets)) if (!live[id]) delete registry.tickets[id];
    const ticket: Ticket = { ...input, name, id: issued.id };
    registry.tickets[ticket.id] = ticket;
    return ticket;
  });
}

/** A member seated in an earlier run has no seat in this one. */
export const isStale = (member: Member, state: OfficeState): boolean =>
  member.runId !== undefined && member.runId !== state.runId;

/** Turns a ticket into a live member bound to a Claude Code subagent. */
export async function join(office: Office, ccAgentId: string, ticketId: string): Promise<Member> {
  const registry = await readRegistry(office);
  const state = await office.loadState();
  const seated = registry.members[ccAgentId];
  const existing = seated && !isStale(seated, state) ? seated : undefined;
  const ticket = registry.tickets[ticketId];
  if (existing) {
    if (!ticket) return existing;
    if (ticket.agentId !== existing.agentId) {
      throw new Error(`This subagent already works as ${existing.agentId}; it cannot take another identity.`);
    }
  }
  if (!ticket) throw new Error(`Unknown or already used ticket: ${ticketId}`);
  // Single use and current run are enforced by the engine.
  await joinTicket(office, sessionKey(ccAgentId), ticketId);
  return updateRegistry(office, (r) => {
    delete r.tickets[ticketId];
    const joined: Member = {
      agentId: ticket.agentId,
      cardId: ticket.cardId,
      kind: ticket.kind,
      runId: state.runId,
      blocks: 0,
      notified: existing?.notified ?? [],
      assisted: existing?.assisted ?? [],
    };
    r.members[ccAgentId] = joined;
    return joined;
  });
}

/** Re-binds a member whose slot was freed on stop (resumed with SendMessage). */
export async function ensureBound(office: Office, ccAgentId: string, member: Member): Promise<OfficeState> {
  const state = await office.loadState();
  if (isStale(member, state) || state.sessions[sessionKey(ccAgentId)]) return state;
  await office.runUnderLock(async (fresh) => {
    office.bindSession(fresh, sessionKey(ccAgentId), member.agentId, member.cardId, member.kind);
    await office.saveState(fresh);
  });
  return office.loadState();
}

/** Short signature of the board, to tell progress from a stuck loop. */
export function boardSignature(state: OfficeState): string {
  const cards = state.order.map((id) => `${id}:${state.cards[id]?.state}:${state.cards[id]?.attempts}`);
  return createHash('sha1').update(cards.join('|')).digest('hex');
}
