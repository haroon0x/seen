/**
 * Builds the unlabeled pair packet for independent labeling.
 *
 * Input is the local raw corpus captured by src/eval/corpus-capture.ts. Output
 * is the committed, aggressively redacted packet under eval/pairs/ plus a
 * redacted corpus manifest under eval/. No labels are produced here, and no
 * pair record carries the measured policy decision.
 *
 * Run: bun src/eval/build-pairs.ts [--corpus /tmp/seen-eval-raw/corpus.frames.jsonl]
 *                                  [--out eval/pairs] [--seed 20261127]
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { redactText } from "../memory/redact";
import { truncate } from "../core/util";
import { resolveFrame, type RawJournalRow } from "./rawframe";
import { mulberry32, shuffled } from "./replay";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const DEFAULT_CORPUS = "/tmp/seen-eval-raw/corpus.frames.jsonl";
const DEFAULT_CAPTURE_SUMMARY = "/tmp/seen-eval-raw/capture-summary.json";
const DEFAULT_REPLAY_DIR = "/tmp/seen-eval-raw/replay";

type CorpusRow = RawJournalRow & {
  _eval: { surfaceId: string; stratum: string; visit: number; sessionIndex: number; order: number };
};

/** Opaque stratum codes shown to the labeler; the mapping lives in STRATA.md. */
const DEFAULT_STRATUM_CODES: Record<string, string> = {
  "timer-only": "s01",
  "counter-only": "s02",
  "title-chrome-only": "s03",
  "focus-only": "s04",
  "substantive-body": "s05",
  "chat-change": "s06",
  "long-page": "s07",
  "short-page": "s08",
  "nested-ui": "s09",
  "repeat-visit": "s10",
};

const MAX_EXCERPT = 200;
const MAX_DIFF_LINE = 160;
const MAX_DIFF_ENTRIES = 6;
const MAX_TITLE = 100;
const MAX_URL = 120;
const MAX_FOCUS = 80;

interface PairRecord {
  pairId: string;
  stratum: string;
  surfaceKey: string;
  app: string;
  domain: string;
  pageHint: string;
  frameA: PairFrame;
  frameB: PairFrame;
  deltaSeconds: number;
  sameVisit: boolean;
  content: PairContent;
}

interface PairFrame {
  corpusIndex: number;
  frameId: string;
  capturedAt: number;
  capturedAtIso: string;
  windowTitle: string;
  url: string;
  focusName: string;
  focusRole: string;
  contentLength: number;
  lineCount: number;
}

interface PairContent {
  equal: boolean;
  hashEqual: boolean;
  changedLineCount: number;
  excerptA: string;
  excerptB: string;
  diff: Array<{ line: number; a: string | null; b: string | null }>;
}

interface CorpusEntry {
  row: CorpusRow;
  index: number;
  surfaceId: string;
  stratum: string;
  visit: number;
  frame: ReturnType<typeof resolveFrame>["frame"];
  hash: string;
}

