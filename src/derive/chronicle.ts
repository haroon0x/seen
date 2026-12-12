import type {
  Chronicle,
  ChronicleLevel,
} from "@shared/types";
import type { SeenConfig } from "../config";
import type { LLMClient } from "../llm/types";
import { LLMError, estimateTokens } from "../llm/types";
import { recordLlmUsage } from "../llm/usage";
import {
  recordEvent,
  rowToChronicle,
  rowToFrame,
  type DB,
} from "../db";
import {
  clamp,
  excerpt,
  newId,
  nowSec,
  truncate,
  uniqueBy,
} from "../core/util";
import {
  dateKey,
  hourKey,
  parsePeriodKey,
  periodKey as periodKeyForDate,
  periodLabel,
  periodRange,
  timeLabel,
} from "../core/time";
import {
  chronicleMessages,
  type ChronicleChildSummary,
  type ChronicleEvidenceItem,
} from "./prompts";

const LEVEL_VALUES: ChronicleLevel[] = ["hour", "day", "week", "month", "year"];
const HOUR_FRAME_CAP = 120;
const DAY_FALLBACK_FRAME_CAP = 160;
const HIGHER_FALLBACK_FRAME_CAP = 120;
const MAX_CHRONICLE_FRAME_IDS = 600;

function isChronicleLevel(value: string): value is ChronicleLevel {
  return (LEVEL_VALUES as string[]).includes(value);
}

function childLevelFor(level: ChronicleLevel): ChronicleLevel | null {
  switch (level) {
    case "day":
      return "hour";
    case "week":
      return "day";
    case "month":
      return "day";
    case "year":
      return "month";
    case "hour":
      return null;
  }
}

function stepChildDate(level: ChronicleLevel, date: Date): void {
  switch (level) {
    case "hour":
      date.setHours(date.getHours() + 1);
      return;
    case "day":
      date.setDate(date.getDate() + 1);
      return;
    case "week":
      date.setDate(date.getDate() + 7);
      return;
    case "month":
      date.setMonth(date.getMonth() + 1);
      return;
    case "year":
      date.setFullYear(date.getFullYear() + 1);
      return;
  }
}

function childPeriodKeys(level: ChronicleLevel, startTs: number, endTs: number): string[] {
  const keys: string[] = [];
  const date = new Date(startTs * 1000);
  let guard = 0;
  while (date.getTime() < endTs * 1000 && guard < 400) {
    keys.push(periodKeyForDate(level, date));
    stepChildDate(level, date);
    guard += 1;
  }
  return keys;
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.filter((value) => Boolean(value)))];
}

function loadFrames(db: DB, start: number, end: number, cap: number): ReturnType<typeof rowToFrame>[] {
  const rows = db
    .query(
      "SELECT * FROM frames WHERE captured_at >= ? AND captured_at < ? ORDER BY captured_at DESC LIMIT ?",
    )
    .all(start, end, Math.max(1, cap)) as Record<string, unknown>[];
  return rows.map(rowToFrame).reverse();
}

function loadFrameIds(db: DB, start: number, end: number, cap: number): string[] {
  const rows = db
    .query(
      "SELECT frame_id FROM frames WHERE captured_at >= ? AND captured_at < ? ORDER BY captured_at DESC LIMIT ?",
    )
    .all(start, end, Math.max(1, cap)) as Array<{ frame_id: string }>;
  return rows.map((row) => String(row.frame_id));
}

function loadChildChronicles(
  db: DB,
  childLevel: ChronicleLevel,
  keys: string[],
): Chronicle[] {
  if (keys.length === 0) return [];
  const placeholders = keys.map(() => "?").join(",");
  const rows = db
    .query(
      `SELECT * FROM chronicle WHERE level = ? AND period_key IN (${placeholders}) AND length(trim(summary_text)) > 0`,
    )
    .all(childLevel, ...keys) as Record<string, unknown>[];
  const byKey = new Map<string, Chronicle>();
  for (const row of rows) byKey.set(String(row.period_key), rowToChronicle(row));
  return keys.map((key) => byKey.get(key)).filter((row): row is Chronicle => Boolean(row));
}

