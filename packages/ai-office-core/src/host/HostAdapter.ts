/**
 * HostAdapter v2 - Capability-based Universal Interface for AI Coding Platform Integration
 *
 * Every platform adapter declares its capabilities and implements only the methods it supports.
 * The core engine checks capabilities before calling methods - zero platform SDKs in core.
 */

// Types imported via re-export in index.ts

// ============================================================================
// Capability Flags
// ============================================================================

/**
 * Capability flags that adapters declare to indicate what they support.
 * Core checks these before calling any method.
 */
export interface AdapterCapabilities {
  /** Can create new sessions */
  canCreateSession: boolean;
  /** Can send prompts to sessions */
  canPromptSession: boolean;
  /** Can list available tools */
  canListTools: boolean;
  /** Can check scope permissions */
  canCheckScope: boolean;
  /** Can spawn subagents */
  canSpawnSubagents: boolean;
  /** Can get subagent results */
  canGetSubagentResult: boolean;
  /** Can get current model config */
  canGetModel: boolean;
  /** Can set model config */
  canSetModel: boolean;
  /** Can initialize with platform config */
  canInitialize: boolean;
  /** Can shutdown cleanly */
  canShutdown: boolean;
  /** Can read files */
  canReadFiles: boolean;
  /** Can write files */
  canWriteFiles: boolean;
  /** Can execute shell commands */
  canExecCommand: boolean;
  /** Can watch file changes */
  canWatchFiles: boolean;
  /** Can get metrics/monitoring data */
  canGetMetrics: boolean;
  /** Can broadcast messages to sessions */
  canBroadcast: boolean;
}

/**
 * Default capabilities - all false. Adapters must explicitly opt-in.
 */
export const DEFAULT_CAPABILITIES: AdapterCapabilities = {
  canCreateSession: false,
  canPromptSession: false,
  canListTools: false,
  canCheckScope: false,
  canSpawnSubagents: false,
  canGetSubagentResult: false,
  canGetModel: false,
  canSetModel: false,
  canInitialize: false,
  canShutdown: false,
  canReadFiles: false,
  canWriteFiles: false,
  canExecCommand: false,
  canWatchFiles: false,
  canGetMetrics: false,
  canBroadcast: false,
};

// ============================================================================
// Configuration Types
// ============================================================================

/** Session creation configuration */
export interface SessionConfig {
  /** Parent session ID for subagent inheritance */
  parentID?: string;
  /** Session title/description */
  title?: string;
  /** Working directory for the session */
  cwd?: string;
  /** Initial prompt to send */
  initialPrompt?: string;
  /** Model configuration override */
  model?: ModelConfig;
  /** Metadata for tracking */
  metadata?: Record<string, unknown>;
}

/** Session representation */
export interface Session {
  /** Unique session identifier */
  id: string;
  /** Parent session ID if this is a subagent */
  parentID?: string;
  /** Session title */
  title: string;
  /** Current working directory */
  cwd: string;
  /** Session status */
  status: 'active' | 'idle' | 'completed' | 'failed';
  /** Creation timestamp */
  createdAt: string;
  /** Last activity timestamp */
  updatedAt: string;
}

/** Prompt execution options */
export interface PromptOptions {
  /** System prompt override */
  systemPrompt?: string;
  /** Temperature for generation */
  temperature?: number;
  /** Max tokens for response */
  maxTokens?: number;
  /** Whether to stream the response */
  stream?: boolean;
  /** Additional metadata */
  metadata?: Record<string, unknown>;
}

/** Result of a prompt execution */
export interface SessionResult {
  /** Response text */
  text: string;
  /** Tool calls made during execution */
  toolCalls?: ToolCall[];
  /** Token usage */
  usage?: TokenUsage;
  /** Session status after execution */
  status: 'active' | 'idle' | 'completed' | 'failed';
  /** Error if execution failed */
  error?: string;
}

/** Tool call representation */
export interface ToolCall {
  /** Tool name */
  name: string;
  /** Tool input arguments */
  input: Record<string, unknown>;
  /** Tool output/result */
  output?: unknown;
  /** Whether the call succeeded */
  success: boolean;
  /** Error if failed */
  error?: string;
}

/** Token usage tracking */
export interface TokenUsage {
  /** Input tokens */
  input: number;
  /** Output tokens */
  output: number;
  /** Total tokens */
  total: number;
  /** Cache read tokens (if supported) */
  cacheRead?: number;
  /** Cache write tokens (if supported) */
  cacheWrite?: number;
}

/** Tool definition for platform capabilities */
export interface Tool {
  /** Tool name */
  name: string;
  /** Tool description */
  description: string;
  /** JSON Schema for input validation */
  inputSchema: Record<string, unknown>;
  /** Whether tool is available in current context */
  available: boolean;
}

/** Scope check result */
export interface ScopeResult {
  /** Whether the operation is allowed */
  allowed: boolean;
  /** Reason if not allowed */
  reason?: string;
  /** Violation kind */
  kind?: 'forbidden' | 'outside_scope' | 'sensitive_file';
}

