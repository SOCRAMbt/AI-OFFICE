/**
 * Antigravity hook events translated to the core desk. No office rules live
 * here: identity, scope, tickets, Stop debts and the team rule are the core's.
 *
 * Event and response shapes follow https://antigravity.google/docs/hooks and are
 * not verified against a real host. Without an open run every event is a no-op
 * that creates nothing.
 */
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  CHANNELS,
  TICKET_PATTERN,
  afterCall,
  analyzeShellCommand,
  checkCall,
  claimLaunch,
  findRunKey,
  isForeignRun,
  isRunOpen,
  owed,
  pickAssist,
  readJson,
  sendToAssist,
  withLock,
  writeJsonAtomic,
  type GuardCall,
  type Office,
  type OfficeState,
  type SessionBinding,
} from 'ai-office-core';
import { CALLER_KEY, OFFICE_SERVER, coordinatorId, createOffice, projectOf, stamp } from '../desk/office.js';

export interface HookEvent {
  conversationId?: string;
  rootConversationId?: string;
  parentConversationId?: string;
  workspacePaths?: string[];
  cwd?: string;
  hookEventName?: string;
  toolCall?: { id?: string; name?: string; args?: Record<string, unknown> };
  terminationReason?: string;
  error?: unknown;
  fullyIdle?: boolean;
}

export type HookOutput = Record<string, unknown>;

const EAGER_PREFIX = `mcp_${OFFICE_SERVER}_`;
// Tool names the installed app 2.36 records in its transcripts; `code_action`
// is the step type the docs say matchers may see for the same writes.
const WRITE_TOOLS = new Set([
  'write_file', 'edit_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content', 'code_action',
]);
const LAUNCH_TOOLS = new Set(['invoke_subagent', 'define_subagent']);
/** Everything else a member calls is unclassified, so it is denied. */
const HARMLESS = new Set([
  'read_file', 'view_file', 'list_dir', 'grep_search', 'find_by_name', 'read_url_content',
  'search_web', 'send_message', 'manage_task',
]);
const PATH_KEY = /^(path|file_?path|target_?file|target_?path|absolute_?path|file_?name)$/i;
const MAX_MEMBER_BLOCKS = 3;
const MAX_STOP_BLOCKS = 10;
const CLOSED = new Set(['done', 'escalated', 'blocked_escalated']);

const deny = (reason: string): HookOutput => ({ decision: 'deny', reason: `AI-OFFICE: ${reason}` });

const workspacesOf = (event: HookEvent): string[] =>
  (event.workspacePaths ?? []).filter((p): p is string => typeof p === 'string' && p !== '');

const isChild = (event: HookEvent): boolean =>
  Boolean(event.rootConversationId) && event.rootConversationId !== event.conversationId;

/** A subagent works in the run of the conversation that launched it. */
const mainSession = (event: HookEvent): string =>
  event.rootConversationId || event.parentConversationId || event.conversationId || '';

/** The office of the event's session, or nothing when the project has none. */
async function openOffice(event: HookEvent): Promise<Office | undefined> {
  const project = projectOf(workspacesOf(event), event.cwd || process.cwd());
  const office = createOffice(project, await findRunKey(project, mainSession(event)));
  return (await office.openExisting()) ? office : undefined;
}

/** The app records some string arguments JSON-encoded; the guard needs the value. */
function decoded(value: unknown): unknown {
  if (typeof value !== 'string' || !value.startsWith('"') || !value.endsWith('"')) return value;
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === 'string' ? parsed : value;
  } catch {
    return value;
  }
}

export async function handle(name: string, raw: HookEvent): Promise<HookOutput> {
  const args = raw.toolCall?.args;
  const event: HookEvent = args
    ? { ...raw, toolCall: { ...raw.toolCall, args: Object.fromEntries(Object.entries(args).map(([k, v]) => [k, decoded(v)])) } }
    : raw;
  if (name === 'PreToolUse') return preTool(event);
  if (name === 'PostToolUse') return postTool(event);
  if (name === 'PreInvocation') return preInvocation(event);
  if (name === 'Stop') return stop(event);
  return {};
}