interface EvidenceBundle {
  frames: ReturnType<typeof rowToFrame>[];
  children: Chronicle[];
  frameIds: string[];
}

function collectEvidence(db: DB, level: ChronicleLevel, start: number, end: number): EvidenceBundle {
  const childLevel = childLevelFor(level);
  if (childLevel) {
    const keys = childPeriodKeys(childLevel, start, end);
    const children = loadChildChronicles(db, childLevel, keys);
    if (children.length > 0) {
      let frameIds = uniqueStrings(children.flatMap((child) => child.frameIds));
      if (frameIds.length === 0) frameIds = loadFrameIds(db, start, end, MAX_CHRONICLE_FRAME_IDS);
      return {
        frames: [],
        children,
        frameIds: frameIds.slice(-MAX_CHRONICLE_FRAME_IDS),
      };
    }
  }
  const cap =
    level === "day" ? DAY_FALLBACK_FRAME_CAP : level === "hour" ? HOUR_FRAME_CAP : HIGHER_FALLBACK_FRAME_CAP;
  const frames = loadFrames(db, start, end, cap);
  return {
    frames,
    children: [],
    frameIds: frames.map((frame) => frame.frameId),
  };
}

function firstSummaryLine(text: string): string {
  const line = text
    .split("\n")
    .map((candidate) => candidate.trim())
    .find((candidate) => Boolean(candidate));
  if (!line) return "";
  return truncate(line.replace(/^[-*#>\s]+/, "").trim(), 220);
}

function extractiveSummary(bundle: EvidenceBundle): string {
  if (bundle.children.length > 0) {
    const bullets = bundle.children
      .map((child) => firstSummaryLine(child.summaryText))
      .filter((line) => Boolean(line))
      .slice(0, 6);
    if (bullets.length > 0) return bullets.map((line) => `- ${line}`).join("\n");
  }
  if (bundle.frames.length === 0) return "No captured activity for this period.";

  const appCounts = new Map<string, number>();
  let earliest = Number.POSITIVE_INFINITY;
  let latest = 0;
  for (const frame of bundle.frames) {
    const app = frame.app.trim() || "unknown app";
    appCounts.set(app, (appCounts.get(app) ?? 0) + 1);
    earliest = Math.min(earliest, frame.capturedAt);
    latest = Math.max(latest, frame.capturedAt);
  }
  const topApps = [...appCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const titles = uniqueBy(
    bundle.frames.map((frame) => frame.windowTitle.trim()).filter((title) => Boolean(title)),
    (title) => title.toLowerCase(),
  ).slice(0, 3);
  const snippets = bundle.frames
    .map((frame) => excerpt(frame.content, 160))
    .filter((text) => Boolean(text))
    .slice(0, 2);

  const bullets = [
    `- ${bundle.frames.length} captured frames across ${appCounts.size} apps from ${timeLabel(earliest)} to ${timeLabel(latest)}.`,
    `- Most active: ${topApps.map(([app, count]) => `${app} (${count})`).join(", ")}.`,
  ];
  if (titles.length > 0) bullets.push(`- Windows in view: ${titles.join("; ")}.`);
  for (const snippet of snippets) bullets.push(`- ${snippet}`);
  return bullets.slice(0, 6).join("\n");
}

function cleanSummary(raw: string): string {
  let text = raw.trim();
  const fenced = /^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n```$/.exec(text);
  if (fenced?.[1]) text = fenced[1].trim();
  text = text.replace(/^summary\s*:\s*/i, "").trim();
  return text;
}

function evidenceForPrompt(bundle: EvidenceBundle): ChronicleEvidenceItem[] {
  return bundle.frames.map((frame) => ({
    frameId: frame.frameId,
    capturedAt: frame.capturedAt,
    app: frame.app,
    windowTitle: frame.windowTitle,
    url: frame.url,
    content: frame.content,
  }));
}

function childSummariesForPrompt(bundle: EvidenceBundle): ChronicleChildSummary[] {
  return bundle.children.map((child) => ({
    chronicleId: child.chronicleId,
    level: child.level,
    periodKey: child.periodKey,
    summaryText: child.summaryText,
  }));
}

export function getChronicle(db: DB, level: ChronicleLevel, periodKey: string): Chronicle | null {
  const row = db
    .query("SELECT * FROM chronicle WHERE level = ? AND period_key = ?")
    .get(level, periodKey) as Record<string, unknown> | null;
  return row ? rowToChronicle(row) : null;
}

/**
 * Rows generated in the given window. This is the build-time window, not the
 * period the summaries describe.
 */
export function listChroniclesBetween(db: DB, fromTs: number, toTs: number): Chronicle[] {
  const rows = db
    .query("SELECT * FROM chronicle WHERE generated_at >= ? AND generated_at <= ? ORDER BY generated_at ASC")
    .all(fromTs, toTs) as Record<string, unknown>[];
  return rows.map(rowToChronicle);
}

export async function generateChronicle(
  db: DB,
  config: SeenConfig,
  llm: LLMClient,
  level: ChronicleLevel,
  periodKey: string,
  opts: { force?: boolean; now?: number } = {},
): Promise<Chronicle> {
  if (!isChronicleLevel(level)) throw new Error(`Unknown chronicle level: ${String(level)}`);
  const canonicalKey = periodKeyForDate(level, parsePeriodKey(level, periodKey));
  if (canonicalKey !== periodKey) throw new Error(`Invalid ${level} period key: ${periodKey}`);
  const range = periodRange(level, periodKey);
  const now = opts.now ?? nowSec();
  const existing = getChronicle(db, level, periodKey);
  if (existing && !opts.force && !existing.isDirty) return existing;

  const bundle = collectEvidence(db, level, range.start, range.end);
  const label = periodLabel(level, periodKey);
  let summaryText: string;
  let modelUsed: string;
  let errorText: string | null = null;

  if (llm.configured) {
    const startedAt = performance.now();
    try {
      const result = await llm.chat(
        chronicleMessages({
          level,
          periodKey,
          label,
          frames: evidenceForPrompt(bundle),
          children: childSummariesForPrompt(bundle),
        }),
        {
          model: config.llm.backgroundModel,
          temperature: config.llm.temperature,
          maxOutputTokens: clamp(config.llm.maxOutputTokens, 256, 1200),
          reasoningEffort: config.llm.provider === "opencode-go" ? "none" : undefined,
          purpose: "chronicle",
        },
      );
      summaryText = cleanSummary(result.text);
      if (!summaryText) {
        throw new LLMError("invalid_response", "The model returned an empty chronicle summary");
      }
      modelUsed = result.model || config.llm.backgroundModel || "model";
      recordLlmUsage(db, {
        kind: "chronicle",
        model: modelUsed,
        usage: result.usage,
        latencyMs: performance.now() - startedAt,
        ok: true,
      });
    } catch (error) {
      recordLlmUsage(db, {
        kind: "chronicle",
        model: config.llm.backgroundModel,
        latencyMs: performance.now() - startedAt,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
      errorText = truncate(error instanceof Error ? error.message : String(error), 300);
      summaryText = extractiveSummary(bundle);
      modelUsed = "extractive";
    }
  } else {
    summaryText = extractiveSummary(bundle);
    modelUsed = "extractive";
  }

  const chronicleId = existing?.chronicleId ?? newId("chron");
  const frameIds = uniqueStrings(bundle.frameIds).slice(-MAX_CHRONICLE_FRAME_IDS);
  const childIds = bundle.children.map((child) => child.chronicleId);
  const tokenCount = estimateTokens(summaryText);

  db.query(
    `INSERT INTO chronicle
      (chronicle_id, level, period_key, summary_text, frame_ids, child_ids, token_count, generated_at, model_used, is_dirty, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
     ON CONFLICT(level, period_key) DO UPDATE SET
       summary_text = excluded.summary_text,
       frame_ids = excluded.frame_ids,
       child_ids = excluded.child_ids,
       token_count = excluded.token_count,
       generated_at = excluded.generated_at,
       model_used = excluded.model_used,
       is_dirty = 0,
       error = excluded.error`,
  ).run(
    chronicleId,
    level,
    periodKey,
    summaryText,
    JSON.stringify(frameIds),
    JSON.stringify(childIds),
    tokenCount,
    now,
    modelUsed,
    errorText,
  );

  const saved = getChronicle(db, level, periodKey);
  if (!saved) throw new Error(`Failed to save chronicle ${level} ${periodKey}`);
  return saved;
}

function hasEvidence(db: DB, level: ChronicleLevel, start: number, end: number): boolean {
  const frame = db
    .query("SELECT 1 AS found FROM frames WHERE captured_at >= ? AND captured_at < ? LIMIT 1")
    .get(start, end) as { found?: number } | null;
  if (frame) return true;
  const child = childLevelFor(level);
  if (!child) return false;
  const keys = childPeriodKeys(child, start, end);
  if (keys.length === 0) return false;
  const placeholders = keys.map(() => "?").join(",");
  const row = db
    .query(
      `SELECT 1 AS found FROM chronicle WHERE level = ? AND period_key IN (${placeholders}) AND length(trim(summary_text)) > 0 LIMIT 1`,
    )
    .get(child, ...keys) as { found?: number } | null;
  return Boolean(row);
}

async function ensureOne(
  db: DB,
  config: SeenConfig,
  llm: LLMClient,
  level: ChronicleLevel,
  key: string,
  now: number,
  counts: { generated: number; skipped: number; errors: number },
): Promise<void> {
  try {
    const existing = getChronicle(db, level, key);
    if (existing && !existing.isDirty) {
      counts.skipped += 1;
      return;
    }
    const range = periodRange(level, key);
    if (!hasEvidence(db, level, range.start, range.end)) {
      counts.skipped += 1;
      return;
    }
    const result = await generateChronicle(db, config, llm, level, key, {
      force: Boolean(existing?.isDirty),
      now,
    });
    if (llm.configured && result.modelUsed === "extractive") {
      counts.errors += 1;
    } else {
      counts.generated += 1;
    }
  } catch (error) {
    counts.errors += 1;
    try {
      recordEvent(db, "chronicle_error", {
        level,
        periodKey: key,
        message: truncate(error instanceof Error ? error.message : String(error), 300),
      });
    } catch {
      // The event log must not break the background pass.
    }
  }
}

function startOfHour(date: Date): Date {
  const copy = new Date(date);
  copy.setMinutes(0, 0, 0);
  return copy;
}

function startOfDay(date: Date): Date {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

/**
 * Generate every completed hour and day that is missing or dirty. Current
 * periods are skipped because they are still accumulating evidence.
 */
export async function ensureChronicles(
  db: DB,
  config: SeenConfig,
  llm: LLMClient,
  opts: { now?: number; maxHours?: number; maxDays?: number } = {},
): Promise<{ generated: number; skipped: number; errors: number }> {
  const now = opts.now ?? nowSec();
  const maxHours = Math.min(24, Math.max(1, Math.floor(opts.maxHours ?? 24)));
  const maxDays = Math.min(7, Math.max(1, Math.floor(opts.maxDays ?? 7)));
  const counts = { generated: 0, skipped: 0, errors: 0 };
  const current = new Date(now * 1000);

  const hourStart = startOfHour(current);
  for (let offset = 1; offset <= maxHours; offset++) {
    const date = new Date(hourStart);
    date.setHours(date.getHours() - offset);
    await ensureOne(db, config, llm, "hour", hourKey(date), now, counts);
  }

  const dayStart = startOfDay(current);
  for (let offset = 1; offset <= maxDays; offset++) {
    const date = new Date(dayStart);
    date.setDate(date.getDate() - offset);
    await ensureOne(db, config, llm, "day", dateKey(date), now, counts);
  }

  return counts;
}