/** Subagent configuration */
export interface SubagentConfig {
  /** Agent name/role */
  name: string;
  /** Agent description */
  description: string;
  /** System prompt for the subagent */
  systemPrompt: string;
  /** Initial user prompt */
  prompt: string;
  /** Working directory */
  cwd?: string;
  /** Model configuration */
  model?: ModelConfig;
  /** Parent session ID */
  parentSessionId: string;
  /** Associated card ID (for scope inheritance) */
  cardId?: string;
  /** Metadata */
  metadata?: Record<string, unknown>;
}

/** Subagent representation */
export interface Subagent {
  /** Subagent session ID */
  sessionId: string;
  /** Agent name */
  name: string;
  /** Current status */
  status: 'starting' | 'running' | 'completed' | 'failed';
  /** Creation timestamp */
  createdAt: string;
}

/** Subagent execution result */
export interface SubagentResult {
  /** Subagent session ID */
  sessionId: string;
  /** Final result text */
  result: string;
  /** Whether execution succeeded */
  success: boolean;
  /** Error if failed */
  error?: string;
  /** Token usage */
  usage?: TokenUsage;
  /** Completion timestamp */
  completedAt: string;
}

/** Model configuration */
export interface ModelConfig {
  /** Model identifier */
  id: string;
  /** Provider identifier */
  provider: string;
  /** Model variant (if applicable) */
  variant?: string;
  /** Model parameters */
  parameters?: Record<string, unknown>;
}

/** Initialization configuration */
export interface InitConfig {
  /** Project root directory */
  projectRoot: string;
  /** Platform-specific configuration */
  platformConfig?: Record<string, unknown>;
  /** Whether to enable debug logging */
  debug?: boolean;
}

/** Command execution result */
export interface ExecResult {
  /** Exit code */
  exitCode: number;
  /** Standard output */
  stdout: string;
  /** Standard error */
  stderr: string;
  /** Whether command timed out */
  timedOut: boolean;
}

/** File watch event */
export interface FileWatchEvent {
  /** Event type */
  type: 'change' | 'create' | 'delete';
  /** File path */
  path: string;
  /** Timestamp */
  timestamp: string;
}

/** Metrics data */
export interface AdapterMetrics {
  /** Active sessions count */
  activeSessions: number;
  /** Total tokens used */
  totalTokens: number;
  /** Average response time ms */
  avgResponseTimeMs: number;
  /** Error rate */
  errorRate: number;
  /** Platform-specific metrics */
  platformData?: Record<string, unknown>;
}

/** Broadcast message */
export interface BroadcastMessage {
  /** Target session IDs (empty = all) */
  targetSessionIds?: string[];
  /** Message payload */
  payload: unknown;
  /** Message type */
  type: string;
}

// ============================================================================
// HostAdapter Constructor Interface (for static capabilities)
// ============================================================================

/**
 * Constructor interface for HostAdapter - includes static capabilities property.
 * This is how we enforce that adapter classes declare their capabilities.
 */
export interface HostAdapterConstructor {
  new (...args: unknown[]): HostAdapter;
  readonly capabilities: AdapterCapabilities;
  NotImplementedError: typeof NotImplementedError;
}

// ============================================================================
// HostAdapter v2 Interface - Capability-Based
// ============================================================================

/**
 * HostAdapter v2 - The capability-based universal interface.
 *
 * Adapters declare capabilities via static `capabilities` property on their constructor.
 * Core engine checks capabilities before calling any method.
 * Methods not supported by an adapter's capabilities will throw NotImplementedError.
 */
export interface HostAdapter {
  // ---------------------------------------------------------------------------
  // Session Management (conditional on capabilities)
  // ---------------------------------------------------------------------------

  /**
   * Creates a new session on the host platform.
   * @requires canCreateSession
   * @param config - Session configuration
   * @returns The created session
   * @throws NotImplementedError if canCreateSession is false
   */
  createSession?(config: SessionConfig): Promise<Session>;

  /**
   * Sends a prompt to a session and gets the result.
   * @requires canPromptSession
   * @param sessionId - Target session ID
   * @param prompt - User prompt text
   * @param options - Execution options
   * @returns Execution result with response, tool calls, and usage
   * @throws NotImplementedError if canPromptSession is false
   */
  promptSession?(sessionId: string, prompt: string, options?: PromptOptions): Promise<SessionResult>;

  // ---------------------------------------------------------------------------
  // Tools & Scope (conditional on capabilities)
  // ---------------------------------------------------------------------------

  /**
   * Returns all tools available on this platform.
   * @requires canListTools
   * @returns Array of tool definitions
   * @throws NotImplementedError if canListTools is false
   */
  getAvailableTools?(): Tool[];

  /**
   * Checks if a path/operation is within the allowed scope.
   * @requires canCheckScope
   * @param path - File or directory path to check
   * @param operation - Type of operation
   * @returns Scope check result
   * @throws NotImplementedError if canCheckScope is false
   */
  checkScope?(path: string, operation: 'read' | 'write' | 'exec'): Promise<ScopeResult>;

  // ---------------------------------------------------------------------------
  // Subagent Management (conditional on capabilities)
  // ---------------------------------------------------------------------------

