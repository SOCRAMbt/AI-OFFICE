/**
 * The office desk inside Codex: translates hook events into the engine's rules.
 * One `hooks.json` entry per handler (`--handler=<id>`), because Codex trusts
 * each handler separately.
 *
 * In a project without an office every event is a no-op that creates nothing there.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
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
  locateOffice,
  owed,
  pickAssist,
  sendToAssist,
  type GuardCall,
  type Office,
  type OfficeState,
} from 'ai-office-core';
import {
  CALLER_KEY,
  HANDLERS,
  beat,
  createOffice,
  memberOf,
  openCards,
  readRegistry,
  scriptHash,
  seal,
  sessionKey,
  updateRegistry,
} from '../office/common.js';
import { patchTargets } from './patchTargets.js';

export { HANDLERS };

export interface HookInput {
  hook_event_name?: string;
  session_id: string;
  cwd?: string;
  agent_id?: string;
  agent_type?: string;
  tool_name?: string;
  tool_use_id?: string;
  tool_input?: Record<string, unknown>;
}

export type HookOutput = Record<string, unknown>;

const OFFICE_TOOL = /^mcp__[\w-]*ai[-_]office[\w-]*__(oficina_\w+)$/i;
const CODEX_RUN = /\bcodex(\.cmd|\.exe|\.ps1)?\b[^|;&\n]*\s(exec|e|resume|fork)\b/i;
const PATCH_BODY = /\*\*\* Begin Patch[\s\S]*?\*\*\* End Patch/g;
const CHANGES_DIR = /(^|[;&|\n({"']|\b(then|do|else)\s)\s*(cd|chdir|pushd|popd|sl|Set-Location|Push-Location|Pop-Location)(?![\w-])/i;
const RESUMES = new Set(['send_input', 'resume_agent', 'followup_task']);
const MAX_MEMBER_BLOCKS = 3;
const MAX_STOP_BLOCKS = 10;

const deny = (reason: string): HookOutput => ({
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason: reason.startsWith('[OFICINA]') ? reason : `AI-OFFICE: ${reason}`,
  },
});

const context = (event: string, text: string): HookOutput => ({
  hookSpecificOutput: { hookEventName: event, additionalContext: text },
});

const self = fileURLToPath(import.meta.url);

export async function handle(handler: string, input: HookInput, options: { script?: string } = {}): Promise<HookOutput> {
  beat(handler, input.session_id, scriptHash(options.script ?? self));
  const cwd = input.cwd || process.cwd();

  // Identity is signed on every office call, office or not.
  if (handler === 'pre-office') {
    const tool = OFFICE_TOOL.exec(input.tool_name ?? '')?.[1];
    if (!tool) return {};
    const caller = seal(
      { session: input.session_id, agent: input.agent_id ?? null, cwd, tool_use_id: String(input.tool_use_id) },
      tool,
    );
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'allow',
        updatedInput: { ...input.tool_input, [CALLER_KEY]: caller },
      },
    };
  }

  const root = locateOffice(cwd);
  if (!root) return {};
  // Subagents report the session id of their parent, so both find the same run.
  const office = createOffice(root, await findRunKey(root, input.session_id));
  if (handler === 'session-start') return summary(path.join(root, office.officeRel));
  if (!(await office.openExisting())) return {};

  switch (handler) {
    case 'pre-patch':
    case 'pre-shell':
      return guard(office, input, handler === 'pre-shell');
    case 'pre-spawn':
      return spawn(office, input);
    case 'post-tool':
      return deliver(office, input);
    case 'subagent-stop':
      return memberStop(office, input);
    case 'stop':
      return coordinatorStop(office, input);
    default:
      return {};
  }
}

/** SessionStart: what is on the board, so a resumed session does not start blind. */
function summary(runDir: string): HookOutput {
  const file = path.join(runDir, 'state.json');
  const state = JSON.parse(readFileSync(file, 'utf8')) as Partial<OfficeState>;
  const cards = Object.entries(state.cards ?? {});
  const active = cards
    .filter(([, c]) => c && ['in_progress', 'review', 'rework'].includes(c.state))
    .map(([id, c]) => `- ${id}: ${c.title} (${c.state})`);
  return context(
    'SessionStart',
    [
      '## AI-OFFICE Context',
      `Run ID: ${state.runId || 'unknown'}`,
      `Objective: ${state.objective || 'none'}`,
      `Cards: ${cards.length}`,
      active.length ? `Active cards:\n${active.join('\n')}` : 'Active cards: none',
    ].join('\n'),
  );
}

function commandOf(input: HookInput): string {
  const raw = input.tool_input?.command ?? input.tool_input?.input ?? '';
  return Array.isArray(raw) ? raw.join(' ') : String(raw);
}

function guardCall(input: HookInput, paths: string[], command?: string): GuardCall {
  const workdir = input.tool_input?.workdir;
  const cwd = input.cwd || process.cwd();
  return {
    sessionId: input.agent_id ? sessionKey(input.agent_id) : input.session_id,
    isChild: Boolean(input.agent_id),
    callId: String(input.tool_use_id),
    paths,
    command,
    cwd: typeof workdir === 'string' ? path.resolve(cwd, workdir) : cwd,
  };
}

