/**
 * Copy-paste MCP registration snippets for the agents people actually use.
 *
 * Nothing here writes a config file. The CLI owns installation and asks for
 * consent, so this module only renders text for the UI to show.
 */

import { join } from "node:path";
import type { McpClientSnippet } from "@shared/types";

export interface McpSnippetOptions {
  command: string;
  cwd: string;
}

/** Always quote: paths with spaces are common on the desktops Seen targets. */
function shellQuote(value: string): string {
  // Escape only the quote. Doubling backslashes would corrupt Windows paths,
  // and backslash is literal inside double quotes everywhere else too.
  return `"${value.replace(/"/g, '\\"')}"`;
}

function jsonConfig(command: string, cliPath: string): string {
  return JSON.stringify(
    { mcpServers: { seen: { command, args: [cliPath, "mcp"] } } },
    null,
    2,
  );
}

function tomlConfig(command: string, cliPath: string): string {
  return [
    "[mcp_servers.seen]",
    `command = ${JSON.stringify(command)}`,
    `args = [${JSON.stringify(cliPath)}, "mcp"]`,
    "",
  ].join("\n");
}

/**
 * Render registration snippets for claude-code, cursor, codex, gemini and
 * claude-desktop. `command` is the runtime binary (usually `bun`); the CLI
 * entry point is always `<cwd>/src/cli.ts`.
 */
export function mcpSnippets(opts: McpSnippetOptions): McpClientSnippet[] {
  const command = opts.command.trim() || "bun";
  const cliPath = join(opts.cwd, "src", "cli.ts");

  return [
    {
      client: "claude-code",
      title: "Claude Code",
      kind: "command",
      body: `claude mcp add seen -- ${shellQuote(command)} ${shellQuote(cliPath)} mcp`,
      configPath: "~/.claude.json",
    },
    {
      client: "cursor",
      title: "Cursor",
      kind: "json",
      body: jsonConfig(command, cliPath),
      configPath: "~/.cursor/mcp.json",
    },
    {
      client: "codex",
      title: "Codex",
      kind: "toml",
      body: tomlConfig(command, cliPath),
      configPath: "~/.codex/config.toml",
    },
    {
      client: "gemini",
      title: "Gemini CLI",
      kind: "json",
      body: jsonConfig(command, cliPath),
      configPath: "~/.gemini/settings.json",
    },
    {
      client: "claude-desktop",
      title: "Claude Desktop",
      kind: "json",
      body: jsonConfig(command, cliPath),
      configPath: "%APPDATA%\\Claude\\claude_desktop_config.json",
    },
  ];
}
