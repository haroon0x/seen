/**
 * Hex local dictation engine.
 *
 * Hex is a Windows app; Seen runs its CLI instead of a cloud speech API, so
 * nothing spoken ever leaves the machine. This module owns the whole boundary:
 *
 *   resolve   SEEN_HEX_CLI, then config.voice.hexCliPath, then the installed
 *             app under /mnt/c/Users/<user>/AppData/Roaming/hex
 *   status    `hex status --json`, mapped to VoiceStatus
 *   transcribe `hex transcribe --json <file>`, mapped to TranscriptionResponse
 *
 * Audio is written to a temp file that Windows can open (the Hex user's
 * AppData\Local\Temp), passed as one argv entry, and unlinked in a `finally`.
 * Paths are never interpolated into a shell command. Failures surface as a
 * closed set of safe codes; Hex's own message and the audio are never logged,
 * stored or returned.
 */

import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TranscriptionResponse, VoiceModel, VoiceStatus } from "@shared/types";
import type { SeenConfig } from "../config";

/** `hex status` is only a UI readiness probe; a hung pipe must not hang the API. */
export const HEX_STATUS_TIMEOUT_MS = 5_000;
/** Local models are fast, but a cold model load still needs headroom. */
export const HEX_TRANSCRIBE_TIMEOUT_MS = 120_000;
/** Contract cap for one uploaded recording. */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

const MAX_OUTPUT_BYTES = 1_024 * 1_024;
const WSL_USERS_ROOT = "/mnt/c/Users";
const HEX_WINDOWS_TEMP_RE = /^([A-Za-z]):\\Users\\([^\\]+)\\AppData\\Roaming\\hex\\/i;
const DRIVE_PATH_RE = /^[A-Za-z]:[\\/]/;

/** Safe, machine-readable failure codes. Messages never carry path or audio. */
export type VoiceErrorCode =
  | "hex_not_found"
  | "hex_unavailable"
  | "transcribe_failed"
  | "transcribe_timeout"
  | "empty_audio"
  | "audio_too_large"
  | "invalid_audio";

const VOICE_ERROR_MESSAGES: Record<VoiceErrorCode, string> = {
  hex_not_found: "The Hex CLI was not found. Install Hex or set the voice.hexCliPath setting.",
  hex_unavailable: "Hex is not available right now.",
  transcribe_failed: "Hex could not transcribe the audio.",
  transcribe_timeout: "Hex did not finish transcribing in time.",
  empty_audio: "The audio did not contain any speech.",
  audio_too_large: "The audio exceeds the 25 MB limit.",
  invalid_audio: "The audio type is not supported.",
};

export class VoiceError extends Error {
  readonly code: VoiceErrorCode;

  constructor(code: VoiceErrorCode) {
    super(VOICE_ERROR_MESSAGES[code]);
    this.name = "VoiceError";
    this.code = code;
  }
}

/**
 * Browser recordings and the container Hex expects on disk. The accepted
 * content types are closed on purpose: `hex transcribe` reads these formats and
 * a raw HTTP body otherwise has no trustworthy extension.
 */
export const AUDIO_CONTENT_TYPE_EXTENSIONS: Readonly<Record<string, string>> = {
  "audio/webm": "webm",
  "video/webm": "webm",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/mp4": "mp4",
  "audio/mpeg": "mp3",
  "audio/flac": "flac",
};

const AUDIO_EXTENSIONS: ReadonlySet<string> = new Set(Object.values(AUDIO_CONTENT_TYPE_EXTENSIONS));

/** Map a request Content-Type (parameters allowed) to a temp-file extension. */
export function audioExtensionFor(contentType: string | null): string | null {
  if (!contentType) return null;
  const base = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return AUDIO_CONTENT_TYPE_EXTENSIONS[base] ?? null;
}

export type HexCliSource = "env" | "config" | "discovered" | "versioned";

export interface ResolvedHexCli {
  path: string;
  source: HexCliSource;
}

/** Test seams. Nothing here is read from the API; production passes nothing. */
export interface HexOptions {
  env?: Record<string, string | undefined>;
  usersRoot?: string;
  statusTimeoutMs?: number;
  transcribeTimeoutMs?: number;
  tempDir?: string;
  wslpath?: (posixPath: string) => string | null;
}

/**
 * Resolve the CLI in contract order. An explicit environment or config value is
 * authoritative (a stale path must report hex_not_found, not silently fall back
 * to a different install); discovery only runs when neither is set.
 */
export function resolveHexCli(config: SeenConfig, opts: HexOptions = {}): ResolvedHexCli | null {
  const env = opts.env ?? process.env;
  const fromEnv = env.SEEN_HEX_CLI?.trim() || env.KOI_HEX_CLI?.trim();
  if (fromEnv) return { path: fromEnv, source: "env" };
  const fromConfig = config.voice.hexCliPath.trim();
  if (fromConfig) return { path: fromConfig, source: "config" };
  return discoverHexCli(opts);
}

