import type { ChatUsage } from "@shared/types";
import type { DB } from "../db";
import { nowSec } from "../core/util";

/** Record a background model call next to interactive chat usage. */
export function recordLlmUsage(
  db: DB,
  input: {
    kind: string;
    model: string;
    usage?: ChatUsage;
    latencyMs: number;
    ok: boolean;
    error?: string | null;
  },
): void {
  try {
    db.query(
      `INSERT INTO llm_calls(kind, model, input_tokens, output_tokens, cached_tokens, latency_ms, ok, error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      input.kind,
      input.model,
      input.usage?.inputTokens ?? 0,
      input.usage?.outputTokens ?? 0,
      input.usage?.cachedTokens ?? 0,
      Math.max(0, Math.round(input.latencyMs)),
      input.ok ? 1 : 0,
      input.error ? input.error.slice(0, 300) : null,
      nowSec(),
    );
  } catch {
    // Usage bookkeeping must never fail derivation.
  }
}
