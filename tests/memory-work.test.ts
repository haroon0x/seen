import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { LoopStatus } from "@shared/types";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, type DB } from "../src/db/index";
import { closeDbAndRemoveTempHome } from "./temp-cleanup";
import { dateKey } from "../src/core/time";
import {
  closeLoop,
  getAttentionContext,
  getLoops,
  getMemoryFacts,
  getNudgeHistory,
  getPromises,
  getTodos,
  getWorkContext,
} from "../src/memory/work";

const home = mkdtempSync(join(tmpdir(), "seen-a2-work-"));
process.env.SEEN_HOME = home;
const db: DB = openDb(join(home, "seen.db"));

afterAll(() => {
  if (process.env.SEEN_HOME === home) delete process.env.SEEN_HOME;
  closeDbAndRemoveTempHome(db, home);
});

beforeEach(() => {
  db.exec(`
    DELETE FROM frames;
    DELETE FROM open_loops;
    DELETE FROM todos;
    DELETE FROM nudges;
    DELETE FROM wiki_facts;
    DELETE FROM wiki_pages;
  `);
});

let frameSeq = 0;

function seedFrame(capturedAt: number, lastSeenAt = capturedAt, app = "Code"): string {
  const id = `snap_${++frameSeq}`;
  db.query(
    "INSERT INTO frames(frame_id, content, app, window_title, captured_at, last_seen_at, content_hash, surface) VALUES (?,?,?,?,?,?,?,?)",
  ).run(id, `synthetic frame ${id}`, app, "Synthetic window", capturedAt, lastSeenAt, `hash_${id}`, "code|");
  return id;
}

function seedLoop(input: {
  id: string;
  title: string;
  detail?: string;
  status?: LoopStatus;
  dueAt?: number | null;
  closedAt?: number | null;
  created?: number;
  updated?: number;
  evidence?: string[];
}): void {
  const created = input.created ?? 100;
  db.query(
    "INSERT INTO open_loops(loop_id, title, detail, status, due_at, evidence_ids, confidence, created_at, updated_at, closed_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
  ).run(
    input.id,
    input.title,
    input.detail ?? "",
    input.status ?? "open",
    input.dueAt ?? null,
    JSON.stringify(input.evidence ?? []),
    0.7,
    created,
    input.updated ?? created,
    input.closedAt ?? null,
  );
}

function seedTodo(
  id: string,
  title: string,
  status: "open" | "done" = "open",
  created = 100,
  completedAt: number | null = null,
): void {
  db.query(
    "INSERT INTO todos(todo_id, title, status, created_at, completed_at) VALUES (?,?,?,?,?)",
  ).run(id, title, status, created, completedAt);
}


function seedWikiPage(slug: string, type: string, title: string): void {
  db.query(
    "INSERT INTO wiki_pages(slug, type, title, first_seen, last_seen, updated_at) VALUES (?,?,?,?,?,?)",
  ).run(slug, type, title, 1000, 1000, 1000);
}

function seedFact(input: {
  id: number;
  slug: string;
  fact: string;
  created: number;
  confirmed: number;
  invalidAt?: number | null;
  importance?: number;
  asOf?: string | null;
  sourceFrameId?: string | null;
}): void {
  db.query(
    "INSERT INTO wiki_facts(fact_id, slug, fact, as_of, source_frame_id, created_at, last_confirmed_at, invalid_at, importance) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(
    input.id,
    input.slug,
    input.fact,
    input.asOf ?? null,
    input.sourceFrameId ?? null,
    input.created,
    input.confirmed,
    input.invalidAt ?? null,
    input.importance ?? 0.5,
  );
}

function seedNudge(id: string, text: string, createdAt: number): void {
  db.query(
    "INSERT INTO nudges(nudge_id, kind, text, created_at, source_frame_ids) VALUES (?,?,?,?,?)",
  ).run(id, "reminder", text, createdAt, "[]");
}

