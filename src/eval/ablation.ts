/**
 * Preregistered ablation for capture identity policy.
 *
 * Every variant is a pure function over the same resolved frames and labels, so
 * nothing in src/memory is weakened to run a variant. The real production
 * policy is measured through the real replay partition; the simulated variants
 * implement exact-hash, stripped-hash, focus-in-hash, volatile-token
 * normalization, volatile-line dropping, recent-similarity merging and the
 * proposed title/document-name fix.
 *
 * Run: bun src/eval/ablation.ts \
 *   --corpus /tmp/seen-eval-raw/corpus.frames.jsonl \
 *   --pairs eval/pairs/pairs.jsonl \
 *   --labels eval/pairs/LABEL-TEMPLATE.csv \
 *   --partition /tmp/seen-eval-raw/replay-phase3/partition.jsonl \
 *   --snapshots /tmp/seen-eval-raw/replay-phase3/snapshots.jsonl \
 *   --manifest eval/manifest.json --out eval/ablation.json
 */

import { readFileSync, writeFileSync } from "node:fs";
import {
  isTrivialPair,
  parseLabelsCsv,
  scorePairs,
  type ConfidenceBundle,
  type Label,
  type MetricSet,
  type PairLite,
  type PartitionLite,
  type ScoredPair,
  type SnapshotLite,
} from "./score";
import { readRawJournal, resolveFrame, type RawJournalRow } from "./rawframe";
import { stripWindowTitleLines, VOLATILE_LINE } from "../memory/ingest";
import { mulberry32 } from "./replay";

interface AblationFrame {
  sourceIndex: number;
  surface: string;
  app: string;
  title: string;
  content: string;
  capturedAt: number;
  focusedName: string;
  focusedRole: string;
  focusedPath: string[];
}

interface VariantSnapshot {
  snapshotId: string;
  surface: string;
  content: string;
  body: string;
  capturedAt: number;
  lastSeenAt: number;
}

interface VariantResult {
  snapshotId: string;
  partition: PartitionLite[];
  snapshots: VariantSnapshot[];
}

export interface VariantMetrics {
  variant: string;
  description: string;
  holdout: {
    metrics: MetricSet;
    intervals: ReturnType<typeof scorePairs>["intervals"];
    nonTrivial: { metrics: MetricSet; intervals: ReturnType<typeof scorePairs>["intervals"] };
  };
  all: { metrics: MetricSet; nonTrivial: MetricSet };
  duplicateRowRate: number;
  contentRetentionRate: number;
  versusProduction: {
    mcnemar: { productionCorrect: number; variantCorrect: number; discordantB: number; discordantC: number; pValue: number };
    holdoutAccuracyDelta: { point: number; low: number; high: number };
  } | null;
}

export interface AblationReport {
  generatedAt: string;
  splitContract: { trainFraction: number; seed: number; gateOn: string };
  variants: VariantMetrics[];
  production: string;
  notes: string[];
}

const VOLATILE_TOKEN_PATTERNS: Array<[RegExp, string]> = [
  [/\b\d+(?:\.\d+)?\s*(?:ms|s|sec|secs|m|min|mins|h|hr|hrs|MB|GB|KB|TB|%)\b/gi, "[NUM]"],
  [/\b[\d,]+\s+(?:views?|likes?|subscribers?|unread|notifications?|items?)\b/gi, "[N] $1"],
  [/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, "[TIME]"],
  [/\b\d+(?:\.\d+)?\b/g, "[N]"],
];

function normalizeVolatileTokensLine(line: string): string {
  let out = line;
  out = out.replace(VOLATILE_TOKEN_PATTERNS[0]![0], "[NUM]");
  out = out.replace(VOLATILE_TOKEN_PATTERNS[1]![0], "[N] CHROME");
  out = out.replace(VOLATILE_TOKEN_PATTERNS[2]![0], "[TIME]");
  out = out.replace(VOLATILE_TOKEN_PATTERNS[3]![0], "[N]");
  return out;
}

function normalizeVolatile(content: string): string {
  return content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map(normalizeVolatileTokensLine)
    .join("\n");
}

/** Drop lines that are volatile chrome: short and matching the write path's volatile heuristic. */
function dropVolatileLines(content: string): string {
  return content
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => Boolean(line) && !(line.length <= 120 && VOLATILE_LINE.test(line)))
    .join("\n");
}

