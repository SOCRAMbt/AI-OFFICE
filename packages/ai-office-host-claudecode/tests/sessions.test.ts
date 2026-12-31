/** Any number of sessions in one project, and no slot held by a stopped agent. */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findRunKey } from 'ai-office-core';
import { handle, type HookInput } from '../src/hooks/desk.js';
import { callTool } from '../src/office/tools.js';
import { createOffice } from '../src/office/registry.js';
// @ts-expect-error plain ESM hook script without types
import { handle as limits } from '../hooks/office.mjs';

const TOOL = 'mcp__plugin_ai-office_office__';
const scratch = mkdtempSync(path.join(tmpdir(), 'aio-sessions-'));
const previousData = process.env.CLAUDE_PLUGIN_DATA;
process.env.CLAUDE_PLUGIN_DATA = path.join(scratch, 'data');
process.env.AI_OFFICE_CLAUDE_VERSION = '2.2.0';
afterAll(() => {
  if (previousData === undefined) delete process.env.CLAUDE_PLUGIN_DATA;
  else process.env.CLAUDE_PLUGIN_DATA = previousData;
  delete process.env.AI_OFFICE_CLAUDE_VERSION;
  rmSync(scratch, { recursive: true, force: true });
}, 60_000);

let seq = 0;
const newProject = (): string => {
  const dir = path.join(scratch, `p${++seq}`);
  mkdirSync(path.join(dir, 'src'), { recursive: true });
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo' }));
  return dir;
};
const transcript = (session: string) => path.join(scratch, `${session}.jsonl`);
/** What Claude Code leaves at the end of a subagent's own transcript. */
function subagentLog(session: string, agent: string, text: string) {
  const dir = path.join(scratch, session, 'subagents');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, `agent-${agent}.jsonl`),
    `${JSON.stringify({ type: 'user', message: { content: [{ type: 'text', text }] } })}\n`,
  );
}
const INTERRUPTED = '[Request interrupted by user for tool use]';

const hook = (project: string, session: string, input: Partial<HookInput>): Promise<any> =>
  handle(
    { hook_event_name: 'PreToolUse', session_id: session, cwd: project, transcript_path: transcript(session), tool_use_id: `u${++seq}`, ...input } as HookInput,
    project,
  );
const decision = (out: Record<string, any>) => out.hookSpecificOutput?.permissionDecision;

async function call(project: string, session: string, name: string, args: Record<string, unknown>, agent?: string) {
  const pre = await hook(project, session, { tool_name: `${TOOL}${name}`, tool_input: args, agent_id: agent });
  return callTool(project, name, pre.hookSpecificOutput.updatedInput);
}

const card = (title: string, dir = 'src') => ({
  title,
  type: 'implementation',
  requiredCapabilities: ['javascript'],
  scope: { mayTouch: [`${dir}/**`], forbidden: [] },
  acceptance: ['works'],
  gate: 'tests pass',
  dependsOn: [],
});
const state = async (project: string, session: string) => {
  const office = createOffice(project, await findRunKey(project, session));
  await office.openExisting();
  return office.loadState();
};

/** Plan, dispatch, launch and seat one worker for a session. */
async function seatWorker(project: string, session: string, agent: string, cap = 2) {
  const plan = await call(project, session, 'oficina_plan', { objective: session, cards: [card(session)], maxParallelAgents: cap });
  expect(plan.isError, plan.text).toBeFalsy();
  const dispatch = await call(project, session, 'oficina_dispatch', { agentId: 'x', maxComplements: 0 });
  const ticket = /AI-OFFICE ticket (tk-[0-9a-f]+)/.exec(dispatch.text)?.[1];
  expect(ticket, dispatch.text).toBeDefined();
  expect(decision(await hook(project, session, { tool_name: 'Agent', tool_input: { prompt: `AI-OFFICE ticket ${ticket}` } }))).toBe('allow');
  const joined = await call(project, session, 'oficina_join', { ticket }, agent);
  expect(joined.isError, joined.text).toBeFalsy();
}

describe('several sessions in one project', { timeout: 120_000 }, () => {
  it('each session plans, dispatches and writes in its own run', async () => {
    const project = newProject();
    await seatWorker(project, 'A', 'wa');
    await seatWorker(project, 'B', 'wb');

    expect((await state(project, 'A')).objective).toBe('A');
    expect((await state(project, 'B')).objective).toBe('B');

    const key = await findRunKey(project, 'B');
    const write = (file: string) =>
      hook(project, 'B', { tool_name: 'Write', tool_input: { file_path: file }, agent_id: 'wb', agent_type: 'ai-office:worker' });
    expect(await write('src/b.js')).toEqual({});
    expect(await write(`.oficina/runs/${key}/artifacts/T-00/evidence.md`)).toEqual({});
    expect(decision(await write('.oficina/artifacts/T-00/evidence.md'))).toBe('deny');

    const stop = await hook(project, 'B', { hook_event_name: 'Stop' });
    expect(stop.decision).toBe('block');
    expect(stop.reason).toContain('"B"');
  });

  it('another session run does not restrict a session that is not using the office', async () => {
    const project = newProject();
    await seatWorker(project, 'A', 'wa');
    expect(await hook(project, 'C', { tool_name: 'Agent', tool_input: { prompt: 'go' } })).toEqual({});
    expect(await hook(project, 'C', { tool_name: 'Write', tool_input: { file_path: 'src/c.js' }, agent_id: 'sub' })).toEqual({});
    expect(await hook(project, 'C', { hook_event_name: 'Stop' })).toEqual({});
    // The other run's state stays protected.
    const forged = { tool_name: 'Write', tool_input: { file_path: '.oficina/state.json' } };
    expect(decision(await hook(project, 'C', forged))).toBe('deny');
  });

  it('a session without a plan is told to plan, not that another one holds the run', async () => {
    const project = newProject();
    await seatWorker(project, 'A', 'wa');
    const reply = await call(project, 'C', 'oficina_gate', { cardId: 'T-00' });
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain('oficina_plan');
    expect(reply.text).not.toContain('another session coordinates');
  });
});

