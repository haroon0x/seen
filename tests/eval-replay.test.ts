import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CaptureFrame } from "@shared/types";
import { fixtureRows } from "../src/eval/build-fixtures";
import {
  buildFrameFromNodes,
  convertToHttpUrl,
  parseRawJournal,
  readRawJournal,
  resolveFrame,
  type RawJournalRow,
} from "../src/eval/rawframe";
import { removeTempHome, runReplay, shuffled, replayPlan, type PartitionRow } from "../src/eval/replay";

const FIXTURE = join(import.meta.dir, "..", "eval", "fixtures", "raw-journal.fixture.jsonl");
const FIXTURE_TEXT = readFileSync(FIXTURE, "utf8");
const FIXTURE_ROWS = readRawJournal(FIXTURE);
const T0 = 1_800_000_000;
const CONFIG = { capture: { intervalMs: 4000 } };

function groupBySnapshot(partition: PartitionRow[]): Array<{ snapshot: string; sources: number[] }> {
  const groups = new Map<string, number[]>();
  for (const row of partition) {
    if (row.status === "ignored") continue;
    const key = row.snapshotId ?? "none";
    const list = groups.get(key) ?? [];
    if (!list.includes(row.sourceIndex)) list.push(row.sourceIndex);
    groups.set(key, list);
  }
  return [...groups.entries()]
    .map(([snapshot, sources]) => ({ snapshot, sources: [...sources].sort((a, b) => a - b) }))
    .sort((a, b) => (a.sources[0] ?? 0) - (b.sources[0] ?? 0));
}

describe("raw journal parsing and frame rebuild", () => {
  it("parses the committed synthetic fixture and rebuilds every recorded frame exactly", () => {
    const rows = parseRawJournal(FIXTURE_TEXT);
    expect(rows.length).toBe(12);
    for (const row of rows) {
      expect(row.nodes.length).toBeGreaterThan(0);
      const resolved = resolveFrame(row, { frameSource: "raw" });
      expect(resolved.recordedMatch).toBe(true);
      expect(resolved.recordedDiff).toEqual([]);
    }
  });

  it("rebuilds from raw nodes, not from the recorded frame", () => {
    const row = fixtureRows()[0] as RawJournalRow;
    const tampered: RawJournalRow = {
      ...row,
      frame: { ...(row.frame as CaptureFrame), content: "tampered recorded content" },
    };
    const resolved = resolveFrame(tampered, { frameSource: "raw" });
    expect(resolved.recordedMatch).toBe(false);
    expect(resolved.frame.content).not.toBe("tampered recorded content");
    expect(resolved.frame.content).toContain("Clock: 1.0 s");
  });

  it("mirrors the agent's URL handling for address and document nodes", () => {
    expect(convertToHttpUrl("example.test/a")).toBe("https://example.test/a");
    expect(convertToHttpUrl("http://example.test/a")).toBe("http://example.test/a");
    expect(convertToHttpUrl("localhost:7788/timer")).toBeNull();
    expect(convertToHttpUrl("timer.seen.eval.localhost:7788/timer")).toBe(
      "https://timer.seen.eval.localhost:7788/timer",
    );
    expect(convertToHttpUrl("not a url")).toBeNull();
  });

  it("applies the maxChars cap and the clipboard prefix like the agent", () => {
    const row = fixtureRows()[0] as RawJournalRow;
    const clipped = buildFrameFromNodes({ ...row, limits: { ...row.limits, maxChars: 40 } });
    expect(clipped.content.length).toBeLessThanOrEqual(40);
    const withClipboard = buildFrameFromNodes({ ...row, clipboard: "copied fixture line" });
    expect(withClipboard.content.startsWith("Clipboard: copied fixture line\n")).toBe(true);
  });
});

