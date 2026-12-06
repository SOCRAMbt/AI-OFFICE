/**
 * OpenCode Plugin Entry Point - v2
 *
 * Entry point that OpenCode's plugin loader imports (via
 * ~/.config/opencode/plugins/oficina.js). A plugin is `{ id, setup(ctx) }`
 * (see @opencode/plugin Plugin.define). setup registers the 16 oficina_*
 * tools on the OpenCode tool API plus scope-guard and context hooks, and
 * returns a cleanup function.
 */

import { OfficeFactory } from 'ai-office-core';
import { OpenCodeAdapter, type PluginContext } from './OpenCodeAdapter.js';

/** OpenCode plugin object shape (Plugin.define is identity). */
interface OpenCodePlugin {
  id: string;
  setup(ctx: PluginContext): Promise<void | (() => void | Promise<void>)>;
}

const plugin: OpenCodePlugin = {
  id: 'oficina',
  async setup(ctx: PluginContext) {
    const cwd = ctx.location?.directory ?? process.cwd();

    const adapter = new OpenCodeAdapter();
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

    return () => {
      void adapter.shutdown();
    };
  },
};

export default plugin;
export { plugin };