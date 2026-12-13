/**
 * Hex engine unit tests: CLI resolution, status mapping, transcript parsing and
 * failure codes. Every test runs a fake `hex` script; the real install and the
 * network are never touched.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadConfig, type SeenConfig } from "../src/config";
import {
  audioExtensionFor,
  hexStatus,
  MAX_AUDIO_BYTES,
  resolveHexCli,
  toWindowsPath,
  transcribeAudio,
  transcribeFile,
  VoiceError,
} from "../src/voice/hex";
import {
  hexErrorJson,
  hexStatusJson,
  hexTranscriptJson,
  writeFakeHex,
} from "./voice-fixtures";

let root: string;
const savedEnv: Record<string, string | undefined> = {};

/**
 * Remove the per-test root, retrying briefly on Windows while a killed fake
 * CLI process settles. The timeout tests kill the wrapper process, and the
 * fake behind it may still be exiting when cleanup runs.
 */
function removeTestRoot(path: string): void {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      rmSync(path, { recursive: true, force: true });
      return;
    } catch (error) {
      lastError = error;
      const code = (error as NodeJS.ErrnoException).code;
      if (process.platform !== "win32" || (code !== "EBUSY" && code !== "EPERM" && code !== "EACCES")) {
        throw error;
      }
      try {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (attempt + 1));
      } catch {
        // The pause is best effort; the next removal attempt still applies.
      }
    }
  }
  throw lastError;
}

beforeAll(() => {
  savedEnv.SEEN_HOME = process.env.SEEN_HOME;
  savedEnv.SEEN_HEX_CLI = process.env.SEEN_HEX_CLI;
});

afterAll(() => {
  if (savedEnv.SEEN_HOME === undefined) delete process.env.SEEN_HOME;
  else process.env.SEEN_HOME = savedEnv.SEEN_HOME;
  if (savedEnv.SEEN_HEX_CLI === undefined) delete process.env.SEEN_HEX_CLI;
  else process.env.SEEN_HEX_CLI = savedEnv.SEEN_HEX_CLI;
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "seen-voice-hex-"));
  process.env.SEEN_HOME = join(root, "home");
  delete process.env.SEEN_HEX_CLI;
});

afterEach(() => {
  removeTestRoot(root);
});

function baseConfig(): SeenConfig {
  return loadConfig();
}

function configWithCli(cliPath: string): SeenConfig {
  const config = baseConfig();
  return { ...config, voice: { ...config.voice, hexCliPath: cliPath } };
}

function touch(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
}

function writeAudio(name = "audio.wav", data = "RIFF....WEBP...."): string {
  const path = join(root, name);
  writeFileSync(path, data);
  return path;
}

async function voiceError(promise: Promise<unknown>): Promise<VoiceError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof VoiceError) return error;
    throw error;
  }
  throw new Error("expected a VoiceError");
}

describe("resolveHexCli", () => {
  it("prefers SEEN_HEX_CLI over the configured path", () => {
    const config = configWithCli("/configured/hex");
    const resolved = resolveHexCli(config, { env: { SEEN_HEX_CLI: "/env/hex" } });
    expect(resolved).toEqual({ path: "/env/hex", source: "env" });
  });

  it("uses the configured path when the environment is empty", () => {
    const config = configWithCli("/configured/hex");
    const resolved = resolveHexCli(config, { env: {} });
    expect(resolved).toEqual({ path: "/configured/hex", source: "config" });
  });

  it("prefers an explicit config path over a discovered install", () => {
    const usersRoot = join(root, "Users");
    touch(join(usersRoot, "alice", "AppData", "Roaming", "hex", "bin", "hex.com"));
    const config = configWithCli("/configured/hex");
    expect(resolveHexCli(config, { env: {}, usersRoot })).toEqual({
      path: "/configured/hex",
      source: "config",
    });
  });

  it("discovers the installed app layout", () => {
    const usersRoot = join(root, "Users");
    const bin = join(usersRoot, "alice", "AppData", "Roaming", "hex", "bin", "hex.com");
    touch(bin);
    const config = configWithCli("");
    expect(resolveHexCli(config, { env: {}, usersRoot })).toEqual({ path: bin, source: "discovered" });
  });

  it("falls back to the newest versioned install", () => {
    const usersRoot = join(root, "Users");
    const oldBin = join(usersRoot, "bob", "AppData", "Roaming", "hex", "versions", "3.4.0", "hex.com");
    const newBin = join(usersRoot, "bob", "AppData", "Roaming", "hex", "versions", "3.5.2", "hex.com");
    touch(oldBin);
    touch(newBin);
    const config = configWithCli("");
    expect(resolveHexCli(config, { env: {}, usersRoot })).toEqual({ path: newBin, source: "versioned" });
  });

  it("returns null when no Hex is installed", () => {
    const usersRoot = join(root, "Users");
    mkdirSync(usersRoot, { recursive: true });
    expect(resolveHexCli(configWithCli(""), { env: {}, usersRoot })).toBeNull();
  });
});

