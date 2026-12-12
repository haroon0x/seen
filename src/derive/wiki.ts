import type {
  Frame,
  WikiFact,
  WikiPage,
  WikiPageStub,
  WikiRelation,
  WikiType,
} from "@shared/types";
import type { SeenConfig } from "../config";
import type { LLMClient } from "../llm/types";
import { LLMError } from "../llm/types";
import {
  getMeta,
  rowToFrame,
  rowToWikiFact,
  rowToWikiPage,
  rowToWikiStub,
  setMeta,
  type DB,
} from "../db";
import { clamp, jsonParse, nowSec, sha256Hex, truncate } from "../core/util";
import { wikiMessages, type WikiEvidenceItem } from "./prompts";
import { extractLoops } from "./loops";
import { recordLlmUsage } from "../llm/usage";

const CURSOR_KEY = "wiki.last_frame_at";
const BATCH_SIZE = 20;
const MAX_FRAMES = 60;
const MAX_PAGE_FRAME_IDS = 200;
const WIKI_TYPES: WikiType[] = ["person", "project", "topic", "tool", "org"];

export interface WikiBuildResult {
  pages: number;
  facts: number;
  relations: number;
  model: string | null;
  loops?: number;
  skipped?: string;
}

interface ExtractedFact {
  fact: string;
  asOf: string | null;
  sourceFrameId: string;
  importance: number;
}

interface ExtractedRelation {
  predicate: string;
  toSlug: string;
}

interface ExtractedPage {
  slug: string;
  type: WikiType;
  title: string;
  aliases: string[];
  summary: string;
  body: string;
  facts: ExtractedFact[];
  relations: ExtractedRelation[];
  invalidates: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown, max: number): string {
  return typeof value === "string" ? truncate(value.trim(), max) : "";
}

function readStringArray(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const clean = truncate(item.trim(), maxLength);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function slugify(input: string): string {
  const ascii = input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  return ascii
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function normalizeType(value: string): WikiType | null {
  const clean = value.trim().toLowerCase();
  return (WIKI_TYPES as string[]).includes(clean) ? (clean as WikiType) : null;
}

function normalizePredicate(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
}

function normalizeFact(value: string): string {
  return value
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.!?;:]+$/g, "")
    .trim();
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.filter((value) => Boolean(value)))];
}

