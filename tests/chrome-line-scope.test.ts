import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { CaptureFrame } from "@shared/types";
import { ingestFrame } from "../src/memory/ingest";
import {
  createTestContext,
  destroyTestContext,
  type TestContext,
} from "./memory-fixtures";

const NOW = 1_800_000_000;

let ctx: TestContext;

beforeEach(() => {
  ctx = createTestContext();
});

afterEach(() => {
  destroyTestContext(ctx);
});

function frame(content: string, capturedAt = NOW): CaptureFrame {
  return {
    app: "Google Chrome",
    windowTitle: "Workspace Notes - Google Chrome",
    url: "https://notes.fixture.test/workspace",
    content,
    capturedAt,
  };
}

function countFrames(): number {
  return (ctx.db.query("SELECT COUNT(*) AS n FROM frames").get() as { n: number }).n;
}

describe("chrome-line scope: lookalike body content must split rows", () => {
  it("keeps frames separate when only a 'Reference: url' body line changes", () => {
    const bodyA = ["Workspace Notes", "Reference: https://example.com/a", "Shared body sentence."].join("\n");
    const bodyB = ["Workspace Notes", "Reference: https://example.com/b", "Shared body sentence."].join("\n");
    expect(ingestFrame(ctx.db, ctx.config, frame(bodyA, NOW), { now: NOW }).inserted).toBe(true);
    expect(ingestFrame(ctx.db, ctx.config, frame(bodyB, NOW + 2), { now: NOW + 2 }).inserted).toBe(true);
    expect(countFrames()).toBe(2);
    const bodies = (ctx.db.query("SELECT body FROM frames").all() as Array<{ body: string }>)
      .map((row) => row.body)
      .join("\n");
    expect(bodies).toContain("Reference: https://example.com/a");
    expect(bodies).toContain("Reference: https://example.com/b");
  });

  it("keeps frames separate when only a 'Status - Brave' body line changes", () => {
    const bodyA = ["Workspace Notes", "Status - Brave", "Shared body sentence."].join("\n");
    const bodyB = ["Workspace Notes", "Status - Chrome", "Shared body sentence."].join("\n");
    expect(ingestFrame(ctx.db, ctx.config, frame(bodyA, NOW), { now: NOW }).inserted).toBe(true);
    expect(ingestFrame(ctx.db, ctx.config, frame(bodyB, NOW + 2), { now: NOW + 2 }).inserted).toBe(true);
    expect(countFrames()).toBe(2);
  });

  it("keeps frames separate when only a numeric body value changes", () => {
    const bodyA = ["Quarterly plan", "Budget limit: 1200 USD", "Stable closing sentence."].join("\n");
    const bodyB = ["Quarterly plan", "Budget limit: 1300 USD", "Stable closing sentence."].join("\n");
    expect(ingestFrame(ctx.db, ctx.config, frame(bodyA, NOW), { now: NOW }).inserted).toBe(true);
    expect(ingestFrame(ctx.db, ctx.config, frame(bodyB, NOW + 2), { now: NOW + 2 }).inserted).toBe(true);
    expect(countFrames()).toBe(2);
  });

  it("still merges a title-stamp race when the only changed lines are captured-title chrome", () => {
    const title = "Workspace Notes 2 - Google Chrome";
    const contentA = [
      "Workspace Notes 2 - Google Chrome",
      "Workspace Notes 2: https://notes.fixture.test/workspace",
      "Workspace Notes 2 - Memory usage - 18.4 MB",
      "Stable body sentence that does not change.",
    ].join("\n");
    const contentB = [
      "Workspace Notes 3 - Google Chrome",
      "Workspace Notes 3: https://notes.fixture.test/workspace",
      "Workspace Notes 3 - Memory usage - 18.8 MB",
      "Stable body sentence that does not change.",
    ].join("\n");
    const first = ingestFrame(ctx.db, ctx.config, frame(contentA, NOW), { now: NOW });
    const second = ingestFrame(ctx.db, ctx.config, { ...frame(contentB, NOW + 2), windowTitle: title }, { now: NOW + 2 });
    expect(first.inserted).toBe(true);
    expect(second.updated).toBe(true);
    expect(countFrames()).toBe(1);
  });
});
