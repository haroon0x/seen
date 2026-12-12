/**
 * Builds the committed raw-journal fixture used by the eval replay tests.
 *
 * The fixture is synthetic (invented page text, no captured screen content) and
 * exists so the replay tests do not depend on the local capture corpus. Each
 * row carries the frame the agent would have recorded; the generator derives
 * that frame from the node list with the same port the replay uses, and the
 * tests separately assert that a hand-written port change would be caught.
 *
 * Run: bun eval/fixtures/make-raw-fixture.ts
 */

import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildFrameFromNodes, type RawJournalRow, type RawNode } from "./rawframe";

const T0 = 1_800_000_000;

interface NodeSpec {
  type: string;
  name?: string;
  value?: string;
  focused?: boolean;
  offscreen?: boolean;
}

function nodes(specs: NodeSpec[]): RawNode[] {
  return specs.map((spec, index) => ({
    index,
    depth: index === 0 ? 0 : 1,
    controlType: spec.type,
    name: spec.name ?? "",
    value: spec.value ?? "",
    focused: spec.focused ?? false,
    offscreen: spec.offscreen ?? false,
    rect: { x: 0, y: index * 20, w: 400, h: 18 },
    className: "",
    automationId: "",
  }));
}

const BROWSER_CHROME: NodeSpec[] = [
  { type: "Window", name: "Fixture Timer - Fixture Chrome" },
  { type: "TabItem", name: "Fixture Timer" },
  { type: "Edit", name: "Address and search bar", value: "timer.fixture.test/timer" },
  { type: "Document", name: "Fixture Timer: http://timer.fixture.test/timer" },
  { type: "Text", name: "Evaluation fixture surface: live timer" },
  { type: "Text", name: "Clock: 1.0 s elapsed" },
  { type: "Text", name: "Stable fixture prose about a release checklist." },
  { type: "Text", name: "Fixture Timer - Memory usage - 20.5 MB" },
];

function timerRow(index: number, capturedAt: number, clock: string, memory: string): RawJournalRow {
  const specs = BROWSER_CHROME.map((spec) => ({ ...spec }));
  specs[5] = { type: "Text", name: `Clock: ${clock} elapsed` };
  specs[7] = { type: "Text", name: `Fixture Timer - Memory usage - ${memory} MB` };
  const row: RawJournalRow = {
    schemaVersion: 1,
    kind: "seen.uia.raw",
    rowId: `fixture-${String(index).padStart(4, "0")}`,
    capturedAt,
    app: "Fixture Chrome",
    windowTitle: "Fixture Timer - Fixture Chrome",
    url: null,
    domain: null,
    isBrowser: true,
    limits: { maxNodes: 400, maxChars: 40_000, depthCap: 12, timeBudgetMs: 5_000 },
    walk: { nodeCount: specs.length, redactions: 0 },
    focused: { Name: "Fixture Timer: http://timer.fixture.test/timer", Role: "Document", Path: [] },
    clipboard: "",
    nodes: nodes(specs),
  };
  row.frame = buildFrameFromNodes(row);
  return row;
}

function focusRow(index: number, capturedAt: number, focusedName: string): RawJournalRow {
  const specs: NodeSpec[] = [
    { type: "Window", name: "Fixture Focus - Fixture Chrome" },
    { type: "Edit", name: "Address and search bar", value: "focus.fixture.test/focus" },
    { type: "Document", name: "Fixture Focus: http://focus.fixture.test/focus" },
    { type: "Text", name: "Evaluation fixture surface: moving focus" },
    { type: "Text", name: "Same visible fixture text, focus moves between controls." },
    { type: "Edit", name: "Alpha field", value: "alpha value", focused: focusedName === "Alpha field" },
    { type: "Edit", name: "Beta field", value: "beta value", focused: focusedName === "Beta field" },
    { type: "Button", name: "Gamma action", focused: focusedName === "Gamma action" },
  ];
  const row: RawJournalRow = {
    schemaVersion: 1,
    kind: "seen.uia.raw",
    rowId: `fixture-${String(index).padStart(4, "0")}`,
    capturedAt,
    app: "Fixture Chrome",
    windowTitle: "Fixture Focus - Fixture Chrome",
    url: null,
    domain: null,
    isBrowser: true,
    limits: { maxNodes: 400, maxChars: 40_000, depthCap: 12, timeBudgetMs: 5_000 },
    walk: { nodeCount: specs.length, redactions: 0 },
    focused: { Name: focusedName, Role: focusedName === "Gamma action" ? "Button" : "Edit", Path: ["Fixture Focus"] },
    clipboard: "",
    nodes: nodes(specs),
  };
  row.frame = buildFrameFromNodes(row);
  return row;
}

function titleRow(index: number, capturedAt: number, windowTitle: string): RawJournalRow {
  const specs: NodeSpec[] = [
    { type: "Window", name: windowTitle },
    { type: "Edit", name: "Address and search bar", value: "title.fixture.test/title" },
    { type: "Document", name: "Fixture Title page body" },
    { type: "Text", name: "The body of this fixture page never changes." },
    { type: "Text", name: "Only the fixture window title is updated on a timer." },
  ];
  const row: RawJournalRow = {
    schemaVersion: 1,
    kind: "seen.uia.raw",
    rowId: `fixture-${String(index).padStart(4, "0")}`,
    capturedAt,
    app: "Fixture Chrome",
    windowTitle,
    url: null,
    domain: null,
    isBrowser: true,
    limits: { maxNodes: 400, maxChars: 40_000, depthCap: 12, timeBudgetMs: 5_000 },
    walk: { nodeCount: specs.length, redactions: 0 },
    focused: null,
    clipboard: "",
    nodes: nodes(specs),
  };
  row.frame = buildFrameFromNodes(row);
  return row;
}

