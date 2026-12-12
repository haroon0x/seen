/**
 * Evidence-canvas write path: UIA geometry arrives on a capture frame, is
 * normalized at the ingest boundary, and rides with the frame row it
 * belongs to. Geometry never changes what counts as the same moment.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { CaptureElement, CaptureFrame } from "@shared/types";
import { getFrameElements } from "../src/db";
import { ingestFrame } from "../src/memory/ingest";
import { getFrame } from "../src/memory/frames";
import {
  countRows,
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

function frame(overrides: Partial<CaptureFrame> = {}): CaptureFrame {
  return {
    app: "Google Chrome",
    windowTitle: "Quarterly plan",
    content: "Release notes for the quarter, with milestones and owners.",
    ...overrides,
  };
}

function element(overrides: Partial<CaptureElement> = {}): CaptureElement {
  return {
    index: 0,
    role: "Button",
    name: "Save",
    value: "",
    x: 10,
    y: 20,
    width: 100,
    height: 30,
    ...overrides,
  };
}

describe("ingestFrame element storage", () => {
  it("stores the normalized control map on a new frame", () => {
    const result = ingestFrame(
      ctx.db,
      ctx.config,
      frame({
        elements: [
          element(),
          element({
            index: 1,
            role: "Edit",
            name: "  Search   box ",
            value: "quarterly plan",
            x: -5,
            y: 60,
            width: 240,
            height: 28,
            depth: 3,
            focused: true,
            offscreen: true,
          }),
        ],
      }),
      { now: NOW },
    );

    expect(result.inserted).toBe(true);
    const elements = getFrameElements(ctx.db, result.frameId);
    expect(elements).toHaveLength(2);
    expect(elements[0]).toEqual({
      frameId: result.frameId,
      index: 0,
      role: "Button",
      name: "Save",
      value: "",
      x: 10,
      y: 20,
      width: 100,
      height: 30,
      depth: 0,
      focused: false,
      offscreen: false,
    });
    expect(elements[1]?.index).toBe(1);
    expect(elements[1]?.role).toBe("Edit");
    expect(elements[1]?.name).toBe("Search box");
    expect(elements[1]?.value).toBe("quarterly plan");
    expect(elements[1]?.x).toBe(-5);
    expect(elements[1]?.depth).toBe(3);
    expect(elements[1]?.focused).toBe(true);
    expect(elements[1]?.offscreen).toBe(true);
  });

  it("stores no rows for a frame without elements", () => {
    const result = ingestFrame(ctx.db, ctx.config, frame(), { now: NOW });
    expect(result.inserted).toBe(true);
    expect(getFrameElements(ctx.db, result.frameId)).toEqual([]);
    expect(countRows(ctx.db, "frame_elements")).toBe(0);
  });

  it("caps a posted element list at 200", () => {
    const many = Array.from({ length: 260 }, (_unused, index) =>
      element({ index, x: index, name: `control ${index}` }),
    );
    const result = ingestFrame(ctx.db, ctx.config, frame({ elements: many }), { now: NOW });
    const stored = getFrameElements(ctx.db, result.frameId);
    expect(stored).toHaveLength(200);
    expect(stored[0]?.index).toBe(0);
    expect(stored[199]?.index).toBe(199);
    expect(countRows(ctx.db, "frame_elements")).toBe(200);
  });

  it("drops elements with a non-finite or non-positive rectangle", () => {
    const result = ingestFrame(
      ctx.db,
      ctx.config,
      frame({
        elements: [
          element({ index: 0 }),
          element({ index: 1, width: 0 }),
          element({ index: 2, height: -4 }),
          element({ index: 3, x: Number.NaN }),
          element({ index: 4, y: Number.POSITIVE_INFINITY }),
          element({ index: 5, width: "120" as unknown as number }),
          element({ index: 6, height: null as unknown as number }),
        ],
      }),
      { now: NOW },
    );
    const stored = getFrameElements(ctx.db, result.frameId);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.index).toBe(0);
  });

  it("rounds fractional geometry to integer screen pixels", () => {
    const result = ingestFrame(
      ctx.db,
      ctx.config,
      frame({
        elements: [
          element({ index: 0, x: 10.6, y: 20.2, width: 100.4, height: 29.5 }),
        ],
      }),
      { now: NOW },
    );
    const stored = getFrameElements(ctx.db, result.frameId);
    expect(stored[0]?.x).toBe(11);
    expect(stored[0]?.y).toBe(20);
    expect(stored[0]?.width).toBe(100);
    expect(stored[0]?.height).toBe(30);
  });

  it("caps element role, name and value text and collapses whitespace", () => {
    const result = ingestFrame(
      ctx.db,
      ctx.config,
      frame({
        elements: [
          element({
            index: 0,
            role: "R".repeat(200),
            name: `  ${"N".repeat(400)}  `,
            value: `V ${"V".repeat(400)}`,
          }),
        ],
      }),
      { now: NOW },
    );
    const stored = getFrameElements(ctx.db, result.frameId)[0]!;
    expect(stored.role.length).toBe(80);
    expect(stored.name!.length).toBe(300);
    expect(stored.value!.length).toBeLessThanOrEqual(300);
    expect(stored.name!.startsWith("N")).toBe(true);
    expect(stored.value!).toContain(" ");
  });

  it("redacts secrets in element names and values at ingest", () => {
    const result = ingestFrame(
      ctx.db,
      ctx.config,
      frame({
        elements: [
          element({
            index: 0,
            role: "Edit",
            name: "api key",
            value: "sk-proj-" + "abcdefghijklmnopqrstuvwxyz0123456789",
          }),
        ],
      }),
      { now: NOW },
    );

    const stored = getFrameElements(ctx.db, result.frameId);
    expect(result.redactions).toBeGreaterThan(0);
    expect(stored[0]?.value).not.toContain("sk-proj-");
    expect(stored[0]?.value).toContain("[REDACTED:");
  });

  it("gives duplicate element indexes a distinct primary key", () => {
    const result = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ elements: [element({ index: 0 }), element({ index: 0, x: 250 })] }),
      { now: NOW },
    );
    const stored = getFrameElements(ctx.db, result.frameId);
    expect(stored).toHaveLength(2);
    expect(new Set(stored.map((row) => row.index)).size).toBe(2);
  });
});

describe("ingestFrame dedupe and geometry", () => {
  it("keeps the first control map on a re-sighting to avoid geometry churn", () => {
    const first = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ elements: [element({ index: 0, x: 10 })] }),
      { now: NOW },
    );
    const second = ingestFrame(
      ctx.db,
      ctx.config,
      frame({
        elements: [
          element({ index: 0, x: 44 }),
          element({ index: 1, role: "Text", name: "Milestones", x: 40, y: 120 }),
        ],
      }),
      { now: NOW + 6 },
    );

    expect(second.inserted).toBe(false);
    expect(second.updated).toBe(true);
    expect(second.frameId).toBe(first.frameId);
    expect(countRows(ctx.db, "frames")).toBe(1);
    expect(countRows(ctx.db, "frame_elements")).toBe(1);

    const stored = getFrameElements(ctx.db, first.frameId);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.x).toBe(10);
  });

  it("fills geometry on a re-sighting when the first capture had none", () => {
    const first = ingestFrame(ctx.db, ctx.config, frame(), { now: NOW });
    const second = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ elements: [element({ index: 0, x: 77 })] }),
      { now: NOW + 6 },
    );

    expect(second.updated).toBe(true);
    expect(second.frameId).toBe(first.frameId);
    const stored = getFrameElements(ctx.db, first.frameId);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.x).toBe(77);
  });

  it("leaves stored elements alone when a re-sighting omits the field", () => {
    const first = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ elements: [element({ index: 0 }), element({ index: 1, x: 200 })] }),
      { now: NOW },
    );
    const second = ingestFrame(ctx.db, ctx.config, frame(), { now: NOW + 6 });

    expect(second.updated).toBe(true);
    expect(second.frameId).toBe(first.frameId);
    expect(getFrameElements(ctx.db, first.frameId)).toHaveLength(2);
  });

  it("keeps stored elements when a re-sighting sends an empty array", () => {
    const first = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ elements: [element({ index: 0 })] }),
      { now: NOW },
    );
    const second = ingestFrame(ctx.db, ctx.config, frame({ elements: [] }), { now: NOW + 6 });

    expect(second.updated).toBe(true);
    expect(getFrameElements(ctx.db, first.frameId)).toHaveLength(1);
    expect(countRows(ctx.db, "frame_elements")).toBe(1);
  });

  it("does not let geometry change frame identity", () => {
    const first = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ elements: [element({ index: 0, name: "Old label" })] }),
      { now: NOW },
    );
    const second = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ elements: [element({ index: 0, name: "New label", x: 999 })] }),
      { now: NOW + 6 },
    );

    expect(first.inserted).toBe(true);
    expect(second.inserted).toBe(false);
    expect(second.frameId).toBe(first.frameId);
    expect(countRows(ctx.db, "frames")).toBe(1);
    expect(getFrame(ctx.db, first.frameId)?.sightingCount).toBe(2);
  });

  it("keeps geometry independent for different frames", () => {
    const first = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ content: "First distinct page body about the release.", elements: [element()] }),
      { now: NOW },
    );
    const second = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ content: "A different page body about the roadmap.", elements: [element({ x: 500 })] }),
      { now: NOW + 6 },
    );

    expect(second.inserted).toBe(true);
    expect(second.frameId).not.toBe(first.frameId);
    expect(getFrameElements(ctx.db, first.frameId)[0]?.x).toBe(10);
    expect(getFrameElements(ctx.db, second.frameId)[0]?.x).toBe(500);
  });
});
