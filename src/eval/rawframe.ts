/**
 * Raw UIA journal reader for the capture-identity evaluation.
 *
 * A raw journal row is one capture recorded by agent/windows/capture.ps1 with
 * `-RawJournalPath`: the redacted control-view node list plus the CaptureFrame
 * the agent would have posted. Replay rebuilds that frame from the nodes so the
 * daemon ingest path can be fed from raw evidence instead of from the live
 * database.
 *
 * The rebuild is a faithful port of Get-SeenUiaFrame / Get-SeenUiaRawTree in
 * agent/windows/lib.ps1. Tests compare it against the frame recorded at capture
 * time, so a drift in either side fails loudly.
 */

import { readFileSync } from "node:fs";
import type { CaptureFrame, FocusedElement } from "@shared/types";

export interface RawRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RawNode {
  index: number;
  depth: number;
  controlType: string;
  name: string;
  value: string;
  focused: boolean;
  offscreen: boolean;
  rect: RawRect | null;
  className?: string;
  automationId?: string;
}

export interface RawJournalLimits {
  maxNodes?: number;
  maxChars?: number;
  depthCap?: number;
  timeBudgetMs?: number;
}

export interface RawJournalWalk {
  nodeCount?: number;
  nodeCapped?: boolean;
  timedOut?: boolean;
  redactions?: number;
}

export interface RawJournalFocused {
  Name?: string;
  Role?: string;
  Path?: string[];
}

export interface RawJournalRow {
  schemaVersion?: number;
  kind?: string;
  rowId?: string;
  capturedAt: number;
  capturedAtIso?: string;
  captureDurationMs?: number;
  walkDurationMs?: number;
  app: string;
  processId?: number;
  windowTitle: string;
  windowHandle?: string;
  url: string | null;
  domain: string | null;
  isBrowser?: boolean;
  foreground?: Record<string, unknown>;
  limits?: RawJournalLimits;
  walk?: RawJournalWalk;
  focused?: RawJournalFocused | null;
  clipboard?: string;
  nodes: RawNode[];
  frame?: CaptureFrame;
  /** Capture-driver metadata; ignored by replay. */
  _eval?: Record<string, unknown>;
}

export const DEFAULT_MAX_CHARS = 40_000;
const TREE_CHAR_CAP = 40_000;
const HTTP_URL_MAX = 4_096;
const ADDRESS_NAME = /(address|search|url|omni|location)/i;

export class RawJournalError extends Error {}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function normalizeRect(value: unknown): RawRect | null {
  if (!value || typeof value !== "object") return null;
  const r = value as Record<string, unknown>;
  const x = Number(r.x);
  const y = Number(r.y);
  const w = Number(r.w);
  const h = Number(r.h);
  if (![x, y, w, h].every(Number.isFinite)) return null;
  return { x, y, w, h };
}

function normalizeNode(value: unknown, index: number): RawNode {
  if (!value || typeof value !== "object") {
    throw new RawJournalError(`node ${index} is not an object`);
  }
  const n = value as Record<string, unknown>;
  return {
    index: asNumber(n.index, index),
    depth: asNumber(n.depth, 0),
    controlType: asString(n.controlType),
    name: asString(n.name),
    value: asString(n.value),
    focused: n.focused === true,
    offscreen: n.offscreen === true,
    rect: normalizeRect(n.rect),
    className: asString(n.className),
    automationId: asString(n.automationId),
  };
}

/** Parse and validate raw journal JSONL. One bad line fails the whole file. */
export function parseRawJournal(text: string): RawJournalRow[] {
  const rows: RawJournalRow[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]?.trim();
    if (!line) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      throw new RawJournalError(`line ${i + 1} is not JSON: ${(error as Error).message}`);
    }
    rows.push(normalizeRow(parsed, i + 1));
  }
  return rows;
}

export function readRawJournal(file: string): RawJournalRow[] {
  return parseRawJournal(readFileSync(file, "utf8"));
}

