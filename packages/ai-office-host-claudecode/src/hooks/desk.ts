/**
 * The office desk inside Claude Code: identity, briefings, card scope, bus
 * delivery and "you are not done yet", all enforced by hooks.
 *
 * In a project without an office every event is a no-op that creates nothing.
 */
import path from 'node:path';
import { existsSync, readFileSync, realpathSync, writeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  CHANNELS,
  afterCall,
  analyzeShellCommand,
  checkCall,
  claimLaunch,
  findRunKey,
  isForeignRun,
  isRunOpen,
  locateOffice,
  type Card,
  type GuardCall,
  type Office,
  type OfficeState,
} from 'ai-office-core';
import {
  COORDINATOR,
  TICKET_PATTERN,
  boardSignature,
  createOffice,
  ensureBound,
  hasRegistry,
  isStale,
  readRegistry,
  sessionKey,
  updateRegistry,
  type Member,
  type Registry,
} from '../office/registry.js';
import { pickAssist, sendToAssist } from '../office/assist.js';
import { CALLER_KEY } from '../office/tools.js';
import { issueReceipt } from '../office/receipt.js';
// @ts-expect-error plain ESM hook script without types
import { aliveTasks, free, handle as agentLimits, isGone, retake } from '../../hooks/office.mjs';

export interface HookInput {
  hook_event_name: string;
  session_id: string;
  cwd?: string;
  transcript_path?: string;
  agent_id?: string;
  agent_type?: string;
  tool_name?: string;
  tool_use_id?: string;
  tool_input?: Record<string, unknown>;
  background_tasks?: Array<{ type: string; id?: string }>;
}

export type HookOutput = Record<string, unknown>;

const OFFICE_TOOL = /^mcp__plugin_ai-office_office__/;
const FILE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const SHELL = new Set(['Bash', 'PowerShell', 'Monitor']);
const AGENT = new Set(['Agent', 'Task']);
const MAX_MEMBER_BLOCKS = 3;
const MAX_STOP_BLOCKS = 10;
const CLOSED = new Set(['done', 'escalated', 'blocked_escalated']);
const BEING_WORKED = new Set(['todo', 'in_progress', 'rework']);
/**
 * A foreign MCP tool is read-only only if its name is a lowercase reading verb
 * plus words, none of which can chain or name a change. In doubt it is a write:
 * `query` runs arbitrary SQL, `resolve` and `check_out` change things.
 */
const MCP_READ = /^(get|list|read|search|find|view|describe)([_-][a-z0-9]+)*$/;
const MCP_WRITE =
  /(^|[_-])(and|or|then|write|create|update|delete|remove|purge|replace|save|set|add|insert|edit|move|rename|send|post|put|patch|run|exec|execute|apply|upload|deploy|resolve|checkout|lock|claim|mark)([_-]|$)/;

const pre = (extra: Record<string, unknown>): HookOutput => ({
  hookSpecificOutput: { hookEventName: 'PreToolUse', ...extra },
});
const deny = (reason: string): HookOutput =>
  pre({ permissionDecision: 'deny', permissionDecisionReason: `AI-OFFICE: ${reason}` });

