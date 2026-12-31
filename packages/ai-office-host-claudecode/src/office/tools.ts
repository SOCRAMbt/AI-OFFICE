/**
 * The office tools as Claude Code sees them: the core tools plus `oficina_join`
 * and `oficina_call`, with identity and permissions decided by the caller the
 * hook reports, never by what the model typed.
 */
import { z } from 'zod';
import {
  authorizeTool,
  buildTools,
  claimRunKey,
  ensureIndependentReviewer,
  findRunKey,
  installedSkills,
  isForeignRun,
  renderSkillsSection,
  type OficinaTool,
  type Office,
} from 'ai-office-core';
import {
  COORDINATOR,
  addTicket,
  createOffice,
  ensureBound,
  isStale,
  join,
  readRegistry,
  sessionKey,
  updateRegistry,
  type Member,
  type TicketKind,
} from './registry.js';
import { consumeReceipt, type Caller } from './receipt.js';

export type { Caller } from './receipt.js';

export const CALLER_KEY = '__caller';

/** What a subagent can see before joining. */
const OPEN = new Set(['oficina_board', 'oficina_status']);

export interface ToolResult {
  text: string;
  isError?: boolean;
}

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const joinArgs = z.object({
  ticket: z.string().describe('The ticket id from your prompt, e.g. tk-0123456789ab.'),
});

const callArgs = z.object({
  agentId: z
    .string()
    .optional()
    .describe('Office agent to bring to the desk (see oficina_board). Omit it for a review: the assigned reviewer is used.'),
  cardId: z.string().describe('Card the call is about.'),
  purpose: z
    .enum(['review', 'help', 'rework'])
    .describe('review = independent verdict · help = answer a help request · rework = fix a rejected card'),
  note: z.string().optional().describe('Extra context for the agent.'),
});

function hostTools(office: Office): Record<string, { description: string; args: z.ZodType }> {
  return {
    // A subagent session is `cc:<agent_id>`; anything else is the main session.
    ...(buildTools(office, { isChildSession: (session) => session.startsWith('cc:'), hostAssists: true }) as Record<
      string,
      OficinaTool & { args: z.ZodType }
    >),
    oficina_join: {
      description:
        'Subagents only: take your seat at the office with the ticket in your prompt. Call it before any other tool.',
      args: joinArgs,
    },
    oficina_call: {
      description:
        'Coordinator only: bring an office agent to the desk to review a submitted card, answer a help request or redo a rejected card. Returns the exact Agent or SendMessage call to make.',
      args: callArgs,
    },
  };
}

