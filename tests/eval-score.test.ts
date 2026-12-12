import { describe, expect, it } from "bun:test";
import {
  bootstrapIntervals,
  computeMetrics,
  parseLabelsCsv,
  score,
  stratifiedSplit,
  type Label,
  type PairLite,
  type PartitionLite,
  type ScoredPair,
  type SnapshotLite,
  type Thresholds,
} from "../src/eval/score";

function pair(pairId: string, stratum: string, a: number, b: number): PairLite {
  return {
    pairId,
    stratum,
    frameA: { corpusIndex: a },
    frameB: { corpusIndex: b },
    content: { diff: [] },
  };
}

function scored(pairId: string, stratum: string, label: Label, predictedMerge: boolean): ScoredPair {
  return { pair: pair(pairId, stratum, 0, 1), label, predictedMerge, snapshotA: "s1", snapshotB: predictedMerge ? "s1" : "s2" };
}

const THRESHOLDS: Thresholds = {
  version: 1,
  frozenAt: "2026-11-27T00:00:00Z",
  labelsAuthoritative: true,
  split: { trainFraction: 0.7, seed: 1, gateOn: "holdout" },
  bootstrap: { resamples: 500, seed: 7, confidence: 0.95 },
  gates: {
    pairwise_merge_precision: { label: "precision", direction: "higher", point: 0.5, ciLower: 0.4 },
    pairwise_merge_recall: { label: "recall", direction: "higher", point: 0.5, ciLower: 0.4 },
    pairwise_merge_f1: { label: "f1", direction: "higher", point: 0.5, ciLower: 0.4 },
    false_merge_rate: { label: "false merge", direction: "lower", point: 0.5, ciUpper: 0.6 },
    content_retention_rate: { label: "retention", direction: "higher", point: 0.9 },
    duplicate_row_rate: { label: "duplicates", direction: "lower", point: 0.01 },
    self_capture_rate: { label: "self capture", direction: "lower", point: 0.0 },
    timeline_hour_accuracy: { label: "timeline", direction: "higher", point: 0.99 },
    ingest_latency_p95_ms: { label: "latency", direction: "lower", point: 50 },
    agent_uia_walk_p95_ms: { label: "walk", direction: "lower", point: 1500 },
  },
  stratumGates: {
    "timer-only": { metric: "recall", min: 0.5, label: "timer" },
  },
  verdictPolicy: { minLabeledPairs: 4, maxUncertainFraction: 0.5 },
};

describe("score metric math", () => {
  it("computes precision/recall/F1/false-merge from labeled pairs", () => {
    const metrics = computeMetrics([
      scored("p1", "timer-only", "SAME_MOMENT", true),
      scored("p2", "timer-only", "SAME_MOMENT", false),
      scored("p3", "timer-only", "DIFFERENT_MOMENT", true),
      scored("p4", "timer-only", "DIFFERENT_MOMENT", false),
      scored("p5", "timer-only", "UNCERTAIN", true),
    ]);
    expect(metrics.truePositives).toBe(1);
    expect(metrics.falseNegatives).toBe(1);
    expect(metrics.falsePositives).toBe(1);
    expect(metrics.trueNegatives).toBe(1);
    expect(metrics.precision).toBe(0.5);
    expect(metrics.recall).toBe(0.5);
    expect(metrics.f1).toBe(0.5);
    expect(metrics.falseMergeRate).toBe(0.5);
    expect(metrics.labeled).toBe(4);
    expect(metrics.uncertain).toBe(1);
  });

  it("produces deterministic bootstrap intervals that bracket the point estimate", () => {
    const pairs = [
      ...Array.from({ length: 20 }, (_, i) => scored(`t${i}`, "timer-only", "SAME_MOMENT", true)),
      ...Array.from({ length: 3 }, (_, i) => scored(`f${i}`, "timer-only", "SAME_MOMENT", false)),
      ...Array.from({ length: 2 }, (_, i) => scored(`d${i}`, "timer-only", "DIFFERENT_MOMENT", false)),
    ];
    const first = bootstrapIntervals(pairs, { resamples: 800, seed: 42 });
    const second = bootstrapIntervals(pairs, { resamples: 800, seed: 42 });
    expect(second).toEqual(first);
    expect(first.precision).not.toBeNull();
    expect(first.precision!.low).toBeLessThanOrEqual(first.precision!.point);
    expect(first.precision!.high).toBeGreaterThanOrEqual(first.precision!.point);
    expect(first.precision!.point).toBe(1);
  });

  it("splits deterministically by stratum", () => {
    const pairs = Array.from({ length: 10 }, (_, i) => pair(`p${String(i).padStart(2, "0")}`, "timer-only", i, i + 1));
    const first = stratifiedSplit(pairs, 0.7);
    const second = stratifiedSplit(pairs, 0.7);
    expect(first.train.map((p) => p.pairId)).toEqual(second.train.map((p) => p.pairId));
    expect(first.train.length).toBe(7);
    expect(first.holdout.length).toBe(3);
  });

  it("parses labels strictly and rejects bad files", () => {
    const labels = parseLabelsCsv("pair_id,label\np1,SAME_MOMENT\np2,different_moment\n");
    expect(labels.get("p1")).toBe("SAME_MOMENT");
    expect(labels.get("p2")).toBe("DIFFERENT_MOMENT");
    expect(() => parseLabelsCsv("pair_id,label\np1,MAYBE\n")).toThrow();
    expect(() => parseLabelsCsv("pair_id,label\np1,SAME_MOMENT\np1,SAME_MOMENT\n")).toThrow();
  });
});

