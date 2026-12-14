module.exports = {
  $schema: "https://unpkg.com/knip@5/schema.json",
  workspaces: {
    ".": {
      entry: ["src/v1.ts", "src/v2.ts"],
      project: ["src/**/*.ts", "knip.config.js"],
      ignore: ["**/*.test.ts", "**/dist/**", "skills/fix-index*.mjs"],
      ignoreUnusedFiles: ["knip.config.js"],
    },
    "packages/ai-office-core": {
      entry: ["src/index.ts"],
      project: ["src/**/*.ts"],
      ignore: ["**/*.test.ts", "**/dist/**"],
    },
    "packages/ai-office-cli": {
      entry: ["src/index.ts"],
      project: ["src/**/*.ts"],
      ignore: ["**/*.test.ts", "**/dist/**"],
    },
    "packages/ai-office-host-opencode": {
      entry: ["src/OpenCodeAdapter.ts"],
      project: ["src/**/*.ts"],
      ignore: ["**/*.test.ts", "**/dist/**"],
    },
    "packages/ai-office-host-claudecode": {
      entry: ["src/ClaudeCodeAdapter.ts"],
      project: ["src/**/*.ts"],
      ignore: ["**/*.test.ts", "**/dist/**"],
    },
    "packages/ai-office-host-codex": {
      entry: ["src/CodexAdapter.ts"],
      project: ["src/**/*.ts"],
      ignore: ["**/*.test.ts", "**/dist/**"],
    },
    "packages/ai-office-host-antigravity": {
      entry: ["src/AntigravityAdapter.ts"],
      project: ["src/**/*.ts"],
      ignore: ["**/*.test.ts", "**/dist/**"],
    },
  },
  ignoreDependencies: ["@opencode/plugin", "@opencode-ai/plugin", "zod"],
  ignoreExports: [
    "packages/ai-office-core/src/v1.ts",
    "packages/ai-office-core/src/v2.ts",
    "packages/ai-office-host-opencode/src/OpenCodeAdapter.ts",
    "packages/ai-office-host-cursor/src/CursorAdapter.ts",
    "packages/ai-office-host-codex/src/CodexAdapter.ts",
    "packages/ai-office-host-claudecode/src/ClaudeCodeAdapter.ts",
    "packages/ai-office-host-grok/src/GrokAdapter.ts",
    "packages/ai-office-host-gemini/src/GeminiAdapter.ts",
    "packages/ai-office-host-antigravity/src/AntigravityAdapter.ts",
    "packages/ai-office-cli/src/index.ts",
    "src/v1.ts",
    "src/v2.ts",
    "packages/ai-office-core/src/v1.ts",
    "packages/ai-office-core/src/v2.ts",
  ],
  ignoreUnusedFiles: ["skills/fix-index.mjs", "skills/fix-index2.mjs", "skills/fix-index3.mjs", "knip.config.js"],
};