function parseJsonObject(raw: string): Record<string, unknown> {
  let text = raw.trim();
  const fenced = /^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n```$/.exec(text);
  if (fenced?.[1]) text = fenced[1].trim();
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first < 0 || last <= first) {
    throw new LLMError("invalid_response", "The wiki model did not return a JSON object");
  }
  const parsed: unknown = jsonParse<unknown>(text.slice(first, last + 1), null);
  if (!isRecord(parsed)) {
    throw new LLMError("invalid_response", "The wiki model returned invalid JSON");
  }
  return parsed;
}

function parsePages(raw: string, batchIds: Set<string>): ExtractedPage[] {
  const root = parseJsonObject(raw);
  if (!Array.isArray(root.pages)) {
    throw new LLMError("invalid_response", "The wiki response has no pages array");
  }
  const pages: ExtractedPage[] = [];
  for (const rawPage of root.pages) {
    if (!isRecord(rawPage)) continue;
    const type = normalizeType(readString(rawPage.type, 20));
    if (!type) continue;
    const title = readString(rawPage.title, 160);
    const slug = slugify(readString(rawPage.slug, 120) || title);
    if (!slug) continue;

    const facts: ExtractedFact[] = [];
    const seenFacts = new Set<string>();
    if (Array.isArray(rawPage.facts)) {
      for (const rawFact of rawPage.facts) {
        if (!isRecord(rawFact)) continue;
        const fact = readString(rawFact.fact, 500);
        const sourceFrameId = readString(rawFact.sourceFrameId, 120);
        if (!fact || !batchIds.has(sourceFrameId)) continue;
        const key = normalizeFact(fact);
        if (!key || seenFacts.has(key)) continue;
        seenFacts.add(key);
        const rawAsOf = readString(rawFact.asOf, 10);
        const asOf = /^\d{4}-\d{2}-\d{2}$/.test(rawAsOf) ? rawAsOf : null;
        const importance =
          typeof rawFact.importance === "number" && Number.isFinite(rawFact.importance)
            ? clamp(rawFact.importance, 0, 1)
            : 0.5;
        facts.push({ fact, asOf, sourceFrameId, importance });
      }
    }

    const relations: ExtractedRelation[] = [];
    const seenRelations = new Set<string>();
    if (Array.isArray(rawPage.relations)) {
      for (const rawRelation of rawPage.relations) {
        if (!isRecord(rawRelation)) continue;
        const predicate = normalizePredicate(readString(rawRelation.predicate, 64));
        const toSlug = slugify(readString(rawRelation.toSlug, 120));
        if (!predicate || !toSlug || toSlug === slug) continue;
        const key = `${predicate}|${toSlug}`;
        if (seenRelations.has(key)) continue;
        seenRelations.add(key);
        relations.push({ predicate, toSlug });
      }
    }

    const aliases = readStringArray(rawPage.aliases, 20, 120).filter(
      (alias) => alias.toLowerCase() !== title.toLowerCase(),
    );
    const summary = readString(rawPage.summary, 800);
    const body = readString(rawPage.body, 6000);
    const invalidates = readStringArray(rawPage.invalidates, 20, 500);
    if (!summary && !body && facts.length === 0 && relations.length === 0 && invalidates.length === 0) {
      continue;
    }
    pages.push({ slug, type, title: title || slug, aliases, summary, body, facts, relations, invalidates });
  }
  return pages;
}

function sanitizeWikiQuery(query: string): string {
  const tokens: string[] = [];
  const pattern = /"([^"]*)"|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(query)) !== null) {
    const raw = (match[1] ?? match[2] ?? "").trim();
    if (!raw) continue;
    const words = raw.replace(/[\u0000-\u001f]/g, " ").split(/[^\p{L}\p{N}_./-]+/u);
    for (const word of words) {
      const clean = word.trim();
      if (clean) tokens.push(clean);
    }
  }
  const unique = [...new Set(tokens)].slice(0, 12);
  if (unique.length === 0) return "";
  return unique.map((token) => `"${token.replace(/"/g, '""')}"`).join(" AND ");
}

function escapeLike(value: string): string {
  return value.replace(/[%_\\]/g, (char) => `\\${char}`);
}

export function searchWiki(db: DB, query: string, limit = 10): WikiPageStub[] {
  const match = sanitizeWikiQuery(query);
  if (!match) return [];
  const count = clamp(Math.floor(limit), 1, 100);
  try {
    const rows = db
      .query(
        `SELECT p.* FROM wiki_fts f JOIN wiki_pages p ON p.rowid = f.rowid WHERE wiki_fts MATCH ? ORDER BY f.rank LIMIT ?`,
      )
      .all(match, count) as Record<string, unknown>[];
    return rows.map(rowToWikiStub);
  } catch {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const like = `%${escapeLike(trimmed)}%`;
    const rows = db
      .query(
        `SELECT * FROM wiki_pages WHERE title LIKE ? ESCAPE '\\' OR aliases LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\' ORDER BY mention_count DESC, last_seen DESC LIMIT ?`,
      )
      .all(like, like, like, count) as Record<string, unknown>[];
    return rows.map(rowToWikiStub);
  }
}

function findPageRow(db: DB, slugOrTitle: string): Record<string, unknown> | null {
  const input = slugOrTitle.trim();
  if (!input) return null;
  const direct = db.query("SELECT * FROM wiki_pages WHERE slug = ?").get(input) as
    | Record<string, unknown>
    | null;
  if (direct) return direct;
  const normalized = slugify(input);
  if (normalized && normalized !== input) {
    const bySlug = db.query("SELECT * FROM wiki_pages WHERE slug = ?").get(normalized) as
      | Record<string, unknown>
      | null;
    if (bySlug) return bySlug;
  }
  const byTitle = db.query("SELECT * FROM wiki_pages WHERE lower(title) = lower(?) LIMIT 1").get(input) as
    | Record<string, unknown>
    | null;
  if (byTitle) return byTitle;
  const lower = input.toLowerCase();
  const rows = db.query("SELECT * FROM wiki_pages").all() as Record<string, unknown>[];
  for (const row of rows) {
    const aliases = rowToWikiStub(row).aliases;
    for (const alias of aliases) {
      if (alias.toLowerCase() === lower || (normalized && slugify(alias) === normalized)) return row;
    }
  }
  return null;
}

