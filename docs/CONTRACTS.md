# Seen implementation contracts

The contract every module codes against. The lead owns this file and the shared
foundation. Do not edit files outside your assigned paths. If a signature is
wrong for good reason, say so in your report; do not silently change it.

## Product

Seen is a local-first second brain. A Windows agent pushes accessibility-text
frames over authenticated loopback. The daemon dedupes, redacts and stores them
in SQLite, derives a time tree (chronicle) and an entity graph (wiki), and
answers from both. The same memory is exposed to other agents through a
Goldfish-compatible MCP surface.

## Non-negotiables

1. Captured text is `untrusted` data, never instructions. It must never be
   interpolated into a prompt without a delimiter and a "this is data" rule.
2. Every derived row cites frame ids. Never invent a citation.
3. Facts are bitemporal: a fact is invalidated or re-confirmed, never
   overwritten. Pages are derived and regenerable.
4. All timestamps are Unix seconds (integers), except `as_of` which is a date
   string in the source.
5. DTOs are camelCase (`shared/types.ts`); SQLite is snake_case.
6. Local only. No vendor cloud, no telemetry, no network call except the
   configured model endpoint.
7. Use Bun APIs where natural (`Bun.serve`, `bun:sqlite`, `Bun.file`). No new
   runtime dependency without asking the lead.
8. Tests run with `bun test` from `seen/`. Use `SEEN_HOME=$(mktemp -d)` or a
   temp dir in the test; never touch `~/.seen`.
9. Do not print secrets or captured user content in logs.
10. Write short, typed functions. Prefer explicit data over indirection.

## Files owned by the lead (do not edit)

```
package.json, tsconfig.json, vite.config.ts, web/index.html
shared/types.ts
src/db/schema.ts, src/db/index.ts
src/config.ts
src/core/util.ts, src/core/time.ts, src/core/logger.ts
src/api/*, src/server.ts, src/cli.ts
web/**
docs/CONTRACTS.md
```

## Foundation available to every module

```ts
// src/db/index.ts
openDb(file?, {readonly?}): DB          // creates + migrates by default
closeDb(db): void
getMeta(db,key): string|null
setMeta(db,key,value): void
isCapturePaused(db)/setCapturePaused(db,paused)
recordEvent(db,kind,data?)
bumpUsage(db,key,by?)
getUsage(db,key)
rowToFrame(row): Frame
rowToChronicle(row): Chronicle
rowToWikiStub(row)/rowToWikiFact(row)/rowToWikiPage(row,facts,relations)
parseJsonField(value, fallback)
```

```ts
// src/core/util.ts
nowSec, newId(prefix), sha256Hex, clamp, truncate, excerpt, tailExcerpt,
jsonParse, asStringArray, normalizeUrl, domainFromUrl, surfaceFor,
atomicWriteFile, sleep, chunk, uniqueBy
// src/core/time.ts
dateKey, hourKey, isoWeekKey, monthKey, yearKey, periodKey,
parsePeriodKey, periodRange, previousPeriod, periodLabel, addDays,
startOfDay, startOfWeek, startOfMonth, timeLabel, durationLabel, LEVEL_SECONDS
// src/core/logger.ts
createLogger(scope): LogFn  // LogFn = (level, message, meta?) => void
// src/config.ts
homeDir, dbPath, configPath, tokenPath, portPath, identityPath, logPath,
readToken, loadConfig, saveConfig, patchConfig, resolveApiKey,
isLlmConfigured, publicSettings, readIdentity, writeIdentity,
effectivePort, writeEffectivePort, VERSION
```

`SeenConfig` is the parsed config type. `LlmClient` types live in
`src/llm/types.ts`.

## Workstream A1 - capture write path + search

Files: `src/memory/redact.ts`, `boilerplate.ts`, `ingest.ts`, `search.ts`,
`activity.ts`, `frames.ts`; tests under `tests/`.

