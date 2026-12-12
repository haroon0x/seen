/**
 * Boilerplate learning.
 *
 * Every frame of a surface (Gmail, Slack, VS Code) carries the same chrome:
 * "Inbox", "Reply", "3 unread". Sending that to a search index or a model is
 * noise. We learn per-surface line document frequency and strip the lines that
 * appear in most frames of that surface.
 *
 * Model:
 * - `boilerplate_frags(surface, text, df, total)` - unique normalized line and
 *   the number of frames of that surface it appeared in.
 * - `boilerplate_meta(surface, frames)` - how many accepted frames the surface
 *   has seen.
 *
 * A line is chrome when it has been seen in at least `minFrames` frames and in
 * at least `frequency * total` frames. The first `minFrames` frames only teach
 * the profile; stripping starts after them.
 *
 * Stripping only affects `frames.content`; `frames.body` keeps the full
 * redacted text so a frame can still be opened verbatim.
 */

import type { DB } from "../db";
import { nowSec } from "../core/util";

export const DETECTOR_VERSION = 1;
export const DEFAULT_MIN_FRAMES = 6;
export const DEFAULT_FREQUENCY = 0.7;

/** Lines longer than this are content, not chrome, and are not learned. */
const MAX_FRAG_CHARS = 80;
/** Bound per-frame write amplification from very large accessibility trees. */
const MAX_LINES_PER_FRAME = 500;
const MAX_STRIP_CHARS = 60000;
const PROFILE_TTL_SEC = 60;
const PRUNE_EVERY_FRAMES = 500;
const ONE_OFF_TTL_SEC = 3 * 86400;
const RARE_TTL_SEC = 30 * 86400;

interface BoilerProfile {
  at: number;
  total: number;
  df: Map<string, number>;
}

// Profiles are cheap to rebuild and stale within a minute at most. Keyed by DB
// so parallel test databases never share a profile.
const profileCache = new WeakMap<DB, Map<string, BoilerProfile>>();

function normalizeSurface(surface: string): string {
  return surface.trim().toLowerCase();
}

