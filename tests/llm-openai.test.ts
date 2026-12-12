import { afterAll, describe, expect, it } from "bun:test";
import { createOpenAICompatibleLLM } from "../src/llm/openai";
import { createAnthropicLLM } from "../src/llm/anthropic";
import { createLLM, llmStatus } from "../src/llm";
import { LLMError } from "../src/llm/types";
import type { LLMMessage, LLMStreamEvent } from "../src/llm/types";
import { makeConfig } from "./derive-fixtures";

interface RecordedRequest {
  pathname: string;
  authorization: string | null;
  apiKey: string | null;
  anthropicVersion: string | null;
  body: Record<string, unknown>;
}

const requests: RecordedRequest[] = [];
const encoder = new TextEncoder();

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

function sse(events: unknown[]): string {
  return events
    .map((event) => `data: ${typeof event === "string" ? event : JSON.stringify(event)}\n\n`)
    .join("");
}

const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    const url = new URL(request.url);
    const raw = await request.text();
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    requests.push({
      pathname: url.pathname,
      authorization: request.headers.get("authorization"),
      apiKey: request.headers.get("x-api-key"),
      anthropicVersion: request.headers.get("anthropic-version"),
      body,
    });

    if (url.pathname === "/v1/messages") {
      return Response.json({
        id: "msg_test",
        type: "message",
        role: "assistant",
        model: "claude-test",
        content: [
          { type: "text", text: "Anthropic says hi" },
          { type: "tool_use", id: "toolu_1", name: "lookup", input: { q: "seen" } },
        ],
        stop_reason: "tool_use",
        usage: { input_tokens: 30, output_tokens: 9, cache_read_input_tokens: 7 },
      });
    }
    if (url.pathname === "/v1/embeddings") {
      return Response.json({
        object: "list",
        data: [
          { object: "embedding", index: 1, embedding: [0, 1, 0] },
          { object: "embedding", index: 0, embedding: [1, 0, 0] },
        ],
        model: "fake-embed",
      });
    }
    if (url.pathname !== "/v1/chat/completions") {
      return new Response("not found", { status: 404 });
    }

    const model = typeof body.model === "string" ? body.model : "";
    if (model === "fail-http") {
      return Response.json({ error: { message: "upstream exploded" } }, { status: 500 });
    }
    if (model === "invalid-json") {
      return new Response("this is not json", {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (model === "slow-model") {
      await Bun.sleep(250);
      return Response.json({ choices: [{ message: { content: "late" }, finish_reason: "stop" }] });
    }

    if (body.stream === true) {
      const full = sse([
        { id: "s1", model: "fake-stream", choices: [{ index: 0, delta: { role: "assistant", content: "Hello " } }] },
        { id: "s1", model: "fake-stream", choices: [{ index: 0, delta: { content: "stream" } }] },
        {
          id: "s1",
          model: "fake-stream",
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_stream",
                    type: "function",
                    function: { name: "lookup", arguments: '{"q":' },
                  },
                ],
              },
            },
          ],
        },
        {
          id: "s1",
          model: "fake-stream",
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [{ index: 0, function: { arguments: '"seen"}' } }],
              },
            },
          ],
        },
        { id: "s1", model: "fake-stream", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
        {
          id: "s1",
          model: "fake-stream",
          choices: [],
          usage: { prompt_tokens: 12, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 3 } },
        },
        "[DONE]",
      ]);
      // Deliberately split inside SSE lines so the client has to buffer.
      const chunks = [full.slice(0, 41), full.slice(41, 137), full.slice(137, 257), full.slice(257)];
      return new Response(streamOf(chunks), {
        headers: { "content-type": "text/event-stream" },
      });
    }

    return Response.json({
      id: "chatcmpl-test",
      object: "chat.completion",
      model: "fake-model",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: "Hello from fake",
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: { name: "lookup", arguments: '{"q":"seen"}' },
              },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
      usage: {
        prompt_tokens: 100,
        completion_tokens: 20,
        prompt_tokens_details: { cached_tokens: 40 },
      },
    });
  },
});

afterAll(() => {
  server.stop(true);
});

const baseUrl = `http://127.0.0.1:${server.port}/v1`;
const messages: LLMMessage[] = [
  { role: "system", content: "Stable system text" },
  { role: "user", content: "What was I doing?" },
];

function client(options: { timeoutMs?: number; embeddingModel?: string } = {}) {
  return createOpenAICompatibleLLM({
    baseUrl,
    apiKey: "test-key",
    model: "fake-default",
    embeddingModel: options.embeddingModel,
    timeoutMs: options.timeoutMs,
    temperature: 0.3,
    maxOutputTokens: 512,
  });
}

