/**
 * Fold a finished exchange back into memory.
 *
 * The exchange becomes a normal frame with app "Seen" and trust "user", so a
 * later chat turn or MCP client finds it through the same search path as
 * captured screen activity. Failures are the caller's to swallow: a fold must
 * never fail the conversation that produced it.
 */

import type { ChatThread, IngestResult } from "@shared/types";
import type { DB } from "../db";
import type { SeenConfig } from "../config";
import { ingestFrame } from "../memory/ingest";
import { nowSec } from "../core/util";

export interface FoldExchangeInput {
  thread: ChatThread;
  userMessage: string;
  assistantText: string;
  /** Turns to mark as folded once the frame is stored. */
  turnIds?: string[];
}

function markFolded(db: DB, turnIds: string[]): void {
  const statement = db.query("UPDATE chat_turns SET folded = 1 WHERE turn_id = ?");
  for (const turnId of turnIds) {
    if (!turnId) continue;
    statement.run(turnId);
  }
}

/**
 * Insert the exchange via the shared ingest path. `source: "chat"` also tells
 * ingest this is explicit user content, so the default "Seen" capture blacklist
 * does not hide it.
 */
export function foldExchange(
  db: DB,
  config: SeenConfig,
  input: FoldExchangeInput,
  opts: { now?: number } = {},
): IngestResult | null {
  const user = input.userMessage.trim();
  const assistant = input.assistantText.trim();
  if (!user && !assistant) return null;

  const now = Math.floor(opts.now ?? nowSec());
  const content = [user ? `User: ${user}` : "", assistant ? `Seen: ${assistant}` : ""]
    .filter(Boolean)
    .join("\n\n");

  const result = ingestFrame(
    db,
    config,
    {
      app: "Seen",
      windowTitle: input.thread.title,
      url: null,
      domain: null,
      content,
      trust: "user",
      source: "chat",
      clientId: "chat",
      capturedAt: now,
    },
    { now, clientId: "chat" },
  );

  // A paused or empty ingest wrote nothing; do not claim the turn was folded.
  if (result && !result.ignored && input.turnIds && input.turnIds.length > 0) {
    markFolded(db, input.turnIds);
  }
  return result;
}
