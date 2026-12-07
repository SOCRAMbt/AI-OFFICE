/**
 * PlatformType - Supported AI coding platforms
 *
 * Each platform has a unique identifier used by the AdapterFactory
 * for auto-detection and explicit creation.
 */
export type PlatformType =
  | 'opencode'
  | 'cursor'
  | 'codex'
  | 'claude-code'
  | 'grok'
  | 'gemini'
  | 'antigravity';

/**
 * Environment variable mapping for platform auto-detection.
 *
 * ORDER MATTERS: the first platform (in declaration order) with a matching
 * env var wins. `antigravity` is declared FIRST so its `ANTIGRAVITY_*` vars
 * take priority over any ambient provider keys.
 *
 * Retired hosts (cursor, grok, gemini) have NO detection env vars: they are no
 * longer installable targets (use the `proof-of-done` skill instead). In
 * particular, provider API keys (GOOGLE_API_KEY / GEMINI_API_KEY /
 * GROK_API_KEY / XAI_API_KEY) MUST NOT auto-select a platform — a stray key in
 * the environment must never silently route work to a retired or wrong host.
 */
export const PLATFORM_DETECTION: Readonly<Record<PlatformType, readonly string[]>> = {
  'antigravity': ['ANTIGRAVITY_SESSION_ID', 'ANTIGRAVITY_CLI'],
  'opencode': ['OPENCODE_CONFIG_DIR', 'OPENCODE_SESSION_ID'],
  'codex': ['CODEX_SESSION_ID'],
  'claude-code': ['CLAUDE_CODE_ENTRYPOINT'],
  // Retired hosts: declared for PlatformType completeness, but never detected.
  'cursor': [],
  'grok': [],
  'gemini': [],
} as const;

/**
 * Detects the current platform from environment variables.
 * Returns the first platform whose env vars are present.
 */
export function detectPlatform(): PlatformType | null {
  for (const [platform, envVars] of Object.entries(PLATFORM_DETECTION)) {
    for (const envVar of envVars) {
      if (process.env[envVar]) {
        return platform as PlatformType;
      }
    }
  }
  return null;
}

/**
 * Gets the capabilities for a platform type.
 * Used for graceful degradation when a feature isn't supported.
 */
export interface PlatformCapabilities {
  /** Supports subagent/spawning */
  subagents: boolean;
  /** Supports streaming responses */
  streaming: boolean;
  /** Supports model switching at runtime */
  modelSwitching: boolean;
  /** Supports scope enforcement */
  scopeEnforcement: boolean;
  /** Supports file system access */
  fileSystem: boolean;
  /** Supports shell command execution */
  shellExecution: boolean;
  /** Supports token usage tracking */
  tokenTracking: boolean;
  /** Maximum context window in tokens */
  maxContextTokens?: number;
  /** Supported model providers */
  supportedProviders: string[];
  // New granular capabilities for HostAdapter v2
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
 * Gets the capabilities for a platform type.
 * Used for graceful degradation when a feature isn't supported.
 */
export function getPlatformCapabilities(platform: PlatformType): PlatformCapabilities {
  const baseCapabilities: PlatformCapabilities = {
    subagents: true,
    streaming: true,
    modelSwitching: true,
    scopeEnforcement: true,
    fileSystem: true,
    shellExecution: true,
    tokenTracking: true,
    supportedProviders: [],
    // New granular capabilities - all true by default for backward compat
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
    canWatchFiles: true,
    canGetMetrics: true,
    canBroadcast: true,
  };

  switch (platform) {
    case 'opencode':
      return {
        ...baseCapabilities,
        supportedProviders: ['anthropic', 'openai', 'google', 'xai', 'openrouter'],
        maxContextTokens: 200000,
      };
    case 'cursor':
      return {
        ...baseCapabilities,
        supportedProviders: ['anthropic', 'openai'],
        maxContextTokens: 128000,
      };
    case 'codex':
      return {
        ...baseCapabilities,
        supportedProviders: ['openai'],
        maxContextTokens: 128000,
      };
    case 'claude-code':
      return {
        ...baseCapabilities,
        supportedProviders: ['anthropic'],
        maxContextTokens: 200000,
      };
    case 'grok':
      return {
        ...baseCapabilities,
        supportedProviders: ['xai'],
        maxContextTokens: 128000,
      };
    case 'gemini':
      return {
        ...baseCapabilities,
        supportedProviders: ['google'],
        maxContextTokens: 1000000,
      };
    case 'antigravity':
      return {
        ...baseCapabilities,
        supportedProviders: ['google'],
        maxContextTokens: 1000000,
      };
    default:
      return baseCapabilities;
  }
}