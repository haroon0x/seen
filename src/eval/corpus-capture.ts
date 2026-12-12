/**
 * Corpus capture driver for the Seen capture-identity evaluation.
 *
 * Starts the local eval page server, opens one isolated browser window at a
 * time on Windows with UI Automation enabled, runs the real capture agent in
 * raw-journal-only mode for a bounded number of frames, and stores the raw
 * frames in a caller-provided temp directory. Nothing is posted to a daemon and
 * the live ~/.seen database is never opened.
 *
 * Usage:
 *   bun src/eval/corpus-capture.ts --out /tmp/seen-eval-raw
 *
 * Requires Windows interop (WSL2): powershell.exe, wslpath, and at least one of
 * Edge, Chrome or Brave installed on the Windows side.
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { startLocalPagesServer } from "./local-pages-server";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const AGENT_DIR = join(REPO_ROOT, "agent", "windows");
const SESSION_SCRIPT = join(REPO_ROOT, "eval", "capture", "surface-session.ps1");

const SCRIPT_FILES = ["capture.ps1", "lib.ps1"];

interface BrowserSpec {
  name: string;
  exe: string;
}

const BROWSERS: BrowserSpec[] = [
  { name: "msedge", exe: "/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" },
  { name: "chrome", exe: "/mnt/c/Program Files/Google/Chrome/Application/chrome.exe" },
  { name: "brave", exe: "/mnt/c/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe" },
];

interface SessionSpec {
  surfaceId: string;
  stratum: string;
  browserName: string;
  page: string;
  host: string;
  marker: string;
  frames: number;
  visit: number;
}

export interface SurfaceSpec {
  surfaceId: string;
  stratum: string;
  browserName: string;
  page: string;
  /**
   * Subdomain of localhost used for this surface. Seen's surface key is
   * app + domain, so one host per surface is what keeps strata separate.
   * Chromium resolves any `*.localhost` name to loopback.
   */
  host: string;
  /** Window-title marker the capture session and journal allowlists match. */
  marker?: string;
  framesTotal: number;
  visits: number;
}

/**
 * Stratification by volatility type. `framesTotal` is split evenly over
 * `visits`; a repeat-visit surface deliberately opens the same page twice.
 */
export const SURFACES: SurfaceSpec[] = [
  { surfaceId: "chrome-timer", stratum: "timer-only", browserName: "chrome", page: "/timer", host: "timer", framesTotal: 10, visits: 1 },
  { surfaceId: "chrome-counter", stratum: "counter-only", browserName: "chrome", page: "/counter", host: "counter", framesTotal: 10, visits: 1 },
  { surfaceId: "chrome-title", stratum: "title-chrome-only", browserName: "chrome", page: "/title", host: "title", framesTotal: 10, visits: 1 },
  { surfaceId: "chrome-focus", stratum: "focus-only", browserName: "chrome", page: "/focus", host: "focus", framesTotal: 10, visits: 1 },
  { surfaceId: "chrome-article", stratum: "substantive-body", browserName: "chrome", page: "/article", host: "article", framesTotal: 10, visits: 1 },
  { surfaceId: "chrome-chat", stratum: "chat-change", browserName: "chrome", page: "/chat", host: "chat", framesTotal: 10, visits: 1 },
  { surfaceId: "chrome-long", stratum: "long-page", browserName: "chrome", page: "/long", host: "long", framesTotal: 10, visits: 1 },
  { surfaceId: "edge-short", stratum: "short-page", browserName: "msedge", page: "/short", host: "short", framesTotal: 10, visits: 1 },
  { surfaceId: "brave-nested", stratum: "nested-ui", browserName: "brave", page: "/nested", host: "nested", framesTotal: 10, visits: 1 },
  { surfaceId: "chrome-timer-visits", stratum: "repeat-visit", browserName: "chrome", page: "/timer", host: "timer-revisit", framesTotal: 10, visits: 2 },
];

