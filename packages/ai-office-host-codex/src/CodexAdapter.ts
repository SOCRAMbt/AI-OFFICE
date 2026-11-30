/**
 * CodexAdapter - HostAdapter implementation for the Codex CLI.
 *
 * `codex exec --json` is a bounded, JSONL-producing workflow. It is not a
 * JSON-RPC server, so each prompt is an exec invocation while the adapter
 * retains the logical AI-OFFICE session and latest result.
 */
import type { HostAdapter, SessionConfig, Session, SessionResult, PromptOptions, Tool, ScopeResult, SubagentConfig, Subagent, SubagentResult, ModelConfig, InitConfig, ExecResult } from 'ai-office-core/host';
import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

type Usage = { input: number; output: number; total: number };
type CodexSessionState = { sessionId: string; cwd: string; model?: ModelConfig; process: ChildProcess | null; lastResult: string; lastUsage: Usage };
type CodexEvent = { item?: { text?: string; content?: string; message?: string; usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number } }; message?: string; result?: string; response?: string; usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number } };

export class CodexAdapter implements HostAdapter {
  private sessions = new Map<string, CodexSessionState>();
  private modelConfig: ModelConfig = { id: 'gpt-5-codex', provider: 'openai' };
  private initialized = false;
  private cwd = process.cwd();

  async initialize(config: InitConfig): Promise<void> { this.cwd = config.projectRoot; this.initialized = true; }