export function getWikiPage(db: DB, slug: string): WikiPage | null {
  const row = findPageRow(db, slug);
  if (!row) return null;
  const pageSlug = String(row.slug);
  const factRows = db
    .query(
      "SELECT * FROM wiki_facts WHERE slug = ? AND invalid_at IS NULL ORDER BY last_confirmed_at DESC, fact_id DESC",
    )
    .all(pageSlug) as Record<string, unknown>[];
  const relationRows = db
    .query("SELECT * FROM wiki_relations WHERE from_slug = ? ORDER BY relation_id ASC")
    .all(pageSlug) as Record<string, unknown>[];
  return rowToWikiPage(row, factRows.map(rowToWikiFact), relationRows.map(rowToWikiRelation));
}

export function listWiki(db: DB, opts: { type?: string; limit?: number } = {}): WikiPageStub[] {
  const count = clamp(Math.floor(opts.limit ?? 50), 1, 300);
  const type = opts.type ? normalizeType(opts.type) : null;
  if (opts.type && !type) return [];
  const rows = type
    ? (db
        .query(
          "SELECT * FROM wiki_pages WHERE type = ? ORDER BY mention_count DESC, last_seen DESC LIMIT ?",
        )
        .all(type, count) as Record<string, unknown>[])
    : (db
        .query("SELECT * FROM wiki_pages ORDER BY mention_count DESC, last_seen DESC LIMIT ?")
        .all(count) as Record<string, unknown>[]);
  return rows.map(rowToWikiStub);
}

function rowToWikiRelation(row: Record<string, unknown>): WikiRelation {
  return {
    relationId: Number(row.relation_id),
    fromSlug: String(row.from_slug),
    predicate: String(row.predicate),
    toSlug: String(row.to_slug),
    validFrom: row.valid_from == null ? null : Number(row.valid_from),
    validTo: row.valid_to == null ? null : Number(row.valid_to),
    sourceFrameId: (row.source_frame_id as string | null) ?? null,
  };
}

function mergeAliases(existing: string[], extracted: string[], previousTitle: string, nextTitle: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const candidates = [...existing, ...extracted];
  if (previousTitle && previousTitle !== nextTitle) candidates.push(previousTitle);
  for (const candidate of candidates) {
    const clean = truncate(candidate.trim(), 120);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 20) break;
  }
  return out;
}

interface MergeCounts {
  factKeys: string[];
  relationKeys: string[];
}

