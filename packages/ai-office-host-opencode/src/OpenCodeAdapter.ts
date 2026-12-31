/**
 * OpenCodeAdapter - HostAdapter implementation for OpenCode
 *
 * Wraps OpenCode's plugin context (ctx) to implement the universal
 * HostAdapter interface. This allows the core engine to work with
 * OpenCode without direct dependencies.
 *
 * Contains all logic previously in v2.ts: spawner, sessionDirCache,
 * hooks (scope guard, tripwire), auto-continuation, etc.
 */

import type {
  HostAdapter,
  SessionConfig,
  Session,
  SessionResult,
  PromptOptions,
  Tool,
  ScopeResult,
  SubagentConfig,
  Subagent,
  SubagentResult,
  ModelConfig,
  InitConfig,
  ExecResult,
  AdapterCapabilities,
} from 'ai-office-core/host';
import {
  checkScope,
  extractCommand,
  extractPaths,
  FILE_WRITE_TOOLS,
  SHELL_TOOLS,
  logger,
  childModelFrom,
  buildTools,
  checkCall,
  afterCall,
  isRunOpen,
  locateOffice,
  type GuardCall,
} from 'ai-office-core';
import type { OfficeFactory, Office, Card, OfficeState } from 'ai-office-core';
import { z } from 'zod';
import { existsSync } from 'node:fs';
import { CALL_DESCRIPTION, callArgs, callToDesk, type CallHost } from './deskTools.js';
import { freeFinishedSeats, SEAT_TOOLS } from './seats.js';
import { Runs } from './runs.js';
import { announceMail, onSeatIdle, onSessionFailed } from './idle.js';

// ============================================================================
// Type Definitions for OpenCode Context
// ============================================================================

/** OpenCode's `Model.Ref` */
interface ModelRef {
  id: string;
  providerID: string;
  variant?: string;
}

/** Minimal interface for OpenCode's session API */
interface OpenCodeSession {
  create: (config: {
    parentID?: string;
    title: string;
    agent: string;
    model?: ModelRef;
    location?: { directory: string };
  }) => Promise<{ id: string }>;
  prompt: (config: { sessionID: string; text: string; metadata?: Record<string, unknown> }) => Promise<void>;
  get: (config: { sessionID: string }) => Promise<{ model?: { id: string; providerID: string; variant?: string } } | undefined>;
  synthetic: (config: { sessionID: string; text: string; description: string }) => Promise<void>;
  hook?: (event: string, fn: (event: unknown) => Promise<void>) => Promise<void>;
}

/** Minimal interface for OpenCode's tool API */
interface OpenCodeToolAPI {
  transform: (fn: (editor: { add: (tool: unknown) => void }) => void) => Promise<void>;
  hook: (event: string, fn: (event: unknown) => Promise<void>) => Promise<void>;
}

/** Minimal interface for OpenCode's permission API */
interface OpenCodePermissionAPI {
  hook: (event: string, fn: (event: unknown) => Promise<void>) => Promise<void>;
}

/** Minimal interface for OpenCode's event API */
export interface OpenCodeEvent {
  type: string;
  data?: { sessionID?: string };
}

/** Minimal interface for OpenCode's event API */
interface OpenCodeEventAPI {
  subscribe: (config: { signal?: AbortSignal }) => AsyncIterable<OpenCodeEvent>;
}

/** OpenCode plugin context (minimal subset we need) */
interface OpenCodeContext {
  session: OpenCodeSession;
  tool: OpenCodeToolAPI;
  permission: OpenCodePermissionAPI;
  event: OpenCodeEventAPI;
  options?: Record<string, unknown>;
  location?: { directory?: string };
}

/** PluginContext from OpenCode (inlined to avoid dependency issues) */
export interface PluginContext {
  session: OpenCodeSession;
  tool: OpenCodeToolAPI;
  permission: OpenCodePermissionAPI;
  event: OpenCodeEventAPI;
  options?: Record<string, unknown>;
  location?: { directory?: string };
}

/** V2Options from original v2.ts */
interface V2Options {
  enforceScope?: boolean;
  maxAutoResumes?: number;
}

const log = logger('oficina:opencode-adapter');

function toJsonSchema(schema: unknown): Record<string, unknown> {
  if (!schema) return { type: 'object', additionalProperties: true };
  try {
    const converted = z.toJSONSchema(schema as never, {
      io: 'input',
      unrepresentable: 'any',
    }) as Record<string, unknown>;
    if (converted['type'] !== 'object') {
      return { type: 'object', additionalProperties: true, description: converted['description'] };
    }
    return { ...converted, additionalProperties: false };
  } catch {
    return { type: 'object', additionalProperties: true };
  }
}

