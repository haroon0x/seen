#!/usr/bin/env bun
import { appendFileSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import {
  ensureHome,
  loadConfig,
  patchConfig,
  publicSettings,
  readToken,
  configPath,
  dbPath,
  effectivePort,
  homeDir,
  identityPath,
  isLlmConfigured,
  tokenPath,
} from "./config";
import { closeDb, openDb } from "./db";
import { searchMemory } from "./memory/search";
import { ingestFrame } from "./memory/ingest";
import { refitBoilerplate } from "./memory/boilerplate";
import { dedupeFrames, pruneSelfCaptured } from "./memory/repair";
import { getScorecard } from "./memory/scorecard";
import { getStats } from "./memory/stats";
import { getTimeReport } from "./memory/time";
import { getChronicle } from "./derive/chronicle";
import { listWiki } from "./derive/wiki";
import { createLLM } from "./llm";
import { runChatTurn } from "./chat/engine";
import { openBrowser, createSeenServer } from "./server";
import { timeLabel, durationLabel, dateKey } from "./core/time";
import { nowSec } from "./core/util";
import type { CaptureFrame, ChatEvent } from "@shared/types";

interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const [command = "help", ...rest] = argv;
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]!;
    if (token.startsWith("--")) {
      const [key, inline] = token.slice(2).split("=", 2) as [string, string | undefined];
      if (inline !== undefined) {
        flags[key] = inline;
      } else if (rest[i + 1] && !rest[i + 1]!.startsWith("--")) {
        flags[key] = rest[++i]!;
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(token);
    }
  }
  return { command, positionals, flags };
}

function log(line: string): void {
  process.stderr.write(`${line}\n`);
}

function fmtTime(ts: number): string {
  return new Date(ts * 1000).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function printHelp(): void {
  console.log(`Seen ${publicSettings(loadConfig()).version} - your screen, remembered

USAGE
  seen serve [--port 7333] [--open] [--no-scheduler]
  seen init
  seen status
  seen search <query> [--limit 20]
  seen ask <question> [--thread <id>]
  seen ingest --text <text> --app <app> [--title <title>] [--url <url>]
  seen ingest --json <file>
  seen capture [--once] [--interval 8]          Windows UI Automation agent
  seen mcp                                     MCP stdio server (for Claude/Cursor/Codex)
  seen settings [--client claude-code]
  seen token [--show]
  seen export --out <file.jsonl>
  seen doctor
  seen open
  seen reset --yes

FILES
  ${homeDir()}
`);
}

async function cmdServe(args: ParsedArgs): Promise<void> {
  const port = args.flags.port ? Number(args.flags.port) : undefined;
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    throw new Error("--port must be an integer between 1 and 65535");
  }
  const handle = await createSeenServer({
    port,
    openBrowser: Boolean(args.flags.open),
    noScheduler: Boolean(args.flags["no-scheduler"]),
  });
  console.log(`Seen is running at ${handle.url}`);
  console.log(`token: ${tokenPath()}`);
  console.log("Press Ctrl+C to stop.");
  const shutdown = async () => {
    console.log("\nStopping Seen...");
    await handle.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  await new Promise(() => {});
}

function cmdInit(): void {
  ensureHome();
  const config = loadConfig();
  console.log(`Seen home: ${homeDir()}`);
  console.log(`config:   ${configPath()}`);
  console.log(`database: ${dbPath()}`);
  console.log(`token:    ${tokenPath()}`);
  console.log(`next:     seen serve --open`);
  if (!isLlmConfigured(config)) {
    console.log("model:    not configured (retrieval and local recall still work)");
    console.log("          add one in Settings or set llm.provider + llm.apiKey in config.json");
  }
}

async function cmdStatus(): Promise<void> {
  const port = effectivePort() ?? loadConfig().port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) });
    if (res.ok) {
      console.log(JSON.stringify(await res.json(), null, 2));
      return;
    }
  } catch {
    // fall through to local DB status
  }
  const db = openDb();
  const stats = getStats(db, loadConfig());
  closeDb(db);
  console.log(`daemon:   not running on 127.0.0.1:${port}`);
  console.log(`frames: ${stats.frames} (${stats.framesToday} today)`);
  console.log(`wiki:      ${stats.wikiPages} pages, ${stats.wikiFacts} facts`);
  console.log(`chronicle: ${stats.chronicles} rows`);
  console.log(`today:     ${durationLabel(stats.trackedSecondsToday)} tracked`);
}

