/**
 * Shared helpers for the memory tests.
 *
 * Every test gets its own SEEN_HOME under the system temp directory. Nothing in
 * these tests reads or writes ~/.seen.
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Trust } from "@shared/types";
import { loadConfig, type SeenConfig } from "../src/config";
import { openDb, type DB } from "../src/db";
import { sha256Hex, surfaceFor } from "../src/core/util";
import { closeDbAndRemoveTempHome } from "./temp-cleanup";

export interface TestContext {
  db: DB;
  config: SeenConfig;
  home: string;
  dbFile: string;
}

export function createTestContext(): TestContext {
  const home = mkdtempSync(join(tmpdir(), "seen-memory-test-"));
  process.env.SEEN_HOME = home;
  const config = loadConfig();
  const dbFile = join(home, "seen.db");
  const db = openDb(dbFile);
  return { db, config, home, dbFile };
}

export function destroyTestContext(ctx: TestContext | undefined): void {
  if (!ctx) return;
  if (process.env.SEEN_HOME === ctx.home) delete process.env.SEEN_HOME;
  closeDbAndRemoveTempHome(ctx.db, ctx.home);
}

/** Copy a config with overrides, keeping the rest of the parsed defaults. */
export function tweakConfig(
  config: SeenConfig,
  patch: { capture?: Partial<SeenConfig["capture"]>; redactionEnabled?: boolean },
): SeenConfig {
  return {
    ...config,
    redactionEnabled: patch.redactionEnabled ?? config.redactionEnabled,
    capture: { ...config.capture, ...(patch.capture ?? {}) },
  };
}

export interface FrameSeed {
  id: string;
  app: string;
  content: string;
  capturedAt: number;
  lastSeenAt?: number;
  title?: string;
  url?: string | null;
  domain?: string | null;
  trust?: Trust;
  focusedName?: string | null;
  focusedRole?: string | null;
  focusedPath?: string[] | null;
}

/** Insert a frame row directly. Search/read tests need exact timestamps. */
export function seedFrame(db: DB, seed: FrameSeed): string {
  const domain = seed.domain ?? null;
  db.query(
    `INSERT INTO frames(
       frame_id, content, body, body_v, app, window_title, url, domain,
       captured_at, last_seen_at, duration_s, sighting_count,
       focused_name, focused_role, focused_path, content_hash, surface,
       trust, sensitive, schema_v
     ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, ?, ?, ?, ?, 0, 1)`,
  ).run(
    seed.id,
    seed.content,
    seed.content,
    seed.app,
    seed.title ?? "",
    seed.url ?? null,
    domain,
    seed.capturedAt,
    seed.lastSeenAt ?? seed.capturedAt,
    seed.focusedName ?? null,
    seed.focusedRole ?? null,
    seed.focusedPath ? JSON.stringify(seed.focusedPath) : null,
    sha256Hex(`seed:${seed.id}`),
    surfaceFor(seed.app, domain),
    seed.trust ?? "untrusted",
  );
  return seed.id;
}

export function seedWorkingMemory(
  db: DB,
  frameId: string,
  addedAt: number,
  relevance = 1,
): void {
  db.query("INSERT OR IGNORE INTO working_memory(frame_id, added_at, relevance) VALUES (?, ?, ?)").run(
    frameId,
    addedAt,
    relevance,
  );
}

export function countRows(db: DB, table: string): number {
  if (!/^[a-z_]+$/i.test(table)) throw new Error(`Unsafe table name in test helper: ${table}`);
  const row = db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
  return Number(row.n);
}
