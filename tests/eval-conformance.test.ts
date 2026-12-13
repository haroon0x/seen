import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseRawJournal, readRawJournal } from "../src/eval/rawframe";
import { removeTempHome, runReplay, type PartitionRow } from "../src/eval/replay";

const DIR = join(import.meta.dir, "..", "eval", "conformance");
const ROWS = readRawJournal(join(DIR, "raw-frames.jsonl"));
const EXPECTED_PARTITION = readFileSync(join(DIR, "expected-partition.jsonl"), "utf8").replace(/\r\n/g, "\n");
const EXPECTED_SUMMARY = readFileSync(join(DIR, "expected-summary.json"), "utf8").replace(/\r\n/g, "\n");
const CONFIG = { capture: { intervalMs: 4000 } };

function groupBySnapshot(partition: PartitionRow[]): number[][] {
  const groups = new Map<string, number[]>();
  for (const row of partition) {
    if (row.status === "ignored") continue;
    const key = row.snapshotId ?? "none";
    const list = groups.get(key) ?? [];
    if (!list.includes(row.sourceIndex)) list.push(row.sourceIndex);
    groups.set(key, list);
  }
  return [...groups.entries()]
    .map(([, sources]) => [...sources].sort((a, b) => a - b))
    .sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0));
}

function snapshotOf(partition: PartitionRow[], sourceIndex: number): string | null {
  return partition.find((row) => row.sourceIndex === sourceIndex)?.snapshotId ?? null;
}

describe("conformance fixture: capture identity", () => {
  it("replays deterministically to the checked-in expected partition and summary", () => {
    const first = runReplay({ rows: ROWS, configPatch: CONFIG });
    const second = runReplay({ rows: ROWS, configPatch: CONFIG });
    expect(first.partitionJsonl).toBe(EXPECTED_PARTITION);
    expect(first.summaryJson).toBe(EXPECTED_SUMMARY);
    expect(second.partitionJsonl).toBe(first.partitionJsonl);
    expect(second.summary.mode.recordedFrameMismatches).toBe(0);
  });

  it("keeps a title-race page in one snapshot even when title stamps disagree", () => {
    const result = runReplay({ rows: ROWS, configPatch: CONFIG });
    expect(snapshotOf(result.partition, 0)).toBe(snapshotOf(result.partition, 1));
    expect(snapshotOf(result.partition, 1)).toBe(snapshotOf(result.partition, 2));
  });

  it("merges timer line insertions and removals (line counts shift)", () => {
    const result = runReplay({ rows: ROWS, configPatch: CONFIG });
    for (const index of [3, 4, 5, 6]) {
      expect(snapshotOf(result.partition, index)).toBe(snapshotOf(result.partition, 3));
    }
  });

  it("splits appended chat messages and changed article paragraphs", () => {
    const result = runReplay({ rows: ROWS, configPatch: CONFIG });
    expect(snapshotOf(result.partition, 7)).not.toBe(snapshotOf(result.partition, 8));
    expect(snapshotOf(result.partition, 8)).not.toBe(snapshotOf(result.partition, 9));
    expect(snapshotOf(result.partition, 10)).not.toBe(snapshotOf(result.partition, 11));
  });

  it("ignores secure fields and Seen's own UI", () => {
    const result = runReplay({ rows: ROWS, configPatch: CONFIG });
    const secure = result.partition.find((row) => row.frameId === "conf-0040");
    const self = result.partition.find((row) => row.frameId === "conf-0050");
    expect(secure?.status).toBe("ignored");
    expect(secure?.ignoredReason).toBe("secure_input");
    expect(self?.status).toBe("ignored");
    expect(self?.ignoredReason).toBe("blacklisted");
    expect(result.summary.selfCapture.rows).toBe(0);
  });

  it("keeps clock jumps backward deterministic and free of negative dwell time", () => {
    const result = runReplay({ rows: ROWS, configPatch: CONFIG });
    const forward = result.partition.find((row) => row.frameId === "conf-0060");
    const backward = result.partition.find((row) => row.frameId === "conf-0061");
    expect(forward?.snapshotId).toBe(backward?.snapshotId);
    expect(backward!.durationS).toBeGreaterThanOrEqual(forward!.durationS);
    expect(backward!.durationS).toBe(4);
    const snapshot = result.snapshots.find((entry) => entry.snapshotId === forward?.snapshotId);
    expect(snapshot?.lastSeenAt).toBe(1_800_000_030);
  });

  it("credits DST-boundary frames to the hour of their own frozen clock", () => {
    const result = runReplay({ rows: ROWS, configPatch: CONFIG });
    const first = result.partition.find((row) => row.frameId === "conf-0062");
    const second = result.partition.find((row) => row.frameId === "conf-0063");
    expect(first?.snapshotId).toBe(second?.snapshotId);
    const hours = result.activity
      .filter((event) => event.snapshotId === first?.snapshotId)
      .map((event) => event.hourTs)
      .sort((a, b) => a - b);
    expect(hours).toEqual([
      Math.floor(1_772_953_170 / 3600) * 3600,
      Math.floor(1_772_953_230 / 3600) * 3600,
    ]);
    expect(result.summary.timeline.hourAccuracy).toBe(1);
  });

  it("is order independent for the grouping it is asked to make", () => {
    const fileOrder = runReplay({ rows: ROWS, configPatch: CONFIG });
    const shuffledOrder = runReplay({ rows: ROWS, configPatch: CONFIG, order: "shuffle", shuffleSeed: 77 });
    expect(groupBySnapshot(shuffledOrder.partition)).toEqual(groupBySnapshot(fileOrder.partition));
  });

  it("is idempotent when the same frames are replayed into the same database", () => {
    const home = mkdtempSync(join(tmpdir(), "seen-eval-conformance-"));
    try {
      const first = runReplay({ rows: ROWS, configPatch: CONFIG, home, keepHome: true });
      const second = runReplay({ rows: ROWS, configPatch: CONFIG, home, keepHome: true });
      expect(second.summary.snapshots.distinct).toBe(first.summary.snapshots.distinct);
      expect(second.summary.frames.inserted).toBe(0);
      expect(groupBySnapshot(second.partition)).toEqual(groupBySnapshot(first.partition));
    } finally {
      // runReplay has closed its database handle before returning; the
      // helper finishes the release on Windows before removing the home.
      removeTempHome(home);
    }
  });

  it("recovers after a process restart by continuing the same database", () => {
    const home = mkdtempSync(join(tmpdir(), "seen-eval-restart-"));
    try {
      const whole = runReplay({ rows: ROWS, configPatch: CONFIG });
      const splitAt = 7;
      const firstHalf = runReplay({ rows: ROWS.slice(0, splitAt), configPatch: CONFIG, home, keepHome: true });
      const secondHalf = runReplay({ rows: ROWS.slice(splitAt), configPatch: CONFIG, home, keepHome: true });
      const shifted = secondHalf.partition.map((row) => ({ ...row, sourceIndex: row.sourceIndex + splitAt }));
      const combined = [...groupBySnapshot(firstHalf.partition), ...groupBySnapshot(shifted)];
      const normalize = (groups: number[][]): number[][] => {
        const merged: number[][] = [];
        for (const group of groups) {
          const target = merged.find((entry) => entry.some((value) => group.includes(value)));
          if (target) target.push(...group);
          else merged.push([...group]);
        }
        return merged.map((group) => [...new Set(group)].sort((a, b) => a - b)).sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0));
      };
      expect(normalize(combined)).toEqual(groupBySnapshot(whole.partition));
      expect(secondHalf.summary.frames.inserted).toBeLessThanOrEqual(whole.summary.snapshots.distinct);
    } finally {
      // runReplay has closed its database handle before returning; the
      // helper finishes the release on Windows before removing the home.
      removeTempHome(home);
    }
  });
});

