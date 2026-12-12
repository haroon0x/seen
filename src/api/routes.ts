import type { ApiState } from "./state";
import type {
  AnnotateInput,
  AnnotationColor,
  AnnotationKind,
  CaptureFrame,
  ChatEvent,
  ChatRequest,
  IngestResult,
  SeenBoot,
  PublicSettings,
  SearchResponse,
  SettingsPatch,
  FrameAnnotation,
  FrameDetail,
} from "@shared/types";
import {
  errorResponse,
  HttpError,
  intParam,
  jsonResponse,
  parseDateParam,
  queryParam,
  readJsonBody,
  sseFrame,
  sseHeaders,
} from "./http";
import { buildTimeline, buildToday } from "./today";
import { ingestFrames } from "../memory/ingest";
import { searchChronicleHits, searchMemory } from "../memory/search";
import { getRecentActivity, getWorkingMemory } from "../memory/activity";
import { getFrame, getFrames, readSession } from "../memory/frames";
import {
  getCaptureStatus,
  getStats,
} from "../memory/stats";
import { getScorecard } from "../memory/scorecard";
import { getTimeReport, listTimeRules } from "../memory/time";
import {
  closeLoop,
  getAttentionContext,
  getLoops,
  getMemoryFacts,
  getNudgeHistory,
  getPromises,
  getTodos,
  getWorkContext,
} from "../memory/work";
import { generateChronicle, getChronicle } from "../derive/chronicle";
import { buildWiki, getWikiPage, listWiki, searchWiki } from "../derive/wiki";
import { ensureThread, deleteThread, getThread, listThreads } from "../chat/store";
import { runChatTurn } from "../chat/engine";
import { mcpSnippets } from "../mcp/install";
import {
  audioExtensionFor,
  hexStatus,
  MAX_AUDIO_BYTES,
  transcribeAudio,
  VoiceError,
  type VoiceErrorCode,
} from "../voice/hex";
import { isLlmConfigured, patchConfig, publicSettings } from "../config";
import { dateKey } from "../core/time";
import { clamp, newId, nowSec } from "../core/util";
import {
  deleteFrameAnnotation,
  getMeta,
  getFrameAnnotations,
  getFrameElements,
  insertFrameAnnotation,
  rowToFrame,
  setMeta,
} from "../db";
import { readIdentity, dbPath, homeDir } from "../config";
import { join, resolve } from "node:path";

