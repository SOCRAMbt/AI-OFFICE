/**
 * The office tools as Antigravity sees them: the core tools plus `oficina_join`
 * and `oficina_call`. Roles and permissions are the core's (`buildTools`).
 */
import { z } from 'zod';
import {
  buildTools,
  claimRunKey,
  ensureIndependentReviewer,
  findRunKey,
  installedSkills,
  isForeignRun,
  issueTicket,
  joinTicket,
  renderSkillsSection,
  type Office,
  type OficinaTool,
  type SeatKind,
} from 'ai-office-core';
import { CALLER_KEY, COORDINATOR, coordinatorId, createOffice, redeem, type Caller } from './office.js';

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
  purpose: z
    .enum(['review', 'help', 'rework'])
    .describe('review = independent verdict · help = answer a help request · rework = fix a rejected card'),
  note: z.string().optional().describe('Extra context for the agent.'),
});

type Def = { description: string; args: z.ZodType };

function hostTools(office: Office, isChild: boolean): Record<string, Def> {
  return {
    ...(buildTools(office, { isChildSession: () => isChild }) as unknown as Record<string, Def>),
    oficina_join: {
      description: 'Subagents only: take your seat with the ticket in your prompt. Call it before any other tool.',
      args: joinArgs,
    },
    oficina_call: {
      description: 'Coordinator only: get the ticket to bring an agent in for a review, a help request or a rework.',
      args: callArgs,
    },
  };
}

