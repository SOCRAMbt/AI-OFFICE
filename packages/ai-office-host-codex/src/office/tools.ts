/**
 * The office tools as Codex sees them: the core tools plus `oficina_join`,
 * `oficina_call` and `oficina_doctor`. Identity comes from the signed stamp of
 * the `pre-office` hook; roles are decided by the core policy.
 */
import { z } from 'zod';
import {
  buildTools,
  claimRunKey,
  ensureIndependentReviewer,
  findRunKey,
  isForeignRun,
  issueTicket,
  joinTicket,
  locateOffice,
  type OficinaTool,
  type Office,
  type OfficeState,
  type Ticket,
} from 'ai-office-core';
import {
  CALLER_KEY,
  createOffice,
  memberOf,
  missingBeats,
  readRegistry,
  refuseSeal,
  scriptHash,
  sessionKey,
  updateRegistry,
  type Caller,
  type Member,
} from './common.js';

/** What a subagent without a seat, or a session without a run of its own, can see. */
const OPEN = new Set(['oficina_board', 'oficina_status', 'oficina_doctor']);
/** Tools that lead to a launch: refused until every hook proved it runs. */
const NEEDS_HOOKS = new Set(['oficina_dispatch', 'oficina_call']);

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
  agentId: z.string().optional().describe('Office agent to bring in. Omit it for a review.'),
  cardId: z.string().describe('Card the call is about.'),
  purpose: z.enum(['review', 'help', 'rework']).describe('review = independent verdict · help = answer a help request · rework = fix a rejected card'),
  note: z.string().optional().describe('Extra context for the agent.'),
});