describe("full score pipeline", () => {
  function buildCorpus(): {
    pairs: PairLite[];
    labels: Map<string, Label>;
    partition: PartitionLite[];
    snapshots: SnapshotLite[];
  } {
    const pairs: PairLite[] = [];
    const partition: PartitionLite[] = [];
    const labels = new Map<string, Label>();
    // 12 timer pairs that merge, 5 substantive pairs that split, 2 pairs left.
    for (let i = 0; i < 12; i += 1) {
      pairs.push(pair(`p${100 + i}`, "s01", i * 2, i * 2 + 1));
      partition.push({ sourceIndex: i * 2, snapshotId: `snap-${i}`, status: "inserted" });
      partition.push({ sourceIndex: i * 2 + 1, snapshotId: `snap-${i}`, status: "updated" });
      labels.set(`p${100 + i}`, "SAME_MOMENT");
    }
    for (let i = 0; i < 5; i += 1) {
      pairs.push({
        ...pair(`p${200 + i}`, "s05", 100 + i * 2, 101 + i * 2),
        content: { diff: [{ line: 3, a: "old substantive paragraph text that should be kept", b: "new substantive paragraph text that should be kept" }] },
      });
      partition.push({ sourceIndex: 100 + i * 2, snapshotId: `snap-b${i}`, status: "inserted" });
      partition.push({ sourceIndex: 101 + i * 2, snapshotId: `snap-a${i}`, status: "inserted" });
      labels.set(`p${200 + i}`, "DIFFERENT_MOMENT");
    }
    const snapshots: SnapshotLite[] = pairs
      .filter((entry) => entry.stratum === "s05")
      .flatMap((entry, i) => [
        {
          snapshotId: `snap-b${i}`,
          content: "",
          body: "old substantive paragraph text that should be kept and more body text",
          surface: "chrome|fixture.test",
          app: "chrome",
        },
        {
          snapshotId: `snap-a${i}`,
          content: "",
          body: "new substantive paragraph text that should be kept and more body text",
          surface: "chrome|fixture.test",
          app: "chrome",
        },
      ]);
    return { pairs, labels, partition, snapshots };
  }

  it("scores a complete, correct run as PASS against modest thresholds", () => {
    const corpus = buildCorpus();
    const stratumNames = { s01: "timer-only", s05: "substantive-body" };
    const result = score(
      {
        ...corpus,
        thresholds: THRESHOLDS,
        stratumNames,
        split: "all",
        replaySummary: {
          duplicates: { duplicateRows: 0, duplicateRate: 0, exactGroups: 0 },
          selfCapture: { rows: 0, rate: 0 },
          timeline: { hourAccuracy: 1, framesChecked: 34, hoursMatched: 34 },
        },
        latencyP95Ms: 4,
        agentWalkP95Ms: 600,
      },
      undefined,
    );
    if (result.verdict !== "PASS") console.log(JSON.stringify(result.gates.filter((g) => !g.pass), null, 2));
    expect(result.verdict).toBe("PASS");
    expect(result.metrics.precision).toBe(1);
    expect(result.contentRetention.rate).toBe(1);
    expect(result.contentRetention.checked).toBeGreaterThan(0);
  });

  it("separates trivial identical pairs from the non-trivial subset", () => {
    const corpus = buildCorpus();
    // Mark the timer SAME pairs as trivial identical frames.
    for (const pair of corpus.pairs) {
      if (pair.stratum === "s01") {
        pair.content = { equal: true, changedLineCount: 0, diff: [] };
      }
    }
    const result = score({ ...corpus, thresholds: THRESHOLDS, split: "all" });
    expect(result.subsets.trivial.pairs).toBe(12);
    expect(result.subsets.trivial.metrics.recall).toBe(1);
    expect(result.subsets.nonTrivial.pairs).toBe(5);
    expect(result.subsets.nonTrivial.metrics.precision).toBe(0); // no positive predictions in the subset
    expect(result.subsets.nonTrivial.metrics.trueNegatives).toBe(5);
    expect(result.subsets.nonTrivial.metrics.falseMergeRate).toBe(0);
  });

  it("reports INCOMPLETE when labels are missing", () => {
    const corpus = buildCorpus();
    corpus.labels.delete("p100");
    const result = score({ ...corpus, thresholds: THRESHOLDS, split: "all" });
    expect(result.verdict).toBe("INCOMPLETE");
    expect(result.missingLabels).toContain("p100");
  });
});
