/**
 * Voice API through the real route handler: status shape, raw-body
 * transcription, the disabled gate, the content-type allowlist and the size cap.
 * A fake CLI keeps the suite off the real Hex install.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { errorResponse } from "../src/api/http";
import { handleApi } from "../src/api/routes";
import type { ApiState } from "../src/api/state";
import { createLLM } from "../src/llm";
import { MAX_AUDIO_BYTES } from "../src/voice/hex";
import {
  createTestContext,
  destroyTestContext,
  type TestContext,
} from "./memory-fixtures";
import { hexErrorJson, writeFakeHex } from "./voice-fixtures";

let ctx: TestContext;
let state: ApiState;

beforeEach(() => {
  ctx = createTestContext();
  state = {
    db: ctx.db,
    config: ctx.config,
    token: "test-token",
    port: 7333,
    startedAt: 1_800_000_000,
    home: ctx.home,
    llm: createLLM(ctx.config),
    scheduler: null,
    log: () => {},
    reload: () => {},
  };
});

afterEach(() => {
  destroyTestContext(ctx);
});

interface ApiCall {
  status: number;
  body: any;
}

async function call(method: string, path: string, init: RequestInit = {}): Promise<ApiCall> {
  const request = new Request(`http://localhost${path}`, { method, ...init });
  try {
    const response = await handleApi(request, new URL(request.url), state);
    return { status: response.status, body: await response.json() };
  } catch (error) {
    const response = errorResponse(error);
    return { status: response.status, body: await response.json() };
  }
}

function useHex(cliPath: string): void {
  state.config = {
    ...state.config,
    voice: { ...state.config.voice, hexCliPath: cliPath },
  };
}

/** A short byte payload: the fake CLI only asserts the temp file exists. */
const AUDIO = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00]);

function audio(init: RequestInit = {}, contentType: string | null = "audio/webm"): RequestInit {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string> | undefined) };
  if (contentType) headers["content-type"] = contentType;
  return { ...init, headers };
}

describe("GET /api/voice/status", () => {
  it("returns the mapped Hex status", async () => {
    const script = writeFakeHex(ctx.home);
    useHex(script);
    const result = await call("GET", "/api/voice/status");
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      available: true,
      engine: "hex",
      appVersion: "3.5.2",
      model: { id: "parakeet_unified_en", name: "Parakeet Unified English", language: "en", installed: true },
      cliPath: script,
      error: null,
    });
  });

  it("reports a missing Hex as unavailable instead of failing the request", async () => {
    useHex(join(ctx.home, "missing-hex"));
    const result = await call("GET", "/api/voice/status");
    expect(result.status).toBe(200);
    expect(result.body.available).toBe(false);
    expect(result.body.error).toBe("hex_not_found");
  });

  it("still answers when voice is disabled", async () => {
    const patch = await call("PATCH", "/api/settings", { body: JSON.stringify({ voice: { enabled: false } }), headers: { "content-type": "application/json" } });
    expect(patch.status).toBe(200);
    expect(patch.body.voice.enabled).toBe(false);
    const result = await call("GET", "/api/voice/status");
    expect(result.status).toBe(200);
    expect(result.body.engine).toBe("hex");
  });
});

describe("POST /api/voice/transcribe", () => {
  it("transcribes a raw audio body", async () => {
    const script = writeFakeHex(ctx.home);
    useHex(script);
    const result = await call("POST", "/api/voice/transcribe", audio({ body: AUDIO }, "audio/webm;codecs=opus"));
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      text: "hello from seen",
      engine: "hex",
      model: "Parakeet Unified English",
      ms: expect.any(Number),
    });
  });

  it("rejects everything with 403 when voice is disabled", async () => {
    await call("PATCH", "/api/settings", {
      body: JSON.stringify({ voice: { enabled: false } }),
      headers: { "content-type": "application/json" },
    });
    const bypass = await call("POST", "/api/voice/transcribe", audio({ body: AUDIO }, "text/plain"));
    expect(bypass.status).toBe(403);
    expect(bypass.body.error.code).toBe("voice_disabled");
    const normal = await call("POST", "/api/voice/transcribe", audio({ body: AUDIO }));
    expect(normal.status).toBe(403);
    expect(normal.body.error.code).toBe("voice_disabled");
  });

  it("rejects an unsupported or missing content type", async () => {
    const script = writeFakeHex(ctx.home);
    useHex(script);
    const unsupported = await call("POST", "/api/voice/transcribe", audio({ body: AUDIO }, "text/plain"));
    expect(unsupported.status).toBe(415);
    expect(unsupported.body.error.code).toBe("invalid_audio");

    const missing = await call("POST", "/api/voice/transcribe", { body: AUDIO });
    expect(missing.status).toBe(415);
    expect(missing.body.error.code).toBe("invalid_audio");
  });

  it("rejects a body over the 25 MB cap", async () => {
    const script = writeFakeHex(ctx.home);
    useHex(script);
    const oversized = new Uint8Array(MAX_AUDIO_BYTES + 1);
    const result = await call("POST", "/api/voice/transcribe", audio({ body: oversized }));
    expect(result.status).toBe(413);
    expect(result.body.error.code).toBe("audio_too_large");
  });

  it("rejects an empty body as empty_audio", async () => {
    const script = writeFakeHex(ctx.home);
    useHex(script);
    const result = await call("POST", "/api/voice/transcribe", audio());
    expect(result.status).toBe(400);
    expect(result.body.error.code).toBe("empty_audio");
  });

  it("maps a Hex format rejection to invalid_audio", async () => {
    const script = writeFakeHex(ctx.home, {
      transcribeReply: hexErrorJson("unsupported"),
      transcribeExit: 1,
    });
    useHex(script);
    const result = await call("POST", "/api/voice/transcribe", audio({ body: AUDIO }));
    expect(result.status).toBe(400);
    expect(result.body.error.code).toBe("invalid_audio");
  });

  it("maps a missing CLI to 503 without leaking the filesystem path", async () => {
    const missing = join(ctx.home, "missing-hex");
    useHex(missing);
    const result = await call("POST", "/api/voice/transcribe", audio({ body: AUDIO }));
    expect(result.status).toBe(503);
    expect(result.body.error.code).toBe("hex_not_found");
    expect(result.body.error.message).not.toContain(missing);
  });
});
