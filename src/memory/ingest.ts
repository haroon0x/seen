/**
 * Capture write path.
 *
 * One frame in, at most one frame row out. Re-sighting the same frame
 * (same surface, focus and redacted content) updates the existing row rather
 * than appending a near-duplicate; that is what keeps a 6-second capture loop
 * from turning into tens of thousands of identical rows.
 *
 * Order inside a single transaction:
 *   normalize -> self/blacklist -> password check -> redact -> strip chrome ->
 *   exact hash -> recent near-duplicate -> upsert -> working memory -> time
 *   ledger -> hourly activity -> agent.
 *
 * The hash is taken over the redacted, stripped content so learned chrome and
 * volatile window-title lines do not split one screen into many rows.
 */

import type { CaptureElement, CaptureFrame, IngestResult, Trust } from "@shared/types";
import type { DB } from "../db";
import { isCapturePaused, replaceFrameElements } from "../db";
import type { SeenConfig } from "../config";
import {
  asStringArray,
  domainFromUrl,
  newId,
  normalizeUrl,
  nowSec,
  sha256Hex,
  surfaceFor,
  truncate,
} from "../core/util";
import { isPasswordRole, redactText } from "./redact";
import { isSelfCaptureMetadata } from "./self";
import {
  DEFAULT_FREQUENCY,
  DEFAULT_MIN_FRAMES,
  learnBoilerplate,
  stripBoilerplate,
} from "./boilerplate";

const WORKING_MEMORY_CAP = 2000;
const MAX_APP_CHARS = 120;
const MAX_TITLE_CHARS = 500;
const MAX_URL_CHARS = 4000;
const MAX_FOCUS_NAME_CHARS = 200;
const MAX_FOCUS_ROLE_CHARS = 80;
const MAX_FOCUS_PATH_ITEMS = 24;
const MAX_LEDGER_SLICE_SEC = 10;
const MAX_DURATION_DELTA_SEC = 120;
const MIN_DURATION_DELTA_SEC = 5;
const HASH_SEPARATOR = "\u001f";

// Geometry caps. The capture agent already caps to the same number; the write
// path caps again because a local client can post anything.
const MAX_ELEMENTS = 200;
const MAX_ELEMENT_ROLE_CHARS = 80;
const MAX_ELEMENT_TEXT_CHARS = 300;
const MAX_ELEMENT_DEPTH = 64;

interface NormalizedFrame {
  app: string;
  title: string;
  url: string | null;
  domain: string | null;
  surface: string;
  trust: Trust;
  content: string;
  body: string;
  focusedName: string | null;
  focusedRole: string | null;
  focusedPath: string[];
  capturedAt: number;
  /** null means the frame did not carry `elements`; the dedupe path keeps stored geometry. */
  elements: CaptureElement[] | null;
}

function cleanLabel(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return truncate(value.replace(/\s+/g, " ").trim(), max);
}

function cleanDomain(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw) return null;
  const resolved = domainFromUrl(raw) ?? raw.toLowerCase();
  const domain = resolved
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .split("/")[0]
    ?.replace(/^\*\./, "")
    .replace(/^\.+/, "")
    .replace(/\.+$/, "")
    .replace(/^www\./, "");
  if (!domain) return null;
  return /^[a-z0-9.-]+$/.test(domain) || /^[\p{L}\p{N}.-]+$/u.test(domain) ? domain : null;
}

function cleanFocusPath(value: unknown): string[] {
  return asStringArray(value)
    .map((item) => cleanLabel(item, MAX_APP_CHARS))
    .filter(Boolean)
    .slice(0, MAX_FOCUS_PATH_ITEMS);
}

function finiteInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.round(value);
}

function elementIndex(requested: number | null, used: Set<number>): number {
  if (requested != null && requested >= 0 && !used.has(requested)) return requested;
  let candidate = 0;
  while (used.has(candidate)) candidate += 1;
  return candidate;
}

/**
 * Normalize the optional UIA control map attached to a frame.
 *
 * `null` means the field was absent, which the dedupe path treats as "leave the
 * stored geometry alone". An empty array is an explicit "this frame has no
 * geometry" and clears it. Elements never feed the content hash: geometry is
 * evidence attached to a moment, not part of what identifies the moment.
 */