function redactPacketText(text: string, max: number): string {
  let out = redactText(text).text;
  out = out.replace(/[A-Za-z]:\\[^\s"']+/g, "[PATH]");
  out = out.replace(/\/(?:home|Users|mnt|tmp)\/[^\s"')]+/g, "[PATH]");
  out = out.replace(/\s+/g, " ").trim();
  return truncate(out, max);
}

function isoUtc(seconds: number): string {
  return new Date(seconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function pageHintFor(row: CorpusRow): string {
  // The route was deliberately kept as the one visible non-content hint.
  try {
    const url = new URL(String(row.url ?? "http://x.invalid/"));
    const page = url.pathname.replace(/^\/+/, "");
    return page || "root";
  } catch {
    return "unknown";
  }
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function loadCorpus(file: string): CorpusEntry[] {
  if (!existsSync(file)) {
    throw new Error(
      `corpus not found at ${file}; run: bun src/eval/corpus-capture.ts --out /tmp/seen-eval-raw`,
    );
  }
  const lines = readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim());
  const entries: CorpusEntry[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const row = JSON.parse(lines[index] as string) as CorpusRow;
    const evalMeta = row._eval;
    if (!evalMeta || !evalMeta.surfaceId) throw new Error(`corpus row ${index} has no _eval metadata`);
    const resolved = resolveFrame(row, { frameSource: "raw" });
    if (resolved.recordedMatch === false) {
      throw new Error(`frame rebuild mismatch for corpus row ${index}: ${resolved.recordedDiff.join("; ")}`);
    }
    entries.push({
      row,
      index,
      surfaceId: evalMeta.surfaceId,
      stratum: evalMeta.stratum,
      visit: evalMeta.visit,
      frame: resolved.frame,
      hash: sha256(resolved.frame.content),
    });
  }
  return entries;
}

function pairFrames(a: CorpusEntry, b: CorpusEntry, stratumCode: string): PairRecord {
  const contentA = a.frame.content;
  const contentB = b.frame.content;
  const linesA = contentA.split("\n").map((line) => line.trim()).filter(Boolean);
  const linesB = contentB.split("\n").map((line) => line.trim()).filter(Boolean);
  const diff: PairContent["diff"] = [];
  let changedLineCount = 0;
  const maxLines = Math.max(linesA.length, linesB.length);
  for (let line = 0; line < maxLines; line += 1) {
    const left = linesA[line];
    const right = linesB[line];
    if (left === right) continue;
    changedLineCount += 1;
    if (diff.length < MAX_DIFF_ENTRIES) {
      diff.push({
        line,
        a: left === undefined ? null : redactPacketText(left, MAX_DIFF_LINE),
        b: right === undefined ? null : redactPacketText(right, MAX_DIFF_LINE),
      });
    }
  }
  const focusA = a.frame.focused;
  const focusB = b.frame.focused;
  const frameA: PairFrame = {
    corpusIndex: a.index,
    frameId: String(a.row.rowId ?? `corpus-${a.index + 1}`),
    capturedAt: a.frame.capturedAt ?? a.row.capturedAt,
    capturedAtIso: isoUtc(a.frame.capturedAt ?? a.row.capturedAt),
    windowTitle: redactPacketText(a.frame.windowTitle ?? a.row.windowTitle, MAX_TITLE),
    url: redactPacketText(String(a.frame.url ?? ""), MAX_URL),
    focusName: redactPacketText(String(focusA?.name ?? ""), MAX_FOCUS),
    focusRole: redactPacketText(String(focusA?.role ?? ""), MAX_FOCUS),
    contentLength: contentA.length,
    lineCount: linesA.length,
  };
  const frameB: PairFrame = {
    corpusIndex: b.index,
    frameId: String(b.row.rowId ?? `corpus-${b.index + 1}`),
    capturedAt: b.frame.capturedAt ?? b.row.capturedAt,
    capturedAtIso: isoUtc(b.frame.capturedAt ?? b.row.capturedAt),
    windowTitle: redactPacketText(b.frame.windowTitle ?? b.row.windowTitle, MAX_TITLE),
    url: redactPacketText(String(b.frame.url ?? ""), MAX_URL),
    focusName: redactPacketText(String(focusB?.name ?? ""), MAX_FOCUS),
    focusRole: redactPacketText(String(focusB?.role ?? ""), MAX_FOCUS),
    contentLength: contentB.length,
    lineCount: linesB.length,
  };
  const timestampA = frameA.capturedAt;
  const timestampB = frameB.capturedAt;
  return {
    pairId: "",
    stratum: stratumCode,
    surfaceKey: `${a.frame.app.toLowerCase()}|${(a.frame.domain ?? "").toLowerCase()}`,
    app: a.frame.app,
    domain: a.frame.domain ?? "",
    pageHint: pageHintFor(a.row),
    frameA,
    frameB,
    deltaSeconds: Math.abs(timestampB - timestampA),
    sameVisit: a.visit === b.visit,
    content: {
      equal: contentA === contentB,
      hashEqual: a.hash === b.hash,
      changedLineCount,
      excerptA: redactPacketText(contentA, MAX_EXCERPT),
      excerptB: redactPacketText(contentB, MAX_EXCERPT),
      diff,
    },
  };
}

function hashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Deterministic, visit-aware cap. Within-visit and cross-visit pairs are
 * sampled proportionally so the repeat-visit stratum keeps both kinds.
 */
function samplePairs(pairs: PairRecord[], limit: number, seed: number): PairRecord[] {
  if (pairs.length <= limit) return pairs;
  const within = pairs.filter((pair) => pair.sameVisit);
  const cross = pairs.filter((pair) => !pair.sameVisit);
  const crossTarget = Math.min(cross.length, Math.round((cross.length / pairs.length) * limit));
  const withinTarget = limit - crossTarget;
  const pickedWithin = shuffled(within, seed ^ 0x51ed270b).slice(0, withinTarget);
  const pickedCross = shuffled(cross, seed ^ 0x2545f491).slice(0, crossTarget);
  return [...pickedWithin, ...pickedCross];
}

export interface PairBuildResult {
  pairs: PairRecord[];
  counts: {
    pairs: number;
    frames: number;
    surfaces: number;
    byStratum: Record<string, { code: string; pairs: number; frames: number }>;
    bySurface: Record<string, { frames: number; pairs: number; stratum: string; app: string; domain: string }>;
  };
  packets: {
    pairsFile: string;
    templateFile: string;
    strataFile: string;
    manifestFile: string;
  };
}

export function buildPairs(opts: {
  corpusFile?: string;
  outDir?: string;
  manifestFile?: string;
  captureSummaryFile?: string;
  replayDir?: string;
  seed?: number;
  stratumCodes?: Record<string, string>;
  maxPairsPerSurface?: number;
  strataFileName?: string;
  packetDirLabel?: string;
  commands?: Record<string, string>;
}): PairBuildResult {
  const stratumCodes = opts.stratumCodes ?? DEFAULT_STRATUM_CODES;
  const stratumNamesByCode: Record<string, string> = {};
  for (const [name, code] of Object.entries(stratumCodes)) stratumNamesByCode[code] = name;
  const corpusFile = opts.corpusFile ?? DEFAULT_CORPUS;
  const outDir = resolve(opts.outDir ?? join(REPO_ROOT, "eval", "pairs"));
  const manifestFile = resolve(opts.manifestFile ?? join(REPO_ROOT, "eval", "manifest.json"));
  const captureSummaryFile = opts.captureSummaryFile ?? DEFAULT_CAPTURE_SUMMARY;
  const replayDir = opts.replayDir ?? DEFAULT_REPLAY_DIR;
  const seed = opts.seed ?? 20_261_127;
  const maxPairsPerSurface = opts.maxPairsPerSurface ?? 45;
  const strataFileName = opts.strataFileName ?? "STRATA.md";
  const packetDirLabel = opts.packetDirLabel ?? "eval/pairs";

  const entries = loadCorpus(corpusFile);
  const bySurface = new Map<string, CorpusEntry[]>();
  for (const entry of entries) {
    const list = bySurface.get(entry.surfaceId) ?? [];
    list.push(entry);
    bySurface.set(entry.surfaceId, list);
  }

  // All within-surface combinations are candidates; a surface with more
  // combinations than maxPairsPerSurface is capped with a deterministic,
  // visit-aware sample so the packet stays in the 300-500 band.
  const pairs: PairRecord[] = [];
  const pairsPerSurface = new Map<string, number>();
  for (const [surfaceId, list] of bySurface.entries()) {
    const ordered = [...list].sort((a, b) => a.index - b.index);
    const candidates: PairRecord[] = [];
    for (let i = 0; i < ordered.length; i += 1) {
      for (let j = i + 1; j < ordered.length; j += 1) {
        const a = ordered[i];
        const b = ordered[j];
        if (!a || !b) continue;
        candidates.push(pairFrames(a, b, stratumCodes[a.stratum] ?? "s00"));
      }
    }
    const selected = samplePairs(candidates, maxPairsPerSurface, seed ^ hashString(surfaceId));
    pairs.push(...selected);
    pairsPerSurface.set(surfaceId, selected.length);
  }

  // Deterministic shuffle so opaque stratum codes do not cluster in the packet.
  const orderedPairs = shuffled(pairs, seed).map((pair, index) => ({
    ...pair,
    pairId: `p${String(index + 1).padStart(4, "0")}`,
  }));

  const byStratum: PairBuildResult["counts"]["byStratum"] = {};
  const bySurfaceCounts: PairBuildResult["counts"]["bySurface"] = {};
  for (const entry of entries) {
    const surface = bySurfaceCounts[entry.surfaceId] ?? {
      frames: 0,
      pairs: 0,
      stratum: entry.stratum,
      app: String(entry.frame.app),
      domain: String(entry.frame.domain ?? ""),
    };
    surface.frames += 1;
    bySurfaceCounts[entry.surfaceId] = surface;
  }
  for (const pair of pairs) {
    const stratum = stratumNamesByCode[pair.stratum] ?? "unknown";
    const bucket = byStratum[stratum] ?? { code: pair.stratum, pairs: 0, frames: 0 };
    bucket.pairs += 1;
    byStratum[stratum] = bucket;
  }
  for (const entry of entries) {
    const bucket = byStratum[entry.stratum];
    if (bucket) bucket.frames += 1;
  }
  for (const [surfaceId, surface] of Object.entries(bySurfaceCounts)) {
    surface.pairs = pairsPerSurface.get(surfaceId) ?? 0;
  }

  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const pairsFile = join(outDir, "pairs.jsonl");
  writeFileSync(pairsFile, orderedPairs.map((pair) => JSON.stringify(pair)).join("\n") + "\n", {
    mode: 0o600,
  });

  const templateFile = join(outDir, "LABEL-TEMPLATE.csv");
  writeFileSync(
    templateFile,
    `pair_id,label\n${orderedPairs
      .map((pair) => `${pair.pairId},`)
      .join("\n")}\n`,
    { mode: 0o600 },
  );

  const strataFile = join(outDir, strataFileName);
  const strataCodes = Object.fromEntries(
    Object.entries(stratumCodes).sort(([, a], [, b]) => a.localeCompare(b)),
  );
  const strataLines = [
    "# Pair strata mapping (overseer only)",
    "",
    "Do not hand this file to the independent labeler before labels are complete.",
    "The labeler sees only the opaque stratum code on each pair (`s01`..`s10`).",
    "",
    "| Code | Volatility type | Pairs | Frames |",
    "| --- | --- | --- | --- |",
    ...Object.entries(byStratum)
      .sort(([a], [b]) => (strataCodes[a] ?? "s00").localeCompare(strataCodes[b] ?? "s00"))
      .map(
        ([name, bucket]) =>
          `| ${bucket.code} | ${name} | ${bucket.pairs} | ${bucket.frames} |`,
      ),
    "",
    `Total pairs: ${orderedPairs.length}. Total frames: ${entries.length}.`,
    "",
  ];
  writeFileSync(strataFile, strataLines.join("\n"), { mode: 0o600 });

  const captureSummary = existsSync(captureSummaryFile)
    ? (JSON.parse(readFileSync(captureSummaryFile, "utf8")) as Record<string, unknown>)
    : null;
  const replaySummaryFile = join(replayDir, "summary.json");
  const replaySummary = existsSync(replaySummaryFile)
    ? (JSON.parse(readFileSync(replaySummaryFile, "utf8")) as Record<string, unknown>)
    : null;
  const partitionFile = join(replayDir, "partition.jsonl");
  const partitionSha = existsSync(partitionFile)
    ? createHash("sha256").update(readFileSync(partitionFile)).digest("hex")
    : null;

  const manifest = {
    generatedAt: new Date().toISOString(),
    redacted: true,
    captures: {
      frames: entries.length,
      surfaces: bySurfaceCounts,
      browsers: captureSummary?.browsers ?? [],
      mode: captureSummary?.mode ?? "offscreen-no-activation-uia",
      surfacesCount: captureSummary?.surfaces ?? Object.keys(bySurfaceCounts).length,
      uiaWalkMs: captureSummary?.uiaWalkMs ?? null,
      captureMs: captureSummary?.captureMs ?? null,
      nodeCount: captureSummary?.nodeCount ?? null,
      framesByStratum: captureSummary?.framesByStratum ?? null,
    },
    pairs: {
      total: orderedPairs.length,
      byStratum,
      files: {
        pairs: `${packetDirLabel}/pairs.jsonl`,
        labelsTemplate: `${packetDirLabel}/LABEL-TEMPLATE.csv`,
        schema: `${packetDirLabel}/SCHEMA.md`,
        instructions: `${packetDirLabel}/LABEL-INSTRUCTIONS.md`,
      },
    },
    replay: replaySummary
      ? {
          partitionSha256: partitionSha,
          frames: replaySummary.frames ?? null,
          snapshots: replaySummary.snapshots ?? null,
          duplicates: replaySummary.duplicates ?? null,
          timeline: replaySummary.timeline ?? null,
          ingestLatencyMs: (() => {
            const latencyFile = join(replayDir, "latency.json");
            return existsSync(latencyFile) ? JSON.parse(readFileSync(latencyFile, "utf8")) : null;
          })(),
        }
      : null,
    privacy: {
      rawCorpus: "local temp only (default /tmp/seen-eval-raw), never committed",
      committedContent: "synthetic local-page text, redacted and truncated to 200 chars per excerpt",
      omittedFromRepo: [
        "raw UIA node trees",
        "process ids, window handles, thread ids",
        "full frame content and bodies",
        "absolute file paths",
      ],
    },
    commands: opts.commands ?? {
      capture: "bun src/eval/corpus-capture.ts --out /tmp/seen-eval-raw --frames 10 --interval 2",
      replay:
        "bun src/eval/replay.ts --journal /tmp/seen-eval-raw/corpus.frames.jsonl --out /tmp/seen-eval-raw/replay",
      pairs:
        "bun src/eval/build-pairs.ts --corpus /tmp/seen-eval-raw/corpus.frames.jsonl --out eval/pairs",
    },
  };
  mkdirSync(dirname(manifestFile), { recursive: true, mode: 0o700 });
  writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });

  return {
    pairs: orderedPairs,
    counts: {
      pairs: orderedPairs.length,
      frames: entries.length,
      surfaces: Object.keys(bySurfaceCounts).length,
      byStratum,
      bySurface: bySurfaceCounts,
    },
    packets: { pairsFile, templateFile, strataFile, manifestFile },
  };
}

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg || !arg.startsWith("--")) continue;
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      out[arg.slice(2)] = next;
      i += 1;
    } else {
      out[arg.slice(2)] = "true";
    }
  }
  return out;
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));
  try {
    const result = buildPairs({
      corpusFile: args.corpus,
      outDir: args.out,
      manifestFile: args.manifest,
      captureSummaryFile: args.summary,
      replayDir: args.replay,
      seed: args.seed ? Number(args.seed) : undefined,
    });
    console.log(
      `pairs: ${result.counts.pairs} pairs across ${result.counts.surfaces} surfaces from ${result.counts.frames} frames`,
    );
    for (const [stratum, bucket] of Object.entries(result.counts.byStratum).sort((a, b) =>
      a[1].code.localeCompare(b[1].code),
    )) {
      console.log(`  ${bucket.code} ${stratum}: ${bucket.pairs} pairs / ${bucket.frames} frames`);
    }
    const total = result.counts.pairs;
    if (total < 300 || total > 500) {
      console.error(`pair count ${total} is outside the 300-500 requirement`);
      process.exit(1);
    }
  } catch (error) {
    console.error(`pair build failed: ${(error as Error).message}`);
    process.exit(1);
  }
}