export async function handle(input: HookInput, projectDir: string): Promise<HookOutput> {
  const event = input.hook_event_name;
  const tool = input.tool_name ?? '';

  // An agent taken for dead that acts again takes its slot back.
  if (event === 'PreToolUse' && input.agent_id) retake(input.session_id, input.agent_id);

  // Identity is stamped on every office call, office or not: it is what lets the
  // server trust the caller.
  if (event === 'PreToolUse' && OFFICE_TOOL.test(tool)) {
    const session = input.session_id;
    const agent = input.agent_id ?? null;
    // A launch is about to be reserved: give back the slots of stopped agents first.
    if (!agent && /oficina_(dispatch|call)$/.test(tool)) await reap(await openOffice(projectDir, session), input);
    const receipt = await issueReceipt({
      tool: tool.replace(OFFICE_TOOL, ''),
      toolUseId: input.tool_use_id ?? null,
      session,
      agent,
    });
    return pre({
      permissionDecision: 'allow',
      updatedInput: { ...input.tool_input, [CALLER_KEY]: { session, agent, receipt } },
    });
  }

  if (event === 'PostToolUse' && tool === 'TaskStop') {
    const stopped = String(input.tool_input?.task_id ?? '');
    free(input.session_id, (id: string) => id === stopped);
    const own = await openOffice(projectDir, input.session_id);
    if (own) await releaseSeats(own, (id) => id === stopped);
    return {};
  }

  const office = await openOffice(projectDir, input.session_id);
  if (event === 'SubagentStop') {
    // One program decides: the slot is freed only if the desk lets the agent go.
    const output = office ? await memberStop(office, input) : {};
    if (output.decision !== 'block') agentLimits(input);
    return output;
  }
  if (!office) return {};

  if (event === 'PreToolUse') {
    // Someone else's run never restricts this session; only its state is protected.
    const foreign = !office.runKey && (await office.loadState().then((s) => isForeignRun(s, input.session_id), () => false));
    if (AGENT.has(tool)) return foreign && !TICKET_PATTERN.test(String(input.tool_input?.prompt ?? '')) ? {} : brief(office, input);
    if (FILE_TOOLS.has(tool) || SHELL.has(tool)) return guard(office, input, foreign);
    if (tool.startsWith('mcp__')) return foreign ? {} : guardMcp(office, input);
    return {};
  }
  if (event === 'PostToolUse' || event === 'PostToolUseFailure') return deliver(office, input);
  if (event === 'Stop') {
    const alive = aliveTasks(input);
    // Only the run's coordinator lists all of its agents: another session's list says nothing.
    if (alive && (await office.loadState()).coordinator?.sessionId === input.session_id) {
      await releaseSeats(office, (id) => !alive.has(id));
    }
    return coordinatorStop(office, input);
  }
  return {};
}

/** Frees the seats of subagents that will never send SubagentStop. */
async function releaseSeats(office: Office, gone: (ccAgentId: string) => boolean): Promise<void> {
  const dead = (state: OfficeState) =>
    Object.entries(state.sessions)
      .filter(([key, seat]) => key.startsWith('cc:') && !seat.released && gone(key.slice(3)))
      .map(([key]) => key);
  if (dead(await office.loadState()).length === 0) return;
  await office.runUnderLock(async (state) => {
    for (const key of dead(state)) await office.retireSeat(state, key);
    await office.saveState(state);
  });
}

async function reap(office: Office | undefined, input: HookInput): Promise<void> {
  if (office) await releaseSeats(office, (id) => isGone(input.transcript_path, id));
}

/** This session's Claude Code office, or nothing. Looks only upwards and creates nothing. */
async function openOffice(projectDir: string, session: string): Promise<Office | undefined> {
  // Runs after every tool of every project, so the cheap test comes first.
  const root = locateOffice(projectDir);
  if (!root) return undefined;
  const runKey = await findRunKey(projectDir, session);
  const run = runKey ? path.join('runs', runKey) : '';
  if (!existsSync(path.join(root, '.oficina', run, 'cc', 'registry.json'))) return undefined;
  const office = createOffice(projectDir, runKey);
  return (await office.openExisting().catch(() => false)) && hasRegistry(office) ? office : undefined;
}

/** Replaces a ticket line with the full briefing, so the coordinator cannot alter it. */
async function brief(office: Office, input: HookInput): Promise<HookOutput> {
  await reap(office, input);
  const id = TICKET_PATTERN.exec(String(input.tool_input?.prompt ?? ''))?.[1];
  if (!id) {
    const state = await office.loadState();
    if (!isRunOpen(state) || state.halt) return {};
    return deny('the office run is open: launch agents only with a ticket (oficina_dispatch or oficina_call), or end the run with oficina_stop.');
  }
  const ticket = (await readRegistry(office)).tickets[id];
  if (!ticket) return deny(`ticket ${id} is unknown or already used. Get a new one with oficina_call.`);
  // Reserves the slot and refuses a ticket that is used, stale or over the limit.
  const claim = await claimLaunch(office, `AI-OFFICE ticket ${id}`);
  if (!claim.ok) return deny(claim.reason);
  const prompt = [
    `# AI-OFFICE ticket ${ticket.id}`,
    '',
    `FIRST: call mcp__plugin_ai-office_office__oficina_join with ticket="${ticket.id}" (use ToolSearch if it is not loaded). Until you join you cannot write anything.`,
    'The oficina_* tools named below are the mcp__plugin_ai-office_office__oficina_* tools.',
    `Your office agentId is \`${ticket.agentId}\`. Ask peers for help with oficina_bus / oficina_mesa instead of leaving your scope.`,
    '',
    ticket.prompt,
  ].join('\n');
  return pre({
    permissionDecision: 'allow',
    updatedInput: {
      ...input.tool_input,
      prompt,
      subagent_type: ticket.kind === 'work' ? 'ai-office:worker' : 'ai-office:reviewer',
    },
  });
}

