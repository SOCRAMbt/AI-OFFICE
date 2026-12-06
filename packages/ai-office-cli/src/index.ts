#!/usr/bin/env node
/**
 * AI-OFFICE Unified CLI
 *
 * Provides a single CLI entry point that auto-detects the platform
 * and runs AI-OFFICE on any supported platform.
 *
 * Installable platforms (honest surface):
 *   - opencode      (OpenCode plugin, @opencode/plugin v2)
 *   - codex         (Codex CLI skill; the IDE extension does NOT support plugins)
 *   - claude-code   (Claude Code native plugin, .claude-plugin/plugin.json)
 *   - antigravity   (Google Antigravity native plugin, full copy)
 *
 * Retired as install targets (use the `proof-of-done` skill instead):
 *   - cursor, grok, gemini
 */

import {Command} from 'commander'
import chalk from 'chalk';
import ora from 'ora';
import inquirer from 'inquirer';
import {AdapterFactory, detectPlatform, type PlatformType} from 'ai-office-core/host'
import {OfficeFactory} from 'ai-office-core'
import * as path from 'node:path';
import {resolve} from 'node:path'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'

const require = createRequire(import.meta.url);

// Version is read from package.json at runtime — never hardcoded.
const pkg = require('../package.json') as { version: string };
const VERSION = pkg.version;

/** Platforms the CLI can install for. */
const INSTALLABLE = ['opencode', 'codex', 'claude-code', 'antigravity'] as const;
/** Platforms retired as install targets. */
const RETIRED = ['cursor', 'grok', 'gemini'] as const;
const RETIRED_MESSAGE = 'retirado: usá la skill proof-of-done';

const program = new Command();

program
  .name('ai-office')
  .description('AI-OFFICE: Multi-platform agent orchestration')
  .version(VERSION);

let platformOverride: string | undefined;

// Global options
program
  .option('-p, --platform <platform>', `Force platform (${INSTALLABLE.join('|')})`)
  .option('-c, --config-dir <dir>', 'Configuration directory')
  .option('-v, --verbose', 'Verbose output')
  .hook('preAction', (thisCommand) => {
    // The global -p/--platform may be parsed at the program level (commander
    // assigns it there when it follows the subcommand name); read both.
    const opts = thisCommand.opts();
    const globalOpts = thisCommand.parent?.opts() ?? {};
    platformOverride = opts.platform ?? globalOpts.platform;
  });

// install command
program
  .command('install')
  .description('Install AI-OFFICE configuration for a platform')
  .option('--platform <platform>', `Platform to install for (${INSTALLABLE.join('|')})`)
  .option('--target <path>', 'Target directory for installation (workspace root, or ~ for global)')
  .option('--json', 'Output JSON result')
  .action(async (options) => {
    // The global -p/--platform can shadow the subcommand flag in commander;
    // fall back to the value captured in preAction.
    const targetPlatform = options.platform || platformOverride || await selectPlatform();
    const targetDir = options.target || process.cwd();
    const spinner = ora(`Installing AI-OFFICE for ${targetPlatform}...`).start();

    try {
      const result = await installPlatform(targetPlatform, targetDir);
      spinner.succeed(chalk.green(`AI-OFFICE installed for ${targetPlatform}`));
      if (result.installedTo) {
        console.log(chalk.dim(`  -> ${result.installedTo}`));
      }
      if (options.json) {
        console.log(JSON.stringify({ ok: true, ...result }));
      }
    } catch (error) {
      spinner.fail(chalk.red(`Installation failed: ${error}`));
      if (options.json) {
        console.log(JSON.stringify({ ok: false, error: String(error) }));
      }
      process.exit(1);
    }
  });

// run command
program
  .command('run')
  .description('Run a prompt using AI-OFFICE on the detected platform')
  .argument('<prompt>', 'Prompt to run')
  .option('-d, --dir <dir>', 'Working directory')
  .action(async (prompt, options) => {
    const workingDir = options.dir ? resolve(options.dir) : process.cwd();
    const platform = platformOverride || detectPlatform() || await selectPlatform();

    if (isRetired(platform)) {
      console.error(chalk.red(`${platform}: ${RETIRED_MESSAGE}`));
      process.exit(1);
    }

    const spinner = ora(`Running on ${platform}...`).start();

    try {
      await loadAdapter(platform);
      const adapter = await AdapterFactory.create(platform as PlatformType, {
        projectRoot: workingDir,
        platformConfig: getPlatformConfig(platform),
      });

      const factory = new OfficeFactory({ host: adapter });
      const office = factory.getPrimary(workingDir);
      await office.init();

      // Use Office helpers that check capabilities
      const session = await office.hostCreateSession({
        title: 'AI-OFFICE CLI Run',
        cwd: workingDir,
      });

      const result = await office.hostPromptSession(session.id, prompt);

      spinner.succeed(chalk.green('Done'));
      console.log(result.text);
    } catch (error) {
      spinner.fail(chalk.red(`Run failed: ${error}`));
      process.exit(1);
    }
  });