export function listTools(projectDir: string): ToolSpec[] {
  return Object.entries(hostTools(createOffice(projectDir))).map(([name, def]) => {
    const schema = z.toJSONSchema(def.args, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
    delete schema.$schema;
    delete schema.additionalProperties;
    return { name, description: def.description, inputSchema: schema };
  });
}

const fail = (text: string): ToolResult => ({ text, isError: true });

/** The exact call the coordinator has to make to seat a ticket. */
function launchLine(ticket: { id: string; kind: TicketKind; agentId: string; cardId: string | null }): string {
  const type = ticket.kind === 'work' ? 'ai-office:worker' : 'ai-office:reviewer';
  return `- Agent(subagent_type="${type}", run_in_background=true, description="${ticket.kind} ${ticket.cardId ?? ''} ${ticket.agentId}", prompt="AI-OFFICE ticket ${ticket.id}")`;
}

async function launchList(office: Office): Promise<string> {
  const live = (await office.loadState()).tickets ?? {};
  const tickets = Object.values((await readRegistry(office)).tickets).filter((t) => live[t.id]);
  if (tickets.length === 0) return '';
  return [
    '',
    '## Launch these agents now',
    'Claude Code starts them; the office fills in each briefing. Launch at most as many at once as the run allows.',
    ...tickets.map(launchLine),
  ].join('\n');
}

async function call(office: Office, args: z.infer<typeof callArgs>): Promise<ToolResult> {
  const state = await office.loadState();
  const card = state.cards[args.cardId];
  if (!card) return fail(`Unknown card: ${args.cardId}`);
  if (args.purpose === 'review' && card.state !== 'review') {
    return fail(`${args.cardId} is ${card.state}; only a submitted card is reviewed.`);
  }
  const agentId = args.purpose === 'review' ? await ensureIndependentReviewer(office, args.cardId) : args.agentId;
  if (!agentId) return fail(`purpose="${args.purpose}" needs an agentId.`);
  const roster = await office.loadRoster(state.runId);
  const entry = roster.agents[agentId];
  if (!entry || agentId === COORDINATOR) {
    return fail(`Unknown agent: ${agentId}. Roster: ${Object.keys(roster.agents).join(', ')}`);
  }
  if (args.purpose === 'rework' && card.owner !== agentId) {
    return fail(`${args.cardId} belongs to ${card.owner ?? 'nobody'}.`);
  }

  const kind: TicketKind = args.purpose === 'rework' ? 'work' : args.purpose;
  const registry = await readRegistry(office);
  const live = Object.entries(registry.members).find(
    ([, m]) => m.agentId === agentId && m.cardId === args.cardId && m.kind === kind && !isStale(m, state),
  );
  if (live) {
    await updateRegistry(office, (r) => {
      const member = r.members[live[0]];
      if (member) member.blocks = 0;
    });
    return {
      text: `${agentId} already has a session. Resume it: SendMessage(to="${live[0]}", message="Office ${args.purpose} of ${args.cardId}. ${args.note ?? 'Check oficina_bus receive and oficina_board.'}")`,
    };
  }

  const ticket = await addTicket(office, {
    kind,
    agentId: agentId,
    cardId: args.cardId,
    name: entry.displayName,
    prompt: [
      `You are ${entry.displayName}, office agent \`${agentId}\`. Your full role definition is in ${entry.fichaPath}; read it first.`,
      '',
      `## Card ${card.id}: ${card.title}`,
      'Acceptance criteria:',
      ...card.acceptance.map((a) => `- ${a}`),
      `Gate: ${card.gate}`,
      `Scope: ${card.scope.mayTouch.join(', ')}`,
      '',
      renderSkillsSection(card, { capabilities: [] }, installedSkills(office.paths.projectRoot)),
      '',
      args.purpose === 'review'
        ? `Review it independently. Read the changed files and ${office.officeRel}/artifacts/${card.id}/, verify every criterion, then record the verdict with oficina_review. You cannot edit files.`
        : args.purpose === 'help'
          ? 'Read your messages with oficina_bus receive and answer the help request with oficina_mesa respond. You cannot edit files.'
          : 'The card was sent back. Read the review and the gate output in its artifacts folder, fix exactly that, add evidence and submit again.',
      ...(args.note ? ['', args.note] : []),
    ].join('\n'),
  });
  return { text: `Ticket ready. Launch it now:\n${launchLine(ticket)}` };
}

/**
 * Seats a main session as coordinator of its run. False only when the project's
 * run belongs to another session and this one has not planned its own.
 */
function seatCoordinator(office: Office, session: string): Promise<boolean> {
  return office.runUnderLock(async (state) => {
    const current = state.coordinator?.sessionId;
    if (current === session) return true;
    if (isForeignRun(state, session)) return false;
    state.coordinator = { sessionId: session, resumes: 0, notified: [] };
    if (current) {
      state.decisions.push({
        at: new Date(office.now()).toISOString(),
        cardId: '—',
        decision: 'takeover',
        reason: `coordinación tomada por ${session} (antes: ${current}, corrida terminada)`,
        actor: 'usuario',
      });
    }
    await office.saveState(state);
    return true;
  });
}

/**
 * The run a call works on. Subagents share their parent's session. A takeover
 * is always about the project's main run; a plan opens one if that is taken.
 */
async function runOf(projectDir: string, name: string, caller: Caller, args: Record<string, unknown>) {
  if (!caller.agent && name === 'oficina_stop' && args.action === 'takeover') return undefined;
  const own = await findRunKey(projectDir, caller.session);
  if (own || caller.agent || name !== 'oficina_plan') return own;
  return claimRunKey(projectDir, caller.session);
}

export async function callTool(projectDir: string, name: string, raw: unknown): Promise<ToolResult> {
  const input = { ...((raw ?? {}) as Record<string, unknown>) };
  const caller = input[CALLER_KEY] as Caller | undefined;
  delete input[CALLER_KEY];
  // Fail closed: without the hook there is no identity to trust.
  if (!caller?.session || !(await consumeReceipt(name, caller))) {
    return fail('AI-OFFICE hooks are not running, so the caller cannot be identified. Enable the plugin hooks (/hooks) and retry.');
  }

  const office = createOffice(projectDir, await runOf(projectDir, name, caller, input));
  await office.init();
  const def = hostTools(office)[name];
  if (!def) return fail(`Unknown tool: ${name}`);

  let member: Member | undefined;
  if (caller.agent) {
    if (name === 'oficina_join') {
      const { ticket } = joinArgs.parse(input);
      try {
        const joined = await join(office, caller.agent, ticket);
        // Seating a worker claims its card, so the board never shows work nobody started.
        let claim = '';
        if (joined.kind === 'work' && joined.cardId) {
          const state = await office.loadState();
          const card = state.cards[joined.cardId];
          if (card && (card.state === 'todo' || card.state === 'rework')) {
            const claimed = await office.claimCard(state, joined.agentId, joined.cardId, sessionKey(caller.agent));
            if (!claimed.ok) claim = ` The card could not be claimed: ${claimed.reason}`;
          }
        }
        return {
          text: `Seated as ${joined.agentId} (${joined.kind}${joined.cardId ? `, card ${joined.cardId}` : ''}). Pass agentId="${joined.agentId}" to the office tools.${claim}`,
        };
      } catch (error) {
        return fail((error as Error).message);
      }
    }
    member = (await readRegistry(office)).members[caller.agent];
    if (member && isStale(member, await office.loadState())) member = undefined;
    if (!member && !OPEN.has(name)) return fail('Join first: call oficina_join with the ticket in your prompt.');
    if (member) await ensureBound(office, caller.agent, member);
  } else {
    if (name === 'oficina_join') return fail('The coordinator does not join; only subagents do.');
    if (name === 'oficina_review') {
      return fail(
        'The coordinator cannot review: the verdict must come from an independent agent. Use oficina_call with purpose="review".',
      );
    }
    // Claude Code vouches for the main session (no agent_id). Each window
    // coordinates its own run. `oficina_stop` stays reachable: halt, then takeover.
    if (!OPEN.has(name) && name !== 'oficina_stop') {
      if (!(await seatCoordinator(office, caller.session))) {
        return fail(
          '[OFICINA] this session has no run here yet: call oficina_plan and it gets its own. ' +
            'Only to adopt the open run of a closed session: oficina_stop action="halt", then action="takeover".',
        );
      }
      if (name === 'oficina_plan' || name === 'oficina_dispatch') {
        await updateRegistry(office, (r) => {
          r.coordinator = caller.session;
          r.stop = { board: '', blocks: 0 };
        });
      }
    }
  }

  // Who may call what is the engine's table, the same one every host uses.
  const before = await office.loadState();
  const seat = caller.agent ? before.sessions[sessionKey(caller.agent)] : undefined;
  const authorized = authorizeTool(
    {
      kind: caller.agent ? (member?.kind ?? 'child') : before.coordinator?.sessionId === caller.session ? 'coordinator' : 'root',
      agentId: member?.agentId ?? null,
      cardId: seat?.cardId ?? member?.cardId ?? null,
    },
    name,
    input,
  );
  if (!authorized.ok) return fail(authorized.reason);
  const args = authorized.args;

  if (name === 'oficina_call') return call(office, callArgs.parse(args));

  const agentId = member?.agentId ?? COORDINATOR;
  // The schema decides whether this tool takes an agentId at all.
  if ('agentId' in ((def.args as z.ZodObject).shape ?? {})) args.agentId = agentId;

  const parsed = def.args.safeParse(args);
  if (!parsed.success) return fail(z.prettifyError(parsed.error));
  const result = await (def as unknown as OficinaTool).execute(parsed.data as never, {
    directory: office.paths.projectRoot,
    sessionID: caller.agent ? sessionKey(caller.agent) : caller.session,
    agent: agentId,
  });

  // A new run owes nothing to the previous one: its seats and tickets are gone.
  if (name === 'oficina_plan' && (await office.loadState()).runId !== before.runId) {
    await updateRegistry(office, (r) => {
      r.members = {};
      r.tickets = {};
      r.coordinatorNotified = [];
    });
  }

  // Remembered so a helper is not let go before it sent its findings.
  const wrote =
    (name === 'oficina_bus' && (args.action === 'send' || args.action === 'help')) ||
    (name === 'oficina_mesa' && args.action === 'respond');
  if (caller.agent && wrote) {
    const to = Array.isArray(args.to) ? args.to.map(String) : ['*'];
    await updateRegistry(office, (r) => {
      const sender = r.members[caller.agent!];
      if (sender) (sender.sent ??= []).push(...to);
    });
  }

  // The Stop hook follows the registry: keep it on whoever holds the seat now.
  if (!caller.agent && name === 'oficina_stop' && (await office.loadState()).coordinator?.sessionId === caller.session) {
    await updateRegistry(office, (r) => {
      r.coordinator = caller.session;
    });
  }

  let text = `${result.title}\n\n${result.output}`;
  if (name === 'oficina_dispatch') {
    const state = await office.loadState();
    const reviewers: string[] = [];
    for (const id of state.order) {
      if (state.cards[id]?.owner) reviewers.push(`${id} → ${await ensureIndependentReviewer(office, id)}`);
    }
    text += `\n\nIndependent reviewers: ${reviewers.join(', ') || 'none'}` + (await launchList(office));
  }
  return { text };
}
