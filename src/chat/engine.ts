/**
 * Chat engine.
 *
 * One turn: ensure the thread, persist the user message, assemble a fenced
 * evidence packet, stream the model with the read tools, execute tool calls in
 * a bounded loop, persist the assistant turn with usage and traces, then fold
 * the exchange back into memory so later recall can find it.
 *
 * Abort and failure rules: model failures and aborts never throw. The generator
 * yields an `error` event, persists whatever text exists, and leaves the thread
 * consistent.
 */

import type {
  ChatEvent,
  ChatRequest,
  ChatThread,
  ChatToolTrace,
  ChatUsage,
} from "@shared/types";
import type { SeenConfig } from "../config";
import type { DB } from "../db";
import type { LogFn } from "../core/logger";
import type { ChatResult, LLMClient, LLMToolCall } from "../llm/types";
import { addUsage, EMPTY_USAGE } from "../llm/types";
import { newId, nowSec, truncate } from "../core/util";
import {
  ensureThread,
  getThread,
  getThreadMeta,
  insertTurn,
  normalizeChatRequest,
  setThreadTitle,
  titleFromMessage,
} from "./store";
import { buildEvidencePacket, composeMessages, localAnswer } from "./prompt";
import { CHAT_TOOLS, executeChatTool } from "./tools";
import { foldExchange } from "./fold";

export interface ChatDeps {
  db: DB;
  config: SeenConfig;
  llm: LLMClient;
  log?: LogFn;
}

const MAX_TOOL_ROUNDS = 6;
const LOCAL_CHUNK_CHARS = 48;
const MAX_ERROR_CHARS = 300;

function chunks(text: string, size = LOCAL_CHUNK_CHARS): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

function emptyResult(model: string): ChatResult {
  return { text: "", toolCalls: [], usage: { ...EMPTY_USAGE }, model, finishReason: "aborted" };
}

/** Mask token-shaped strings and cap length before anything reaches a log. */
function safeErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const masked = raw
    .replace(/\b(?:sk|rk|pk)-[A-Za-z0-9_-]{8,}/g, "[key]")
    .replace(/(bearer\s+)[A-Za-z0-9._-]{8,}/gi, "$1[key]")
    .replace(/((?:api[_-]?key|token|secret|password)\s*[=:]\s*)\S+/gi, "$1[key]")
    .replace(/\s+/g, " ")
    .trim();
  return truncate(masked || "the model request failed", MAX_ERROR_CHARS);
}

function mergeToolCalls(streamed: LLMToolCall[], final: LLMToolCall[]): LLMToolCall[] {
  const seen = new Set<string>();
  const out: LLMToolCall[] = [];
  for (const call of [...final, ...streamed]) {
    if (!call || !call.name) continue;
    const key = call.id || `${call.name}:${JSON.stringify(call.arguments ?? {})}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(call);
  }
  return out;
}

function recordLlmCall(
  db: DB,
  input: { model: string; usage: ChatUsage; latencyMs: number; ok: boolean; error: string | null },
): void {
  try {
    db.query(
      `INSERT INTO llm_calls(kind, model, input_tokens, output_tokens, cached_tokens, latency_ms, ok, error, created_at)
       VALUES ('chat', ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      input.model,
      input.usage.inputTokens,
      input.usage.outputTokens,
      input.usage.cachedTokens,
      Math.max(0, Math.round(input.latencyMs)),
      input.ok ? 1 : 0,
      input.error,
      nowSec(),
    );
  } catch {
    // Usage bookkeeping must never fail a conversation.
  }
}

function safeFold(
  deps: ChatDeps,
  thread: ChatThread,
  userMessage: string,
  assistantText: string,
  turnIds: string[],
): void {
  try {
    foldExchange(deps.db, deps.config, { thread, userMessage, assistantText, turnIds });
  } catch (error) {
    deps.log?.("warn", "chat fold failed", error instanceof Error ? { message: error.message } : { error: "unknown" });
  }
}

function reloadThread(db: DB, thread: ChatThread): ChatThread {
  return getThreadMeta(db, thread.threadId) ?? { ...thread, updatedAt: nowSec() };
}

/**
 * Run one chat turn. The first event is always `start` (unless the request is
 * invalid or already aborted). Tokens stream as `delta`; tool executions emit a
 * `start` and a `done` or `error` event.
 */
