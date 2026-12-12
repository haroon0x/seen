import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { getMeta } from "../src/db";
import { nowSec } from "../src/core/util";
import { LLMError } from "../src/llm/types";
import { createLLM } from "../src/llm";
import { createMockLLM } from "../src/llm/mock";
import { createAnthropicLLM } from "../src/llm/anthropic";
import {
  buildWiki,
  getWikiPage,
  listWiki,
  searchWiki,
  slugify,
} from "../src/derive/wiki";
import { embedWikiPages, semanticWikiSearch } from "../src/derive/embed";
import {
  insertFrame,
  makeConfig,
  makeTempDb,
  type TempDatabase,
} from "./derive-fixtures";

let tmp: TempDatabase;
let now: number;

beforeEach(() => {
  tmp = makeTempDb();
  now = nowSec();
});

afterEach(() => {
  tmp.close();
});

function pagePayload(options: {
  slug?: string;
  type?: string;
  title?: string;
  aliases?: string[];
  summary?: string;
  body?: string;
  facts?: Array<{ fact: string; asOf?: string | null; sourceFrameId: string; importance?: number }>;
  relations?: Array<{ predicate: string; toSlug: string }>;
  invalidates?: string[];
} = {}): string {
  return JSON.stringify({
    pages: [
      {
        slug: options.slug ?? "Seen Project",
        type: options.type ?? "project",
        title: options.title ?? "Seen",
        aliases: options.aliases ?? ["seen app"],
        summary: options.summary ?? "Seen is a local-first memory tool.",
        body: options.body ?? "Seen stores its memory in SQLite and runs on Bun.",
        facts: options.facts ?? [],
        relations: options.relations ?? [],
        invalidates: options.invalidates ?? [],
      },
    ],
  });
}