function discoverHexCli(opts: HexOptions): ResolvedHexCli | null {
  const usersRoot = opts.usersRoot ?? WSL_USERS_ROOT;
  const users = readdirDirectories(usersRoot).sort();

  for (const user of users) {
    const bin = join(usersRoot, user, "AppData", "Roaming", "hex", "bin", "hex.com");
    if (existsSync(bin)) return { path: bin, source: "discovered" };
  }

  const versioned: Array<{ path: string; version: string }> = [];
  for (const user of users) {
    const versionsRoot = join(usersRoot, user, "AppData", "Roaming", "hex", "versions");
    for (const version of readdirDirectories(versionsRoot)) {
      const bin = join(versionsRoot, version, "hex.com");
      if (existsSync(bin)) versioned.push({ path: bin, version });
    }
  }
  versioned.sort((a, b) => compareVersions(b.version, a.version) || a.path.localeCompare(b.path));
  const newest = versioned[0];
  return newest ? { path: newest.path, source: "versioned" } : null;
}

function readdirDirectories(path: string): string[] {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

function compareVersions(a: string, b: string): number {
  const left = numericParts(a);
  const right = numericParts(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function numericParts(version: string): number[] {
  return version
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map((part) => Number(part));
}

/** True when the path names a Windows binary reached through /mnt or a drive letter. */
function isWindowsBinaryPath(path: string): boolean {
  return path.startsWith("/mnt/") || DRIVE_PATH_RE.test(path);
}

/** `/mnt/c/Users/a/AppData/Local/Temp/x.wav` -> `C:\Users\a\AppData\Local\Temp\x.wav`. */
export function toWindowsPath(posixPath: string): string | null {
  const match = /^\/mnt\/([A-Za-z])(?:\/(.*))?$/.exec(posixPath);
  if (!match) return null;
  const drive = match[1]!;
  const rest = (match[2] ?? "").replaceAll("/", "\\");
  return `${drive.toUpperCase()}:\\${rest}`;
}

/** The Windows temp directory beside the Hex install, as a WSL path. */
function windowsTempDirForCli(cliPath: string): string | null {
  const windowsPath = toWindowsPath(cliPath) ?? cliPath;
  const match = HEX_WINDOWS_TEMP_RE.exec(windowsPath);
  if (!match) return null;
  return `/mnt/${match[1]!.toLowerCase()}/Users/${match[2]!}/AppData/Local/Temp`;
}

function wslPathToWindows(posixPath: string, opts: HexOptions): string | null {
  if (opts.wslpath) return opts.wslpath(posixPath);
  try {
    const result = spawnSync("wslpath", ["-w", posixPath], { encoding: "utf8", timeout: 2_000 });
    const converted = result.status === 0 ? result.stdout.trim() : "";
    return converted.startsWith("\\\\") || DRIVE_PATH_RE.test(converted) ? converted : null;
  } catch {
    return null;
  }
}

async function hexStatusWithCli(
  cli: ResolvedHexCli | null,
  opts: HexOptions,
): Promise<VoiceStatus> {
  if (!cli) return unavailableStatus(null, "hex_not_found");
  const timeoutMs = opts.statusTimeoutMs ?? HEX_STATUS_TIMEOUT_MS;
  const run = await runHex(cli.path, ["status", "--json"], timeoutMs);
  if (run.spawnError) return unavailableStatus(cli.path, spawnErrorCode(run.spawnError));
  if (run.timedOut) return unavailableStatus(cli.path, "hex_unavailable");
  const reply = parseJsonReply(run.stdout);
  if (!reply || reply.status === "error") return unavailableStatus(cli.path, "hex_unavailable");

  const appVersion = typeof reply.app_version === "string" ? reply.app_version : null;
  const model = mapVoiceModel(reply.model);
  const available = appVersion !== null && model?.installed === true;
  return {
    available,
    engine: "hex",
    appVersion,
    model,
    cliPath: cli.path,
    error: appVersion === null ? "hex_unavailable" : null,
  };
}

function unavailableStatus(cliPath: string | null, code: VoiceErrorCode): VoiceStatus {
  return {
    available: false,
    engine: "hex",
    appVersion: null,
    model: null,
    cliPath,
    error: code,
  };
}

/** Read the current Hex state. Never throws; failures become `available: false`. */
export async function hexStatus(config: SeenConfig, opts: HexOptions = {}): Promise<VoiceStatus> {
  try {
    return await hexStatusWithCli(resolveHexCli(config, opts), opts);
  } catch {
    return unavailableStatus(null, "hex_unavailable");
  }
}

/**
 * Transcribe an uploaded recording. Bytes stay in memory until they are written
 * to a Windows-visible temp file; that file is deleted before this resolves.
 */
export async function transcribeAudio(
  data: Uint8Array,
  ext: string,
  config: SeenConfig,
  opts: HexOptions = {},
): Promise<TranscriptionResponse> {
  if (data.byteLength === 0) throw new VoiceError("empty_audio");
  if (data.byteLength > MAX_AUDIO_BYTES) throw new VoiceError("audio_too_large");
  const cli = resolveHexCli(config, opts);
  const safeExt = normalizeAudioExtension(ext);
  if (!cli) throw new VoiceError("hex_not_found");

  const tempDir = audioTempDir(cli, opts);
  const audioPath = join(tempDir, `seen-voice-${randomUUID()}.${safeExt}`);
  try {
    writeFileSync(audioPath, data, { mode: 0o600 });
  } catch {
    unlinkQuiet(audioPath);
    throw new VoiceError("transcribe_failed");
  }
  return await runTranscription(config, cli, audioPath, safeExt, opts);
}

/**
 * Transcribe one local audio file. This function takes ownership of the path:
 * it is removed in a `finally`, whether transcription succeeds or fails, so no
 * recording is retained.
 */
export async function transcribeFile(
  audioPath: string,
  ext: string,
  config: SeenConfig,
  opts: HexOptions = {},
): Promise<TranscriptionResponse> {
  return await runTranscription(config, resolveHexCli(config, opts), audioPath, ext, opts);
}

async function runTranscription(
  config: SeenConfig,
  cli: ResolvedHexCli | null,
  audioPath: string,
  ext: string,
  opts: HexOptions,
): Promise<TranscriptionResponse> {
  const cleanup: string[] = [audioPath];
  try {
    if (!cli) throw new VoiceError("hex_not_found");
    const safeExt = normalizeAudioExtension(ext);
    const windowsPath = prepareAudioPath(audioPath, cli, safeExt, cleanup, opts);

    const started = performance.now();
    const run = await runHex(
      cli.path,
      ["transcribe", "--json", windowsPath],
      opts.transcribeTimeoutMs ?? HEX_TRANSCRIBE_TIMEOUT_MS,
    );
    if (run.spawnError) throw new VoiceError(spawnErrorCode(run.spawnError));
    if (run.timedOut) throw new VoiceError("transcribe_timeout");

    const reply = parseJsonReply(run.stdout);
    if (!reply) {
      throw new VoiceError(run.code === 3 ? "hex_unavailable" : "transcribe_failed");
    }
    if (reply.status === "error") throw new VoiceError(mapHexTranscribeError(reply.code));
    if (typeof reply.text !== "string") {
      throw new VoiceError(run.code === 3 ? "hex_unavailable" : "transcribe_failed");
    }
    const text = reply.text.trim();
    if (!text) throw new VoiceError("empty_audio");
    const ms = Math.max(0, Math.round(performance.now() - started));

    // Best effort: `hex transcribe` works with Hex stopped, but status needs it
    // running, so a missing model name must not fail a good transcript.
    const model = await statusModelName(config, opts);
    const response: TranscriptionResponse = { text, engine: "hex", model, ms };
    return response;
  } finally {
    for (const path of cleanup) unlinkQuiet(path);
  }
}

/** Hand Hex a path it can open, without ever shell-interpolating the file. */
function prepareAudioPath(
  audioPath: string,
  cli: ResolvedHexCli,
  ext: string,
  cleanup: string[],
  opts: HexOptions,
): string {
  if (!isWindowsBinaryPath(cli.path)) return audioPath;

  const direct = toWindowsPath(audioPath);
  if (direct) return direct;

  // Already a Windows path (Seen running natively on Windows): the Windows
  // binary can open it as-is, so no temp copy or wslpath conversion applies.
  if (DRIVE_PATH_RE.test(audioPath) || audioPath.startsWith("\\\\")) return audioPath;

  // A POSIX temp (for example /tmp) is invisible to a Windows binary. Move it
  // next to the Hex install when possible, else ask wslpath for a UNC path.
  const windowsTempDir = windowsTempDirForCli(cli.path);
  if (windowsTempDir) {
    const copyPath = join(windowsTempDir, `seen-voice-${randomUUID()}.${ext}`);
    cleanup.push(copyPath);
    try {
      mkdirSync(windowsTempDir, { recursive: true, mode: 0o700 });
      copyFileSync(audioPath, copyPath);
    } catch {
      throw new VoiceError("transcribe_failed");
    }
    const converted = toWindowsPath(copyPath);
    if (converted) return converted;
    throw new VoiceError("transcribe_failed");
  }

  const converted = wslPathToWindows(audioPath, opts);
  if (converted) return converted;
  throw new VoiceError("hex_unavailable");
}

async function statusModelName(config: SeenConfig, opts: HexOptions): Promise<string | null> {
  try {
    const status = await hexStatus(config, opts);
    const model = status.model;
    return model ? model.name || model.id || null : null;
  } catch {
    return null;
  }
}

function normalizeAudioExtension(raw: string): string {
  const ext = raw.trim().toLowerCase().replace(/^\./, "");
  if (!AUDIO_EXTENSIONS.has(ext)) throw new VoiceError("invalid_audio");
  return ext;
}

/** Directory for the temp recording; Windows-visible whenever Hex is a Windows binary. */
function audioTempDir(cli: ResolvedHexCli, opts: HexOptions): string {
  const candidates: string[] = [];
  if (opts.tempDir) candidates.push(opts.tempDir);
  const derived = isWindowsBinaryPath(cli.path) ? windowsTempDirForCli(cli.path) : null;
  if (derived) candidates.push(derived);
  candidates.push(tmpdir());
  for (const dir of candidates) {
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      return dir;
    } catch {
      // Try the next candidate.
    }
  }
  throw new VoiceError("transcribe_failed");
}

function unlinkQuiet(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Already gone is the normal case on the error path; nothing to retain.
  }
}

function mapVoiceModel(raw: unknown): VoiceModel | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const model = raw as Record<string, unknown>;
  const id = typeof model.id === "string" ? model.id : "";
  const name = typeof model.name === "string" ? model.name : "";
  if (!id && !name) return null;
  return {
    id,
    name: name || id,
    language: typeof model.language === "string" ? model.language : "",
    installed: model.installed === true,
  };
}