// detect command
program
  .command('detect')
  .description('Detect the current platform')
  .action(() => {
    const platform = detectPlatform();
    if (platform && !isRetired(platform)) {
      console.log(chalk.green(`Detected platform: ${platform}`));
    } else if (platform && isRetired(platform)) {
      console.log(chalk.yellow(`${platform} is retired as an install target. ${RETIRED_MESSAGE}`));
    } else {
      console.log(chalk.yellow('No platform detected. Set one of these env vars:'));
      console.log('  OPENCODE_CONFIG_DIR, OPENCODE_SESSION_ID (OpenCode)');
      console.log('  CODEX_SESSION_ID (Codex)');
      console.log('  CLAUDE_CODE_ENTRYPOINT (Claude Code)');
      console.log('  ANTIGRAVITY_SESSION_ID, ANTIGRAVITY_CLI (Antigravity)');
    }
  });

// config command
program
  .command('config')
  .description('Manage AI-OFFICE configuration')
  .option('--list', 'List all configurations')
  .action((options) => {
    if (options.list) {
      console.log('Configurations:');
      console.log('  opencode: ~/.config/opencode/plugins/oficina.js');
      console.log('  codex: ~/.codex/skills/oficina/SKILL.md');
      console.log('  claude-code: ~/.claude/plugins/ai-office/.claude-plugin/plugin.json');
      console.log('  antigravity: <workspace>/.agents/plugins/ai-office/ (or ~/.gemini/config/plugins/)');
      console.log('');
      console.log(chalk.dim('Retired (use the proof-of-done skill): cursor, grok, gemini'));
    }
  });

// hook command (for Claude Code native plugin)
program
  .command('hook')
  .description('Hook handlers for Claude Code native plugin')
  .argument('<type>', 'Hook type (scope-check|tripwire|next)')
  .option('--agent <id>', 'Agent ID for next hook')
  .option('--reason <text>', 'Reason for blocking (next hook)')
  .action(async (type, options) => {
    try {
      await handleHook(type, options);
    } catch (error) {
      console.error(`Hook ${type} failed:`, error);
      process.exit(1);
    }
  });

program.parse();

// ============================================================================
// Helper Functions
// ============================================================================

function isRetired(platform: string): boolean {
  return (RETIRED as readonly string[]).includes(platform);
}

async function selectPlatform(): Promise<string> {
  const { platform } = await inquirer.prompt([
    {
      type: 'list',
      name: 'platform',
      message: 'Select platform:',
      choices: [
        { name: 'OpenCode', value: 'opencode' },
        { name: 'Codex', value: 'codex' },
        { name: 'Claude Code', value: 'claude-code' },
        { name: 'Antigravity', value: 'antigravity' },
      ],
    },
  ]);
  return platform;
}

async function loadAdapter(platform: string): Promise<void> {
  switch (platform) {
    case 'opencode':
      await import('ai-office-host-opencode');
      break;
    case 'codex':
      await import('ai-office-host-codex');
      break;
    case 'claude-code':
      await import('ai-office-host-claudecode');
      break;
    case 'antigravity':
      await import('ai-office-host-antigravity');
      break;
    default:
      if (isRetired(platform)) throw new Error(`${platform}: ${RETIRED_MESSAGE}`);
      throw new Error(`Unsupported platform adapter: ${platform}`);
  }
}

async function installPlatform(
  platform: string,
  targetDir: string,
): Promise<{ skipped: string[]; installedTo?: string }> {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const skipped: string[] = [];

  if (isRetired(platform)) {
    throw new Error(`${platform}: ${RETIRED_MESSAGE}`);
  }

  // Antigravity installs the COMPLETE plugin directory (manifest + components).
  if (platform === 'antigravity') {
    const installedTo = await installAntigravityPlugin(targetDir);
    return { skipped, installedTo };
  }

  const configPaths: Record<string, string> = {
    opencode: '~/.config/opencode/plugins/oficina.js',
    codex: '~/.codex/skills/oficina/SKILL.md',
    'claude-code': '~/.claude/plugins/ai-office/.claude-plugin/plugin.json',
  };

  const configPath = configPaths[platform];
  if (!configPath) {
    throw new Error(`Unknown platform: ${platform}`);
  }

  const homedir = os.homedir();
  const fullPath = targetDir.startsWith('~')
    ? configPath.replace('~', homedir)
    : (targetDir === process.cwd() ? configPath.replace('~', homedir) : path.join(targetDir, configPath.replace('~/', '')));

  const dir = path.dirname(fullPath);
  await fs.mkdir(dir, { recursive: true });

  switch (platform) {
    case 'opencode':
      await writeOpenCodeConfig(fullPath);
      break;
    case 'codex':
      await writeCodexConfig(fullPath);
      break;
    case 'claude-code':
      await writeClaudeCodeConfig(fullPath);
      break;
  }

  return { skipped, installedTo: fullPath };
}