export async function handleApi(req: Request, url: URL, state: ApiState): Promise<Response> {
  const { pathname } = url;
  const method = req.method.toUpperCase();

  if (method === "OPTIONS") return new Response(null, { status: 204 });
  if (pathname === "/api/health" && method === "GET") return health(state);

  if (pathname === "/api/bootstrap" && method === "GET") {
    return jsonResponse(boot(state));
  }

  if (pathname === "/api/ingest" && method === "POST") {
    const body = await readJsonBody<CaptureFrame | { frames: CaptureFrame[] }>(req);
    const frames = Array.isArray((body as { frames?: CaptureFrame[] }).frames)
      ? (body as { frames: CaptureFrame[] }).frames
      : [body as CaptureFrame];
    if (!frames.length) throw new HttpError(400, "bad_request", "No frames in request");
    if (frames.length > 50) throw new HttpError(413, "too_many_frames", "At most 50 frames per request");
    const results = ingestFrames(state.db, state.config, frames.slice(0, 50));
    return jsonResponse(results);
  }

  if (pathname === "/api/capture/status" && method === "GET") {
    return jsonResponse(getCaptureStatus(state.db, state.config));
  }
  if (pathname === "/api/capture/pause" && method === "POST") {
    setMeta(state.db, "capture_paused", "1");
    return jsonResponse(getCaptureStatus(state.db, state.config));
  }
  if (pathname === "/api/capture/resume" && method === "POST") {
    setMeta(state.db, "capture_paused", "0");
    return jsonResponse(getCaptureStatus(state.db, state.config));
  }

  // ------------------------------------------------------------ voice dictation
  // Local Hex transcription. The status probe stays available when voice is
  // disabled so the UI can show setup state; only transcription is gated.
  if (pathname === "/api/voice/status" && method === "GET") {
    return jsonResponse(await hexStatus(state.config));
  }

  if (pathname === "/api/voice/transcribe" && method === "POST") {
    if (!state.config.voice.enabled) {
      throw new HttpError(403, "voice_disabled", "Voice dictation is disabled");
    }
    const ext = audioExtensionFor(req.headers.get("content-type"));
    if (!ext) {
      throw new HttpError(415, "invalid_audio", "Content-Type must be a supported audio type");
    }
    const declaredLength = Number(req.headers.get("content-length") ?? 0);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_AUDIO_BYTES) {
      throw new HttpError(413, "audio_too_large", `Audio uploads are limited to ${MAX_AUDIO_BYTES} bytes`);
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await req.arrayBuffer());
    } catch {
      throw new HttpError(400, "invalid_audio", "Could not read the audio body");
    }
    try {
      return jsonResponse(await transcribeAudio(bytes, ext, state.config));
    } catch (error) {
      throwVoiceHttpError(error);
    }
  }

  if (pathname === "/api/today" && method === "GET") {
    const day = parseDateParam(queryParam(url, "date"));
    const now = day ? Math.floor(day.getTime() / 1000 + 12 * 3600) : nowSec();
    return jsonResponse(buildToday(state.db, state.config, now));
  }

  if (pathname === "/api/timeline" && method === "GET") {
    const day = parseDateParam(queryParam(url, "date")) ?? new Date();
    return jsonResponse(buildTimeline(state.db, day));
  }

  if (pathname === "/api/search" && method === "GET") {
    const started = performance.now();
    const query = queryParam(url, "q") ?? "";
    const limit = intParam(url, "limit", 20, 1, 50);
    const sort = queryParam(url, "sort") === "recent" ? "recent" : "relevance";
    const hits = searchMemory(state.db, {
      query,
      limit,
      sort,
      app: queryParam(url, "app"),
      domain: queryParam(url, "domain"),
      from: intParam(url, "from", 0, 0) || null,
      to: intParam(url, "to", 0, 0) || null,
    });
    const wiki = query ? searchWiki(state.db, query, 6) : [];
    const chronicles = query ? searchChronicleHits(state.db, query, 3).map((h) => h.frameId) : [];
    const chronicleRows = chronicles.length
      ? state.db
          .query(`SELECT * FROM chronicle WHERE chronicle_id IN (${chronicles.map(() => "?").join(",")})`)
          .all(...chronicles) as Record<string, unknown>[]
      : [];
    const response: SearchResponse = {
      query,
      hits,
      wiki,
      chronicles: chronicleRows.map((row) => {
        const ids = JSON.parse(String(row.frame_ids ?? "[]")) as string[];
        const children = JSON.parse(String(row.child_ids ?? "[]")) as string[];
        return {
          chronicleId: String(row.chronicle_id),
          level: String(row.level) as SearchResponse["chronicles"][number]["level"],
          periodKey: String(row.period_key),
          summaryText: String(row.summary_text ?? ""),
          childIds: children,
          frameIds: ids,
          frameCount: ids.length,
          tokenCount: Number(row.token_count ?? 0),
          generatedAt: Number(row.generated_at ?? 0),
          modelUsed: (row.model_used as string | null) ?? null,
          isDirty: Number(row.is_dirty ?? 0) === 1,
        };
      }),
      tookMs: Math.round(performance.now() - started),
    };
    return jsonResponse(response);
  }

  if (pathname === "/api/snapshots" && method === "GET") {
    const ids = (queryParam(url, "ids") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    return jsonResponse(getFrames(state.db, ids.slice(0, 100)));
  }

  const frameMatch = /^\/api\/snapshots\/([^/]+)$/.exec(pathname);
  if (frameMatch && method === "GET") {
    const frame = getFrame(state.db, decodeURIComponent(frameMatch[1]!));
    if (!frame) throw new HttpError(404, "not_found", "Frame not found");
    const before = (
      state.db
        .query("SELECT * FROM frames WHERE captured_at < ? ORDER BY captured_at DESC LIMIT 3")
        .all(frame.capturedAt) as Record<string, unknown>[]
    ).map(rowToFrame);
    const after = (
      state.db
        .query("SELECT * FROM frames WHERE captured_at > ? ORDER BY captured_at ASC LIMIT 3")
        .all(frame.capturedAt) as Record<string, unknown>[]
    ).map(rowToFrame);
    const detail: FrameDetail = {
      frame,
      elements: getFrameElements(state.db, frame.frameId),
      annotations: getFrameAnnotations(state.db, frame.frameId),
      before,
      after,
    };
    return jsonResponse(detail);
  }

  // Annotations drawn on the reconstructed canvas. Coordinates are normalized
  // 0..1 against the element union box, never raw pixels, so a stored shape
  // survives a different window size.
  const frameAnnotationsMatch = /^\/api\/snapshots\/([^/]+)\/annotations$/.exec(pathname);
  if (frameAnnotationsMatch && method === "POST") {
    const frameId = decodeURIComponent(frameAnnotationsMatch[1]!);
    if (!getFrame(state.db, frameId)) throw new HttpError(404, "not_found", "Frame not found");
    const body = await readJsonBody<unknown>(req);
    const input = parseAnnotateInput(body);
    const annotation: FrameAnnotation = {
      annotationId: newId("ann"),
      frameId,
      ...input,
      createdAt: nowSec(),
    };
    insertFrameAnnotation(state.db, annotation);
    return jsonResponse(annotation);
  }

  const annotationMatch = /^\/api\/annotations\/([^/]+)$/.exec(pathname);
  if (annotationMatch && method === "DELETE") {
    const annotationId = decodeURIComponent(annotationMatch[1]!);
    if (!deleteFrameAnnotation(state.db, annotationId)) {
      throw new HttpError(404, "not_found", "Annotation not found");
    }
    return jsonResponse({ deleted: true });
  }

  if (pathname === "/api/recent" && method === "GET") {
    return jsonResponse(getRecentActivity(state.db, {
      minutes: intParam(url, "minutes", 30, 1, 360),
      limit: intParam(url, "limit", 12, 1, 20),
    }));
  }

  if (pathname === "/api/working-memory" && method === "GET") {
    return jsonResponse(getWorkingMemory(state.db, { limit: intParam(url, "limit", 40, 1, 200) }));
  }

  if (pathname === "/api/hour" && method === "GET") {
    const hour = queryParam(url, "hour");
    if (!hour || !/^\d{4}-\d{2}-\d{2}T\d{2}$/.test(hour)) {
      throw new HttpError(400, "bad_request", "hour must look like YYYY-MM-DDTHH");
    }
    const startDate = new Date(`${hour}:00:00`);
    const endDate = new Date(startDate);
    endDate.setHours(endDate.getHours() + 1);
    const rows = state.db
      .query("SELECT * FROM frames WHERE captured_at >= ? AND captured_at < ? ORDER BY captured_at ASC LIMIT 100")
      .all(Math.floor(startDate.getTime() / 1000), Math.floor(endDate.getTime() / 1000)) as Record<string, unknown>[];
    return jsonResponse({
      hour,
      chronicle: getChronicle(state.db, "hour", hour),
      frames: rows.map(rowToFrame),
    });
  }

  if (pathname === "/api/session" && method === "GET") {
    return jsonResponse(readSession(state.db, {
      app: queryParam(url, "app") ?? "",
      from: intParam(url, "from", 0, 0),
      to: intParam(url, "to", Number.MAX_SAFE_INTEGER, 0, Number.MAX_SAFE_INTEGER),
      limit: intParam(url, "limit", 10, 1, 20),
    }));
  }

  if (pathname === "/api/chronicle" && method === "GET") {
    const level = queryParam(url, "level");
    const period = queryParam(url, "period");
    if (!level || !period) throw new HttpError(400, "bad_request", "level and period are required");
    const chronicle = getChronicle(state.db, level as never, period);
    if (!chronicle) throw new HttpError(404, "not_found", "No chronicle for that period");
    return jsonResponse(chronicle);
  }

  if (pathname === "/api/chronicle/generate" && method === "POST") {
    const body = await readJsonBody<{ level?: string; period?: string; force?: boolean }>(req);
    if (!body.level || !body.period) throw new HttpError(400, "bad_request", "level and period are required");
    const chronicle = await generateChronicle(
      state.db,
      state.config,
      state.llm,
      body.level as never,
      body.period,
      { force: Boolean(body.force) },
    );
    return jsonResponse(chronicle);
  }

  if (pathname === "/api/wiki" && method === "GET") {
    const q = queryParam(url, "q");
    if (q) return jsonResponse(searchWiki(state.db, q, intParam(url, "limit", 20, 1, 100)));
    return jsonResponse(listWiki(state.db, {
      type: queryParam(url, "type") ?? undefined,
      limit: intParam(url, "limit", 50, 1, 300),
    }));
  }

  if (pathname === "/api/wiki/search" && method === "GET") {
    return jsonResponse(searchWiki(state.db, queryParam(url, "q") ?? "", intParam(url, "limit", 10, 1, 50)));
  }

  if (pathname === "/api/wiki/page" && method === "GET") {
    const slug = queryParam(url, "slug");
    if (!slug) throw new HttpError(400, "bad_request", "slug is required");
    const page = getWikiPage(state.db, slug);
    if (!page) throw new HttpError(404, "not_found", "Wiki page not found");
    return jsonResponse(page);
  }

  if (pathname === "/api/wiki/build" && method === "POST") {
    const body = await readJsonBody<{ since?: number; hours?: number; limit?: number; force?: boolean }>(req);
    const result = await buildWiki(state.db, state.config, state.llm, body);
    return jsonResponse(result);
  }

  if (pathname === "/api/loops" && method === "GET") {
    return jsonResponse(getLoops(state.db, {
      status: (queryParam(url, "status") as never) ?? undefined,
      limit: intParam(url, "limit", 50, 1, 200),
    }));
  }
  const loopClose = /^\/api\/loops\/([^/]+)\/close$/.exec(pathname);
  if (loopClose && method === "POST") {
    const body = await readJsonBody<{ status?: "done" | "dismissed" | "aged" }>(req);
    const loop = closeLoop(state.db, decodeURIComponent(loopClose[1]!), body.status ?? "done");
    if (!loop) throw new HttpError(404, "not_found", "Loop not found");
    return jsonResponse(loop);
  }

  if (pathname === "/api/promises" && method === "GET") {
    return jsonResponse(getPromises(state.db, {
      q: queryParam(url, "q") ?? undefined,
      includeClosed: queryParam(url, "includeClosed") === "true",
    }));
  }

  if (pathname === "/api/facts" && method === "GET") {
    return jsonResponse(getMemoryFacts(state.db, {
      q: queryParam(url, "q") ?? undefined,
      knownAt: intParam(url, "knownAt", 0, 0) || undefined,
    }));
  }

  if (pathname === "/api/attention" && method === "GET") {
    return jsonResponse(getAttentionContext(state.db, {
      q: queryParam(url, "q") ?? undefined,
      limit: intParam(url, "limit", 20, 1, 100),
    }));
  }

  if (pathname === "/api/nudges" && method === "GET") {
    return jsonResponse(getNudgeHistory(state.db, {
      q: queryParam(url, "q") ?? undefined,
      since: intParam(url, "since", 0, 0) || undefined,
      limit: intParam(url, "limit", 10, 1, 100),
    }));
  }

  if (pathname === "/api/work/context" && method === "GET") {
    return jsonResponse(getWorkContext(state.db, {
      q: queryParam(url, "q") ?? undefined,
      summary: queryParam(url, "summary") ?? undefined,
    }));
  }

  if (pathname === "/api/time/report" && method === "GET") {
    return jsonResponse(getTimeReport(state.db, {
      period: queryParam(url, "period") ?? undefined,
      from: queryParam(url, "from") ?? undefined,
      to: queryParam(url, "to") ?? undefined,
    }));
  }

  if (pathname === "/api/time/rules" && method === "GET") {
    return jsonResponse({ rules: listTimeRules(state.db) });
  }

  if (pathname === "/api/stats" && method === "GET") {
    return jsonResponse(getStats(state.db, state.config));
  }

  if (pathname === "/api/scorecard" && method === "GET") {
    return jsonResponse(getScorecard(state.db, state.config));
  }

  if (pathname === "/api/settings" && method === "GET") {
    return jsonResponse(publicSettings(state.config));
  }

  if (pathname === "/api/settings" && method === "PATCH") {
    const patch = await readJsonBody<SettingsPatch>(req);
    let next;
    try {
      next = patchConfig(patch);
    } catch (error) {
      throw new HttpError(400, "invalid_settings", error instanceof Error ? error.message : "Invalid settings");
    }
    if (next.timezone) process.env.TZ = next.timezone;
    state.config = next;
    state.reload();
    return jsonResponse(publicSettings(state.config));
  }

  if (pathname === "/api/settings/test-llm" && method === "POST") {
    if (!isLlmConfigured(state.config)) {
      throw new HttpError(400, "llm_not_configured", "Add a model provider first");
    }
    const started = performance.now();
    try {
      const result = await state.llm.chat(
        [{ role: "user", content: "Reply with the single word: ok" }],
        {
          maxOutputTokens: 24,
          temperature: 0,
          reasoningEffort: state.config.llm.provider === "opencode-go" ? "none" : undefined,
        },
      );
      return jsonResponse({
        ok: true,
        model: result.model,
        ms: Math.round(performance.now() - started),
        preview: result.text.slice(0, 80),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return jsonResponse({ ok: false, error: message, ms: Math.round(performance.now() - started) });
    }
  }

  if (pathname === "/api/threads" && method === "GET") {
    return jsonResponse(listThreads(state.db, intParam(url, "limit", 50, 1, 200)));
  }
  if (pathname === "/api/threads" && method === "POST") {
    const body = await readJsonBody<{ title?: string }>(req);
    return jsonResponse(ensureThread(state.db, { title: body.title }));
  }
  const threadMatch = /^\/api\/threads\/([^/]+)$/.exec(pathname);
  if (threadMatch && method === "GET") {
    const thread = getThread(state.db, decodeURIComponent(threadMatch[1]!));
    if (!thread) throw new HttpError(404, "not_found", "Thread not found");
    return jsonResponse(thread);
  }
  if (threadMatch && method === "DELETE") {
    return jsonResponse({ deleted: deleteThread(state.db, decodeURIComponent(threadMatch[1]!)) });
  }

  if (pathname === "/api/chat" && method === "POST") {
    const body = await readJsonBody<ChatRequest>(req);
    if (!body.message?.trim()) throw new HttpError(400, "bad_request", "message is required");
    let done: Extract<ChatEvent, { type: "done" }> | null = null;
    for await (const event of runChatTurn({ db: state.db, config: state.config, llm: state.llm, log: state.log }, body, req.signal)) {
      if (event.type === "done") done = event;
      if (event.type === "error") throw new HttpError(502, "chat_failed", event.message);
    }
    if (!done) throw new HttpError(502, "chat_failed", "The model produced no response");
    return jsonResponse(done);
  }

  if (pathname === "/api/chat/stream" && method === "POST") {
    const body = await readJsonBody<ChatRequest>(req);
    if (!body.message?.trim()) throw new HttpError(400, "bad_request", "message is required");
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          for await (const event of runChatTurn(
            { db: state.db, config: state.config, llm: state.llm, log: state.log },
            body,
            req.signal,
          )) {
            controller.enqueue(encoder.encode(sseFrame(event)));
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          controller.enqueue(encoder.encode(sseFrame({ type: "error", message })));
        } finally {
          controller.close();
        }
      },
      cancel() {
        // req.signal aborts the generator
      },
    });
    return new Response(stream, { status: 200, headers: sseHeaders() });
  }

  if (pathname === "/api/mcp/snippets" && method === "GET") {
    const client = (queryParam(url, "client") ?? "claude-code") as never;
    const snippets = mcpSnippets({ command: process.env.SEEN_BUN || process.env.KOI_BUN || "bun", cwd: resolve(import.meta.dir, "../..") });
    const list = client ? snippets.filter((s) => s.client === client) : snippets;
    return jsonResponse(list.length ? list : snippets);
  }

  if (pathname === "/api/identity" && method === "GET") {
    return jsonResponse({ identity: readIdentity() });
  }
  if (pathname === "/api/identity" && method === "PUT") {
    const body = await readJsonBody<{ identity?: string }>(req);
    const { writeIdentity } = await import("../config");
    writeIdentity(body.identity ?? "");
    return jsonResponse({ identity: readIdentity() });
  }

  if (pathname === "/api/export" && method === "GET") {
    const format = queryParam(url, "format") ?? "jsonl";
    if (format !== "jsonl") throw new HttpError(400, "bad_request", "Only format=jsonl is supported");
    const encoder = new TextEncoder();
    const rows = state.db
      .query("SELECT * FROM frames ORDER BY captured_at ASC")
      .iterate() as Iterable<Record<string, unknown>>;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const row of rows) {
          controller.enqueue(encoder.encode(`${JSON.stringify(row)}\n`));
        }
        controller.close();
      },
    });
    return new Response(stream, {
      headers: {
        "content-type": "application/x-ndjson; charset=utf-8",
        "content-disposition": `attachment; filename="seen-frames-${dateKey()}.jsonl"`,
        "cache-control": "no-store",
      },
    });
  }

  if (pathname === "/api/wipe" && method === "POST") {
    const body = await readJsonBody<{ confirm?: string }>(req);
    if (body.confirm !== "DELETE") throw new HttpError(400, "confirmation_required", "Send {confirm:'DELETE'}");
    wipe(state);
    return jsonResponse({ ok: true });
  }

  if (pathname === "/api/doctor" && method === "GET") {
    return jsonResponse(doctor(state));
  }

  throw new HttpError(404, "not_found", `No route for ${method} ${pathname}`);
}

