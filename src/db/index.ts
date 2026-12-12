import { Database } from "bun:sqlite";
import { dirname } from "node:path";
import { mkdirSync } from "node:fs";
import type {
  AnnotationColor,
  AnnotationKind,
  CaptureElement,
  Chronicle,
  ChronicleLevel,
  Frame,
  FrameAnnotation,
  FrameElement,
  Trust,
  WikiFact,
  WikiPage,
  WikiPageStub,
  WikiType,
} from "@shared/types";
import { asStringArray, jsonParse, nowSec } from "../core/util";
import { dbPath } from "../config";
import { DEFAULT_TIME_RULES, SCHEMA_SQL, SCHEMA_VERSION } from "./schema";

export type DB = Database;

export function openDb(file = dbPath(), opts: { readonly?: boolean } = {}): DB {
  if (!opts.readonly) mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const db = new Database(file, { create: !opts.readonly, readonly: opts.readonly ?? false });
  if (!opts.readonly) initSchema(db);
  return db;
}

export function initSchema(db: DB): void {
  db.exec(SCHEMA_SQL);
  db.query("INSERT OR IGNORE INTO meta(key, value) VALUES ('schema_version', ?)").run(String(SCHEMA_VERSION));
  db.query("INSERT OR IGNORE INTO meta(key, value) VALUES ('created_at', ?)").run(String(nowSec()));
  db.query("INSERT OR IGNORE INTO meta(key, value) VALUES ('capture_paused', '0')").run();

  // Older installs predate the hourly event ledger. Seed one event per existing
  // screen frame at its first-seen hour; ingest adds live events from here.
  db.query(
    `INSERT OR IGNORE INTO activity_events(hour_ts, frame_id, first_seen_at, last_seen_at, seconds, sightings)
     SELECT CAST(captured_at / 3600 AS INTEGER) * 3600, frame_id, captured_at, last_seen_at,
            duration_s, MAX(1, sighting_count)
     FROM frames
     WHERE app <> 'Seen'`,
  ).run();
  const rules = db.query("SELECT COUNT(*) AS n FROM time_rules").get() as { n: number };
  if (rules.n === 0) {
    const insert = db.query(
      "INSERT INTO time_rules(rule_id, name, match_app, match_domain, match_title, project, source, enabled, created_at) VALUES (?,?,?,?,?,?, 'user', 1, ?)",
    );
    for (const [i, rule] of DEFAULT_TIME_RULES.entries()) {
      insert.run(`rule_default_${i}`, rule.name, rule.matchApp ?? null, rule.matchDomain ?? null, null, rule.project, nowSec());
    }
  }
}

export function closeDb(db: DB): void {
  try {
    db.close();
  } catch {
    // ignore
  }
}