/**
 * Copies the COMPLETE Antigravity plugin (plugin.json, skills/, rules/, agents/,
 * hooks.json, scripts/) into the official install location:
 *   - workspace: <target>/.agents/plugins/ai-office/
 *   - global:    ~/.gemini/config/plugins/ai-office/  (target "~")
 */
async function installAntigravityPlugin(targetDir: string): Promise<string> {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');

  // Resolve the installed ai-office-host-antigravity package root at runtime.
  // The package exports only the ESM "import" condition, so resolve via
  // import.meta.resolve (ESM) -> dist/AntigravityAdapter.js, then two levels up.
  const entryUrl = import.meta.resolve('ai-office-host-antigravity');
  const entryPath = fileURLToPath(entryUrl);
  const pluginRoot = path.resolve(path.dirname(entryPath), '..');

  const isGlobal = targetDir === '~' || targetDir.startsWith('~/');
  const base = isGlobal
    ? path.join(os.homedir(), '.gemini', 'config', 'plugins')
    : path.join(targetDir === '~' ? os.homedir() : targetDir, '.agents', 'plugins');
  const dest = path.join(base, 'ai-office');

  await fs.mkdir(dest, { recursive: true });

  const items = ['plugin.json', 'skills', 'rules', 'agents', 'hooks.json', 'scripts'];
  for (const item of items) {
    const src = path.join(pluginRoot, item);
    await fs.cp(src, path.join(dest, item), { recursive: true });
  }

  return dest;
}

async function writeOpenCodeConfig(filePath: string): Promise<void> {
  const fs = await import('node:fs/promises');
  const config = `
// AI-OFFICE OpenCode Plugin Entry (SDK: @opencode/plugin v2)
import {Plugin} from '@opencode/plugin'
import {OfficeFactory} from 'ai-office-core'
import {OpenCodeAdapter} from 'ai-office-host-opencode'
import {logger} from 'ai-office-core'

const log = logger("oficina:v2");

export default Plugin.define({
  id: "oficina",
  async setup(ctx) {
    const cwd = ctx.location?.directory ?? process.cwd();
    const adapter = new OpenCodeAdapter();
    await adapter.initialize({ projectRoot: cwd });
    adapter.setContext(ctx);

    const factory = new OfficeFactory({ host: adapter });
    adapter.setOfficeFactory(factory);

    const office = factory.getPrimary(cwd);
    await office.init();

    await adapter.registerTools(office);
    await adapter.registerScopeGuardHooks();
    await adapter.registerContextHooks();

    log.info("plugin inicializado (thin wrapper)", { directory: cwd, officeDir: office.paths.officeDir });

    return () => { adapter.shutdown(); }
  },
});
`;
  await fs.writeFile(filePath, config.trim());
}

async function writeCodexConfig(filePath: string): Promise<void> {
  const fs = await import('node:fs/promises');
  const skillContent = `---
name: oficina
description: AI-OFFICE multi-agent coordination protocol for Codex
---
# AI-OFFICE Codex Skill

Coordinate multiple subagents around the shared table:
- Check table status: \`npx ai-office status\`
- View task mesa: \`npx ai-office mesa\`
- Claim next card or assist peer: \`npx ai-office next\`
- Run quality and security gates: \`npx ai-office gate\`

> Plugin surface note: Codex CLI and the ChatGPT desktop app support plugins
> (skills + MCP servers). The Codex IDE extension does NOT support plugins —
> use this skill via the CLI/desktop surfaces only.
`;
  await fs.writeFile(filePath, skillContent.trim());
}

