/**
 * Builds the Phase 3b blind pair packet and its overseer metadata.
 *
 * The corpus comes from a fresh capture round (`blind-capture.ts`) with new
 * pages and new text. Strata are mapped to scrambled opaque codes here and the
 * mapping is written only to the overseer file; the labeler packet carries the
 * code but never the stratum name.
 *
 * This script never creates, reads or infers labels. Run:
 *   bun src/eval/build-blind-pairs.ts --corpus /tmp/seen-blind/corpus.frames.jsonl \
 *     --out eval/blind/pairs --manifest eval/blind/MANIFEST.json \
 *     --freeze-commit <policy-freeze-sha>
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildPairs, type PairBuildResult } from "./build-pairs";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");

/** Scrambled opaque codes; the mapping lives only in eval/blind/STRATA-OVERSEER.md. */
export const BLIND_STRATUM_CODES: Record<string, string> = {
  "title-stamp-race": "s09",
  "url-lookalike": "s02",
  "browser-suffix-lookalike": "s12",
  "numeric-substantive": "s05",
  "timer-insertion-removal": "s01",
  "counter-change": "s14",
  "focus-only": "s07",
  "article-paragraph": "s04",
  "chat-append": "s11",
  "chat-edit": "s15",
  "table-form-value": "s03",
  "code-line": "s08",
  "same-title-different-body": "s10",
  "repeated-visit-identical": "s06",
  "long-page": "s13",
};

export interface BlindBuildSummary {
  generatedAt: string;
  policyFreezeCommit: string;
  corpus: {
    rawJournal: { path: string; sha256: string; bytes: number } | null;
    corpusFrames: { path: string; sha256: string; bytes: number };
    frames: number;
    surfaces: number;
    browsers: string[];
    captureMode: string;
    uiaWalkMs: unknown;
    captureMs: unknown;
  };
  pairs: {
    total: number;
    nonTrivial: number;
    trivial: number;
    nonTrivialShare: number;
    sha256: string;
    byStratum: Record<string, { code: string; pairs: number; frames: number }>;
  };
  seed: number;
  commands: Record<string, string>;
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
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
  const corpus = args.corpus ?? "/tmp/seen-blind/corpus.frames.jsonl";
  const outDir = resolve(REPO_ROOT, args.out ?? "eval/blind/pairs");
  const manifestFile = resolve(REPO_ROOT, args.manifest ?? "eval/blind/MANIFEST.json");
  const buildFile = resolve(REPO_ROOT, args.build ?? "eval/blind/BUILD.json");
  const captureSummaryFile = args.summary ?? "/tmp/seen-blind/capture-summary.json";
  const replayDir = args.replay ?? "/tmp/seen-blind/replay";
  const freezeCommit = args["freeze-commit"] ?? "";
  const seed = args.seed ? Number(args.seed) : 20_261_128;
  if (!existsSync(corpus)) {
    console.error(`blind corpus not found: ${corpus}`);
    process.exit(1);
  }
  if (!freezeCommit) {
    console.error("missing --freeze-commit (the policy freeze commit SHA)");
    process.exit(1);
  }
  const commands = {
    capture: "bun src/eval/blind-capture.ts --out /tmp/seen-blind --interval 2",
    replay:
      "bun src/eval/replay.ts --journal /tmp/seen-blind/corpus.frames.jsonl --out /tmp/seen-blind/replay",
    pairs:
      "bun src/eval/build-blind-pairs.ts --corpus /tmp/seen-blind/corpus.frames.jsonl --out eval/blind/pairs --manifest eval/blind/MANIFEST.json --freeze-commit " +
      freezeCommit,
    score:
      "bun src/eval/score.ts --pairs eval/blind/pairs/pairs.jsonl --labels <labeled.csv> --partition /tmp/seen-blind/replay/partition.jsonl --snapshots /tmp/seen-blind/replay/snapshots.jsonl --thresholds eval/thresholds.json --replay-summary /tmp/seen-blind/replay/summary.json --latency /tmp/seen-blind/replay/latency.json --manifest eval/blind/MANIFEST.json --split holdout --out /tmp/seen-blind/score.json",
  };
  const result: PairBuildResult = buildPairs({
    corpusFile: corpus,
    outDir,
    manifestFile,
    captureSummaryFile,
    replayDir,
    seed,
    stratumCodes: BLIND_STRATUM_CODES,
    maxPairsPerSurface: 60,
    strataFileName: "STRATA-OVERSEER.md",
    packetDirLabel: "eval/blind/pairs",
    commands,
  });
  const nonTrivial = result.pairs.filter(
    (pair) => pair.content.equal === false || (pair.content.changedLineCount ?? 0) > 0,
  ).length;
  const total = result.pairs.length;
  const nonTrivialShare = total ? nonTrivial / total : 0;
  const pairsFile = join(outDir, "pairs.jsonl");
  const rawJournal = join("/tmp/seen-blind", "journal", "raw-frames.jsonl");
  const summary = JSON.parse(readFileSync(captureSummaryFile, "utf8")) as Record<string, unknown>;
  const build: BlindBuildSummary = {
    generatedAt: new Date().toISOString(),
    policyFreezeCommit: freezeCommit,
    corpus: {
      rawJournal: existsSync(rawJournal)
        ? { path: rawJournal, sha256: sha256(rawJournal), bytes: readFileSync(rawJournal).length }
        : null,
      corpusFrames: { path: corpus, sha256: sha256(corpus), bytes: readFileSync(corpus).length },
      frames: result.counts.frames,
      surfaces: result.counts.surfaces,
      browsers: Array.isArray(summary.browsers) ? (summary.browsers as string[]) : [],
      captureMode: String(summary.mode ?? ""),
      uiaWalkMs: summary.uiaWalkMs ?? null,
      captureMs: summary.captureMs ?? null,
    },
    pairs: {
      total,
      nonTrivial,
      trivial: total - nonTrivial,
      nonTrivialShare: Math.round(nonTrivialShare * 10000) / 10000,
      sha256: sha256(pairsFile),
      byStratum: result.counts.byStratum,
    },
    seed,
    commands,
  };
  writeFileSync(buildFile, `${JSON.stringify(build, null, 2)}\n`, { mode: 0o600 });
  console.log(`blind packet: ${total} pairs, ${nonTrivial} non-trivial (${Math.round(nonTrivialShare * 100)}%)`);
  for (const [name, bucket] of Object.entries(result.counts.byStratum).sort((a, b) =>
    a[1].code.localeCompare(b[1].code),
  )) {
    console.log(`  ${bucket.code} ${name}: ${bucket.pairs} pairs / ${bucket.frames} frames`);
  }
  console.log(`wrote ${outDir}/pairs.jsonl and ${buildFile}`);
  const requirementsOk = total >= 300 && nonTrivialShare > 0.5 && result.counts.surfaces >= 8 && result.counts.frames >= 60;
  if (!requirementsOk) {
    console.error("blind packet fails a Phase 3b minimum (300 pairs / majority non-trivial / 8 surfaces / 60 frames)");
    process.exit(1);
  }
}