type ParsedAnnotation = Omit<AnnotateInput, "text" | "color"> & {
  text: string | null;
  color: AnnotationColor;
};

const ANNOTATION_KINDS: ReadonlySet<string> = new Set(["box", "arrow", "note"]);
const ANNOTATION_COLORS: ReadonlySet<string> = new Set(["accent", "gold", "sage"]);
const MAX_ANNOTATION_TEXT_CHARS = 500;

function invalidAnnotation(message: string, details?: unknown): HttpError {
  return new HttpError(400, "invalid_annotation", message, details);
}

function annotationKindOf(value: unknown): AnnotationKind {
  if (typeof value === "string" && ANNOTATION_KINDS.has(value)) return value as AnnotationKind;
  throw invalidAnnotation("kind must be one of box, arrow, note", { field: "kind" });
}

/** Coordinates are normalized against the canvas union box; clamp to that box. */
function unitCoord(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw invalidAnnotation(`${field} must be a finite number`, { field });
  }
  return clamp(value, 0, 1);
}

function annotationColorOf(value: unknown): AnnotationColor {
  if (value == null) return "accent";
  if (typeof value === "string" && ANNOTATION_COLORS.has(value)) return value as AnnotationColor;
  throw invalidAnnotation("color must be one of accent, gold, sage", { field: "color" });
}