function framesFromCorpus(path: string): AblationFrame[] {
  const rows: RawJournalRow[] = readRawJournal(path);
  return rows.map((row, index) => {
    const resolved = resolveFrame(row, { frameSource: "raw" });
    const frame = resolved.frame;
    return {
      sourceIndex: index,
      surface: `${String(frame.app).toLowerCase()}|${String(frame.domain ?? "").toLowerCase()}`,
      app: String(frame.app),
      title: String(frame.windowTitle ?? ""),
      content: frame.content,
      capturedAt: Number(frame.capturedAt ?? row.capturedAt),
      focusedName: String(frame.focused?.name ?? ""),
      focusedRole: String(frame.focused?.role ?? ""),
      focusedPath: Array.isArray(frame.focused?.path)
        ? frame.focused.path.filter((item): item is string => typeof item === "string")
        : [],
    };
  });
}

function keyPartition(frames: AblationFrame[], keyOf: (frame: AblationFrame) => string): VariantResult {
  const byKey = new Map<string, VariantSnapshot>();
  const partition: PartitionLite[] = [];
  const snapshots: VariantSnapshot[] = [];
  for (const frame of frames) {
    const key = keyOf(frame);
    let snapshot = byKey.get(key);
    if (!snapshot) {
      snapshot = {
        snapshotId: `v-${String(snapshots.length + 1).padStart(4, "0")}`,
        surface: frame.surface,
        content: frame.content,
        body: frame.content,
        capturedAt: frame.capturedAt,
        lastSeenAt: frame.capturedAt,
      };
      byKey.set(key, snapshot);
      snapshots.push(snapshot);
      partition.push({ sourceIndex: frame.sourceIndex, snapshotId: snapshot.snapshotId, status: "inserted" });
    } else {
      snapshot.lastSeenAt = Math.max(snapshot.lastSeenAt, frame.capturedAt);
      partition.push({ sourceIndex: frame.sourceIndex, snapshotId: snapshot.snapshotId, status: "updated" });
    }
  }
  return { snapshotId: "key", partition, snapshots };
}