/* ── PreToolUse ─────────────────────────────────────────────────────────── */

/** Stamps the caller on office calls; `undefined` when the call is not ours. */
async function sealed(event: HookEvent): Promise<HookOutput | undefined> {
  const { name = '', args = {} } = event.toolCall ?? {};
  const lazy = name === 'call_mcp_tool' && args.ServerName === OFFICE_SERVER;
  if (!lazy && !name.startsWith(EAGER_PREFIX)) return undefined;
  if (!event.conversationId) return deny('the event has no conversationId, so the caller cannot be identified.');
  const caller = await stamp(
    projectOf(workspacesOf(event), event.cwd || process.cwd()),
    event.conversationId,
    event.rootConversationId || event.conversationId,
  );
  if (!lazy) return { decision: 'allow', overwrite: { [CALLER_KEY]: caller } };
  const text = typeof args.Arguments === 'string';
  const inner = text ? (JSON.parse((args.Arguments as string) || '{}') as object) : (args.Arguments as object | undefined);
  const next = { ...inner, [CALLER_KEY]: caller };
  return { decision: 'allow', overwrite: { Arguments: text ? JSON.stringify(next) : next } };
}

function guardCall(event: HookEvent): GuardCall {
  const { id = 'call', name = '', args = {} } = event.toolCall ?? {};
  const paths = WRITE_TOOLS.has(name)
    ? Object.entries(args).filter(([k, v]) => PATH_KEY.test(k) && typeof v === 'string').map(([, v]) => v as string)
    : [];
  const command = name === 'run_command' ? String(args.CommandLine ?? args.command ?? '') : undefined;
  const cwd = [args.Cwd, args.cwd, event.cwd].find((c): c is string => typeof c === 'string' && c !== '');
  return { sessionId: event.conversationId ?? '', isChild: isChild(event), callId: id, paths, command, cwd };
}

