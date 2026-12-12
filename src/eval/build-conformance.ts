/**
 * Builds the checked-in capture-identity conformance fixture.
 *
 * The fixture is synthetic (invented pages, no captured screen content) and
 * covers the cases Phase 3 proved matter:
 *   - title-stamp race: window title and Document accessible name stamped with
 *     different title numbers, which is what split title-only rows;
 *   - timer line insertion/removal (line counts shift between frames);
 *   - chat message appended (substantive, must split);
 *   - long article paragraph changed (substantive, must split);
 *   - secure field focused (must be ignored, no row);
 *   - Koi's own UI capture (must be ignored, no row);
 *   - a clock jump backward and a DST hour boundary (deterministic accounting).
 *
 * Expected partition and summary are generated from the real replay path and
 * checked in; tests replay the fixture and compare byte-for-byte. Regenerate
 * only when the identity policy intentionally changes, and say why in
 * eval/DECISION-LOG.md.
 *
 * Run: bun src/eval/build-conformance.ts
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildFrameFromNodes, type RawJournalRow, type RawNode } from "./rawframe";
import { runReplay } from "./replay";

const T0 = 1_800_000_000;
const CHROME = "Google Chrome";

interface NodeSpec {
  type: string;
  name?: string;
  value?: string;
  focused?: boolean;
  depthDelta?: number;
}

function nodes(specs: NodeSpec[]): RawNode[] {
  return specs.map((spec, index) => ({
    index,
    depth: index === 0 ? 0 : Math.max(0, 1 + (spec.depthDelta ?? 0)),
    controlType: spec.type,
    name: spec.name ?? "",
    value: spec.value ?? "",
    focused: spec.focused ?? false,
    offscreen: false,
    rect: index % 3 === 1 ? null : { x: 0, y: index * 18, w: 480, h: 16 },
    className: index % 2 === 0 ? "Chrome_WidgetWin_1" : "",
    automationId: "",
  }));
}

function browserNodes(host: string, page: string, title: string, bodyLines: string[], documentLine?: string): NodeSpec[] {
  return [
    { type: "Window", name: `${title} - ${CHROME}` },
    { type: "TabItem", name: title },
    { type: "Edit", name: "Address and search bar", value: `${host}.conf.localhost:7788/${page}` },
    { type: "Document", name: documentLine ?? `${title}: http://${host}.conf.localhost:7788/${page}` },
    ...bodyLines.map((line) => ({ type: "Text", name: line })),
    { type: "Text", name: `${title} - Memory usage - 18.4 MB` },
    { type: "Button", name: "Minimize", depthDelta: -1 },
  ];
}

function row(opts: {
  rowId: string;
  capturedAt: number;
  host: string;
  page: string;
  title: string;
  bodyLines: string[];
  documentLine?: string;
  focusedName?: string;
  focusedRole?: string;
  isBrowser?: boolean;
  url?: string | null;
  extraNodes?: NodeSpec[];
}): RawJournalRow {
  const specs = browserNodes(opts.host, opts.page, opts.title, opts.bodyLines, opts.documentLine);
  if (opts.extraNodes) specs.push(...opts.extraNodes);
  const built: RawJournalRow = {
    schemaVersion: 1,
    kind: "seen.uia.raw",
    rowId: opts.rowId,
    capturedAt: opts.capturedAt,
    app: CHROME,
    windowTitle: `${opts.title} - ${CHROME}`,
    url: null,
    domain: null,
    isBrowser: opts.isBrowser ?? true,
    limits: { maxNodes: 400, maxChars: 40_000, depthCap: 12, timeBudgetMs: 5_000 },
    walk: { nodeCount: specs.length, redactions: 0 },
    focused: opts.focusedRole
      ? { Name: opts.focusedName ?? "", Role: opts.focusedRole, Path: [] }
      : null,
    clipboard: "",
    nodes: nodes(specs),
  };
  if (opts.url !== undefined) {
    built.url = opts.url;
    built.domain = opts.url ? "localhost" : null;
  }
  built.frame = buildFrameFromNodes(built);
  return built;
}

/** One page whose title is rewritten on a timer while the body is static. */
function titleRaceRows(): RawJournalRow[] {
  return [
    row({
      rowId: "conf-0001",
      capturedAt: T0,
      host: "title-race",
      page: "title",
      title: "Conf Title 2",
      documentLine: "Conf Title 3: http://title-race.conf.localhost:7788/title",
      bodyLines: [
        "Evaluation fixture surface: changing window title",
        "The body of this fixture page never changes.",
      ],
    }),
    row({
      rowId: "conf-0002",
      capturedAt: T0 + 2,
      host: "title-race",
      page: "title",
      title: "Conf Title 4",
      documentLine: "Conf Title 5: http://title-race.conf.localhost:7788/title",
      bodyLines: [
        "Evaluation fixture surface: changing window title",
        "The body of this fixture page never changes.",
      ],
    }),
    row({
      rowId: "conf-0003",
      capturedAt: T0 + 4,
      host: "title-race",
      page: "title",
      title: "Conf Title 6",
      documentLine: "Conf Title 7: http://title-race.conf.localhost:7788/title",
      bodyLines: [
        "Evaluation fixture surface: changing window title",
        "The body of this fixture page never changes.",
      ],
    }),
  ];
}

