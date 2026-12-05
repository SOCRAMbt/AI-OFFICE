#!/usr/bin/env node
/**
 * AI-OFFICE Unified CLI
 *
 * Provides a single CLI entry point that auto-detects the platform
 * and runs AI-OFFICE on any supported platform.
 */

import {Command} from 'commander'
import chalk from 'chalk';
import ora from 'ora';
import inquirer from 'inquirer';
import {AdapterFactory, detectPlatform, type PlatformType} from 'ai-office-core/host'
import {OfficeFactory} from 'ai-office-core'
import * as path from 'node:path';
import {resolve} from 'node:path'

const program = new Command();

program
  .name('ai-office')
  .description('AI-OFFICE: Multi-platform agent orchestration')
  .version('5.0.0');

let platformOverride: string | undefined;

// Global options
program
  .option('-p, --platform <platform>', 'Force platform (opencode|cursor|codex|claude-code|grok|gemini)')
  .option('-c, --config-dir <dir>', 'Configuration directory')
  .option('-v, --verbose', 'Verbose output')
  .hook('preAction', (thisCommand) => {
    const opts = thisCommand.opts();
    platformOverride = opts.platform;
  });

// install command
program
  .command('install')
  .description('Install AI-OFFICE configuration for a platform')
  .option('--platform <platform>', 'Platform to install for (opencode|cursor|codex|claude-code|grok|gemini)')
  .option('--target <path>', 'Target directory for installation')
  .option('--json', 'Output JSON result')
  .action(async (options) => {
    const targetPlatform = options.platform || await selectPlatform();
    const targetDir = options.target || process.cwd();
    const spinner = ora(`Installing AI-OFFICE for ${targetPlatform}...`).start();

    try {
      const result = await installPlatform(targetPlatform, targetDir);
      spinner.succeed(chalk.green(`AI-OFFICE installed for ${targetPlatform}`));
      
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
    if (platform) {
      console.log(chalk.green(`Detected platform: ${platform}`));
    } else {
      console.log(chalk.yellow('No platform detected. Set one of these env vars:'));
      console.log('  OPENCODE_CONFIG_DIR, OPENCODE_SESSION_ID (OpenCode)');
      console.log('  CURSOR_TRACE_ID, VSCODE_PID (Cursor)');
      console.log('  CODEX_SESSION_ID (Codex)');
      console.log('  CLAUDE_CODE_ENTRYPOINT (Claude Code)');
      console.log('  GROK_API_KEY, XAI_API_KEY (Grok)');
      console.log('  GOOGLE_API_KEY, GEMINI_API_KEY (Gemini)');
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
      console.log('  cursor: ~/.cursor/rules/ai-office.mdc');
      console.log('  codex: ~/.codex/skills/oficina/SKILL.md');
      console.log('  claude-code: ~/.claude/plugins/ai-office/plugin.json');
      console.log('  grok: ~/.grok/skills/oficina.md');
      console.log('  gemini: ~/.gemini/commands/office.toml');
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

async function selectPlatform(): Promise<string> {
  const { platform } = await inquirer.prompt([
    {
      type: 'list',
      name: 'platform',
      message: 'Select platform:',
      choices: [
        { name: 'OpenCode', value: 'opencode' },
        { name: 'Cursor', value: 'cursor' },
        { name: 'Codex', value: 'codex' },
        { name: 'Claude Code', value: 'claude-code' },
        { name: 'Grok', value: 'grok' },
        { name: 'Gemini', value: 'gemini' },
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
    case 'cursor':
      await import('ai-office-host-cursor');
      break;
    case 'codex':
      await import('ai-office-host-codex');
      break;
    case 'claude-code':
      await import('ai-office-host-claudecode');
      break;
    case 'gemini':
      await import('ai-office-host-gemini');
      break;
    case 'grok':
      await import('ai-office-host-grok');
      break;
    default:
      throw new Error(`Unsupported platform adapter: ${platform}`);
  }
}

async function installPlatform(platform: string, targetDir: string): Promise<{ skipped: string[] }> {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const skipped: string[] = [];

  const configPaths: Record<string, string> = {
    opencode: '~/.config/opencode/plugins/oficina.js',
    cursor: '~/.cursor/rules/ai-office.mdc',
    codex: '~/.codex/skills/oficina/SKILL.md',
    'claude-code': '~/.claude/plugins/ai-office/plugin.json',
    grok: '~/.grok/skills/oficina.md',
    gemini: '~/.gemini/commands/office.toml',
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
    case 'cursor':
      await writeCursorConfig(fullPath);
      break;
    case 'codex':
      await writeCodexConfig(fullPath);
      break;
    case 'claude-code':
      await writeClaudeCodeConfig(fullPath);
      break;
    case 'grok':
      await writeGrokConfig(fullPath);
      break;
    case 'gemini':
      await writeGeminiConfig(fullPath);
      break;
  }

  return { skipped };
}

async function writeOpenCodeConfig(filePath: string): Promise<void> {
  const fs = await import('node:fs/promises');
  const config = `
// AI-OFFICE OpenCode Plugin Entry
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

    if (adapter.dashboardEnabled) {
      void (async () => {
        const info = await adapter.ensureDashboard(cwd);
        if (!info) return;
        const state = await office.loadState().catch(() => undefined);
        if (state?.status === "running") adapter.dashboard.openBrowser(info.url);
      })();
    }

    log.info("plugin inicializado (thin wrapper)", { directory: cwd, officeDir: office.paths.officeDir });

    return () => { adapter.shutdown(); }
  },
});
`;
  await fs.writeFile(filePath, config.trim());
}

async function writeCursorConfig(filePath: string): Promise<void> {
  const fs = await import('node:fs/promises');
  const mdcContent = `---
description: AI-OFFICE multi-agent orchestration rule for Cursor
globs: *
---
# AI-OFFICE Multi-Agent Protocol

When working on complex tasks:
1. Initialize the office if not already done: run \`npx ai-office init "<objective>"\`
2. Coordinate with subagents via the shared table (\`.oficina/\`) and bus messages.
3. Verify test/lint gates pass before closing tasks: \`npx ai-office gate\`.
`;
  await fs.writeFile(filePath, mdcContent.trim());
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
`;
  await fs.writeFile(filePath, skillContent.trim());
}

async function writeClaudeCodeConfig(filePath: string): Promise<void> {
  const fs = await import('node:fs/promises');
  const pluginDir = path.dirname(filePath);
  const commandsDir = path.join(pluginDir, 'commands');
  const hooksDir = path.join(pluginDir, 'hooks');

  await fs.mkdir(commandsDir, { recursive: true });
  await fs.mkdir(hooksDir, { recursive: true });

  const pluginManifest = {
    name: 'ai-office',
    version: '5.0.0',
    description: 'AI-OFFICE native plugin for Claude Code multi-agent coordination',
    commands: ['./commands/office.md'],
    hooks: './hooks/hooks.json',
  };
  await fs.writeFile(filePath, JSON.stringify(pluginManifest, null, 2));

  const officeCommand = `# /office Command
Run multi-agent coordinated workflow:
\`\`\`bash
npx ai-office run "\$@"
\`\`\`
`;
  await fs.writeFile(path.join(commandsDir, 'office.md'), officeCommand);

  const hooksConfig = {
    PreToolUse: [
      {
        matcher: 'Edit|Write|Bash',
        command: 'npx ai-office hook scope-check',
      },
    ],
    SubagentStop: [
      {
        command: 'npx ai-office hook next',
      },
    ],
  };
  await fs.writeFile(path.join(hooksDir, 'hooks.json'), JSON.stringify(hooksConfig, null, 2));
}

async function writeGrokConfig(filePath: string): Promise<void> {
  const fs = await import('node:fs/promises');
  const skill = `# AI-OFFICE Coordination for Grok
Run \`npx ai-office run "<prompt>"\` or use \`.oficina/\` table state to coordinate multiple subagents.
`;
  await fs.writeFile(filePath, skill);
}

async function writeGeminiConfig(filePath: string): Promise<void> {
  const fs = await import('node:fs/promises');
  const tomlContent = `[command]
name = "office"
description = "Launch AI-OFFICE multi-agent workflow"
exec = "npx ai-office run"
`;
  await fs.writeFile(filePath, tomlContent);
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

function getPlatformConfig(platform: string): Record<string, string> {
  const configs: Record<string, Record<string, string>> = {
    opencode: {
      OPENCODE_CONFIG_DIR: process.env.OPENCODE_CONFIG_DIR || '',
      OPENCODE_SESSION_ID: process.env.OPENCODE_SESSION_ID || '',
    },
    cursor: {
      CURSOR_TRACE_ID: process.env.CURSOR_TRACE_ID || '',
      VSCODE_PID: process.env.VSCODE_PID || '',
    },
    codex: {
      CODEX_SESSION_ID: process.env.CODEX_SESSION_ID || '',
    },
    'claude-code': {
      CLAUDE_CODE_ENTRYPOINT: process.env.CLAUDE_CODE_ENTRYPOINT || '',
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY || '',
    },
    grok: {
      GROK_API_KEY: process.env.GROK_API_KEY || '',
      XAI_API_KEY: process.env.XAI_API_KEY || '',
    },
    gemini: {
      GOOGLE_API_KEY: process.env.GOOGLE_API_KEY || '',
      GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
    },
  };

  return configs[platform] || {};
}