interface Seat {
  member: Member;
  card: Card | undefined;
  state: OfficeState;
}

async function seatOf(office: Office, ccAgentId: string, bind = true): Promise<Seat | undefined> {
  const member = (await readRegistry(office)).members[ccAgentId];
  if (!member) return undefined;
  // Only an agent that is about to act takes a seat again. A late PostToolUse of a
  // finished agent must not, or its slot stays taken for good.
  const state = bind ? await ensureBound(office, ccAgentId, member) : await office.loadState();
  const cardId = state.sessions[sessionKey(ccAgentId)]?.cardId ?? member.cardId;
  // An agent of an earlier run keeps no card: card ids repeat between runs.
  const released = state.sessions[sessionKey(ccAgentId)]?.released;
  const card = cardId && !released && !isStale(member, state) ? state.cards[cardId] : undefined;
  return { member, card, state };
}

/** The host event as the engine guard sees it. */
function guardCall(input: HookInput, stale = false): GuardCall {
  const args = input.tool_input ?? {};
  const agent = input.agent_id;
  return {
    // An agent of an earlier run keeps no seat: card ids repeat between runs.
    sessionId: agent ? (stale ? `stale:${agent}` : sessionKey(agent)) : input.session_id,
    isChild: Boolean(agent),
    callId: input.tool_use_id ?? '',
    paths: FILE_TOOLS.has(input.tool_name ?? '')
      ? [args.file_path, args.notebook_path].filter((p): p is string => typeof p === 'string')
      : [],
    command: SHELL.has(input.tool_name ?? '') ? String(args.command ?? '') : undefined,
    cwd: input.cwd,
  };
}

async function guard(office: Office, input: HookInput, foreign: boolean): Promise<HookOutput> {
  const seat = input.agent_id ? await seatOf(office, input.agent_id) : undefined;
  const call = guardCall(input, seat ? isStale(seat.member, seat.state) : false);
  if (foreign) call.isChild = false;
  // A worker that has not joined has no scope yet, so it has no write access.
  if (!seat && input.agent_type === 'ai-office:worker') {
    if (call.paths.length > 0 || analyzeShellCommand(call.command ?? '').length > 0) {
      return deny('join the office first (oficina_join).');
    }
  }
  const verdict = await checkCall(office, call);
  return verdict.ok ? {} : deny(verdict.reason);
}

/** Other MCP servers write without going through the file tools (D10). */
async function guardMcp(office: Office, input: HookInput): Promise<HookOutput> {
  if (!input.agent_id) return {};
  const name = input.tool_name!.split('__').pop()!;
  if (MCP_READ.test(name) && !MCP_WRITE.test(name)) return {};
  if (!isRunOpen(await office.loadState()) && !(await seatOf(office, input.agent_id, false))) return {};
  return deny(`${input.tool_name} can change things the card guard cannot see. Use Write, Edit or the shell inside your scope.`);
}

/** A shell can write through an interpreter: compare the tree with the photo `checkCall` took. */
async function tripped(office: Office, input: HookInput, seat: Seat | undefined): Promise<string | undefined> {
  if (!SHELL.has(input.tool_name ?? '')) return undefined;
  const leaked = await afterCall(office, guardCall(input));
  if (leaked.length === 0) return undefined;
  // The engine adds a parenthesized note when the photo was cut short: it is not a file.
  const files = leaked.filter((entry) => !entry.startsWith('('));
  const notes = leaked.filter((entry) => entry.startsWith('(')).join(' ');
  if (files.length === 0) return `AI-OFFICE tripwire: ${notes}`;
  const list = files.join(', ');
  const cardId = seat?.card?.id;
  await office.bus.send(CHANNELS.peer, {
    from: seat?.member.agentId ?? String(input.agent_id),
    to: [COORDINATOR],
    kind: 'NOTICE',
    subject: cardId ?? '-',
    body: { outOfScope: list },
  });
  const where = cardId ? `card ${cardId}` : 'your scope';
  return `AI-OFFICE tripwire: that command changed files outside ${where}: ${list}. Revert them; the coordinator was told.${notes ? ` ${notes}` : ''}`;
}