/** Antigravity's user config: outside the project, so the core guard cannot name it. */
function inHostHome(target: string, cwd: string): boolean {
  const expanded = target.replace(/^~(?=$|[/\\])/, os.homedir());
  const relative = path.relative(path.join(os.homedir(), '.gemini'), path.resolve(cwd, expanded));
  return !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * A command that writes and names `.gemini`, resolves a target inside it or runs
 * there. Matched broadly: nothing outside the project can be checked afterwards.
 */
function shellWritesHostHome(command: string, cwd: string): boolean {
  const writes = analyzeShellCommand(command);
  if (writes.length === 0) return false;
  return /\.gemini\b/i.test(command) || inHostHome('.', cwd) || writes.some((w) => w.target && inHostHome(w.target, cwd));
}

async function preTool(event: HookEvent): Promise<HookOutput> {
  const ours = await sealed(event);
  if (ours) return ours;

  const name = event.toolCall?.name;
  if (!name) return deny('the event names no tool.');
  const office = await openOffice(event);
  if (!office) return {};

  const call = guardCall(event);
  if (WRITE_TOOLS.has(name) || name === 'run_command') {
    let state: OfficeState | undefined;
    try {
      state = await office.loadState();
    } catch {
      // The core guard decides what a corrupt state allows.
    }
    // A bystander is nobody's member; office state and host config stay protected.
    if (state && isBystander(state, event)) call.isChild = false;
    const member = state ? Boolean(state.sessions[call.sessionId]) || (call.isChild && isRunOpen(state)) : false;
    if (name === 'run_command' && !call.command && member) return deny('I cannot read that command, so it does not run.');
    if (WRITE_TOOLS.has(name) && call.paths.length === 0 && member) {
      return deny('I cannot read which file that writes, so it does not run.');
    }
    const cwd = call.cwd ?? office.paths.projectRoot;
    if (
      state &&
      isRunOpen(state) &&
      (call.paths.some((p) => inHostHome(p, cwd)) || (call.command && shellWritesHostHome(call.command, cwd)))
    ) {
      return deny('~/.gemini is host configuration and is protected.');
    }
    const verdict = await checkCall(office, call);
    return verdict.ok ? {} : { decision: 'deny', reason: `AI-OFFICE: ${verdict.reason}` };
  }

  let state: OfficeState;
  try {
    state = await office.loadState();
  } catch (error) {
    // Reading stays possible, so a corrupt state can be repaired.
    if (HARMLESS.has(name)) return {};
    return deny(`the office state cannot be read: ${(error as Error).message}`);
  }
  if (!isRunOpen(state) || isBystander(state, event)) return {};
  const member = Boolean(state.sessions[call.sessionId]) || call.isChild;
  if (LAUNCH_TOOLS.has(name)) {
    if (member) return deny('only the coordinator launches agents. Ask peers through oficina_bus.');
    if (name === 'define_subagent') return deny('the run is open: agents come from oficina_dispatch or oficina_call.');
    return launch(office, event.toolCall!.args ?? {});
  }
  if (member && !HARMLESS.has(name)) return deny(`${name} is not allowed to an office member.`);
  return {};
}

/** A session that is not part of the open run: that run's rules do not bind it. */
const isBystander = (state: OfficeState, event: HookEvent): boolean =>
  isForeignRun(state, mainSession(event)) && !state.sessions[event.conversationId ?? ''];

/** Every entry needs a ticket; all of them are reserved or none is. */
async function launch(office: Office, args: Record<string, unknown>): Promise<HookOutput> {
  // The argument shape of invoke_subagent is not documented: a list of entries
  // under any key, or a single entry.
  let list = args;
  if (typeof args.Subagents === 'string') {
    try {
      list = { ...args, Subagents: JSON.parse(args.Subagents) as unknown };
    } catch {
      return deny('invoke_subagent: Subagents is not valid JSON. Send it as a list of entries.');
    }
  }
  const key = Object.keys(list).find((k) => Array.isArray(list[k]));
  const entries = (key ? list[key] : [list]) as Array<Record<string, unknown>>;
  const claimed: string[] = [];
  const launched: Array<Record<string, unknown>> = [];
  const refuse = async (reason: string): Promise<HookOutput> => {
    if (claimed.length > 0) await unclaim(office, claimed);
    return deny(reason);
  };

  for (const entry of entries) {
    const id = TICKET_PATTERN.exec(String(entry?.Prompt ?? ''))?.[1];
    if (!id) return refuse('launch agents only with a ticket (oficina_dispatch or oficina_call), or end the run with oficina_stop.');
    if (entry.Workspace === 'branch') return refuse('Workspace "branch" would split the office in two. Use "inherit".');
    const claim = await claimLaunch(office, `AI-OFFICE ticket ${id}`);
    if (!claim.ok) return refuse(claim.reason);
    claimed.push(id);
    launched.push({
      ...entry,
      TypeName: claim.ticket.kind === 'work' ? 'ai-office-worker' : 'reviewer',
      Workspace: 'inherit',
      Prompt: [
        `# AI-OFFICE ticket ${id}`,
        '',
        `FIRST: call the MCP tool oficina_join of server ${OFFICE_SERVER} with ticket="${id}". Until you join you cannot write anything.`,
        'The oficina_* tools named below are tools of that server.',
        `Your office agentId is \`${claim.ticket.agentId}\`. Ask peers for help with oficina_bus / oficina_mesa instead of leaving your scope.`,
        '',
        claim.briefing,
      ].join('\n'),
    });
  }
  return { decision: 'allow', overwrite: key ? { [key]: launched } : launched[0] };
}

const unclaim = (office: Office, ids: string[]): Promise<void> =>
  office.runUnderLock(async (state) => {
    for (const id of ids) {
      delete state.tickets?.[id]?.claimedAt;
      delete state.reservationLedger?.[`launch:${id}`];
    }
    await office.saveState(state);
  });

/* ── PostToolUse ────────────────────────────────────────────────────────── */

/** Tripwire: PostToolUse cannot inject text, so the warning travels by bus. */
async function postTool(event: HookEvent): Promise<HookOutput> {
  if (event.toolCall?.name !== 'run_command') return {};
  const office = await openOffice(event);
  if (!office) return {};
  const leaked = await afterCall(office, guardCall(event));
  const seat = (await office.loadState()).sessions[event.conversationId ?? ''];
  if (leaked.length > 0 && seat) {
    await office.bus.send(CHANNELS.peer, {
      from: 'oficina',
      to: [seat.agentId, await coordinatorId(office)],
      kind: 'NOTICE',
      subject: seat.cardId ?? '',
      body: { outOfScope: leaked, fix: 'Revert them: the card cannot close until you do.' },
    });
  }
  return {};
}

/* ── PreInvocation ──────────────────────────────────────────────────────── */

const unread = (office: Office, agentId: string) =>
  office.bus.receive(agentId, [CHANNELS.peer, CHANNELS.command, CHANNELS.arch]);

/** Pushes new bus messages into whoever is about to think. */
async function preInvocation(event: HookEvent): Promise<HookOutput> {
  const office = await openOffice(event);
  if (!office) return {};
  const id = event.conversationId ?? '';
  const state = await office.loadState();
  const seat = state.sessions[id];
  const coordinator = !seat && state.coordinator?.sessionId === id;
  if (!seat && !coordinator) return {};

  const agentId = seat?.agentId ?? (await coordinatorId(office));
  const seen = new Set((seat ? seat.notified : state.coordinator!.notified) ?? []);
  const fresh = (await unread(office, agentId)).filter((m) => !seen.has(m.id) && m.from !== agentId);
  // A finished worker woken by send_message takes its slot again.
  if (fresh.length === 0 && !seat?.released) return {};
  await office.runUnderLock(async (latest) => {
    const ids = fresh.map((m) => m.id);
    const binding = latest.sessions[id];
    if (binding) {
      delete binding.released;
      binding.notified = [...(binding.notified ?? []), ...ids];
    } else {
      latest.coordinator?.notified.push(...ids);
    }
    await office.saveState(latest);
  });
  if (fresh.length === 0) return {};
  return {
    // `InjectedStep.systemMessage` is a message, not a string: a string is not parsed.
    injectSteps: [
      {
        systemMessage: {
          systemMessage:
            `AI-OFFICE bus: ${fresh.length} new message(s) for ${agentId}: ` +
            fresh.map((m) => `[${m.kind}] from ${m.from} about ${m.subject || '-'} (id ${m.id})`).join('; ') +
            '. Read them with oficina_bus action=receive.',
        },
      },
    ],
  };
}

/* ── Stop ───────────────────────────────────────────────────────────────── */

async function stop(event: HookEvent): Promise<HookOutput> {
  if (event.terminationReason === 'USER_CANCELED' || event.error) return {};
  const office = await openOffice(event);
  if (!office) return {};
  const id = event.conversationId ?? '';
  const state = await office.loadState();
  if (state.halt) return {};
  const seat = state.sessions[id];
  if (seat) return memberStop(office, state, id, seat);
  if (state.coordinator?.sessionId !== id || event.fullyIdle === false) return {};
  return coordinatorStop(office, state);
}

const keepGoing = (reason: string): HookOutput => ({ decision: 'continue', reason });

const editSeat = (office: Office, id: string, edit: (seat: SessionBinding) => void): Promise<void> =>
  office.runUnderLock(async (state) => {
    const seat = state.sessions[id];
    if (!seat) return;
    edit(seat);
    await office.saveState(state);
  });

async function memberStop(office: Office, state: OfficeState, id: string, seat: SessionBinding): Promise<HookOutput> {
  const reasons = await owed(office, state, seat);
  if (reasons.length > 0 && (seat.blocks ?? 0) < MAX_MEMBER_BLOCKS) {
    await editSeat(office, id, (s) => { s.blocks = (s.blocks ?? 0) + 1; });
    return keepGoing(`AI-OFFICE: you are not done. ${reasons.join('. ')}.`);
  }
  if (reasons.length === 0) {
    const target = await pickAssist(office, state, seat);
    if (target) {
      await editSeat(office, id, (s) => { (s.assisted ??= []).push(target.card.id); });
      return keepGoing(await sendToAssist(office, seat, target));
    }
  }
  // Free the slot. The seat stays, so send_message can wake the same worker.
  // The core retires a delivered worker to a helper; an unfinished one keeps its role.
  const card = seat.cardId ? state.cards[seat.cardId] : undefined;
  if (card?.state === 'review' || card?.state === 'done') {
    await office.runUnderLock(async (fresh) => {
      office.retireSeat(fresh, id);
      await office.saveState(fresh);
    });
  } else {
    await editSeat(office, id, (s) => { s.released = true; });
  }
  if (seat.cardId) await office.leases.release(seat.cardId, seat.agentId);
  return {};
}

const NEXT: Record<string, string> = {
  todo: 'launch its agent (oficina_dispatch, or oficina_call purpose="rework")',
  in_progress: 'check on its agent (oficina_mesa)',
  rework: 'oficina_call purpose="rework"',
  review: 'oficina_call purpose="review"',
  gate: 'oficina_gate',
  blocked: 'unblock it or oficina_escalate',
};

async function coordinatorStop(office: Office, state: OfficeState): Promise<HookOutput> {
  const open = state.order.map((id) => state.cards[id]!).filter((c) => c && !CLOSED.has(c.state));
  if (open.length === 0) return {};
  // The cap counts stops without progress on the board, across hook processes.
  const board = createHash('sha1')
    .update(state.order.map((id) => `${id}:${state.cards[id]?.state}:${state.cards[id]?.attempts}`).join('|'))
    .digest('hex');
  const file = path.join(office.paths.officeDir, 'agy', 'stop.json');
  const blocked = await withLock(`${file}.lock`, async () => {
    const saved = await readJson<{ board: string; blocks: number }>(file);
    const blocks = saved.ok && saved.value.board === board ? saved.value.blocks : 0;
    if (blocks >= MAX_STOP_BLOCKS) return false;
    await writeJsonAtomic(file, { board, blocks: blocks + 1 });
    return true;
  });
  if (!blocked) return {};
  const lines = open.map((c) => {
    const idle = Object.entries(state.sessions).find(([, s]) => s.released && s.cardId === c.id && s.agentId === c.owner);
    const next =
      idle && ['todo', 'in_progress', 'rework'].includes(c.state)
        ? `its worker is idle: send_message to conversation ${idle[0]}`
        : c.approval && c.state !== 'rework'
          ? 'oficina_gate'
          : (NEXT[c.state] ?? 'see oficina_board');
    return `- ${c.id} [${c.state}] ${c.title} (owner ${c.owner ?? '-'}, reviewer ${c.reviewer ?? '-'}): ${next}`;
  });
  return keepGoing(
    [
      `AI-OFFICE: the run "${state.objective}" has ${open.length} open card(s).`,
      ...lines,
      'Continue, or use oficina_stop to halt the run if the user wants to stop.',
    ].join('\n'),
  );
}

/* ── Process entry ──────────────────────────────────────────────────────── */

/**
 * The host treats a crashed or slow hook as permission, so this one always
 * answers with exit 0 before the host's timeout, and denies when in doubt.
 */
async function main(): Promise<void> {
  let name = process.argv[2] ?? '';
  let output: HookOutput;
  try {
    const limit = Number(process.env.AI_OFFICE_HOOK_TIMEOUT_MS ?? 8000);
    const event = JSON.parse(readFileSync(0, 'utf8')) as HookEvent;
    name ||= event.hookEventName ?? '';
    if (limit <= 0) throw new Error('timed out');
    output = await Promise.race([
      handle(name, event),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timed out')), limit).unref()),
    ]);
  } catch (error) {
    const why = (error as Error).message;
    process.stderr.write(`AI-OFFICE desk hook failed: ${why}\n`);
    output = name === 'PreToolUse' ? deny(`the guard failed, so the call is not allowed: ${why}`) : {};
  }
  process.stdout.write(JSON.stringify(output), () => process.exit(0));
}

const runDirectly = (() => {
  try {
    return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (runDirectly) void main();