describe("wiki build and read path", () => {
  it("extracts pages, facts and relations, then serves search and page lookups", async () => {
    const firstId = insertFrame(tmp.db, {
      app: "VS Code",
      windowTitle: "seen/README.md",
      content: "Seen is a local-first memory app built with Bun and SQLite.",
      capturedAt: now - 600,
    });
    const secondId = insertFrame(tmp.db, {
      app: "Terminal",
      windowTitle: "bun test",
      content: "Bun runs the TypeScript test suite.",
      capturedAt: now - 500,
    });
    const payload = pagePayload({
      facts: [
        { fact: "Seen is built with Bun.", asOf: "2026-05-01", sourceFrameId: firstId, importance: 0.8 },
        { fact: "Seen stores data in SQLite.", sourceFrameId: secondId, importance: 0.6 },
        { fact: "Seen is written in Rust.", sourceFrameId: "snap_not_in_batch", importance: 0.9 },
      ],
      relations: [{ predicate: "used tool", toSlug: "Bun" }],
    });
    let calls = 0;
    const llm = createMockLLM({
      reply: () => {
        calls += 1;
        return payload;
      },
    });
    const config = makeConfig();

    const result = await buildWiki(tmp.db, config, llm, { extractLoops: false });
    expect(result).toEqual({
      pages: 1,
      facts: 2,
      relations: 1,
      model: "mock-background",
      loops: 0,
    });
    expect(calls).toBe(1);
    expect(getMeta(tmp.db, "wiki.last_frame_at")).toBe(String(now - 500));

    const page = getWikiPage(tmp.db, "seen-project");
    expect(page).not.toBeNull();
    expect(page?.type).toBe("project");
    expect(page?.title).toBe("Seen");
    expect(page?.aliases).toContain("seen app");
    expect(page?.summary).toContain("local-first");
    expect(page?.body).toContain("SQLite");
    expect(page?.frameIds).toEqual(expect.arrayContaining([firstId, secondId]));
    expect(page?.mentionCount).toBe(2);
    expect(page?.modelUsed).toBe("mock-background");
    expect(page?.facts.map((fact) => fact.fact).sort()).toEqual([
      "Seen is built with Bun.",
      "Seen stores data in SQLite.",
    ]);
    expect(page?.facts.find((fact) => fact.fact.includes("Rust"))).toBeUndefined();
    expect(page?.relations).toHaveLength(1);
    expect(page?.relations[0]?.predicate).toBe("used_tool");
    expect(page?.relations[0]?.toSlug).toBe("bun");

    expect(getWikiPage(tmp.db, "Seen")?.slug).toBe("seen-project");
    expect(getWikiPage(tmp.db, "seen app")?.slug).toBe("seen-project");
    expect(slugify("Seen Project!")).toBe("seen-project");
    expect(searchWiki(tmp.db, "Seen")).toHaveLength(1);
    expect(searchWiki(tmp.db, "seen app")).toHaveLength(1);
    expect(listWiki(tmp.db, { type: "project" })).toHaveLength(1);
    expect(listWiki(tmp.db, { type: "person" })).toHaveLength(0);
    expect(listWiki(tmp.db, { type: "unknown" })).toHaveLength(0);
    expect(() => searchWiki(tmp.db, 'Seen " OR *')).not.toThrow();
  });

  it("advances the cursor only for new evidence and dedupes facts and relations on force", async () => {
    const firstId = insertFrame(tmp.db, {
      app: "VS Code",
      windowTitle: "seen",
      content: "Seen uses Bun.",
      capturedAt: now - 400,
    });
    insertFrame(tmp.db, {
      app: "Terminal",
      windowTitle: "tests",
      content: "Bun test output.",
      capturedAt: now - 300,
    });
    const payload = pagePayload({
      facts: [{ fact: "Seen uses Bun.", sourceFrameId: firstId }],
      relations: [{ predicate: "used_tool", toSlug: "Bun" }],
    });
    let calls = 0;
    const llm = createMockLLM({
      reply: () => {
        calls += 1;
        return payload;
      },
    });
    const config = makeConfig();

    await buildWiki(tmp.db, config, llm, { extractLoops: false });
    expect(calls).toBe(1);
    const cursor = getMeta(tmp.db, "wiki.last_frame_at");

    const unchanged = await buildWiki(tmp.db, config, llm, { extractLoops: false });
    expect(unchanged.pages).toBe(0);
    expect(unchanged.model).toBeNull();
    expect(calls).toBe(1);
    expect(getMeta(tmp.db, "wiki.last_frame_at")).toBe(cursor);

    const forced = await buildWiki(tmp.db, config, llm, { force: true, extractLoops: false });
    expect(calls).toBe(2);
    expect(forced.facts).toBe(1);
    expect(forced.relations).toBe(1);

    const factRows = tmp.db.query("SELECT COUNT(*) AS n FROM wiki_facts").get() as { n: number };
    const relationRows = tmp.db.query("SELECT COUNT(*) AS n FROM wiki_relations").get() as { n: number };
    const pageRows = tmp.db.query("SELECT COUNT(*) AS n FROM wiki_pages").get() as { n: number };
    expect(factRows.n).toBe(1);
    expect(relationRows.n).toBe(1);
    expect(pageRows.n).toBe(1);
    expect(getWikiPage(tmp.db, "seen-project")?.mentionCount).toBe(1);
  });

  it("rejects unknown types and citations outside the batch", async () => {
    const frameId = insertFrame(tmp.db, {
      app: "Safari",
      windowTitle: "An article",
      content: "A page about something unrelated.",
      capturedAt: now - 200,
    });
    const payload = JSON.stringify({
      pages: [
        {
          slug: "Bad Type",
          type: "animal",
          title: "Bad Type",
          facts: [{ fact: "Ignored.", sourceFrameId: frameId }],
        },
        {
          slug: "A Real Topic",
          type: "topic",
          title: "A Real Topic",
          summary: "Only supported by the batch.",
          facts: [{ fact: "Unsourced claim.", sourceFrameId: "snap_missing" }],
        },
      ],
    });
    const llm = createMockLLM({ reply: () => payload });
    const result = await buildWiki(tmp.db, makeConfig(), llm, { extractLoops: false });
    expect(result.pages).toBe(1);
    expect(result.facts).toBe(0);
    expect(getWikiPage(tmp.db, "bad-type")).toBeNull();
    const page = getWikiPage(tmp.db, "a-real-topic");
    expect(page?.facts).toEqual([]);
    expect(page?.frameIds).toContain(frameId);
  });

  it("strips a code fence and applies invalidation without deleting history", async () => {
    const frameId = insertFrame(tmp.db, {
      app: "Slack",
      windowTitle: "#team",
      content: "Alice said the CTO changed this week.",
      capturedAt: now - 150,
    });
    let payload = pagePayload({
      facts: [{ fact: "Alice is the CTO.", asOf: "2026-01-01", sourceFrameId: frameId }],
    });
    const llm = createMockLLM({ reply: () => payload });
    const config = makeConfig();
    await buildWiki(tmp.db, config, llm, { extractLoops: false });
    expect(getWikiPage(tmp.db, "seen-project")?.facts.map((fact) => fact.fact)).toEqual([
      "Alice is the CTO.",
    ]);

    payload = `\`\`\`json\n${pagePayload({
      facts: [{ fact: "Alice is the CEO.", sourceFrameId: frameId, importance: 0.9 }],
      invalidates: ["Alice is the CTO."],
    })}\n\`\`\``;
    await buildWiki(tmp.db, config, llm, { force: true, extractLoops: false });
    const page = getWikiPage(tmp.db, "seen-project");
    expect(page?.facts.map((fact) => fact.fact)).toEqual(["Alice is the CEO."]);

    const raw = tmp.db
      .query("SELECT fact, invalid_at FROM wiki_facts ORDER BY fact_id")
      .all() as Array<{ fact: string; invalid_at: number | null }>;
    expect(raw).toHaveLength(2);
    expect(raw.find((row) => row.fact === "Alice is the CTO.")?.invalid_at).not.toBeNull();
    expect(raw.find((row) => row.fact === "Alice is the CEO.")?.invalid_at).toBeNull();
  });

  it("returns skipped without a model and leaves the cursor alone on LLM failure", async () => {
    const frameId = insertFrame(tmp.db, {
      app: "VS Code",
      windowTitle: "seen",
      content: "Seen notes.",
      capturedAt: now - 100,
    });
    const offConfig = makeConfig({ llm: { provider: "off" } });
    const off = createLLM(offConfig);
    const skipped = await buildWiki(tmp.db, offConfig, off);
    expect(skipped).toEqual({
      pages: 0,
      facts: 0,
      relations: 0,
      model: null,
      skipped: "llm_not_configured",
    });
    expect(getMeta(tmp.db, "wiki.last_frame_at")).toBeNull();

    const failing = createMockLLM({
      reply: () => {
        throw new LLMError("http_error", "boom", 500);
      },
    });
    await expect(buildWiki(tmp.db, makeConfig(), failing, { extractLoops: false })).rejects.toThrow("boom");
    expect(getMeta(tmp.db, "wiki.last_frame_at")).toBeNull();

    const working = createMockLLM({
      reply: () =>
        pagePayload({
          facts: [{ fact: "Seen has notes.", sourceFrameId: frameId }],
        }),
    });
    const rebuilt = await buildWiki(tmp.db, makeConfig(), working, { extractLoops: false });
    expect(rebuilt.pages).toBe(1);
    expect(getMeta(tmp.db, "wiki.last_frame_at")).toBe(String(now - 100));
  });

  it("caps a build at 60 frames and batches them for the model", async () => {
    let lastCaptured = 0;
    for (let index = 0; index < 65; index++) {
      const capturedAt = now - 700 + index;
      lastCaptured = capturedAt;
      insertFrame(tmp.db, {
        app: "Browser",
        windowTitle: `Page ${index}`,
        content: `Body ${index}`,
        capturedAt,
      });
    }
    let calls = 0;
    const llm = createMockLLM({
      reply: () => {
        calls += 1;
        return JSON.stringify({ pages: [] });
      },
    });
    const result = await buildWiki(tmp.db, makeConfig(), llm, { extractLoops: false });
    expect(result.pages).toBe(0);
    expect(calls).toBe(3);
    const sixty = Number(getMeta(tmp.db, "wiki.last_frame_at"));
    expect(sixty).toBe(now - 700 + 59);
    expect(sixty).toBeLessThan(lastCaptured);
  });
});