export function sessionsFor(surfaces: SurfaceSpec[]): SessionSpec[] {
  const out: SessionSpec[] = [];
  for (const surface of surfaces) {
    const visits = Math.max(1, surface.visits);
    const base = Math.floor(surface.framesTotal / visits);
    const extra = surface.framesTotal % visits;
    for (let visit = 0; visit < visits; visit += 1) {
      out.push({
        surfaceId: surface.surfaceId,
        stratum: surface.stratum,
        browserName: surface.browserName,
        page: surface.page,
        host: surface.host,
        marker: markerFor(surface.page, surface.marker),
        frames: base + (visit < extra ? 1 : 0),
        visit: visit + 1,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------- utilities

/**
 * Async process runner. This must not be synchronous: the local page server
 * lives on this process's event loop, and a blocking spawn would starve it
 * while the Windows browser is trying to load the page.
 */
async function run(
  cmd: string[],
  opts: { cwd?: string; timeoutMs?: number } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(cmd, {
    cwd: opts.cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const timeout = setTimeout(() => {
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }, opts.timeoutMs ?? 120_000);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { code, stdout, stderr };
  } finally {
    clearTimeout(timeout);
  }
}

async function wslToWindowsPath(path: string): Promise<string> {
  const result = await run(["wslpath", "-w", path]);
  if (result.code !== 0) throw new Error(`wslpath -w failed for ${path}: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

async function windowsToWslPath(path: string): Promise<string> {
  const result = await run(["wslpath", "-u", path]);
  if (result.code !== 0) throw new Error(`wslpath -u failed for ${path}: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

async function windowsTempDir(): Promise<string> {
  const result = await run(["powershell.exe", "-NoProfile", "-Command", "$env:TEMP"]);
  if (result.code !== 0) throw new Error(`could not read Windows TEMP: ${result.stderr.trim()}`);
  const value = result.stdout.trim().split(/\r?\n/).filter(Boolean).pop() ?? "";
  if (!value) throw new Error("empty Windows TEMP");
  return value;
}

function countLines(path: string): number {
  if (!existsSync(path)) return 0;
  const text = readFileSync(path, "utf8");
  if (!text) return 0;
  return text.split("\n").filter((line) => line.trim().length > 0).length;
}

function readJsonLines(path: string): unknown[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as unknown);
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? 0;
}

function ensureDir(path: string, mode = 0o700): void {
  mkdirSync(path, { recursive: true, mode });
}

function writePrivate(path: string, content: string): void {
  ensureDir(dirname(path));
  writeFileSync(path, content, { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------- driver

export interface CapturedRow {
  row: Record<string, unknown>;
  surfaceId: string;
  stratum: string;
  visit: number;
  sessionIndex: number;
  order: number;
}

export interface CaptureSummary {
  generatedAt: string;
  mode: string;
  frames: number;
  surfaces: number;
  browsers: string[];
  framesBySurface: Record<string, number>;
  framesByStratum: Record<string, number>;
  sessions: Array<{
    surfaceId: string;
    stratum: string;
    browser: string;
    page: string;
    visit: number;
    requested: number;
    journaled: number;
    attempts: number;
    durationMs: number;
    ok: boolean;
    reason: string;
  }>;
  uiaWalkMs: { p50: number; p95: number; max: number };
  captureMs: { p50: number; p95: number; max: number };
  nodeCount: { p50: number; p95: number; max: number };
  errors: string[];
}

export interface CaptureResult {
  outDir: string;
  rawJournalPath: string;
  corpusPath: string;
  summaryPath: string;
  summary: CaptureSummary;
  rows: CapturedRow[];
}

function browserFor(name: string): BrowserSpec {
  const found = BROWSERS.find((b) => b.name === name);
  if (!found) throw new Error(`unknown browser ${name}`);
  if (!existsSync(found.exe)) throw new Error(`browser not installed: ${found.exe}`);
  return found;
}

function httpUrl(port: number, host: string, page: string): string {
  return `http://${host}.seen.eval.localhost:${port}${page}`;
}

/**
 * Window-title marker the journal-mode allowlists and the capture session both
 * look for. Phase 1 pages are titled `SeenEval <Page>`; other page sets can pass
 * an explicit marker.
 */
function markerFor(page: string, explicit?: string): string {
  if (explicit) return explicit;
  const name = page.replace(/^\//, "").replace(/[^A-Za-z0-9]+/g, " ").trim();
  const title = name ? name.charAt(0).toUpperCase() + name.slice(1) : "Page";
  return `SeenEval ${title}`;
}

export async function captureCorpus(opts: {
  outDir: string;
  port?: number;
  framesOverride?: number;
  intervalSec?: number;
  onlySurface?: string;
  log?: (line: string) => void;
  /** Alternate page set and capture surfaces; defaults to the Phase 1 set. */
  surfaces?: SurfaceSpec[];
  startServer?: (port: number) => {
    url: string;
    port: number;
    pages: Array<{ path: string; title: string }>;
    stop: () => void;
  };
}): Promise<CaptureResult> {
  const log = opts.log ?? ((line: string) => console.log(line));
  const port = opts.port ?? 7788;
  const intervalSec = opts.intervalSec ?? 2;
  const allSurfaces = opts.surfaces ?? SURFACES;
  const surfaces = opts.onlySurface
    ? allSurfaces.filter((s) => s.surfaceId === opts.onlySurface)
    : allSurfaces;
  if (surfaces.length === 0) throw new Error(`no surface matched ${opts.onlySurface ?? ""}`);

  const outDir = resolve(opts.outDir);
  const journalWslDir = join(outDir, "journal");
  const rawJournalPath = join(journalWslDir, "raw-frames.jsonl");
  const corpusPath = join(outDir, "corpus.frames.jsonl");
  const summaryPath = join(outDir, "capture-summary.json");
  const runLogPath = join(outDir, "capture-run.log");

  rmSync(journalWslDir, { recursive: true, force: true });
  ensureDir(outDir);
  ensureDir(journalWslDir);

  const logLines: string[] = [];
  const writeLog = (line: string): void => {
    log(line);
    logLines.push(line);
  };

  const server = (opts.startServer ?? ((serverPort: number) => startLocalPagesServer({ port: serverPort })))(port);
  writeLog(`local page server: ${server.url} (${server.pages.length} pages)`);

  const tempWin = await windowsTempDir();
  const tempWsl = await windowsToWslPath(tempWin);
  const sessionSuffix = `${process.pid}-${Date.now().toString(36)}`;
  const journalWinDir = `${tempWin}\\seen-eval-journal-${sessionSuffix}`;
  const journalWinWsl = await windowsToWslPath(journalWinDir);
  const agentWinDir = `${tempWin}\\seen-eval-agent-${sessionSuffix}`;
  const agentWinWsl = await windowsToWslPath(agentWinDir);

  ensureDir(agentWinWsl);
  for (const file of SCRIPT_FILES) {
    copyFileSync(join(AGENT_DIR, file), join(agentWinWsl, file));
    writeLog(`staged agent file: ${file}`);
  }
  copyFileSync(SESSION_SCRIPT, join(agentWinWsl, "surface-session.ps1"));
  writeLog("staged agent file: surface-session.ps1");
  const sessionScriptWin = `${agentWinDir}\\surface-session.ps1`;

  const errors: string[] = [];
  const rows: CapturedRow[] = [];
  let journalCursor = 0;
  const summarySessions: CaptureSummary["sessions"] = [];
  const sessions = sessionsFor(surfaces);

  try {
    for (let sessionIndex = 0; sessionIndex < sessions.length; sessionIndex += 1) {
      const session = sessions[sessionIndex];
      if (!session) continue;
      const browser = browserFor(session.browserName);
      const browserExeWin = await wslToWindowsPath(browser.exe);
      const requested = opts.framesOverride ?? session.frames;
      const surfacePrefix = session.surfaceId.replace(/[^A-Za-z0-9]+/g, "-");
      const profileWinDir = `${tempWin}\\seen-eval-profile-${sessionSuffix}-${surfacePrefix}-v${session.visit}`;
      const marker = session.marker;
      const url = httpUrl(port, session.host, session.page);

      let remaining = requested;
      let totalJournaled = 0;
      let attempts = 0;
      const startedAt = Date.now();
      let lastReason = "not_run";
      let ok = false;

      // At most three launches per session; a desktop user can take focus away
      // from the test window, and no guard is allowed to read another window.
      for (let launch = 0; launch < 3 && remaining > 0; launch += 1) {
        const before = countLines(join(journalWinWsl, "raw-frames.jsonl"));
        const args = [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          sessionScriptWin,
          "-BrowserExe",
          browserExeWin,
          "-BrowserName",
          session.browserName,
          "-Url",
          url,
          "-Marker",
          marker,
          "-JournalDir",
          journalWinDir,
          "-ProfileDir",
          profileWinDir,
          "-AgentDir",
          agentWinDir,
          "-Frames",
          String(remaining),
          "-IntervalSec",
          String(intervalSec),
        ];
        const result = await run(["powershell.exe", ...args], { timeoutMs: 240_000 });
        attempts += 1;
        const after = countLines(join(journalWinWsl, "raw-frames.jsonl"));
        const gained = Math.max(0, after - before);
        totalJournaled += gained;
        remaining = Math.max(0, remaining - gained);
        const lastLine = result.stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .pop();
        let parsed: Record<string, unknown> = {};
        try {
          parsed = JSON.parse(lastLine ?? "{}") as Record<string, unknown>;
        } catch {
          parsed = {};
        }
        lastReason = String(parsed.reason ?? (result.code === 0 ? "unknown" : `exit_${result.code}`));
        ok = gained > 0;
        if (!ok) {
          const stderrTail = result.stderr.trim().split(/\r?\n/).slice(-3).join(" | ");
          if (stderrTail) writeLog(`session ${session.surfaceId} v${session.visit} launch ${launch + 1}: ${lastReason} (${stderrTail})`);
          else writeLog(`session ${session.surfaceId} v${session.visit} launch ${launch + 1}: ${lastReason}`);
        }
      }

      const gain = Math.max(0, totalJournaled);
      summarySessions.push({
        surfaceId: session.surfaceId,
        stratum: session.stratum,
        browser: session.browserName,
        page: session.page,
        visit: session.visit,
        requested,
        journaled: gain,
        attempts,
        durationMs: Date.now() - startedAt,
        ok: gain >= requested,
        reason: gain >= requested ? "ok" : lastReason,
      });
      writeLog(
        `surface ${session.surfaceId} v${session.visit} (${session.stratum}, ${session.browserName}${session.page}): ${gain}/${requested} frames in ${attempts} launch(es), ${lastReason}`,
      );

      // Read the newly appended rows and validate them against the allowlist
      // before they can enter the corpus.
      const all = readJsonLines(join(journalWinWsl, "raw-frames.jsonl"));
      const newRows = all.slice(journalCursor);
      journalCursor += newRows.length;
      for (const raw of newRows) {
        const row = raw as Record<string, unknown>;
        const frame = row.frame as Record<string, unknown> | undefined;
        const rowTitle = String(row.windowTitle ?? "");
        const rowUrl = String(row.url ?? "");
        const rowApp = String(row.app ?? "");
        const hostOk = /^https?:\/\/(?:[a-z0-9-]+\.)*localhost(:\d+)?(\/|$)/i.test(rowUrl) || /^https?:\/\/127\.0\.0\.1(:\d+)?(\/|$)/.test(rowUrl);
        const titleOk = rowTitle.toLowerCase().includes(marker.toLowerCase()) || rowTitle.toLowerCase().includes("seeneval");
        const appOk = rowApp.toLowerCase() === session.browserName;
        const nodesOk = Array.isArray(row.nodes) && row.nodes.length > 0 && Boolean(frame && frame.content);
        if (!(hostOk && titleOk && appOk && nodesOk)) {
          errors.push(
            `rejected row for ${session.surfaceId}: app=${appOk} title=${titleOk} host=${hostOk} nodes=${nodesOk}`,
          );
          continue;
        }
        rows.push({
          row,
          surfaceId: session.surfaceId,
          stratum: session.stratum,
          visit: session.visit,
          sessionIndex,
          order: rows.length,
        });
      }
      if (newRows.length !== gain) {
        errors.push(`journal delta mismatch for ${session.surfaceId}: counted ${gain}, read ${newRows.length}`);
      }
    }
  } finally {
    server.stop();
    rmSync(journalWinWsl, { recursive: true, force: true });
    rmSync(agentWinWsl, { recursive: true, force: true });
    // Profiles use a shared prefix; remove every matching directory.
    try {
      const entries = await run(["powershell.exe", "-NoProfile", "-Command", `Get-ChildItem -LiteralPath '${tempWin}' -Directory -Filter 'seen-eval-profile-${sessionSuffix}-*' | Remove-Item -Recurse -Force`], { timeoutMs: 60_000 });
      if (entries.code !== 0) {
        writeLog("warning: could not remove Windows temp profiles");
      }
    } catch {
      writeLog("warning: could not remove Windows temp profiles");
    }
  }

  // Write the raw journal copy, the filtered corpus and the summary.
  writePrivate(rawJournalPath, rows.map((entry) => JSON.stringify(entry.row)).join("\n") + (rows.length ? "\n" : ""));
  writePrivate(
    corpusPath,
    rows
      .map((entry) =>
        JSON.stringify({
          ...entry.row,
          _eval: {
            surfaceId: entry.surfaceId,
            stratum: entry.stratum,
            visit: entry.visit,
            sessionIndex: entry.sessionIndex,
            order: entry.order,
          },
        }),
      )
      .join("\n") + (rows.length ? "\n" : ""),
  );

  const walkValues = rows.map((entry) => Number(entry.row.walkDurationMs ?? 0));
  const captureValues = rows.map((entry) => Number(entry.row.captureDurationMs ?? 0));
  const nodeValues = rows.map((entry) => Number((entry.row.walk as Record<string, unknown>)?.nodeCount ?? 0));
  const framesBySurface: Record<string, number> = {};
  const framesByStratum: Record<string, number> = {};
  for (const entry of rows) {
    framesBySurface[entry.surfaceId] = (framesBySurface[entry.surfaceId] ?? 0) + 1;
    framesByStratum[entry.stratum] = (framesByStratum[entry.stratum] ?? 0) + 1;
  }

  const summary: CaptureSummary = {
    generatedAt: new Date().toISOString(),
    mode: "offscreen-no-activation-uia",
    frames: rows.length,
    surfaces: Object.keys(framesBySurface).length,
    browsers: [...new Set(rows.map((entry) => String(entry.row.app ?? "")))].sort(),
    framesBySurface,
    framesByStratum,
    sessions: summarySessions,
    uiaWalkMs: {
      p50: Math.round(percentile(walkValues, 50)),
      p95: Math.round(percentile(walkValues, 95)),
      max: Math.round(Math.max(0, ...walkValues)),
    },
    captureMs: {
      p50: Math.round(percentile(captureValues, 50)),
      p95: Math.round(percentile(captureValues, 95)),
      max: Math.round(Math.max(0, ...captureValues)),
    },
    nodeCount: {
      p50: Math.round(percentile(nodeValues, 50)),
      p95: Math.round(percentile(nodeValues, 95)),
      max: Math.round(Math.max(0, ...nodeValues)),
    },
    errors,
  };
  writePrivate(summaryPath, `${JSON.stringify(summary, null, 2)}\n`);
  writePrivate(join(outDir, "capture-run.log"), `${logLines.join("\n")}\n`);
  chmodSync(outDir, 0o700);

  return { outDir, rawJournalPath, corpusPath, summaryPath, summary, rows };
}

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg || !arg.startsWith("--")) continue;
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      out[arg.slice(2)] = next;
      i += 1;
    } else {
      out[arg.slice(2)] = "true";
    }
  }
  return out;
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));
  const outDir = args.out ?? "/tmp/seen-eval-raw";
  const port = args.port ? Number(args.port) : 7788;
  const framesOverride = args.frames ? Number(args.frames) : undefined;
  const intervalSec = args.interval ? Number(args.interval) : 2;
  try {
    const result = await captureCorpus({
      outDir,
      port,
      framesOverride,
      intervalSec,
      onlySurface: args.surface,
    });
    const summary = result.summary;
    console.log(
      `corpus: ${summary.frames} frames, ${summary.surfaces} surfaces, browsers=${summary.browsers.join(",")}`,
    );
    console.log(
      `uia walk p95=${summary.uiaWalkMs.p95}ms, capture p95=${summary.captureMs.p95}ms, nodes p95=${summary.nodeCount.p95}`,
    );
    if (summary.errors.length) {
      console.log(`errors: ${summary.errors.length}`);
      for (const error of summary.errors.slice(0, 10)) console.log(`  ${error}`);
    }
    const enough = summary.frames >= 40 && summary.surfaces >= 8;
    if (!enough) {
      console.error("corpus below the minimum (40 frames / 8 surfaces)");
      process.exit(1);
    }
  } catch (error) {
    console.error(`capture failed: ${(error as Error).message}`);
    process.exit(1);
  }
}
