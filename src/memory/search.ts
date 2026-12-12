/**
 * Memory search.
 *
 * Two sources feed one hit list: raw frames (FTS5 over frames) and
 * chronicle summaries (FTS5 over the time tree). User input never reaches
 * SQLite as raw FTS syntax; it is split into quoted terms and joined with the
 * implicit AND, so an unbalanced quote or `NEAR(` cannot turn into a query
 * error (or a different query than the user typed).
 *
 * Rank is a hybrid: ~65% BM25, ~35% recency. Goldfish ranked frames purely
 * by recency; a local search needs both, because the relevant frame is often
 * old and a recent frame often matches only one common word.
 */

import type { DB } from "../db";
import type { SearchOptions, FrameHit } from "@shared/types";
import { clamp, excerpt, truncate } from "../core/util";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MAX_TERMS = 12;
const MAX_TERM_CHARS = 120;
const EXCERPT_CHARS = 200;
const RANK_WEIGHT = 0.65;
const RECENCY_WEIGHT = 0.35;

const OPERATOR_WORDS = /^(?:and|or|not|near)\b/i;
const COLUMN_PREFIX = /^(?:app|title|window_title|domain|content|focused(?:_name)?)\s*:\s*(.*)$/i;

interface RawTerm {
  text: string;
  phrase: boolean;
}

function tokenizeQuery(query: string): RawTerm[] {
  const tokens: RawTerm[] = [];
  let i = 0;
  while (i < query.length) {
    const ch = query[i] ?? "";
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '"') {
      const end = query.indexOf('"', i + 1);
      if (end === -1) {
        tokens.push({ text: query.slice(i + 1), phrase: true });
        break;
      }
      tokens.push({ text: query.slice(i + 1, end), phrase: true });
      i = end + 1;
      continue;
    }
    let j = i;
    while (j < query.length && !/\s/.test(query[j] ?? "")) j += 1;
    tokens.push({ text: query.slice(i, j), phrase: false });
    i = j;
  }
  return tokens;
}

/**
 * Turn arbitrary user text into a safe FTS5 query of quoted terms ANDed
 * together. Supports `"exact phrase"` and drops FTS operators.
 */