const WRITE_ACTIONS = new Set(['edit', 'write', 'patch', 'multiedit', 'apply_patch']);

/** `ModelConfig` -> `Model.Ref`. The placeholder id `default` means "not set". */
function toModelRef(model: ModelConfig | undefined): ModelRef | undefined {
  if (!model?.id || model.id === 'default' || !model.provider) return undefined;
  return { id: model.id, providerID: model.provider, ...(model.variant ? { variant: model.variant } : {}) };
}

/** Tools that only read: nothing to watch around them. */
const READ_TOOLS = new Set(['read', 'glob', 'grep', 'list']);
/** OpenCode tools that start an agent without going through the office. */
const SPAWN_TOOLS = new Set(['subagent', 'task']);
/** Card states that need nothing more from the coordinator. */
const CLOSED_STATES = new Set(['done', 'escalated', 'blocked_escalated']);
/**
 * Events that end a session's turn. OpenCode 2.6.7 emits
 * `session.execution.succeeded` and no `session.idle`.
 */
const TURN_END_EVENTS = new Set(['session.idle', 'session.execution.succeeded']);

// ============================================================================
// OpenCodeAdapter Implementation
// ============================================================================

export class OpenCodeAdapter implements HostAdapter {
  /** Core only calls the methods declared here (`hasCapability`). */
  static readonly capabilities: AdapterCapabilities = {
    canCreateSession: true,
    canPromptSession: true,
    canListTools: true,
    canCheckScope: true,
    canSpawnSubagents: true,
    canGetSubagentResult: true,
    canGetModel: true,
    canSetModel: true,
    canInitialize: true,
    canShutdown: true,
    canReadFiles: true,
    canWriteFiles: true,
    canExecCommand: true,
    canWatchFiles: false,
    canGetMetrics: false,
    canBroadcast: false,
  };

  private ctx: OpenCodeContext | null = null;
  private modelConfig: ModelConfig = {
    id: 'default',
    provider: 'openrouter',
  };
  private initialized = false;

  // State from v2.ts
  private sessionDirCache = new Map<string, string>();
  /** The call each `execute.after` belongs to: the event carries no input. */
  private pendingCalls = new Map<string, GuardCall>();
  private enforceScope = true;
  private maxAutoResumes = 25;
  private controller = new AbortController();
  private cwd: string = process.cwd();
  private officeFactory: OfficeFactory | null = null;
  private readonly runs = new Runs(this, (sessionID) => this.parentOf(sessionID));
  private toolsRegistered = false;

  /** Initialize with OpenCode plugin context */
  async initialize(config: InitConfig): Promise<void> {
    this.cwd = config.projectRoot;
    this.initialized = true;
  }

  /** Set the OpenCode plugin context (called from v2.ts setup) */
  setContext(ctx: PluginContext): void {
    this.ctx = ctx as unknown as OpenCodeContext;
    const options = (ctx.options ?? {}) as V2Options;
    this.enforceScope = options.enforceScope !== false;
    this.maxAutoResumes = options.maxAutoResumes ?? 25;

    // Extract model from context if available
    if (ctx.options?.model) {
      this.modelConfig = ctx.options.model as ModelConfig;
    }

    // Start auto-continuation event listener
    this.startAutoContinuation();
  }

  /** Set the OfficeFactory reference (for scope resolution) */
  setOfficeFactory(factory: OfficeFactory): void {
    this.officeFactory = factory;
  }

  /** Get the underlying OpenCode context (for advanced use cases) */
  getContext(): OpenCodeContext | null {
    return this.ctx;
  }

  // ---------------------------------------------------------------------------
  // Session Management
  // ---------------------------------------------------------------------------