function cmdSearch(args: ParsedArgs): void {
  const query = args.positionals.join(" ").trim();
  if (!query) throw new Error("usage: seen search <query>");
  const limit = Number(args.flags.limit ?? 20);
  const db = openDb();
  const hits = searchMemory(db, { query, limit: Number.isFinite(limit) ? limit : 20 });
  closeDb(db);
  if (!hits.length) {
    console.log("No matches.");
    return;
  }
  for (const hit of hits) {
    const where = hit.domain || hit.app;
    console.log(`${fmtTime(hit.lastSeenAt)}  ${where}  ${hit.windowTitle}`);
    console.log(`  ${hit.excerpt}`);
    console.log(`  id: ${hit.frameId}`);
  }
}

async function cmdAsk(args: ParsedArgs): Promise<void> {
  const message = args.positionals.join(" ").trim();
  if (!message) throw new Error("usage: seen ask <question>");
  const config = loadConfig();
  const db = openDb();
  const llm = createLLM(config);
  let text = "";
  for await (const event of runChatTurn({ db, config, llm }, {
    message,
    threadId: typeof args.flags.thread === "string" ? args.flags.thread : null,
  })) {
    if (event.type === "delta") {
      text += event.text;
      process.stdout.write(event.text);
    } else if (event.type === "tool") {
      log(`[${event.status}] ${event.name}`);
    } else if (event.type === "error") {
      throw new Error(event.message);
    }
  }
  if (text && !text.endsWith("\n")) process.stdout.write("\n");
  closeDb(db);
}

function cmdIngest(args: ParsedArgs): void {
  const db = openDb();
  const config = loadConfig();
  const results = [];
  if (typeof args.flags.json === "string") {
    const parsed = JSON.parse(readFileSync(args.flags.json, "utf8")) as CaptureFrame | CaptureFrame[];
    const frames = Array.isArray(parsed) ? parsed : [parsed];
    for (const frame of frames) results.push(ingestFrame(db, config, frame));
  } else {
    let content = typeof args.flags.text === "string" ? args.flags.text : "";
    if (typeof args.flags.file === "string") content = readFileSync(args.flags.file, "utf8");
    if (!content.trim()) throw new Error("usage: seen ingest --text <text> --app <app> (or --json <file>)");
    results.push(
      ingestFrame(db, config, {
        app: typeof args.flags.app === "string" ? args.flags.app : "Seen CLI",
        windowTitle: typeof args.flags.title === "string" ? args.flags.title : "CLI note",
        url: typeof args.flags.url === "string" ? args.flags.url : null,
        content,
        trust: "user",
        source: "cli",
      }),
    );
  }
  closeDb(db);
  console.log(JSON.stringify(results, null, 2));
}

function executableDir(): string {
  return dirname(resolve(process.execPath || import.meta.dir));
}

function windowsAgentDir(): string {
  // Packaged binaries put agent/ beside the executable. The import.meta.dir
  // candidate is the repo layout and keeps `bun src/cli.ts` working.
  const candidates = [
    join(executableDir(), "agent", "windows"),
    resolve(executableDir(), "..", "agent", "windows"),
    resolve(import.meta.dir, "..", "agent", "windows"),
    resolve(process.cwd(), "agent", "windows"),
  ];
  return candidates.find((dir) => existsSync(join(dir, "capture.ps1"))) ?? candidates[2]!;
}

function webDistDir(): string {
  const candidates = [
    join(executableDir(), "web-dist"),
    resolve(executableDir(), "..", "web-dist"),
    resolve(import.meta.dir, "..", "web-dist"),
    resolve(process.cwd(), "web-dist"),
  ];
  return candidates.find((dir) => existsSync(join(dir, "index.html"))) ?? candidates[2]!;
}

function windowsScriptPath(script: string): string {
  const absolute = join(windowsAgentDir(), script);
  if (!existsSync(absolute)) throw new Error(`Capture agent not found at ${absolute}`);
  if (existsSync("/proc/version") && readFileSync("/proc/version", "utf8").toLowerCase().includes("microsoft")) {
    const converted = spawnSync("wslpath", ["-w", absolute], { encoding: "utf8" });
    if (converted.status === 0) return converted.stdout.trim();
  }
  return absolute;
}