describe("malformed input handling", () => {
  it("rejects structurally invalid raw journal lines", () => {
    expect(() => parseRawJournal("{not json}")).toThrow();
    expect(() => parseRawJournal(JSON.stringify({ capturedAt: 1, app: "x" }))).toThrow();
    expect(() => parseRawJournal(JSON.stringify({ capturedAt: 0, app: "x", nodes: [] }))).toThrow();
    expect(() => parseRawJournal(JSON.stringify({ app: "x", nodes: [] }))).toThrow();
    expect(() => parseRawJournal(JSON.stringify({ capturedAt: 1, app: "", nodes: [] }))).toThrow();
  });

  it("replays a structurally odd but parseable tree without crashing", () => {
    const base = JSON.parse(JSON.stringify(ROWS[0])) as Record<string, unknown>;
    const odd = {
      ...base,
      rowId: "conf-odd-tree",
      nodes: [
        { index: 0, depth: 0, controlType: "Window", name: "Conf Odd - Conf Chrome", value: "", focused: false, offscreen: false, rect: null },
        { index: 1, depth: -3, controlType: "Text", name: "Odd page body text that is long enough to keep", value: "", focused: false, offscreen: true },
        { index: 2, depth: 400, controlType: "Text", name: "Second odd line", value: 42, focused: true },
      ],
    };
    const result = runReplay({ rows: [odd as never], configPatch: CONFIG });
    expect(result.summary.frames.total).toBe(1);
    expect(result.summary.frames.inserted + result.summary.frames.ignored).toBe(1);
  });

  it("tolerates malformed frame fields at the ingest boundary", () => {
    const malformed = [
      { app: 123, content: "Some text that survives app normalization" },
      { app: "Conf Chrome", content: null, body: null },
      { app: "Conf Chrome", content: "", windowTitle: 7 },
    ];
    const rows = malformed.map((frame, index) => ({
      schemaVersion: 1,
      rowId: `conf-malformed-${index}`,
      capturedAt: 1_800_000_000 + index,
      app: "Conf Chrome",
      windowTitle: "",
      url: null,
      domain: null,
      nodes: [],
      frame,
    }));
    const result = runReplay({ rows: rows as never, configPatch: CONFIG, frameSource: "recorded" });
    expect(result.summary.frames.total).toBe(3);
    expect(result.summary.frames.ignored).toBeGreaterThanOrEqual(1);
  });
});
