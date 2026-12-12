/**
 * Scoring for the capture-identity evaluation.
 *
 * Joins three things: the frozen independent labels, the replay partition
 * (which frames the current policy puts in one snapshot), and the replay's
 * snapshot exports (what content was kept). It computes pairwise merge
 * precision/recall/F1/false-merge rate with bootstrap confidence intervals,
 * plus the system-level metrics that do not need labels.
 *
 * This module is the scorer, not the score. Phase 1 never runs it on real
 * labels: thresholds are pre-registered in eval/thresholds.json and
 * eval/ACCEPTANCE.md before the independent labeler starts.
 *
 * Run: bun src/eval/score.ts --pairs eval/pairs/pairs.jsonl \
 *      --labels <labeled.csv> --partition <partition.jsonl> \
 *      --snapshots <snapshots.jsonl> --thresholds eval/thresholds.json \
 *      --replay-summary <summary.json> --latency <latency.json> \
 *      --manifest eval/manifest.json --out <score.json> [--split holdout]
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { mkdirSync } from "node:fs";
import { mulberry32 } from "./replay";

export type Label = "SAME_MOMENT" | "DIFFERENT_MOMENT" | "UNCERTAIN";

export interface PairFrameRef {
  corpusIndex: number;
  contentLength?: number;
  lineCount?: number;
}

export interface PairLite {
  pairId: string;
  stratum: string;
  sameVisit?: boolean;
  deltaSeconds?: number;
  frameA: PairFrameRef;
  frameB: PairFrameRef;
  content: {
    equal?: boolean;
    hashEqual?: boolean;
    changedLineCount?: number;
    diff?: Array<{ line: number; a: string | null; b: string | null }>;
  };
}

export interface PartitionLite {
  sourceIndex: number;
  snapshotId: string | null;
  status: "inserted" | "updated" | "ignored";
}

export interface SnapshotLite {
  snapshotId: string;
  content: string;
  body: string;
  surface: string;
  app: string;
}

export interface ReplaySummaryLite {
  duplicates?: { duplicateRows: number; duplicateRate: number; exactGroups: number };
  selfCapture?: { rows: number; rate: number };
  timeline?: { hourAccuracy: number; framesChecked: number; hoursMatched: number };
  snapshots?: { distinct: number; screenRows: number };
}

export interface MetricSet {
  pairs: number;
  labeled: number;
  same: number;
  different: number;
  uncertain: number;
  truePositives: number;
  falsePositives: number;
  trueNegatives: number;
  falseNegatives: number;
  precision: number;
  recall: number;
  f1: number;
  falseMergeRate: number;
  accuracy: number;
}

export interface Interval {
  point: number;
  low: number;
  high: number;
}

export interface ConfidenceBundle {
  confidence: number;
  resamples: number;
  precision: Interval | null;
  recall: Interval | null;
  f1: Interval | null;
  falseMergeRate: Interval | null;
}

export interface ScoredPair {
  pair: PairLite;
  label: Label;
  predictedMerge: boolean;
  snapshotA: string | null;
  snapshotB: string | null;
}

export interface ThresholdGate {
  metric: string;
  label: string;
  direction: "higher" | "lower";
  point: number | null;
  ciBound: number | null;
  observed: number;
  observedCiBound: number | null;
  pass: boolean;
  reason: string;
}

export interface Thresholds {
  version: number;
  frozenAt: string;
  labelsAuthoritative: true;
  split: { trainFraction: number; seed: number; gateOn: "holdout" | "all" | "train" };
  bootstrap: { resamples: number; seed: number; confidence: number };
  gates: Record<
    string,
    { label: string; direction: "higher" | "lower"; point?: number; ciLower?: number; ciUpper?: number }
  >;
  stratumGates: Record<
    string,
    { metric: "precision" | "recall" | "falseMergeRate"; min?: number; max?: number; label: string }
  >;
  verdictPolicy: { minLabeledPairs: number; maxUncertainFraction: number };
}

export interface ScoreInput {
  pairs: PairLite[];
  labels: Map<string, Label>;
  partition: PartitionLite[];
  snapshots: SnapshotLite[];
  thresholds: Thresholds;
  stratumNames?: Record<string, string>;
  replaySummary?: ReplaySummaryLite | null;
  latencyP95Ms?: number | null;
  agentWalkP95Ms?: number | null;
  split?: "train" | "holdout" | "all";
}

export interface SubsetReport {
  name: string;
  description: string;
  pairs: number;
  labeled: number;
  same: number;
  different: number;
  metrics: MetricSet;
  intervals: ConfidenceBundle;
  byStratum: Record<string, { name: string; metrics: MetricSet }>;
}

export interface ScoreResult {
  generatedAt: string;
  split: "train" | "holdout" | "all";
  thresholdsSha256: string | null;
  counts: {
    pairs: number;
    labeled: number;
    unlabeled: number;
    uncertain: number;
    gatePairs: number;
    trainPairs: number;
    holdoutPairs: number;
  };
  metrics: MetricSet;
  intervals: ConfidenceBundle;
  byStratum: Record<string, { name: string; metrics: MetricSet; intervals: ConfidenceBundle }>;
  subsets: {
    trivial: SubsetReport;
    nonTrivial: SubsetReport;
  };
  contentRetention: { checked: number; retained: number; rate: number; skipped: number };
  system: {
    duplicateRowRate: number | null;
    selfCaptureRate: number | null;
    timelineHourAccuracy: number | null;
    ingestLatencyP95Ms: number | null;
    agentWalkP95Ms: number | null;
  };
  gates: ThresholdGate[];
  verdict: "PASS" | "FAIL" | "INCOMPLETE";
  missingLabels: string[];
  notes: string[];
}

// ------------------------------------------------------------- basic metrics

export function emptyConfusion(): {
  truePositives: number;
  falsePositives: number;
  trueNegatives: number;
  falseNegatives: number;
} {
  return { truePositives: 0, falsePositives: 0, trueNegatives: 0, falseNegatives: 0 };
}

export function confusionFor(pairs: ScoredPair[]): ReturnType<typeof emptyConfusion> {
  const counts = emptyConfusion();
  for (const pair of pairs) {
    if (pair.label === "UNCERTAIN") continue;
    const same = pair.label === "SAME_MOMENT";
    if (same && pair.predictedMerge) counts.truePositives += 1;
    else if (same) counts.falseNegatives += 1;
    else if (pair.predictedMerge) counts.falsePositives += 1;
    else counts.trueNegatives += 1;
  }
  return counts;
}

function safeDiv(numerator: number, denominator: number): number {
  return denominator > 0 ? numerator / denominator : 0;
}

export function metricsFromConfusion(
  counts: ReturnType<typeof emptyConfusion>,
  extras: { pairs: number; labeled: number; same: number; different: number; uncertain: number },
): MetricSet {
  const { truePositives: tp, falsePositives: fp, trueNegatives: tn, falseNegatives: fn } = counts;
  const precision = safeDiv(tp, tp + fp);
  const recall = safeDiv(tp, tp + fn);
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const falseMergeRate = safeDiv(fp, fp + tn);
  return {
    ...extras,
    ...counts,
    precision: round(precision, 4),
    recall: round(recall, 4),
    f1: round(f1, 4),
    falseMergeRate: round(falseMergeRate, 4),
    accuracy: round(safeDiv(tp + tn, Math.max(1, tp + tn + fp + fn)), 4),
  };
}

export function computeMetrics(pairs: ScoredPair[]): MetricSet {
  const labeled = pairs.filter((pair) => pair.label !== "UNCERTAIN");
  return metricsFromConfusion(confusionFor(pairs), {
    pairs: pairs.length,
    labeled: labeled.length,
    same: labeled.filter((pair) => pair.label === "SAME_MOMENT").length,
    different: labeled.filter((pair) => pair.label === "DIFFERENT_MOMENT").length,
    uncertain: pairs.length - labeled.length,
  });
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function percentileValue(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * q)));
  return sorted[index] ?? 0;
}

// ------------------------------------------------------------------ bootstrap

export interface BootstrapOptions {
  resamples?: number;
  seed?: number;
  confidence?: number;
}

export function bootstrapIntervals(pairs: ScoredPair[], opts: BootstrapOptions = {}): ConfidenceBundle {
  const resamples = opts.resamples ?? 10_000;
  const seed = opts.seed ?? 20_261_127;
  const confidence = opts.confidence ?? 0.95;
  const labeled = pairs.filter((pair) => pair.label !== "UNCERTAIN");
  const random = mulberry32(seed);
  const precisionSamples: number[] = [];
  const recallSamples: number[] = [];
  const f1Samples: number[] = [];
  const falseMergeSamples: number[] = [];
  for (let i = 0; i < resamples; i += 1) {
    if (labeled.length === 0) break;
    const counts = emptyConfusion();
    for (let j = 0; j < labeled.length; j += 1) {
      const pick = labeled[Math.floor(random() * labeled.length)];
      if (!pick) continue;
      const same = pick.label === "SAME_MOMENT";
      if (same && pick.predictedMerge) counts.truePositives += 1;
      else if (same) counts.falseNegatives += 1;
      else if (pick.predictedMerge) counts.falsePositives += 1;
      else counts.trueNegatives += 1;
    }
    const tp = counts.truePositives;
    const fp = counts.falsePositives;
    const fn = counts.falseNegatives;
    const tn = counts.trueNegatives;
    if (tp + fp > 0) precisionSamples.push(tp / (tp + fp));
    if (tp + fn > 0) recallSamples.push(tp / (tp + fn));
    const precision = safeDiv(tp, tp + fp);
    const recall = safeDiv(tp, tp + fn);
    if (precision + recall > 0) f1Samples.push((2 * precision * recall) / (precision + recall));
    if (fp + tn > 0) falseMergeSamples.push(fp / (fp + tn));
  }
  const alpha = (1 - confidence) / 2;
  const interval = (point: number, samples: number[]): Interval | null => {
    if (samples.length === 0) return null;
    const sorted = [...samples].sort((a, b) => a - b);
    return {
      point: round(point, 4),
      low: round(percentileValue(sorted, alpha), 4),
      high: round(percentileValue(sorted, 1 - alpha), 4),
    };
  };
  const metrics = computeMetrics(pairs);
  return {
    confidence,
    resamples,
    precision: interval(metrics.precision, precisionSamples),
    recall: interval(metrics.recall, recallSamples),
    f1: interval(metrics.f1, f1Samples),
    falseMergeRate: interval(metrics.falseMergeRate, falseMergeSamples),
  };
}

// ---------------------------------------------------------------------- split

export function stratifiedSplit(
  pairs: PairLite[],
  trainFraction: number,
): { train: PairLite[]; holdout: PairLite[] } {
  const byStratum = new Map<string, PairLite[]>();
  for (const pair of pairs) {
    const list = byStratum.get(pair.stratum) ?? [];
    list.push(pair);
    byStratum.set(pair.stratum, list);
  }
  const train: PairLite[] = [];
  const holdout: PairLite[] = [];
  for (const list of byStratum.values()) {
    const sorted = [...list].sort((a, b) => a.pairId.localeCompare(b.pairId));
    const cut = Math.floor(sorted.length * trainFraction);
    train.push(...sorted.slice(0, cut));
    holdout.push(...sorted.slice(cut));
  }
  train.sort((a, b) => a.pairId.localeCompare(b.pairId));
  holdout.sort((a, b) => a.pairId.localeCompare(b.pairId));
  return { train, holdout };
}

// ------------------------------------------------------------------- scoring

function predictionMap(partition: PartitionLite[], pairs: PairLite[]): Map<number, string | null> {
  const bySource = new Map<number, string | null>();
  for (const row of partition) {
    bySource.set(row.sourceIndex, row.status === "ignored" ? null : row.snapshotId);
  }
  const needed = new Set<number>();
  for (const pair of pairs) {
    needed.add(pair.frameA.corpusIndex);
    needed.add(pair.frameB.corpusIndex);
  }
  const out = new Map<number, string | null>();
  for (const index of needed) out.set(index, bySource.get(index) ?? null);
  return out;
}

export function scorePairs(input: {
  pairs: PairLite[];
  labels: Map<string, Label>;
  partition: PartitionLite[];
  split?: "train" | "holdout" | "all";
  trainFraction?: number;
  stratumNames?: Record<string, string>;
  bootstrap?: BootstrapOptions;
}): {
  pairs: ScoredPair[];
  metrics: MetricSet;
  intervals: ConfidenceBundle;
  byStratum: Record<string, { name: string; metrics: MetricSet; intervals: ConfidenceBundle }>;
  missingLabels: string[];
  counts: { train: number; holdout: number };
} {
  const split = input.split ?? "holdout";
  const trainFraction = input.trainFraction ?? 0.7;
  const { train, holdout } = stratifiedSplit(input.pairs, trainFraction);
  const selected = split === "train" ? train : split === "holdout" ? holdout : input.pairs;
  const predictions = predictionMap(input.partition, input.pairs);
  const scored: ScoredPair[] = [];
  const missingLabels: string[] = [];
  for (const pair of selected) {
    const label = input.labels.get(pair.pairId);
    if (!label) missingLabels.push(pair.pairId);
    const snapshotA = predictions.get(pair.frameA.corpusIndex) ?? null;
    const snapshotB = predictions.get(pair.frameB.corpusIndex) ?? null;
    const predictedMerge = snapshotA !== null && snapshotB !== null && snapshotA === snapshotB;
    scored.push({ pair, label: label ?? "UNCERTAIN", predictedMerge, snapshotA, snapshotB });
  }
  const metrics = computeMetrics(scored);
  const intervals = bootstrapIntervals(scored, input.bootstrap);
  const byStratum: Record<string, { name: string; metrics: MetricSet; intervals: ConfidenceBundle }> = {};
  const codes = [...new Set(scored.map((pair) => pair.pair.stratum))].sort();
  for (const code of codes) {
    const subset = scored.filter((pair) => pair.pair.stratum === code);
    byStratum[code] = {
      name: input.stratumNames?.[code] ?? code,
      metrics: computeMetrics(subset),
      intervals: bootstrapIntervals(subset, { ...input.bootstrap, resamples: Math.min(input.bootstrap?.resamples ?? 2000, 4000) }),
    };
  }
  return { pairs: scored, metrics, intervals, byStratum, missingLabels, counts: { train: train.length, holdout: holdout.length } };
}

// -------------------------------------------------------- content retention

function normalizeLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function retentionPrefix(line: string): string | null {
  if (!line) return null;
  if (line.includes("[REDACTED")) return null;
  const truncated = line.endsWith("\u2026") || line.endsWith("...");
  const cleaned = normalizeLine(truncated ? line.replace(/(\u2026|\.\.\.)$/u, "") : line);
  if (cleaned.length < 12) return null;
  return cleaned;
}

export function contentRetention(
  scored: ScoredPair[],
  snapshots: SnapshotLite[],
): { checked: number; retained: number; rate: number; skipped: number } {
  const byId = new Map(snapshots.map((snapshot) => [snapshot.snapshotId, snapshot]));
  let checked = 0;
  let retained = 0;
  let skipped = 0;
  for (const pair of scored) {
    if (pair.label !== "DIFFERENT_MOMENT") continue;
    if (!pair.snapshotA || !pair.snapshotB || pair.snapshotA === pair.snapshotB) continue;
    const snapshotA = byId.get(pair.snapshotA);
    const snapshotB = byId.get(pair.snapshotB);
    if (!snapshotA || !snapshotB) continue;
    const bodyA = normalizeLine(snapshotA.body || snapshotA.content);
    const bodyB = normalizeLine(snapshotB.body || snapshotB.content);
    for (const entry of pair.pair.content.diff ?? []) {
      if (entry.b !== null && entry.b !== undefined) {
        const needle = retentionPrefix(entry.b);
        if (!needle) {
          skipped += 1;
          continue;
        }
        checked += 1;
        if (bodyB.includes(needle)) retained += 1;
      } else if (entry.a !== null) {
        const needle = retentionPrefix(entry.a);
        if (!needle) {
          skipped += 1;
          continue;
        }
        checked += 1;
        if (bodyA.includes(needle)) retained += 1;
      }
    }
  }
  return { checked, retained, rate: checked > 0 ? round(retained / checked, 4) : 1, skipped };
}

// ---------------------------------------------------------------- thresholds

export function sha256File(path: string | null): string | null {
  if (!path || !existsSync(path)) return null;
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function evaluateGates(
  thresholds: Thresholds,
  metrics: MetricSet,
  intervals: ConfidenceBundle,
  byStratum: ScoreResult["byStratum"],
  system: ScoreResult["system"],
  contentRetentionRate: number,
): ThresholdGate[] {
  const gates: ThresholdGate[] = [];
  const observed: Record<string, number | null> = {
    pairwise_merge_precision: metrics.precision,
    pairwise_merge_recall: metrics.recall,
    pairwise_merge_f1: metrics.f1,
    false_merge_rate: metrics.falseMergeRate,
    content_retention_rate: contentRetentionRate,
    duplicate_row_rate: system.duplicateRowRate,
    self_capture_rate: system.selfCaptureRate,
    timeline_hour_accuracy: system.timelineHourAccuracy,
    ingest_latency_p95_ms: system.ingestLatencyP95Ms,
    agent_uia_walk_p95_ms: system.agentWalkP95Ms,
  };
  const ciObserved: Record<string, number | null> = {
    pairwise_merge_precision: intervals.precision?.low ?? null,
    pairwise_merge_recall: intervals.recall?.low ?? null,
    pairwise_merge_f1: intervals.f1?.low ?? null,
    false_merge_rate: intervals.falseMergeRate?.high ?? null,
  };
  for (const [metric, gate] of Object.entries(thresholds.gates)) {
    const value = observed[metric] ?? null;
    const ciValue = ciObserved[metric] ?? null;
    if (value === null) {
      gates.push({
        metric,
        label: gate.label,
        direction: gate.direction,
        point: gate.point ?? null,
        ciBound: gate.ciLower ?? gate.ciUpper ?? null,
        observed: Number.NaN,
        observedCiBound: ciValue,
        pass: false,
        reason: `${metric} is not available for this run`,
      });
      continue;
    }
    const pointOk = gate.point === undefined || (gate.direction === "higher" ? value >= gate.point : value <= gate.point);
    const ciBound = gate.direction === "higher" ? (gate.ciLower ?? null) : (gate.ciUpper ?? null);
    const ciOk = ciBound === null || (ciValue !== null && (gate.direction === "higher" ? ciValue >= ciBound : ciValue <= ciBound));
    gates.push({
      metric,
      label: gate.label,
      direction: gate.direction,
      point: gate.point ?? null,
      ciBound,
      observed: value,
      observedCiBound: ciValue,
      pass: pointOk && ciOk,
      reason: !pointOk
        ? `${gate.direction === "higher" ? "below" : "above"} point threshold ${gate.point}`
        : !ciOk
          ? `confidence bound misses ${gate.direction === "higher" ? "lower" : "upper"} bound ${ciBound}`
          : "met",
    });
  }
  for (const [stratumName, gate] of Object.entries(thresholds.stratumGates ?? {})) {
    const entry = Object.values(byStratum).find((candidate) => candidate.name === stratumName);
    if (!entry) {
      gates.push({
        metric: `stratum:${stratumName}:${gate.metric}`,
        label: gate.label,
        direction: gate.min !== undefined ? "higher" : "lower",
        point: gate.min ?? gate.max ?? null,
        ciBound: null,
        observed: Number.NaN,
        observedCiBound: null,
        pass: false,
        reason: `stratum ${stratumName} is missing from the packet`,
      });
      continue;
    }
    const value = entry.metrics[gate.metric];
    const pass = gate.min !== undefined ? value >= gate.min : value <= (gate.max ?? 0);
    gates.push({
      metric: `stratum:${stratumName}:${gate.metric}`,
      label: gate.label,
      direction: gate.min !== undefined ? "higher" : "lower",
      point: gate.min ?? gate.max ?? null,
      ciBound: null,
      observed: value,
      observedCiBound: null,
      pass,
      reason: pass ? "met" : `${value} misses ${gate.min !== undefined ? "min" : "max"} ${gate.min ?? gate.max}`,
    });
  }
  return gates;
}

export function isTrivialPair(pair: PairLite): boolean {
  const changed = pair.content.changedLineCount ?? 0;
  const equal = pair.content.equal ?? false;
  return equal && changed === 0;
}

function subsetReport(
  name: string,
  description: string,
  scoredPairs: ScoredPair[],
  stratumNames: Record<string, string> | undefined,
  bootstrap: BootstrapOptions,
): SubsetReport {
  const metrics = computeMetrics(scoredPairs);
  const intervals = bootstrapIntervals(scoredPairs, bootstrap);
  const byStratum: SubsetReport["byStratum"] = {};
  const codes = [...new Set(scoredPairs.map((entry) => entry.pair.stratum))].sort();
  for (const code of codes) {
    const subset = scoredPairs.filter((entry) => entry.pair.stratum === code);
    byStratum[code] = {
      name: stratumNames?.[code] ?? code,
      metrics: computeMetrics(subset),
    };
  }
  const labeled = scoredPairs.filter((entry) => entry.label !== "UNCERTAIN");
  return {
    name,
    description,
    pairs: scoredPairs.length,
    labeled: labeled.length,
    same: labeled.filter((entry) => entry.label === "SAME_MOMENT").length,
    different: labeled.filter((entry) => entry.label === "DIFFERENT_MOMENT").length,
    metrics,
    intervals,
    byStratum,
  };
}

export function score(input: ScoreInput, thresholdsPath?: string): ScoreResult {
  const split = input.split ?? input.thresholds.split.gateOn;
  const base = scorePairs({
    pairs: input.pairs,
    labels: input.labels,
    partition: input.partition,
    split,
    trainFraction: input.thresholds.split.trainFraction,
    stratumNames: input.stratumNames,
    bootstrap: {
      resamples: input.thresholds.bootstrap.resamples,
      seed: input.thresholds.bootstrap.seed,
      confidence: input.thresholds.bootstrap.confidence,
    },
  });
  const bootstrapOpts: BootstrapOptions = {
    resamples: input.thresholds.bootstrap.resamples,
    seed: input.thresholds.bootstrap.seed,
    confidence: input.thresholds.bootstrap.confidence,
  };
  const trivialPairs = base.pairs.filter((entry) => isTrivialPair(entry.pair));
  const nonTrivialPairs = base.pairs.filter((entry) => !isTrivialPair(entry.pair));
  const subsets = {
    trivial: subsetReport(
      "trivial-identical",
      "Pairs whose two frames have byte-identical normalized content (no changed lines)",
      trivialPairs,
      input.stratumNames,
      bootstrapOpts,
    ),
    nonTrivial: subsetReport(
      "non-trivial",
      "Pairs where the normalized content differs (content.equal == false or changedLineCount > 0)",
      nonTrivialPairs,
      input.stratumNames,
      bootstrapOpts,
    ),
  };
  const retention = contentRetention(base.pairs, input.snapshots);
  const system = {
    duplicateRowRate: input.replaySummary?.duplicates?.duplicateRate ?? null,
    selfCaptureRate: input.replaySummary?.selfCapture?.rate ?? null,
    timelineHourAccuracy: input.replaySummary?.timeline?.hourAccuracy ?? null,
    ingestLatencyP95Ms: input.latencyP95Ms ?? null,
    agentWalkP95Ms: input.agentWalkP95Ms ?? null,
  };
  const gates = evaluateGates(
    input.thresholds,
    base.metrics,
    base.intervals,
    base.byStratum,
    system,
    retention.rate,
  );
  const labeled = input.pairs.filter((pair) => input.labels.has(pair.pairId)).length;
  const uncertain = [...input.labels.values()].filter((label) => label === "UNCERTAIN").length;
  const missingLabels = base.missingLabels;
  const notes: string[] = [];
  const total = input.pairs.length;
  const uncertainFraction = total > 0 ? uncertain / total : 1;
  let verdict: ScoreResult["verdict"];
  if (missingLabels.length > 0 || labeled < input.thresholds.verdictPolicy.minLabeledPairs) {
    verdict = "INCOMPLETE";
    notes.push(
      `${missingLabels.length} selected pair(s) have no label; ${labeled}/${total} labeled, minimum ${input.thresholds.verdictPolicy.minLabeledPairs}`,
    );
  } else if (uncertainFraction > input.thresholds.verdictPolicy.maxUncertainFraction) {
    verdict = "INCOMPLETE";
    notes.push(
      `uncertain fraction ${round(uncertainFraction, 4)} exceeds ${input.thresholds.verdictPolicy.maxUncertainFraction}`,
    );
  } else {
    verdict = gates.every((gate) => gate.pass) ? "PASS" : "FAIL";
  }
  notes.push(`labels are authoritative: ${total} packet pairs, ${labeled} labeled, ${uncertain} uncertain`);
  return {
    generatedAt: new Date().toISOString(),
    split,
    thresholdsSha256: sha256File(thresholdsPath ?? null),
    counts: {
      pairs: total,
      labeled,
      unlabeled: total - labeled,
      uncertain,
      gatePairs: base.pairs.length,
      trainPairs: base.counts.train,
      holdoutPairs: base.counts.holdout,
    },
    metrics: base.metrics,
    intervals: base.intervals,
    byStratum: base.byStratum,
    subsets,
    contentRetention: retention,
    system,
    gates,
    verdict,
    missingLabels,
    notes,
  };
}

// ------------------------------------------------------------------- parsing

export function parseLabelsCsv(text: string): Map<string, Label> {
  const labels = new Map<string, Label>();
  const lines = text.split(/\r?\n/);
  const header = lines[0]?.trim().toLowerCase();
  if (!header || !header.startsWith("pair_id")) throw new Error("labels CSV must start with pair_id,label");
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]?.trim();
    if (!line) continue;
    const [pairId, rawLabel, ...rest] = line.split(",");
    if (!pairId) throw new Error(`labels line ${i + 1} has no pair id`);
    if (rest.length > 0) throw new Error(`labels line ${i + 1} has too many columns`);
    const label = (rawLabel ?? "").trim().toUpperCase();
    if (label !== "SAME_MOMENT" && label !== "DIFFERENT_MOMENT" && label !== "UNCERTAIN") {
      throw new Error(`labels line ${i + 1} has invalid label "${rawLabel ?? ""}"`);
    }
    if (labels.has(pairId)) throw new Error(`labels line ${i + 1} repeats ${pairId}`);
    labels.set(pairId, label);
  }
  return labels;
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

function readJsonLines<T>(path: string): T[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as T);
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));
  const required = ["pairs", "labels", "partition", "snapshots", "thresholds"];
  for (const key of required) {
    if (!args[key]) {
      console.error(`missing --${key}`);
      process.exit(2);
    }
  }
  try {
    const pairs = readJsonLines<PairLite>(args.pairs as string);
    const labels = parseLabelsCsv(readFileSync(args.labels as string, "utf8"));
    const partition = readJsonLines<PartitionLite>(args.partition as string);
    const snapshots = readJsonLines<SnapshotLite>(args.snapshots as string);
    const thresholds = JSON.parse(readFileSync(args.thresholds as string, "utf8")) as Thresholds;
    const replaySummary = args["replay-summary"] && existsSync(args["replay-summary"])
      ? (JSON.parse(readFileSync(args["replay-summary"], "utf8")) as ReplaySummaryLite)
      : null;
    const latency = args.latency && existsSync(args.latency)
      ? (JSON.parse(readFileSync(args.latency, "utf8")) as { p95: number })
      : null;
    const manifest = args.manifest && existsSync(args.manifest)
      ? (JSON.parse(readFileSync(args.manifest, "utf8")) as {
          captures?: { uiaWalkMs?: { p95?: number } };
          pairs?: { byStratum?: Record<string, { code: string }> };
        })
      : null;
    const stratumNames: Record<string, string> = {};
    for (const [name, bucket] of Object.entries(manifest?.pairs?.byStratum ?? {})) {
      if (bucket && typeof bucket.code === "string") stratumNames[bucket.code] = name;
    }
    const splitArg = args.split === "train" || args.split === "all" ? args.split : "holdout";
    const result = score(
      {
        pairs,
        labels,
        partition,
        snapshots,
        thresholds,
        stratumNames,
        replaySummary,
        latencyP95Ms: latency?.p95 ?? null,
        agentWalkP95Ms: manifest?.captures?.uiaWalkMs?.p95 ?? null,
        split: splitArg,
      },
      args.thresholds,
    );
    const out = args.out;
    if (out) {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600 });
    }
    console.log(
      `score (${result.split}): precision ${result.metrics.precision} recall ${result.metrics.recall} ` +
        `f1 ${result.metrics.f1} false-merge ${result.metrics.falseMergeRate}`,
    );
    console.log(
      `non-trivial (${result.subsets.nonTrivial.pairs} pairs): precision ${result.subsets.nonTrivial.metrics.precision} ` +
        `recall ${result.subsets.nonTrivial.metrics.recall} f1 ${result.subsets.nonTrivial.metrics.f1} ` +
        `false-merge ${result.subsets.nonTrivial.metrics.falseMergeRate}`,
    );
    console.log(
      `trivial (${result.subsets.trivial.pairs} pairs): precision ${result.subsets.trivial.metrics.precision} ` +
        `recall ${result.subsets.trivial.metrics.recall}`,
    );
    console.log(`verdict: ${result.verdict}`);
    for (const gate of result.gates.filter((entry) => !entry.pass)) {
      console.log(`  FAIL ${gate.metric}: observed ${gate.observed} (${gate.reason})`);
    }
  } catch (error) {
    console.error(`score failed: ${(error as Error).message}`);
    process.exit(1);
  }
}
