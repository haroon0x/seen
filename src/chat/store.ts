/**
 * Chat persistence.
 *
 * Threads and turns live in the same local SQLite database as the captured
 * memory. Prepared statements only; rows are parsed at the boundary and the
 * rest of the module speaks DTOs.
 */

import type { ChatThread, ChatTurn, ChatToolTrace, ChatUsage, ChatRequest } from "@shared/types";
import type { DB } from "../db";
import { jsonParse, newId, nowSec, truncate } from "../core/util";

const DEFAULT_TITLE = "New conversation";
const MAX_TITLE_CHARS = 120;
const TITLE_FROM_MESSAGE_CHARS = 56;
const DEFAULT_THREAD_LIMIT = 50;
const MAX_THREAD_LIMIT = 200;

interface ThreadRow {
  thread_id: string;
  title: string;
  created_at: number;
  updated_at: number;
}

interface TurnRow {
  turn_id: string;
  thread_id: string;
  role: "user" | "assistant" | "system";
  content: string;
  model: string | null;
  tool_calls: string;
  created_at: number;
}

function cleanTitle(value: string, max = MAX_TITLE_CHARS): string {
  const clean = value.replace(/\s+/g, " ").trim();
  if (!clean) return DEFAULT_TITLE;
  return truncate(clean, max);
}

function rowToThread(row: ThreadRow): ChatThread {
  return {
    threadId: String(row.thread_id),
    title: String(row.title || DEFAULT_TITLE),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

function rowToTurn(row: TurnRow): ChatTurn {
  const traces = jsonParse<ChatToolTrace[]>(row.tool_calls, []);
  const turn: ChatTurn = {
    turnId: String(row.turn_id),
    threadId: String(row.thread_id),
    role: row.role,
    content: String(row.content ?? ""),
    model: row.model ?? null,
    createdAt: Number(row.created_at ?? 0),
  };
  if (Array.isArray(traces) && traces.length > 0) turn.toolCalls = traces;
  return turn;
}

/** Title for a thread created from its first message. */
export function titleFromMessage(message: string): string {
  return cleanTitle(message, TITLE_FROM_MESSAGE_CHARS);
}

/** Return the requested thread or create a fresh `thr_` thread. */
export function ensureThread(
  db: DB,
  input: { threadId?: string | null; title?: string } = {},
): ChatThread {
  const requested = typeof input.threadId === "string" ? input.threadId.trim() : "";
  if (requested) {
    const existing = db.query("SELECT * FROM chat_threads WHERE thread_id = ?").get(requested) as
      | ThreadRow
      | null;
    if (existing) return rowToThread(existing);
  }

  const now = nowSec();
  const threadId = newId("thr");
  const title = cleanTitle(input.title ?? DEFAULT_TITLE);
  db.query("INSERT INTO chat_threads(thread_id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run(
    threadId,
    title,
    now,
    now,
  );
  return { threadId, title, createdAt: now, updatedAt: now };
}

/** Newest updated first; archived threads are not listed. */
export function listThreads(db: DB, limit = DEFAULT_THREAD_LIMIT): ChatThread[] {
  const count = Number.isFinite(limit)
    ? Math.max(1, Math.min(MAX_THREAD_LIMIT, Math.floor(limit)))
    : DEFAULT_THREAD_LIMIT;
  const rows = db
    .query(
      "SELECT * FROM chat_threads WHERE archived = 0 ORDER BY updated_at DESC, rowid DESC LIMIT ?",
    )
    .all(count) as ThreadRow[];
  return rows.map(rowToThread);
}

export function getThreadMeta(db: DB, threadId: string): ChatThread | null {
  const row = db.query("SELECT * FROM chat_threads WHERE thread_id = ?").get(threadId) as
    | ThreadRow
    | null;
  return row ? rowToThread(row) : null;
}

/** Thread plus turns in insertion order. */
export function getThread(
  db: DB,
  threadId: string,
): { thread: ChatThread; turns: ChatTurn[] } | null {
  const thread = getThreadMeta(db, threadId);
  if (!thread) return null;
  const rows = db
    .query("SELECT * FROM chat_turns WHERE thread_id = ? ORDER BY created_at ASC, rowid ASC")
    .all(threadId) as TurnRow[];
  return { thread, turns: rows.map(rowToTurn) };
}

export function deleteThread(db: DB, threadId: string): boolean {
  const result = db.query("DELETE FROM chat_threads WHERE thread_id = ?").run(threadId);
  return Number(result.changes) > 0;
}

export function setThreadTitle(db: DB, threadId: string, title: string): void {
  const next = cleanTitle(title);
  db.query("UPDATE chat_threads SET title = ?, updated_at = ? WHERE thread_id = ?").run(
    next,
    nowSec(),
    threadId,
  );
}

/** Bump ordering without changing content. */
export function touchThread(db: DB, threadId: string, at = nowSec()): void {
  db.query(
    "UPDATE chat_threads SET updated_at = MAX(updated_at, ?) WHERE thread_id = ?",
  ).run(Math.floor(at), threadId);
}

export interface InsertTurnInput {
  threadId: string;
  role: ChatTurn["role"];
  content: string;
  model?: string | null;
  toolCalls?: ChatToolTrace[];
  usage?: ChatUsage;
  createdAt?: number;
  /** Caller-supplied id, used by the engine so `start` can name the turn. */
  turnId?: string;
}

/** Append one turn and bump the thread's updated_at. */
export function insertTurn(db: DB, input: InsertTurnInput): ChatTurn {
  const createdAt = Math.floor(input.createdAt ?? nowSec());
  const turnId = input.turnId ?? newId("turn");
  const traces = input.toolCalls ?? [];
  db.query(
    `INSERT INTO chat_turns(turn_id, thread_id, role, content, model, tool_calls, usage, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    turnId,
    input.threadId,
    input.role,
    input.content,
    input.model ?? null,
    JSON.stringify(traces),
    JSON.stringify(input.usage ?? {}),
    createdAt,
  );
  touchThread(db, input.threadId, createdAt);
  const turn: ChatTurn = {
    turnId,
    threadId: input.threadId,
    role: input.role,
    content: input.content,
    model: input.model ?? null,
    createdAt,
  };
  if (traces.length > 0) turn.toolCalls = traces;
  return turn;
}

/** Shape check for API callers, kept next to the store that consumes it. */
export function normalizeChatRequest(input: ChatRequest): ChatRequest {
  return {
    message: typeof input.message === "string" ? input.message.trim() : "",
    threadId: typeof input.threadId === "string" && input.threadId.trim() ? input.threadId.trim() : null,
    focusFrameIds: Array.isArray(input.focusFrameIds)
      ? input.focusFrameIds.filter((id): id is string => typeof id === "string" && id.trim() !== "")
      : undefined,
  };
}
