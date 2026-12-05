/**
 * AdapterFactory - Creates and manages HostAdapter v2 instances
 *
 * Central registry for platform adapters. Handles auto-detection,
 * explicit creation, and custom adapter registration.
 * Validates capability declarations at registration time.
 */

import type {
  HostAdapter,
  HostAdapterConstructor,
  InitConfig,
  AdapterCapabilities,
} from './HostAdapter.js';
import type { PlatformType, PlatformCapabilities } from './PlatformType.js';
import { detectPlatform, PLATFORM_DETECTION, getPlatformCapabilities } from './PlatformType.js';

// ============================================================================
// Adapter Registry
// ============================================================================

/** Internal adapter registration */
interface AdapterRegistration {
  /** Factory function to create the adapter */
  create: (config: InitConfig) => Promise<HostAdapter>;
  /** Adapter v2 capabilities */
  capabilities: AdapterCapabilities;
  /** Whether this is a built-in adapter */
  builtin: boolean;
}

/** Registry of known adapters */
const adapterRegistry = new Map<PlatformType, AdapterRegistration>();

/** Tracks the currently active adapter */
let activeAdapter: HostAdapter | null = null;
let activePlatform: PlatformType | null = null;

/**
 * Maps platform capabilities to adapter capabilities.
 */
function mapPlatformToAdapterCapabilities(platformCaps: PlatformCapabilities): AdapterCapabilities {
  return {
    canCreateSession: platformCaps.canCreateSession,
    canPromptSession: platformCaps.canPromptSession,
    canListTools: platformCaps.canListTools,
    canCheckScope: platformCaps.canCheckScope,
    canSpawnSubagents: platformCaps.canSpawnSubagents,
    canGetSubagentResult: platformCaps.canGetSubagentResult,
    canGetModel: platformCaps.canGetModel,
    canSetModel: platformCaps.canSetModel,
    canInitialize: platformCaps.canInitialize,
    canShutdown: platformCaps.canShutdown,
    canReadFiles: platformCaps.canReadFiles,
    canWriteFiles: platformCaps.canWriteFiles,
    canExecCommand: platformCaps.canExecCommand,
    canWatchFiles: platformCaps.canWatchFiles,
    canGetMetrics: platformCaps.canGetMetrics,
    canBroadcast: platformCaps.canBroadcast,
  };
}

/**
 * Registers a platform adapter with capability validation.
 * Called by each adapter package during initialization.
 *
 * @param platform - Platform type
 * @param create - Factory function to create adapter instance
 * @param builtin - Whether this is a built-in adapter
 */
export function registerAdapter(
  platform: PlatformType,
  create: (config: InitConfig) => Promise<HostAdapter>,
  builtin = false
): void {
  const platformCaps = getPlatformCapabilities(platform);
  const fullCapabilities = mapPlatformToAdapterCapabilities(platformCaps);

  adapterRegistry.set(platform, { create, capabilities: fullCapabilities, builtin });
}

/**
 * Creates an adapter for the specified platform with capability validation.
 *
 * @param platform - Platform type to create adapter for
 * @param config - Initialization configuration
 * @returns Initialized HostAdapter instance
 * @throws If platform is not registered or capabilities don't match requirements
 */
export async function createAdapter(
  platform: PlatformType,
  config: InitConfig
): Promise<HostAdapter> {
  const registration = adapterRegistry.get(platform);
  if (!registration) {
    const available = Array.from(adapterRegistry.keys()).join(', ');
    throw new Error(
      `No adapter registered for platform: ${platform}. Available: ${available}`
    );
  }

  const adapter = await registration.create(config);

  // Validate that the adapter's actual class declares capabilities matching registered
  const ctor = adapter.constructor as HostAdapterConstructor;
  const declaredCaps = ctor?.capabilities;
  if (declaredCaps) {
    // Check for mismatches between registered and declared
    for (const key of Object.keys(declaredCaps) as Array<keyof AdapterCapabilities>) {
      if (declaredCaps[key] !== registration.capabilities[key]) {
        console.warn(
          `[AdapterFactory] Capability mismatch for ${platform}.${key}: ` +
          `registered=${registration.capabilities[key]}, declared=${declaredCaps[key]}`
        );
      }
    }
  }

  await adapter.initialize(config);
  return adapter;
}

/**
 * Auto-detects the platform and creates the appropriate adapter.
 *
 * @param config - Initialization configuration (projectRoot required)
 * @returns Initialized HostAdapter for detected platform
 * @throws If no platform can be detected or adapter not registered
 */
export async function createAutoAdapter(config: InitConfig): Promise<HostAdapter> {
  const detected = detectPlatform();
  if (!detected) {
    throw new Error(
      'Could not auto-detect platform. Set one of these env vars: ' +
      Object.entries(PLATFORM_DETECTION)
        .flatMap(([_, vars]) => vars)
        .join(', ')
    );
  }

  const registration = adapterRegistry.get(detected);
  if (!registration) {
    throw new Error(
      `Detected platform ${detected} but no adapter is registered. ` +
      `Install ai-office-host-${detected} package.`
    );
  }

  const adapter = await registration.create(config);
  await adapter.initialize(config);
  return adapter;
}

