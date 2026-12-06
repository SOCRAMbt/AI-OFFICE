/**
 * OpenCode Plugin Entry Point - v2
 *
 * Entry point that OpenCode's plugin loader imports (via
 * ~/.config/opencode/plugins/oficina.js). Exposes the 16 oficina_* tools
 * by registering them on the OpenCode tool API, plus scope-guard and
 * context hooks.
 */

import { OfficeFactory } from 'ai-office-core';
import { OpenCodeAdapter, type PluginContext } from './OpenCodeAdapter.js';

/** Minimal Plugin interface compatible with OpenCode */
interface Plugin {
  name: string;
  version: string;
  setup(ctx: PluginContext): Promise<void>;
  teardown(): Promise<void>;
}

/**
 * Creates the OpenCode plugin for AI-OFFICE.
 */
function createOficinaPlugin(): Plugin {
  let adapter: OpenCodeAdapter | null = null;

  return {
    name: 'ai-office',
    version: '5.0.2',
    async setup(ctx: PluginContext) {
      const cwd = ctx.location?.directory ?? process.cwd();

      adapter = new OpenCodeAdapter();
      await adapter.initialize({
        projectRoot: cwd,
        platformConfig: (ctx.options as Record<string, unknown>) ?? {},
      });
      adapter.setContext(ctx);

      const factory = new OfficeFactory({ host: adapter });
      adapter.setOfficeFactory(factory);

      const office = factory.getPrimary(cwd);
      await office.init();

      await adapter.registerTools(office);
      await adapter.registerScopeGuardHooks();
      await adapter.registerContextHooks();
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