export async function* runChatTurn(
  deps: ChatDeps,
  input: ChatRequest,
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent, void, void> {
  const request = normalizeChatRequest(input);
  if (!request.message) {
    yield { type: "error", message: "message is required" };
    return;
  }
  if (signal?.aborted) return;

  const { db, config, llm } = deps;
  const thread = ensureThread(db, { threadId: request.threadId ?? null });
  const priorTurns = getThread(db, thread.threadId)?.turns ?? [];
  const userTurn = insertTurn(db, {
    threadId: thread.threadId,
    role: "user",
    content: request.message,
  });
  if (priorTurns.length === 0 && thread.title === "New conversation") {
    setThreadTitle(db, thread.threadId, titleFromMessage(request.message));
  }

  const assistantTurnId = newId("turn");
  const modelLabel = llm.configured ? config.llm.chatModel : "local";
  yield { type: "start", threadId: thread.threadId, turnId: assistantTurnId, model: modelLabel };
  if (signal?.aborted) return;

  let packet;
  try {
    packet = buildEvidencePacket(db, config, {
      message: request.message,
      focusFrameIds: request.focusFrameIds,
    });
  } catch (error) {
    deps.log?.("warn", "chat evidence build failed", error instanceof Error ? { message: error.message } : {});
    yield { type: "error", message: "could not read local memory for this turn" };
    return;
  }

  // ------------------------------------------------------------ local answer
  if (!llm.configured) {
    const answer = localAnswer(packet, request.message);
    let answerText = "";
    for (const piece of chunks(answer)) {
      if (signal?.aborted) break;
      answerText += piece;
      yield { type: "delta", text: piece };
    }
    if (!answerText.trim()) return;

    const assistant = insertTurn(db, {
      turnId: assistantTurnId,
      threadId: thread.threadId,
      role: "assistant",
      content: answerText,
      model: "local",
      toolCalls: [],
      usage: EMPTY_USAGE,
    });
    const latest = reloadThread(db, thread);
    if (!signal?.aborted) {
      safeFold(deps, latest, request.message, answerText, [userTurn.turnId, assistant.turnId]);
    }
    yield { type: "done", message: assistant, thread: reloadThread(db, latest) };
    return;
  }

  // --------------------------------------------------------------- model path
  const messages = composeMessages({
    history: priorTurns,
    evidenceText: packet.text,
    message: request.message,
  });
  const traces: ChatToolTrace[] = [];
  let text = "";
  let usage: ChatUsage = { ...EMPTY_USAGE };
  let modelUsed = config.llm.chatModel;
  let aborted = false;
  let terminalError: string | null = null;

  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
    if (signal?.aborted) {
      aborted = true;
      break;
    }

    const startedAt = performance.now();
    const streamedCalls: LLMToolCall[] = [];
    let result: ChatResult | null = null;
    let roundError: string | null = null;
    let roundAborted = false;
    const before = text.length;

    try {
      const iterator = llm.stream(messages, {
        model: config.llm.chatModel,
        temperature: config.llm.temperature,
        maxOutputTokens: config.llm.maxOutputTokens,
        tools: CHAT_TOOLS,
        signal,
        purpose: "chat",
      });
      try {
        while (true) {
          const step = await iterator.next();
          if (step.done) {
            result = step.value;
            break;
          }
          const event = step.value;
          if (event.type === "text") {
            text += event.text;
            yield { type: "delta", text: event.text };
            if (signal?.aborted) {
              roundAborted = true;
              break;
            }
          } else if (event.type === "tool_call") {
            streamedCalls.push(event.call);
          }
        }
      } finally {
        if (roundAborted) {
          try {
            await iterator.return(emptyResult(modelUsed));
          } catch {
            // The provider stream may already be closed.
          }
        }
      }
    } catch (caught) {
      roundError = safeErrorMessage(caught);
    }

    const latencyMs = performance.now() - startedAt;
    const roundUsage = result?.usage ?? { ...EMPTY_USAGE };
    usage = addUsage(usage, roundUsage);
    if (result?.model) modelUsed = result.model;
    recordLlmCall(db, {
      model: modelUsed,
      usage: roundUsage,
      latencyMs,
      ok: roundError === null && !roundAborted,
      error: roundError,
    });

    if (roundError !== null) {
      terminalError = roundError;
      break;
    }
    if (roundAborted || signal?.aborted) {
      aborted = true;
      break;
    }

    const toolCalls = mergeToolCalls(
      streamedCalls,
      result?.toolCalls ?? [],
    );
    if (toolCalls.length === 0) break;

    messages.push({
      role: "assistant",
      content: result?.text ?? text.slice(before),
      toolCalls,
    });

    let stoppedForAbort = false;
    for (const call of toolCalls) {
      if (signal?.aborted) {
        aborted = true;
        stoppedForAbort = true;
        break;
      }
      const args = call.arguments ?? {};
      yield { type: "tool", name: call.name, args, status: "start" };
      const outcome = await executeChatTool({ db, config }, call.name, args);
      traces.push({
        name: call.name,
        args,
        ok: outcome.ok,
        ms: outcome.ms,
        preview: outcome.preview,
      });
      yield {
        type: "tool",
        name: call.name,
        args,
        status: outcome.ok ? "done" : "error",
        preview: outcome.preview,
        ms: outcome.ms,
      };
      messages.push({
        role: "tool",
        toolCallId: call.id,
        name: call.name,
        content: outcome.json,
      });
    }
    if (stoppedForAbort) break;
  }

  if (terminalError !== null) {
    if (text.trim()) {
      insertTurn(db, {
        turnId: assistantTurnId,
        threadId: thread.threadId,
        role: "assistant",
        content: text,
        model: modelUsed,
        toolCalls: traces,
        usage,
      });
      yield { type: "usage", usage };
    }
    yield { type: "error", message: terminalError };
    return;
  }

  if (aborted) {
    if (text.trim()) {
      const assistant = insertTurn(db, {
        turnId: assistantTurnId,
        threadId: thread.threadId,
        role: "assistant",
        content: text,
        model: modelUsed,
        toolCalls: traces,
        usage,
      });
      yield { type: "usage", usage };
      yield { type: "done", message: assistant, thread: reloadThread(db, thread) };
    }
    return;
  }

  if (!text.trim()) {
    yield { type: "error", message: "the model returned no text" };
    return;
  }

  const assistant = insertTurn(db, {
    turnId: assistantTurnId,
    threadId: thread.threadId,
    role: "assistant",
    content: text,
    model: modelUsed,
    toolCalls: traces,
    usage,
  });
  yield { type: "usage", usage };
  const latest = reloadThread(db, thread);
  safeFold(deps, latest, request.message, text, [userTurn.turnId, assistant.turnId]);
  yield { type: "done", message: assistant, thread: reloadThread(db, latest) };
}