/** Timer line appears, disappears, reappears with a new value (line count shifts). */
function timerShiftRows(): RawJournalRow[] {
  const base = ["Evaluation fixture surface: live timer", "Stable fixture prose about a release checklist."];
  return [
    row({ rowId: "conf-0010", capturedAt: T0, host: "timer-shift", page: "timer", title: "Conf Timer", bodyLines: [...base, "Clock:", "3.0 s", "elapsed"] }),
    row({ rowId: "conf-0011", capturedAt: T0 + 2, host: "timer-shift", page: "timer", title: "Conf Timer", bodyLines: [...base, "Clock:", "elapsed"] }),
    row({ rowId: "conf-0012", capturedAt: T0 + 4, host: "timer-shift", page: "timer", title: "Conf Timer", bodyLines: [...base, "Clock:", "9.0 s", "elapsed"] }),
    row({ rowId: "conf-0013", capturedAt: T0 + 6, host: "timer-shift", page: "timer", title: "Conf Timer", bodyLines: [...base, "Clock:", "elapsed"] }),
  ];
}

/** Chat messages append; each added message is substantive. */
function chatRows(): RawJournalRow[] {
  const base = ["Evaluation fixture surface: message chat"];
  return [
    row({ rowId: "conf-0020", capturedAt: T0, host: "chat", page: "chat", title: "Conf Chat", bodyLines: [...base, "Message 1: kickoff notes posted"] }),
    row({ rowId: "conf-0021", capturedAt: T0 + 2, host: "chat", page: "chat", title: "Conf Chat", bodyLines: [...base, "Message 1: kickoff notes posted", "Message 2: review notes posted"] }),
    row({ rowId: "conf-0022", capturedAt: T0 + 4, host: "chat", page: "chat", title: "Conf Chat", bodyLines: [...base, "Message 1: kickoff notes posted", "Message 2: review notes posted", "Message 3: follow-up notes posted"] }),
  ];
}

const ARTICLE_A =
  "Fixture paragraph A: the release checklist starts with a full replay of the previous week's captures, then a review of every surface whose window title changed without a matching body change.";
const ARTICLE_B =
  "Fixture paragraph B: the holdout replay begins with a fresh database, a frozen clock, and the same raw frames in a different order, so order-dependent identity decisions cannot hide behind aggregate scores.";

/** Long article paragraph changes (substantive, must split). */
function articleRows(): RawJournalRow[] {
  return [
    row({ rowId: "conf-0030", capturedAt: T0, host: "article", page: "article", title: "Conf Article", bodyLines: ["Evaluation fixture surface: substantive body change", ARTICLE_A] }),
    row({ rowId: "conf-0031", capturedAt: T0 + 2, host: "article", page: "article", title: "Conf Article", bodyLines: ["Evaluation fixture surface: substantive body change", ARTICLE_B] }),
  ];
}

/** Focused password field must be rejected by the secure-input guard. */
function secureRows(): RawJournalRow[] {
  return [
    row({
      rowId: "conf-0040",
      capturedAt: T0,
      host: "secure",
      page: "login",
      title: "Conf Login",
      bodyLines: ["Fixture login page"],
      focusedName: "Vault password",
      focusedRole: "Password",
    }),
  ];
}

/** Koi's own UI must be rejected as self-capture. */
function selfRows(): RawJournalRow[] {
  return [
    row({
      rowId: "conf-0050",
      capturedAt: T0,
      host: "self",
      page: "home",
      title: "Koi",
      bodyLines: ["Koi memory overview fixture rows"],
      isBrowser: false,
      url: "http://localhost:7333/",
    }),
  ];
}

/** Clock jump backward on the same surface, plus frames across a DST instant. */
function clockRows(): RawJournalRow[] {
  const dstA = 1_772_953_170; // 2026-03-08T06:59:30Z, before the US DST change
  const dstB = 1_772_953_230; // 2026-03-08T07:00:30Z, after the US DST change
  return [
    row({ rowId: "conf-0060", capturedAt: T0 + 30, host: "clock-jump", page: "timer", title: "Conf Clock", bodyLines: ["Fixture clock jump surface", "Clock:", "12.0 s"] }),
    row({ rowId: "conf-0061", capturedAt: T0, host: "clock-jump", page: "timer", title: "Conf Clock", bodyLines: ["Fixture clock jump surface", "Clock:", "4.0 s"] }),
    row({ rowId: "conf-0062", capturedAt: dstA, host: "dst", page: "timer", title: "Conf DST", bodyLines: ["Fixture DST surface", "Clock:", "1.0 s"] }),
    row({ rowId: "conf-0063", capturedAt: dstB, host: "dst", page: "timer", title: "Conf DST", bodyLines: ["Fixture DST surface", "Clock:", "2.0 s"] }),
  ];
}

export function conformanceRows(): RawJournalRow[] {
  return [...titleRaceRows(), ...timerShiftRows(), ...chatRows(), ...articleRows(), ...secureRows(), ...selfRows(), ...clockRows()];
}

if (import.meta.main) {
  const outDir = join(import.meta.dir, "..", "..", "eval", "conformance");
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const rows = conformanceRows();
  const result = runReplay({ rows, configPatch: { capture: { intervalMs: 4000 } } });
  writeFileSync(join(outDir, "raw-frames.jsonl"), rows.map((row) => JSON.stringify(row)).join("\n") + "\n", { mode: 0o600 });
  writeFileSync(join(outDir, "expected-partition.jsonl"), result.partitionJsonl, { mode: 0o600 });
  writeFileSync(join(outDir, "expected-summary.json"), result.summaryJson, { mode: 0o600 });
  console.log(
    `conformance fixture: ${rows.length} rows -> ${result.summary.snapshots.distinct} snapshots, ` +
      `partition sha ${result.partitionSha256.slice(0, 16)}…`,
  );
  console.log(`wrote ${outDir}/raw-frames.jsonl, expected-partition.jsonl, expected-summary.json`);
  console.log(`partition sha256: ${result.partitionSha256}`);
}