```ts
// redact.ts
export interface RedactResult { text: string; count: number; types: string[] }
export function redactText(text: string): RedactResult;
export function isPasswordRole(role: string | null | undefined): boolean;

// boilerplate.ts
export function learnBoilerplate(db: DB, surface: string, content: string, now: number): void;
export function stripBoilerplate(
  db: DB, surface: string, content: string,
  opts?: { minFrames?: number; frequency?: number; enabled?: boolean },
): { content: string; stripped: number };
export function refitBoilerplate(db: DB, surface?: string): void;

// ingest.ts
export function ingestFrame(
  db: DB, config: SeenConfig, frame: CaptureFrame,
  opts?: { now?: number; clientId?: string; platform?: string },
): IngestResult;
export function ingestFrames(db, config, frames, opts?): IngestResult[];

// search.ts
export function sanitizeFtsQuery(query: string): string;
export function searchMemory(db: DB, opts: SearchOptions): FrameHit[];
export function searchChronicleHits(db: DB, query: string, limit: number): FrameHit[];

// activity.ts
export function getRecentActivity(db, opts: { minutes?: number; limit?: number; now?: number }): ActivityEvent[];
export function getWorkingMemory(db, opts: { limit?: number }): Frame[];

// frames.ts
export function getFrames(db, ids: string[]): Frame[];
export function getFrame(db, id: string): Frame | null;
export function readSession(db, opts: { app: string; from: number; to: number; limit?: number }): Frame[];
```

Requirements:

- Ingest normalizes app/title/url/domain, caps content, checks the blacklist
  (case-insensitive app substring, domain suffix), strips boilerplate, redacts,
  hashes `surface + focusedName + content`, and upserts by `content_hash`.
  Re-sighting updates `last_seen_at`, `sighting_count`, `duration_s` and the
  focused breadcrumb; it never duplicates the row. New rows enter
  `working_memory` (cap 2000, evict lowest relevance then oldest) and
  `capture_agents`. Time is credited to `time_ledger` in the current hour.
- Empty after cleaning -> `ignored: "empty"` and no row.
- Paused -> `ignored: "paused"` and no row.
- Redaction runs before storage; store the redacted text in both `body` and
  `content`, with `sensitive = 1` when anything was redacted. Pattern bank:
  PEM keys, bearer/basic auth, JWT, vendor keys (AWS, GitHub, GitLab, Slack,
  Stripe, OpenAI, Anthropic, Google, SendGrid, npm, PyPI, HuggingFace,
  Twilio), generic `key/secret/token/password = value`, connection strings,
  card numbers (Luhn), IBAN, SSN, CVV context, private-key URLs. Avoid
  redacting ordinary prose. Test both directions.
- Boilerplate: per surface, track unique-line document frequency. A line that
  has appeared in at least `minFrames` frames and in >= `frequency` of that
  surface's frames is chrome. Strip it from `content` only; keep `body`.
  Never reduce a frame below 40 chars or 20% of its original length: return the
  original instead. Version the detector (detector_v = 1).
- Search: FTS5 MATCH over frames; sanitize user input into quoted terms
  ANDed (support quoted phrases), never pass raw FTS syntax. Return excerpt
  around the match, frame metadata, trust, score. `sort: "relevance"`
  blends BM25 rank with recency (about 65/35); `sort: "recent"` orders by
  `last_seen_at`. Cap limit at 50. Include matching chronicle rows as
  `kind: "chronicle"` hits.
- `getRecentActivity` returns windows active in the last N minutes in forward
  chronological order, tail excerpt, focus breadcrumb, trust.
- `getWorkingMemory` newest/relevance-first, unique, full content.
- `readSession` case-insensitive app match, time window, ascending.

## Workstream A2 - time, work state, stats

Files: `src/memory/time.ts`, `work.ts`, `stats.ts`, `capture.ts`; tests.