  /**
   * Spawns a subagent (child session) on the host platform.
   * @requires canSpawnSubagents
   * @param config - Subagent configuration
   * @returns The spawned subagent
   * @throws NotImplementedError if canSpawnSubagents is false
   */
  spawnSubagent?(config: SubagentConfig): Promise<Subagent>;

  /**
   * Gets the result of a completed subagent.
   * @requires canGetSubagentResult
   * @param subagentId - Subagent session ID
   * @returns Subagent execution result
   * @throws NotImplementedError if canGetSubagentResult is false
   */
  getSubagentResult?(subagentId: string): Promise<SubagentResult>;

  // ---------------------------------------------------------------------------
  // Model Management (conditional on capabilities)
  // ---------------------------------------------------------------------------

  /**
   * Gets the current model configuration.
   * @requires canGetModel
   * @returns Current model config
   * @throws NotImplementedError if canGetModel is false
   */
  getModel?(): ModelConfig;

  /**
   * Sets the model configuration for future sessions.
   * @requires canSetModel
   * @param model - New model configuration
   * @throws NotImplementedError if canSetModel is false
   */
  setModel?(model: ModelConfig): void;

  // ---------------------------------------------------------------------------
  // Lifecycle (required - all adapters must implement)
  // ---------------------------------------------------------------------------

  /**
   * Initializes the adapter with platform-specific configuration.
   * @param config - Initialization configuration
   */
  initialize(config: InitConfig): Promise<void>;

  /**
   * Shuts down the adapter and cleans up resources.
   */
  shutdown(): Promise<void>;

  // ---------------------------------------------------------------------------
  // Filesystem (conditional on capabilities)
  // ---------------------------------------------------------------------------

  /**
   * Reads a file from the filesystem.
   * @requires canReadFiles
   * @param path - File path (relative to project root)
   * @returns File contents
   * @throws NotImplementedError if canReadFiles is false
   */
  readFile?(path: string): Promise<string>;

  /**
   * Writes a file to the filesystem.
   * @requires canWriteFiles
   * @param path - File path (relative to project root)
   * @param content - File content
   * @throws NotImplementedError if canWriteFiles is false
   */
  writeFile?(path: string, content: string): Promise<void>;

  /**
   * Executes a shell command.
   * @requires canExecCommand
   * @param cmd - Command to execute
   * @param args - Command arguments
   * @returns Execution result
   * @throws NotImplementedError if canExecCommand is false
   */
  execCommand?(cmd: string, args: string[]): Promise<ExecResult>;

  // ---------------------------------------------------------------------------
  // Extended Capabilities (conditional)
  // ---------------------------------------------------------------------------

  /**
   * Watches for file changes.
   * @requires canWatchFiles
   * @param paths - Paths to watch
   * @param callback - Event handler
   * @returns Cleanup function
   * @throws NotImplementedError if canWatchFiles is false
   */
  watchFiles?(paths: string[], callback: (event: FileWatchEvent) => void): Promise<() => void>;

  /**
   * Gets adapter metrics.
   * @requires canGetMetrics
   * @returns Current metrics
   * @throws NotImplementedError if canGetMetrics is false
   */
  getMetrics?(): Promise<AdapterMetrics>;

  /**
   * Broadcasts a message to sessions.
   * @requires canBroadcast
   * @param message - Broadcast message
   * @throws NotImplementedError if canBroadcast is false
   */
  broadcast?(message: BroadcastMessage): Promise<void>;
}

// ============================================================================
// Capability Validation Helpers
// ============================================================================

/**
 * Error thrown when an adapter method is called but not supported by capabilities.
 */
export class NotImplementedError extends Error {
  constructor(method: string, capability: string) {
    super(`Method ${method} not implemented: adapter does not declare capability ${capability}`);
    this.name = 'NotImplementedError';
  }
}

/**
 * Validates that an adapter supports a required capability.
 * @param adapter - The adapter instance
 * @param capability - Required capability key
 * @param method - Method name for error message
 * @throws NotImplementedError if capability not declared
 */
export function assertCapability(
  adapter: HostAdapter,
  capability: keyof AdapterCapabilities,
  method: string
): void {
  const ctor = adapter.constructor as HostAdapterConstructor;
  const caps = ctor?.capabilities;
  if (!caps || !caps[capability]) {
    throw new NotImplementedError(method, capability);
  }
}

/**
 * Checks if an adapter supports a capability.
 */
export function hasCapability(
  adapter: HostAdapter,
  capability: keyof AdapterCapabilities
): boolean {
  const ctor = adapter.constructor as HostAdapterConstructor;
  const caps = ctor?.capabilities;
  return !!caps?.[capability];
}

/**
 * Gets all capabilities declared by an adapter.
 */
export function getCapabilities(adapter: HostAdapter): AdapterCapabilities {
  const ctor = adapter.constructor as HostAdapterConstructor;
  return ctor?.capabilities ?? DEFAULT_CAPABILITIES;
}

// Re-export PlatformCapabilities and getPlatformCapabilities from PlatformType
export type { PlatformCapabilities } from './PlatformType.js';
export { getPlatformCapabilities } from './PlatformType.js';