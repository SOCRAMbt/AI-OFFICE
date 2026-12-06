/**
 * CursorAdapter - RETIRED host adapter (no headless execution surface).
 *
 * Verified against official Cursor docs: Cursor exposes a native rules/plugin
 * CONFIGURATION surface (`.cursor/rules/*.mdc`, `.cursor-plugin/marketplace.json`)
 * but no documented headless prompt-execution API that AI-OFFICE can drive. The
 * previous adapter fabricated a `vscode.chat` API that does not exist; that has
 * been removed rather than preserved.
 *
 * AI-OFFICE orchestrates HOSTS with a real headless surface. This adapter keeps
 * the HostAdapter contract so existing registrations do not break, but performs
 * no model calls, reads no keys, and reports a clear "not supported" result.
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

const RETIRED_MESSAGE =
  'Cursor has no documented headless prompt-execution API (only a rules/plugin configuration surface: .cursor/rules/*.mdc, .cursor-plugin/marketplace.json). Use the Cursor Agents Window interactively, or a supported headless host (codex, claude-code, antigravity, opencode).';

interface CursorSessionState {
  sessionId: string;
  cwd: string;
  model?: ModelConfig;
}

export class CursorAdapter implements HostAdapter {
  private sessions = new Map<string, CursorSessionState>();
  private modelConfig: ModelConfig = { id: 'default', provider: 'cursor' };
  private initialized = false;
  private cwd: string = process.cwd();

  async initialize(config: InitConfig): Promise<void> {
    this.cwd = config.projectRoot;
    this.initialized = true;
  }

  async createSession(config: SessionConfig): Promise<Session> {
    const sessionId = `cursor-session-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    this.sessions.set(sessionId, { sessionId, cwd: config.cwd || this.cwd, model: config.model || this.modelConfig });
    return {
      id: sessionId,
      parentID: config.parentID,
      title: config.title || 'AI-OFFICE Cursor Session (retired)',
      cwd: config.cwd || this.cwd,
      status: 'active',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  async promptSession(_sessionId: string, _prompt: string, _options?: PromptOptions): Promise<SessionResult> {
    return { text: '', status: 'failed', error: RETIRED_MESSAGE, usage: { input: 0, output: 0, total: 0 } };
  }

  getAvailableTools(): Tool[] {
    return [
      { name: 'read', description: 'Read a file', inputSchema: { type: 'object' }, available: true },
      { name: 'write', description: 'Write a file', inputSchema: { type: 'object' }, available: true },
      { name: 'edit', description: 'Edit a file', inputSchema: { type: 'object' }, available: true },
      { name: 'bash', description: 'Execute shell command', inputSchema: { type: 'object' }, available: true },
      { name: 'glob', description: 'Find files by pattern', inputSchema: { type: 'object' }, available: true },
      { name: 'grep', description: 'Search file contents', inputSchema: { type: 'object' }, available: true },
      { name: 'list', description: 'List directory', inputSchema: { type: 'object' }, available: true },
    ];
  }

  async checkScope(path: string, _operation: 'read' | 'write' | 'exec'): Promise<ScopeResult> {
    const sensitivePatterns = [/\.env$/, /\.env\./, /\.npmrc$/, /\.git\/.*/, /id_rsa/, /id_ed25519/, /\.pem$/, /\.key$/];
    if (sensitivePatterns.some((p) => p.test(path))) return { allowed: false, reason: 'Sensitive file', kind: 'sensitive_file' };
    return { allowed: true };
  }

  async spawnSubagent(config: SubagentConfig): Promise<Subagent> {
    const subagentId = `cursor-subagent-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    await this.createSession({ title: config.name, cwd: config.cwd || this.cwd, model: config.model, parentID: subagentId });
    return { sessionId: subagentId, name: config.name, status: 'failed', createdAt: new Date().toISOString() };
  }

  async getSubagentResult(subagentId: string): Promise<SubagentResult> {
    return { sessionId: subagentId, result: '', success: false, error: RETIRED_MESSAGE, completedAt: new Date().toISOString(), usage: { input: 0, output: 0, total: 0 } };
  }

  getModel(): ModelConfig {
    return this.modelConfig;
  }

  setModel(model: ModelConfig): void {
    this.modelConfig = model;
  }

  async shutdown(): Promise<void> {
    this.sessions.clear();
    this.initialized = false;
  }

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
    if (typeof input !== 'string' || input.length === 0) throw new Error('Invalid path');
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
    const child: ChildProcess = spawn(cmd, args, { cwd: this.cwd, stdio: ['ignore', 'pipe', 'pipe'], shell: false });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (data: Buffer) => { stdout += data.toString(); });
    child.stderr?.on('data', (data: Buffer) => { stderr += data.toString(); });
    const [exitCode] = await once(child, 'close');
    return { exitCode: typeof exitCode === 'number' ? exitCode : 1, stdout, stderr, timedOut: false };
  }
}

export async function createCursorAdapter(config: InitConfig): Promise<CursorAdapter> {
  const adapter = new CursorAdapter();
  await adapter.initialize(config);
  return adapter;
}

import { registerAdapter } from 'ai-office-core';
registerAdapter('cursor', createCursorAdapter, false);

// knip-ignore\nexport default CursorAdapter;