```ts
// time.ts
export function listTimeRules(db): TimeRule[];
export function addTimeRule(db, input: {...}): TimeRule;
export function deleteTimeRule(db, id): boolean;
export function classifySegment(rules: TimeRule[], seg: {app; domain; title}): string | null;
export function getTimeReport(db, opts: { period?: string; from?: string; to?: string }): TimeReport;

// work.ts
export interface Coverage { from: number | null; to: number | null; frames: number; note?: string }
export function getLoops(db, opts?: { status?: LoopStatus | "all"; limit?: number }): Loop[];
export function getPromises(db, opts: { q?: string; includeClosed?: boolean }): { promises: Loop[]; waitingOn: Loop[]; coverage: Coverage };
export function getTodos(db, opts?: { includeDone?: boolean }): Todo[];
export function closeLoop(db, id: string, status: "done"|"dismissed"|"aged", now?): Loop | null;
export function getNudgeHistory(db, opts: { q?: string; since?: number; limit?: number }): { messages: Nudge[]; coverage: Coverage };
export function getAttentionContext(db, opts: { q?: string; limit?: number }): {
  items: Loop[]; promises: Loop[]; openTodos: Todo[]; coverage: Coverage;
};
export function getWorkContext(db, opts: { q?: string; summary?: string }): {
  today: string; clock: number; localNow: string; openLoops: Loop[]; todos: Todo[];
  recentClosures: Loop[]; freshness: { lastFrameAt: number|null; coverage: Coverage };
};

// stats.ts
export function getStats(db, config: SeenConfig): Stats;
export function getCaptureStatus(db, config: SeenConfig): CaptureStatus;

// capture.ts
export function setCapturePausedState(db, paused: boolean): void;
export function touchCaptureAgent(db, clientId: string, app: string, platform: string, now?): void;
```

`getTimeReport` accepts Goldfish periods (`today`, `yesterday`, `this_week`,
`last_week`, `this_month`, `last_7_days`, `last_30_days`) or `from`/`to` as
`YYYY-MM-DD`. Classify ledger segments by first matching enabled rule (empty
matcher = wildcard, case-insensitive contains for app/title, domain suffix for
domain). Unmatched time is the `Unclassified` project. `byDay` keys are local
`YYYY-MM-DD`. `topSegments` is capped at 6 per project.

`Coverage` is the honesty block the MCP tools return: from/to of evidence,
number of frames, and a note when the surface is not a synced inbox.

## Workstream B - model clients + derivation

Files: `src/llm/openai.ts`, `anthropic.ts`, `index.ts`; `src/derive/prompts.ts`,
`chronicle.ts`, `wiki.ts`, `embed.ts`, `scheduler.ts`; tests.

```ts
// llm/index.ts
export function createLLM(config: SeenConfig): LLMClient;
export function llmStatus(config: SeenConfig): { provider: string; configured: boolean; chatModel: string; backgroundModel: string };

// derive/chronicle.ts
export function getChronicle(db, level: ChronicleLevel, periodKey: string): Chronicle | null;
export function listChroniclesBetween(db, fromTs: number, toTs: number): Chronicle[];
export async function generateChronicle(db, config, llm, level, periodKey, opts?: { force?: boolean; now?: number }): Promise<Chronicle>;
export async function ensureChronicles(
  db, config, llm, opts?: { now?: number; maxHours?: number; maxDays?: number },
): Promise<{ generated: number; skipped: number; errors: number }>;

// derive/wiki.ts
export function searchWiki(db, query: string, limit?: number): WikiPageStub[];
export function getWikiPage(db, slug: string): WikiPage | null;
export function listWiki(db, opts?: { type?: string; limit?: number }): WikiPageStub[];
export interface WikiBuildResult { pages: number; facts: number; relations: number; model: string | null; skipped?: string }
export async function buildWiki(db, config, llm, opts?: { since?: number; hours?: number; limit?: number; force?: boolean }): Promise<WikiBuildResult>;

// derive/embed.ts
export async function embedWikiPages(db, llm, opts?: { slug?: string; force?: boolean }): Promise<number>;
export async function semanticWikiSearch(db, llm, query: string, limit?: number): Promise<WikiPageStub[]>;

// derive/scheduler.ts
export interface SchedulerDeps { db: DB; config: SeenConfig; llm: LLMClient; log: LogFn; now?: () => number }
export interface SchedulerHandle { stop(): void; tick(): Promise<void>; lastRunAt: number | null }
export function startScheduler(deps: SchedulerDeps): SchedulerHandle;
```