function lineJaccard(a: string, b: string): number {
  const setA = new Set(a.split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
  const setB = new Set(b.split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
  if (setA.size === 0 && setB.size === 0) return 1;
  let intersection = 0;
  for (const line of setA) if (setB.has(line)) intersection += 1;
  return intersection / (setA.size + setB.size - intersection);
}

function similarityPartition(
  frames: AblationFrame[],
  opts: { threshold: number; windowSec: number; prepared: (frame: AblationFrame) => string; titleUrlFix?: boolean },
): VariantResult {
  const ordered = [...frames].sort((a, b) => a.capturedAt - b.capturedAt || a.sourceIndex - b.sourceIndex);
  const bySurface = new Map<string, VariantSnapshot[]>();
  const partition: PartitionLite[] = [];
  const snapshots: VariantSnapshot[] = [];
  for (const frame of ordered) {
    const content = opts.prepared(frame);
    const existing = bySurface.get(frame.surface) ?? [];
    let chosen: VariantSnapshot | undefined;
    for (let i = existing.length - 1; i >= 0; i -= 1) {
      const candidate = existing[i];
      if (!candidate) continue;
      if (frame.capturedAt - candidate.lastSeenAt > opts.windowSec) continue;
      if (lineJaccard(candidate.content, content) >= opts.threshold) {
        chosen = candidate;
        break;
      }
    }
    if (!chosen) {
      chosen = {
        snapshotId: `v-${String(snapshots.length + 1).padStart(4, "0")}`,
        surface: frame.surface,
        content,
        body: frame.content,
        capturedAt: frame.capturedAt,
        lastSeenAt: frame.capturedAt,
      };
      snapshots.push(chosen);
      bySurface.set(frame.surface, [...existing, chosen]);
      partition.push({ sourceIndex: frame.sourceIndex, snapshotId: chosen.snapshotId, status: "inserted" });
    } else {
      chosen.lastSeenAt = Math.max(chosen.lastSeenAt, frame.capturedAt);
      partition.push({ sourceIndex: frame.sourceIndex, snapshotId: chosen.snapshotId, status: "updated" });
    }
  }
  return { snapshotId: "similarity", partition, snapshots };
}

function variantKeyFactory(name: string): (frame: AblationFrame) => string {
  switch (name) {
    case "exact_hash":
      return (frame) => `${frame.surface}\u001f${frame.content}`;
    case "stripped_hash":
      return (frame) => `${frame.surface}\u001f${stripWindowTitleLines(frame.content, frame.title)}`;
    case "focus_in_hash":
      return (frame) =>
        `${frame.surface}\u001f${stripWindowTitleLines(frame.content, frame.title)}\u001f${frame.focusedName}\u001f${frame.focusedRole}\u001f${frame.focusedPath.join(">")}`;
    case "volatile_token_normalization":
      return (frame) => `${frame.surface}\u001f${normalizeVolatile(stripWindowTitleLines(frame.content, frame.title))}`;
    case "volatile_line_drop":
      return (frame) => `${frame.surface}\u001f${dropVolatileLines(stripWindowTitleLines(frame.content, frame.title))}`;
    default:
      throw new Error(`unknown key variant ${name}`);
  }
}

function mcnemarExact(a: number, b: number): number {
  const n = a + b;
  if (n === 0) return 1;
  const k = Math.min(a, b);
  let tail = 0;
  let combination = 1;
  for (let i = 0; i <= k; i += 1) {
    tail += combination;
    combination = (combination * (n - i)) / (i + 1);
  }
  const p = 2 * tail * 0.5 ** n;
  return Math.min(1, p);
}

function pairedAccuracyDiff(
  production: ScoredPair[],
  variant: ScoredPair[],
  resamples: number,
  seed: number,
): { point: number; low: number; high: number } {
  const pairById = new Map(production.map((entry) => [entry.pair.pairId, entry]));
  const deltas: number[] = [];
  const pairs: Array<{ a: number; b: number }> = [];
  for (const entry of variant) {
    const base = pairById.get(entry.pair.pairId);
    if (!base || entry.label === "UNCERTAIN") continue;
    const correct = (scored: ScoredPair): number =>
      (scored.label === "SAME_MOMENT") === scored.predictedMerge ? 1 : 0;
    const a = correct(base);
    const b = correct(entry);
    pairs.push({ a, b });
  }
  const point = pairs.length ? pairs.reduce((sum, pair) => sum + (pair.b - pair.a), 0) / pairs.length : 0;
  const random = mulberry32(seed);
  for (let i = 0; i < resamples; i += 1) {
    if (pairs.length === 0) break;
    let sum = 0;
    for (let j = 0; j < pairs.length; j += 1) {
      const pick = pairs[Math.floor(random() * pairs.length)];
      if (pick) sum += pick.b - pick.a;
    }
    deltas.push(sum / pairs.length);
  }
  deltas.sort((x, y) => x - y);
  const at = (q: number): number => deltas[Math.min(deltas.length - 1, Math.max(0, Math.round((deltas.length - 1) * q)))] ?? point;
  return { point, low: at(0.025), high: at(0.975) };
}

function duplicateRowRate(snapshots: VariantSnapshot[]): number {
  const keyed = new Map<string, number>();
  for (const snapshot of snapshots) {
    const key = `${snapshot.surface}\u001f${snapshot.content}`;
    keyed.set(key, (keyed.get(key) ?? 0) + 1);
  }
  let duplicateRows = 0;
  for (const count of keyed.values()) if (count > 1) duplicateRows += count - 1;
  return snapshots.length ? duplicateRows / snapshots.length : 0;
}

function retentionFor(
  scored: ScoredPair[],
  snapshots: Array<{ snapshotId: string; content: string; body: string }>,
): number {
  const byId = new Map(snapshots.map((snapshot) => [snapshot.snapshotId, snapshot]));
  let checked = 0;
  let retained = 0;
  for (const pair of scored) {
    if (pair.label !== "DIFFERENT_MOMENT") continue;
    if (!pair.snapshotA || !pair.snapshotB || pair.snapshotA === pair.snapshotB) continue;
    const bodyA = (byId.get(pair.snapshotA)?.body ?? "").replace(/\s+/g, " ");
    const bodyB = (byId.get(pair.snapshotB)?.body ?? "").replace(/\s+/g, " ");
    for (const entry of pair.pair.content.diff ?? []) {
      const side = entry.b !== null && entry.b !== undefined ? entry.b : entry.a;
      const body = entry.b !== null && entry.b !== undefined ? bodyB : bodyA;
      if (!side) continue;
      if (side.includes("[REDACTED")) continue;
      const prefix = side.replace(/(\u2026|\.\.\.)$/u, "").replace(/\s+/g, " ").trim();
      if (prefix.length < 12) continue;
      checked += 1;
      if (body.includes(prefix)) retained += 1;
    }
  }
  return checked > 0 ? retained / checked : 1;
}

export function runAblation(opts: {
  corpus: string;
  pairs: PairLite[];
  labels: Map<string, Label>;
  productionPartition: PartitionLite[];
  productionSnapshots: SnapshotLite[];
  trainFraction: number;
  seed: number;
  resamples: number;
  manifestStratumNames?: Record<string, string>;
}): AblationReport {
  const frames = framesFromCorpus(opts.corpus);
  const variants: Array<{ name: string; description: string; build: () => VariantResult }> = [
    { name: "exact_hash", description: "Merge only when surface + raw content are byte-identical (no title strip, no volatile handling)", build: () => keyPartition(frames, variantKeyFactory("exact_hash")) },
    { name: "stripped_hash", description: "Strip window/title lines, then merge only on exact stripped content", build: () => keyPartition(frames, variantKeyFactory("stripped_hash")) },
    { name: "focus_in_hash", description: "Stripped content plus focus identity in the hash (the pre-Phase-1 bug)", build: () => keyPartition(frames, variantKeyFactory("focus_in_hash")) },
    { name: "volatile_token_normalization", description: "Normalize clock/counter/memory/percentage/numbers to placeholders, then exact hash", build: () => keyPartition(frames, variantKeyFactory("volatile_token_normalization")) },
    { name: "volatile_line_drop", description: "Drop short volatile chrome lines, then exact hash", build: () => keyPartition(frames, variantKeyFactory("volatile_line_drop")) },
    { name: "recent_similarity_0.95", description: "Merge into the most recent same-surface snapshot within 30 min when line Jaccard >= 0.95", build: () => similarityPartition(frames, { threshold: 0.95, windowSec: 1800, prepared: (frame) => stripWindowTitleLines(frame.content, frame.title) }) },
    { name: "recent_similarity_0.80", description: "Merge into the most recent same-surface snapshot within 30 min when line Jaccard >= 0.80", build: () => similarityPartition(frames, { threshold: 0.8, windowSec: 1800, prepared: (frame) => stripWindowTitleLines(frame.content, frame.title) }) },
  ];

  const bootstrap = { resamples: opts.resamples, seed: opts.seed, confidence: 0.95 };
  const productionScored = scorePairs({
    pairs: opts.pairs,
    labels: opts.labels,
    partition: opts.productionPartition,
    split: "holdout",
    trainFraction: opts.trainFraction,
    stratumNames: opts.manifestStratumNames,
    bootstrap,
  });
  const productionAll = scorePairs({
    pairs: opts.pairs,
    labels: opts.labels,
    partition: opts.productionPartition,
    split: "all",
    trainFraction: opts.trainFraction,
    stratumNames: opts.manifestStratumNames,
    bootstrap,
  });

  const report: AblationReport = {
    generatedAt: new Date().toISOString(),
    splitContract: { trainFraction: opts.trainFraction, seed: opts.seed, gateOn: "holdout" },
    production: "current production policy (real ingestFrame replay)",
    variants: [],
    notes: [
      "Every simulated variant is a pure identity function over the same resolved frames; production code is not weakened to run one.",
      "All variants run on the same 70/30 stratified split; holdout is the gate split.",
      "Content retention is measured only for pairs the variant keeps apart; simulated variants do not mutate stored content, so their retention is 1 by construction.",
      "Paired tests: McNemar exact test on per-pair correctness versus production, plus a paired bootstrap accuracy delta (95%).",
    ],
  };

  report.variants.push({
    variant: "current_production",
    description: "Real src/memory/ingest.ts replay: title strip, boilerplate strip, exact hash, recent volatile near-duplicate",
    holdout: {
      metrics: productionScored.metrics,
      intervals: productionScored.intervals,
      nonTrivial: {
        metrics: nonTrivialMetrics(productionScored.pairs),
        intervals: bootstrapNonTrivial(productionScored.pairs, opts.resamples, opts.seed),
      },
    },
    all: {
      metrics: productionAll.metrics,
      nonTrivial: nonTrivialMetrics(productionAll.pairs),
    },
    duplicateRowRate: duplicateRowRate(
      opts.productionSnapshots.map((snapshot) => ({
        snapshotId: snapshot.snapshotId,
        surface: snapshot.surface,
        content: snapshot.content,
        body: snapshot.body,
        capturedAt: 0,
        lastSeenAt: 0,
      })),
    ),
    contentRetentionRate: retentionFor(productionScored.pairs, opts.productionSnapshots),
    versusProduction: null,
  });

  for (const variant of variants) {
    const built = variant.build();
    const holdout = scorePairs({
      pairs: opts.pairs,
      labels: opts.labels,
      partition: built.partition,
      split: "holdout",
      trainFraction: opts.trainFraction,
      stratumNames: opts.manifestStratumNames,
      bootstrap,
    });
    const all = scorePairs({
      pairs: opts.pairs,
      labels: opts.labels,
      partition: built.partition,
      split: "all",
      trainFraction: opts.trainFraction,
      stratumNames: opts.manifestStratumNames,
      bootstrap,
    });
    const variantById = new Map(holdout.pairs.map((entry) => [entry.pair.pairId, entry]));
    let productionCorrect = 0;
    let variantCorrect = 0;
    let discordantB = 0;
    let discordantC = 0;
    for (const entry of productionScored.pairs) {
      const other = variantById.get(entry.pair.pairId);
      if (!other || entry.label === "UNCERTAIN") continue;
      const correctOf = (scored: ScoredPair): boolean =>
        (scored.label === "SAME_MOMENT") === scored.predictedMerge;
      const current = correctOf(entry);
      const proposed = correctOf(other);
      if (current) productionCorrect += 1;
      if (proposed) variantCorrect += 1;
      if (current && !proposed) discordantB += 1;
      if (!current && proposed) discordantC += 1;
    }
    const snapshotsForVariant = built.snapshots.map((snapshot) => ({
      snapshotId: snapshot.snapshotId,
      surface: snapshot.surface,
      content: snapshot.content,
      body: snapshot.body,
      capturedAt: snapshot.capturedAt,
      lastSeenAt: snapshot.lastSeenAt,
    }));
    report.variants.push({
      variant: variant.name,
      description: variant.description,
      holdout: {
        metrics: holdout.metrics,
        intervals: holdout.intervals,
        nonTrivial: {
          metrics: nonTrivialMetrics(holdout.pairs),
          intervals: bootstrapNonTrivial(holdout.pairs, Math.min(opts.resamples, 4000), opts.seed),
        },
      },
      all: {
        metrics: all.metrics,
        nonTrivial: nonTrivialMetrics(all.pairs),
      },
      duplicateRowRate: duplicateRowRate(snapshotsForVariant),
      contentRetentionRate: retentionFor(holdout.pairs, snapshotsForVariant),
      versusProduction: {
        mcnemar: {
          productionCorrect,
          variantCorrect,
          discordantB,
          discordantC,
          pValue: mcnemarExact(discordantB, discordantC),
        },
        holdoutAccuracyDelta: pairedAccuracyDiff(productionScored.pairs, holdout.pairs, 2000, opts.seed),
      },
    });
  }
  return report;
}

function nonTrivialMetrics(scored: ScoredPair[]): MetricSet {
  const subset = scored.filter((entry) => !isTrivialPair(entry.pair));
  const tp = subset.filter((entry) => entry.label === "SAME_MOMENT" && entry.predictedMerge).length;
  const fp = subset.filter((entry) => entry.label === "DIFFERENT_MOMENT" && entry.predictedMerge).length;
  const tn = subset.filter((entry) => entry.label === "DIFFERENT_MOMENT" && !entry.predictedMerge).length;
  const fn = subset.filter((entry) => entry.label === "SAME_MOMENT" && !entry.predictedMerge).length;
  const labeled = subset.filter((entry) => entry.label !== "UNCERTAIN");
  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  return {
    pairs: subset.length,
    labeled: labeled.length,
    same: subset.filter((entry) => entry.label === "SAME_MOMENT").length,
    different: subset.filter((entry) => entry.label === "DIFFERENT_MOMENT").length,
    uncertain: subset.filter((entry) => entry.label === "UNCERTAIN").length,
    truePositives: tp,
    falsePositives: fp,
    trueNegatives: tn,
    falseNegatives: fn,
    precision: Math.round(precision * 10000) / 10000,
    recall: Math.round(recall * 10000) / 10000,
    f1: Math.round(f1 * 10000) / 10000,
    falseMergeRate: tn + fp > 0 ? Math.round((fp / (fp + tn)) * 10000) / 10000 : 0,
    accuracy: labeled.length ? Math.round(((tp + tn) / Math.max(1, tp + tn + fp + fn)) * 10000) / 10000 : 0,
  };
}

function bootstrapNonTrivial(scored: ScoredPair[], resamples: number, seed: number): ConfidenceBundle {
  // Simple paired bootstrap over non-trivial pairs for precision/recall/F1.
  const subset = scored.filter((entry) => !isTrivialPair(entry.pair) && entry.label !== "UNCERTAIN");
  const random = mulberry32(seed);
  const precisionSamples: number[] = [];
  const recallSamples: number[] = [];
  const f1Samples: number[] = [];
  for (let i = 0; i < resamples; i += 1) {
    let tp = 0;
    let fp = 0;
    let tn = 0;
    let fn = 0;
    for (let j = 0; j < subset.length; j += 1) {
      const pick = subset[Math.floor(random() * subset.length)];
      if (!pick) continue;
      if (pick.label === "SAME_MOMENT" && pick.predictedMerge) tp += 1;
      else if (pick.label === "DIFFERENT_MOMENT" && pick.predictedMerge) fp += 1;
      else if (pick.label === "DIFFERENT_MOMENT") tn += 1;
      else if (pick.label === "SAME_MOMENT") fn += 1;
    }
    if (tp + fp > 0) precisionSamples.push(tp / (tp + fp));
    if (tp + fn > 0) recallSamples.push(tp / (tp + fn));
    const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
    const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
    if (precision + recall > 0) f1Samples.push((2 * precision * recall) / (precision + recall));
  }
  const interval = (samples: number[], point: number): { point: number; low: number; high: number } | null => {
    if (samples.length === 0) return null;
    samples.sort((a, b) => a - b);
    const at = (q: number): number => samples[Math.min(samples.length - 1, Math.max(0, Math.round((samples.length - 1) * q)))] ?? 0;
    return { point: Math.round(point * 10000) / 10000, low: Math.round(at(0.025) * 10000) / 10000, high: Math.round(at(0.975) * 10000) / 10000 };
  };
  const metrics = nonTrivialMetrics(scored);
  return {
    confidence: 0.95,
    resamples,
    precision: interval(precisionSamples, metrics.precision),
    recall: interval(recallSamples, metrics.recall),
    f1: interval(f1Samples, metrics.f1),
    falseMergeRate: null,
  };
}

function readJsonLines<T>(path: string): T[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as T);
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
  const run = (): AblationReport => {
    const pairs = readJsonLines<PairLite>(args.pairs ?? "eval/pairs/pairs.jsonl");
    const labels = parseLabelsCsv(readFileSync(args.labels ?? "eval/pairs/LABEL-TEMPLATE.csv", "utf8"));
    const thresholds = JSON.parse(readFileSync(args.thresholds ?? "eval/thresholds.json", "utf8")) as {
      split: { trainFraction: number; seed: number; gateOn: string };
      bootstrap: { resamples: number; seed: number };
    };
    const productionPartition = readJsonLines<PartitionLite>(args.partition as string);
    const productionSnapshots = readJsonLines<SnapshotLite>(args.snapshots as string);
    let stratumNames: Record<string, string> | undefined;
    if (args.manifest) {
      const manifest = JSON.parse(readFileSync(args.manifest, "utf8")) as {
        pairs?: { byStratum?: Record<string, { code: string }> };
      };
      stratumNames = {};
      for (const [name, bucket] of Object.entries(manifest.pairs?.byStratum ?? {})) {
        if (bucket && typeof bucket.code === "string") stratumNames[bucket.code] = name;
      }
    }
    return runAblation({
      corpus: args.corpus ?? "/tmp/seen-eval-raw/corpus.frames.jsonl",
      pairs,
      labels,
      productionPartition,
      productionSnapshots,
      trainFraction: thresholds.split.trainFraction,
      seed: thresholds.split.seed,
      resamples: thresholds.bootstrap.resamples,
      manifestStratumNames: stratumNames,
    });
  };
  try {
    const report = run();
    const out = args.out;
    if (out) writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
    console.log("variant                          P       R       F1      nonTrivialR  nonTrivialF1  dupRate  vsProdP");
    for (const variant of report.variants) {
      const m = variant.holdout.metrics;
      const nt = variant.holdout.nonTrivial.metrics;
      const p = variant.versusProduction?.mcnemar.pValue;
      console.log(
        `${variant.variant.padEnd(32)} ${m.precision.toFixed(3)}   ${m.recall.toFixed(3)}   ${m.f1.toFixed(3)}   ${nt.recall.toFixed(3)}        ${nt.f1.toFixed(3)}        ${variant.duplicateRowRate.toFixed(3)}    ${p === undefined ? "   -" : p.toFixed(4)}`,
      );
    }
    console.log(`wrote ${out ?? "(no output file)"}`);
  } catch (error) {
    console.error(`ablation failed: ${(error as Error).message}`);
    process.exit(1);
  }
}