function annotationTextOf(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== "string") throw invalidAnnotation("text must be a string", { field: "text" });
  const text = value.trim();
  if (!text) return null;
  return text.length > MAX_ANNOTATION_TEXT_CHARS ? text.slice(0, MAX_ANNOTATION_TEXT_CHARS) : text;
}

function parseAnnotateInput(body: unknown): ParsedAnnotation {
  if (body == null || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "invalid_annotation", "Body must be a JSON object");
  }
  const input = body as Record<string, unknown>;
  return {
    kind: annotationKindOf(input.kind),
    x1: unitCoord(input.x1, "x1"),
    y1: unitCoord(input.y1, "y1"),
    x2: unitCoord(input.x2, "x2"),
    y2: unitCoord(input.y2, "y2"),
    text: annotationTextOf(input.text),
    color: annotationColorOf(input.color),
  };
}

const VOICE_HTTP_STATUS: Record<VoiceErrorCode, number> = {
  hex_not_found: 503,
  hex_unavailable: 503,
  transcribe_failed: 502,
  transcribe_timeout: 504,
  empty_audio: 400,
  audio_too_large: 413,
  invalid_audio: 400,
};

/** Map the engine's safe codes onto the shared error body; never leak a path. */
function throwVoiceHttpError(error: unknown): never {
  if (error instanceof VoiceError) {
    throw new HttpError(VOICE_HTTP_STATUS[error.code], error.code, error.message);
  }
  throw error;
}

