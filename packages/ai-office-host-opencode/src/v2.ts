/**
 * OpenCode Plugin Entry Point - v2
 *
 * This is the entry point that OpenCode's plugin loader expects.
 * It exports the plugin factory that receives the OpenCode context (ctx)
 * and returns the plugin definition with hooks.
 */

import { OpenCodeAdapter, type PluginContext } from './OpenCodeAdapter.js';

/** Minimal Plugin interface compatible with OpenCode */
interface Plugin {
  name: string;
  version: string;
  setup(ctx: PluginContext): Promise<void>;
  teardown(): Promise<void>;
}

/**
 * Creates the OpenCode plugin for AI-OFFICE
 */
function createOficinaPlugin(): Plugin {
  let adapter: OpenCodeAdapter | null = null;

  return {
    name: 'ai-office',
    version: '5.0.1',
    async setup(ctx: PluginContext) {
      adapter = new OpenCodeAdapter();
      // Initialize with project root from context
      await adapter.initialize({
        projectRoot: ctx.location?.directory ?? process.cwd(),
        platformConfig: ctx.options ?? {},
      });
      // Set the OpenCode plugin context
      adapter.setContext(ctx);
    },
    async teardown() {
      if (adapter) {
        await adapter.shutdown();
        adapter = null;
      }
    },
  };
}

export default createOficinaPlugin;
export { createOficinaPlugin };