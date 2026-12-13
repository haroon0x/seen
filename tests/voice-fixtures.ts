/**
 * Shared helpers for the voice tests.
 *
 * Every test drives a fake `hex` CLI, so the suite never needs the real
 * Windows Hex install, a microphone or a network. On POSIX the fake is a
 * shell script. On Windows the fake TypeScript source is compiled to a
 * real `.exe` with Bun, so production-style spawn quoting applies.
 * Requests are exercised through the real route handler with a temp SEEN_HOME.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface FakeHexOptions {
  /** Status reply body; `null` prints nothing. Defaults to a healthy install. */
  statusReply?: string | null;
  statusExit?: number;
  statusDelayMs?: number;
  /** Transcribe reply body; `null` prints nothing. Defaults to a short transcript. */
  transcribeReply?: string | null;
  transcribeExit?: number;
  transcribeDelayMs?: number;
}

/** A realistic `hex status --json` reply. */
export function hexStatusJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 4,
    status: "status",
    app_version: "3.5.2",
    pid: 25072,
    model: {
      id: "parakeet_unified_en",
      name: "Parakeet Unified English",
      language: "en",
      installed: true,
      preparing: null,
    },
    ...overrides,
  });
}

/** A realistic `hex transcribe --json` reply. */
export function hexTranscriptJson(text: string): string {
  return JSON.stringify({ version: 4, status: "transcript", text });
}

/** A realistic `hex` error reply. */
export function hexErrorJson(code: string, message = "fake hex failure"): string {
  return JSON.stringify({ version: 4, status: "error", code, message });
}

function shellSingleQuote(value: string): string {
  return `'${value.split("'").join("'\\''")}'`;
}

/** Effective reply bodies, shared by the POSIX script and the Windows fake. */
function fakeHexBodies(options: FakeHexOptions): { statusReply: string | null; transcribeReply: string | null } {
  return {
    statusReply: options.statusReply === undefined ? hexStatusJson() : options.statusReply,
    transcribeReply:
      options.transcribeReply === undefined ? hexTranscriptJson("hello from seen") : options.transcribeReply,
  };
}

/**
 * TypeScript source for the Windows fake CLI. It mirrors the shell script:
 * `status` prints the configured reply, and `transcribe` first asserts the
 * file path arrived as one readable third argument and exits 9 otherwise.
 * Reply bodies are embedded as JSON string literals, so quotes, spaces and
 * apostrophes in them survive untouched.
 */
function windowsFakeSource(options: FakeHexOptions): string {
  const body = fakeHexBodies(options);
  const lines = [
    'import { existsSync } from "node:fs";',
    `const STATUS_REPLY: string | null = ${JSON.stringify(body.statusReply)};`,
    `const STATUS_EXIT = ${options.statusExit ?? 0};`,
    `const STATUS_DELAY_MS = ${options.statusDelayMs ?? 0};`,
    `const TRANSCRIBE_REPLY: string | null = ${JSON.stringify(body.transcribeReply)};`,
    `const TRANSCRIBE_EXIT = ${options.transcribeExit ?? 0};`,
    `const TRANSCRIBE_DELAY_MS = ${options.transcribeDelayMs ?? 0};`,
    "const args = process.argv.slice(2);",
    "const sleep = (ms: number): Promise<void> =>",
    "  ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();",
    "const print = async (reply: string | null): Promise<void> => {",
    "  if (reply === null) return;",
    "  await new Promise<void>((resolve) => {",
    "    process.stdout.write(reply, () => resolve());",
    "  });",
    "};",
    'if (args[0] === "status") {',
    "  await sleep(STATUS_DELAY_MS);",
    "  await print(STATUS_REPLY);",
    "  process.exitCode = STATUS_EXIT;",
    "} else if (args[0] === \"transcribe\") {",
    "  const audioPath = args[2];",
    "  if (!audioPath || !existsSync(audioPath)) process.exit(9);",
    "  await sleep(TRANSCRIBE_DELAY_MS);",
    "  await print(TRANSCRIBE_REPLY);",
    "  process.exitCode = TRANSCRIBE_EXIT;",
    "} else {",
    "  process.exitCode = 2;",
    "}",
  ];
  return lines.join("\n");
}

/**
 * Write an executable fake Hex CLI and return the path to hand to Seen.
 *
 * `status` prints the configured status reply. `transcribe` first asserts the
 * file path arrived as one readable `$3` argument and exits 9 otherwise, so a
 * shell-interpolated path or a split argv fails the test.
 *
 * On Windows there is no shebang or executable bit to rely on, and a spawned
 * program needs a recognized executable extension, so this compiles the
 * TypeScript fake to a real `<name>.exe` with Bun (cached per source
 * variant) and copies it to the requested directory. A real executable
 * keeps production spawn quoting intact, so an argument containing spaces,
 * from the CLI path itself or from the audio path, arrives as a single
 * argument exactly as it would for the real Hex binary. POSIX keeps the
 * shell script.
 */
const windowsExeCache = new Map<string, string>();
let windowsExeCacheDir: string | null = null;

/** Compile the Windows fake CLI to a real executable once per source variant. */
function windowsFakeExe(source: string, name: string): string {
  const key = createHash("sha256").update(source).digest("hex").slice(0, 16);
  const cached = windowsExeCache.get(key);
  if (cached && existsSync(cached)) return cached;
  windowsExeCacheDir ??= mkdtempSync(join(tmpdir(), "seen-fake-hex-"));
  const dir = join(windowsExeCacheDir, key);
  mkdirSync(dir, { recursive: true });
  const tsPath = join(dir, `${name}.ts`);
  const exePath = join(dir, `${name}.exe`);
  writeFileSync(tsPath, source.endsWith("\n") ? source : `${source}\n`, { encoding: "utf8" });
  const result = spawnSync(process.execPath, ["build", tsPath, "--compile", "--outfile", exePath], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`failed to build fake hex executable: ${result.stderr}`);
  }
  windowsExeCache.set(key, exePath);
  return exePath;
}

export function writeFakeHex(dir: string, options: FakeHexOptions = {}, name = "fake-hex"): string {
  if (process.platform === "win32") {
    const exePath = join(dir, `${name}.exe`);
    copyFileSync(windowsFakeExe(windowsFakeSource(options), name), exePath);
    return exePath;
  }
  const path = join(dir, name);
  const bodies = fakeHexBodies(options);
  const sleep = (ms: number | undefined): string =>
    ms && ms > 0 ? `sleep ${(ms / 1000).toFixed(3)}` : "";
  const print = (body: string | null | undefined, fallback: string): string =>
    `printf '%s' ${shellSingleQuote(body ?? fallback)}`;

  const lines = [
    "#!/bin/sh",
    'if [ "$1" = "status" ]; then',
    sleep(options.statusDelayMs),
    print(bodies.statusReply, ""),
    `exit ${options.statusExit ?? 0}`,
    "fi",
    'if [ "$1" = "transcribe" ]; then',
    '[ -f "$3" ] || exit 9',
    sleep(options.transcribeDelayMs),
    print(bodies.transcribeReply, ""),
    `exit ${options.transcribeExit ?? 0}`,
    "fi",
    "exit 2",
  ];
  writeFileSync(path, `${lines.filter(Boolean).join("\n")}\n`, { mode: 0o755 });
  chmodSync(path, 0o755);
  return path;
}