async function cmdCapture(args: ParsedArgs): Promise<void> {
  const config = loadConfig();
  const port = effectivePort() ?? config.port;
  const token = readToken();
  const isWindows = process.platform === "win32";
  const wslPowershell = "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";
  let powershell: string;
  if (isWindows) {
    powershell = "powershell.exe";
  } else if (existsSync(wslPowershell)) {
    powershell = wslPowershell;
  } else {
    console.error(
      "seen capture: the capture agent is Windows only today. On Linux, run the daemon and post frames to POST /api/ingest. See tools/linux-spike for the upcoming Linux agent.",
    );
    process.exitCode = 1;
    return;
  }
  const script = windowsScriptPath("capture.ps1");
  const command = [
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    script,
    "-Endpoint",
    `http://localhost:${port}`,
    "-Token",
    token,
  ];
  if (args.flags.once) command.push("-Once");
  const interval = args.flags.interval ?? config.capture.intervalMs / 1000;
  command.push("-IntervalSec", String(interval));
  if (args.flags.clipboard) command.push("-Clipboard");
  const child = Bun.spawn([powershell, ...command], { stdio: ["inherit", "inherit", "inherit"] });
  await child.exited;
}

async function cmdMcp(): Promise<void> {
  const { runStdioServer } = await import("./mcp/server");
  await runStdioServer();
}

function cmdSettings(args: ParsedArgs): void {
  if (args.positionals[0] === "set") {
    const assignments = args.positionals.slice(1);
    const patch: Record<string, unknown> = {};
    for (const assignment of assignments) {
      const [path, ...rest] = assignment.split("=");
      const value = rest.join("=");
      if (!path || !value) throw new Error(`bad assignment: ${assignment}`);
      const parts = path.split(".");
      let cursor = patch;
      for (let i = 0; i < parts.length - 1; i++) {
        const key = parts[i]!;
        cursor[key] ??= {};
        cursor = cursor[key] as Record<string, unknown>;
      }
      cursor[parts[parts.length - 1]!] = value;
    }
    const next = patchConfig(patch);
    console.log(JSON.stringify(publicSettings(next), null, 2));
    return;
  }
  console.log(JSON.stringify(publicSettings(loadConfig()), null, 2));
}

function cmdToken(args: ParsedArgs): void {
  const token = readToken();
  console.log(args.flags.show ? token : `${token.slice(0, 6)}…${token.slice(-4)} (use --show to print)`);
}

async function cmdExport(args: ParsedArgs): Promise<void> {
  const out = typeof args.flags.out === "string" ? args.flags.out : `seen-export-${dateKey()}.jsonl`;
  const db = openDb();
  const rows = db.query("SELECT * FROM frames ORDER BY captured_at ASC").iterate() as Iterable<Record<string, unknown>>;
  let count = 0;
  let buffer: string[] = [];
  writeFileSync(out, "");
  for (const row of rows) {
    buffer.push(JSON.stringify(row));
    count++;
    if (buffer.length >= 500) {
      appendFileSync(out, `${buffer.join("\n")}\n`);
      buffer = [];
    }
  }
  if (buffer.length) appendFileSync(out, `${buffer.join("\n")}\n`);
  closeDb(db);
  console.log(`exported ${count} frames to ${out}`);
}

function cmdDoctor(): void {
  ensureHome();
  const config = loadConfig();
  const checks: Array<[string, boolean, string]> = [];
  const db = openDb();
  const stats = getStats(db, config);
  closeDb(db);
  checks.push(["config", existsSync(configPath()), configPath()]);
  checks.push(["token", existsSync(tokenPath()), tokenPath()]);
  const webBuilt = existsSync(join(webDistDir(), "index.html"));
  checks.push(["web build", webBuilt, webBuilt ? join(webDistDir(), "index.html") : "missing, run bun run build first"]);
  checks.push(["database", existsSync(dbPath()), `${stats.frames} frames`]);
  checks.push(["model", isLlmConfigured(config), config.llm.provider === "off" ? "not configured (optional)" : config.llm.chatModel]);
  const captureScript = join(windowsAgentDir(), "capture.ps1");
  const captureRunnable =
    process.platform === "win32" ||
    existsSync("/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe");
  checks.push([
    "capture agent",
    existsSync(captureScript) && captureRunnable,
    existsSync(captureScript) && !captureRunnable
      ? "Windows only today, Linux agent in progress"
      : captureScript,
  ]);
  const port = effectivePort();
  checks.push(["last port", port !== null, port ? String(port) : "not started"]);
  for (const [name, ok, detail] of checks) {
    console.log(`${ok ? "ok  " : "warn"}  ${name.padEnd(14)} ${detail}`);
  }
  console.log(`\n${stats.frames} frames · ${stats.wikiPages} wiki pages · ${stats.chronicles} chronicles · ${durationLabel(stats.trackedSecondsToday)} today`);
}