async function guard(office: Office, input: HookInput, shell: boolean): Promise<HookOutput> {
  if (input.agent_id) await memberOf(office, input.agent_id, true);
  const command = commandOf(input);
  let paths: string[] = [];
  const patched = command.includes('*** Begin Patch');
  if (shell) {
    // Paths are read against the call's folder: a command that moves first
    // would write somewhere else, so it is refused.
    if (patched && !/^\s*apply_patch\s*<</.test(command)) {
      return deny('write the patch with the apply_patch tool, or start the command with apply_patch: nothing may run before it.');
    }
    const rest = command.replace(PATCH_BODY, '');
    if (CHANGES_DIR.test(rest) && analyzeShellCommand(rest).length > 0 && (input.agent_id || isRunOpen(await office.loadState()))) {
      return deny('do not change directory in a command that writes: use paths from the project folder.');
    }
  }
  if (!shell || patched) {
    try {
      paths = patchTargets(command);
    } catch (error) {
      return deny(`that patch cannot be read, so it is not allowed (${(error as Error).message}).`);
    }
  } else if (input.agent_id && /\bapply_patch\b/.test(command)) {
    return deny('apply_patch from the shell needs the patch written in the command.');
  }
  if (shell && input.agent_id && CODEX_RUN.test(command) && isRunOpen(await office.loadState())) {
    return deny('a team member cannot start another Codex run. Ask the coordinator with oficina_bus.');
  }
  const call = guardCall(input, paths, shell ? command : undefined);
  // A session with no run of its own is not part of this one: no card or child
  // rule binds it, but office state and host config stay protected.
  const state = await office.loadState().catch(() => undefined);
  if (state && isForeignRun(state, input.session_id)) call.isChild = false;
  const verdict = await checkCall(office, call);
  return verdict.ok ? {} : deny(verdict.reason);
}

/** `spawn_agent` and friends: only a ticket holder is launched, within the limit. */
async function spawn(office: Office, input: HookInput): Promise<HookOutput> {
  const state = await office.loadState();
  if (!isRunOpen(state)) return {};
  // Another root session launches its own agents: they take none of our tickets
  // and, without one, cannot join or write.
  if (state.coordinator && state.coordinator.sessionId !== input.session_id) return {};
  if (state.halt) return deny(`the run is halted: ${state.halt.reason}`);
  if (input.agent_id) return deny('a team member cannot launch or resume agents. Ask with oficina_spawn.');

  const tool = input.tool_name ?? '';
  if (RESUMES.has(tool)) {
    const args = input.tool_input ?? {};
    const target = String(args.target ?? args.id ?? args.agent_id ?? '');
    const seat = state.sessions[sessionKey(target)];
    if (seat && !seat.released) return {};
    const cap = state.maxParallelAgents ?? 2;
    const active = office.countActiveWorkers(state);
    return active < cap ? {} : deny(`the run is full (${active}/${cap} agents active).`);
  }

  const text = JSON.stringify(input.tool_input ?? {});
  const tickets = Object.values(state.tickets ?? {}).filter((t) => t.runId === state.runId);
  // Multi-agent v2 may encrypt the message: then any unclaimed ticket is the
  // reservation, and the subagent still has to join with a real one.
  const named = TICKET_PATTERN.exec(text)?.[1];
  let refusal = 'the run is open and no ticket is waiting: get one with oficina_dispatch or oficina_call.';
  for (const id of named ? [named] : tickets.map((t) => t.id)) {
    const claim = await claimLaunch(office, `AI-OFFICE ticket ${id}`);
    if (claim.ok) return {};
    refusal = claim.reason;
  }
  // Before the first dispatch, one probe subagent proves the hooks run. It has
  // no seat, so it cannot write.
  if (!named && tickets.length === 0) {
    const probe = await updateRegistry(office, (r) => {
      if (Object.keys(r.members).length > 0 || r.probed.includes(input.session_id)) return false;
      r.probed.push(input.session_id);
      return true;
    });
    if (probe) return {};
  }
  return deny(refusal);
}

async function coordinatorIds(office: Office, state: OfficeState): Promise<string> {
  const roster = await office.loadRoster(state.runId);
  return Object.values(roster.agents).find((a) => a.canDelegate)?.id ?? 'integrator';
}

const unread = (office: Office, agentId: string) =>
  office.bus.receive(agentId, [CHANNELS.peer, CHANNELS.command, CHANNELS.arch]);