function lastRequest(): RecordedRequest {
  const request = requests[requests.length - 1];
  if (!request) throw new Error("no request was recorded");
  return request;
}

async function errorFrom(promise: Promise<unknown>): Promise<LLMError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof LLMError) return error;
    throw error;
  }
  throw new Error("expected the call to fail");
}

describe("OpenAI-compatible client", () => {
  it("sends auth, tools, sampling options and parses text, tool calls and cached usage", async () => {
    const llm = client();
    const result = await llm.chat(messages, {
      model: "fake-model",
      temperature: 0.1,
      maxOutputTokens: 256,
      tools: [
        {
          name: "lookup",
          description: "Look something up",
          parameters: { type: "object", properties: { q: { type: "string" } } },
        },
      ],
    });

    expect(result.text).toBe("Hello from fake");
    expect(result.toolCalls).toEqual([{ id: "call_1", name: "lookup", arguments: { q: "seen" } }]);
    expect(result.usage).toEqual({ inputTokens: 100, outputTokens: 20, cachedTokens: 40 });
    expect(result.model).toBe("fake-model");
    expect(result.finishReason).toBe("tool_calls");

    const sent = lastRequest();
    expect(sent.pathname).toBe("/v1/chat/completions");
    expect(sent.authorization).toBe("Bearer test-key");
    expect(sent.body.model).toBe("fake-model");
    expect(sent.body.temperature).toBe(0.1);
    expect(sent.body.max_tokens).toBe(256);
    expect(Array.isArray(sent.body.tools)).toBe(true);
    expect(Array.isArray(sent.body.messages)).toBe(true);
  });

  it("parses SSE text, split tool-call deltas and the final usage chunk", async () => {
    const llm = client();
    const events: LLMStreamEvent[] = [];
    const generator = llm.stream(messages, { model: "fake-stream" });
    let next = await generator.next();
    while (!next.done) {
      events.push(next.value);
      next = await generator.next();
    }
    const result = next.value;

    const text = events
      .filter((event): event is Extract<LLMStreamEvent, { type: "text" }> => event.type === "text")
      .map((event) => event.text)
      .join("");
    expect(text).toBe("Hello stream");
    expect(result.text).toBe("Hello stream");
    expect(result.toolCalls).toEqual([{ id: "call_stream", name: "lookup", arguments: { q: "seen" } }]);
    expect(result.usage).toEqual({ inputTokens: 12, outputTokens: 5, cachedTokens: 3 });
    expect(result.model).toBe("fake-stream");
    expect(result.finishReason).toBe("tool_calls");

    const usageEvent = events.find((event) => event.type === "usage");
    expect(usageEvent).toEqual({
      type: "usage",
      usage: { inputTokens: 12, outputTokens: 5, cachedTokens: 3 },
    });
    expect(lastRequest().body.stream).toBe(true);
  });

  it("reports HTTP failures and invalid response bodies as LLMError", async () => {
    const llm = client();
    const httpError = await errorFrom(llm.chat(messages, { model: "fail-http" }));
    expect(httpError.code).toBe("http_error");
    expect(httpError.status).toBe(500);
    expect(httpError.message).toContain("upstream exploded");

    const invalid = await errorFrom(llm.chat(messages, { model: "invalid-json" }));
    expect(invalid.code).toBe("invalid_response");
  });

  it("maps aborts and timeouts to distinct error codes", async () => {
    const llm = client();
    const controller = new AbortController();
    const pending = llm.chat(messages, { model: "slow-model", signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    const aborted = await errorFrom(pending);
    expect(aborted.code).toBe("aborted");

    const impatient = client({ timeoutMs: 30 });
    const timedOut = await errorFrom(impatient.chat(messages, { model: "slow-model" }));
    expect(timedOut.code).toBe("timeout");
  });

  it("embeds through /embeddings and refuses when no embedding model is set", async () => {
    const llm = client({ embeddingModel: "fake-embed" });
    const vectors = await llm.embed(["alpha", "beta"]);
    expect(vectors).toEqual([
      [1, 0, 0],
      [0, 1, 0],
    ]);
    const sent = lastRequest();
    expect(sent.pathname).toBe("/v1/embeddings");
    expect(sent.body.model).toBe("fake-embed");
    expect(sent.body.input).toEqual(["alpha", "beta"]);

    const noEmbeddings = client();
    const unsupported = await errorFrom(noEmbeddings.embed(["alpha"]));
    expect(unsupported.code).toBe("embeddings_unsupported");
    expect(await llm.embed([])).toEqual([]);
  });
});

describe("Anthropic client and factory", () => {
  const anthropicMessages: LLMMessage[] = [
    { role: "system", content: "System one" },
    { role: "system", content: "System two" },
    { role: "user", content: "Question" },
    {
      role: "assistant",
      content: "Calling",
      toolCalls: [{ id: "toolu_1", name: "lookup", arguments: { q: "seen" } }],
    },
    { role: "tool", content: "result text", toolCallId: "toolu_1" },
  ];

  it("maps system text, tools and tool results, then parses tool_use and cache usage", async () => {
    const llm = createAnthropicLLM({
      baseUrl,
      apiKey: "anthropic-key",
      model: "claude-test",
      temperature: 0.2,
      maxOutputTokens: 300,
    });
    const result = await llm.chat(anthropicMessages, {
      tools: [
        {
          name: "lookup",
          description: "Look something up",
          parameters: { type: "object", properties: { q: { type: "string" } } },
        },
      ],
    });
    expect(result.text).toBe("Anthropic says hi");
    expect(result.toolCalls).toEqual([{ id: "toolu_1", name: "lookup", arguments: { q: "seen" } }]);
    expect(result.usage).toEqual({ inputTokens: 30, outputTokens: 9, cachedTokens: 7 });
    expect(result.model).toBe("claude-test");
    expect(result.finishReason).toBe("tool_use");

    const sent = lastRequest();
    expect(sent.pathname).toBe("/v1/messages");
    expect(sent.apiKey).toBe("anthropic-key");
    expect(sent.anthropicVersion).toBe("2023-06-01");
    expect(sent.body.system).toBe("System one\n\nSystem two");
    expect(sent.body.max_tokens).toBe(300);
    expect(sent.body.temperature).toBe(0.2);
    const mapped = sent.body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
    expect(mapped.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
    expect(mapped[1]?.content[0]).toEqual({ type: "text", text: "Calling" });
    expect(mapped[1]?.content[1]).toEqual({
      type: "tool_use",
      id: "toolu_1",
      name: "lookup",
      input: { q: "seen" },
    });
    expect(mapped[2]?.content[0]).toEqual({
      type: "tool_result",
      tool_use_id: "toolu_1",
      content: "result text",
    });
  });

  it("streams the final text in chunks and refuses embeddings", async () => {
    const llm = createAnthropicLLM({ baseUrl, apiKey: "key", model: "claude-test" });
    const events: LLMStreamEvent[] = [];
    const generator = llm.stream(anthropicMessages);
    let next = await generator.next();
    while (!next.done) {
      events.push(next.value);
      next = await generator.next();
    }
    const text = events
      .filter((event): event is Extract<LLMStreamEvent, { type: "text" }> => event.type === "text")
      .map((event) => event.text)
      .join("");
    expect(text).toBe("Anthropic says hi");
    expect(next.value.usage).toEqual({ inputTokens: 30, outputTokens: 9, cachedTokens: 7 });

    const unsupported = await errorFrom(llm.embed(["anything"]));
    expect(unsupported.code).toBe("embeddings_unsupported");
  });

  it("builds every provider through createLLM and reports status", async () => {
    const offConfig = makeConfig({ llm: { provider: "off" } });
    const off = createLLM(offConfig);
    expect(off.configured).toBe(false);
    expect((await errorFrom(off.chat([]))).code).toBe("llm_not_configured");

    const mockConfig = makeConfig();
    const mock = createLLM(mockConfig);
    expect(mock.provider).toBe("mock");
    expect(mock.configured).toBe(true);
    expect(llmStatus(mockConfig)).toEqual({
      provider: "mock",
      configured: true,
      chatModel: "mock-chat",
      backgroundModel: "mock-background",
    });

    const openaiConfig = makeConfig({
      llm: {
        provider: "openai",
        baseUrl,
        apiKey: "factory-key",
        chatModel: "fake-model",
        embeddingModel: "fake-embed",
      },
    });
    const openai = createLLM(openaiConfig);
    expect(openai.provider).toBe("openai");
    expect(openai.configured).toBe(true);
    expect((await openai.chat(messages)).text).toBe("Hello from fake");
    expect(llmStatus(openaiConfig).configured).toBe(true);

    const anthropicConfig = makeConfig({
      llm: {
        provider: "anthropic",
        baseUrl,
        apiKey: "factory-anthropic",
        chatModel: "claude-test",
        embeddingModel: "",
      },
    });
    const anthropic = createLLM(anthropicConfig);
    expect(anthropic.provider).toBe("anthropic");
    expect((await anthropic.chat(anthropicMessages)).text).toBe("Anthropic says hi");
  });
});
