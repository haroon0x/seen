import type { WikiPageStub } from "@shared/types";
import type { LLMClient } from "../llm/types";
import { LLMError } from "../llm/types";
import { rowToWikiPage, rowToWikiStub, type DB } from "../db";
import { chunk, nowSec, sha256Hex } from "../core/util";

type EmbeddingAwareLLM = LLMClient & { readonly embeddingModel?: string };

function declaredEmbeddingModel(llm: LLMClient): string | null {
  const raw = (llm as EmbeddingAwareLLM).embeddingModel;
  if (typeof raw !== "string") return null;
  const clean = raw.trim();
  return clean || "";
}

function modelName(llm: LLMClient): string {
  const declared = declaredEmbeddingModel(llm);
  if (declared) return declared;
  return llm.provider || "default";
}

function embeddingInput(page: { title: string; aliases: string[]; summary: string; body: string }): string {
  return [
    page.title,
    page.aliases.join(", "),
    page.summary,
    page.body.slice(0, 600),
  ]
    .map((part) => part.trim())
    .filter((part) => Boolean(part))
    .join("\n");
}

function vectorToBlob(vector: number[]): Uint8Array {
  const safe = new Float32Array(vector.length);
  for (let index = 0; index < vector.length; index++) {
    const value = vector[index] ?? 0;
    safe[index] = Number.isFinite(value) ? value : 0;
  }
  return new Uint8Array(safe.buffer);
}

function blobToVector(value: unknown, dim: number): Float32Array | null {
  if (!(value instanceof Uint8Array)) return null;
  if (dim <= 0 || value.byteLength !== dim * 4) return null;
  const vector = new Float32Array(dim);
  const view = new DataView(value.buffer, value.byteOffset, value.byteLength);
  for (let index = 0; index < dim; index++) {
    const component = view.getFloat32(index * 4, true);
    if (!Number.isFinite(component)) return null;
    vector[index] = component;
  }
  return vector;
}

function cosine(a: Float32Array, b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index++) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    dot += left * right;
    normA += left * left;
    normB += right * right;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function isUnsupportedEmbeddings(error: unknown): boolean {
  return (
    error instanceof LLMError &&
    (error.code === "embeddings_unsupported" || error.code === "llm_not_configured")
  );
}

/**
 * Embed every page whose input changed. Returns the number of vectors written.
 * A provider with no embedding support is a no-op, not an error.
 */
export async function embedWikiPages(
  db: DB,
  llm: LLMClient,
  opts: { slug?: string; force?: boolean } = {},
): Promise<number> {
  if (declaredEmbeddingModel(llm) === "") return 0;
  const model = modelName(llm);
  const rows = opts.slug
    ? (db.query("SELECT * FROM wiki_pages WHERE slug = ?").all(opts.slug) as Record<string, unknown>[])
    : (db.query("SELECT * FROM wiki_pages ORDER BY updated_at DESC").all() as Record<string, unknown>[]);
  if (rows.length === 0) return 0;

  const pending: Array<{ slug: string; input: string; sourceRev: string }> = [];
  for (const row of rows) {
    const page = rowToWikiPage(row);
    const input = embeddingInput(page);
    if (!input) continue;
    const sourceRev = sha256Hex(input);
    if (!opts.force) {
      const previous = db
        .query("SELECT source_rev FROM wiki_embeddings WHERE slug = ? AND model = ?")
        .get(page.slug, model) as { source_rev: string } | null;
      if (previous?.source_rev === sourceRev) continue;
    }
    pending.push({ slug: page.slug, input, sourceRev });
  }
  if (pending.length === 0) return 0;

  const now = nowSec();
  let written = 0;
  for (const batch of chunk(pending, 32)) {
    let vectors: number[][];
    try {
      vectors = await llm.embed(batch.map((item) => item.input));
    } catch (error) {
      if (isUnsupportedEmbeddings(error)) return written;
      throw error;
    }
    if (!Array.isArray(vectors) || vectors.length !== batch.length) {
      throw new LLMError("invalid_response", "The embedding endpoint returned the wrong number of vectors");
    }
    const dimension = vectors[0]?.length ?? 0;
    for (const vector of vectors) {
      if (!Array.isArray(vector) || vector.length !== dimension || dimension === 0) {
        throw new LLMError("invalid_response", "The embedding endpoint returned inconsistent vector dimensions");
      }
      for (const component of vector) {
        if (typeof component !== "number" || !Number.isFinite(component)) {
          throw new LLMError("invalid_response", "The embedding endpoint returned a non-finite component");
        }
      }
    }
    for (let index = 0; index < batch.length; index++) {
      const item = batch[index];
      const vector = vectors[index];
      if (!item || !vector || vector.length === 0) continue;
      db.query(
        `INSERT INTO wiki_embeddings(slug, model, source_rev, dim, vec, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(slug, model) DO UPDATE SET
           source_rev = excluded.source_rev,
           dim = excluded.dim,
           vec = excluded.vec,
           created_at = excluded.created_at`,
      ).run(item.slug, model, item.sourceRev, vector.length, vectorToBlob(vector), now);
      written += 1;
    }
  }
  return written;
}

/** Cosine search over the vectors for the active embedding model. */
export async function semanticWikiSearch(
  db: DB,
  llm: LLMClient,
  query: string,
  limit = 10,
): Promise<WikiPageStub[]> {
  if (declaredEmbeddingModel(llm) === "") return [];
  const text = query.trim();
  if (!text) return [];
  const model = modelName(llm);
  const rows = db
    .query("SELECT slug, dim, vec FROM wiki_embeddings WHERE model = ?")
    .all(model) as Array<{ slug: string; dim: number; vec: unknown }>;
  if (rows.length === 0) return [];

  let queryVector: number[];
  try {
    const embedded = await llm.embed([text]);
    const first = embedded[0];
    if (!first || first.length === 0) return [];
    queryVector = first;
  } catch (error) {
    if (isUnsupportedEmbeddings(error)) return [];
    throw error;
  }

  const scored: Array<{ slug: string; score: number }> = [];
  for (const row of rows) {
    const dim = Number(row.dim);
    if (queryVector.length !== dim) continue;
    const vector = blobToVector(row.vec, dim);
    if (!vector) continue;
    scored.push({ slug: row.slug, score: cosine(vector, queryVector) });
  }
  scored.sort((a, b) => b.score - a.score);

  const count = Math.max(1, Math.min(50, Math.floor(limit)));
  const stubs: WikiPageStub[] = [];
  for (const candidate of scored.slice(0, count * 2)) {
    const row = db.query("SELECT * FROM wiki_pages WHERE slug = ?").get(candidate.slug) as
      | Record<string, unknown>
      | null;
    if (!row) continue;
    stubs.push(rowToWikiStub(row));
    if (stubs.length >= count) break;
  }
  return stubs;
}