describe("loops and promises", () => {
  test("getLoops filters by status and clamps the limit", () => {
    seedLoop({ id: "l1", title: "One", updated: 300 });
    seedLoop({ id: "l2", title: "Two", updated: 200, dueAt: 9000 });
    seedLoop({ id: "l3", title: "Three", updated: 100 });
    seedLoop({ id: "l4", title: "Done", status: "done", updated: 400, closedAt: 400 });
    seedLoop({ id: "l5", title: "Dismissed", status: "dismissed", updated: 500, closedAt: 500 });

    expect(getLoops(db).map((loop) => loop.loopId)).toEqual(["l2", "l1", "l3"]);
    expect(getLoops(db, { status: "done" }).map((loop) => loop.loopId)).toEqual(["l4"]);
    expect(getLoops(db, { status: "all" }).map((loop) => loop.loopId)).toEqual([
      "l5",
      "l4",
      "l1",
      "l2",
      "l3",
    ]);
    expect(getLoops(db, { limit: 2 })).toHaveLength(2);
    expect(getLoops(db, { limit: 0 })).toHaveLength(1);
  });

  test("getPromises searches title and detail, hides closed by default and reports waitingOn as unavailable", () => {
    seedLoop({
      id: "p1",
      title: "Send Anna the draft",
      detail: "before Friday",
      created: 100,
      dueAt: 5000,
      evidence: ["snap_1"],
    });
    seedLoop({ id: "p2", title: "Review contract", detail: "waiting for legal", created: 200 });
    seedLoop({ id: "p3", title: "Shipped", status: "done", created: 300, closedAt: 300 });
    seedLoop({ id: "p4", title: "Stale", status: "aged", created: 400, closedAt: 400 });

    const open = getPromises(db, {});
    expect(open.promises.map((loop) => loop.loopId)).toEqual(["p1", "p2"]);
    expect(open.promises[0]!.evidenceIds).toEqual(["snap_1"]);
    expect(open.waitingOn).toEqual([]);
    expect(open.coverage.note).toContain("direction");
    expect(open.coverage.frames).toBe(0);
    expect(open.coverage.from).toBeNull();
    expect(open.coverage.to).toBeNull();

    expect(getPromises(db, { q: "ANNA" }).promises.map((loop) => loop.loopId)).toEqual(["p1"]);
    expect(getPromises(db, { q: "legal" }).promises.map((loop) => loop.loopId)).toEqual(["p2"]);
    expect(getPromises(db, { q: "nothing" }).promises).toEqual([]);
    expect(getPromises(db, { includeClosed: true }).promises).toHaveLength(4);

    seedFrame(1000, 2000);
    seedFrame(3000, 5000);
    const coverage = getPromises(db, {}).coverage;
    expect(coverage.from).toBe(1000);
    expect(coverage.to).toBe(5000);
    expect(coverage.frames).toBe(2);
  });

  test("getTodos hides done rows unless asked", () => {
    seedTodo("t1", "First", "open", 100);
    seedTodo("t2", "Second", "open", 200);
    seedTodo("t3", "Done", "done", 300, 350);

    expect(getTodos(db).map((todo) => todo.todoId)).toEqual(["t2", "t1"]);
    expect(getTodos(db, { includeDone: true }).map((todo) => todo.todoId)).toEqual([
      "t2",
      "t1",
      "t3",
    ]);
  });

  test("closeLoop writes status and closure time and returns the updated row", () => {
    seedLoop({ id: "l1", title: "Close me", created: 100, updated: 100 });

    const first = closeLoop(db, "l1", "done", 5000);
    expect(first).not.toBeNull();
    expect(first!.status).toBe("done");
    expect(first!.closedAt).toBe(5000);
    expect(first!.updatedAt).toBe(5000);

    const second = closeLoop(db, "l1", "dismissed", 6000);
    expect(second!.status).toBe("dismissed");
    expect(second!.closedAt).toBe(5000);
    expect(second!.updatedAt).toBe(6000);

    expect(closeLoop(db, "missing", "done", 7000)).toBeNull();
  });
});

describe("nudges and attention", () => {
  test("getNudgeHistory filters by text and since", () => {
    seedNudge("n1", "Standup starts soon", 100);
    seedNudge("n2", "Your draft is ready", 200);
    seedNudge("n3", "Standup later today", 300);

    expect(getNudgeHistory(db, {}).messages.map((nudge) => nudge.nudgeId)).toEqual([
      "n3",
      "n2",
      "n1",
    ]);
    expect(getNudgeHistory(db, { q: "standup" }).messages.map((nudge) => nudge.nudgeId)).toEqual([
      "n3",
      "n1",
    ]);
    expect(getNudgeHistory(db, { since: 150 }).messages.map((nudge) => nudge.nudgeId)).toEqual([
      "n3",
      "n2",
    ]);
    expect(getNudgeHistory(db, { limit: 1 }).messages.map((nudge) => nudge.nudgeId)).toEqual(["n3"]);
    expect(getNudgeHistory(db, {}).coverage.frames).toBe(0);
    expect(getNudgeHistory(db, {}).coverage.note).toContain("captured");
  });

  test("getAttentionContext matches loops and todos by query", () => {
    seedLoop({ id: "a1", title: "Alpha release", created: 100 });
    seedLoop({ id: "a2", title: "Beta review", created: 200 });
    seedLoop({ id: "a3", title: "Gamma", created: 300 });
    seedTodo("t1", "Alpha checklist", "open", 100);
    seedTodo("t2", "Alpha done", "done", 200, 250);

    const matched = getAttentionContext(db, { q: "alpha" });
    expect(matched.items.map((loop) => loop.loopId)).toEqual(["a1"]);
    expect(matched.promises.map((loop) => loop.loopId)).toEqual(["a1"]);
    expect(matched.openTodos.map((todo) => todo.todoId)).toEqual(["t1"]);
    expect(matched.coverage.note).toContain("captured");

    const limited = getAttentionContext(db, { limit: 2 });
    expect(limited.items).toHaveLength(2);
    expect(limited.promises).toHaveLength(2);
    expect(limited.openTodos).toHaveLength(1);
  });
});

