import { z } from "zod";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import type { LlmSettingsPublic, PublicSettings, SettingsPatch } from "@shared/types";
import { atomicWriteFile } from "./core/util";

export const VERSION = "0.1.1";
export const DEFAULT_PORT = 7333;

const LlmSchema = z.object({
  provider: z.enum(["off", "openai", "anthropic", "opencode-go", "mock"]).default("off"),
  baseUrl: z.string().default("https://api.openai.com/v1"),
  apiKey: z.string().default(""),
  chatModel: z.string().default("gpt-4.1"),
  backgroundModel: z.string().default("gpt-4.1-mini"),
  embeddingModel: z.string().default(""),
  temperature: z.number().min(0).max(2).default(0.4),
  maxOutputTokens: z.number().int().min(64).max(32000).default(1400),
});

const CaptureSchema = z.object({
  enabled: z.boolean().default(true),
  intervalMs: z.number().int().min(2000).max(120000).default(8000),
  dedupeWindowSecs: z.number().int().min(30).max(86400).default(300),
  maxContentChars: z.number().int().min(1000).max(400000).default(80000),
  clipboard: z.boolean().default(false),
  blacklistApps: z.array(z.string()).default(["Seen", "Koi", "Goldfish"]),
  blacklistDomains: z.array(z.string()).default([]),
  boilerplateEnabled: z.boolean().default(true),
});

const SchedulesSchema = z.object({
  chronicleMinutes: z.number().int().min(1).max(240).default(5),
  wikiHour: z.number().int().min(0).max(23).default(2),
  briefHour: z.number().int().min(0).max(23).default(8),
});

const VoiceSchema = z.object({
  enabled: z.boolean().default(true),
  autoSend: z.boolean().default(true),
  speakReplies: z.boolean().default(false),
  hexCliPath: z.string().default(""),
});

const ConfigSchema = z.object({
  port: z.number().int().min(1024).max(65535).default(DEFAULT_PORT),
  name: z.string().default(""),
  timezone: z.string().default(""),
  capture: CaptureSchema.default({}),
  redactionEnabled: z.boolean().default(true),
  llm: LlmSchema.default({}),
  schedules: SchedulesSchema.default({}),
  voice: VoiceSchema.default({}),
});

export type SeenConfig = z.infer<typeof ConfigSchema>;
const DEFAULTS: SeenConfig = ConfigSchema.parse({});

export function homeDir(): string {
  return resolve(process.env.SEEN_HOME || process.env.KOI_HOME || join(homedir(), ".seen"));
}

export function dbPath(): string {
  return join(homeDir(), "seen.db");
}

export function configPath(): string {
  return join(homeDir(), "config.json");
}

export function tokenPath(): string {
  return join(homeDir(), "api-token");
}

export function portPath(): string {
  return join(homeDir(), "effective-port");
}

export function identityPath(): string {
  return join(homeDir(), "identity.md");
}

export function logPath(): string {
  return join(homeDir(), "seen.log");
}

function deepMerge<T extends Record<string, unknown>>(base: T, patch: Record<string, unknown>): T {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const prev = out[key];
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      prev &&
      typeof prev === "object" &&
      !Array.isArray(prev)
    ) {
      out[key] = deepMerge(prev as Record<string, unknown>, value as Record<string, unknown>);
    } else {
      out[key] = value;
    }
  }
  return out as T;
}

