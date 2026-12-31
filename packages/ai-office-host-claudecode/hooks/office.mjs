#!/usr/bin/env node
// AI-OFFICE hooks for Claude Code: strict subagent limits and a test gate.
// Dependency-free. Active only after the user runs /ai-office:run.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const RUN_COMMAND = /^\s*\/ai-office:run(\s|$)/;
const SPAWN_TOOLS = new Set(['Agent', 'Task']);
const PENDING_TTL_MS = 60_000;
const MAX_GATE_FAILURES = 3;
/** First release where a hook entry can declare `onFailure: "block"`. */
const MIN_CLAUDE = [2, 1, 295];

/** A subagent silent for this long is taken for dead; if it acts again it takes its slot back. */
const IDLE_AGENT_MS = 30 * 60_000;

/**
 * True when a subagent no longer works. TaskStop, the user's interrupt and a
 * crash send no SubagentStop, so its own transcript is the only witness.
 */
export function isGone(transcriptPath, agentId) {
  if (!transcriptPath) return false;
  const file = path.join(transcriptPath.replace(/\.jsonl$/, ''), 'subagents', `agent-${String(agentId).replace(/[^\w-]/g, '_')}.jsonl`);
  let fd;
  try {
    fd = openSync(file, 'r');
    const { size, mtimeMs } = fstatSync(fd);
    if (Date.now() - mtimeMs > IDLE_AGENT_MS) return true;
    const tail = Buffer.alloc(Math.min(size, 65_536));
    readSync(fd, tail, 0, tail.length, size - tail.length);
    const content = JSON.parse(tail.toString('utf8').trimEnd().split('\n').at(-1)).message?.content;
    const text = typeof content === 'string' ? content : content?.[0]?.text;
    return String(text ?? '').startsWith('[Request interrupted by user');
  } catch {
    // Unknown is not dead.
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Moves the running agents that `gone` names to `stopped`, freeing their slots. */
function drop(state, gone) {
  const dead = state.running.filter(gone);
  if (dead.length === 0) return false;
  state.running = state.running.filter((a) => !dead.includes(a));
  (state.stopped ??= []).push(...dead);
  return true;
}

export function free(sessionId, gone) {
  if (!load(sessionId)?.active) return;
  withLock(sessionId, () => {
    const state = load(sessionId);
    if (drop(state, gone)) save(sessionId, state);
  });
}

/** A stopped agent works again: it takes its slot again. */
function revive(state, agentId) {
  if (!state.stopped?.includes(agentId)) return false;
  state.stopped = state.stopped.filter((a) => a !== agentId);
  state.running.push(agentId);
  return true;
}

export function retake(sessionId, agentId) {
  const state = load(sessionId);
  if (!state?.active || !state.stopped?.includes(agentId)) return;
  withLock(sessionId, () => {
    const current = load(sessionId);
    if (revive(current, agentId)) save(sessionId, current);
  });
}

/** The background subagents a Stop event lists as alive, or nothing to judge by. */
export function aliveTasks(input) {
  if (!Array.isArray(input.background_tasks)) return undefined;
  return new Set(input.background_tasks.filter((t) => t.type === 'subagent').map((t) => t.id));
}

/** Flags are read only before the task text, so the task may mention them freely. */
export function parseFlags(prompt) {
  let rest = prompt.replace(RUN_COMMAND, '').trim();
  const flags = { maxAgents: 2, maxTotal: null, gate: null };
  const patterns = [
    ['maxAgents', /^--max-?agents(?:\s*=\s*|\s*)(\d+)(?=\s|$)/i],
    ['maxTotal', /^--max-?total(?:\s*=\s*|\s*)(\d+)(?=\s|$)/i],
    // Quoted values may use straight or smart quotes; \" is a literal quote inside "...".
    ['gate', /^--gate(?:\s*=\s*|\s+)(?:"((?:\\.|[^"\\])+)"|'([^']+)'|“([^”]+)”|‘([^’]+)’|([^\s"'“”‘’]\S*))(?=\s|$)/i],
  ];
  for (let matched = true; matched; ) {
    matched = false;
    for (const [name, pattern] of patterns) {
      const m = pattern.exec(rest);
      if (!m) continue;
      const value = m[1]?.replace(/\\"/g, '"') ?? m[2] ?? m[3] ?? m[4] ?? m[5];
      flags[name] = name === 'gate' ? value : Number(value);
      rest = rest.slice(m[0].length).trim();
      matched = true;
    }
  }
  if (/^--gate(?![\w-])/i.test(rest)) {
    flags.error = 'Cannot read --gate. Use --gate "<cmd>" with matching quotes, and write a quote inside it as \\".';
  } else if (rest.startsWith('--')) {
    flags.error = `Unknown or incomplete flag: ${rest.split(/\s+/)[0]}`;
  }
  return flags;
}

/** Empty when the version is new enough; otherwise what the user must know. */
export function versionWarning(text) {
  const found = /(\d+)\.(\d+)\.(\d+)/.exec(text ?? '');
  const version = found ? found.slice(1).map(Number) : null;
  const diff = version ? (MIN_CLAUDE.map((min, i) => version[i] - min).find((d) => d !== 0) ?? 0) : -1;
  if (diff >= 0) return '';
  return ` WARNING: Claude Code ${version ? version.join('.') : '(unknown version)'} may ignore onFailure; update to ${MIN_CLAUDE.join('.')} or a failing hook will not block.`;
}

const claudeVersion = () =>
  process.env.AI_OFFICE_CLAUDE_VERSION ?? spawnSync('claude --version', { shell: true, encoding: 'utf8', timeout: 10_000 }).stdout;

const stateDir = () => process.env.CLAUDE_PLUGIN_DATA || path.join(tmpdir(), 'ai-office-cc');
const stateFile = (id) => path.join(stateDir(), `${String(id).replace(/[^\w-]/g, '_')}.json`);
const load = (id) => {
  try {
    return JSON.parse(readFileSync(stateFile(id), 'utf8'));
  } catch {
    return null;
  }
};
const save = (id, state) => writeFileSync(stateFile(id), JSON.stringify(state));

/** Parallel tool calls run hooks concurrently, so state changes need a lock. */
function withLock(id, fn) {
  mkdirSync(stateDir(), { recursive: true });
  const lock = `${stateFile(id)}.lock`;
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      try {
        if (Date.now() - statSync(lock).mtimeMs > 10_000) rmdirSync(lock);
      } catch {
        /* released by another hook */
      }
      if (Date.now() > deadline) throw new Error('AI-OFFICE: state lock timeout');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try {
    return fn();
  } finally {
    rmdirSync(lock);
  }
}

const deny = (reason) => ({
  stdout: JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  }),
});

