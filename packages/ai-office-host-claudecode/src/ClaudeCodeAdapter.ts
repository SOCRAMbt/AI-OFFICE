/**
 * ClaudeCodeAdapter - HostAdapter implementation for Claude Code.
 *
 * AI-OFFICE orchestrates the HOST, not a model API. This adapter drives the
 * native `claude` CLI (headless `-p` print mode) and ships a native Claude Code
 * plugin (`.claude-plugin/plugin.json` + skills/agents/commands/hooks).
 *
 * There is NO model SDK and NO API key here: authentication and model selection
 * belong to Claude Code itself. The provider/model is chosen by the host.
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
} from 'ai-office-core/host';
import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

// ============================================================================
// Type Definitions
// ============================================================================

type Usage = { input: number; output: number; total: number };

interface ClaudeCodeSessionState {
  sessionId: string;
  cwd: string;
  model?: ModelConfig;
  process: ChildProcess | null;
  lastResult: string;
  lastUsage: Usage;
}

/** Shape of `claude -p --output-format json` output (best-effort parse). */
interface ClaudeJsonResult {
  result?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
}

// ============================================================================
// ClaudeCodeAdapter Implementation
// ============================================================================

export class ClaudeCodeAdapter implements HostAdapter {
  private sessions = new Map<string, ClaudeCodeSessionState>();
  private modelConfig: ModelConfig = { id: 'sonnet', provider: 'anthropic' };
  private initialized = false;
  private cwd: string = process.cwd();

  /** Initialize. No API key: Claude Code handles auth and model selection. */
  async initialize(config: InitConfig): Promise<void> {
    this.cwd = config.projectRoot;
    this.initialized = true;
  }

  // ---------------------------------------------------------------------------
  // Session Management
  // ---------------------------------------------------------------------------