export function getMeta(db: DB, key: string): string | null {
  const row = db.query("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | null;
  return row?.value ?? null;
}

export function setMeta(db: DB, key: string, value: string): void {
  db.query("INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}

export function isCapturePaused(db: DB): boolean {
  return getMeta(db, "capture_paused") === "1";
}

export function setCapturePaused(db: DB, paused: boolean): void {
  setMeta(db, "capture_paused", paused ? "1" : "0");
}

export function recordEvent(db: DB, kind: string, data: unknown = {}): void {
  try {
    db.query("INSERT INTO events(ts, kind, data) VALUES (?, ?, ?)").run(nowSec(), kind, JSON.stringify(data));
  } catch {
    // events must never break the request path
  }
}

export function bumpUsage(db: DB, key: string, by = 1): void {
  db.query(
    "INSERT INTO usage_counters(key, count, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET count = count + excluded.count, updated_at = excluded.updated_at",
  ).run(key, by, nowSec());
}

export function getUsage(db: DB, key: string): number {
  const row = db.query("SELECT count FROM usage_counters WHERE key = ?").get(key) as { count: number } | null;
  return row?.count ?? 0;
}

export function rowToFrame(row: Record<string, unknown>): Frame {
  return {
    frameId: String(row.frame_id),
    content: String(row.content ?? ""),
    body: String(row.body ?? ""),
    app: String(row.app ?? ""),
    windowTitle: String(row.window_title ?? ""),
    url: (row.url as string | null) ?? null,
    domain: (row.domain as string | null) ?? null,
    capturedAt: Number(row.captured_at ?? 0),
    lastSeenAt: Number(row.last_seen_at ?? 0),
    durationS: Number(row.duration_s ?? 0),
    sightingCount: Number(row.sighting_count ?? 0),
    focusedName: (row.focused_name as string | null) ?? null,
    focusedRole: (row.focused_role as string | null) ?? null,
    focusedPath: asStringArray(row.focused_path),
    surface: String(row.surface ?? ""),
    trust: (row.trust as Trust) ?? "untrusted",
    sensitive: Number(row.sensitive ?? 0) === 1,
  };
}

export function rowToFrameElement(row: Record<string, unknown>): FrameElement {
  return {
    frameId: String(row.frame_id ?? ""),
    index: Number(row.element_index ?? 0),
    role: String(row.role ?? ""),
    name: String(row.name ?? ""),
    value: String(row.value ?? ""),
    x: Number(row.x ?? 0),
    y: Number(row.y ?? 0),
    width: Number(row.width ?? 0),
    height: Number(row.height ?? 0),
    depth: Number(row.depth ?? 0),
    focused: Number(row.focused ?? 0) === 1,
    offscreen: Number(row.offscreen ?? 0) === 1,
  };
}

function annotationKindOf(value: unknown): AnnotationKind {
  return value === "arrow" || value === "note" ? value : "box";
}

function annotationColorOf(value: unknown): AnnotationColor {
  return value === "gold" || value === "sage" ? value : "accent";
}

export function rowToFrameAnnotation(row: Record<string, unknown>): FrameAnnotation {
  return {
    annotationId: String(row.annotation_id ?? ""),
    frameId: String(row.frame_id ?? ""),
    kind: annotationKindOf(row.kind),
    x1: Number(row.x1 ?? 0),
    y1: Number(row.y1 ?? 0),
    x2: Number(row.x2 ?? 0),
    y2: Number(row.y2 ?? 0),
    text: row.text == null ? null : String(row.text),
    color: annotationColorOf(row.color),
    createdAt: Number(row.created_at ?? 0),
  };
}

/** Reconstructed controls for one frame, in the order the agent captured them. */
export function getFrameElements(db: DB, frameId: string): FrameElement[] {
  const rows = db
    .query("SELECT * FROM frame_elements WHERE frame_id = ? ORDER BY element_index ASC")
    .all(frameId) as Record<string, unknown>[];
  return rows.map(rowToFrameElement);
}

/**
 * Swap the geometry set for a frame. Callers run this inside the ingest
 * transaction so a re-sighting never leaves half an old control map behind.
 */
export function replaceFrameElements(db: DB, frameId: string, elements: CaptureElement[]): void {
  db.query("DELETE FROM frame_elements WHERE frame_id = ?").run(frameId);
  if (elements.length === 0) return;
  const insert = db.query(
    `INSERT INTO frame_elements(
       frame_id, element_index, role, name, value, depth,
       x, y, width, height, focused, offscreen
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const element of elements) {
    insert.run(
      frameId,
      Math.trunc(element.index),
      element.role,
      element.name ?? "",
      element.value ?? "",
      Math.trunc(element.depth ?? 0),
      Math.trunc(element.x),
      Math.trunc(element.y),
      Math.trunc(element.width),
      Math.trunc(element.height),
      element.focused ? 1 : 0,
      element.offscreen ? 1 : 0,
    );
  }
}

/** Annotations drawn on one frame, oldest first. */
export function getFrameAnnotations(db: DB, frameId: string): FrameAnnotation[] {
  const rows = db
    .query("SELECT * FROM frame_annotations WHERE frame_id = ? ORDER BY created_at ASC, annotation_id ASC")
    .all(frameId) as Record<string, unknown>[];
  return rows.map(rowToFrameAnnotation);
}

export function insertFrameAnnotation(db: DB, annotation: FrameAnnotation): void {
  db.query(
    `INSERT INTO frame_annotations(
       annotation_id, frame_id, kind, x1, y1, x2, y2, text, color, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    annotation.annotationId,
    annotation.frameId,
    annotation.kind,
    annotation.x1,
    annotation.y1,
    annotation.x2,
    annotation.y2,
    annotation.text,
    annotation.color,
    annotation.createdAt,
  );
}

export function deleteFrameAnnotation(db: DB, annotationId: string): boolean {
  const result = db.query("DELETE FROM frame_annotations WHERE annotation_id = ?").run(annotationId);
  return Number(result.changes) > 0;
}

export function rowToChronicle(row: Record<string, unknown>): Chronicle {
  return {
    chronicleId: String(row.chronicle_id),
    level: String(row.level) as ChronicleLevel,
    periodKey: String(row.period_key),
    summaryText: String(row.summary_text ?? ""),
    childIds: asStringArray(row.child_ids),
    frameIds: asStringArray(row.frame_ids),
    frameCount: asStringArray(row.frame_ids).length,
    tokenCount: Number(row.token_count ?? 0),
    generatedAt: Number(row.generated_at ?? 0),
    modelUsed: (row.model_used as string | null) ?? null,
    isDirty: Number(row.is_dirty ?? 0) === 1,
  };
}

export function rowToWikiStub(row: Record<string, unknown>): WikiPageStub {
  return {
    slug: String(row.slug),
    type: String(row.type ?? "topic") as WikiType,
    title: String(row.title ?? row.slug),
    summary: String(row.summary ?? ""),
    aliases: asStringArray(row.aliases),
    mentionCount: Number(row.mention_count ?? 0),
    lastSeen: Number(row.last_seen ?? 0),
  };
}

export function rowToWikiFact(row: Record<string, unknown>): WikiFact {
  return {
    factId: Number(row.fact_id),
    slug: String(row.slug),
    fact: String(row.fact),
    asOf: (row.as_of as string | null) ?? null,
    sourceFrameId: (row.source_frame_id as string | null) ?? null,
    createdAt: Number(row.created_at ?? 0),
    lastConfirmedAt: Number(row.last_confirmed_at ?? 0),
    invalidAt: row.invalid_at == null ? null : Number(row.invalid_at),
    importance: Number(row.importance ?? 0.5),
  };
}

export function rowToWikiPage(row: Record<string, unknown>, facts: WikiFact[] = [], relations: WikiPage["relations"] = []): WikiPage {
  return {
    ...rowToWikiStub(row),
    body: String(row.body ?? ""),
    links: asStringArray(row.links),
    frameIds: asStringArray(row.frame_ids),
    facts,
    relations,
    updatedAt: Number(row.updated_at ?? 0),
    modelUsed: (row.model_used as string | null) ?? null,
  };
}

export function parseJsonField<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string") return fallback;
  return jsonParse<T>(value, fallback);
}

export { SCHEMA_VERSION };