async function writeClaudeCodeConfig(filePath: string): Promise<void> {
  const fs = await import('node:fs/promises');
  // filePath = <pluginRoot>/.claude-plugin/plugin.json
  const manifestDir = path.dirname(filePath); // .claude-plugin
  const pluginRoot = path.dirname(manifestDir); // ai-office/
  const commandsDir = path.join(pluginRoot, 'commands');
  const hooksDir = path.join(pluginRoot, 'hooks');

  await fs.mkdir(commandsDir, { recursive: true });
  await fs.mkdir(hooksDir, { recursive: true });

  // Manifest lives at .claude-plugin/plugin.json; version is read at runtime.
  const pluginManifest = {
    name: 'ai-office',
    version: VERSION,
    description: 'AI-OFFICE native plugin for Claude Code multi-agent coordination',
  };
  await fs.writeFile(filePath, JSON.stringify(pluginManifest, null, 2));

  const officeCommand = `# /office Command
Run multi-agent coordinated workflow:
\`\`\`bash
npx ai-office run "\$@"
\`\`\`
`;
  await fs.writeFile(path.join(commandsDir, 'office.md'), officeCommand);

  // Official Claude Code hooks.json shape.
  const hooksConfig = {
    hooks: {
      PreToolUse: [
        {
          matcher: 'Edit|Write|Bash',
          hooks: [{ type: 'command', command: 'npx ai-office hook scope-check' }],
        },
      ],
      Stop: [
        {
          hooks: [{ type: 'command', command: 'npx ai-office hook next' }],
        },
      ],
    },
  };
  await fs.writeFile(path.join(hooksDir, 'hooks.json'), JSON.stringify(hooksConfig, null, 2));
}

// Hook handlers for Claude Code native plugin
async function handleHook(type: string, options: { agent?: string; reason?: string }): Promise<void> {
  const fs = await import('node:fs/promises');
  const path = await import('node:path');

  // Find the project root (.oficina directory)
  let projectRoot = process.cwd();
  while (projectRoot !== path.parse(projectRoot).root) {
    try {
      await fs.access(path.join(projectRoot, '.oficina', 'state.json'));
      break;
    } catch {
      projectRoot = path.dirname(projectRoot);
    }
  }

  const { OfficeFactory } = await import('ai-office-core');
  const { AdapterFactory, detectPlatform } = await import('ai-office-core/host');

  // Load the appropriate adapter
  const platform = detectPlatform() || 'claude-code';
  await loadAdapter(platform);
  const adapter = await AdapterFactory.create(platform as PlatformType, {
    projectRoot,
    platformConfig: getPlatformConfig(platform),
  });

  const factory = new OfficeFactory({ host: adapter });
  const office = factory.getPrimary(projectRoot);
  await office.init();

  switch (type) {
    case 'scope-check': {
      // scope-check reads state and checks if the file operation is allowed
      // Exit code 2 = block, 0 = allow
      await office.loadState();
      // This would be called by Claude Code with file paths in env
      // For now, just log and allow
      console.log('Scope check requested');
      process.exit(0);
      break;
    }
    case 'tripwire': {
      // tripwire checks for unauthorized changes after a tool execution
      console.log('Tripwire check requested');
      process.exit(0);
      break;
    }
    case 'next': {
      // next hook - when a subagent finishes, check if there's work for it
      const agentId = options.agent;
      const _reason = options.reason;

      if (!agentId) {
        console.error('Agent ID required for next hook');
        process.exit(1);
      }

      // Find the session for this agent
      const state = await office.loadState();
      const sessionEntry = Object.entries(state.sessions).find(([_, s]) => s.agentId === agentId);
      const sessionId = sessionEntry?.[0];

      if (!sessionId) {
        console.error(`No active session for agent ${agentId}`);
        process.exit(1);
      }

      // Auto-coordinate: check for help requests or pending cards
      const result = await office.autoCoordinateAgent(state, agentId);

      if (result) {
        // Block the subagent from exiting and give it the new task
        console.log(JSON.stringify({
          decision: 'block',
          reason: `Auto-coordination: ${result.action} -> ${result.target}`,
          action: result.action,
          target: result.target,
        }));
        process.exit(2); // Exit code 2 = block with reason
      } else {
        // No work, allow exit
        console.log('No pending work for this agent');
        process.exit(0);
      }
      break;
    }
    default:
      console.error(`Unknown hook type: ${type}`);
      process.exit(1);
  }
}

/**
 * Platform config carries ONLY session/detection identifiers.
 * Provider API keys are intentionally NOT propagated or listed here.
 */
function getPlatformConfig(platform: string): Record<string, string> {
  const configs: Record<string, Record<string, string>> = {
    opencode: {
      OPENCODE_CONFIG_DIR: process.env.OPENCODE_CONFIG_DIR || '',
      OPENCODE_SESSION_ID: process.env.OPENCODE_SESSION_ID || '',
    },
    codex: {
      CODEX_SESSION_ID: process.env.CODEX_SESSION_ID || '',
    },
    'claude-code': {
      CLAUDE_CODE_ENTRYPOINT: process.env.CLAUDE_CODE_ENTRYPOINT || '',
    },
    antigravity: {
      ANTIGRAVITY_SESSION_ID: process.env.ANTIGRAVITY_SESSION_ID || '',
      ANTIGRAVITY_CLI: process.env.ANTIGRAVITY_CLI || '',
    },
  };

  return configs[platform] || {};
}