  async createSession(config: SessionConfig): Promise<Session> {
    const sessionId = `claude-code-session-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const model = config.model || this.modelConfig;
    this.sessions.set(sessionId, {
      sessionId,
      cwd: config.cwd || this.cwd,
      model,
      process: null,
      lastResult: '',
      lastUsage: { input: 0, output: 0, total: 0 },
    });
    return {
      id: sessionId,
      parentID: config.parentID,
      title: config.title || 'AI-OFFICE Claude Code Session',
      cwd: config.cwd || this.cwd,
      status: 'active',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  async promptSession(sessionId: string, prompt: string, options?: PromptOptions): Promise<SessionResult> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Session ${sessionId} not found`);
    if (session.process) throw new Error(`Session ${sessionId} already has a running Claude Code task`);
    return this.runClaude(session, prompt, options);
  }

  /**
   * Drives the native `claude` CLI in headless print mode.
   * `claude -p <prompt> --output-format json [--model <id>]`.
   */
  private async runClaude(session: ClaudeCodeSessionState, prompt: string, options?: PromptOptions): Promise<SessionResult> {
    const args = ['-p', prompt, '--output-format', 'json'];
    const model = session.model?.id || this.modelConfig.id;
    if (model) args.push('--model', model);
    if (options?.systemPrompt) args.push('--append-system-prompt', options.systemPrompt);

    const child = spawn('claude', args, { cwd: session.cwd, stdio: ['ignore', 'pipe', 'pipe'], shell: false });
    session.process = child;
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (data: Buffer) => { stdout += data.toString(); });
    child.stderr?.on('data', (data: Buffer) => { stderr += data.toString(); });
    try {
      const [exitCode] = await Promise.race([
        once(child, 'close'),
        once(child, 'error').then(([error]) => { throw error; }),
      ]);
      const parsed = this.parseResult(stdout);
      session.lastResult = parsed.text || stdout.trim();
      session.lastUsage = parsed.usage;
      if (exitCode !== 0) {
        return { text: session.lastResult, status: 'failed', error: stderr || `claude exited with code ${exitCode}`, usage: session.lastUsage };
      }
      return { text: session.lastResult, status: 'active', usage: session.lastUsage };
    } finally {
      session.process = null;
    }
  }

  /** Parses `claude --output-format json`; falls back to raw text. */
  private parseResult(output: string): { text: string; usage: Usage } {
    const usage: Usage = { input: 0, output: 0, total: 0 };
    const trimmed = output.trim();
    if (trimmed) {
      try {
        const parsed = JSON.parse(trimmed) as ClaudeJsonResult;
        usage.input = parsed.usage?.input_tokens || 0;
        usage.output = parsed.usage?.output_tokens || 0;
        usage.total = usage.input + usage.output;
        return { text: parsed.result || '', usage };
      } catch {
        /* not JSON: fall through to raw text */
      }
    }
    return { text: trimmed, usage };
  }

  // ---------------------------------------------------------------------------
  // Tools & Scope
  // ---------------------------------------------------------------------------

  getAvailableTools(): Tool[] {
    return [
      { name: 'read', description: 'Read a file', inputSchema: { type: 'object', properties: { path: { type: 'string' } } }, available: true },
      { name: 'write', description: 'Write a file', inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } } }, available: true },
      { name: 'edit', description: 'Edit a file', inputSchema: { type: 'object', properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } } }, available: true },
      { name: 'bash', description: 'Execute shell command', inputSchema: { type: 'object', properties: { command: { type: 'string' } } }, available: true },
      { name: 'glob', description: 'Find files by pattern', inputSchema: { type: 'object', properties: { pattern: { type: 'string' } } }, available: true },
      { name: 'grep', description: 'Search file contents', inputSchema: { type: 'object', properties: { pattern: { type: 'string' } } }, available: true },
      { name: 'list', description: 'List directory', inputSchema: { type: 'object', properties: { path: { type: 'string' } } }, available: true },
    ];
  }

  async checkScope(path: string, _operation: 'read' | 'write' | 'exec'): Promise<ScopeResult> {
    const sensitivePatterns = [
      /\.env$/,
      /\.env\./,
      /\.npmrc$/,
      /\.git\/.*/,
      /id_rsa/,
      /id_ed25519/,
      /\.pem$/,
      /\.key$/,
    ];
    if (sensitivePatterns.some((p) => p.test(path))) {
      return { allowed: false, reason: 'Sensitive file', kind: 'sensitive_file' };
    }
    return { allowed: true };
  }

  // ---------------------------------------------------------------------------
  // Subagent Management
  // ---------------------------------------------------------------------------

  async spawnSubagent(config: SubagentConfig): Promise<Subagent> {
    const subagentId = `claude-code-subagent-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    this.sessions.set(subagentId, {
      sessionId: subagentId,
      cwd: config.cwd || this.cwd,
      model: config.model || this.modelConfig,
      process: null,
      lastResult: '',
      lastUsage: { input: 0, output: 0, total: 0 },
    });
    if (config.prompt) await this.promptSession(subagentId, config.prompt);
    return { sessionId: subagentId, name: config.name, status: 'starting', createdAt: new Date().toISOString() };
  }

  async getSubagentResult(subagentId: string): Promise<SubagentResult> {
    const sub = this.sessions.get(subagentId);
    return {
      sessionId: subagentId,
      result: sub?.lastResult || '',
      success: Boolean(sub),
      completedAt: new Date().toISOString(),
      usage: sub?.lastUsage || { input: 0, output: 0, total: 0 },
    };
  }

  // ---------------------------------------------------------------------------
  // Model Management (host-selected; passed through to the CLI)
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
    for (const session of this.sessions.values()) session.process?.kill();
    this.sessions.clear();
    this.initialized = false;
  }

  // ---------------------------------------------------------------------------
  // Utilities
  // ---------------------------------------------------------------------------

  async readFile(filePath: string): Promise<string> {
    const fs = await import('node:fs/promises');
    return fs.readFile(await this.resolveSafePath(filePath), 'utf-8');
  }

  async writeFile(filePath: string, content: string): Promise<void> {
    const fs = await import('node:fs/promises');
    await fs.writeFile(await this.resolveSafePath(filePath), content, 'utf-8');
  }

  private async resolveSafePath(input: string): Promise<string> {
    const pathMod = await import('node:path');
    if (typeof input !== 'string' || input.length === 0) throw new Error('Invalid path: path must be a non-empty string');
    if (input.includes('\0')) throw new Error('Invalid path: NUL byte detected');
    const root = pathMod.resolve(this.cwd);
    const candidate = pathMod.isAbsolute(input) ? pathMod.resolve(input) : pathMod.resolve(root, input);
    const relative = pathMod.relative(root, candidate);
    if (relative === '..' || relative.startsWith('..' + pathMod.sep) || pathMod.isAbsolute(relative)) {
      throw new Error('Path traversal detected: path resolves outside project root');
    }
    return candidate;
  }

  async execCommand(cmd: string, args: string[]): Promise<ExecResult> {
    const child = spawn(cmd, args, { cwd: this.cwd, stdio: ['ignore', 'pipe', 'pipe'], shell: false });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (data: Buffer) => { stdout += data.toString(); });
    child.stderr?.on('data', (data: Buffer) => { stderr += data.toString(); });
    const [exitCode] = await once(child, 'close');
    return { exitCode: typeof exitCode === 'number' ? exitCode : 1, stdout, stderr, timedOut: false };
  }
}

// ============================================================================
// Factory Function for Registration
// ============================================================================

/** Creates a ClaudeCodeAdapter instance. */
export async function createClaudeCodeAdapter(config: InitConfig): Promise<ClaudeCodeAdapter> {
  const adapter = new ClaudeCodeAdapter();
  await adapter.initialize(config);
  return adapter;
}

// Auto-register when this module is loaded.
import { registerAdapter } from 'ai-office-core';
registerAdapter('claude-code', createClaudeCodeAdapter, false);

// knip-ignore\nexport default ClaudeCodeAdapter;