describe("replay determinism and identity decisions", () => {
  it("produces a byte-identical partition on two runs", () => {
    const first = runReplay({ rows: FIXTURE_ROWS, configPatch: CONFIG });
    const second = runReplay({ rows: FIXTURE_ROWS, configPatch: CONFIG });
    expect(second.partitionJsonl).toBe(first.partitionJsonl);
    expect(second.partitionSha256).toBe(first.partitionSha256);
    expect(second.summaryJson).toBe(first.summaryJson);
    expect(second.snapshots.length).toBe(first.snapshots.length);
  });

  it("freezes the clock at each frame timestamp and credits dwell time deterministically", () => {
    const result = runReplay({ rows: FIXTURE_ROWS, configPatch: CONFIG });
    const timerRows = result.partition.filter((row) => row.sourceIndex <= 2);
    expect(timerRows.length).toBe(3);
    expect(timerRows[0]?.status).toBe("inserted");
    expect(timerRows[1]?.status).toBe("updated");
    expect(timerRows[2]?.status).toBe("updated");
    expect(timerRows[0]?.capturedAt).toBe(T0);
    expect(timerRows[2]?.capturedAt).toBe(T0 + 4);
    // first sighting credits one interval slice (4s), each re-sighting adds 2s.
    expect(timerRows[0]?.durationS).toBe(4);
    expect(timerRows[2]?.durationS).toBe(8);
    const timerSnapshot = result.snapshots.find((row) => row.capturedAt === T0);
    expect(timerSnapshot).toBeDefined();
    expect(timerSnapshot!.lastSeenAt).toBe(T0 + 6);
    expect(timerSnapshot!.sightingCount).toBe(4);
  });

  it("merges timer-only, focus-only and title-only changes, and splits substantive body changes", () => {
    const result = runReplay({ rows: FIXTURE_ROWS, configPatch: CONFIG });
    const groups = groupBySnapshot(result.partition);
    const groupFor = (sourceIndex: number): number[] =>
      groups.find((group) => group.sources.includes(sourceIndex))?.sources ?? [];
    expect(groupFor(0)).toEqual([0, 1, 2, 11]);
    expect(groupFor(3)).toEqual([3, 4]);
    expect(groupFor(5)).toEqual([5, 6]);
    expect(groupFor(7)).toEqual([7]);
    expect(groupFor(8)).toEqual([8]);
    // self capture and password frames never create snapshots
    const ignored = result.partition.filter((row) => row.status === "ignored");
    expect(ignored.map((row) => row.ignoredReason).sort()).toEqual(["blacklisted", "secure_input"]);
    expect(result.summary.selfCapture.rows).toBe(0);
    expect(result.summary.timeline.hourAccuracy).toBe(1);
    expect(result.summary.duplicates.duplicateRows).toBe(0);
  });

  it("is order independent for the grouping it is asked to make", () => {
    const fileOrder = runReplay({ rows: FIXTURE_ROWS, configPatch: CONFIG });
    const shuffledOrder = runReplay({
      rows: FIXTURE_ROWS,
      configPatch: CONFIG,
      order: "shuffle",
      shuffleSeed: 1234,
    });
    const groupings = (partition: PartitionRow[]): number[][] =>
      groupBySnapshot(partition).map((group) => group.sources);
    expect(groupings(shuffledOrder.partition)).toEqual(groupings(fileOrder.partition));
    expect(shuffledOrder.summary.snapshots.distinct).toBe(fileOrder.summary.snapshots.distinct);
    expect(shuffledOrder.summary.frames.ignored).toBe(fileOrder.summary.frames.ignored);
  });

  it("injects duplicate frames without changing the partition's grouping", () => {
    const base = runReplay({ rows: FIXTURE_ROWS, configPatch: CONFIG });
    const duplicated = runReplay({ rows: FIXTURE_ROWS, configPatch: CONFIG, duplicates: "each" });
    expect(duplicated.partition.length).toBe(base.partition.length * 2);
    expect(groupBySnapshot(duplicated.partition)).toEqual(groupBySnapshot(base.partition));
    expect(duplicated.summary.snapshots.distinct).toBe(base.summary.snapshots.distinct);

    const baseGroupOf = new Map<number, string>();
    for (const group of groupBySnapshot(base.partition)) {
      for (const source of group.sources) baseGroupOf.set(source, group.snapshot);
    }
    const duplicateRows = duplicated.partition.filter((row) => row.duplicate);
    expect(duplicateRows.length).toBe(base.partition.length);
    for (const row of duplicateRows) {
      if (row.status === "ignored") continue;
      expect(row.snapshotId).toBe(baseGroupOf.get(row.sourceIndex) ?? null);
      expect(row.status).toBe("updated");
    }
  });

  it("is idempotent when the same journal is replayed into the same database", () => {
    const home = mkdtempSync(join(tmpdir(), "seen-eval-idempotence-"));
    try {
      const first = runReplay({ rows: FIXTURE_ROWS, configPatch: CONFIG, home, keepHome: true });
      const second = runReplay({ rows: FIXTURE_ROWS, configPatch: CONFIG, home, keepHome: true });
      expect(second.summary.snapshots.distinct).toBe(first.summary.snapshots.distinct);
      expect(second.summary.frames.inserted).toBe(0);
      expect(second.summary.frames.updated).toBe(first.summary.frames.inserted + first.summary.frames.updated);
      const mapOf = (partition: PartitionRow[]): Map<number, string> => {
        const map = new Map<number, string>();
        for (const row of partition) {
          if (row.status === "ignored" || !row.snapshotId) continue;
          map.set(row.sourceIndex, row.snapshotId);
        }
        return map;
      };
      expect([...mapOf(second.partition).entries()]).toEqual([...mapOf(first.partition).entries()]);
    } finally {
      // runReplay has closed its database handle before returning; the
      // helper finishes the release on Windows before removing the home.
      removeTempHome(home);
    }
  });

  it("reports an empty frame as ignored", () => {
    const row = fixtureRows()[0] as RawJournalRow;
    const empty: RawJournalRow = {
      ...row,
      rowId: "fixture-empty",
      capturedAt: T0 + 30,
      nodes: [
        {
          index: 0,
          depth: 0,
          controlType: "Window",
          name: "x",
          value: "",
          focused: false,
          offscreen: false,
          rect: null,
        },
      ],
    };
    const result = runReplay({ rows: [...FIXTURE_ROWS, empty], configPatch: CONFIG });
    const last = result.partition[result.partition.length - 1];
    expect(last?.status).toBe("ignored");
    expect(last?.ignoredReason).toBe("empty");
  });

  it("gives every replay step a stable frame id and every duplicate a distinct replay index", () => {
    const plan = replayPlan({ rows: FIXTURE_ROWS, duplicates: "each" });
    expect(new Set(plan.map((entry) => entry.sourceIndex)).size).toBe(FIXTURE_ROWS.length);
    const result = runReplay({ rows: FIXTURE_ROWS, configPatch: CONFIG });
    expect(result.partition.map((row) => row.replayIndex)).toEqual(FIXTURE_ROWS.map((_, index) => index));
    expect(result.partition[0]?.frameId).toBe("fixture-0001");
    expect([...new Set(result.partition.map((row) => row.frameId))].length).toBe(FIXTURE_ROWS.length);
    // A seeded shuffle is reproducible and covers every item once.
    const a = shuffled([1, 2, 3, 4, 5], 42);
    const b = shuffled([1, 2, 3, 4, 5], 42);
    expect(a).toEqual(b);
    expect([...a].sort()).toEqual([1, 2, 3, 4, 5]);
  });
});