function health(state: ApiState): Response {
  const counts = state.db
    .query(
      `SELECT
        (SELECT COUNT(*) FROM frames) AS frames,
        (SELECT COUNT(*) FROM wiki_pages) AS wiki,
        (SELECT COUNT(*) FROM chronicle) AS chronicles`,
    )
    .get() as { frames: number; wiki: number; chronicles: number };
  return jsonResponse({
    ok: true,
    version: publicSettings(state.config).version,
    uptimeSec: Math.floor(Date.now() / 1000 - state.startedAt),
    capture: {
      paused: getMeta(state.db, "capture_paused") === "1",
      lastFrameAt: (state.db.query("SELECT MAX(last_seen_at) AS t FROM frames WHERE app <> 'Seen'").get() as { t: number | null }).t,
    },
    memory: { frames: counts.frames, wikiPages: counts.wiki, chronicles: counts.chronicles },
    llm: {
      provider: state.config.llm.provider,
      configured: isLlmConfigured(state.config),
      chatModel: state.config.llm.chatModel,
      backgroundModel: state.config.llm.backgroundModel,
    },
    dbPath: dbPath(),
  });
}

function boot(state: ApiState): SeenBoot {
  return {
    token: state.token,
    version: publicSettings(state.config).version,
    port: state.port,
    name: state.config.name,
    timezone: publicSettings(state.config).timezone,
    timezoneConfigured: Boolean(state.config.timezone),
    llmConfigured: isLlmConfigured(state.config),
  };
}