function testCommand(cwd) {
  try {
    const pkg = JSON.parse(readFileSync(path.join(cwd, 'package.json'), 'utf8'));
    const test = pkg.scripts?.test;
    return test && !/no test specified/.test(test) ? 'npm test' : null;
  } catch {
    return null;
  }
}

function runGate(state) {
  const command = state.gate || testCommand(state.cwd);
  if (!command) return { passed: false, command: null, output: 'No test command found. Add an npm "test" script or use --gate "<cmd>".' };
  const res = spawnSync(command, { cwd: state.cwd, shell: true, encoding: 'utf8', timeout: 540_000, maxBuffer: 32 * 1024 * 1024 });
  const output = `${res.stdout ?? ''}${res.stderr ?? ''}${res.error ? `\n${res.error.message}` : ''}`;
  return { passed: res.status === 0, command, output, status: res.status };
}

const evidenceDir = (id, state) => path.join(state.cwd, '.oficina', 'artifacts', `cc-${String(id).replace(/[^\w-]/g, '_')}`);

// The receipt records only structured gate metadata, never the command or its output.
// Starting a new run replaces the previous receipt with pending evidence before any gate runs.
function writeGateReceipt(id, state, gate) {
  if (!state.receiptRunId) return; // A run started by an older hook has no trustworthy start marker.
  const dir = evidenceDir(id, state);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'gate-receipt.json');
  const tmp = path.join(dir, `.gate-receipt-${randomUUID()}.tmp`);
  const receipt = {
    version: 1,
    runId: state.receiptRunId,
    startedAt: state.receiptStartedAt,
    outcome: !gate ? 'pending' : gate.passed ? 'passed' : 'not_verified',
    exitCode: gate?.status ?? null,
  };
  try {
    writeFileSync(tmp, JSON.stringify(receipt), { flag: 'wx', mode: 0o600 });
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

// A missing receipt could let the reader borrow an older session's pass. Leave
// invalid evidence at the exact receipt path when an atomic write fails, if safe.
function invalidateGateReceipt(id, state) {
  const dir = evidenceDir(id, state);
  const artifacts = path.dirname(dir);
  if (![path.dirname(artifacts), artifacts, dir].every((entry) => lstatSync(entry).isDirectory())) return;
  const file = path.join(dir, 'gate-receipt.json');
  let before;
  try {
    before = lstatSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
    return;
  }
  if (!before.isFile() || before.nlink !== 1) return;
  const fd = openSync(file, constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const current = fstatSync(fd);
    if (current.isFile() && current.nlink === 1 && current.dev === before.dev && current.ino === before.ino) ftruncateSync(fd, 0);
  } finally {
    closeSync(fd);
  }
}

function writeGateReceiptBestEffort(id, state, gate) {
  try {
    writeGateReceipt(id, state, gate);
  } catch {
    // Receipt evidence is optional. It must never interrupt persisted limits or
    // gate accounting, even if the failure cannot be invalidated on disk.
    try { invalidateGateReceipt(id, state); } catch { /* read-only or unavailable */ }
  }
}

function writeEvidence(id, state, gate) {
  const dir = evidenceDir(id, state);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'gate.log');
  writeFileSync(
    file,
    `${gate.passed ? 'PASS' : 'FAIL'}\ncommand: ${gate.command ?? '(none)'}\nexit: ${gate.status ?? 'n/a'}\ndate: ${new Date().toISOString()}\n\n${gate.output}`,
  );
  return file;
}