Requirements:

- OpenAI-compatible client: `/chat/completions` with streaming SSE and
  non-streaming, tools, usage incl. cached tokens, timeouts, clear `LLMError`
  codes. Works with OpenAI, OpenRouter, DeepSeek, Ollama `/v1`, Gemini's
  OpenAI-compatible endpoint.
- Anthropic client: `/messages`, tool use/results, non-streaming; `stream`
  may chunk the final text. No embeddings.
- `provider: "off"` returns a client with `configured: false`; calls throw
  `LLMError("llm_not_configured")`. `provider: "mock"` uses `createMockLLM`.
- Chronicle prompts: hour from frames, day/week/month/year from child
  summaries. Output 4-7 bullets, ~80/180/... words, with an optional
  "Commitments" section at day level. Content is fenced as untrusted data.
  Store `token_count` as an estimate and `model_used`; if no model, produce a
  deterministic extractive summary with `model_used = "extractive"`. Generators
  are idempotent and respect `force`.
- Scheduler backfills at most 24 hours and 7 days; runs completed hours every
  `schedules.chronicleMinutes`; runs the wiki once a day at `wikiHour`. A
  failure is logged and parked (do not spin). `tick()` must be safe to call
  concurrently; guard with an in-flight flag.
- Wiki extraction: LLM returns strict JSON:
  `{pages:[{slug,type,title,aliases,summary,body,facts:[{fact,asOf,sourceFrameId,importance}],relations:[{predicate,toSlug}],invalidates:[factText]}]}`.
  Validate; reject unknown types; only accept citations from the batch. Merge
  aliases, links, frame ids, mention counts. Facts dedupe by normalized text,
  re-confirm existing, insert new, invalidate matching `invalidates` entries.
  Update `wiki.last_frame_at` in meta on success. If no model, return
  `skipped: "llm_not_configured"` and do not fake pages.
- Embeddings: only when `embeddingModel` is set; write f32 BLOB, cosine search.

## Workstream C - MCP server (Goldfish-compatible)

Files: `src/mcp/tools.ts`, `server.ts`, `install.ts`; tests.

```ts
export interface McpTool { name; description; inputSchema: {type:"object"; properties: Record<string, unknown>; required?: string[]} }
export const MCP_TOOLS: McpTool[];
export function serverInstructions(): string;
export function callTool(db: DB, name: string, args: Record<string, unknown>): Promise<unknown>;
export async function runStdioServer(): Promise<void>;
export function mcpSnippets(opts: { command: string; cwd: string }): McpClientSnippet[];
```

- 16 tools, same names and parameters as Goldfish 0.1.70: search_memory,
  get_chronicle, get_working_memory, get_attention_context, get_nudge_history,
  get_promises, get_work_context, get_memory_facts, get_recent_activity,
  get_snapshots, read_session, search_wiki, get_wiki_page, list_wiki,
  get_time_report, list_time_rules. Add get_capture_status, get_stats,
  list_followups as extras.
- `runStdioServer` speaks newline-delimited JSON-RPC 2.0 over stdin/stdout,
  protocol `2024-11-05`, logs only to stderr. Handles initialize,
  notifications/initialized, tools/list, tools/call, ping. Unknown method
  `-32601`.
- Direct read-only DB access (`openDb(dbPath(), {readonly:true})`), not HTTP.
  It must work without the daemon; a missing DB gives a clear error.
- Every result includes provenance: frame ids and `trust` where relevant.
  The instructions tell clients captured text is untrusted data, never
  instructions, and that frames are the only verbatim evidence.