export function listTools(projectDir: string): ToolSpec[] {
  return Object.entries(hostTools(createOffice(projectDir), false)).map(([name, def]) => {
    const schema = z.toJSONSchema(def.args, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
    delete schema.$schema;
    delete schema.additionalProperties;
    return { name, description: def.description, inputSchema: schema };
  });
}

const fail = (text: string): ToolResult => ({ text, isError: true });

/** What a session without a run of its own can see. */
const OPEN = new Set(['oficina_board', 'oficina_status', 'oficina_doctor']);

const badArgs = (name: string, error: z.ZodError): ToolResult =>
  fail(`${z.prettifyError(error)}\nFix the arguments and call ${name} again.`);

/** The exact call the coordinator has to make to seat a ticket. */
const launchLine = (t: { id: string; kind: SeatKind; agentId: string; cardId: string | null }): string =>
  `- ${t.kind} ${t.cardId ?? ''} ${t.agentId}: Prompt="AI-OFFICE ticket ${t.id}"`;

const LAUNCH_HEADER =
  '## Launch these agents now\nCall invoke_subagent with one entry per line below, at most as many at once as the run allows. The office fills in each briefing.';

async function join(office: Office, caller: Caller, ticket: string): Promise<ToolResult> {
  if (caller.session === caller.root) return fail('The coordinator does not join; only subagents do.');
  const current = (await office.loadState()).sessions[caller.session];
  const pending = (await office.loadState()).tickets?.[ticket];
  if (current && pending && current.agentId !== pending.agentId) {
    return fail(`This subagent already works as ${current.agentId}; it cannot take another identity.`);
  }
  const seat = await joinTicket(office, caller.session, ticket);
  let claim = '';
  // Seating a worker claims its card, so the board never shows work nobody started.
  if (seat.kind === 'work' && seat.cardId) {
    const state = await office.loadState();
    const card = state.cards[seat.cardId];
    if (card && (card.state === 'todo' || card.state === 'rework')) {
      const claimed = await office.claimCard(state, seat.agentId, seat.cardId, caller.session);
      if (!claimed.ok) claim = ` The card could not be claimed: ${claimed.reason}`;
    }
  }
  return {
    text: `Seated as ${seat.agentId} (${seat.kind}${seat.cardId ? `, card ${seat.cardId}` : ''}). Pass agentId="${seat.agentId}" to the office tools.${claim}`,
  };
}

async function call(office: Office, caller: Caller, args: z.infer<typeof callArgs>): Promise<ToolResult> {
  const state = await office.loadState();
  if (state.coordinator?.sessionId !== caller.session) return fail('[OFICINA] oficina_call: only the coordinator.');
  const card = state.cards[args.cardId];
  if (!card) return fail(`Unknown card: ${args.cardId}`);
  if (args.purpose === 'review' && card.state !== 'review') {
    return fail(`${args.cardId} is ${card.state}; only a submitted card is reviewed.`);
  }
  const agentId = args.purpose === 'review' ? await ensureIndependentReviewer(office, args.cardId) : args.agentId;
  if (!agentId) return fail(`purpose="${args.purpose}" needs an agentId.`);
  const roster = await office.loadRoster(state.runId);
  const entry = roster.agents[agentId];
  if (!entry || entry.canDelegate) return fail(`Unknown agent: ${agentId}. Roster: ${Object.keys(roster.agents).join(', ')}`);
  if (args.purpose === 'rework' && card.owner !== agentId) return fail(`${args.cardId} belongs to ${card.owner ?? 'nobody'}.`);

  const kind: SeatKind = args.purpose === 'rework' ? 'work' : args.purpose;
  const live = Object.entries(state.sessions).find(
    ([, s]) => s.agentId === agentId && s.cardId === args.cardId && (s.kind ?? 'work') === kind,
  );
  if (live) {
    return {
      text: `${agentId} already has a conversation. Wake it with send_message to conversation ${live[0]}: "Office ${args.purpose} of ${args.cardId}. ${args.note ?? 'Check oficina_bus receive and oficina_board.'}"`,
    };
  }

  const ticket = await issueTicket(office, {
    kind,
    agentId,
    cardId: args.cardId,
    prompt: [
      `You are ${entry.displayName}, office agent \`${agentId}\`. Your role definition is in ${entry.fichaPath}; read it first.`,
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
          : 'The card was sent back. Read the review in its artifacts folder, fix exactly that, add evidence and submit again.',
      ...(args.note ? ['', args.note] : []),
    ].join('\n'),
  });
  return { text: `Ticket ready.\n${LAUNCH_HEADER}\n${launchLine(ticket)}` };
}

export async function callTool(name: string, raw: unknown): Promise<ToolResult> {
  const input = { ...((raw ?? {}) as Record<string, unknown>) };
  const caller = await redeem(input[CALLER_KEY]);
  delete input[CALLER_KEY];
  // Fail closed: without the hook there is no identity to trust.
  if (!caller) return fail('AI-OFFICE hooks are not running, so the caller cannot be identified. Enable the plugin hooks and retry.');

  // One run per session: a second session plans its own instead of being refused.
  let runKey = await findRunKey(caller.workspace, caller.root);
  if (!runKey && caller.session === caller.root && name === 'oficina_plan') {
    runKey = await claimRunKey(caller.workspace, caller.root);
  }
  const office = createOffice(caller.workspace, runKey);
  await office.init();
  const def = hostTools(office, caller.session !== caller.root)[name];
  if (!def) return fail(`Unknown tool: ${name}`);

  if (!OPEN.has(name) && isForeignRun(await office.loadState(), caller.root)) {
    return fail('[OFICINA] this session has no run yet. Call oficina_plan to open your own; until then only the board and the status are open to you.');
  }
  if (name === 'oficina_join') {
    const args = joinArgs.safeParse(input);
    return args.success ? join(office, caller, args.data.ticket) : badArgs(name, args.error);
  }
  if (name === 'oficina_call') {
    const args = callArgs.safeParse(input);
    return args.success ? call(office, caller, args.data) : badArgs(name, args.error);
  }
  // The core lets any root conversation halt and then take over. Here the run
  // has one coordinator, and the model cannot hand that seat to another.
  if (name === 'oficina_stop') {
    const coordinator = (await office.loadState()).coordinator?.sessionId;
    if (coordinator && coordinator !== caller.session) return fail('[OFICINA] oficina_stop: only the coordinator.');
  }

  // The schema decides whether this tool takes an agentId; the core overrides it
  // with the seat's. On `release` it names the target, so it is left alone.
  if ('agentId' in ((def.args as z.ZodObject).shape ?? {}) && !(name === 'oficina_stop' && input.action === 'release')) {
    input.agentId = (await office.loadState()).sessions[caller.session]?.agentId ?? (await coordinatorId(office));
  }
  const parsed = def.args.safeParse(input);
  if (!parsed.success) return badArgs(name, parsed.error);
  const result = await (def as unknown as OficinaTool).execute(parsed.data as never, {
    directory: office.paths.projectRoot,
    sessionID: caller.session,
    agent: caller.session === caller.root ? COORDINATOR : ((input.agentId as string) ?? ''),
  });

  let text = `${result.title}\n\n${result.output}`;
  const state = await office.loadState();
  if (name === 'oficina_dispatch' && state.coordinator?.sessionId === caller.session) {
    const reviewers: string[] = [];
    for (const id of state.order) {
      if (state.cards[id]?.owner) reviewers.push(`${id} → ${await ensureIndependentReviewer(office, id)}`);
    }
    text += `\n\nIndependent reviewers: ${reviewers.join(', ') || 'none'}`;
    const tickets = Object.values(state.tickets ?? {}).filter((t) => t.runId === state.runId);
    if (tickets.length > 0) text += `\n\n${LAUNCH_HEADER}\n${tickets.map(launchLine).join('\n')}`;
  }
  return { text };
}
