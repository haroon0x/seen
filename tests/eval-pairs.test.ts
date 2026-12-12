import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const REPO = join(import.meta.dir, "..");
const PAIRS_FILE = join(REPO, "eval", "pairs", "pairs.jsonl");
const TEMPLATE_FILE = join(REPO, "eval", "pairs", "LABEL-TEMPLATE.csv");
const STRATA_FILE = join(REPO, "eval", "pairs", "STRATA.md");
const MANIFEST_FILE = join(REPO, "eval", "manifest.json");

interface Pair {
  pairId: string;
  stratum: string;
  surfaceKey: string;
  frameA: { corpusIndex: number; frameId: string; capturedAt: number };
  frameB: { corpusIndex: number; frameId: string; capturedAt: number };
  deltaSeconds: number;
  content: { excerptA: string; excerptB: string; diff: Array<{ a: string | null; b: string | null }> };
}

function readPairs(): Pair[] {
  return readFileSync(PAIRS_FILE, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as Pair);
}

const pairs = readPairs();
const packetText = readFileSync(PAIRS_FILE, "utf8");
const templateText = readFileSync(TEMPLATE_FILE, "utf8");

describe("unlabeled pair packet", () => {
  it("has 300-500 pairs with unique stable ids and label-free records", () => {
    expect(pairs.length).toBeGreaterThanOrEqual(300);
    expect(pairs.length).toBeLessThanOrEqual(500);
    expect(new Set(pairs.map((pair) => pair.pairId)).size).toBe(pairs.length);
    for (const pair of pairs) {
      expect(pair.pairId).toMatch(/^p\d{4}$/);
      expect(Object.keys(pair)).not.toContain("label");
      expect(Object.keys(pair)).not.toContain("prediction");
      expect(Object.keys(pair.content)).not.toContain("label");
    }
  });

  it("is stratified over the ten required volatility types", () => {
    const codes = new Set(pairs.map((pair) => pair.stratum));
    expect(codes.size).toBe(10);
    const counts = new Map<string, number>();
    for (const pair of pairs) counts.set(pair.stratum, (counts.get(pair.stratum) ?? 0) + 1);
    expect([...counts.values()].sort((a, b) => a - b)).toEqual([45, 45, 45, 45, 45, 45, 45, 45, 45, 45]);
    const strataText = readFileSync(STRATA_FILE, "utf8");
    for (const code of codes) expect(strataText).toContain(`| ${code} |`);
  });

  it("keeps timestamps and delta consistent, with one surface per pair", () => {
    for (const pair of pairs) {
      expect(pair.surfaceKey).toBe(pair.surfaceKey.toLowerCase());
      expect(pair.frameA.capturedAt).toBeLessThanOrEqual(pair.frameB.capturedAt);
      expect(pair.deltaSeconds).toBe(pair.frameB.capturedAt - pair.frameA.capturedAt);
      expect(pair.frameA.corpusIndex).toBeLessThan(pair.frameB.corpusIndex);
      expect(pair.frameA.frameId.length).toBeGreaterThan(0);
    }
  });

  it("truncates and redacts excerpts and diff lines", () => {
    expect(packetText).not.toMatch(/[A-Za-z]:\\\\/);
    for (const pair of pairs) {
      expect(pair.content.excerptA.length).toBeLessThanOrEqual(200);
      expect(pair.content.excerptB.length).toBeLessThanOrEqual(200);
      for (const entry of pair.content.diff) {
        expect((entry.a ?? "").length).toBeLessThanOrEqual(160);
        expect((entry.b ?? "").length).toBeLessThanOrEqual(160);
        expect(entry.a ?? "").not.toMatch(/[A-Za-z]:\\\\/);
        expect(entry.b ?? "").not.toMatch(/[A-Za-z]:\\\\/);
      }
    }
  });

  it("matches the label template one-for-one and the manifest pair counts", () => {
    const templateRows = templateText.trim().split("\n").slice(1);
    expect(templateRows.length).toBe(pairs.length);
    const templateIds = new Set(templateRows.map((row) => row.split(",")[0]?.trim() ?? ""));
    for (const pair of pairs) expect(templateIds.has(pair.pairId)).toBe(true);
    expect(templateText.startsWith("pair_id,label")).toBe(true);
    for (const row of templateRows) expect(row.split(",")).toHaveLength(2);
    expect(existsSync(MANIFEST_FILE)).toBe(true);
    const manifest = JSON.parse(readFileSync(MANIFEST_FILE, "utf8")) as {
      redacted: boolean;
      pairs: { total: number; byStratum: Record<string, { code: string; pairs: number }> };
    };
    expect(manifest.redacted).toBe(true);
    expect(manifest.pairs.total).toBe(pairs.length);
    const manifestPairs = Object.values(manifest.pairs.byStratum).reduce((sum, bucket) => sum + bucket.pairs, 0);
    expect(manifestPairs).toBe(pairs.length);
  });
});