describe("wiki embeddings", () => {
  it("writes f32 vectors, searches by cosine and reuses unchanged inputs", async () => {
    const frameId = insertFrame(tmp.db, {
      app: "VS Code",
      windowTitle: "seen",
      content: "Seen is a local-first memory app for the desktop.",
      capturedAt: now - 60,
    });
    const llm = createMockLLM({
      reply: () =>
        pagePayload({
          summary: "A local-first memory app.",
          body: "Seen remembers desktop activity and answers questions.",
          facts: [{ fact: "Seen is local-first.", sourceFrameId: frameId }],
        }),
    });
    await buildWiki(tmp.db, makeConfig(), llm, { extractLoops: false });

    const written = await embedWikiPages(tmp.db, llm);
    expect(written).toBe(1);
    const stored = tmp.db
      .query("SELECT dim, length(vec) AS bytes FROM wiki_embeddings WHERE slug = ?")
      .get("seen-project") as { dim: number; bytes: number };
    expect(stored.dim).toBe(64);
    expect(stored.bytes).toBe(64 * 4);

    expect(await embedWikiPages(tmp.db, llm)).toBe(0);
    expect(await embedWikiPages(tmp.db, llm, { force: true })).toBe(1);

    const results = await semanticWikiSearch(tmp.db, llm, "local-first memory app", 5);
    expect(results).toHaveLength(1);
    expect(results[0]?.slug).toBe("seen-project");

    const anthropic = createAnthropicLLM({
      baseUrl: "http://127.0.0.1:1/v1",
      apiKey: "test",
      model: "claude-test",
    });
    expect(await embedWikiPages(tmp.db, anthropic)).toBe(0);
    expect(await semanticWikiSearch(tmp.db, anthropic, "memory", 5)).toEqual([]);

    const noEmbeddingModel = createLLM(
      makeConfig({ llm: { provider: "openai", apiKey: "test", embeddingModel: "" } }),
    );
    expect(noEmbeddingModel.configured).toBe(true);
    expect(await embedWikiPages(tmp.db, noEmbeddingModel)).toBe(0);
    expect(await semanticWikiSearch(tmp.db, noEmbeddingModel, "memory", 5)).toEqual([]);
  });
});