const context = (event: string, text: string): HookOutput => ({
  hookSpecificOutput: { hookEventName: event, additionalContext: text },
});

async function unread(office: Office, agentId: string) {
  return office.bus.receive(agentId, [CHANNELS.peer, CHANNELS.command, CHANNELS.arch]);
}

/** Pushes new bus messages into whoever they are addressed to. */
async function deliver(office: Office, input: HookInput): Promise<HookOutput> {
  if (OFFICE_TOOL.test(input.tool_name ?? '')) return {};
  const registry = await readRegistry(office);
  const seat = input.agent_id ? await seatOf(office, input.agent_id, false) : undefined;
  const lines: string[] = [];
  if (input.agent_id) {
    const warning = await tripped(office, input, seat);
    if (warning) lines.push(warning);
  }
  const answer = () => (lines.length > 0 ? context(input.hook_event_name, lines.join('\n')) : {});
  if (input.agent_id && !seat) return answer();
  if (!input.agent_id && registry.coordinator !== input.session_id) return {};

  const agentId = seat?.member.agentId ?? COORDINATOR;
  const seen = new Set(seat ? seat.member.notified : registry.coordinatorNotified);
  const fresh = (await unread(office, agentId)).filter((m) => !seen.has(m.id) && m.from !== agentId);
  if (fresh.length > 0) {
    await updateRegistry(office, (r) => {
      const ids = fresh.map((m) => m.id);
      if (input.agent_id) r.members[input.agent_id]?.notified.push(...ids);
      else r.coordinatorNotified.push(...ids);
    });
    lines.push(
      `AI-OFFICE bus: ${fresh.length} new message(s) for ${agentId}: ` +
        fresh.map((m) => `[${m.kind}] from ${m.from} about ${m.subject || '-'} (id ${m.id})`).join('; ') +
        '. Read them with oficina_bus action=receive.',
    );
  }
  return answer();
}

/** What still keeps this member at the desk. */
async function owed(office: Office, seat: Seat): Promise<string[]> {
  const { member, card } = seat;
  const reasons: string[] = [];
  if (card && member.kind === 'work' && card.owner === member.agentId && ['todo', 'in_progress', 'rework'].includes(card.state)) {
    reasons.push(
      `card ${card.id} is ${card.state}: add evidence for each criterion (oficina_evidence) and hand it in (oficina_submit), or ask for help / escalate`,
    );
  }
  if (card && member.kind === 'review' && card.state === 'review' && !card.approval) {
    reasons.push(`card ${card.id} still has no verdict: record it with oficina_review`);
  }
  const asked = (await unread(office, member.agentId)).filter(
    (m) => (m.kind === 'HELP_REQUEST' || m.kind === 'QUESTION') && m.to.includes(member.agentId),
  );
  if (asked.length > 0) {
    reasons.push(`${asked.length} request(s) from peers are unanswered: oficina_bus receive, then oficina_mesa respond`);
  }
  return reasons;
}

async function memberStop(office: Office, input: HookInput): Promise<HookOutput> {
  if (!input.agent_id) return {};
  const seat = await seatOf(office, input.agent_id);
  if (!seat) return {};
  const reasons = await owed(office, seat);
  if (reasons.length > 0 && seat.member.blocks < MAX_MEMBER_BLOCKS) {
    await updateRegistry(office, (r) => {
      const member = r.members[input.agent_id!];
      if (member) member.blocks += 1;
    });
    return { decision: 'block', reason: `AI-OFFICE: you are not done. ${reasons.join('. ')}.` };
  }
  if (reasons.length === 0) {
    const helping = seat.state.cards[seat.member.assisted?.at(-1) ?? ''];
    const silent =
      helping?.owner &&
      BEING_WORKED.has(helping.state) &&
      !seat.state.halt &&
      !seat.member.sent?.some((to) => to === helping.owner || to === '*');
    if (silent && (seat.member.nagged ?? 0) < MAX_MEMBER_BLOCKS) {
      await updateRegistry(office, (r) => {
        const member = r.members[input.agent_id!];
        if (member) member.nagged = (member.nagged ?? 0) + 1;
      });
      return {
        decision: 'block',
        reason: `AI-OFFICE: you have sent ${helping.owner} nothing about card ${helping.id}. Send your findings with oficina_bus action=send to ["${helping.owner}"] subject="${helping.id}".`,
      };
    }
    const target = await pickAssist(office, seat.state, await readRegistry(office), seat.member);
    if (target) {
      await updateRegistry(office, (r) => {
        const member = r.members[input.agent_id!];
        if (!member) return;
        (member.assisted ??= []).push(target.card.id);
        member.sent = [];
        member.nagged = 0;
      });
      return { decision: 'block', reason: await sendToAssist(office, seat.member, target) };
    }
  }
  // Free the slot. The identity stays, so SendMessage can resume this agent.
  await office.runUnderLock(async (state) => {
    office.endSession(state, sessionKey(input.agent_id!));
    await office.saveState(state);
  });
  if (seat.card) await office.leases.release(seat.card.id, seat.member.agentId);
  return {};
}