export function ensureHome(): void {
  const dir = homeDir();
  if (!existsSync(dir)) {
    // 0700: the database is the user's whole screen history.
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  if (!existsSync(tokenPath())) {
    atomicWriteFile(tokenPath(), randomBytes(32).toString("hex"));
  }
  if (!existsSync(configPath())) {
    atomicWriteFile(configPath(), `${JSON.stringify(DEFAULTS, null, 2)}\n`);
  }
}

export function readToken(): string {
  ensureHome();
  return readFileSync(tokenPath(), "utf8").trim();
}

export function loadConfig(): SeenConfig {
  ensureHome();
  const raw = JSON.parse(readFileSync(configPath(), "utf8")) as Record<string, unknown>;
  const merged = deepMerge(DEFAULTS as unknown as Record<string, unknown>, raw);
  const parsed = ConfigSchema.safeParse(merged);
  if (!parsed.success) {
    throw new Error(`Invalid config at ${configPath()}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  }
  return parsed.data;
}

export function saveConfig(config: SeenConfig): void {
  ensureHome();
  const parsed = ConfigSchema.parse(config);
  atomicWriteFile(configPath(), `${JSON.stringify(parsed, null, 2)}\n`);
}

export function patchConfig(patch: SettingsPatch): SeenConfig {
  const current = loadConfig();
  const next = deepMerge(
    current as unknown as Record<string, unknown>,
    patch as unknown as Record<string, unknown>,
  );
  const parsed = ConfigSchema.parse(next);
  saveConfig(parsed);
  return parsed;
}

export function resolveApiKey(config: SeenConfig): string {
  const providerEnv =
    config.llm.provider === "opencode-go"
      ? process.env.OPENCODE_GO_API_KEY?.trim() || process.env.OPENCODE_API_KEY?.trim()
      : config.llm.provider === "anthropic"
        ? process.env.ANTHROPIC_API_KEY?.trim()
        : config.llm.provider === "openai"
          ? process.env.OPENAI_API_KEY?.trim()
          : undefined;
  // A saved key is deliberate; the generic override is for tests and CI.
  return process.env.SEEN_LLM_API_KEY?.trim() || process.env.KOI_LLM_API_KEY?.trim() || providerEnv || config.llm.apiKey.trim() || "";
}

export function isLlmConfigured(config: SeenConfig): boolean {
  if (config.llm.provider === "mock") return true;
  if (config.llm.provider === "off") return false;
  return Boolean(config.llm.baseUrl && config.llm.chatModel && config.llm.backgroundModel && resolveApiKey(config));
}

export function llmPublic(config: SeenConfig): LlmSettingsPublic {
  const key = resolveApiKey(config);
  const preview = key ? `${key.slice(0, 4)}…${key.slice(-4)}` : "";
  return {
    provider: config.llm.provider,
    baseUrl: config.llm.baseUrl,
    chatModel: config.llm.chatModel,
    backgroundModel: config.llm.backgroundModel,
    embeddingModel: config.llm.embeddingModel,
    apiKeySet: Boolean(key),
    apiKeyPreview: preview,
    temperature: config.llm.temperature,
    maxOutputTokens: config.llm.maxOutputTokens,
    configured: isLlmConfigured(config),
  };
}

export function publicSettings(config: SeenConfig): PublicSettings {
  return {
    port: config.port,
    name: config.name,
    timezone: config.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "",
    capture: {
      enabled: config.capture.enabled,
      intervalMs: config.capture.intervalMs,
      dedupeWindowSecs: config.capture.dedupeWindowSecs,
      maxContentChars: config.capture.maxContentChars,
      clipboard: config.capture.clipboard,
      blacklistApps: config.capture.blacklistApps,
      blacklistDomains: config.capture.blacklistDomains,
      boilerplateEnabled: config.capture.boilerplateEnabled,
    },
    redactionEnabled: config.redactionEnabled,
    llm: llmPublic(config),
    schedules: config.schedules,
    voice: {
      enabled: config.voice.enabled,
      autoSend: config.voice.autoSend,
      speakReplies: config.voice.speakReplies,
      hexCliPath: config.voice.hexCliPath,
    },
    timezoneConfigured: Boolean(config.timezone),
    version: VERSION,
  };
}

export function readIdentity(): string {
  try {
    return readFileSync(identityPath(), "utf8").trim();
  } catch {
    return "";
  }
}

export function writeIdentity(text: string): void {
  atomicWriteFile(identityPath(), `${text.trim()}\n`, 0o600);
}

export function effectivePort(): number | null {
  try {
    const n = Number(readFileSync(portPath(), "utf8").trim());
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

export function writeEffectivePort(port: number): void {
  atomicWriteFile(portPath(), `${port}\n`, 0o600);
}

export function configPermissionsWarning(): string | null {
  try {
    const mode = statSync(configPath()).mode & 0o777;
    if (mode & 0o077) return `config.json is readable by other users (mode ${mode.toString(8)}); chmod 600 is recommended`;
  } catch {
    // ignore
  }
  return null;
}