function normalizeLine(line: string): string {
  return line
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Unique learnable lines in a frame, in first-seen order. */
function frameLines(content: string): string[] {
  const seen = new Set<string>();
  if (!content) return [];
  for (const raw of content.split(/\r?\n/)) {
    if (seen.size >= MAX_LINES_PER_FRAME) break;
    const line = normalizeLine(raw);
    if (line.length < 2 || line.length > MAX_FRAG_CHARS) continue;
    seen.add(line);
  }
  return [...seen];
}

function invalidateProfile(db: DB, surface: string): void {
  profileCache.get(db)?.delete(surface);
}

function profileFor(db: DB, surface: string, now: number): BoilerProfile | null {
  const cache = profileCache.get(db);
  const cached = cache?.get(surface);
  if (cached && now - cached.at < PROFILE_TTL_SEC) return cached;

  const meta = db.query("SELECT frames FROM boilerplate_meta WHERE surface = ?").get(surface) as
    | { frames: number }
    | null;
  if (!meta) return null;

  const rows = db
    .query("SELECT text, df FROM boilerplate_frags WHERE surface = ? AND detector_v = ?")
    .all(surface, DETECTOR_VERSION) as Array<{ text: string; df: number }>;
  const df = new Map<string, number>();
  for (const row of rows) df.set(String(row.text), Number(row.df));
  const profile: BoilerProfile = { at: now, total: Number(meta.frames), df };
  if (cache) cache.set(surface, profile);
  else profileCache.set(db, new Map([[surface, profile]]));
  return profile;
}

/**
 * Record one accepted frame for a surface.
 *
 * Must be called with the *pre-strip* content, every frame, or the learned
 * frequency decays as soon as stripping begins.
 */
export function learnBoilerplate(db: DB, surface: string, content: string, now: number): void {
  const key = normalizeSurface(surface);
  if (!key) return;
  const lines = frameLines(content);
  const ts = Math.floor(now);

  db.transaction(() => {
    db.query(
      `INSERT INTO boilerplate_meta(surface, frames, fitted_at, detector_v)
       VALUES (?, 1, ?, ?)
       ON CONFLICT(surface) DO UPDATE SET
         frames = frames + 1,
         fitted_at = excluded.fitted_at,
         detector_v = excluded.detector_v`,
    ).run(key, ts, DETECTOR_VERSION);

    const meta = db.query("SELECT frames FROM boilerplate_meta WHERE surface = ?").get(key) as {
      frames: number;
    };
    const total = Number(meta.frames);

    // `total` on a fragment is refreshed whenever the fragment is seen; the
    // authoritative denominator for stripping is boilerplate_meta.frames.
    // Updating every fragment on every frame would turn an idle screen into
    // thousands of writes per capture.
    const insert = db.query(
      `INSERT INTO boilerplate_frags(surface, text, df, total, detector_v, first_seen, last_seen)
       VALUES (?, ?, 1, ?, ?, ?, ?)
       ON CONFLICT(surface, text) DO UPDATE SET
         df = df + 1,
         total = excluded.total,
         detector_v = excluded.detector_v,
         last_seen = excluded.last_seen`,
    );
    for (const line of lines) insert.run(key, line, total, DETECTOR_VERSION, ts, ts);

    // One-off content lines accumulate forever otherwise. Purge rarely seen
    // fragments periodically; the expensive scan stays bounded by the surface.
    if (total % PRUNE_EVERY_FRAMES === 0) {
      db.query(
        "DELETE FROM boilerplate_frags WHERE surface = ? AND df <= 1 AND last_seen < ?",
      ).run(key, ts - ONE_OFF_TTL_SEC);
      db.query(
        "DELETE FROM boilerplate_frags WHERE surface = ? AND df < ? AND last_seen < ?",
      ).run(key, DEFAULT_MIN_FRAMES, ts - RARE_TTL_SEC);
    }
  })();

  invalidateProfile(db, key);
}

/**
 * Remove learned chrome lines from a frame. Returns the original content when
 * stripping would remove too much of the frame to be useful.
 */
export function stripBoilerplate(
  db: DB,
  surface: string,
  content: string,
  opts: { minFrames?: number; frequency?: number; enabled?: boolean } = {},
): { content: string; stripped: number } {
  const unchanged = { content, stripped: 0 };
  if (opts.enabled === false || !content) return unchanged;

  const key = normalizeSurface(surface);
  if (!key) return unchanged;

  const minFrames = Math.max(1, Math.floor(opts.minFrames ?? DEFAULT_MIN_FRAMES));
  const frequency = Math.min(1, Math.max(0, opts.frequency ?? DEFAULT_FREQUENCY));
  const profile = profileFor(db, key, nowSec());
  if (!profile || profile.total < minFrames) return unchanged;

  const threshold = Math.max(minFrames, Math.ceil(frequency * profile.total));
  const chrome = new Set<string>();
  for (const [text, df] of profile.df) if (df >= threshold) chrome.add(text);
  if (chrome.size === 0) return unchanged;

  const lines = content.split(/\r?\n/);
  const kept: string[] = [];
  let stripped = 0;
  for (const raw of lines) {
    const line = normalizeLine(raw);
    if (line && chrome.has(line)) {
      stripped += 1;
      continue;
    }
    kept.push(raw);
  }
  if (stripped === 0) return unchanged;

  const next = kept.join("\n");
  const originalLength = content.trim().length;
  const nextLength = next.trim().length;

  // A frame that is nearly all chrome carries little signal. Keep it verbatim
  // rather than storing a fragment that no longer makes sense.
  if (nextLength < 40 || nextLength < originalLength * 0.2) return unchanged;
  if (next.length > MAX_STRIP_CHARS) return unchanged;
  return { content: next, stripped };
}

function listSurfaces(db: DB): string[] {
  const rows = db
    .query(
      `SELECT surface FROM frames WHERE surface <> ''
       UNION SELECT surface FROM boilerplate_meta WHERE surface <> ''
       UNION SELECT surface FROM boilerplate_frags WHERE surface <> ''`,
    )
    .all() as Array<{ surface: string }>;
  return rows.map((row) => String(row.surface)).filter(Boolean);
}

/**
 * Rebuild learned fragments and totals for one surface (or all surfaces) from
 * the stored frames. Used after a wipe, a detector bump or a manual reset.
 */
export function refitBoilerplate(db: DB, surface?: string): void {
  const ts = nowSec();
  const surfaces = surface ? [normalizeSurface(surface)] : listSurfaces(db);
  const cache = profileCache.get(db);

  const rebuild = db.transaction((target: string) => {
    // Refit from `body`: it retains the chrome that stripping removed from
    // `content`.
    const rows = db
      .query("SELECT body, content FROM frames WHERE surface = ?")
      .iterate(target) as Iterable<{ body: string; content: string }>;
    let total = 0;
    const df = new Map<string, number>();
    for (const row of rows) {
      total += 1;
      const source = String(row.body || row.content || "");
      for (const line of frameLines(source)) {
        df.set(line, (df.get(line) ?? 0) + 1);
      }
    }

    db.query("DELETE FROM boilerplate_frags WHERE surface = ?").run(target);
    if (total === 0) {
      db.query("DELETE FROM boilerplate_meta WHERE surface = ?").run(target);
      return;
    }

    db.query(
      `INSERT INTO boilerplate_meta(surface, frames, fitted_at, detector_v)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(surface) DO UPDATE SET
         frames = excluded.frames,
         fitted_at = excluded.fitted_at,
         detector_v = excluded.detector_v`,
    ).run(target, total, ts, DETECTOR_VERSION);

    // A line seen once is not chrome yet; keep the table small and let
    // learnBoilerplate pick it up again as the surface is used.
    const insert = db.query(
      `INSERT INTO boilerplate_frags(surface, text, df, total, detector_v, first_seen, last_seen)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const [text, count] of df) {
      if (count < 2) continue;
      insert.run(target, text, count, total, DETECTOR_VERSION, ts, ts);
    }
    cache?.delete(target);
  });

  for (const target of surfaces) {
    if (!target) continue;
    rebuild(target);
  }
}