export function handle(input) {
  const { hook_event_name: event, session_id: id } = input;

  if (event === 'UserPromptSubmit') {
    if (!RUN_COMMAND.test(input.prompt ?? '')) return {};
    const flags = parseFlags(input.prompt);
    if (flags.error) return { exitCode: 2, stderr: `AI-OFFICE: ${flags.error}` };
    const cwd = input.cwd ?? process.cwd();
    withLock(id, () => {
      const state = { ...flags, cwd, active: true, running: [], pending: [], total: 0, failures: 0, stopped: [], receiptRunId: randomUUID(), receiptStartedAt: Date.now() };
      save(id, state);
      writeGateReceiptBestEffort(id, state);
    });
    const limits = `max ${flags.maxAgents} parallel subagents${flags.maxTotal === null ? '' : `, ${flags.maxTotal} in total`}`;
    return { stdout: `AI-OFFICE run active: ${limits}. Gate: ${flags.gate || testCommand(cwd) || 'none found'}. These limits are enforced by hooks.${versionWarning(claudeVersion())}` };
  }

  if (!load(id)?.active) return {};

  if (event === 'Stop') {
    // Foreground agents are over by now, and the live background ones are listed.
    const alive = aliveTasks(input);
    if (alive) free(id, (agent) => !alive.has(agent));
    // A background subagent is still working: Claude stops again when it reports back.
    if (input.background_tasks?.some((task) => task.type === 'subagent')) return {};
    const state = load(id);
    const gate = runGate(state);
    const result = withLock(id, () => {
      const current = load(id);
      // A new /run can start while this gate is running. Never let stale completion
      // replace its pending evidence or active state, or publish a duplicate completion.
      if (!current?.active || current.receiptRunId !== state.receiptRunId) return null;
      const failures = gate.passed ? current.failures : current.failures + 1;
      const giveUp = failures >= MAX_GATE_FAILURES;
      save(id, { ...current, failures, active: !gate.passed && !giveUp });
      const file = writeEvidence(id, current, gate);
      writeGateReceiptBestEffort(id, current, gate);
      return { file, failures, giveUp };
    });
    if (!result) return {};
    const { file, failures, giveUp } = result;
    if (gate.passed) {
      return { stdout: JSON.stringify({ systemMessage: `AI-OFFICE gate PASS (${gate.command}). Evidence: ${file}` }) };
    }
    if (giveUp) {
      return { stdout: JSON.stringify({ systemMessage: `AI-OFFICE: NOT VERIFIED. Gate failed ${failures} times. Evidence: ${file}` }) };
    }
    return {
      exitCode: 2,
      stderr: `AI-OFFICE gate FAIL (${failures}/${MAX_GATE_FAILURES}) command: ${gate.command ?? '(none)'}\n${gate.output.slice(-4000)}\nFix the cause and finish again. Do not weaken or delete tests.`,
    };
  }

  return withLock(id, () => {
    const state = load(id);
    // A pending call holds a slot for PENDING_TTL_MS only: a call the user denies never
    // starts and sends no hook. It is kept after that, so a late approval is still counted.
    const fresh = (p) => Date.now() - p.at < PENDING_TTL_MS;
    const waiting = state.pending.filter(fresh).length;
    if (event === 'PreToolUse') drop(state, (agent) => isGone(input.transcript_path, agent));
    let result = {};
    if (event === 'PreToolUse' && SPAWN_TOOLS.has(input.tool_name)) {
      const busy = state.running.length + waiting;
      const used = state.total + waiting;
      if (busy >= state.maxAgents) {
        result = deny(`AI-OFFICE strict limit: ${busy}/${state.maxAgents} subagents running. Wait for one to finish or do the work yourself.`);
      } else if (state.maxTotal !== null && used >= state.maxTotal) {
        result = deny(`AI-OFFICE strict limit: ${used}/${state.maxTotal} subagents used in this run. Do the work yourself.`);
      } else {
        state.pending.push({ id: input.tool_use_id ?? null, at: Date.now() });
      }
    } else if (event === 'SubagentStart' && state.stopped?.includes(input.agent_id)) {
      // Resumed with SendMessage: it works again, so it takes its slot again.
      revive(state, input.agent_id);
    } else if (event === 'SubagentStart' && state.pending.length) {
      state.pending.splice(Math.max(0, state.pending.findIndex(fresh)), 1);
      state.running.push(input.agent_id);
      state.total += 1;
    } else if (event === 'SubagentStop') {
      if (state.running.includes(input.agent_id)) (state.stopped ??= []).push(input.agent_id);
      state.running = state.running.filter((a) => a !== input.agent_id);
    } else if ((event === 'PostToolUseFailure' || event === 'PermissionDenied') && SPAWN_TOOLS.has(input.tool_name)) {
      const index = state.pending.findIndex((p) => p.id === (input.tool_use_id ?? null));
      if (index >= 0) state.pending.splice(index, 1);
    }
    save(id, state);
    return result;
  });
}

// By name: desk.mjs bundles this module and must not run it as a program.
if (/(^|[\\/])office\.mjs$/.test(process.argv[1] ?? '')) {
  let raw = '';
  process.stdin.on('data', (c) => (raw += c));
  process.stdin.on('end', () => {
    try {
      const { stdout, stderr, exitCode = 0 } = handle(JSON.parse(raw));
      if (stdout) process.stdout.write(stdout);
      if (stderr) process.stderr.write(stderr);
      process.exitCode = exitCode;
    } catch (error) {
      // Fail closed: an unreadable state must not silently lift a limit.
      process.stderr.write(`AI-OFFICE hook error: ${error.message}`);
      process.exitCode = 2;
    }
  });
}