function normalizeElements(value: unknown): CaptureElement[] | null {
  if (!Array.isArray(value)) return null;
  const elements: CaptureElement[] = [];
  const used = new Set<number>();
  for (const raw of value) {
    if (elements.length >= MAX_ELEMENTS) break;
    if (raw == null || typeof raw !== "object") continue;
    const record = raw as Record<string, unknown>;
    const x = finiteInt(record.x);
    const y = finiteInt(record.y);
    const width = finiteInt(record.width);
    const height = finiteInt(record.height);
    if (x == null || y == null || width == null || height == null) continue;
    if (width <= 0 || height <= 0) continue;

    const index = elementIndex(finiteInt(record.index), used);
    used.add(index);
    const depth = Math.min(Math.max(finiteInt(record.depth) ?? 0, 0), MAX_ELEMENT_DEPTH);
    elements.push({
      index,
      role: cleanLabel(record.role, MAX_ELEMENT_ROLE_CHARS),
      name: cleanLabel(record.name, MAX_ELEMENT_TEXT_CHARS),
      value: cleanLabel(record.value, MAX_ELEMENT_TEXT_CHARS),
      x,
      y,
      width,
      height,
      depth,
      focused: record.focused === true,
      offscreen: record.offscreen === true,
    });
  }
  return elements;
}

/**
 * Chrome line shapes with a title-like prefix.
 *
 * The capture agent reads the window title and walks the UIA tree a moment
 * apart. A page that rewrites its title on a timer can therefore stamp the
 * title read and the title inside the accessibility tree with different
 * numbers. Matching only the exact title misses those lines, which is why a
 * title-only capture could still split rows.
 *
 * These shapes are only chrome when their prefix is consistent with the
 * captured title. A page may legitimately contain a body line like
 * "Reference: https://example.com/a" or "Status - Brave"; those must stay in
 * the identity text and split rows when they change. Prefer a false split over
 * a false merge.
 */
const TITLE_BAR_LINE = /^(.{1,300}) - (?:Brave|Google Chrome|Chromium|Microsoft Edge|Firefox|Safari|Arc|Opera|Vivaldi)$/i;
const TAB_MEMORY_LINE = /^(.{1,300}) - Memory usage - [\d.,]+ (?:B|KB|MB|GB|TB)$/i;
const DOCUMENT_TITLE_URL_LINE = /^(.{1,300}):\s*https?:\/\/\S+$/i;