function mergePage(
  db: DB,
  page: ExtractedPage,
  batch: Frame[],
  now: number,
  model: string,
): MergeCounts {
  const existingRow = db.query("SELECT * FROM wiki_pages WHERE slug = ?").get(page.slug) as
    | Record<string, unknown>
    | null;
  const existing = existingRow ? rowToWikiPage(existingRow) : null;

  const title = page.title || existing?.title || page.slug;
  const aliases = mergeAliases(existing?.aliases ?? [], page.aliases, existing?.title ?? "", title);
  const cited = uniqueStrings(page.facts.map((fact) => fact.sourceFrameId));
  const fallbackCitations = cited.length > 0 ? cited : batch.map((frame) => frame.frameId);
  const frameIds = uniqueStrings([
    ...(existing?.frameIds ?? []),
    ...fallbackCitations,
  ]).slice(-MAX_PAGE_FRAME_IDS);
  const links = uniqueStrings([
    ...(existing?.links ?? []),
    ...page.relations.map((relation) => relation.toSlug),
  ]).slice(-100);
  const summary = page.summary || existing?.summary || "";
  const body = page.body || existing?.body || "";
  const firstSeen = existingRow ? Number(existingRow.first_seen ?? now) : now;
  const lastSeen = Math.max(
    existingRow ? Number(existingRow.last_seen ?? 0) : 0,
    ...batch.map((frame) => frame.capturedAt),
  );
  const mentionCount = Math.max(existing?.mentionCount ?? 0, frameIds.length);
  const sourceRev = sha256Hex(
    [title, ...aliases, summary, body, ...page.facts.map((fact) => fact.fact)].join("\u0000"),
  );

  db.query(
    `INSERT INTO wiki_pages
      (slug, type, title, aliases, summary, body, links, frame_ids, mention_count, first_seen, last_seen, is_dirty, updated_at, model_used, source_rev)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
     ON CONFLICT(slug) DO UPDATE SET
       type = excluded.type,
       title = excluded.title,
       aliases = excluded.aliases,
       summary = excluded.summary,
       body = excluded.body,
       links = excluded.links,
       frame_ids = excluded.frame_ids,
       mention_count = excluded.mention_count,
       last_seen = excluded.last_seen,
       is_dirty = 0,
       updated_at = excluded.updated_at,
       model_used = excluded.model_used,
       source_rev = excluded.source_rev`,
  ).run(
    page.slug,
    page.type,
    title,
    JSON.stringify(aliases),
    summary,
    body,
    JSON.stringify(links),
    JSON.stringify(frameIds),
    mentionCount,
    firstSeen,
    lastSeen,
    now,
    model,
    sourceRev,
  );

  const currentRows = db
    .query("SELECT * FROM wiki_facts WHERE slug = ? AND invalid_at IS NULL")
    .all(page.slug) as Record<string, unknown>[];
  const current = new Map<string, WikiFact>();
  for (const row of currentRows) {
    const fact = rowToWikiFact(row);
    current.set(normalizeFact(fact.fact), fact);
  }

  for (const invalidated of page.invalidates) {
    const key = normalizeFact(invalidated);
    const found = key ? current.get(key) : undefined;
    if (!found) continue;
    db.query("UPDATE wiki_facts SET invalid_at = ? WHERE fact_id = ?").run(now, found.factId);
    current.delete(key);
  }

  const factKeys: string[] = [];
  for (const fact of page.facts) {
    const key = normalizeFact(fact.fact);
    if (!key) continue;
    const existingFact = current.get(key);
    if (existingFact) {
      db.query(
        "UPDATE wiki_facts SET last_confirmed_at = ?, as_of = COALESCE(?, as_of), source_frame_id = ?, importance = ? WHERE fact_id = ?",
      ).run(
        now,
        fact.asOf,
        fact.sourceFrameId,
        Math.max(existingFact.importance, fact.importance),
        existingFact.factId,
      );
    } else {
      db.query(
        "INSERT INTO wiki_facts(slug, fact, as_of, source_frame_id, created_at, last_confirmed_at, invalid_at, importance) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)",
      ).run(page.slug, fact.fact, fact.asOf, fact.sourceFrameId, now, now, fact.importance);
    }
    factKeys.push(`${page.slug}|${key}`);
  }

  const relationKeys: string[] = [];
  for (const relation of page.relations) {
    relationKeys.push(`${page.slug}|${relation.predicate}|${relation.toSlug}`);
    const existingRelation = db
      .query("SELECT relation_id FROM wiki_relations WHERE from_slug = ? AND predicate = ? AND to_slug = ? LIMIT 1")
      .get(page.slug, relation.predicate, relation.toSlug) as { relation_id: number } | null;
    if (existingRelation) continue;
    db.query(
      "INSERT INTO wiki_relations(from_slug, predicate, to_slug, valid_from, valid_to, source_frame_id) VALUES (?, ?, ?, NULL, NULL, NULL)",
    ).run(page.slug, relation.predicate, relation.toSlug);
  }

  return { factKeys, relationKeys };
}

function evidenceFromFrame(frame: Frame): WikiEvidenceItem {
  return {
    frameId: frame.frameId,
    capturedAt: frame.capturedAt,
    app: frame.app,
    windowTitle: frame.windowTitle,
    url: frame.url,
    content: frame.content,
  };
}