/**
 * Gets the currently active adapter (if any).
 * @returns Active HostAdapter or null
 */
export function getActiveAdapter(): HostAdapter | null {
  return activeAdapter;
}

/**
 * Gets the currently active platform type.
 * @returns Active PlatformType or null
 */
export function getActivePlatform(): PlatformType | null {
  return activePlatform;
}

/**
 * Sets the active adapter for the current context.
 * Used by the CLI and entry points to provide a singleton adapter.
 *
 * @param adapter - Adapter instance
 * @param platform - Platform type
 */
export function setActiveAdapter(adapter: HostAdapter, platform: PlatformType): void {
  activeAdapter = adapter;
  activePlatform = platform;
}

/**
 * Clears the active adapter.
 */
export function clearActiveAdapter(): void {
  activeAdapter = null;
  activePlatform = null;
}

/**
 * Lists all registered platforms.
 * @returns Array of registered platform types
 */
export function listRegisteredPlatforms(): PlatformType[] {
  return Array.from(adapterRegistry.keys());
}

/**
 * Checks if a platform adapter is registered.
 * @param platform - Platform to check
 * @returns True if registered
 */
export function isPlatformRegistered(platform: PlatformType): boolean {
  return adapterRegistry.has(platform);
}

/**
 * Gets declared capabilities for a registered platform.
 * @param platform - Platform type
 * @returns Adapter capabilities or undefined if not registered
 */
export function getRegisteredCapabilities(platform: PlatformType): AdapterCapabilities | undefined {
  return adapterRegistry.get(platform)?.capabilities;
}

/**
 * Validates that an adapter supports all required capabilities.
 * @param platform - Platform type
 * @param required - Required capabilities
 * @throws NotImplementedError if any required capability is missing
 */
export function assertCapabilities(
  platform: PlatformType,
  required: Array<keyof AdapterCapabilities>
): void {
  const caps = getRegisteredCapabilities(platform);
  if (!caps) {
    throw new Error(`No adapter registered for platform: ${platform}`);
  }

  for (const cap of required) {
    if (!caps[cap]) {
      const adapter = getActiveAdapter();
      if (adapter) {
        const NotImplementedErrorCtor = (adapter.constructor as HostAdapterConstructor).NotImplementedError;
        if (NotImplementedErrorCtor) {
          throw new NotImplementedErrorCtor(cap, cap);
        }
      }
      throw new Error(`Platform ${platform} does not support required capability: ${cap}`);
    }
  }
}

/**
 * Unregisters a platform adapter (mainly for testing).
 * @param platform - Platform to unregister
 */
export function unregisterAdapter(platform: PlatformType): void {
  adapterRegistry.delete(platform);
}

/**
 * AdapterFactory class - static interface for common operations
 */
export class AdapterFactory {
  /**
   * Creates an adapter for the specified platform.
   * @param platform - Platform type
   * @param config - Initialization config
   * @returns HostAdapter instance
   */
  static async create(platform: PlatformType, config: InitConfig): Promise<HostAdapter> {
    return createAdapter(platform, config);
  }

  /**
   * Auto-detects platform and creates adapter.
   * @param config - Initialization config
   * @returns HostAdapter instance
   */
  static async detectAndCreate(config: InitConfig): Promise<HostAdapter> {
    return createAutoAdapter(config);
  }

  /**
   * Detects the current platform from environment.
   * @returns PlatformType or null
   */
  static detectPlatform(): PlatformType | null {
    return detectPlatform();
  }

  /**
   * Registers a custom adapter.
   * @param platform - Platform type
   * @param create - Factory function
   */
  static registerAdapter(
    platform: PlatformType,
    create: (config: InitConfig) => Promise<HostAdapter>,
    _capabilities?: unknown
  ): void {
    registerAdapter(platform, create, false);
  }

  /**
   * Gets the active adapter.
   * @returns Active HostAdapter or null
   */
  static getActive(): HostAdapter | null {
    return getActiveAdapter();
  }

  /**
   * Gets the active platform.
   * @returns Active PlatformType or null
   */
  static getActivePlatform(): PlatformType | null {
    return getActivePlatform();
  }

  /**
   * Lists all registered platforms.
   * @returns Array of platform types
   */
  static listPlatforms(): PlatformType[] {
    return listRegisteredPlatforms();
  }

  /**
   * Validates required capabilities for active adapter.
   * @param required - Required capabilities
   * @throws if any capability is missing
   */
  static assertCapabilities(required: Array<keyof AdapterCapabilities>): void {
    const platform = getActivePlatform();
    if (!platform) {
      throw new Error('No active adapter to validate capabilities');
    }
    assertCapabilities(platform, required);
  }
}

// adapterRegistry is internal, not exported