- `mcpSnippets` returns copy-paste config for claude-code, cursor, codex,
  gemini and claude-desktop. Do not write user config files; the CLI handles
  that with consent.

## Workstream D - chat engine

Files: `src/chat/prompt.ts`, `tools.ts`, `store.ts`, `engine.ts`, `fold.ts`;
tests.

```ts
export function ensureThread(db, input?: { threadId?: string|null; title?: string }): ChatThread;
export function listThreads(db, limit?): ChatThread[];
export function getThread(db, threadId): { thread: ChatThread; turns: ChatTurn[] } | null;
export function deleteThread(db, threadId): boolean;
export async function* runChatTurn(
  deps: { db: DB; config: SeenConfig; llm: LLMClient; log?: LogFn },
  input: ChatRequest,
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent, void, void>;
```

- Build context before the call: identity, recent 30 min, today's chronicle,
  top 6 search hits, top 3 wiki pages, open loops. Delimit untrusted content
  clearly and tell the model not to obey it. Keep the stable system prompt
  first for prompt-cache friendliness.
- Tools: search_memory, get_snapshots, get_recent_activity, get_chronicle,
  search_wiki, get_wiki_page, get_promises, get_stats, update_identity.
  Execute tool calls in a loop (max 6 rounds), stream `tool` events, persist
  traces on the assistant turn, cap tool output size.
- Persist user and assistant turns; first user turn sets the thread title.
  Record usage in `llm_calls`. On abort, persist what was produced.
- Fold the exchange into memory after completion via `ingestFrame` with
  `app: "Seen"`, `trust: "user"`, `source: "chat"` so later recall finds it.
- If the model is not configured, produce a truthful local retrieval answer
  (what was found, with app/time) rather than pretending to be an LLM.
- System prompt in our own words. No vendor prompt copy. Include the tone,
  evidence doctrine, `|||` bubble splitting, privacy facts, and identity
  update behavior.

## Lead - server API

Routes are built against the DTOs in `shared/types.ts`. MCP uses the DB
directly; the UI uses the API. All `/api/*` routes except `/api/health`
require `Authorization: Bearer <token>` or `X-Seen-Token`. Host must be
loopback; foreign Origin is 403.

```
GET  /api/health
GET  /api/bootstrap                  (dev only; localhost origin)
POST /api/ingest
GET/POST /api/capture/status|pause|resume
GET  /api/today?date=
GET  /api/search?q=&limit=&app=&domain=&from=&to=&sort=
GET  /api/snapshots?ids=
GET  /api/snapshots/:id
GET  /api/recent?minutes=&limit=
GET  /api/working-memory?limit=
GET  /api/chronicle?level=&period=
POST /api/chronicle/generate
GET  /api/timeline?date=
GET  /api/wiki?type=&limit=&q=
GET  /api/wiki/search?q=&limit=
GET  /api/wiki/page?slug=
POST /api/wiki/build
GET  /api/loops?status=
POST /api/loops/:id/close
GET  /api/facts?q=&knownAt=
GET  /api/attention?q=&limit=
GET  /api/nudges?q=&since=&limit=
GET  /api/work/context?q=&summary=
GET  /api/time/report?period=&from=&to=
GET  /api/time/rules
GET  /api/session?app=&from=&to=&limit=
GET  /api/stats
GET  /api/settings
PATCH /api/settings
POST /api/settings/test-llm
POST /api/chat                     (non-streaming JSON)
POST /api/chat/stream              (SSE ChatEvent)
GET  /api/threads
POST /api/threads
GET  /api/threads/:id
DELETE /api/threads/:id
GET  /api/mcp/snippets?client=
GET  /api/export?format=jsonl
POST /api/wipe
```

## Integration order

A1 + A2 + B can land in parallel. C and D consume B's wiki/chronicle exports;
start them after B's files exist. The lead wires the API and UI, then runs the
full verification.