export function openCards(state: OfficeState): Card[] {
  return state.order.map((id) => state.cards[id]!).filter((c) => c && !CLOSED.has(c.state));
}

async function coordinatorStop(office: Office, input: HookInput): Promise<HookOutput> {
  if (input.background_tasks?.some((t) => t.type === 'subagent')) return {};
  const registry: Registry = await readRegistry(office);
  if (registry.coordinator !== input.session_id) return {};
  const state = await office.loadState();
  const open = openCards(state);
  if (state.halt || open.length === 0) return {};
  const board = boardSignature(state);
  const blocks = registry.stop.board === board ? registry.stop.blocks : 0;
  if (blocks >= MAX_STOP_BLOCKS) return {};
  await updateRegistry(office, (r) => {
    r.stop = { board, blocks: blocks + 1 };
  });
  const next: Record<string, string> = {
    todo: 'launch its agent (oficina_dispatch, or oficina_call purpose="rework")',
    in_progress: 'check on its agent (oficina_mesa), resume it with oficina_call purpose="rework"',
    rework: 'oficina_call purpose="rework"',
    review: 'oficina_call purpose="review"',
    gate: 'oficina_gate',
    blocked: 'unblock it or oficina_escalate',
  };
  return {
    decision: 'block',
    reason: [
      `AI-OFFICE: the run "${state.objective}" has ${open.length} open card(s).`,
      ...open.map(
        (c) =>
          `- ${c.id} [${c.state}] ${c.title} (owner ${c.owner ?? '-'}, reviewer ${c.reviewer ?? '-'}): ${
            c.approval && c.state !== 'rework' ? 'oficina_gate' : (next[c.state] ?? 'see oficina_board')
          }`,
      ),
      'Continue, or use oficina_stop to halt the run if the user wants to stop.',
    ].join('\n'),
  };
}

const runDirectly = (() => {
  const script = process.argv[1] ?? '';
  // A symlinked or 8.3 install path must not turn the hook into a silent no-op.
  if (path.basename(script) === 'desk.mjs') return true;
  try {
    return realpathSync(script) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

/** A guarded call that cannot be checked is blocked; only exit 2 blocks. */
function failClosed(input: HookInput | undefined, projectDir: string): boolean {
  if (!input) return true;
  if (input.hook_event_name !== 'PreToolUse') return false;
  const tool = input.tool_name ?? '';
  if (OFFICE_TOOL.test(tool)) return true;
  const guarded = FILE_TOOLS.has(tool) || SHELL.has(tool) || AGENT.has(tool) || tool.startsWith('mcp__');
  return guarded && locateOffice(projectDir) !== null;
}

if (runDirectly) {
  let input: HookInput | undefined;
  let projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  try {
    input = JSON.parse(readFileSync(0, 'utf8')) as HookInput;
    projectDir = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
    const output = await handle(input, projectDir);
    // Synchronous on purpose: nothing may be lost in a buffer at exit.
    writeSync(1, JSON.stringify(output));
  } catch (error) {
    writeSync(2, `AI-OFFICE desk hook failed: ${(error as Error).message}`);
    // A crashed stop lets the agent go, so its slot must not stay taken.
    if (input?.hook_event_name === 'SubagentStop') agentLimits(input);
    process.exit(failClosed(input, projectDir) ? 2 : 1);
  }
}