export function sanitizeFtsQuery(query: string): string {
  if (!query) return "";
  const terms: string[] = [];

  for (const token of tokenizeQuery(query)) {
    let term = token.text.trim();
    if (!term) continue;

    if (!token.phrase) {
      if (OPERATOR_WORDS.test(term)) continue;
      const column = COLUMN_PREFIX.exec(term);
      if (column) term = (column[1] ?? "").trim();
      term = term.replace(/^[-+*]+/, "");
    }

    // Strip characters that are FTS syntax, control characters and stray
    // quotes; a term is never allowed to leave its quoted string.
    term = term.replace(/["\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim();
    if (!term || !/[\p{L}\p{N}]/u.test(term)) continue;
    if (term.length > MAX_TERM_CHARS) term = term.slice(0, MAX_TERM_CHARS).trim();

    terms.push(`"${term}"`);
    if (terms.length >= MAX_TERMS) break;
  }

  return terms.join(" ");
}

function normalizeLimit(limit: number | undefined): number {
  return clamp(Math.floor(Number(limit) || DEFAULT_LIMIT), 1, MAX_LIMIT);
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function normalizeAppFilter(app: string | null | undefined): string | null {
  if (typeof app !== "string") return null;
  const value = app.trim();
  return value ? value : null;
}

function normalizeDomainFilter(domain: string | null | undefined): string | null {
  if (typeof domain !== "string") return null;
  const value = domain.trim().toLowerCase().replace(/^www\./, "").replace(/^\.+/, "");
  return value ? value : null;
}

/**
 * BM25 magnitudes depend on corpus size (SQLite's IDF is ~0 for tiny corpora),
 * so normalize within the candidate set instead of against a fixed scale: the
 * best rank in this result set scores 1, the worst scores 0. When every
 * candidate has the same rank they are equally relevant and all score 1.
 * Recency is normalized the same way, which keeps both halves of the 65/35
 * blend meaningful and comparable between frame and chronicle sets.
 */
function normalize(values: number[]): number[] {
  if (values.length === 0) return [];
  const finite = values.map((value) => (Number.isFinite(value) ? value : 0));
  const min = Math.min(...finite);
  const max = Math.max(...finite);
  if (min === max) return finite.map(() => 1);
  return finite.map((value) => clamp((value - min) / (max - min), 0, 1));
}

function hitScores(ranks: number[], timestamps: number[]): number[] {
  // bm25 is negative: the most negative rank is the best match, so invert.
  const rankNorm = normalize(ranks.map((rank) => -rank));
  const recencyNorm = normalize(timestamps);
  return ranks.map((_, index) => {
    const score =
      RANK_WEIGHT * (rankNorm[index] ?? 0) + RECENCY_WEIGHT * (recencyNorm[index] ?? 0);
    return Math.round(score * 10000) / 10000;
  });
}

function hitExcerpt(snippetText: string, content: string): string {
  const source = snippetText.trim() ? snippetText : content;
  return truncate(excerpt(source, EXCERPT_CHARS), EXCERPT_CHARS);
}

interface FrameRow {
  frame_id: string;
  app: string;
  window_title: string;
  url: string | null;
  domain: string | null;
  captured_at: number;
  last_seen_at: number;
  trust: string;
  focused_name: string | null;
  content: string;
  rank: number;
  snip: string;
}

function rowToHit(row: FrameRow, score: number): FrameHit {
  return {
    frameId: String(row.frame_id),
    kind: "frame",
    app: String(row.app ?? ""),
    windowTitle: String(row.window_title ?? ""),
    url: (row.url as string | null) ?? null,
    domain: (row.domain as string | null) ?? null,
    capturedAt: Number(row.captured_at ?? 0),
    lastSeenAt: Number(row.last_seen_at ?? 0),
    excerpt: hitExcerpt(String(row.snip ?? ""), String(row.content ?? "")),
    score,
    trust: row.trust === "user" || row.trust === "assistant" ? row.trust : "untrusted",
    focusedName: (row.focused_name as string | null) ?? null,
  };
}

function frameHits(
  db: DB,
  match: string,
  opts: SearchOptions,
  limit: number,
): FrameHit[] {
  const filters: string[] = [];
  const params: Array<string | number> = [match];

  const app = normalizeAppFilter(opts.app);
  if (app) {
    filters.push("lower(s.app) LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(app.toLowerCase())}%`);
  }
  const domain = normalizeDomainFilter(opts.domain);
  if (domain) {
    filters.push("(lower(s.domain) = ? OR lower(s.domain) LIKE ? ESCAPE '\\')");
    params.push(domain, `%.${escapeLike(domain)}`);
  }
  if (typeof opts.from === "number" && Number.isFinite(opts.from)) {
    filters.push("s.captured_at >= ?");
    params.push(Math.floor(opts.from));
  }
  if (typeof opts.to === "number" && Number.isFinite(opts.to)) {
    filters.push("s.captured_at <= ?");
    params.push(Math.floor(opts.to));
  }

  const where = filters.length ? ` AND ${filters.join(" AND ")}` : "";
  // Relevance sort must see more than the final page: recency re-ranks the
  // BM25 shortlist in JS.
  const candidates =
    opts.sort === "recent" ? limit : Math.min(250, Math.max(limit * 5, 40));
  const order =
    opts.sort === "recent"
      ? "s.last_seen_at DESC, s.captured_at DESC, s.frame_id DESC"
      : "bm25(frames_fts) ASC";

  const rows = db
    .query(
      `SELECT s.frame_id, s.app, s.window_title, s.url, s.domain,
              s.captured_at, s.last_seen_at, s.trust, s.focused_name, s.content,
              bm25(frames_fts) AS rank,
              snippet(frames_fts, 0, '', '', '…', 28) AS snip
       FROM frames_fts
       JOIN frames s ON s.rowid = frames_fts.rowid
       WHERE frames_fts MATCH ?${where}
       ORDER BY ${order}
       LIMIT ?`,
    )
    .all(...params, candidates) as FrameRow[];

  const scores = hitScores(
    rows.map((row) => Number(row.rank ?? 0)),
    rows.map((row) => Number(row.last_seen_at ?? 0)),
  );
  const hits = rows.map((row, index) => rowToHit(row, scores[index] ?? 0));
  if (opts.sort === "recent") return hits;
  return hits
    .sort((a, b) => b.score - a.score || b.capturedAt - a.capturedAt)
    .slice(0, limit);
}

/**
 * Chronicle hits for a query. Chronicle summaries are derived (a compressed
 * index, not evidence), so they are returned with trust "assistant".
 */
export function searchChronicleHits(db: DB, query: string, limit: number): FrameHit[] {
  const match = sanitizeFtsQuery(query);
  if (!match) return [];
  const capped = clamp(Math.floor(Number(limit) || DEFAULT_LIMIT), 1, MAX_LIMIT);

  interface ChronicleRow {
    chronicle_id: string;
    level: string;
    period_key: string;
    summary_text: string;
    generated_at: number;
    rank: number;
    snip: string;
  }

  const rows = db
    .query(
      `SELECT c.chronicle_id, c.level, c.period_key, c.summary_text, c.generated_at,
              bm25(chronicle_fts) AS rank,
              snippet(chronicle_fts, 0, '', '', '…', 28) AS snip
       FROM chronicle_fts
       JOIN chronicle c ON c.rowid = chronicle_fts.rowid
       WHERE chronicle_fts MATCH ?
       ORDER BY bm25(chronicle_fts) ASC
       LIMIT ?`,
    )
    .all(match, capped) as ChronicleRow[];

  const scores = hitScores(
    rows.map((row) => Number(row.rank ?? 0)),
    rows.map((row) => Number(row.generated_at ?? 0)),
  );
  return rows
    .map((row, index): FrameHit => {
      const generatedAt = Number(row.generated_at ?? 0);
      return {
        frameId: String(row.chronicle_id),
        kind: "chronicle",
        app: "chronicle",
        windowTitle: `${String(row.level)} ${String(row.period_key)}`,
        url: null,
        domain: null,
        capturedAt: generatedAt,
        lastSeenAt: generatedAt,
        excerpt: hitExcerpt(String(row.snip ?? ""), String(row.summary_text ?? "")),
        score: scores[index] ?? 0,
        trust: "assistant",
        focusedName: null,
      };
    })
    .sort((a, b) => b.score - a.score || b.capturedAt - a.capturedAt);
}

/**
 * Search frames and chronicles.
 *
 * `from`/`to` filter `captured_at` (the time the content first appeared), which
 * matches the `capturedAt` shown on each hit. `sort: "recent"` orders by
 * `last_seen_at`, because re-sighting a window is what makes it recent.
 */
export function searchMemory(db: DB, opts: SearchOptions): FrameHit[] {
  const query = typeof opts.query === "string" ? opts.query : "";
  const match = sanitizeFtsQuery(query);
  if (!match) return [];

  const limit = normalizeLimit(opts.limit);
  const sort = opts.sort === "recent" ? "recent" : "relevance";
  const hits = frameHits(db, match, { ...opts, sort }, limit);

  const appFilter = normalizeAppFilter(opts.app);
  const domainFilter = normalizeDomainFilter(opts.domain);
  if (appFilter || domainFilter) return hits;

  const chronicles = searchChronicleHits(db, query, Math.min(3, limit)).filter((hit) => {
    if (typeof opts.from === "number" && Number.isFinite(opts.from) && hit.capturedAt < opts.from) return false;
    if (typeof opts.to === "number" && Number.isFinite(opts.to) && hit.capturedAt > opts.to) return false;
    return true;
  });
  if (chronicles.length === 0) return hits;

  const combined = [...hits, ...chronicles];
  combined.sort(
    sort === "recent"
      ? (a, b) => b.lastSeenAt - a.lastSeenAt || b.capturedAt - a.capturedAt
      : (a, b) => b.score - a.score || b.capturedAt - a.capturedAt,
  );
  return combined.slice(0, limit);
}