describe('stopped agents release their slot', { timeout: 120_000 }, () => {
  const run = (session: string, event: string, extra: Record<string, unknown> = {}) =>
    limits({ hook_event_name: event, session_id: session, cwd: scratch, transcript_path: transcript(session), ...extra });
  const launch = (session: string) => run(session, 'PreToolUse', { tool_name: 'Agent', tool_use_id: `u${++seq}` });
  const denied = (out: any) => Boolean(out.stdout?.includes('"deny"'));
  function fill(session: string, agent: string) {
    run(session, 'UserPromptSubmit', { prompt: '/ai-office:run --maxagents 1 task' });
    expect(denied(launch(session))).toBe(false);
    run(session, 'SubagentStart', { agent_id: agent });
    expect(denied(launch(session))).toBe(true);
  }

  it('TaskStop frees it at once', async () => {
    const project = newProject();
    fill('stop-tool', 'a1');
    await hook(project, 'stop-tool', { hook_event_name: 'PostToolUse', tool_name: 'TaskStop', tool_input: { task_id: 'a1' } });
    expect(denied(launch('stop-tool'))).toBe(false);
  });

  it('an agent interrupted by the user does not count', () => {
    fill('interrupted', 'a2');
    subagentLog('interrupted', 'a2', INTERRUPTED);
    expect(denied(launch('interrupted'))).toBe(false);
  });

  it('a working agent still counts', () => {
    fill('working', 'a3');
    subagentLog('working', 'a3', 'here is the file');
    expect(denied(launch('working'))).toBe(true);
  });

  it('at Stop, an agent that is not a background task is gone', () => {
    fill('reconciled', 'a4');
    run('reconciled', 'Stop', { background_tasks: [{ type: 'subagent', id: 'other' }] });
    expect(denied(launch('reconciled'))).toBe(false);
  });

  it('the office seat of a stopped worker is free again', async () => {
    const project = newProject();
    await seatWorker(project, 'D', 'wd', 1);
    const taken = async () => Object.keys((await state(project, 'D')).sessions).includes('cc:wd');
    expect(await taken()).toBe(true);
    await hook(project, 'D', { hook_event_name: 'PostToolUse', tool_name: 'TaskStop', tool_input: { task_id: 'wd' } });
    expect(await taken()).toBe(false);
  });

  it('the office seat of an interrupted worker is freed before the next launch', async () => {
    const project = newProject();
    await seatWorker(project, 'E', 'we', 1);
    subagentLog('E', 'we', INTERRUPTED);
    await call(project, 'E', 'oficina_call', { cardId: 'T-00', purpose: 'help', agentId: 'nobody' });
    expect(Object.keys((await state(project, 'E')).sessions)).not.toContain('cc:we');
  });
});

describe('review findings', { timeout: 120_000 }, () => {
  it("the Stop of a bystander session does not release another run's seats", async () => {
    const project = newProject();
    await seatWorker(project, 'F', 'wf', 1);
    const seats = async () => Object.entries((await state(project, 'F')).sessions).filter(([, s]) => !s.released).map(([k]) => k);
    await hook(project, 'bystander', { hook_event_name: 'Stop', background_tasks: [] });
    expect(await seats()).toContain('cc:wf');
    // The coordinator's own Stop still does.
    await hook(project, 'F', { hook_event_name: 'Stop', background_tasks: [] });
    expect(await seats()).not.toContain('cc:wf');
  });

  it('an agent taken for dead takes its slot back on its next tool call', async () => {
    const project = newProject();
    const session = 'silent';
    const run = (event: string, extra: Record<string, unknown> = {}) =>
      limits({ hook_event_name: event, session_id: session, cwd: scratch, transcript_path: transcript(session), ...extra });
    const launch = () => run('PreToolUse', { tool_name: 'Agent', tool_use_id: `u${++seq}` });
    const denied = (out: any) => Boolean(out.stdout?.includes('"deny"'));
    run('UserPromptSubmit', { prompt: '/ai-office:run --maxagents 1 task' });
    expect(denied(launch())).toBe(false);
    run('SubagentStart', { agent_id: 'quiet' });
    subagentLog(session, 'quiet', 'still here');
    const old = new Date(Date.now() - 31 * 60_000);
    utimesSync(path.join(scratch, session, 'subagents', 'agent-quiet.jsonl'), old, old);
    const probe = launch();
    expect(denied(probe)).toBe(false);
    run('PermissionDenied', { tool_name: 'Agent', tool_use_id: `u${seq}` });

    subagentLog(session, 'quiet', 'working again');
    await hook(project, session, { tool_name: 'Bash', tool_input: { command: 'ls' }, agent_id: 'quiet' });
    expect(denied(launch())).toBe(true);
  });
});