function cmdDedupe(args: ParsedArgs): void {
  const db = openDb();
  const result = dedupeFrames(db, { dryRun: Boolean(args.flags["dry-run"]) });
  closeDb(db);
  console.log(JSON.stringify(result, null, 2));
  if (result.dryRun) console.log("dry run; run without --dry-run to apply");
}

function cmdRefit(args: ParsedArgs): void {
  const db = openDb();
  const surface = typeof args.flags.surface === "string" ? args.flags.surface : undefined;
  refitBoilerplate(db, surface);
  closeDb(db);
  console.log(surface ? `refit boilerplate for ${surface}` : "refit boilerplate for every surface");
}

function cmdPruneSelf(args: ParsedArgs): void {
  const db = openDb();
  const config = loadConfig();
  const result = pruneSelfCaptured(db, config.port, { dryRun: Boolean(args.flags["dry-run"]) });
  closeDb(db);
  console.log(JSON.stringify(result, null, 2));
  if (result.dryRun) console.log("dry run; run without --dry-run to apply");
  else console.log("run `seen refit` to rebuild chrome profiles");
}

function cmdScorecard(args: ParsedArgs): void {
  const db = openDb();
  const card = getScorecard(db, loadConfig());
  closeDb(db);
  if (args.flags.json) {
    console.log(JSON.stringify(card, null, 2));
    return;
  }
  console.log("CAPTURE");
  console.log(`  screen frames           ${card.frames.screen}`);
  console.log(`  screen sightings           ${card.sightings.screen}`);
  console.log(`  sightings per frame     ${card.sightings.perScreen}`);
  console.log(`  chat folds excluded        ${card.frames.chatFolds}`);
  console.log(`  exact duplicate groups     ${card.duplicates.groups} (${card.duplicates.rows} extra rows)`);
  console.log(`  self-captured rows         ${card.selfCaptured}`);
  console.log(`  span                       ${card.span.minutes} min`);
  console.log("");
  console.log("BOILERPLATE");
  console.log(`  fragments                  ${card.boilerplate.fragments}`);
  console.log(`  fragments over 80 chars    ${card.boilerplate.longFragments}`);
  console.log(`  learned surfaces           ${card.boilerplate.surfaces}`);
  console.log(`  content/body ratio         ${card.boilerplate.avgStripRatio}`);
  console.log("");
  console.log("DERIVED");
  console.log(`  wiki pages                 ${card.derived.wikiPages}`);
  console.log(`  current facts              ${card.derived.wikiFacts}`);
  console.log(`  chronicles                 ${card.derived.chronicles}`);
  console.log(`  open loops                 ${card.derived.openLoops}`);
}

function cmdReset(args: ParsedArgs): void {
  if (!args.flags.yes) throw new Error("This deletes all Seen memory. Re-run with --yes.");
  for (const file of [dbPath(), `${dbPath()}-wal`, `${dbPath()}-shm`, identityPath()]) {
    if (existsSync(file)) rmSync(file, { force: true });
  }
  console.log(`Deleted ${dbPath()} and derived files. Config and token were kept.`);
}

function cmdOpen(): void {
  const port = effectivePort() ?? loadConfig().port;
  openBrowser(`http://localhost:${port}`);
  console.log(`opened http://localhost:${port}`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  switch (args.command) {
    case "help":
    case "--help":
    case "-h":
      printHelp();
      break;
    case "serve":
    case "start":
      await cmdServe(args);
      break;
    case "init":
      cmdInit();
      break;
    case "status":
      await cmdStatus();
      break;
    case "search":
      cmdSearch(args);
      break;
    case "ask":
      await cmdAsk(args);
      break;
    case "ingest":
      cmdIngest(args);
      break;
    case "capture":
      await cmdCapture(args);
      break;
    case "mcp":
      await cmdMcp();
      break;
    case "settings":
      cmdSettings(args);
      break;
    case "token":
      cmdToken(args);
      break;
    case "export":
      await cmdExport(args);
      break;
    case "doctor":
      cmdDoctor();
      break;
    case "refit":
      cmdRefit(args);
      break;
    case "dedupe":
      cmdDedupe(args);
      break;
    case "scorecard":
      cmdScorecard(args);
      break;
    case "prune-self":
      cmdPruneSelf(args);
      break;
    case "reset":
      cmdReset(args);
      break;
    case "open":
      cmdOpen();
      break;
    default:
      printHelp();
      process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