  async createSession(config: SessionConfig): Promise<Session> {
    if (!this.ctx) throw new Error('OpenCodeAdapter not initialized with context');

    const parentID = config.parentID;
    const title = config.title || 'AI-OFFICE Session';
    const model = toModelRef(config.model) ?? toModelRef(this.modelConfig);

    const session = await this.ctx.session.create({
      ...(parentID ? { parentID } : {}),
      title,
      agent: 'general',
      ...(model ? { model } : {}),
      ...(config.cwd ? { location: { directory: config.cwd } } : {}),
    });

    return {
      id: session.id,
      parentID,
      title,
      cwd: config.cwd || this.cwd,
      status: 'active',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  async promptSession(sessionId: string, prompt: string, options?: PromptOptions): Promise<SessionResult> {
    if (!this.ctx) throw new Error('OpenCodeAdapter not initialized with context');

    // A rejected prompt must reach the caller: core ignores the returned status,
    // so swallowing it would report a subagent that never received its task.
    await this.ctx.session.prompt({
      sessionID: sessionId,
      text: prompt,
      metadata: options?.metadata,
    });

    return {
      text: '',
      status: 'active',
      usage: { input: 0, output: 0, total: 0 },
    };
  }

  // ---------------------------------------------------------------------------
  // Tools & Scope
  // ---------------------------------------------------------------------------

  getAvailableTools(): Tool[] {
    return [
      { name: 'read', description: 'Read a file', inputSchema: { type: 'object' }, available: true },
      { name: 'write', description: 'Write a file', inputSchema: { type: 'object' }, available: true },
      { name: 'edit', description: 'Edit a file', inputSchema: { type: 'object' }, available: true },
      { name: 'bash', description: 'Execute shell command', inputSchema: { type: 'object' }, available: true },
      { name: 'glob', description: 'Find files by pattern', inputSchema: { type: 'object' }, available: true },
      { name: 'grep', description: 'Search file contents', inputSchema: { type: 'object' }, available: true },
      { name: 'task', description: 'Launch subagent', inputSchema: { type: 'object' }, available: true },
      { name: 'list', description: 'List directory', inputSchema: { type: 'object' }, available: true },
    ];
  }

  /** Register tools with OpenCode (called from v2.ts) */
  async registerTools(office: Office): Promise<void> {
    if (!this.ctx || this.toolsRegistered) return;
    this.toolsRegistered = true;

    const hooks = {
      isChildSession: (sessionId: string) => this.isChildSession(sessionId),
      sessionExists: (sessionId: string) => this.sessionExists(sessionId),
    };
    const defs = buildTools(office, hooks);
    /** The same tool bound to the office of the caller's run. */
    const boundTo = (run: Office, name: string) => buildTools(run, { ...hooks, getOffice: () => run })[name]!;
    const callHost: CallHost = {
      isChild: (sessionId) => this.isChildSession(sessionId),
      exists: (sessionId) => this.sessionExists(sessionId),
      parentModel: async (sessionId) => this.ctx?.session.get({ sessionID: sessionId }),
      createSession: async ({ parentID, title, model }) => {
        const ref = (model ?? toModelRef(this.modelConfig)) as ModelRef | undefined;
        const child = await this.ctx!.session.create({ parentID, title, agent: 'general', ...(ref ? { model: ref } : {}) });
        return child.id;
      },
      prompt: async (sessionId, text) => {
        await this.ctx!.session.prompt({ sessionID: sessionId, text });
      },
    };

    await this.ctx.tool.transform((editor: { add: (tool: unknown) => void }) => {
      editor.add({
        name: 'oficina_call',
        description: CALL_DESCRIPTION,
        input: toJsonSchema(callArgs),
        execute: async (input: unknown, toolCtx: { sessionID: string }) => {
          const dir = await this.resolveSessionDir(toolCtx.sessionID);
          const run = await this.officeFor(dir, toolCtx.sessionID);
          await this.freeSeatsBefore('oficina_call', dir, toolCtx.sessionID);
          const content = await callToDesk(
            run,
            callHost,
            toolCtx.sessionID,
            callArgs.parse(input ?? {}),
          );
          return { content };
        },
      } as never);
      for (const [name, def] of Object.entries(defs)) {
        editor.add({
          name,
          description: def.description,
          input: toJsonSchema(def.args),
          execute: async (input: unknown, toolCtx: { sessionID: string; agent: string; messageID: string }) => {
            const parsed = def.args ? def.args.parse(input ?? {}) : (input ?? {});
            const sessionDir = await this.resolveSessionDir(toolCtx.sessionID);
            const run = await this.officeFor(sessionDir, toolCtx.sessionID, name === 'oficina_plan');
            await this.freeSeatsBefore(name, sessionDir, toolCtx.sessionID);
            const result = await boundTo(run, name).execute(parsed as Record<string, unknown>, {
              directory: sessionDir,
              sessionID: toolCtx.sessionID,
              agent: toolCtx.agent,
              messageID: toolCtx.messageID,
            });
            return {
              content: result.output,
              metadata: result.metadata,
            };
          },
        } as never);
      }
    });
  }

  /** Where there is no run yet there is no seat to free. */
  private async freeSeatsBefore(tool: string, dir: string, sessionID: string): Promise<void> {
    if (!SEAT_TOOLS.has(tool)) return;
    const off = await this.runOffice(dir, sessionID);
    if (off) await freeFinishedSeats(off);
  }

  async checkScope(path: string,_operation: 'read' | 'write' | 'exec'): Promise<ScopeResult> {
    // Delegate to the core sandbox scope guard instead of being a no-op.
    const policy = { mayTouch: ['**'], forbidden: [] as string[] };
    const verdict = await checkScope(this.cwd, path, policy);
    const kindMap: Record<string, ScopeResult['kind']> = {
      sensitive: 'sensitive_file',
      forbidden: 'forbidden',
      'out-of-scope': 'outside_scope',
      'outside-project': 'outside_scope',
      'symlink-escape': 'outside_scope',
    };
    return {
      allowed: verdict.allowed,
      reason: verdict.reason,
      kind: verdict.allowed ? undefined : (kindMap[verdict.kind] ?? 'outside_scope'),
    };
  }

  // ---------------------------------------------------------------------------
  // Subagent Management
  // ---------------------------------------------------------------------------

  async spawnSubagent(config: SubagentConfig): Promise<Subagent> {
    if (!this.ctx) throw new Error('OpenCodeAdapter not initialized with context');

    // Explicit model, else the parent's, else the configured one, else the host default.
    let model = toModelRef(config.model);
    if (!model && config.parentSessionId) {
      try {
        const parent = await this.ctx.session.get({ sessionID: config.parentSessionId });
        model = childModelFrom(parent);
      } catch (err) {
        log.debug('could not read the parent model', { error: String(err) });
      }
    }
    model ??= toModelRef(this.modelConfig);

    const child = await this.ctx.session.create({
      ...(config.parentSessionId ? { parentID: config.parentSessionId } : {}),
      title: config.description || `AI-OFFICE: ${config.name}`,
      agent: 'general',
      ...(model ? { model } : {}),
      ...(config.cwd ? { location: { directory: config.cwd } } : {}),
    });

    if (config.prompt) {
      await this.ctx.session.prompt({
        sessionID: child.id,
        text: config.prompt,
        metadata: config.metadata,
      });
    }

    return {
      sessionId: child.id,
      name: config.name,
      status: 'starting',
      createdAt: new Date().toISOString(),
    };
  }

  async getSubagentResult(subagentId: string): Promise<SubagentResult> {
    let result = '';
    let success = true;
    if (this.ctx?.session?.get) {
      try {
        const sess = await this.ctx.session.get({ sessionID: subagentId });
        result = (sess as unknown as { title?: string })?.title || 'Completed';
      } catch {
        success = false;
      }
    }
    return {
      sessionId: subagentId,
      result,
      success,
      completedAt: new Date().toISOString(),
      usage: { input: 0, output: 0, total: 0 },
    };
  }

  // ---------------------------------------------------------------------------
  // Model Management
  // ---------------------------------------------------------------------------

  getModel(): ModelConfig {
    return this.modelConfig;
  }

  setModel(model: ModelConfig): void {
    this.modelConfig = model;
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  async shutdown(): Promise<void> {
    this.controller.abort();
    this.ctx = null;
    this.initialized = false;
    this.sessionDirCache.clear();
    this.pendingCalls.clear();
  }

  // ---------------------------------------------------------------------------
  // Utilities
  // ---------------------------------------------------------------------------

  async readFile(filePath: string): Promise<string> {
    const fs = await import('node:fs/promises');
    const fullPath = await this.resolveSafePath(filePath);
    return fs.readFile(fullPath, 'utf-8');
  }

  async writeFile(filePath: string, content: string): Promise<void> {
    const fs = await import('node:fs/promises');
    const fullPath = await this.resolveSafePath(filePath);
    await fs.writeFile(fullPath, content, 'utf-8');
  }

  private async resolveSafePath(input: string): Promise<string> {
    const pathMod = await import('node:path');
    const fs = await import('node:fs/promises');
    if (typeof input !== 'string' || input.length === 0) {
      throw new Error('Invalid path: path must be a non-empty string');
    }
    if (input.includes('\0')) {
      throw new Error('Invalid path: NUL byte detected');
    }
    const root = pathMod.resolve(this.cwd);
    const candidate = pathMod.isAbsolute(input)
      ? pathMod.resolve(input)
      : pathMod.resolve(root, input);
    const relative = pathMod.relative(root, candidate);
    if (relative === '..' || relative.startsWith('..' + pathMod.sep) || pathMod.isAbsolute(relative)) {
      throw new Error('Path traversal detected: path resolves outside project root');
    }
    let rootReal = root;
    try { rootReal = await fs.realpath(root); } catch { /* keep lexical root */ }
    try {
      const real = await fs.realpath(candidate);
      const relReal = pathMod.relative(rootReal, real);
      if (relReal === '..' || relReal.startsWith('..' + pathMod.sep) || pathMod.isAbsolute(relReal)) {
        throw new Error('Path traversal detected: symlink escapes project root');
      }
    } catch {
      const parent = pathMod.dirname(candidate);
      try {
        const parentReal = await fs.realpath(parent);
        const relParent = pathMod.relative(rootReal, parentReal);
        if (relParent === '..' || relParent.startsWith('..' + pathMod.sep) || pathMod.isAbsolute(relParent)) {
          throw new Error('Path traversal detected: symlink escapes project root');
        }
      } catch {
        // parent may not exist yet; lexical check already passed
      }
    }
    return candidate;
  }

  async execCommand(cmd: string, args: string[]): Promise<ExecResult> {
    const { spawn } = await import('node:child_process');
    const { once } = await import('node:events');

    return new Promise((resolve) => {
      const child = spawn(cmd, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
      });

      let stdout = '';
      let stderr = '';

      child.stdout?.on('data', (data) => { stdout += data.toString(); });
      child.stderr?.on('data', (data) => { stderr += data.toString(); });

      once(child, 'close').then((args: unknown[]) => {
        const exitCode = (args[0] as number) ?? 1;
        resolve({
          exitCode,
          stdout,
          stderr,
          timedOut: false,
        });
      });

      once(child, 'error').then((args: unknown[]) => {
        const error = args[0] as Error | undefined;
        resolve({
          exitCode: 1,
          stdout,
          stderr: stderr + (error?.message ?? String(error)),
          timedOut: false,
        });
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Internal v2.ts logic moved here
  // ---------------------------------------------------------------------------

  /** Caché de directorio por sesión: cada ventana/proyecto usa SU oficina. */
  async resolveSessionDir(sessionID: string): Promise<string> {
    const cached = this.sessionDirCache.get(sessionID);
    if (cached) return cached;
    try {
      const session = (await this.ctx?.session.get({ sessionID })) as
        | { location?: { directory?: string } }
        | undefined;
      const dir = session?.location?.directory;
      if (typeof dir === 'string' && dir.trim().length > 0) {
        this.sessionDirCache.set(sessionID, dir.trim());
        return dir.trim();
      }
    } catch (err) {
      log.debug('no se pudo resolver el directorio de la sesión', {
        sessionID,
        error: String(err),
      });
    }
    this.sessionDirCache.set(sessionID, this.cwd);
    return this.cwd;
  }

  /** A session with a parent. One the host cannot describe counts as a child (fail closed). */
  async isChildSession(sessionID: string): Promise<boolean> {
    try {
      const session = (await this.ctx?.session.get({ sessionID })) as { parentID?: string } | undefined;
      return !!session?.parentID;
    } catch {
      return true;
    }
  }

  private async parentOf(sessionID: string): Promise<string | undefined> {
    try {
      const session = (await this.ctx?.session.get({ sessionID })) as { parentID?: string } | undefined;
      return session?.parentID;
    } catch {
      return undefined;
    }
  }

  async sessionExists(sessionID: string): Promise<boolean> {
    try {
      return !!(await this.ctx?.session.get({ sessionID }));
    } catch {
      return false;
    }
  }

  /** The office a tool of this session acts on: its own run's, else the directory's. */
  private async officeFor(dir: string, sessionID: string, claim = false): Promise<Office> {
    return (await this.runs.own(dir, sessionID, claim)) ?? this.officeFactory!.get(dir);
  }

  /** The office of the run that covers this session, or undefined. Never creates anything (C14). */
  private async runOffice(dir: string, sessionID: string): Promise<Office | undefined> {
    if (!this.officeFactory) return undefined;
    const own = await this.runs.own(dir, sessionID);
    if (own) return own;
    const root = locateOffice(dir);
    if (root) return this.officeFactory.get(root);
    const off = this.officeFactory.get(dir);
    return off.paths.fallback && existsSync(off.paths.statePath) ? off : undefined;
  }

  /** The office and state for `dir`, or undefined when there is no run there. */
  private async loadRunState(dir: string, sessionID: string) {
    const off = await this.runOffice(dir, sessionID);
    if (!off) return undefined;
    await off.init();
    return { off, state: await off.loadState() };
  }

  /**
   * Whether a session without a seat must not write: it coordinates the run, or a
   * worker seated on an unfinished card is still alive.
   */
  private async isCoordinatorLocked(off: Office, sessionID: string): Promise<boolean> {
    const state = await off.loadState();
    if (state.sessions[sessionID] || state.status !== 'running' || state.halt) return false;
    const open = (card: Card | undefined) => !!card && !['done', 'cancelled'].includes(card.state);
    if (!Object.values(state.cards).some(open)) return false;
    if (state.coordinator?.sessionId === sessionID) return true;
    for (const [worker, binding] of Object.entries(state.sessions)) {
      if (worker === sessionID || !binding.cardId || !open(state.cards[binding.cardId])) continue;
      if (await this.sessionExists(worker)) return true;
    }
    return false;
  }

  /** Why a native tool call may not run, or undefined. */
  private async refusal(off: Office, tool: string, call: GuardCall): Promise<string | undefined> {
    // Someone else's run: no spawn ban, no seatless-child rule and no coordinator write lock.
    const foreign = await this.runs.isForeign(off, call.sessionId);
    if (foreign) call.isChild = false;
    if (SPAWN_TOOLS.has(tool)) {
      if (foreign) return undefined;
      const state = await off.loadState();
      if (!state.halt && isRunOpen(state)) {
        return '[OFICINA] con una corrida abierta no se lanzan agentes por fuera: usá oficina_dispatch (o oficina_call).';
      }
      return undefined;
    }
    if (!foreign && FILE_WRITE_TOOLS.has(tool) && (await this.isCoordinatorLocked(off, call.sessionId))) {
      return '[OFICINA] Sos el coordinador: no edites archivos directamente mientras la corrida está activa. Usá oficina_dispatch para desplegar los subagentes y que ellos trabajen las cards en la mesa, o `oficina_stop` (action="halt") para frenar la corrida y editar vos.';
    }
    const verdict = await checkCall(off, call);
    return verdict.ok ? undefined : verdict.reason;
  }

/** Handle a single host event. Awaitable so tests can wait for it to finish. */
  async handleEvent(event: OpenCodeEvent): Promise<void> {
    if (!this.ctx) return;
    const sessionID = String(event.data?.sessionID ?? '');
    if (!sessionID) return;
    if (event.type === 'session.execution.started') this.running.add(sessionID);
    else if (event.type.startsWith('session.execution.')) this.running.delete(sessionID);
    if (!TURN_END_EVENTS.has(event.type) && event.type !== 'session.execution.failed') return;
    if (TURN_END_EVENTS.has(event.type)) {
      const previous = this.turnEnds.get(sessionID);
      if (previous && previous !== event.type) {
        this.turnEnds.delete(sessionID);
        return;
      }
      this.turnEnds.set(sessionID, event.type);
    }
    try {
      const run = await this.loadRunState(await this.resolveSessionDir(sessionID), sessionID);
      if (!run) return;
      if (event.type === 'session.execution.failed') await onSessionFailed(run.off, sessionID);
      else if (run.state.sessions[sessionID]) await this.push(sessionID, await onSeatIdle(run.off, sessionID));
      // A seated agent that ends wakes its parent by itself: pushing the
      // coordinator meanwhile only makes it poll and call agents twice.
      else if (!Object.keys(run.state.sessions).some((id) => this.running.has(id))) {
        await this.push(sessionID, await this.continuation(run.off, run.state, sessionID));
      }
    } catch (err) {
      log.error('fallo en la auto-continuacion', { error: String(err) });
    }
  }

  /** The turn-end event last handled per session, to count one turn once. */
  private readonly turnEnds = new Map<string, string>();
  /** Sessions with an execution in progress, as far as this plugin instance saw. */
  private readonly running = new Set<string>();

  /** Start auto-continuation event listener */
  private startAutoContinuation(): void {
    if (!this.ctx) return;
    void (async () => {
      try {
        for await (const event of this.ctx!.event.subscribe({ signal: this.controller.signal }) as AsyncIterable<OpenCodeEvent>) {
          await this.handleEvent(event);
        }
      } catch (err) {
        if (!this.controller.signal.aborted) {
          log.error('el stream de eventos se corto', { error: String(err) });
        }
      }
    })();
  }

  private async push(sessionID: string, text: string | undefined): Promise<void> {
    if (!text) return;
    await this.ctx!.session.synthetic({ sessionID, text, description: 'OFICINA' });
  }

  /** What an idle coordinator is told while cards are open. Its count is on disk (C17). */
  private async continuation(off: Office, state: OfficeState, sessionID: string): Promise<string | undefined> {
    const seat = state.coordinator;
    if (seat?.sessionId !== sessionID || state.status !== 'running' || state.halt) return undefined;
    const pending = Object.values(state.cards).filter((c: Card) => !CLOSED_STATES.has(c.state));
    if (pending.length === 0) return undefined;
    if (seat.resumes >= this.maxAutoResumes) {
      log.warn('tope de auto-reanudaciones alcanzado', { sessionID, count: seat.resumes });
      return undefined;
    }
    if (seat.lastResumeAt && Date.now() - Date.parse(seat.lastResumeAt) < 1_500) return undefined;
    await off.runUnderLock(async (fresh) => {
      if (!fresh.coordinator) return;
      fresh.coordinator.resumes += 1;
      fresh.coordinator.lastResumeAt = new Date().toISOString();
      await off.saveState(fresh);
    });

    const { renderMesaBrief, snapshotMesa } = await import('ai-office-core/mesa');
    const mesaBrief = renderMesaBrief(await snapshotMesa(off));
    const mail = await announceMail(off, sessionID);

    return [
      '[OFICINA - auto-continuacion]',
      '',
      `La corrida sigue abierta. Quedan ${pending.length} card(s) sin terminar.`,
      '',
      ...(mail ? [mail, ''] : []),
      ...(mesaBrief ? ['---', '', '**La mesa:**', '', mesaBrief] : []),
      '',
      'Usá `oficina_board` para el panorama y `oficina_mesa` para ver la mesa.',
      'No declares la corrida terminada mientras queden cards sin DONE.',
    ].join('\n');
  }

  /** Pushes new bus messages into a session that is working (C04). */
  private async deliverMail(tool: string, sessionID: string): Promise<void> {
    if (tool.startsWith('oficina_')) return;
    try {
      const off = await this.runOffice(await this.resolveSessionDir(sessionID), sessionID);
      if (off) await this.push(sessionID, await announceMail(off, sessionID));
    } catch (err) {
      log.debug('no se pudo avisar el correo', { error: String(err) });
    }
  }

  /** Register scope guard hooks (called from v2.ts) */
  async registerScopeGuardHooks(): Promise<void> {
    if (!this.ctx) return;

    /** A refusal stops the call; with `enforceScope: false` it is only logged. */
    const stop = (reason: string, detail: Record<string, unknown>): void => {
      log.warn('llamada rechazada', { ...detail, reason });
      if (this.enforceScope) throw new Error(reason);
    };

    await this.ctx.tool.hook('execute.before', async (event: unknown) => {
      const ev = event as { tool?: unknown; input?: unknown; sessionID?: unknown; id?: unknown };
      const tool = String(ev.tool);
      // The office tools authorize themselves; reading tools write nothing.
      if (tool.startsWith('oficina_') || READ_TOOLS.has(tool)) return;

      const sessionId = String(ev.sessionID);
      const dir = await this.resolveSessionDir(sessionId);
      const off = await this.runOffice(dir, sessionId);
      if (!off) return;

      const input = (ev.input ?? {}) as Record<string, unknown>;
      const call: GuardCall = {
        sessionId,
        isChild: await this.isChildSession(sessionId),
        callId: String(ev.id),
        cwd: dir,
        paths: FILE_WRITE_TOOLS.has(tool) ? extractPaths(tool, input) : [],
        // A tool that is neither (Code Mode, MCP) is watched like a shell call:
        // what it writes is only visible afterwards.
        command: FILE_WRITE_TOOLS.has(tool) || SPAWN_TOOLS.has(tool)
          ? undefined
          : SHELL_TOOLS.has(tool) ? extractCommand(input) : tool,
      };

      // Anything that fails here denies the call (C15).
      const reason = await this.refusal(off, tool, call).catch(
        (err: unknown) => `[OFICINA] el guard falló y la llamada no se permite: ${String(err)}`,
      );
      if (reason) stop(reason, { sessionId, tool });
      if (call.command) this.pendingCalls.set(call.callId, call);
    });

    await this.ctx.permission.hook('evaluate', async (event: unknown) => {
      const evPerm = event as { action?: unknown; resources?: unknown[]; sessionID?: unknown; effect?: string; message?: string };
      if (!WRITE_ACTIONS.has(String(evPerm.action))) return;

      const sessionId = String(evPerm.sessionID);
      try {
        const dir = await this.resolveSessionDir(sessionId);
        const off = await this.runOffice(dir, sessionId);
        if (!off) return;
        const verdict = await checkCall(off, {
          sessionId,
          isChild: !(await this.runs.isForeign(off, sessionId)) && (await this.isChildSession(sessionId)),
          callId: `permission-${sessionId}`,
          cwd: dir,
          paths: (evPerm.resources ?? []).map(String),
        });
        if (verdict.ok || !this.enforceScope) return;
        evPerm.effect = 'deny';
        evPerm.message = verdict.reason;
      } catch (err) {
        evPerm.effect = 'deny';
        evPerm.message = `[OFICINA] el guard falló y no se permite: ${String(err)}`;
      }
    });

    // The tripwire detects what a command wrote outside its scope; it does not
    // revert it. The card cannot close until it is reverted.
    await this.ctx.tool.hook('execute.after', async (event: unknown) => {
      const ev = event as { tool?: unknown; sessionID?: unknown; id?: unknown };
      await this.deliverMail(String(ev.tool), String(ev.sessionID));
      const call = this.pendingCalls.get(String(ev.id));
      if (!call) return;
      this.pendingCalls.delete(call.callId);
      const off = await this.runOffice(await this.resolveSessionDir(call.sessionId), call.sessionId);
      if (!off) return;
      const leaked = await afterCall(off, call);
      if (leaked.length === 0) return;
      log.warn('escrituras fuera del scope detectadas', { sessionId: call.sessionId, leaked });
      await off.bus
        .send('peer', {
          from: 'oficina',
          to: ['*'],
          kind: 'NOTICE',
          subject: 'scope',
          body: {
            notice: 'scope',
            message:
              `Cambios fuera de scope (la card no se puede cerrar hasta revertirlos):\n` +
              leaked.map((p) => `  - ${p}`).join('\n'),
          },
        })
        .catch(() => undefined);
    });
  }

  /** Register context/compaction hooks (called from v2.ts) */
  async registerContextHooks(): Promise<void> {
    if (!this.ctx || !this.ctx.session.hook) return;

    await this.ctx.session.hook('context', async (event: unknown) => {
      try {
        const { buildSystemPrompt } = await import('ai-office-core/systemPrompt');
        const ev = event as { sessionID?: string; system?: Array<{ type: string; text: string }> };
        const sid = ev.sessionID;
        const session = typeof sid === 'string' ? sid : '';
        const run = await this.loadRunState(session ? await this.resolveSessionDir(session) : this.cwd, session);
        // Another session's run is none of this one's business.
        if (!run || (session && (await this.runs.isForeign(run.off, session)))) return;
        ev.system?.push({ type: 'text', text: await buildSystemPrompt(run.off, run.state) });
      } catch (err) {
        log.debug('no se pudo inyectar el estado', { error: String(err) });
      }
    });

    await this.ctx.session.hook('compaction', async (event: unknown) => {
      try {
        const { buildSystemPrompt } = await import('ai-office-core/systemPrompt');
        const ev = event as { sessionID?: string; system?: Array<{ type: string; text: string }> };
        const sid = ev.sessionID;
        const session = typeof sid === 'string' ? sid : '';
        const run = await this.loadRunState(session ? await this.resolveSessionDir(session) : this.cwd, session);
        // Another session's run is none of this one's business.
        if (!run || (session && (await this.runs.isForeign(run.off, session)))) return;
        ev.system?.push({ type: 'text', text: await buildSystemPrompt(run.off, run.state) });
      } catch (err) {
        log.debug('no se pudo inyectar el estado al compactar', { error: String(err) });
      }
    });
  }
}

// ============================================================================
// Factory Function for Registration
// ============================================================================

/** Creates an OpenCodeAdapter instance */
export async function createOpenCodeAdapter(config: InitConfig): Promise<OpenCodeAdapter> {
  const adapter = new OpenCodeAdapter();
  await adapter.initialize(config);
  return adapter;
}

// Auto-register when this module is loaded
import { registerAdapter } from 'ai-office-core';
registerAdapter('opencode', createOpenCodeAdapter, true);

// knip-ignore\nexport default OpenCodeAdapter;
