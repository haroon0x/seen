/**
 * Root-cause classifier for every pairwise misclassification.
 *
 * Takes a replay partition and the frozen labels, lists every false merge and
 * false split with the changed lines that explain it, and buckets the cause.
 * Used in Phase 3 to separate "policy missing a normalization" from "policy
 * merging different moments". Writes `eval/evidence/root-cause.json`.
 *
 * Run: bun src/eval/root-cause.ts \
 *   --pairs eval/pairs/pairs.jsonl --labels eval/pairs/LABEL-TEMPLATE.csv \
 *   --partition /tmp/seen-eval-raw/replay-phase3/partition.jsonl \
 *   --out eval/evidence/root-cause.json
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { parseLabelsCsv, type Label, type PairLite, type PartitionLite } from "./score";

interface Cause {
  pairId: string;
  stratum: string;
  label: Label;
  predicted: "merged" | "split";
  sameSnapshot: boolean;
  cause: CauseBucket;
  evidenceLines: string[];
}

type CauseBucket =
  | "false-split:window-title-line-retained"
  | "false-split:tab-memory-suffix-retained"
  | "false-split:document-title-url-line-retained"
  | "false-split:title-stamp-race"
  | "false-split:volatile-value-line"
  | "false-split:content-line"
  | "false-split:line-insertion-removal"
  | "false-split:other"
  | "false-merge:short-volatile-looking-change"
  | "false-merge:substantive-change"
  | "false-merge:large-overlap"
  | "false-merge:other";

const WINDOW_TITLE_LINE = /^.{1,300} - (?:Brave|Google Chrome|Chromium|Microsoft Edge|Firefox|Safari|Arc|Opera|Vivaldi)$/i;
const MEMORY_SUFFIX_LINE = /^.{1,300} - Memory usage - [\d.,]+ (?:B|KB|MB|GB|TB)$/i;
const DOC_TITLE_URL_LINE = /^.{1,300}:\s*https?:\/\/\S+$/i;
const VOLATILE_LINE =
  /(?:\b\d+(?:\.\d+)?\s*(?:ms|s|sec|secs|m|min|mins|h|hr|hrs|MB|GB|KB|TB|%)\b|\b\d{1,2}:\d{2}(?::\d{2})?\b|\b[\d,]+\s+(?:views?|likes?|subscribers?|unread|notifications?|items?)\b|\b(?:memory|usage|cpu|elapsed|loading|updated)\b)/i;

function classifySplit(pair: PairLite): { bucket: CauseBucket; evidence: string[] } {
  const diff = pair.content.diff ?? [];
  const evidence: string[] = [];
  const tags = new Set<CauseBucket>();
  let changedLineCount = 0;
  for (const entry of diff) {
    const side = entry.b ?? entry.a ?? "";
    if (side) evidence.push(side.slice(0, 120));
    changedLineCount += 1;
    if (WINDOW_TITLE_LINE.test(side)) tags.add("false-split:window-title-line-retained");
    else if (MEMORY_SUFFIX_LINE.test(side)) tags.add("false-split:tab-memory-suffix-retained");
    else if (DOC_TITLE_URL_LINE.test(side)) tags.add("false-split:document-title-url-line-retained");
    else if (side.length <= 120 && VOLATILE_LINE.test(side)) tags.add("false-split:volatile-value-line");
    else if (side.length > 120) tags.add("false-split:content-line");
    if (entry.a === null || entry.b === null) tags.add("false-split:line-insertion-removal");
  }
  const hasRace = diff.some((entry) => {
    const left = entry.a ?? "";
    const right = entry.b ?? "";
    if (!WINDOW_TITLE_LINE.test(left) && !WINDOW_TITLE_LINE.test(right)) return false;
    const number = (value: string): string => /\b(\d{1,3})\b/.exec(value)?.[1] ?? "";
    return number(left) !== number(right);
  });
  if (hasRace) tags.add("false-split:title-stamp-race");
  if (changedLineCount > 0 && pair.content.changedLineCount === undefined) tags.add("false-split:other");
  const priority: CauseBucket[] = [
    "false-split:document-title-url-line-retained",
    "false-split:window-title-line-retained",
    "false-split:tab-memory-suffix-retained",
    "false-split:title-stamp-race",
    "false-split:volatile-value-line",
    "false-split:line-insertion-removal",
    "false-split:content-line",
    "false-split:other",
  ];
  const bucket = priority.find((candidate) => tags.has(candidate)) ?? "false-split:other";
  return { bucket, evidence: evidence.slice(0, 4) };
}

function classifyMerge(pair: PairLite): { bucket: CauseBucket; evidence: string[] } {
  const diff = pair.content.diff ?? [];
  const evidence = diff.slice(0, 4).map((entry) => (entry.b ?? entry.a ?? "").slice(0, 120));
  const changed = diff.map((entry) => entry.b ?? entry.a ?? "");
  const shortVolatile = changed.length > 0 && changed.every((line) => line.length <= 120 && VOLATILE_LINE.test(line));
  if (pair.content.equal) return { bucket: "false-merge:other", evidence };
  if (shortVolatile) return { bucket: "false-merge:short-volatile-looking-change", evidence };
  if (changed.some((line) => line.length > 120)) return { bucket: "false-merge:substantive-change", evidence };
  return { bucket: "false-merge:large-overlap", evidence };
}

export interface RootCauseReport {
  generatedAt: string;
  partition: string;
  totals: { pairs: number; falseMerges: number; falseSplits: number };
  byStratum: Record<string, { falseMerges: number; falseSplits: number }>;
  buckets: Record<string, number>;
  cases: Cause[];
}

export function rootCause(opts: {
  pairs: PairLite[];
  labels: Map<string, Label>;
  partition: PartitionLite[];
  partitionLabel?: string;
  includeEvidence?: boolean;
}): RootCauseReport {
  const snapshotBySource = new Map<number, string | null>();
  for (const row of opts.partition) {
    snapshotBySource.set(row.sourceIndex, row.status === "ignored" ? null : row.snapshotId);
  }
  const byStratum: RootCauseReport["byStratum"] = {};
  const buckets: Record<string, number> = {};
  const cases: Cause[] = [];
  let falseMerges = 0;
  let falseSplits = 0;
  for (const pair of opts.pairs) {
    const label = opts.labels.get(pair.pairId);
    if (!label || label === "UNCERTAIN") continue;
    const snapshotA = snapshotBySource.get(pair.frameA.corpusIndex) ?? null;
    const snapshotB = snapshotBySource.get(pair.frameB.corpusIndex) ?? null;
    const predicted = snapshotA !== null && snapshotB !== null && snapshotA === snapshotB ? "merged" : "split";
    const shouldMerge = label === "SAME_MOMENT";
    if ((predicted === "merged") === shouldMerge) continue;
    const stratum = pair.stratum;
    const bucketFor = byStratum[stratum] ?? { falseMerges: 0, falseSplits: 0 };
    byStratum[stratum] = bucketFor;
    const classified = predicted === "split" ? classifySplit(pair) : classifyMerge(pair);
    if (predicted === "split") {
      falseSplits += 1;
      bucketFor.falseSplits += 1;
    } else {
      falseMerges += 1;
      bucketFor.falseMerges += 1;
    }
    buckets[classified.bucket] = (buckets[classified.bucket] ?? 0) + 1;
    cases.push({
      pairId: pair.pairId,
      stratum,
      label,
      predicted,
      sameSnapshot: predicted === "merged",
      cause: classified.bucket,
      evidenceLines: opts.includeEvidence === false ? [] : classified.evidence,
    });
  }
  return {
    generatedAt: new Date().toISOString(),
    partition: opts.partitionLabel ?? "",
    totals: { pairs: opts.pairs.length, falseMerges, falseSplits },
    byStratum,
    buckets,
    cases,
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
  try {
    const pairs = args.pairs ? readJsonLines<PairLite>(args.pairs) : readJsonLines<PairLite>("eval/pairs/pairs.jsonl");
    const labels = parseLabelsCsv(readFileSync(args.labels ?? "eval/pairs/LABEL-TEMPLATE.csv", "utf8"));
    const partition = readJsonLines<PartitionLite>(args.partition as string);
    const report = rootCause({
      pairs,
      labels,
      partition,
      partitionLabel: args.partition,
      includeEvidence: args.evidence !== "false",
    });
    const out = args.out ?? "eval/evidence/root-cause.json";
    mkdirSync(dirname(out), { recursive: true, mode: 0o700 });
    writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
    console.log(
      `root-cause: ${report.totals.falseMerges} false merges, ${report.totals.falseSplits} false splits`,
    );
    for (const [bucket, count] of Object.entries(report.buckets).sort((a, b) => b[1] - a[1])) {
      console.log(`  ${bucket}: ${count}`);
    }
  } catch (error) {
    console.error(`root-cause failed: ${(error as Error).message}`);
    process.exit(1);
  }
}