/** Hex error `code` values are a closed vocabulary; all but `unsupported` are failures. */
function mapHexTranscribeError(code: unknown): VoiceErrorCode {
  return code === "unsupported" ? "invalid_audio" : "transcribe_failed";
}

function spawnErrorCode(error: NodeJS.ErrnoException): VoiceErrorCode {
  return error.code === "ENOENT" ? "hex_not_found" : "hex_unavailable";
}

interface HexRun {
  stdout: string;
  code: number | null;
  timedOut: boolean;
  spawnError: NodeJS.ErrnoException | null;
}

/** Run the CLI with an argv array, bounded output and a hard timeout. */
function runHex(exe: string, args: string[], timeoutMs: number): Promise<HexRun> {
  return new Promise((resolvePromise) => {
    let stdout = "";
    let stdoutBytes = 0;
    let settled = false;
    let child;
    try {
      const isBatchFile = process.platform === "win32" && /\.(cmd|bat)$/i.test(exe);
      if (isBatchFile) {
        // Batch files cannot be spawned directly with argv quoting intact.
        // Build the command line with every token quoted and let cmd.exe
        // parse it: /c strips the outer quotes and runs the inner command,
        // preserving each quoted argument as one argv entry in the child.
        const commandLine = [`"${exe}"`, ...args.map((a) => `"${a.replace(/"/g, "")}"`)].join(" ");
        child = spawn("cmd.exe", ["/d", "/c", commandLine], {
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        });
      } else {
        child = spawn(exe, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      }
    } catch (error) {
      resolvePromise({
        stdout: "",
        code: null,
        timedOut: false,
        spawnError: error as NodeJS.ErrnoException,
      });
      return;
    }

    const finish = (run: HexRun): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise(run);
    };

    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // The process may already be gone.
      }
      finish({ stdout, code: null, timedOut: true, spawnError: null });
    }, Math.max(1, timeoutMs));

    child.stdout?.on("data", (chunk: Buffer | string) => {
      if (stdoutBytes >= MAX_OUTPUT_BYTES) return;
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      stdout += text;
      stdoutBytes += Buffer.byteLength(text, "utf8");
    });
    child.stderr?.on("data", () => {
      // Hex errors are reported through stdout JSON; never surface stderr.
    });
    child.on("error", (error) => {
      finish({ stdout, code: null, timedOut: false, spawnError: error as NodeJS.ErrnoException });
    });
    child.on("close", (code) => {
      finish({ stdout, code, timedOut: false, spawnError: null });
    });
  });
}

/** The versioned JSON reply. Multi-line replies parse whole; noise falls back to the last line. */
function parseJsonReply(stdout: string): Record<string, unknown> | null {
  const trimmed = stdout.trim();
  const whole = tryObject(trimmed);
  if (whole) return whole;
  const lines = stdout.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!.trim();
    if (!line.startsWith("{")) continue;
    const parsed = tryObject(line);
    if (parsed) return parsed;
  }
  return null;
}

function tryObject(raw: string): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Not this candidate.
  }
  return null;
}
