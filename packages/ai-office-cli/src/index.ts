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
import {homedir} from 'node:os'
import {resolve} from 'node:path'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'

import {diagnoseOpenCode, writeOpenCodeInstall} from './opencode.js'
import {
  applyPlugin,
  invalid,
  isObject,
  mergeAntigravityHooks,
  mergeCodexHooks,
  mergeServers,
  parseJsonObject,
  planPlugin,
  readIfPresent,
  replaceFile,
  toJson,
  type Json,
} from './safe-write.js'
import {formatGateReceipt, latestGateReceipt} from './receipt.js'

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
  .option('--target <path>', 'Project directory, or ~ for global (default: codex and antigravity use the current directory; opencode and claude-code are global)')
  .option('--json', 'Output JSON result')
  .action(async (options) => {
    // The global -p/--platform can shadow the subcommand flag in commander;
    // fall back to the value captured in preAction.
    const targetPlatform = options.platform || platformOverride || await selectPlatform();
    const target: string | undefined = options.target;
    // --json means PURE stdout: no spinner, no chalk lines — only the JSON
    // document. Human progress goes to stderr so pipes stay parseable.
    const json = Boolean(options.json);
    const spinner = json ? null : ora(`Installing AI-OFFICE for ${targetPlatform}...`).start();

    try {
      const result = await installPlatform(targetPlatform, target);
      if (json) {
        console.log(JSON.stringify({ ok: true, ...result }));
      } else {
        spinner?.succeed(chalk.green(`AI-OFFICE installed for ${targetPlatform}`));
        if (result.installedTo) {
          console.log(chalk.dim(`  -> ${result.installedTo}`));
        }
        for (const file of result.backups) console.log(chalk.yellow(`  Backup of the previous file: ${file}`));
        for (const line of result.nextSteps) console.log(line);
      }
    } catch (error) {
      if (json) {
        // stdout stays pure JSON; the human-readable error goes to stderr.
        console.error(`Installation failed: ${error}`);
        console.log(JSON.stringify({ ok: false, error: String(error) }));
      } else {
        spinner?.fail(chalk.red(`Installation failed: ${error}`));
      }
      process.exit(1);
    }
  });

