/**
 * Blind-round corpus capture for Phase 3b.
 *
 * New capture round, new generated pages, new text. Nothing here reuses Phase 1
 * frames or content. Strata are recorded only in the local corpus metadata
 * (`_eval.stratum`) and in the overseer plan, never in the labeler packet.
 *
 * Run: bun src/eval/blind-capture.ts --out /tmp/seen-blind --port 7799
 */

import { captureCorpus, type SurfaceSpec, type CaptureResult } from "./corpus-capture";
import { startBlindPagesServer } from "./blind-pages-server";

const BLIND_BROWSER_PRIMARY = "chrome";
const BLIND_BROWSER_SECONDARY = "brave";
const BLIND_BROWSER_TERTIARY = "msedge";

/**
 * 15 surfaces, each 7 frames (the repeated-visit surface is 8 frames over two
 * visits), 106 frames total. Surface ids, hosts and markers are neutral; the
 * stratum names are internal only.
 */
export const BLIND_SURFACES: SurfaceSpec[] = [
  { surfaceId: "surface-01", stratum: "title-stamp-race", browserName: BLIND_BROWSER_PRIMARY, page: "/ledger-a", host: "s01", marker: "Workspace Ledger A", framesTotal: 7, visits: 1 },
  { surfaceId: "surface-02", stratum: "url-lookalike", browserName: BLIND_BROWSER_PRIMARY, page: "/ledger-b", host: "s02", marker: "Workspace Ledger B", framesTotal: 7, visits: 1 },
  { surfaceId: "surface-03", stratum: "browser-suffix-lookalike", browserName: BLIND_BROWSER_PRIMARY, page: "/ledger-c", host: "s03", marker: "Workspace Ledger C", framesTotal: 7, visits: 1 },
  { surfaceId: "surface-04", stratum: "numeric-substantive", browserName: BLIND_BROWSER_PRIMARY, page: "/ledger-d", host: "s04", marker: "Workspace Ledger D", framesTotal: 7, visits: 1 },
  { surfaceId: "surface-05", stratum: "timer-insertion-removal", browserName: BLIND_BROWSER_PRIMARY, page: "/ledger-e", host: "s05", marker: "Workspace Ledger E", framesTotal: 7, visits: 1 },
  { surfaceId: "surface-06", stratum: "counter-change", browserName: BLIND_BROWSER_PRIMARY, page: "/ledger-f", host: "s06", marker: "Workspace Ledger F", framesTotal: 7, visits: 1 },
  { surfaceId: "surface-07", stratum: "focus-only", browserName: BLIND_BROWSER_PRIMARY, page: "/ledger-g", host: "s07", marker: "Workspace Ledger G", framesTotal: 7, visits: 1 },
  { surfaceId: "surface-08", stratum: "article-paragraph", browserName: BLIND_BROWSER_PRIMARY, page: "/ledger-h", host: "s08", marker: "Workspace Ledger H", framesTotal: 7, visits: 1 },
  { surfaceId: "surface-09", stratum: "chat-append", browserName: BLIND_BROWSER_PRIMARY, page: "/ledger-i", host: "s09", marker: "Workspace Ledger I", framesTotal: 7, visits: 1 },
  { surfaceId: "surface-10", stratum: "chat-edit", browserName: BLIND_BROWSER_PRIMARY, page: "/ledger-j", host: "s10", marker: "Workspace Ledger J", framesTotal: 7, visits: 1 },
  { surfaceId: "surface-11", stratum: "table-form-value", browserName: BLIND_BROWSER_PRIMARY, page: "/ledger-k", host: "s11", marker: "Workspace Ledger K", framesTotal: 7, visits: 1 },
  { surfaceId: "surface-12", stratum: "code-line", browserName: BLIND_BROWSER_PRIMARY, page: "/ledger-l", host: "s12", marker: "Workspace Ledger L", framesTotal: 7, visits: 1 },
  { surfaceId: "surface-13", stratum: "same-title-different-body", browserName: BLIND_BROWSER_PRIMARY, page: "/ledger-m", host: "s13", marker: "Workspace Ledger M", framesTotal: 7, visits: 1 },
  { surfaceId: "surface-14", stratum: "repeated-visit-identical", browserName: BLIND_BROWSER_SECONDARY, page: "/ledger-n", host: "s14", marker: "Workspace Ledger N", framesTotal: 8, visits: 2 },
  { surfaceId: "surface-15", stratum: "long-page", browserName: BLIND_BROWSER_TERTIARY, page: "/ledger-o", host: "s15", marker: "Workspace Ledger O", framesTotal: 7, visits: 1 },
];

export async function captureBlindCorpus(opts: {
  outDir: string;
  port?: number;
  intervalSec?: number;
  log?: (line: string) => void;
  onlySurface?: string;
}): Promise<CaptureResult> {
  const port = opts.port ?? 7799;
  return captureCorpus({
    outDir: opts.outDir,
    port,
    intervalSec: opts.intervalSec ?? 2,
    log: opts.log,
    surfaces: BLIND_SURFACES,
    startServer: (serverPort: number) => startBlindPagesServer({ port: serverPort }),
    onlySurface: opts.onlySurface,
  });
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
  const outDir = args.out ?? "/tmp/seen-blind";
  try {
    const result = await captureBlindCorpus({
      outDir,
      port: args.port ? Number(args.port) : undefined,
      intervalSec: args.interval ? Number(args.interval) : undefined,
      onlySurface: args.surface,
    });
    const summary = result.summary;
    console.log(
      `blind corpus: ${summary.frames} frames, ${summary.surfaces} surfaces, browsers=${summary.browsers.join(",")}`,
    );
    console.log(
      `uia walk p95=${summary.uiaWalkMs.p95}ms, capture p95=${summary.captureMs.p95}ms, nodes p95=${summary.nodeCount.p95}`,
    );
    if (summary.errors.length) {
      console.log(`errors: ${summary.errors.length}`);
      for (const error of summary.errors.slice(0, 10)) console.log(`  ${error}`);
    }
    const enough = summary.frames >= 60 && summary.surfaces >= 8;
    if (!enough) {
      console.error("blind corpus below the minimum (60 frames / 8 surfaces)");
      process.exit(1);
    }
  } catch (error) {
    console.error(`blind capture failed: ${(error as Error).message}`);
    process.exit(1);
  }
}
