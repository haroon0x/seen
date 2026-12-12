import type { Loop, LoopStatus, MemoryFact, Nudge, Todo, WikiType } from "@shared/types";
import type { DB } from "../db/index";
import { asStringArray, clamp, nowSec } from "../core/util";
import { dateKey } from "../core/time";

/**
 * Work-state reads: open loops (promises), todos, nudges and the context
 * bundles an external agent gets. Seen has no synced calendar or mailbox, so
 * every bundle carries a coverage block describing the evidence it really has.
 */

export interface Coverage {
  from: number | null;
  to: number | null;
  frames: number;
  note?: string;
}

const COVERAGE_NOTE =
  "Seen only knows what it captured on this machine; frames are the evidence and this is not a synced inbox or calendar.";

type Bind = string | number;

interface LoopRow {
  loop_id: string;
  title: string;
  detail: string;
  status: LoopStatus;
  due_at: number | null;
  source_frame_id: string | null;
  evidence_ids: string;
  confidence: number;
  created_at: number;
  updated_at: number;
  closed_at: number | null;
}

interface TodoRow {
  todo_id: string;
  title: string;
  status: "open" | "done";
  source_frame_id: string | null;
  created_at: number;
  completed_at: number | null;
}

interface NudgeRow {
  nudge_id: string;
  kind: string;
  text: string;
  created_at: number;
  seen_at: number | null;
  dismissed_at: number | null;
  source_frame_ids: string;
}

interface MemoryFactRow {
  fact_id: number;
  slug: string;
  fact: string;
  as_of: string | null;
  source_frame_id: string | null;
  created_at: number;
  last_confirmed_at: number;
  invalid_at: number | null;
  importance: number;
  page_title: string;
  page_type: string;
}

function limitOf(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return clamp(Math.floor(value), 1, max);
}

function rowToLoop(row: LoopRow): Loop {
  return {
    loopId: String(row.loop_id),
    title: String(row.title ?? ""),
    detail: String(row.detail ?? ""),
    status: row.status,
    dueAt: row.due_at == null ? null : Number(row.due_at),
    sourceFrameId: row.source_frame_id ?? null,
    evidenceIds: asStringArray(row.evidence_ids),
    confidence: Number(row.confidence ?? 0.5),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
    closedAt: row.closed_at == null ? null : Number(row.closed_at),
  };
}

function rowToTodo(row: TodoRow): Todo {
  return {
    todoId: String(row.todo_id),
    title: String(row.title ?? ""),
    status: row.status === "done" ? "done" : "open",
    sourceFrameId: row.source_frame_id ?? null,
    createdAt: Number(row.created_at ?? 0),
    completedAt: row.completed_at == null ? null : Number(row.completed_at),
  };
}

function rowToNudge(row: NudgeRow): Nudge {
  return {
    nudgeId: String(row.nudge_id),
    kind: String(row.kind ?? ""),
    text: String(row.text ?? ""),
    createdAt: Number(row.created_at ?? 0),
    seenAt: row.seen_at == null ? null : Number(row.seen_at),
    dismissedAt: row.dismissed_at == null ? null : Number(row.dismissed_at),
    sourceFrameIds: asStringArray(row.source_frame_ids),
  };
}

function queryLoops(
  db: DB,
  opts: {
    status: LoopStatus | "all";
    q?: string;
    limit?: number;
    order: "open" | "updated" | "closed";
  },
): Loop[] {
  const where: string[] = [];
  const params: Bind[] = [];
  if (opts.status !== "all") {
    where.push("status = ?");
    params.push(opts.status);
  }
  const q = opts.q?.trim().toLowerCase();
  if (q) {
    where.push("(instr(lower(title), ?) > 0 OR instr(lower(detail), ?) > 0)");
    params.push(q, q);
  }
  const order =
    opts.order === "open"
      ? "CASE WHEN due_at IS NULL THEN 1 ELSE 0 END, due_at ASC, updated_at DESC, loop_id ASC"
      : opts.order === "closed"
        ? "closed_at DESC, updated_at DESC, loop_id ASC"
        : "updated_at DESC, loop_id ASC";
  let sql = `SELECT * FROM open_loops${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY ${order}`;
  if (opts.limit !== undefined) {
    sql += " LIMIT ?";
    params.push(opts.limit);
  }
  return (db.query(sql).all(...params) as LoopRow[]).map(rowToLoop);
}