// run command
program
  .command('run')
  .description('Send one prompt to the claude, codex or agy CLI (no gates, no agent limits; not available for opencode)')
  .argument('<prompt>', 'Prompt to run')
  .option('-d, --dir <dir>', 'Working directory')
  .action(async (prompt, options) => {
    const workingDir = options.dir ? resolve(options.dir) : process.cwd();
    const platform = platformOverride || detectPlatform() || await selectPlatform();

    if (isRetired(platform)) {
      console.error(chalk.red(`${platform}: ${RETIRED_MESSAGE}`));
      process.exit(1);
    }

    // The OpenCode adapter needs the plugin context that only OpenCode provides.
    if (platform === 'opencode') {
      console.error(chalk.red('run is not available for opencode: restart OpenCode and ask it to use the oficina tools.'));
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

// receipt command (read-only: never runs a gate or starts a host)
program
  .command('receipt')
  .description('Show the most recent recorded Claude Code test gate receipt')
  .option('-d, --dir <dir>', 'Project directory (default: cwd)')
  .action(async (options) => {
    const receipt = await latestGateReceipt(resolve(options.dir ?? process.cwd()));
    console.log(formatGateReceipt(receipt));
    process.exitCode = receipt?.outcome === 'passed' ? 0 : 1;
  });

// detect command
program
  .command('detect')
  .description('Detect the host from environment variables in this shell')
  .action(() => {
    const platform = detectPlatform();
    if (platform && !isRetired(platform)) {
      console.log(chalk.green(`Detected platform: ${platform} (from environment variables)`));
    } else if (platform && isRetired(platform)) {
      console.log(chalk.yellow(`${platform} is retired as an install target. ${RETIRED_MESSAGE}`));
    } else {
      console.log(chalk.yellow('No host session detected in this shell. This does not check which CLIs are installed.'));
      console.log('It looks for one of these env vars:');
      console.log('  OPENCODE_CONFIG_DIR, OPENCODE_SESSION_ID (OpenCode)');
      console.log('  CODEX_SESSION_ID (Codex)');
      console.log('  CLAUDE_CODE_ENTRYPOINT (Claude Code)');
      console.log('  ANTIGRAVITY_SESSION_ID, ANTIGRAVITY_CLI (Antigravity)');
    }
  });

// doctor command
program
  .command('doctor')
  .description('Compare an OpenCode install with the version of this CLI')
  .option('--target <path>', 'Project directory (default: the global install)')
  .option('--json', 'Output JSON result')
  .action(async (options) => {
    const dir = options.target === undefined ? undefined : expandTarget(options.target);
    const configDir = openCodeConfigDir(dir === undefined || isHome(dir) ? undefined : dir);
    const findings = await diagnoseOpenCode(configDir, VERSION);
    if (options.json) {
      console.log(JSON.stringify({ ok: findings.length === 0, version: VERSION, configDir, findings }));
    } else if (findings.length === 0) {
      console.log(chalk.green(`OpenCode install matches ai-office ${VERSION} (${configDir})`));
    } else {
      for (const f of findings) console.log(chalk.yellow(`${f.item}: expected ${f.expected}, found ${f.found}`));
      console.log(`Run "ai-office install --platform opencode" and then "npm install" in ${configDir}`);
    }
    process.exitCode = findings.length === 0 ? 0 : 1;
  });

// config command
program
  .command('config')
  .description('Show where each platform is installed')
  .option('--list', 'Same as "config" (kept for compatibility)')
  .action(() => {
    console.log('Install locations:');
    console.log('  opencode: ~/.config/opencode/plugins/oficina.js (or <dir>/.opencode/plugins/ with --target <dir>)');
    console.log('  codex: <dir>/.codex/plugins/ai-office/ + <dir>/.agents/plugins/marketplace.json (--target ~ for global)');
    console.log('  claude-code: ~/.claude/plugins/ai-office-marketplace/ (or <dir>/.claude/plugins/ with --target <dir>)');
    console.log('  antigravity: <dir>/.agents/plugins/ai-office/ (--target ~: ~/.gemini/config/plugins/ai-office/)');
    console.log('');
    console.log(chalk.dim('Retired (use the proof-of-done skill): cursor, grok, gemini'));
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

type InstallResult = { installedTo: string; nextSteps: string[]; backups: string[] };

/** `~` and `~/x` are not expanded by cmd.exe or when quoted, so do it here. */
function expandTarget(target: string): string {
  const expanded = target === '~' || /^~[\\/]/.test(target) ? path.join(homedir(), target.slice(1)) : target;
  return path.resolve(expanded);
}

function isHome(dir: string): boolean {
  // Windows paths are case-insensitive.
  const norm = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  return norm(dir) === norm(homedir());
}

async function installPlatform(
  platform: string,
  target: string | undefined,
): Promise<InstallResult & { skipped: string[] }> {
  if (isRetired(platform)) {
    throw new Error(`${platform}: ${RETIRED_MESSAGE}`);
  }

  const dir = target === undefined ? undefined : expandTarget(target);
  // OpenCode and Claude Code default to the personal install; Codex and
  // Antigravity default to the current project.
  const projectDir = dir === undefined || isHome(dir) ? undefined : dir;
  const skipped: string[] = [];

  switch (platform) {
    // Full-copy native plugins: manifest + skills + hooks (official layout).
    case 'antigravity':
      return { skipped, ...(await installAntigravityPlugin(dir ?? process.cwd())) };
    case 'codex':
      return { skipped, ...(await installCodexPlugin(dir ?? process.cwd())) };
    case 'claude-code':
      return { skipped, ...(await installClaudeCodePlugin(projectDir)) };
    case 'opencode':
      return { skipped, ...(await installOpenCodePlugin(projectDir)) };
    default:
      throw new Error(`Unknown platform: ${platform}`);
  }
}

/**
 * Writes the plugin entry into the OpenCode config directory:
 *   - personal: `~/.config/opencode/plugins/oficina.js`
 *   - project:  `<target>/.opencode/plugins/oficina.js`
 */
async function installOpenCodePlugin(projectDir: string | undefined): Promise<InstallResult> {
  const configDir = openCodeConfigDir(projectDir);
  const { entry, backups } = await writeOpenCodeInstall(configDir, VERSION);

  return {
    installedTo: entry,
    backups,
    nextSteps: [
      'Next, install the dependencies, then restart OpenCode:',
      `  cd "${configDir}"`,
      '  npm install',
      `Check the result with: ai-office doctor${projectDir ? ` --target "${projectDir}"` : ''}`,
    ],
  };
}

function openCodeConfigDir(projectDir: string | undefined): string {
  return projectDir ? path.join(projectDir, '.opencode') : path.join(homedir(), '.config', 'opencode');
}

/**
 * Copies the COMPLETE Antigravity plugin (plugin.json, skills/, rules/, agents/,
 * hooks.json, scripts/) into the official install location:
 *   - workspace: <target>/.agents/plugins/ai-office/
 *   - global:    ~/.gemini/config/plugins/ai-office/  (target "~")
 */
async function installAntigravityPlugin(targetDir: string): Promise<InstallResult> {
  // Resolve the installed ai-office-host-antigravity package root at runtime.
  // The package exports only the ESM "import" condition, so resolve via
  // import.meta.resolve (ESM) -> dist/AntigravityAdapter.js, then two levels up.
  const entryUrl = import.meta.resolve('ai-office-host-antigravity');
  const entryPath = fileURLToPath(entryUrl);
  const pluginRoot = path.resolve(path.dirname(entryPath), '..');

  // bash and zsh expand `~` before we see it, so compare with the home dir.
  const isGlobal = isHome(targetDir);
  const base = isGlobal
    ? path.join(homedir(), '.gemini', 'config', 'plugins')
    : path.join(targetDir, '.agents', 'plugins');
  const dest = path.join(base, 'ai-office');

  const items = ['plugin.json', 'skills', 'rules', 'agents', 'hooks.json', 'scripts', 'mcp_config.json', 'hooks', 'mcp'];
  const plan = await planPlugin(
    pluginRoot,
    dest,
    items,
    {
      'hooks.json': mergeAntigravityHooks,
      // The host does not start the server from the plugin folder.
      'mcp_config.json': mergeServers('office', [path.join(dest, 'mcp', 'server.mjs')]),
    },
    // Shipped by versions that did not record what they wrote.
    ['scripts/verify.mjs', 'scripts/session_start.mjs'],
  );

  return {
    installedTo: dest,
    backups: await applyPlugin(plan),
    nextSteps: [
      `Next, start a new Antigravity session${isGlobal ? '' : ` in "${targetDir}"`} and ask:`,
      '  Use the ai-office skill to work card T-00.',
    ],
  };
}

/**
 * Copies the COMPLETE Codex plugin (`.codex-plugin/`, `skills/`, `hooks/`) into
 * the official local-plugin layout and wires it into a marketplace file so the
 * Codex plugin browser discovers it (official docs: developers.openai.com
 * plugins/build/plugins — "Install a local plugin manually"):
 *   - personal: `~/.codex/plugins/ai-office/` + `~/.agents/plugins/marketplace.json`
 *   - repo:     `<target>/.codex/plugins/ai-office/` + `<target>/.agents/plugins/marketplace.json`
 *
 * `source.path` is relative to the marketplace root (the dir that CONTAINS
 * `.agents/plugins/`), not to the `.agents/plugins/` folder itself.
 */
async function installCodexPlugin(root: string): Promise<InstallResult> {
  // Resolve the installed ai-office-host-codex package root at runtime.
  const entryUrl = import.meta.resolve('ai-office-host-codex');
  const entryPath = fileURLToPath(entryUrl);
  const pluginRoot = path.resolve(path.dirname(entryPath), '..');

  // `root` is the marketplace root: the home dir or the project.
  const dest = path.join(root, '.codex', 'plugins', 'ai-office');
  const marketplacePath = path.join(root, '.agents', 'plugins', 'marketplace.json');
  // Marketplace root contains `.agents/plugins/`, so a personal install under
  // `~/.codex/plugins/` is `./.codex/plugins/ai-office` from the root.
  const sourcePath = `./.codex/plugins/ai-office`;

  // Read and check every file the user owns before touching anything.
  const marketplace = await upsertPlugin(
    marketplacePath,
    { name: 'local-plugins', plugins: [] },
    {
      name: 'ai-office',
      source: { source: 'local', path: sourcePath },
      policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
      category: 'Productivity',
      interface: { displayName: 'AI-OFFICE' },
    },
  );

  const { PLUGIN_ITEMS, agentsDir, installAgents } = await import('ai-office-host-codex/install');
  // installAgents parses its own list strictly, after the plugin is copied.
  const agentList = path.join(agentsDir(root), '.ai-office-agents.json');
  const agentListRaw = await readIfPresent(agentList);
  if (agentListRaw !== undefined) {
    try {
      JSON.parse(agentListRaw.toString('utf-8'));
    } catch {
      throw invalid(agentList, 'is not valid JSON');
    }
  }
  const plan = await planPlugin(pluginRoot, dest, PLUGIN_ITEMS, {
    '.mcp.json': mergeServers('ai-office'),
    'hooks/hooks.json': mergeCodexHooks,
  });

  const backups = await applyPlugin(plan);
  // Codex does not load agents from a plugin. A file the user changed is kept.
  const agents = await installAgents(pluginRoot, agentsDir(root));
  if (marketplace.content) await replaceFile(marketplacePath, marketplace.content, backups);

  return {
    installedTo: dest,
    backups,
    nextSteps: [
      'Next:',
      `  codex plugin add ai-office@${marketplace.name}`,
      '  Then open Codex and trust the nine ai-office hooks in /hooks.',
      ...agents.skipped.map((file) => `  Kept your own file, not replaced: ${file}`),
    ],
  };
}

/**
 * Adds or updates the `ai-office` entry of a marketplace file, which may list
 * other plugins. Only reads; `content` is absent when nothing would change.
 */
async function upsertPlugin(file: string, fresh: Json, entry: Json): Promise<{ name: string; content?: Buffer }> {
  const raw = await readIfPresent(file);
  const marketplace = raw === undefined ? fresh : parseJsonObject(file, raw);
  const before = JSON.stringify(marketplace);
  const plugins = marketplace.plugins;
  if (!Array.isArray(plugins)) throw invalid(file, 'has no "plugins" array');

  marketplace.name ||= fresh.name;
  const at = plugins.findIndex((p: unknown) => isObject(p) && p.name === 'ai-office');
  if (at >= 0) plugins[at] = { ...(plugins[at] as Json), ...entry };
  else plugins.push(entry);

  const name = String(marketplace.name);
  if (raw !== undefined && JSON.stringify(marketplace) === before) return { name };
  return { name, content: toJson(marketplace) };
}

/**
 * Copies the complete Claude Code plugin into a local marketplace. Claude Code
 * only loads plugins registered with it, so the user runs two commands after.
 *   - personal: `~/.claude/plugins/ai-office-marketplace/`
 *   - project:  `<target>/.claude/plugins/ai-office-marketplace/`
 */
async function installClaudeCodePlugin(projectDir: string | undefined): Promise<InstallResult> {
  const entryPath = fileURLToPath(import.meta.resolve('ai-office-host-claudecode'));
  const pluginRoot = path.resolve(path.dirname(entryPath), '..');

  const root = path.join(projectDir ?? homedir(), '.claude', 'plugins', 'ai-office-marketplace');
  const dest = path.join(root, 'ai-office');

  const marketplacePath = path.join(root, '.claude-plugin', 'marketplace.json');
  const marketplace = await upsertPlugin(
    marketplacePath,
    { name: 'ai-office', owner: { name: 'SOCRAMbt' }, plugins: [] },
    { name: 'ai-office', source: './ai-office' },
  );
  const plan = await planPlugin(pluginRoot, dest, ['.claude-plugin', 'skills', 'agents', 'commands', 'hooks', 'mcp']);

  const backups = await applyPlugin(plan);
  if (marketplace.content) await replaceFile(marketplacePath, marketplace.content, backups);

  return {
    installedTo: root,
    backups,
    nextSteps: [
      'Finish inside your terminal:',
      `  claude plugin marketplace add "${root}"`,
      `  claude plugin install ai-office@${marketplace.name}`,
    ],
  };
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