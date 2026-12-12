import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, resolveApiKey, saveConfig } from "../src/config";

const home = mkdtempSync(join(tmpdir(), "seen-config-model-"));
const previousHome = process.env.SEEN_HOME;
const previousSeenKey = process.env.SEEN_LLM_API_KEY;
const previousKoiKey = process.env.KOI_LLM_API_KEY;
const previousOpenaiKey = process.env.OPENAI_API_KEY;
const previousAnthropicKey = process.env.ANTHROPIC_API_KEY;
const previousOpencodeKey = process.env.OPENCODE_GO_API_KEY;
const previousOpencodeAltKey = process.env.OPENCODE_API_KEY;
process.env.SEEN_HOME = home;

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

beforeEach(() => {
  delete process.env.SEEN_LLM_API_KEY;
  delete process.env.KOI_LLM_API_KEY;
  delete process.env.OPENAI_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.OPENCODE_GO_API_KEY;
  delete process.env.OPENCODE_API_KEY;
});

afterAll(() => {
  restoreEnv("SEEN_HOME", previousHome);
  restoreEnv("SEEN_LLM_API_KEY", previousSeenKey);
  restoreEnv("KOI_LLM_API_KEY", previousKoiKey);
  restoreEnv("OPENAI_API_KEY", previousOpenaiKey);
  restoreEnv("ANTHROPIC_API_KEY", previousAnthropicKey);
  restoreEnv("OPENCODE_GO_API_KEY", previousOpencodeKey);
  restoreEnv("OPENCODE_API_KEY", previousOpencodeAltKey);
  rmSync(home, { recursive: true, force: true });
});

describe("LLM provider models", () => {
  test("saves two different arbitrary model names, one per tier", () => {
    const base = loadConfig();
    saveConfig({
      ...base,
      llm: {
        ...base.llm,
        provider: "openai",
        chatModel: "some-chat-model-x1",
        backgroundModel: "some-other-background-model-y2",
      },
    });
    const saved = JSON.parse(readFileSync(join(home, "config.json"), "utf8"));
    expect(saved.llm.chatModel).toBe("some-chat-model-x1");
    expect(saved.llm.backgroundModel).toBe("some-other-background-model-y2");
    expect(loadConfig().llm.chatModel).toBe("some-chat-model-x1");
    expect(loadConfig().llm.backgroundModel).toBe("some-other-background-model-y2");
  });

  test("off and mock work without a key", () => {
    const base = loadConfig();
    saveConfig({ ...base, llm: { ...base.llm, provider: "off", apiKey: "", chatModel: "anything", backgroundModel: "whatever" } });
    expect(loadConfig().llm.provider).toBe("off");
    saveConfig({ ...base, llm: { ...base.llm, provider: "mock", apiKey: "", chatModel: "anything", backgroundModel: "whatever" } });
    expect(loadConfig().llm.provider).toBe("mock");
  });

  test("unknown provider is still rejected by the enum", () => {
    const base = loadConfig();
    expect(() =>
      saveConfig({ ...base, llm: { ...base.llm, provider: "bogus" as never } }),
    ).toThrow();
  });

  test("saved key resolution is unchanged", () => {
    const base = loadConfig();
    const withSaved = {
      ...base,
      llm: { ...base.llm, provider: "openai" as const, apiKey: "saved-key-1234" },
    };
    expect(resolveApiKey(withSaved)).toBe("saved-key-1234");
    process.env.SEEN_LLM_API_KEY = "env-key-9999";
    expect(resolveApiKey(withSaved)).toBe("env-key-9999");
    delete process.env.SEEN_LLM_API_KEY;
    process.env.KOI_LLM_API_KEY = "legacy-env-key-8888";
    expect(resolveApiKey(withSaved)).toBe("legacy-env-key-8888");
  });
});