function queryRecentClosures(db: DB, q: string | undefined, limit: number): Loop[] {
  const where = ["status <> 'open'", "closed_at IS NOT NULL"];
  const params: Bind[] = [];
  const needle = q?.trim().toLowerCase();
  if (needle) {
    where.push("(instr(lower(title), ?) > 0 OR instr(lower(detail), ?) > 0)");
    params.push(needle, needle);
  }
  params.push(limit);
  const sql = `SELECT * FROM open_loops WHERE ${where.join(" AND ")} ORDER BY closed_at DESC, updated_at DESC, loop_id ASC LIMIT ?`;
  return (db.query(sql).all(...params) as LoopRow[]).map(rowToLoop);
}

function queryTodos(
  db: DB,
  opts: { includeDone?: boolean; q?: string; limit?: number },
): Todo[] {
  const where: string[] = [];
  const params: Bind[] = [];
  if (!opts.includeDone) where.push("status = 'open'");
  const q = opts.q?.trim().toLowerCase();
  if (q) {
    where.push("instr(lower(title), ?) > 0");
    params.push(q);
  }
  const order = opts.includeDone
    ? "ORDER BY (status = 'open') DESC, created_at DESC, todo_id ASC"
    : "ORDER BY created_at DESC, todo_id ASC";
  let sql = `SELECT * FROM todos${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ${order}`;
  if (opts.limit !== undefined) {
    sql += " LIMIT ?";
    params.push(opts.limit);
  }
  return (db.query(sql).all(...params) as TodoRow[]).map(rowToTodo);
}

function hasColumn(db: DB, table: string, column: string): boolean {
  const rows = db.query(`PRAGMA table_info(${table})`).all() as { name?: string }[];
  return rows.some((row) => row.name === column);
}

/**
 * Evidence envelope for the whole local store. `to` is the latest re-sighting,
 * which can be newer than the newest new frame.
 */
function getCoverage(db: DB): Coverage {
  const row = db
    .query(
      "SELECT COUNT(*) AS n, MIN(captured_at) AS from_ts, MAX(last_seen_at) AS to_ts FROM frames",
    )
    .get() as { n: number; from_ts: number | null; to_ts: number | null } | null;
  return {
    from: row?.from_ts == null ? null : Number(row.from_ts),
    to: row?.to_ts == null ? null : Number(row.to_ts),
    frames: Number(row?.n ?? 0),
    note: COVERAGE_NOTE,
  };
}

export function getLoops(
  db: DB,
  opts: { status?: LoopStatus | "all"; limit?: number } = {},
): Loop[] {
  const status = opts.status ?? "open";
  return queryLoops(db, {
    status,
    limit: limitOf(opts.limit, 50, 200),
    order: status === "open" ? "open" : status === "all" ? "updated" : "closed",
  });
}

export function getPromises(
  db: DB,
  opts: { q?: string; includeClosed?: boolean } = {},
): { promises: Loop[]; waitingOn: Loop[]; coverage: Coverage } {
  const includeClosed = opts.includeClosed === true;
  const promises = queryLoops(db, {
    status: includeClosed ? "all" : "open",
    q: opts.q,
    order: includeClosed ? "updated" : "open",
  });
  const coverage = getCoverage(db);
  let waitingOn: Loop[] = [];
  if (hasColumn(db, "open_loops", "direction")) {
    // Forward-compatible: a direction column would mark promises others made.
    const rows = db
      .query("SELECT loop_id FROM open_loops WHERE direction IN ('waiting_on','incoming')")
      .all() as { loop_id: string }[];
    const ids = new Set(rows.map((row) => row.loop_id));
    waitingOn = promises.filter((loop) => loop.status === "open" && ids.has(loop.loopId));
  } else {
    coverage.note = `${coverage.note} waiting_on stays empty because open_loops has no direction column.`;
  }
  return { promises, waitingOn, coverage };
}

export function getTodos(db: DB, opts: { includeDone?: boolean } = {}): Todo[] {
  return queryTodos(db, { includeDone: opts.includeDone === true });
}

export function closeLoop(
  db: DB,
  id: string,
  status: "done" | "dismissed" | "aged",
  now: number = nowSec(),
): Loop | null {
  db.query(
    "UPDATE open_loops SET status = ?, closed_at = COALESCE(closed_at, ?), updated_at = ? WHERE loop_id = ?",
  ).run(status, now, now, id);
  const row = db.query("SELECT * FROM open_loops WHERE loop_id = ?").get(id) as LoopRow | null;
  return row ? rowToLoop(row) : null;
}