function normalizeRow(value: unknown, lineNumber: number): RawJournalRow {
  if (!value || typeof value !== "object") {
    throw new RawJournalError(`line ${lineNumber} is not an object`);
  }
  const row = value as Record<string, unknown>;
  if (!Array.isArray(row.nodes)) {
    throw new RawJournalError(`line ${lineNumber} has no nodes array`);
  }
  const capturedAt = asNumber(row.capturedAt, Number.NaN);
  if (!Number.isFinite(capturedAt) || capturedAt <= 0) {
    throw new RawJournalError(`line ${lineNumber} has no valid capturedAt`);
  }
  if (typeof row.app !== "string" || !row.app) {
    throw new RawJournalError(`line ${lineNumber} has no app`);
  }
  const frame = row.frame && typeof row.frame === "object" ? (row.frame as CaptureFrame) : undefined;
  return {
    schemaVersion: typeof row.schemaVersion === "number" ? row.schemaVersion : undefined,
    kind: asString(row.kind) || undefined,
    rowId: asString(row.rowId) || undefined,
    capturedAt: Math.floor(capturedAt),
    capturedAtIso: asString(row.capturedAtIso) || undefined,
    captureDurationMs: typeof row.captureDurationMs === "number" ? row.captureDurationMs : undefined,
    walkDurationMs: typeof row.walkDurationMs === "number" ? row.walkDurationMs : undefined,
    app: row.app,
    processId: typeof row.processId === "number" ? row.processId : undefined,
    windowTitle: asString(row.windowTitle),
    windowHandle: asString(row.windowHandle) || undefined,
    url: typeof row.url === "string" ? row.url : null,
    domain: typeof row.domain === "string" ? row.domain : null,
    isBrowser: typeof row.isBrowser === "boolean" ? row.isBrowser : undefined,
    foreground:
      row.foreground && typeof row.foreground === "object"
        ? (row.foreground as Record<string, unknown>)
        : undefined,
    limits: row.limits && typeof row.limits === "object" ? (row.limits as RawJournalLimits) : undefined,
    walk: row.walk && typeof row.walk === "object" ? (row.walk as RawJournalWalk) : undefined,
    focused:
      row.focused && typeof row.focused === "object" ? (row.focused as RawJournalFocused) : null,
    clipboard: asString(row.clipboard),
    nodes: row.nodes.map((node, index) => normalizeNode(node, index)),
    frame,
    _eval:
      row._eval && typeof row._eval === "object" ? (row._eval as Record<string, unknown>) : undefined,
  };
}