describe("coverage and work context", () => {
  test("coverage reports the evidence envelope of the local store", () => {
    const empty = getAttentionContext(db);
    expect(empty.coverage.from).toBeNull();
    expect(empty.coverage.to).toBeNull();
    expect(empty.coverage.frames).toBe(0);
    expect(empty.coverage.note).toContain("captured");

    seedFrame(1000, 2000);
    seedFrame(3000, 5000);
    const coverage = getAttentionContext(db).coverage;
    expect(coverage.from).toBe(1000);
    expect(coverage.to).toBe(5000);
    expect(coverage.frames).toBe(2);
  });

  test("getWorkContext bundles today, open work, closures and freshness", () => {
    seedFrame(4000, 5000);
    seedLoop({ id: "l1", title: "Ship it", updated: 4000 });
    seedTodo("t1", "Buy milk", "open", 3000);
    seedLoop({ id: "l2", title: "Old done", status: "done", created: 1000, updated: 4500, closedAt: 4500 });

    const context = getWorkContext(db);
    expect(context.today).toBe(dateKey(new Date()));
    expect(Math.abs(context.clock - Math.floor(Date.now() / 1000))).toBeLessThanOrEqual(5);
    expect(context.localNow.length).toBeGreaterThan(0);
    expect(context.openLoops.map((loop) => loop.loopId)).toEqual(["l1"]);
    expect(context.todos.map((todo) => todo.todoId)).toEqual(["t1"]);
    expect(context.recentClosures.map((loop) => loop.loopId)).toEqual(["l2"]);
    expect(context.freshness.lastFrameAt).toBe(5000);
    expect(context.freshness.coverage.frames).toBe(1);

    const filtered = getWorkContext(db, { q: "ship", summary: "morning_brief" });
    expect(filtered.openLoops.map((loop) => loop.loopId)).toEqual(["l1"]);
    expect(filtered.todos).toEqual([]);
    expect(filtered.recentClosures).toEqual([]);
  });
});

describe("memory facts", () => {
  test("getMemoryFacts joins pages and answers both current and known-at views", () => {
    seedWikiPage("alpha", "project", "Alpha Project");
    seedWikiPage("beta", "topic", "Beta Notes");
    seedFact({
      id: 1,
      slug: "alpha",
      fact: "Alpha ships on Fridays",
      created: 1000,
      confirmed: 1500,
      importance: 0.9,
      asOf: "2025-01-01",
      sourceFrameId: "snap_1",
    });
    seedFact({
      id: 2,
      slug: "alpha",
      fact: "Alpha used Rust",
      created: 500,
      confirmed: 700,
      invalidAt: 3000,
      importance: 0.4,
    });
    seedFact({
      id: 3,
      slug: "alpha",
      fact: "Alpha will move to Go",
      created: 4000,
      confirmed: 4000,
      importance: 0.6,
    });
    seedFact({
      id: 4,
      slug: "beta",
      fact: "Quarterly numbers due",
      created: 1000,
      confirmed: 1200,
      importance: 0.5,
    });

    const current = getMemoryFacts(db, {});
    expect(current.knownAt).toBeNull();
    expect(current.facts.map((fact) => fact.factId)).toEqual([1, 3, 4]);
    expect(current.facts[0]!.pageTitle).toBe("Alpha Project");
    expect(current.facts[0]!.pageType).toBe("project");
    expect(current.facts[0]!.asOf).toBe("2025-01-01");
    expect(current.facts[0]!.sourceFrameId).toBe("snap_1");
    expect(current.facts[0]!.invalidAt).toBeNull();

    const at2000 = getMemoryFacts(db, { knownAt: 2000 });
    expect(at2000.knownAt).toBe(2000);
    expect(at2000.facts.map((fact) => fact.factId)).toEqual([1, 4, 2]);

    const at3000 = getMemoryFacts(db, { knownAt: 3000 });
    expect(at3000.facts.map((fact) => fact.factId)).toEqual([1, 4]);

    const at4000 = getMemoryFacts(db, { knownAt: 4000 });
    expect(at4000.facts.map((fact) => fact.factId)).toEqual([1, 3, 4]);

    expect(getMemoryFacts(db, { q: "FRIDAYS" }).facts.map((fact) => fact.factId)).toEqual([1]);
    expect(getMemoryFacts(db, { q: "beta" }).facts.map((fact) => fact.factId)).toEqual([4]);
    expect(getMemoryFacts(db, { q: "zzz" }).facts).toEqual([]);

    seedFrame(1000, 2000);
    const coverage = getMemoryFacts(db, {}).coverage;
    expect(coverage.from).toBe(1000);
    expect(coverage.to).toBe(2000);
    expect(coverage.frames).toBe(1);
  });
});