/** Drop a trailing title counter so "Report 3" and "Report 4" share a stem. */
function titleStem(value: string): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  const withoutTrailingStamp = normalized.replace(/[\s.:#-]*\d{1,6}$/, "").trim();
  return (withoutTrailingStamp || normalized).toLowerCase();
}

/**
 * True when `prefix` reads like the captured document/window title, tolerating
 * a title stamp that changed between the window-title read and the UIA walk.
 * Exact stem equality only: no arbitrary "starts with" matching, so unrelated
 * body lines cannot be mistaken for chrome.
 */
function isTitleConsistentPrefix(prefix: string, candidates: string[]): boolean {
  const clean = prefix.replace(/\s+/g, " ").trim();
  if (clean.length < 8 || clean.length > 300) return false;
  const stem = titleStem(clean);
  if (stem.length < 6) return false;
  return candidates.some((candidate) => titleStem(candidate) === stem);
}

function isChromeWithTitlePrefix(line: string, candidates: string[]): boolean {
  if (candidates.length === 0) return false;
  const matches: Array<RegExpMatchArray | null> = [
    TITLE_BAR_LINE.exec(line),
    TAB_MEMORY_LINE.exec(line),
    DOCUMENT_TITLE_URL_LINE.exec(line),
  ];
  for (const match of matches) {
    if (match && isTitleConsistentPrefix(match[1] ?? "", candidates)) return true;
  }
  return false;
}

/**
 * Remove window and tab title lines from captured content.
 *
 * Exported so the eval harness can ablate the same normalization the write path
 * uses instead of re-implementing it. Behavior is unchanged for production.
 */
export function stripWindowTitleLines(content: string, title: string): string {
  if (!content) return content;
  const normalize = (value: string): string => value.replace(/\s+/g, " ").trim();
  const base = normalize(title);
  const withoutBrowser = normalize(
    title.replace(/\s+-\s+(Brave|Google Chrome|Chromium|Microsoft Edge|Firefox|Safari|Arc|Opera|Vivaldi)$/i, ""),
  );
  const candidates = [base, withoutBrowser].filter((value, index, all) => value.length >= 12 && all.indexOf(value) === index);

  const kept: string[] = [];
  for (const raw of content.split(/\r?\n/)) {
    const line = normalize(raw);
    if (isChromeWithTitlePrefix(line, candidates)) continue;
    const titleLine = candidates.some((candidate) => {
      if (line === candidate) return true;
      if (candidate.startsWith(line) && line.length >= 12) return true;
      if (!line.startsWith(candidate)) return false;
      if (line.length - candidate.length <= 40) return true;
      // Chromium exposes the page Document's accessible name as
      // "<document title>: <url>". That line is chrome, changes whenever the
      // title changes, and exceeds the 40-char title allowance because of the
      // URL. Dropping it here keeps title-only churn out of the identity hash;
      // the URL is stored and indexed separately.
      const remainder = normalize(line.slice(candidate.length));
      return /^:\s*https?:\/\/\S+$/i.test(remainder);
    });
    if (!titleLine) kept.push(raw);
  }
  return kept.join("\n");
}

function normalizeTrust(value: unknown): Trust {
  return value === "user" || value === "assistant" ? value : "untrusted";
}

function normalizeCapturedAt(value: unknown, now: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return now;
  return Math.min(Math.floor(value), now);
}

function isLoopbackHost(host: string | null): boolean {
  if (!host) return false;
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "0.0.0.0";
}

const SYSTEM_UI_APPS = new Set(["lockapp", "logonui", "windows security", "consentui", "useraccountcontrol"]);

function isBlacklisted(
  app: string,
  domain: string | null,
  url: string | null,
  title: string,
  config: SeenConfig,
): boolean {
  const appLower = app.toLowerCase();
  // Lock screen and credential UI are system surfaces, never user memory.
  if (SYSTEM_UI_APPS.has(appLower)) return true;
  for (const entry of config.capture.blacklistApps ?? []) {
    const needle = String(entry ?? "").trim().toLowerCase();
    if (needle && appLower.includes(needle)) return true;
  }
  if (isSelfCaptureMetadata(url, title, config.port)) return true;
  if (!domain) return false;
  for (const entry of config.capture.blacklistDomains ?? []) {
    const needle = cleanDomain(entry);
    if (!needle) continue;
    if (domain === needle || domain.endsWith(`.${needle}`)) return true;
  }
  return false;
}

// ---------------------------------------------------------- near duplicates

const NEAR_DUP_WINDOW_SEC = 30 * 60;
const NEAR_DUP_CANDIDATES = 24;
const NEAR_DUP_MAX_CHANGED = 4;
const NEAR_DUP_MAX_LINE = 120;

export const VOLATILE_LINE =
  /(?:\b\d+(?:\.\d+)?\s*(?:ms|s|sec|secs|m|min|mins|h|hr|hrs|MB|GB|KB|TB|%)\b|\b\d{1,2}:\d{2}(?::\d{2})?\b|\b[\d,]+\s+(?:views?|likes?|subscribers?|unread|notifications?|items?)\b|\b(?:memory|usage|cpu|elapsed|loading|updated)\b)/i;

function compareLine(line: string): string {
  return line.replace(/\s+/g, " ").trim();
}

/** Exported for the eval ablation; the write path behavior is unchanged. */
export function changedLines(previous: string, next: string): string[] | null {
  const a = previous.split(/\r?\n/).map(compareLine).filter(Boolean);
  const b = next.split(/\r?\n/).map(compareLine).filter(Boolean);
  if (Math.abs(a.length - b.length) > NEAR_DUP_MAX_CHANGED) return null;
  const counts = new Map<string, number>();
  for (const line of a) counts.set(line, (counts.get(line) ?? 0) + 1);
  for (const line of b) counts.set(line, (counts.get(line) ?? 0) - 1);
  const changed: string[] = [];
  for (const [line, count] of counts) {
    if (count === 0) continue;
    changed.push(line);
    if (changed.length > NEAR_DUP_MAX_CHANGED) return null;
  }
  return changed.length > 0 ? changed : null;
}

/**
 * A frame that differs only by short volatile chrome (a timer, memory usage,
 * a view counter) is the same moment. Long or substantive changed lines are
 * always a new frame.
 */
/** Exported for the eval ablation; the write path behavior is unchanged. */
export function isVolatileNearDuplicate(previous: string, next: string): boolean {
  const changed = changedLines(previous, next);
  if (!changed) return false;
  return changed.every((line) => line.length <= NEAR_DUP_MAX_LINE && VOLATILE_LINE.test(line));
}

function findNearDuplicate(
  db: DB,
  surface: string,
  content: string,
  now: number,
): Record<string, unknown> | null {
  const rows = db
    .query(
      `SELECT * FROM frames
       WHERE surface = ? AND app <> 'Seen' AND last_seen_at >= ?
       ORDER BY last_seen_at DESC LIMIT ?`,
    )
    .all(surface, now - NEAR_DUP_WINDOW_SEC, NEAR_DUP_CANDIDATES) as Record<string, unknown>[];
  for (const row of rows) {
    if (isVolatileNearDuplicate(String(row.content ?? ""), content)) return row;
  }
  return null;
}

function normalizeFrame(frame: CaptureFrame, now: number): NormalizedFrame {
  const app = cleanLabel(frame?.app, MAX_APP_CHARS) || "Unknown";
  const title = cleanLabel(frame?.windowTitle, MAX_TITLE_CHARS);
  const url = normalizeUrl(typeof frame?.url === "string" ? frame.url : null);
  const domain = cleanDomain(frame?.domain ?? null) ?? cleanDomain(url);
  const focused = frame?.focused ?? null;
  const rawContent = typeof frame?.content === "string" ? frame.content : "";
  const rawBody = typeof frame?.body === "string" && frame.body.trim() ? frame.body : rawContent;
  const content = rawContent.trim() ? rawContent : rawBody;

  return {
    app,
    title: title.slice(0, MAX_TITLE_CHARS),
    url: url ? url.slice(0, MAX_URL_CHARS) : null,
    domain,
    surface: surfaceFor(app, domain),
    trust: normalizeTrust(frame?.trust),
    content,
    body: rawBody,
    focusedName: cleanLabel(focused?.name, MAX_FOCUS_NAME_CHARS) || null,
    focusedRole: cleanLabel(focused?.role, MAX_FOCUS_ROLE_CHARS) || null,
    focusedPath: cleanFocusPath(focused?.path),
    capturedAt: normalizeCapturedAt(frame?.capturedAt, now),
    elements: normalizeElements(frame?.elements),
  };
}

function creditTimeLedger(
  db: DB,
  app: string,
  domain: string | null,
  title: string,
  now: number,
  seconds: number,
): void {
  if (!(seconds > 0)) return;
  const hourTs = Math.floor(now / 3600) * 3600;
  db.query(
    `INSERT INTO time_ledger(hour_ts, app, domain, title, seconds)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(hour_ts, app, domain, title) DO UPDATE SET seconds = seconds + excluded.seconds`,
  ).run(hourTs, app, domain ?? "", title, seconds);
}

function addToWorkingMemory(db: DB, frameId: string, now: number): void {
  db.query("INSERT OR IGNORE INTO working_memory(frame_id, added_at, relevance) VALUES (?, ?, 1.0)").run(
    frameId,
    now,
  );
  const row = db.query("SELECT COUNT(*) AS n FROM working_memory").get() as { n: number };
  const excess = Number(row.n) - WORKING_MEMORY_CAP;
  if (excess <= 0) return;
  db.query(
    `DELETE FROM working_memory WHERE wm_id IN (
       SELECT wm_id FROM working_memory
       ORDER BY relevance ASC, added_at ASC, wm_id ASC
       LIMIT ?
     )`,
  ).run(excess);
}

function touchCaptureAgent(
  db: DB,
  clientId: string,
  app: string,
  platform: string | null,
  now: number,
): void {
  db.query(
    `INSERT INTO capture_agents(client_id, first_seen_at, last_seen_at, frames, last_app, platform)
     VALUES (?, ?, ?, 1, ?, ?)
     ON CONFLICT(client_id) DO UPDATE SET
       last_seen_at = excluded.last_seen_at,
       frames = capture_agents.frames + 1,
       last_app = excluded.last_app,
       platform = COALESCE(excluded.platform, capture_agents.platform)`,
  ).run(clientId, now, now, app, platform);
}

/** Credit one sighting to its current hour. Seconds also move to the time ledger. */
function recordActivity(db: DB, frameId: string, now: number, seconds: number): void {
  if (seconds <= 0) seconds = 0;
  const hourTs = Math.floor(now / 3600) * 3600;
  db.query(
    `INSERT INTO activity_events(hour_ts, frame_id, first_seen_at, last_seen_at, seconds, sightings)
     VALUES (?, ?, ?, ?, ?, 1)
     ON CONFLICT(hour_ts, frame_id) DO UPDATE SET
       last_seen_at = MAX(last_seen_at, excluded.last_seen_at),
       seconds = seconds + excluded.seconds,
       sightings = sightings + 1`,
  ).run(hourTs, frameId, now, now, seconds);
}

function captureSliceSec(config: SeenConfig): number {
  const interval = Number(config.capture.intervalMs) || 8000;
  return Math.min(MAX_LEDGER_SLICE_SEC, Math.max(1, interval / 1000));
}

function durationDeltaSec(config: SeenConfig, lastSeenAt: number, now: number): number {
  const elapsed = Math.max(0, now - lastSeenAt);
  const interval = Number(config.capture.intervalMs) || 8000;
  const cap = Math.min(
    MAX_DURATION_DELTA_SEC,
    Math.max((interval / 1000) * 2, MIN_DURATION_DELTA_SEC),
  );
  return Math.min(elapsed, cap);
}

function ignored(ignoredReason: NonNullable<IngestResult["ignored"]>): IngestResult {
  return {
    frameId: "",
    inserted: false,
    updated: false,
    sightingCount: 0,
    durationS: 0,
    redactions: 0,
    ignored: ignoredReason,
  };
}

/**
 * Ingest one accessibility frame.
 *
 * Empty input, paused capture and blacklisted surfaces produce no row. All
 * writes for an accepted frame happen in one transaction.
 */
export function ingestFrame(
  db: DB,
  config: SeenConfig,
  frame: CaptureFrame,
  opts: { now?: number; clientId?: string; platform?: string } = {},
): IngestResult {
  if (isCapturePaused(db)) return ignored("paused");

  const now = Math.floor(typeof opts.now === "number" && Number.isFinite(opts.now) ? opts.now : nowSec());
  const normalized = normalizeFrame(frame, now);

  // Chat folds and CLI notes are explicit user content, not screen capture,
  // and must not be hidden by the capture app blacklist ("Seen" is blacklisted
  // by default). Screen frames stay behind the blacklist.
  const isExplicitContent =
    frame?.source === "chat" || frame?.source === "cli" || normalized.trust === "user";
  if (!isExplicitContent && isBlacklisted(normalized.app, normalized.domain, normalized.url, normalized.title, config)) {
    return ignored("blacklisted");
  }
  if (!isExplicitContent && isPasswordRole(normalized.focusedRole)) {
    return ignored("secure_input");
  }
  if (!normalized.content.trim()) return ignored("empty");

  const maxChars = Math.max(2, Math.floor(Number(config.capture.maxContentChars) || 80000));

  // Redact first, then cap: a truncated secret would otherwise lose the suffix
  // that makes it recognizable.
  const redactionOn = config.redactionEnabled !== false;
  const contentSource = normalized.content.slice(0, maxChars * 2);
  const bodySource = normalized.body.slice(0, maxChars * 2);
  const contentRedaction = redactionOn ? redactText(contentSource) : { text: contentSource, count: 0, types: [] };
  const bodyRedaction = redactionOn ? redactText(bodySource) : { text: bodySource, count: 0, types: [] };
  let redactions = Math.max(contentRedaction.count, bodyRedaction.count);
  let sensitive = contentRedaction.count > 0 || bodyRedaction.count > 0;

  // The URL field is stored and indexed separately, so it gets the same
  // treatment as the page text. A tokenized callback URL is still a secret.
  if (redactionOn && normalized.url) {
    const urlRedaction = redactText(normalized.url);
    if (urlRedaction.count > 0) {
      // A URL redaction that consumed the whole string (user:password@) is no
      // longer a URL; keep the masked domain and drop the unusable value.
      normalized.url = /^https?:\/\//.test(urlRedaction.text) ? urlRedaction.text : null;
      redactions += urlRedaction.count;
      sensitive = true;
    }
  }

  // The control map is a second copy of screen text. The agent pre-redacts it,
  // but a local client can post anything, so the daemon applies the same rule
  // bank before geometry reaches disk.
  let elements = normalized.elements;
  if (elements && redactionOn) {
    let elementRedactions = 0;
    elements = elements.map((element) => {
      const name = redactText(element.name ?? "");
      const value = redactText(element.value ?? "");
      elementRedactions += name.count + value.count;
      return {
        ...element,
        name: truncate(name.text, MAX_ELEMENT_TEXT_CHARS),
        value: truncate(value.text, MAX_ELEMENT_TEXT_CHARS),
      };
    });
    if (elementRedactions > 0) {
      redactions += elementRedactions;
      sensitive = true;
    }
  }

  const redactedContent = stripWindowTitleLines(truncate(contentRedaction.text, maxChars), normalized.title);
  const redactedBody = truncate(bodyRedaction.text, maxChars);

  const frameClientId = cleanLabel(frame?.clientId, MAX_APP_CHARS);
  const clientId = opts.clientId ?? (frameClientId || "local");
  const platform = opts.platform ?? null;
  const firstSlice = isExplicitContent ? 0 : captureSliceSec(config);

  const result = db.transaction((): IngestResult => {
    // Chat folds and CLI notes are not screen chrome, so they never teach or
    // use the boilerplate profile.
    const stripEnabled = config.capture.boilerplateEnabled && !isExplicitContent;
    const stripped = stripEnabled
      ? stripBoilerplate(db, normalized.surface, redactedContent, {
          minFrames: DEFAULT_MIN_FRAMES,
          frequency: DEFAULT_FREQUENCY,
        })
      : { content: redactedContent, stripped: 0 };
    const content = stripped.content;
    if (!content.trim()) return ignored("empty");

    // Identity is the text that will actually be stored, not the raw tree.
    // That keeps volatile chrome out of the hash and merges focus-only moves.
    // UIA geometry never feeds the hash: it is evidence attached to the moment,
    // so a control map that changes while the text does not is still one row.
    const contentHash = sha256Hex(`${normalized.surface}${HASH_SEPARATOR}${content}`);

    let existing = db.query("SELECT * FROM frames WHERE content_hash = ?").get(contentHash) as Record<
      string,
      unknown
    > | null;
    if (!existing && !isExplicitContent) {
      existing = findNearDuplicate(db, normalized.surface, content, now);
    }

    if (existing) {
      const frameId = String(existing.frame_id);
      const lastSeenAt = Number(existing.last_seen_at ?? now);
      const delta = isExplicitContent ? 0 : durationDeltaSec(config, lastSeenAt, now);
      const sightingCount = Number(existing.sighting_count ?? 1) + 1;
      const durationS = Number(existing.duration_s ?? 0) + delta;
      const nextLastSeen = Math.max(lastSeenAt, now);

      const nextTitle = normalized.title || String(existing.window_title ?? "");
      const nextUrl = normalized.url ?? (existing.url as string | null) ?? null;
      const nextDomain = normalized.domain ?? (existing.domain as string | null) ?? null;
      const nextFocusedName = normalized.focusedName ?? (existing.focused_name as string | null) ?? null;
      const nextFocusedRole = normalized.focusedRole ?? (existing.focused_role as string | null) ?? null;
      const nextFocusedPath =
        normalized.focusedPath.length > 0
          ? JSON.stringify(normalized.focusedPath)
          : ((existing.focused_path as string | null) ?? null);

      db.query(
        `UPDATE frames SET
           last_seen_at = ?, sighting_count = ?, duration_s = ?,
           window_title = ?, url = ?, domain = ?,
           focused_name = ?, focused_role = ?, focused_path = ?,
           sensitive = ?
         WHERE frame_id = ?`,
      ).run(
        nextLastSeen,
        sightingCount,
        durationS,
        nextTitle,
        nextUrl,
        nextDomain,
        nextFocusedName,
        nextFocusedRole,
        nextFocusedPath,
        sensitive || Number(existing.sensitive ?? 0) === 1 ? 1 : 0,
        frameId,
      );

      // Keep the first control map for a moment. Re-sightings are frequent and
      // rewriting up to 200 geometry rows every capture would grow write-ahead
      // logs for no memory benefit. A frame at first capture with no geometry
      // (old agent) can still fill it in once a newer frame carries one.
      if (elements !== null && elements.length > 0) {
        const existingElements = db
          .query("SELECT COUNT(*) AS n FROM frame_elements WHERE frame_id = ?")
          .get(frameId) as { n: number };
        if (Number(existingElements.n) === 0) {
          replaceFrameElements(db, frameId, elements);
        }
      }

      if (!isExplicitContent) {
        creditTimeLedger(db, normalized.app, nextDomain, nextTitle, now, delta);
        recordActivity(db, frameId, now, delta);
        touchCaptureAgent(db, clientId, normalized.app, platform, now);
      }

      return {
        frameId,
        inserted: false,
        updated: true,
        sightingCount,
        durationS,
        redactions,
      };
    }

    // Learn from distinct inserted frames only. Counting re-sightings would
    // let one idle screen teach its own body as chrome.
    if (stripEnabled) {
      learnBoilerplate(db, normalized.surface, redactedContent, now);
    }

    const frameId = newId("frame");
    const focusedPathJson =
      normalized.focusedPath.length > 0 ? JSON.stringify(normalized.focusedPath) : null;

    db.query(
      `INSERT INTO frames(
         frame_id, content, body, body_v, app, window_title, url, domain,
         captured_at, last_seen_at, duration_s, sighting_count,
         focused_name, focused_role, focused_path, content_hash, surface,
         trust, sensitive, schema_v
       ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, 1)`,
    ).run(
      frameId,
      content,
      redactedBody,
      normalized.app,
      normalized.title,
      normalized.url,
      normalized.domain,
      normalized.capturedAt,
      now,
      firstSlice,
      normalized.focusedName,
      normalized.focusedRole,
      focusedPathJson,
      contentHash,
      normalized.surface,
      normalized.trust,
      sensitive ? 1 : 0,
    );

    if (elements !== null && elements.length > 0) {
      replaceFrameElements(db, frameId, elements);
    }

    if (!isExplicitContent) {
      addToWorkingMemory(db, frameId, now);
      creditTimeLedger(db, normalized.app, normalized.domain, normalized.title, now, firstSlice);
      recordActivity(db, frameId, now, firstSlice);
      touchCaptureAgent(db, clientId, normalized.app, platform, now);
    }

    return {
      frameId,
      inserted: true,
      updated: false,
      sightingCount: 1,
      durationS: firstSlice,
      redactions,
    };
  })();

  return result;
}

/** Ingest a batch. Each frame keeps its own transaction so one bad frame does not lose the rest. */
export function ingestFrames(
  db: DB,
  config: SeenConfig,
  frames: CaptureFrame[],
  opts: { now?: number; clientId?: string; platform?: string } = {},
): IngestResult[] {
  return frames.map((frame) => ingestFrame(db, config, frame, opts));
}