/** Mirrors ConvertTo-SeenCleanText: drop control chars, collapse whitespace. */
export function cleanRawText(text: string): string {
  if (!text) return "";
  return text
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Mirrors ConvertTo-SeenHttpUrl. Returns null when the value is not a URL. */
export function convertToHttpUrl(raw: string): string | null {
  const value = cleanRawText(raw);
  if (!value || value.length > HTTP_URL_MAX) return null;
  if (value.includes(" ")) return null;
  let candidate: string;
  if (/^https?:\/\//i.test(value)) {
    candidate = value;
  } else if (/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(:[0-9]+)?([/?#].*)?$/i.test(value)) {
    candidate = `https://${value}`;
  } else {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (!parsed.hostname) return null;
  return parsed.href;
}

/** Mirrors Get-SeenDomainFromUrl. */
export function domainFromJournalUrl(url: string | null): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  let host = parsed.hostname.toLowerCase();
  host = host.replace(/\[|\]/g, "");
  host = host.replace(/\.+$/, "");
  if (host.startsWith("www.")) host = host.slice(4);
  return host || null;
}

function nodeText(node: RawNode): string {
  let text = node.name;
  if (node.value) {
    if (!text) text = node.value;
    else if (node.value !== node.name) text = `${node.name}: ${node.value}`;
  }
  return text;
}

export interface ResolvedFrame {
  frame: CaptureFrame;
  /** True when the frame rebuilt from nodes matches the frame recorded at capture time. */
  recordedMatch: boolean | null;
  recordedDiff: string[];
}

/**
 * Rebuild the CaptureFrame the agent would have posted from the raw journal row.
 *
 * Line assembly, dedupe, the 40k tree cap, the maxChars cap, URL candidate
 * selection and clipboard prefixing all mirror the PowerShell agent. The
 * recorded frame is only used for the match report, never as an input.
 */
export function resolveFrame(
  row: RawJournalRow,
  opts: { frameSource?: "raw" | "recorded" } = {},
): ResolvedFrame {
  const frameSource = opts.frameSource ?? "raw";
  const built = buildFrameFromNodes(row);
  const recorded = row.frame;
  const recordedMatch = recorded ? framesEquivalent(built, recorded) : null;
  const recordedDiff = recorded ? diffFrames(built, recorded) : [];
  if (frameSource === "recorded" && recorded) {
    return { frame: recorded, recordedMatch, recordedDiff };
  }
  return { frame: built, recordedMatch, recordedDiff };
}

function normalizeRecordedFocused(
  value: RawJournalFocused | CaptureFrame["focused"] | null | undefined,
): FocusedElement | null {
  if (!value || typeof value !== "object") return null;
  const f = value as Record<string, unknown>;
  const name = asString(f.name) || asString(f.Name);
  const role = asString(f.role) || asString(f.Role);
  const rawPath = f.path ?? f.Path;
  const path = Array.isArray(rawPath)
    ? rawPath.filter((item): item is string => typeof item === "string")
    : [];
  if (!name && !role && path.length === 0) return null;
  return { name: name || null, role: role || null, path };
}

export function buildFrameFromNodes(row: RawJournalRow): CaptureFrame {
  const maxChars = Math.max(2, Math.floor(row.limits?.maxChars ?? DEFAULT_MAX_CHARS));
  const isBrowser = row.isBrowser ?? false;

  const seen = new Set<string>();
  const lines: string[] = [];
  let chars = 0;
  let treeCapped = false;
  for (const node of row.nodes) {
    if (treeCapped) break;
    const text = nodeText(node);
    if (text.length < 2) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const remaining = TREE_CHAR_CAP - chars;
    if (remaining <= 0) {
      treeCapped = true;
      break;
    }
    let kept = text;
    if (kept.length > remaining) {
      kept = kept.slice(0, remaining);
      treeCapped = true;
    }
    lines.push(kept);
    chars += kept.length + 1;
  }

  // The frame path re-caps the collected lines at the configured maxChars.
  const keptLines: string[] = [];
  let cappedChars = 0;
  for (const line of lines) {
    const remaining = maxChars - cappedChars;
    if (remaining <= 0) break;
    const kept = line.length > remaining ? line.slice(0, remaining) : line;
    keptLines.push(kept);
    cappedChars += kept.length + 1;
  }
  let content = keptLines.join("\n").trim();
  const clipboard = cleanRawText(row.clipboard ?? "");
  if (clipboard) {
    content = content ? `Clipboard: ${clipboard}\n${content}` : `Clipboard: ${clipboard}`;
  }
  if (content.length > maxChars) content = content.slice(0, maxChars);
  content = content.trim();

  let url: string | null = null;
  let domain: string | null = null;
  if (isBrowser) {
    const addressCandidates = row.nodes.filter(
      (node) =>
        (node.controlType === "Edit" || node.controlType === "ComboBox") &&
        ADDRESS_NAME.test(node.name) &&
        node.value,
    );
    const documentCandidates = row.nodes.filter(
      (node) => node.controlType === "Document" && node.value && convertToHttpUrl(node.value) !== null,
    );
    for (const node of addressCandidates) {
      const parsed = convertToHttpUrl(node.value);
      if (parsed) {
        url = parsed;
        break;
      }
    }
    if (!url) {
      for (const node of documentCandidates) {
        const parsed = convertToHttpUrl(node.value);
        if (parsed) {
          url = parsed;
          break;
        }
      }
    }
    if (url) domain = domainFromJournalUrl(url);
  }

  const focused = normalizeRecordedFocused(row.frame?.focused ?? row.focused);
  return {
    app: row.app,
    windowTitle: row.windowTitle,
    url: url ?? row.url ?? null,
    domain: domain ?? row.domain ?? null,
    content,
    body: content,
    capturedAt: row.capturedAt,
    focused,
    source: "windows-uia-raw-journal",
    clientId: row.frame?.clientId ?? "eval-corpus",
    trust: "untrusted",
  };
}

function safeString(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function framesEquivalent(a: CaptureFrame, b: CaptureFrame): boolean {
  return (
    safeString(a.app) === safeString(b.app) &&
    safeString(a.windowTitle) === safeString(b.windowTitle) &&
    (a.url ?? null) === (b.url ?? null) &&
    (a.domain ?? null) === (b.domain ?? null) &&
    safeString(a.content) === safeString(b.content) &&
    Number(a.capturedAt) === Number(b.capturedAt)
  );
}

function diffFrames(a: CaptureFrame, b: CaptureFrame): string[] {
  const diff: string[] = [];
  for (const key of ["app", "windowTitle", "url", "domain", "capturedAt"] as const) {
    if (a[key] !== b[key]) diff.push(`${key}: ${JSON.stringify(a[key])} != ${JSON.stringify(b[key])}`);
  }
  if (safeString(a.content) !== safeString(b.content)) {
    const aContent = safeString(a.content);
    const bContent = safeString(b.content);
    diff.push(`content length: ${aContent.length} != ${bContent.length}`);
    const aLines = aContent.split("\n");
    const bLines = bContent.split("\n");
    for (let i = 0; i < Math.max(aLines.length, bLines.length); i += 1) {
      if (aLines[i] === bLines[i]) continue;
      diff.push(`line ${i}: ${JSON.stringify(aLines[i] ?? null)} != ${JSON.stringify(bLines[i] ?? null)}`);
      if (diff.length >= 6) break;
    }
  }
  return diff;
}

/** Stable id for a frame inside a journal file. */
export function frameIdFor(row: RawJournalRow, index: number): string {
  return row.rowId && row.rowId.trim() ? row.rowId.trim() : `frame-${String(index + 1).padStart(4, "0")}`;
}
