/**
 * Evidence-canvas API: one frame detail with its control map and
 * annotations, plus annotation create/delete. Requests go through the real
 * route handler so status codes, error shape and the wipe list are exercised.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { CaptureElement } from "@shared/types";
import { errorResponse } from "../src/api/http";
import { handleApi } from "../src/api/routes";
import type { ApiState } from "../src/api/state";
import { createLLM } from "../src/llm";
import { countRows, createTestContext, destroyTestContext, seedFrame, type TestContext } from "./memory-fixtures";

const NOW = 1_800_000_000;

let ctx: TestContext;
let state: ApiState;

beforeEach(() => {
  ctx = createTestContext();
  state = {
    db: ctx.db,
    config: ctx.config,
    token: "test-token",
    port: 7333,
    startedAt: NOW,
    home: ctx.home,
    llm: createLLM(ctx.config),
    scheduler: null,
    log: () => {},
    reload: () => {},
  };
});

afterEach(() => {
  destroyTestContext(ctx);
});

interface ApiCall {
  status: number;
  body: Record<string, any>;
}

async function call(method: string, path: string, body?: unknown): Promise<ApiCall> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "content-type": "application/json" };
  }
  const request = new Request(`http://localhost${path}`, init);
  try {
    const response = await handleApi(request, new URL(request.url), state);
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  } catch (error) {
    const response = errorResponse(error);
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  }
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

function seedTargetFrame(): string {
  return seedFrame(ctx.db, {
    id: "snap_target",
    app: "Google Chrome",
    content: "Quarterly release plan with milestones and owners.",
    capturedAt: NOW,
    title: "Quarterly plan",
    url: "https://example.com/plan",
    domain: "example.com",
  });
}

describe("GET /api/snapshots/:id", () => {
  it("returns the FrameDetail shape with elements and annotations", async () => {
    const frameId = seedTargetFrame();
    seedFrame(ctx.db, {
      id: "snap_before",
      app: "Google Chrome",
      content: "Older page body",
      capturedAt: NOW - 10,
    });
    seedFrame(ctx.db, {
      id: "snap_after",
      app: "Google Chrome",
      content: "Newer page body",
      capturedAt: NOW + 10,
    });
    state.db
      .query(
        `INSERT INTO frame_elements(frame_id, element_index, role, name, value, depth, x, y, width, height, focused, offscreen)
         VALUES (?, 0, 'Button', 'Save', '', 1, 10, 20, 100, 30, 0, 0)`,
      )
      .run(frameId);

    const response = await call("GET", `/api/snapshots/${frameId}`);

    expect(response.status).toBe(200);
    expect(response.body.frame.frameId).toBe(frameId);
    expect(response.body.frame.content).toBe("Quarterly release plan with milestones and owners.");
    expect(response.body.elements).toHaveLength(1);
    expect(response.body.elements[0]).toMatchObject({
      frameId,
      index: 0,
      role: "Button",
      name: "Save",
      x: 10,
      y: 20,
      width: 100,
      height: 30,
      focused: false,
      offscreen: false,
    });
    expect(response.body.annotations).toEqual([]);
    expect(Array.isArray(response.body.before)).toBe(true);
    expect(response.body.before.map((row: { frameId: string }) => row.frameId)).toEqual(["snap_before"]);
    expect(response.body.after.map((row: { frameId: string }) => row.frameId)).toEqual(["snap_after"]);
    // Before/after are Frame DTOs, not raw snake_case rows.
    expect(response.body.before[0].content).toBe("Older page body");
    expect(response.body.before[0].frame_id).toBeUndefined();
  });

  it("returns an empty geometry list for a frame captured before elements existed", async () => {
    const frameId = seedTargetFrame();
    const response = await call("GET", `/api/snapshots/${frameId}`);
    expect(response.status).toBe(200);
    expect(response.body.elements).toEqual([]);
    expect(response.body.annotations).toEqual([]);
  });

  it("404s a missing frame with the shared error shape", async () => {
    const response = await call("GET", "/api/snapshots/snap_missing");
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe("not_found");
    expect(typeof response.body.error.message).toBe("string");
  });
});

describe("POST /api/snapshots/:id/annotations", () => {
  it("creates an annotation and returns it in the detail read", async () => {
    const frameId = seedTargetFrame();
    const response = await call("POST", `/api/snapshots/${frameId}/annotations`, {
      kind: "box",
      x1: 0.1,
      y1: 0.2,
      x2: 0.3,
      y2: 0.4,
    });

    expect(response.status).toBe(200);
    expect(response.body.annotationId.startsWith("ann_")).toBe(true);
    expect(response.body).toMatchObject({
      frameId,
      kind: "box",
      x1: 0.1,
      y1: 0.2,
      x2: 0.3,
      y2: 0.4,
      text: null,
      color: "accent",
    });
    expect(typeof response.body.createdAt).toBe("number");

    const detail = await call("GET", `/api/snapshots/${frameId}`);
    expect(detail.body.annotations).toHaveLength(1);
    expect(detail.body.annotations[0].annotationId).toBe(response.body.annotationId);
    expect(countRows(ctx.db, "frame_annotations")).toBe(1);
  });

  it("clamps finite coordinates into the normalized box", async () => {
    const frameId = seedTargetFrame();
    const response = await call("POST", `/api/snapshots/${frameId}/annotations`, {
      kind: "arrow",
      x1: -0.4,
      y1: 1.7,
      x2: 2,
      y2: -1,
      text: "  look here  ",
      color: "sage",
    });

    expect(response.status).toBe(200);
    expect(response.body.x1).toBe(0);
    expect(response.body.y1).toBe(1);
    expect(response.body.x2).toBe(1);
    expect(response.body.y2).toBe(0);
    expect(response.body.text).toBe("look here");
    expect(response.body.color).toBe("sage");
  });

  it("caps note text at 500 characters", async () => {
    const frameId = seedTargetFrame();
    const response = await call("POST", `/api/snapshots/${frameId}/annotations`, {
      kind: "note",
      x1: 0.5,
      y1: 0.5,
      x2: 0.5,
      y2: 0.5,
      text: "x".repeat(600),
    });
    expect(response.status).toBe(200);
    expect(response.body.text.length).toBe(500);
  });

  it("treats a blank note text as null", async () => {
    const frameId = seedTargetFrame();
    const response = await call("POST", `/api/snapshots/${frameId}/annotations`, {
      kind: "note",
      x1: 0.5,
      y1: 0.5,
      x2: 0.5,
      y2: 0.5,
      text: "   ",
    });
    expect(response.status).toBe(200);
    expect(response.body.text).toBeNull();
  });

  const invalidBodies: Array<[string, unknown]> = [
    ["unknown kind", { kind: "circle", x1: 0, y1: 0, x2: 1, y2: 1 }],
    ["missing kind", { x1: 0, y1: 0, x2: 1, y2: 1 }],
    ["non-numeric x1", { kind: "box", x1: "0.5", y1: 0, x2: 1, y2: 1 }],
    ["null y1", { kind: "box", x1: 0, y1: null, x2: 1, y2: 1 }],
    ["NaN x2", { kind: "box", x1: 0, y1: 0, x2: "NaN", y2: 1 }],
    ["unknown color", { kind: "box", x1: 0, y1: 0, x2: 1, y2: 1, color: "red" }],
    ["non-string text", { kind: "note", x1: 0, y1: 0, x2: 0, y2: 0, text: 42 }],
    ["array body", []],
  ];

  for (const [label, body] of invalidBodies) {
    it(`400s ${label} with the invalid_annotation code`, async () => {
      const frameId = seedTargetFrame();
      const response = await call("POST", `/api/snapshots/${frameId}/annotations`, body);
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("invalid_annotation");
      expect(countRows(ctx.db, "frame_annotations")).toBe(0);
    });
  }

  it("404s an annotation on a frame that does not exist", async () => {
    const response = await call("POST", "/api/snapshots/snap_missing/annotations", {
      kind: "box",
      x1: 0,
      y1: 0,
      x2: 1,
      y2: 1,
    });
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe("not_found");
  });

  it("defaults color when it is omitted or null", async () => {
    const frameId = seedTargetFrame();
    const omitted = await call("POST", `/api/snapshots/${frameId}/annotations`, {
      kind: "box",
      x1: 0,
      y1: 0,
      x2: 1,
      y2: 1,
    });
    const nulled = await call("POST", `/api/snapshots/${frameId}/annotations`, {
      kind: "box",
      x1: 0,
      y1: 0,
      x2: 1,
      y2: 1,
      color: null,
    });
    expect(omitted.body.color).toBe("accent");
    expect(nulled.body.color).toBe("accent");
    expect(countRows(ctx.db, "frame_annotations")).toBe(2);
  });
});

describe("DELETE /api/annotations/:id", () => {
  it("deletes an annotation and removes it from the detail read", async () => {
    const frameId = seedTargetFrame();
    const created = await call("POST", `/api/snapshots/${frameId}/annotations`, {
      kind: "box",
      x1: 0,
      y1: 0,
      x2: 1,
      y2: 1,
    });
    const annotationId = created.body.annotationId;

    const deleted = await call("DELETE", `/api/annotations/${annotationId}`);
    expect(deleted.status).toBe(200);
    expect(deleted.body).toEqual({ deleted: true });
    expect(countRows(ctx.db, "frame_annotations")).toBe(0);
    expect((await call("GET", `/api/snapshots/${frameId}`)).body.annotations).toEqual([]);
  });

  it("404s a missing annotation and an unknown path", async () => {
    const missing = await call("DELETE", "/api/annotations/ann_missing");
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("not_found");

    const created = await call("POST", "/api/snapshots/snap_missing/annotations", {
      kind: "box",
      x1: 0,
      y1: 0,
      x2: 1,
      y2: 1,
    });
    expect(created.status).toBe(404);
  });
});

describe("cascade and wipe", () => {
  it("removes elements and annotations when the frame row is deleted", async () => {
    const frameId = seedTargetFrame();
    state.db
      .query(
        `INSERT INTO frame_elements(frame_id, element_index, role, name, value, depth, x, y, width, height, focused, offscreen)
         VALUES (?, 0, 'Window', 'Main', '', 0, 0, 0, 800, 600, 0, 0)`,
      )
      .run(frameId);
    await call("POST", `/api/snapshots/${frameId}/annotations`, {
      kind: "box",
      x1: 0,
      y1: 0,
      x2: 1,
      y2: 1,
    });
    expect(countRows(ctx.db, "frame_elements")).toBe(1);
    expect(countRows(ctx.db, "frame_annotations")).toBe(1);

    state.db.query("DELETE FROM frames WHERE frame_id = ?").run(frameId);

    expect(countRows(ctx.db, "frame_elements")).toBe(0);
    expect(countRows(ctx.db, "frame_annotations")).toBe(0);
  });

  it("empties both canvas tables on POST /api/wipe", async () => {
    const frameId = seedTargetFrame();
    state.db
      .query(
        `INSERT INTO frame_elements(frame_id, element_index, role, name, value, depth, x, y, width, height, focused, offscreen)
         VALUES (?, 0, 'Window', 'Main', '', 0, 0, 0, 800, 600, 0, 0)`,
      )
      .run(frameId);
    await call("POST", `/api/snapshots/${frameId}/annotations`, {
      kind: "note",
      x1: 0.5,
      y1: 0.5,
      x2: 0.5,
      y2: 0.5,
      text: "remember this",
    });

    const wiped = await call("POST", "/api/wipe", { confirm: "DELETE" });
    expect(wiped.status).toBe(200);
    expect(wiped.body).toEqual({ ok: true });
    expect(countRows(ctx.db, "frames")).toBe(0);
    expect(countRows(ctx.db, "frame_elements")).toBe(0);
    expect(countRows(ctx.db, "frame_annotations")).toBe(0);
    expect((await call("GET", `/api/snapshots/${frameId}`)).status).toBe(404);
  });
});
