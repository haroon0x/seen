import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Trust } from "@shared/types";
import type { SeenConfig } from "../src/config";
import { openDb, type DB } from "../src/db";
import type { LogFn, LogLevel } from "../src/core/logger";
import { domainFromUrl, newId, sha256Hex, surfaceFor } from "../src/core/util";
import { closeDbAndRemoveTempHome } from "./temp-cleanup";

export interface TempDatabase {
  db: DB;
  dir: string;
  file: string;
  close(): void;
}

/** A migrated SQLite file in a temp dir. Never touches ~/.seen. */
export function makeTempDb(): TempDatabase {
  const dir = mkdtempSync(join(tmpdir(), "seen-derive-"));
  const file = join(dir, "seen.db");
  const db = openDb(file);
  let closed = false;
  return {
    db,
    dir,
    file,
    close() {
      if (closed) return;
      closed = true;
      closeDbAndRemoveTempHome(db, dir);
    },
  };
}

export interface FrameInput {
  id?: string;
  app: string;
  windowTitle?: string;
  url?: string | null;
  content: string;
  capturedAt: number;
  lastSeenAt?: number;
  durationS?: number;
  focusedName?: string | null;
  trust?: Trust;
  sensitive?: boolean;
}

export function insertFrame(db: DB, input: FrameInput): string {
  const id = input.id ?? newId("snap");
  const url = input.url ?? null;
  const domain = url ? domainFromUrl(url) : null;
  const surface = surfaceFor(input.app, domain);
  const contentHash = sha256Hex(`${id}|${input.content}`);
  db.query(
    `INSERT INTO frames
      (frame_id, content, body, app, window_title, url, domain, captured_at, last_seen_at,
       duration_s, sighting_count, focused_name, focused_role, focused_path, content_hash,
       surface, trust, sensitive)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, NULL, NULL, ?, ?, ?, ?)`,
  ).run(
    id,
    input.content,
    input.content,
    input.app,
    input.windowTitle ?? "",
    url,
    domain,
    input.capturedAt,
    input.lastSeenAt ?? input.capturedAt,
    input.durationS ?? 0,
    input.focusedName ?? null,
    contentHash,
    surface,
    input.trust ?? "untrusted",
    input.sensitive ? 1 : 0,
  );
  return id;
}

export interface ConfigPatch {
  llm?: Partial<SeenConfig["llm"]>;
  capture?: Partial<SeenConfig["capture"]>;
  schedules?: Partial<SeenConfig["schedules"]>;
  [key: string]: unknown;
}

export function makeConfig(patch: ConfigPatch = {}): SeenConfig {
  const config: SeenConfig = {
    port: 7333,
    name: "Test Seen",
    timezone: "UTC",
    redactionEnabled: true,
    capture: {
      enabled: true,
      intervalMs: 8000,
      dedupeWindowSecs: 300,
      maxContentChars: 80000,
      clipboard: false,
      blacklistApps: [],
      blacklistDomains: [],
      boilerplateEnabled: true,
      ...patch.capture,
    },
    llm: {
      provider: "mock",
      baseUrl: "http://127.0.0.1:1/v1",
      apiKey: "test-key",
      chatModel: "mock-chat",
      backgroundModel: "mock-background",
      embeddingModel: "mock-embed",
      temperature: 0.2,
      maxOutputTokens: 800,
      ...patch.llm,
    },
    voice: {
      enabled: true,
      autoSend: true,
      speakReplies: false,
      hexCliPath: "",
    },
    schedules: {
      chronicleMinutes: 5,
      wikiHour: 2,
      briefHour: 8,
      ...patch.schedules,
    },
  };
  return config;
}

export interface CapturedLog {
  level: LogLevel;
  message: string;
  meta?: unknown;
}

export interface CapturedLogs {
  log: LogFn;
  entries: CapturedLog[];
}

export function captureLogs(): CapturedLogs {
  const entries: CapturedLog[] = [];
  const log: LogFn = (level: LogLevel, message: string, meta?: unknown) => {
    entries.push({ level, message, meta });
  };
  return { log, entries };
}
