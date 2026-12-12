/**
 * Shared helpers for the voice tests.
 *
 * Every test drives a fake `hex` CLI written as a POSIX shell script, so the
 * suite never needs the real Windows Hex install, a microphone or a network.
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

/**
 * Write an executable fake Hex CLI.
 *
 * `status` prints the configured status reply. `transcribe` first asserts the
 * file path arrived as one readable `$3` argument and exits 9 otherwise, so a
 * shell-interpolated path or a split argv fails the test.
 */
export function writeFakeHex(dir: string, options: FakeHexOptions = {}, name = "fake-hex"): string {
  const path = join(dir, name);
  const sleep = (ms: number | undefined): string =>
    ms && ms > 0 ? `sleep ${(ms / 1000).toFixed(3)}` : "";
  const print = (body: string | null | undefined, fallback: string): string =>
    `printf '%s' ${shellSingleQuote(body ?? fallback)}`;

  const lines = [
    "#!/bin/sh",
    'if [ "$1" = "status" ]; then',
    sleep(options.statusDelayMs),
    print(options.statusReply === undefined ? hexStatusJson() : options.statusReply, ""),
    `exit ${options.statusExit ?? 0}`,
    "fi",
    'if [ "$1" = "transcribe" ]; then',
    '[ -f "$3" ] || exit 9',
    sleep(options.transcribeDelayMs),
    print(
      options.transcribeReply === undefined ? hexTranscriptJson("hello from seen") : options.transcribeReply,
      "",
    ),
    `exit ${options.transcribeExit ?? 0}`,
    "fi",
    "exit 2",
  ];
  writeFileSync(path, `${lines.filter(Boolean).join("\n")}\n`, { mode: 0o755 });
  chmodSync(path, 0o755);
  return path;
}