function wipe(state: ApiState): void {
  const tables = [
    "activity_events",
    "working_memory",
    "frame_elements",
    "frame_annotations",
    "frames",
    "chronicle",
    "wiki_facts",
    "wiki_relations",
    "wiki_embeddings",
    "wiki_pages",
    "open_loops",
    "todos",
    "nudges",
    "time_ledger",
    "chat_turns",
    "chat_threads",
    "llm_calls",
    "mcp_calls",
    "events",
    "capture_agents",
    "boilerplate_frags",
    "boilerplate_meta",
  ];
  const tx = state.db.transaction(() => {
    for (const table of tables) state.db.query(`DELETE FROM ${table}`).run();
    state.db.query("DELETE FROM meta WHERE key NOT IN ('schema_version','created_at','capture_paused')").run();
  });
  tx();
  state.db.exec("VACUUM");
  state.log("warn", "memory wiped by user request");
}

function doctor(state: ApiState): Record<string, unknown> {
  return {
    home: state.home,
    db: dbPath(),
    config: join(state.home, "config.json"),
    tokenSet: Boolean(state.token),
    webBuilt: true,
    capture: getCaptureStatus(state.db, state.config),
    llm: {
      provider: state.config.llm.provider,
      configured: isLlmConfigured(state.config),
    },
    counts: {
      frames: (state.db.query("SELECT COUNT(*) AS n FROM frames").get() as { n: number }).n,
      wiki: (state.db.query("SELECT COUNT(*) AS n FROM wiki_pages").get() as { n: number }).n,
      chronicles: (state.db.query("SELECT COUNT(*) AS n FROM chronicle").get() as { n: number }).n,
    },
  };
}
