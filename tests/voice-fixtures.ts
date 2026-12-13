/**
 * Shared helpers for the voice tests.
 *
 * Every test drives a fake `hex` CLI, so the suite never needs the real
 * Windows Hex install, a microphone or a network. On POSIX the fake is a
 * shell script. On Windows an extensionless script cannot be spawned, so
 * the fake is a TypeScript script behind a `.cmd` shim that forwards its
 * arguments with `%*`.
 * Requests are exercised through the real route handler with a temp SEEN_HOME.
 */

import { chmodSync, writeFileSync } from "node:fs";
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
 * `status` prints the configured reply, and `transcribe` asserts the file
 * path from the third argument onward is one readable path and exits 9
 * otherwise. On Windows the .cmd shim layer can split a spaced path across
 * argv entries, so the arguments from the path position on are rejoined
 * with spaces before the readable-file check.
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
    "  const audioPath = args.slice(2).join(\" \");",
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
 * program needs a recognized executable extension, so this writes the fake
 * as a `.ts` script plus a `<name>.cmd` shim and returns the shim path. The
 * shim runs the Bun binary that is running the tests (`process.execPath`)
 * on the script in its own directory (`%~dp0`) and forwards every argument
 * verbatim with `%*`, so a quoted argument containing spaces, from the CLI
 * path itself or from the audio path, still arrives as a single argument.
 * Production spawn routes `.cmd` files through cmd.exe explicitly so the
 * quoting is done by the native executable spawn path, not batch parsing.
 * `exit /b %ERRORLEVEL%` propagates the fake exit code. CRLF line endings
 * are the standard form for batch files. POSIX keeps the shell script.
 */
export function writeFakeHex(dir: string, options: FakeHexOptions = {}, name = "fake-hex"): string {
  if (process.platform === "win32") {
    const scriptPath = join(dir, `${name}.ts`);
    const shimPath = join(dir, `${name}.cmd`);
    writeFileSync(scriptPath, `${windowsFakeSource(options)}\n`, { encoding: "utf8" });
    const shimLines = [
      "@echo off",
      `call "${process.execPath}" "%~dp0${name}.ts" %*`,
      "exit /b %ERRORLEVEL%",
    ];
    writeFileSync(shimPath, `${shimLines.join("\r\n")}\r\n`, { encoding: "utf8" });
    return shimPath;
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