function hostTools(office: Office): Record<string, { description: string; args: z.ZodType }> {
  return {
    ...(buildTools(office, { isChildSession: (s) => s.startsWith('codex:') }) as Record<string, OficinaTool & { args: z.ZodType }>),
    oficina_join: {
      description: 'Subagents only: take your seat with the ticket in your prompt and get your briefing. Call it before anything else.',
      args: joinArgs,
    },
    oficina_call: {
      description: 'Coordinator only: bring an agent to review a submitted card, answer a help request or redo a rejected card.',
      args: callArgs,
    },
    oficina_doctor: {
      description: 'Check that the AI-OFFICE hooks run. Call it after oficina_plan and before the first oficina_dispatch.',
      args: z.object({}),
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

const enforcement = (missing: string[]): string =>
  missing.length === 0 ? 'enforcement: on' : `enforcement: off (hooks not seen in this session: ${missing.join(', ')})`;

function doctor(missing: string[]): ToolResult {
  return {
    text: [
      enforcement(missing),
      '',
      'To make every hook run once, in this turn:',
      '1. Run a harmless shell command, e.g. `git status`.',
      '2. Apply a patch that adds `.oficina/canary`. It MUST be denied; if it is written, the hooks are off.',
      '3. Launch one probe subagent with spawn_agent that only replies "ok".',
      '4. End the turn. Call oficina_dispatch in the next one.',
      'Hooks that never appear are untrusted or disabled: review them with /hooks.',
    ].join('\n'),
  };
}

const launchLine = (t: Pick<Ticket, 'id' | 'kind' | 'agentId' | 'cardId'>): string =>
  `- spawn_agent(agent_type="ai-office-${t.kind === 'work' ? 'worker' : 'reviewer'}", ` +
  `message="AI-OFFICE ticket ${t.id}. First call the oficina_join tool with this ticket: it returns your briefing.") ` +
  `# ${t.kind} ${t.cardId ?? ''} ${t.agentId}`;

const liveTickets = (state: OfficeState): Ticket[] =>
  Object.values(state.tickets ?? {}).filter((t) => t.runId === state.runId);

async function call(office: Office, args: z.infer<typeof callArgs>): Promise<ToolResult> {
  const state = await office.loadState();
  const card = state.cards[args.cardId];
  if (!card) return fail(`Unknown card: ${args.cardId}`);
  if (args.purpose === 'review' && card.state !== 'review') return fail(`${args.cardId} is ${card.state}; only a submitted card is reviewed.`);
  const agentId = args.purpose === 'review' ? await ensureIndependentReviewer(office, args.cardId) : args.agentId;
  if (!agentId) return fail(`purpose="${args.purpose}" needs an agentId.`);
  const roster = await office.loadRoster(state.runId);
  const entry = roster.agents[agentId];
  if (!entry || entry.canDelegate) return fail(`Unknown worker: ${agentId}. Roster: ${Object.keys(roster.agents).join(', ')}`);
  if (args.purpose === 'rework' && card.owner !== agentId) return fail(`${args.cardId} belongs to ${card.owner ?? 'nobody'}.`);

  const kind = args.purpose === 'rework' ? 'work' : args.purpose;
  const live = Object.entries((await readRegistry(office)).members).find(
    ([, m]) => m.agentId === agentId && m.cardId === args.cardId && m.kind === kind && m.runId === state.runId,
  );
  if (live) {
    await updateRegistry(office, (r) => {
      r.members[live[0]]!.blocks = 0;
    });
    return { text: `${agentId} already has a session. Resume it: send_input(target="${live[0]}", message="Office ${args.purpose} of ${args.cardId}. ${args.note ?? 'Check oficina_bus receive.'}")` };
  }
  const ticket = await issueTicket(office, {
    kind,
    agentId,
    cardId: args.cardId,
    prompt: [
      `You are ${entry.displayName}, office agent \`${agentId}\`. Read your role in ${entry.fichaPath} first.`,
      `## Card ${card.id}: ${card.title}`,
      'Acceptance criteria:',
      ...card.acceptance.map((a) => `- ${a}`),
      `Gate: ${card.gate}`,
      `Scope: ${card.scope.mayTouch.join(', ')}`,
      args.purpose === 'review'
        ? `Review it independently, read ${office.officeRel}/artifacts/${card.id}/ and record the verdict with oficina_review. You cannot edit files.`
        : args.purpose === 'help'
          ? 'Read oficina_bus receive and answer with oficina_mesa respond. You cannot edit files.'
          : 'The card was sent back. Read the review in its artifacts folder, fix exactly that, add evidence and submit again.',
      ...(args.note ? [args.note] : []),
    ].join('\n'),
  });
  return { text: `Ticket ready. Launch it now:\n${launchLine(ticket)}` };
}

async function join(office: Office, agent: string, ticketId: string): Promise<ToolResult> {
  const state = await office.loadState();
  const ticket = liveTickets(state).find((t) => t.id === ticketId);
  if (!ticket) return fail(`Unknown or already used ticket: ${ticketId}`);
  const seated = await memberOf(office, agent, false);
  if (seated && seated.agentId !== ticket.agentId) return fail(`This subagent already works as ${seated.agentId}.`);
  // Single use and current run are enforced by the engine.
  await joinTicket(office, sessionKey(agent), ticketId);
  await updateRegistry(office, (r) => {
    r.members[agent] = {
      agentId: ticket.agentId,
      cardId: ticket.cardId,
      kind: ticket.kind,
      runId: state.runId,
      blocks: 0,
      assisted: seated?.assisted ?? [],
    };
  });
  return {
    text: `Seated as ${ticket.agentId} (${ticket.kind}${ticket.cardId ? `, card ${ticket.cardId}` : ''}). Pass agentId="${ticket.agentId}" to the office tools.\n\n${ticket.prompt}`,
  };
}

export async function callTool(name: string, raw: unknown, options: { script: string }): Promise<ToolResult> {
  const input = { ...((raw ?? {}) as Record<string, unknown>) };
  const caller = input[CALLER_KEY] as Caller | undefined;
  delete input[CALLER_KEY];
  // Fail closed: without a signature there is no identity to trust.
  const refused = refuseSeal(caller, name);
  if (refused || !caller) return fail(refused!);

  const missing = missingBeats(caller.session, scriptHash(options.script));
  if (name === 'oficina_doctor') return doctor(missing);

  // One run per session: a second session plans its own instead of being refused.
  const project = locateOffice(caller.cwd) ?? caller.cwd;
  let runKey = await findRunKey(project, caller.session);
  if (!runKey && !caller.agent && name === 'oficina_plan') runKey = await claimRunKey(project, caller.session);
  const office = createOffice(project, runKey);
  await office.init();
  const def = hostTools(office)[name];
  if (!def) return fail(`Unknown tool: ${name}`);

  const state = await office.loadState();
  const coordinator = state.coordinator?.sessionId;
  // Only its own session and that session's subagents work a run (plan 03, D8). A
  // ticket read from disk by another session's subagent is worth nothing.
  if (!OPEN.has(name) && isForeignRun(state, caller.session)) {
    return fail('[OFICINA] this session has no run yet. Call oficina_plan to open your own; until then only the board and the status are open to you.');
  }

  let member: Member | undefined;
  if (caller.agent) {
    if (name === 'oficina_join') return join(office, caller.agent, joinArgs.parse(input).ticket);
    if (name === 'oficina_call') return fail('[OFICINA] oficina_call is for the coordinator.');
    member = await memberOf(office, caller.agent, true);
    if (!member && !OPEN.has(name)) return fail('Join first: call oficina_join with the ticket in your prompt.');
  } else {
    if (name === 'oficina_join') return fail('The coordinator does not join; only subagents do.');
    if (name === 'oficina_call' && coordinator !== caller.session) return fail('[OFICINA] plan the run first (oficina_plan).');
  }
  if (NEEDS_HOOKS.has(name) && missing.length > 0) {
    return fail(`${name} refused. ${enforcement(missing)}. Call oficina_doctor, then retry.`);
  }
  if (name === 'oficina_call') return call(office, callArgs.parse(input));

  const agentId = member?.agentId ?? 'build';
  // The schema decides whether this tool takes an agentId; the core policy has the last word.
  if ('agentId' in ((def.args as z.ZodObject).shape ?? {}) && !(name === 'oficina_stop' && input.action === 'release')) {
    input.agentId = agentId;
  }
  const parsed = def.args.safeParse(input);
  if (!parsed.success) return fail(z.prettifyError(parsed.error));
  const result = await (def as unknown as OficinaTool).execute(parsed.data as never, {
    directory: office.paths.projectRoot,
    sessionID: caller.agent ? sessionKey(caller.agent) : caller.session,
    agent: agentId,
  });

  let text = `${result.title}\n\n${result.output}`;
  if (result.title === 'No autorizado') return fail(text);
  if (name === 'oficina_status') text += `\n\n${enforcement(missing)}`;
  if (name === 'oficina_dispatch') {
    let state = await office.loadState();
    const reviewers: string[] = [];
    for (const id of state.order) {
      if (state.cards[id]?.owner) reviewers.push(`${id} → ${await ensureIndependentReviewer(office, id)}`);
    }
    state = await office.loadState();
    text += `\n\nIndependent reviewers: ${reviewers.join(', ') || 'none'}`;
    const tickets = liveTickets(state);
    if (tickets.length > 0) text += `\n\n## Launch these agents now\n${tickets.map(launchLine).join('\n')}`;
  }
  return { text };
}