export function getNudgeHistory(
  db: DB,
  opts: { q?: string; since?: number; limit?: number } = {},
): { messages: Nudge[]; coverage: Coverage } {
  const where: string[] = [];
  const params: Bind[] = [];
  const q = opts.q?.trim().toLowerCase();
  if (q) {
    where.push("instr(lower(text), ?) > 0");
    params.push(q);
  }
  if (opts.since !== undefined && Number.isFinite(opts.since)) {
    where.push("created_at >= ?");
    params.push(Math.floor(opts.since));
  }
  params.push(limitOf(opts.limit, 20, 200));
  const sql = `SELECT * FROM nudges${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, nudge_id ASC LIMIT ?`;
  const messages = (db.query(sql).all(...params) as NudgeRow[]).map(rowToNudge);
  return { messages, coverage: getCoverage(db) };
}

/**
 * Bitemporal fact lookup. A fact is known at `knownAt` when it had been created
 * and not yet invalidated at that instant. Without knownAt, only current facts
 * are returned.
 */
export function getMemoryFacts(
  db: DB,
  opts: { q?: string; knownAt?: number } = {},
): { facts: MemoryFact[]; knownAt: number | null; coverage: Coverage } {
  const knownAt =
    opts.knownAt !== undefined && Number.isFinite(opts.knownAt)
      ? Math.floor(opts.knownAt)
      : null;
  const where: string[] = [];
  const params: Bind[] = [];
  if (knownAt === null) {
    where.push("f.invalid_at IS NULL");
  } else {
    where.push("f.created_at <= ? AND (f.invalid_at IS NULL OR f.invalid_at > ?)");
    params.push(knownAt, knownAt);
  }
  const q = opts.q?.trim().toLowerCase();
  if (q) {
    where.push("(instr(lower(f.fact), ?) > 0 OR instr(lower(p.title), ?) > 0)");
    params.push(q, q);
  }
  const rows = db
    .query(
      `SELECT f.fact_id, f.slug, f.fact, f.as_of, f.source_frame_id, f.created_at,
              f.last_confirmed_at, f.invalid_at, f.importance,
              p.title AS page_title, p.type AS page_type
         FROM wiki_facts f
         JOIN wiki_pages p ON p.slug = f.slug
        WHERE ${where.join(" AND ")}
        ORDER BY f.importance DESC, f.last_confirmed_at DESC, f.fact_id ASC
        LIMIT 200`,
    )
    .all(...params) as MemoryFactRow[];
  const facts: MemoryFact[] = rows.map((row) => ({
    factId: Number(row.fact_id),
    slug: String(row.slug),
    fact: String(row.fact ?? ""),
    asOf: row.as_of ?? null,
    sourceFrameId: row.source_frame_id ?? null,
    createdAt: Number(row.created_at ?? 0),
    lastConfirmedAt: Number(row.last_confirmed_at ?? 0),
    invalidAt: row.invalid_at == null ? null : Number(row.invalid_at),
    importance: Number(row.importance ?? 0.5),
    pageTitle: String(row.page_title ?? row.slug),
    pageType: String(row.page_type ?? "topic") as WikiType,
  }));
  return { facts, knownAt, coverage: getCoverage(db) };
}

/**
 * Attention bundle for external agents. Seen has no calendar or mail tables, so
 * `items` and `promises` both read open loops; keeping both keys preserves the
 * Goldfish-compatible response shape.
 */
export function getAttentionContext(
  db: DB,
  opts: { q?: string; limit?: number } = {},
): { items: Loop[]; promises: Loop[]; openTodos: Todo[]; coverage: Coverage } {
  const limit = limitOf(opts.limit, 20, 100);
  const items = queryLoops(db, { status: "open", q: opts.q, limit, order: "open" });
  const promises = queryLoops(db, { status: "open", q: opts.q, limit, order: "open" });
  const openTodos = queryTodos(db, { includeDone: false, q: opts.q, limit });
  return { items, promises, openTodos, coverage: getCoverage(db) };
}

export function getWorkContext(
  db: DB,
  opts: { q?: string; summary?: string } = {},
): {
  today: string;
  clock: number;
  localNow: string;
  openLoops: Loop[];
  todos: Todo[];
  recentClosures: Loop[];
  freshness: { lastFrameAt: number | null; coverage: Coverage };
} {
  // `summary` names a brief preset in Goldfish; Seen has no brief pipeline yet.
  const clock = nowSec();
  const coverage = getCoverage(db);
  const openLoops = queryLoops(db, { status: "open", q: opts.q, limit: 10, order: "open" });
  const todos = queryTodos(db, { includeDone: false, q: opts.q, limit: 10 });
  const recentClosures = queryRecentClosures(db, opts.q, 10);
  return {
    today: dateKey(),
    clock,
    localNow: new Date(clock * 1000).toLocaleString(),
    openLoops,
    todos,
    recentClosures,
    freshness: { lastFrameAt: coverage.to, coverage },
  };
}