const ARTICLE_A =
  "Fixture paragraph A: the release checklist starts with a full replay of the previous week's captures, then a review of every surface whose window title changed without a matching body change.";
const ARTICLE_B =
  "Fixture paragraph B: the holdout replay begins with a fresh database, a frozen clock, and the same raw frames in a different order, so order-dependent identity decisions cannot hide behind aggregate scores.";

function articleRow(index: number, capturedAt: number, paragraph: string): RawJournalRow {
  const specs: NodeSpec[] = [
    { type: "Window", name: "Fixture Article - Fixture Chrome" },
    { type: "Edit", name: "Address and search bar", value: "article.fixture.test/article" },
    { type: "Document", name: "Fixture Article: http://article.fixture.test/article" },
    { type: "Text", name: "Evaluation fixture surface: substantive body change" },
    { type: "Text", name: paragraph },
  ];
  const row: RawJournalRow = {
    schemaVersion: 1,
    kind: "seen.uia.raw",
    rowId: `fixture-${String(index).padStart(4, "0")}`,
    capturedAt,
    app: "Fixture Chrome",
    windowTitle: "Fixture Article - Fixture Chrome",
    url: null,
    domain: null,
    isBrowser: true,
    limits: { maxNodes: 400, maxChars: 40_000, depthCap: 12, timeBudgetMs: 5_000 },
    walk: { nodeCount: specs.length, redactions: 0 },
    focused: null,
    clipboard: "",
    nodes: nodes(specs),
  };
  row.frame = buildFrameFromNodes(row);
  return row;
}

function selfCaptureRow(index: number, capturedAt: number): RawJournalRow {
  const specs: NodeSpec[] = [
    { type: "Window", name: "Koi - Fixture Chrome" },
    { type: "Edit", name: "Address and search bar", value: "this host is redacted from the fixture" },
    { type: "Document", name: "Koi home" },
    { type: "Text", name: "Koi memory overview fixture rows" },
  ];
  const row: RawJournalRow = {
    schemaVersion: 1,
    kind: "seen.uia.raw",
    rowId: `fixture-${String(index).padStart(4, "0")}`,
    capturedAt,
    app: "Fixture Chrome",
    windowTitle: "Koi - Fixture Chrome",
    url: "http://localhost:7333/",
    domain: "localhost",
    isBrowser: false,
    limits: { maxNodes: 400, maxChars: 40_000, depthCap: 12, timeBudgetMs: 5_000 },
    walk: { nodeCount: specs.length, redactions: 0 },
    focused: null,
    clipboard: "",
    nodes: nodes(specs),
  };
  row.frame = buildFrameFromNodes(row);
  return row;
}

function passwordRow(index: number, capturedAt: number): RawJournalRow {
  const specs: NodeSpec[] = [
    { type: "Window", name: "Fixture Vault - Fixture Chrome" },
    { type: "Text", name: "Fixture vault page" },
  ];
  const row: RawJournalRow = {
    schemaVersion: 1,
    kind: "seen.uia.raw",
    rowId: `fixture-${String(index).padStart(4, "0")}`,
    capturedAt,
    app: "Fixture Chrome",
    windowTitle: "Fixture Vault - Fixture Chrome",
    url: null,
    domain: null,
    isBrowser: false,
    limits: { maxNodes: 400, maxChars: 40_000, depthCap: 12, timeBudgetMs: 5_000 },
    walk: { nodeCount: specs.length, redactions: 0 },
    focused: { Name: "Vault password", Role: "Edit", Path: ["Fixture Vault"] },
    clipboard: "",
    nodes: nodes(specs),
  };
  row.frame = buildFrameFromNodes(row);
  // The ingest path rejects on the focused role, not on the node list.
  if (!row.frame.focused) row.frame.focused = { name: "Vault password", role: "Password", path: [] };
  else row.frame.focused.role = "Password";
  return row;
}

export function fixtureRows(): RawJournalRow[] {
  return [
    timerRow(1, T0, "1.0 s", "20.5"),
    timerRow(2, T0 + 2, "3.0 s", "20.6"),
    timerRow(3, T0 + 4, "5.0 s", "20.6"),
    focusRow(4, T0, "Alpha field"),
    focusRow(5, T0 + 2, "Beta field"),
    titleRow(6, T0, "Fixture Title 1 - Fixture Chrome"),
    titleRow(7, T0 + 2, "Fixture Title 2 - Fixture Chrome"),
    articleRow(8, T0, ARTICLE_A),
    articleRow(9, T0 + 2, ARTICLE_B),
    selfCaptureRow(10, T0),
    passwordRow(11, T0),
    timerRow(12, T0 + 6, "7.0 s", "20.7"),
  ];
}

if (import.meta.main) {
  const out = join(import.meta.dir, "..", "..", "eval", "fixtures", "raw-journal.fixture.jsonl");
  const rows = fixtureRows();
  const jsonl = rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
  writeFileSync(out, jsonl, { mode: 0o600 });
  console.log(`wrote ${rows.length} fixture rows to ${dirname(out)}/raw-journal.fixture.jsonl`);
}