describe("path and content helpers", () => {
  it("converts /mnt paths to Windows paths", () => {
    expect(toWindowsPath("/mnt/c/Users/asus/AppData/Local/Temp/seen.wav")).toBe(
      "C:\\Users\\asus\\AppData\\Local\\Temp\\seen.wav",
    );
    expect(toWindowsPath("/tmp/seen.wav")).toBeNull();
    expect(toWindowsPath("/mnt/d")).toBe("D:\\");
  });

  it("maps only the allowlisted audio content types to extensions", () => {
    expect(audioExtensionFor("audio/webm;codecs=opus")).toBe("webm");
    expect(audioExtensionFor("video/webm")).toBe("webm");
    expect(audioExtensionFor("AUDIO/X-WAV")).toBe("wav");
    expect(audioExtensionFor("audio/mp4")).toBe("mp4");
    expect(audioExtensionFor("text/plain")).toBeNull();
    expect(audioExtensionFor(null)).toBeNull();
  });
});

describe("hexStatus", () => {
  it("maps the app version and model from the status reply", async () => {
    const script = writeFakeHex(root);
    const status = await hexStatus(configWithCli(script), { env: {} });
    expect(status).toEqual({
      available: true,
      engine: "hex",
      appVersion: "3.5.2",
      model: {
        id: "parakeet_unified_en",
        name: "Parakeet Unified English",
        language: "en",
        installed: true,
      },
      cliPath: script,
      error: null,
    });
  });

  it("reports a not-installed model as unavailable without inventing an error", async () => {
    const script = writeFakeHex(root, {
      statusReply: hexStatusJson({
        model: { id: "parakeet_unified_en", name: "Parakeet Unified English", language: "en", installed: false },
      }),
    });
    const status = await hexStatus(configWithCli(script), { env: {} });
    expect(status.available).toBe(false);
    expect(status.model?.installed).toBe(false);
    expect(status.error).toBeNull();
  });

  it("maps a missing CLI to hex_not_found", async () => {
    const missing = join(root, "missing-hex");
    const status = await hexStatus(configWithCli(missing), { env: {} });
    expect(status.available).toBe(false);
    expect(status.error).toBe("hex_not_found");
    expect(status.cliPath).toBe(missing);
  });

  it("maps a stopped Hex to hex_unavailable", async () => {
    const script = writeFakeHex(root, { statusReply: null, statusExit: 3 });
    const status = await hexStatus(configWithCli(script), { env: {} });
    expect(status.available).toBe(false);
    expect(status.error).toBe("hex_unavailable");
  });

  it("maps a malformed status reply to hex_unavailable", async () => {
    const script = writeFakeHex(root, { statusReply: "not json at all" });
    const status = await hexStatus(configWithCli(script), { env: {} });
    expect(status.error).toBe("hex_unavailable");
  });

  it("times out a hung status probe", async () => {
    const script = writeFakeHex(root, { statusDelayMs: 300 });
    const started = Date.now();
    const status = await hexStatus(configWithCli(script), { env: {}, statusTimeoutMs: 50 });
    expect(status.error).toBe("hex_unavailable");
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

describe("transcribeFile", () => {
  it("parses the transcript, reports the status model and deletes the audio", async () => {
    const script = writeFakeHex(root);
    const audio = writeAudio();
    const result = await transcribeFile(audio, "wav", configWithCli(script), { env: {} });
    expect(result.text).toBe("hello from seen");
    expect(result.engine).toBe("hex");
    expect(result.model).toBe("Parakeet Unified English");
    expect(Number.isFinite(result.ms)).toBe(true);
    expect(result.ms).toBeGreaterThanOrEqual(0);
    expect(existsSync(audio)).toBe(false);
  });

  it("passes CLI and audio paths with spaces as single arguments", async () => {
    const scriptDir = join(root, "fake hex dir");
    mkdirSync(scriptDir, { recursive: true });
    const script = writeFakeHex(scriptDir, {}, "fake hex");
    const audio = writeAudio("my recording's.wav");
    const result = await transcribeFile(audio, "wav", configWithCli(script), { env: {} });
    expect(result.text).toBe("hello from seen");
    expect(existsSync(audio)).toBe(false);
  });

  it("maps an unsupported file to invalid_audio and still deletes the audio", async () => {
    const script = writeFakeHex(root, {
      transcribeReply: hexErrorJson("unsupported"),
      transcribeExit: 1,
    });
    const audio = writeAudio();
    const error = await voiceError(transcribeFile(audio, "wav", configWithCli(script), { env: {} }));
    expect(error.code).toBe("invalid_audio");
    expect(existsSync(audio)).toBe(false);
  });

  it("maps an empty transcript to empty_audio", async () => {
    const script = writeFakeHex(root, { transcribeReply: hexTranscriptJson("   ") });
    const error = await voiceError(transcribeFile(writeAudio(), "wav", configWithCli(script), { env: {} }));
    expect(error.code).toBe("empty_audio");
  });

  it("maps a hung transcript to transcribe_timeout", async () => {
    const script = writeFakeHex(root, { transcribeDelayMs: 300 });
    const audio = writeAudio();
    const error = await voiceError(
      transcribeFile(audio, "wav", configWithCli(script), { env: {}, transcribeTimeoutMs: 50 }),
    );
    expect(error.code).toBe("transcribe_timeout");
    expect(existsSync(audio)).toBe(false);
  });

  it("maps unreadable output to transcribe_failed", async () => {
    const script = writeFakeHex(root, { transcribeReply: null, transcribeExit: 1 });
    const error = await voiceError(transcribeFile(writeAudio(), "wav", configWithCli(script), { env: {} }));
    expect(error.code).toBe("transcribe_failed");
  });

  it("maps a missing CLI to hex_not_found without leaking the path", async () => {
    const missing = join(root, "missing-hex");
    const audio = writeAudio();
    const error = await voiceError(transcribeFile(audio, "wav", configWithCli(missing), { env: {} }));
    expect(error.code).toBe("hex_not_found");
    expect(error.message).not.toContain(missing);
    expect(existsSync(audio)).toBe(false);
  });

  it("rejects an unknown extension as invalid_audio", async () => {
    const script = writeFakeHex(root);
    const audio = writeAudio();
    const error = await voiceError(transcribeFile(audio, "txt", configWithCli(script), { env: {} }));
    expect(error.code).toBe("invalid_audio");
    expect(existsSync(audio)).toBe(false);
  });

  it("keeps the transcript when Hex status is unavailable", async () => {
    const script = writeFakeHex(root, { statusReply: null, statusExit: 3 });
    const result = await transcribeFile(writeAudio(), "wav", configWithCli(script), { env: {} });
    expect(result.text).toBe("hello from seen");
    expect(result.model).toBeNull();
  });
});

describe("transcribeAudio", () => {
  it("writes a temp recording, transcribes it and leaves no audio behind", async () => {
    const script = writeFakeHex(root);
    const tempDir = join(root, "temp-audio");
    const result = await transcribeAudio(new Uint8Array([1, 2, 3, 4]), "wav", configWithCli(script), {
      env: {},
      tempDir,
    });
    expect(result.text).toBe("hello from seen");
    expect(readdirSync(tempDir)).toEqual([]);
  });

  it("rejects empty audio before spawning Hex", async () => {
    const error = await voiceError(transcribeAudio(new Uint8Array(), "wav", configWithCli("")));
    expect(error.code).toBe("empty_audio");
  });

  it("rejects audio over the 25 MB cap before spawning Hex", async () => {
    const big = new Uint8Array(MAX_AUDIO_BYTES + 1);
    const error = await voiceError(transcribeAudio(big, "wav", configWithCli("")));
    expect(error.code).toBe("audio_too_large");
  });

  it("rejects an unknown extension before writing a file", async () => {
    const script = writeFakeHex(root);
    const error = await voiceError(
      transcribeAudio(new Uint8Array([1]), "txt", configWithCli(script), { env: {} }),
    );
    expect(error.code).toBe("invalid_audio");
  });
});