/** Tripwire after shell commands, and new bus messages for whoever they are addressed to. */
async function deliver(office: Office, input: HookInput): Promise<HookOutput> {
  if (OFFICE_TOOL.test(input.tool_name ?? '')) return {};
  const lines: string[] = [];
  // A late PostToolUse never takes a freed slot again.
  const member = input.agent_id ? await memberOf(office, input.agent_id, false) : undefined;

  if (input.tool_name === 'Bash') {
    const leaked = await afterCall(office, guardCall(input, [], commandOf(input)));
    if (leaked.length > 0) {
      const list = leaked.join(', ');
      lines.push(`AI-OFFICE tripwire: that command changed files outside your card: ${list}. Revert them; the card cannot close until then.`);
      await office.bus.send(CHANNELS.peer, {
        from: member?.agentId ?? 'integrator',
        to: ['build'],
        kind: 'NOTICE',
        subject: member?.cardId ?? '',
        body: { outOfScope: list },
      });
    }
  }

  const state = await office.loadState();
  const coordinator = !input.agent_id && state.coordinator?.sessionId === input.session_id;
  const agentId = member?.agentId ?? (coordinator ? await coordinatorIds(office, state) : undefined);
  if (agentId) {
    const key = member ? agentId : input.session_id;
    const seen = new Set((await readRegistry(office)).notified[key]);
    const fresh = (await unread(office, agentId)).filter((m) => !seen.has(m.id) && m.from !== agentId);
    if (fresh.length > 0) {
      await updateRegistry(office, (r) => {
        (r.notified[key] ??= []).push(...fresh.map((m) => m.id));
      });
      lines.push(
        `AI-OFFICE bus: ${fresh.length} new message(s) for ${agentId}: ` +
          fresh.map((m) => `[${m.kind}] from ${m.from} about ${m.subject || '-'} (id ${m.id})`).join('; ') +
          '. Read them with oficina_bus action=receive.',
      );
    }
  }
  return lines.length > 0 ? context('PostToolUse', lines.join('\n')) : {};
}

async function memberStop(office: Office, input: HookInput): Promise<HookOutput> {
  const agent = input.agent_id;
  if (!agent) return {};
  const member = await memberOf(office, agent, true);
  if (!member) return {};
  const state = await office.loadState();
  const reasons = await owed(office, state, member);
  if (reasons.length > 0 && member.blocks < MAX_MEMBER_BLOCKS) {
    await updateRegistry(office, (r) => {
      r.members[agent]!.blocks += 1;
    });
    return { decision: 'block', reason: `AI-OFFICE: you are not done. ${reasons.join('. ')}.` };
  }
  if (reasons.length === 0) {
    // `oficina_submit` may have sent it already: the engine marks the seat.
    const assisted = [...member.assisted, ...(state.sessions[sessionKey(agent)]?.assisted ?? [])];
    const target = await pickAssist(office, state, { ...member, assisted });
    if (target) {
      await updateRegistry(office, (r) => {
        r.members[agent]!.assisted.push(target.card.id);
      });
      return { decision: 'block', reason: await sendToAssist(office, member, target) };
    }
  }
  // Free the slot. The identity stays, so `send_input` can resume this agent.
  await office.runUnderLock(async (fresh) => {
    // A delivered worker stays reachable on the bus without holding a slot.
    office.retireSeat(fresh, sessionKey(agent));
    await office.saveState(fresh);
  });
  if (member.cardId) await office.leases.release(member.cardId, member.agentId);
  return {};
}

async function coordinatorStop(office: Office, input: HookInput): Promise<HookOutput> {
  const state = await office.loadState();
  if (input.agent_id || state.coordinator?.sessionId !== input.session_id) return {};
  const open = openCards(state);
  if (state.halt || open.length === 0) return {};
  const board = createHash('sha1').update(open.map((c) => `${c.id}:${c.state}:${c.attempts}`).join('|')).digest('hex');
  const blocks = await updateRegistry(office, (r) => {
    const count = r.stop.board === board ? r.stop.blocks : 0;
    r.stop = { board, blocks: count + 1 };
    return count;
  });
  if (blocks >= MAX_STOP_BLOCKS) return {};
  return {
    decision: 'block',
    reason: [
      `AI-OFFICE: the run "${state.objective}" has ${open.length} open card(s).`,
      ...open.map((c) => `- ${c.id} [${c.state}] ${c.title} (owner ${c.owner ?? '-'})`),
      'Wait for or resume their agents (oficina_board, oficina_call), or halt with oficina_stop if the user wants to stop.',
    ].join('\n'),
  };
}

const runDirectly = (() => {
  try {
    return realpathSync(process.argv[1] ?? '') === realpathSync(self);
  } catch {
    return false;
  }
})();

if (runDirectly) {
  const handler = process.argv.find((a) => a.startsWith('--handler='))?.slice('--handler='.length) ?? '';
  try {
    if (!(HANDLERS as readonly string[]).includes(handler)) throw new Error(`unknown handler "${handler}"`);
    const input = JSON.parse(readFileSync(0, 'utf8')) as HookInput;
    process.stdout.write(JSON.stringify(await handle(handler, input)));
  } catch (error) {
    process.stderr.write(`AI-OFFICE desk hook failed: ${(error as Error).message}`);
    // Exit 2 blocks the call: a guard that cannot decide does not allow.
    process.exit(handler.startsWith('pre-') ? 2 : 1);
  }
}