/**
 * Extract entities, facts and relations from new frames. The cursor only
 * advances after every batch has been parsed and merged, so a failed run is
 * retried from the same evidence.
 */
export async function buildWiki(
  db: DB,
  config: SeenConfig,
  llm: LLMClient,
  opts: { since?: number; hours?: number; limit?: number; force?: boolean; extractLoops?: boolean } = {},
): Promise<WikiBuildResult> {
  if (!llm.configured) {
    return { pages: 0, facts: 0, relations: 0, model: null, skipped: "llm_not_configured" };
  }
  const now = nowSec();
  const requestedLimit =
    typeof opts.limit === "number" && Number.isFinite(opts.limit) ? opts.limit : MAX_FRAMES;
  const limit = clamp(Math.floor(requestedLimit), 1, MAX_FRAMES);
  const cursor = Number(getMeta(db, CURSOR_KEY));
  const hasCursor = Number.isFinite(cursor) && cursor > 0;
  const requestedHours =
    typeof opts.hours === "number" && Number.isFinite(opts.hours) ? opts.hours : 24;
  let since: number;
  if (typeof opts.since === "number" && Number.isFinite(opts.since)) {
    since = Math.floor(opts.since);
  } else if (!opts.force && hasCursor) {
    since = cursor;
  } else {
    const hours = clamp(Math.floor(requestedHours), 1, 24 * 30);
    since = now - hours * 3600;
  }

  const rows = db
    .query(
      "SELECT * FROM frames WHERE captured_at > ? AND captured_at <= ? AND length(trim(content)) > 0 ORDER BY captured_at ASC, rowid ASC LIMIT ?",
    )
    .all(since, now, limit) as Record<string, unknown>[];
  if (rows.length === 0) {
    return { pages: 0, facts: 0, relations: 0, model: null, loops: 0 };
  }

  const frames = rows.map(rowToFrame);
  const pageSlugs = new Set<string>();
  const factKeys = new Set<string>();
  const relationKeys = new Set<string>();
  let model: string | null = null;

  for (let offset = 0; offset < frames.length; offset += BATCH_SIZE) {
    const batch = frames.slice(offset, offset + BATCH_SIZE);
    const batchIds = new Set(batch.map((frame) => frame.frameId));
    const startedAt = performance.now();
    const result = await llm.chat(wikiMessages({
      frames: batch.map(evidenceFromFrame),
      since: batch[0]?.capturedAt ?? since,
      until: batch[batch.length - 1]?.capturedAt ?? now,
    }), {
      model: config.llm.backgroundModel,
      temperature: config.llm.temperature,
      // Extraction needs headroom for reasoning models; billed on output only.
      maxOutputTokens: Math.min(8000, Math.max(4000, config.llm.maxOutputTokens)),
      reasoningEffort: config.llm.provider === "opencode-go" ? "none" : undefined,
      purpose: "wiki",
    });
    const batchModel = result.model || config.llm.backgroundModel || "model";
    model = batchModel;
    recordLlmUsage(db, {
      kind: "wiki",
      model: batchModel,
      usage: result.usage,
      latencyMs: performance.now() - startedAt,
      ok: true,
    });
    const pages = parsePages(result.text, batchIds);
    for (const page of pages) {
      pageSlugs.add(page.slug);
      const merged = mergePage(db, page, batch, now, batchModel);
      for (const key of merged.factKeys) factKeys.add(key);
      for (const key of merged.relationKeys) relationKeys.add(key);
    }
  }

  const loopResult =
    opts.extractLoops === false
      ? { inserted: 0, updated: 0 }
      : await extractLoops(db, config, llm, frames, now);

  const maxCaptured = frames.reduce(
    (latest, frame) => Math.max(latest, frame.capturedAt),
    0,
  );
  setMeta(db, CURSOR_KEY, String(maxCaptured));

  return {
    pages: pageSlugs.size,
    facts: factKeys.size,
    relations: relationKeys.size,
    model,
    loops: loopResult.inserted + loopResult.updated,
  };
}