  async createSession(config: SessionConfig): Promise<Session> {
    const sessionId = config.parentID || `codex-session-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    this.sessions.set(sessionId, { sessionId, cwd: config.cwd || this.cwd, model: config.model || this.modelConfig, process: null, lastResult: '', lastUsage: { input: 0, output: 0, total: 0 } });
    return { id: sessionId, parentID: config.parentID, title: config.title || 'AI-OFFICE Codex Session', cwd: config.cwd || this.cwd, status: 'active', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  }

  async promptSession(sessionId: string, prompt: string, options?: PromptOptions): Promise<SessionResult> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Session ${sessionId} not found`);
    if (session.process) throw new Error(`Session ${sessionId} already has a running Codex task`);
    return this.runCodexExec(session, prompt, options);
  }

  private async runCodexExec(session: CodexSessionState, prompt: string, options?: PromptOptions): Promise<SessionResult> {
    const args = ['exec', '--json', '--sandbox', 'workspace-write'];
    const model = session.model?.id || this.modelConfig.id;
    if (model) args.push('--model', model);
    if (options?.systemPrompt) args.push('--config', `developer_instructions=${JSON.stringify(options.systemPrompt)}`);
    args.push(prompt);
    const child = spawn('codex', args, { cwd: session.cwd, stdio: ['ignore', 'pipe', 'pipe'], shell: false });
    session.process = child;
    let stdout = ''; let stderr = '';
    child.stdout?.on('data', (data: Buffer) => { stdout += data.toString(); });
    child.stderr?.on('data', (data: Buffer) => { stderr += data.toString(); });
    try {
      const [exitCode] = await Promise.race([once(child, 'close'), once(child, 'error').then(([error]) => { throw error; })]);
      const parsed = this.parseJsonl(stdout);
      session.lastResult = parsed.text || stdout.trim();
      session.lastUsage = parsed.usage;
      if (exitCode !== 0) return { text: session.lastResult, status: 'failed', error: stderr || `codex exec exited with code ${exitCode}`, usage: session.lastUsage };
      return { text: session.lastResult, status: 'active', usage: session.lastUsage };
    } finally { session.process = null; }
  }

  private parseJsonl(output: string): { text: string; usage: Usage } {
    const texts: string[] = []; const usage: Usage = { input: 0, output: 0, total: 0 };
    for (const line of output.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const event = JSON.parse(line) as CodexEvent;
        const text = event.item?.text || event.item?.content || event.item?.message || event.result || event.response || event.message;
        if (typeof text === 'string') texts.push(text);
        const reported = event.item?.usage || event.usage;
        if (reported) { usage.input += reported.input_tokens || 0; usage.output += reported.output_tokens || 0; usage.total += reported.total_tokens || 0; }
      } catch { /* preserve only structured JSONL events */ }
    }
    if (usage.total === 0) usage.total = usage.input + usage.output;
    return { text: texts.at(-1) || '', usage };
  }

  getAvailableTools(): Tool[] { return ['read', 'write', 'edit', 'bash', 'glob', 'grep', 'list'].map(name => ({ name, description: `${name} through Codex`, inputSchema: { type: 'object' }, available: true })); }
  async checkScope(filePath: string, _operation: 'read' | 'write' | 'exec'): Promise<ScopeResult> { return /\.env($|\.)|\.npmrc$|\.git[\\/]|id_(rsa|ed25519)|\.(pem|key)$/i.test(filePath) ? { allowed: false, reason: 'Sensitive file', kind: 'sensitive_file' } : { allowed: true }; }

  async spawnSubagent(config: SubagentConfig): Promise<Subagent> {
    const subagentId = `codex-subagent-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    await this.createSession({ title: config.name, cwd: config.cwd || this.cwd, model: config.model, parentID: subagentId });
    if (config.prompt) await this.promptSession(subagentId, config.prompt);
    return { sessionId: subagentId, name: config.name, status: 'starting', createdAt: new Date().toISOString() };
  }
  async getSubagentResult(subagentId: string): Promise<SubagentResult> { const sub = this.sessions.get(subagentId); return { sessionId: subagentId, result: sub?.lastResult || '', success: Boolean(sub), completedAt: new Date().toISOString(), usage: sub?.lastUsage || { input: 0, output: 0, total: 0 } }; }
  getModel(): ModelConfig { return this.modelConfig; }
  setModel(model: ModelConfig): void { this.modelConfig = model; }
  async shutdown(): Promise<void> { for (const session of this.sessions.values()) session.process?.kill(); this.sessions.clear(); this.initialized = false; }

  async readFile(filePath: string): Promise<string> { const fs = await import('node:fs/promises'); return fs.readFile(await this.resolveSafePath(filePath), 'utf-8'); }
  async writeFile(filePath: string, content: string): Promise<void> { const fs = await import('node:fs/promises'); await fs.writeFile(await this.resolveSafePath(filePath), content, 'utf-8'); }
  private async resolveSafePath(input: string): Promise<string> {
    const pathMod = await import('node:path');
    if (!input || input.includes('\0')) throw new Error('Invalid path');
    const root = pathMod.resolve(this.cwd); const candidate = pathMod.resolve(root, input); const relative = pathMod.relative(root, candidate);
    if (relative === '..' || relative.startsWith(`..${pathMod.sep}`) || pathMod.isAbsolute(relative)) throw new Error('Path traversal detected: path resolves outside project root');
    return candidate;
  }
  async execCommand(cmd: string, args: string[]): Promise<ExecResult> {
    const child = spawn(cmd, args, { cwd: this.cwd, stdio: ['ignore', 'pipe', 'pipe'], shell: false }); let stdout = ''; let stderr = '';
    child.stdout?.on('data', (data: Buffer) => { stdout += data.toString(); }); child.stderr?.on('data', (data: Buffer) => { stderr += data.toString(); });
    const [exitCode] = await once(child, 'close'); return { exitCode: typeof exitCode === 'number' ? exitCode : 1, stdout, stderr, timedOut: false };
  }
}

export async function createCodexAdapter(config: InitConfig): Promise<CodexAdapter> { const adapter = new CodexAdapter(); await adapter.initialize(config); return adapter; }
import { registerAdapter } from 'ai-office-core';
registerAdapter('codex', createCodexAdapter, undefined, false);
export default CodexAdapter;
