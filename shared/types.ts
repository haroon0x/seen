/**
 * Shared DTOs between the Seen daemon, CLI, MCP bridge and web UI.
 *
 * Convention: TypeScript/JSON is camelCase, SQLite is snake_case. Every derived
 * row can be walked back to the frames it cites. Captured text is untrusted
 * data, never instructions.
 */

export type Trust = "untrusted" | "user" | "assistant";
export type ChronicleLevel = "hour" | "day" | "week" | "month" | "year";
export type WikiType = "person" | "project" | "topic" | "tool" | "org";
export type SearchSort = "relevance" | "recent";
export type LoopStatus = "open" | "done" | "dismissed" | "aged";

export interface FocusedElement {
  name?: string | null;
  role?: string | null;
  /** Ancestor names, outermost first. A JSON string is also accepted on ingest. */
  path?: string[] | string | null;
}

export interface CaptureElement {
  index: number;
  role: string;
  name?: string;
  value?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  depth?: number;
  focused?: boolean;
  offscreen?: boolean;
}

export interface CaptureFrame {
  app: string;
  windowTitle?: string;
  url?: string | null;
  domain?: string | null;
  content: string;
  /** Raw text before boilerplate stripping/redaction, if the agent has it. */
  body?: string;
  /** Unix seconds. Defaults to now. */
  capturedAt?: number;
  focused?: FocusedElement | null;
  /** UIA control geometry captured with the frame. Optional for old agents. */
  elements?: CaptureElement[];
  clipboard?: string | null;
  source?: string;
  clientId?: string;
  trust?: Trust;
}

export interface Frame {
  frameId: string;
  content: string;
  body: string;
  app: string;
  windowTitle: string;
  url: string | null;
  domain: string | null;
  capturedAt: number;
  lastSeenAt: number;
  durationS: number;
  sightingCount: number;
  focusedName: string | null;
  focusedRole: string | null;
  focusedPath: string[] | null;
  surface: string;
  trust: Trust;
  sensitive: boolean;
}

export interface FrameElement extends CaptureElement {
  frameId: string;
}

export type AnnotationKind = "box" | "arrow" | "note";
export type AnnotationColor = "accent" | "gold" | "sage";

export interface FrameAnnotation {
  annotationId: string;
  frameId: string;
  kind: AnnotationKind;
  /** Normalized 0..1 coordinates relative to the element bounding box. */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  text: string | null;
  color: AnnotationColor;
  createdAt: number;
}

export interface AnnotateInput {
  kind: AnnotationKind;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  text?: string | null;
  color?: AnnotationColor;
}

export interface FrameDetail {
  frame: Frame;
  elements: FrameElement[];
  annotations: FrameAnnotation[];
  before: Frame[];
  after: Frame[];
}

export interface FrameHit {
  frameId: string;
  kind: "frame" | "chronicle";
  app: string;
  windowTitle: string;
  url: string | null;
  domain: string | null;
  capturedAt: number;
  lastSeenAt: number;
  excerpt: string;
  score: number;
  trust: Trust;
  focusedName: string | null;
}

export interface ActivityEvent {
  eventId: string;
  frameId: string;
  app: string;
  windowTitle: string;
  url: string | null;
  domain: string | null;
  startedAt: number;
  lastSeenAt: number;
  durationS: number;
  contentExcerpt: string;
  focusedName: string | null;
  focusedRole: string | null;
  focusedPath: string[] | null;
  trust: Trust;
}

export interface IngestResult {
  frameId: string;
  inserted: boolean;
  updated: boolean;
  sightingCount: number;
  durationS: number;
  redactions: number;
  ignored?: "paused" | "blacklisted" | "secure_input" | "empty";
}

export interface CaptureStatus {
  enabled: boolean;
  paused: boolean;
  intervalMs: number;
  lastFrameAt: number | null;
  agentSeenAt: number | null;
  framesToday: number;
  framesCapturedToday: number;
  blacklistApps: string[];
  blacklistDomains: string[];
  redactionEnabled: boolean;
}

export interface Chronicle {
  chronicleId: string;
  level: ChronicleLevel;
  periodKey: string;
  summaryText: string;
  childIds: string[];
  frameIds: string[];
  frameCount: number;
  tokenCount: number;
  generatedAt: number;
  modelUsed: string | null;
  isDirty: boolean;
}

export interface WikiPageStub {
  slug: string;
  type: WikiType;
  title: string;
  summary: string;
  aliases: string[];
  mentionCount: number;
  lastSeen: number;
}

export interface WikiFact {
  factId: number;
  slug: string;
  fact: string;
  asOf: string | null;
  sourceFrameId: string | null;
  createdAt: number;
  lastConfirmedAt: number;
  invalidAt: number | null;
  importance: number;
}

export interface WikiRelation {
  relationId: number;
  fromSlug: string;
  predicate: string;
  toSlug: string;
  validFrom: number | null;
  validTo: number | null;
  sourceFrameId: string | null;
}

export interface WikiPage extends WikiPageStub {
  body: string;
  links: string[];
  frameIds: string[];
  facts: WikiFact[];
  relations: WikiRelation[];
  updatedAt: number;
  modelUsed: string | null;
}

export interface MemoryFact extends WikiFact {
  pageTitle: string;
  pageType: WikiType;
}

export interface Loop {
  loopId: string;
  title: string;
  detail: string;
  status: LoopStatus;
  dueAt: number | null;
  sourceFrameId: string | null;
  evidenceIds: string[];
  confidence: number;
  createdAt: number;
  updatedAt: number;
  closedAt: number | null;
}

export interface Todo {
  todoId: string;
  title: string;
  status: "open" | "done";
  sourceFrameId: string | null;
  createdAt: number;
  completedAt: number | null;
}

export interface TimeRule {
  ruleId: string;
  name: string;
  matchApp: string | null;
  matchDomain: string | null;
  matchTitle: string | null;
  project: string;
  source: "user" | "llm";
  enabled: boolean;
  createdAt: number;
}

export interface TimeSegment {
  app: string;
  domain: string | null;
  title: string;
  seconds: number;
}

export interface TimeProject {
  project: string;
  seconds: number;
  byDay: Record<string, number>;
  topSegments: TimeSegment[];
}

export interface TimeReport {
  from: string;
  fromTs: number;
  to: string;
  toTs: number;
  projects: TimeProject[];
  projectSeconds: number;
  unclassifiedSeconds: number;
  rulesCount: number;
  accountingBasis: "foreground-window-time";
}

export interface Nudge {
  nudgeId: string;
  kind: string;
  text: string;
  createdAt: number;
  seenAt: number | null;
  dismissedAt: number | null;
  sourceFrameIds: string[];
}

export interface ChatThread {
  threadId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}

export interface ChatTurn {
  turnId: string;
  threadId: string;
  role: "user" | "assistant" | "system";
  content: string;
  model: string | null;
  createdAt: number;
  toolCalls?: ChatToolTrace[];
}

export interface ChatToolTrace {
  name: string;
  args: Record<string, unknown>;
  ok: boolean;
  ms: number;
  preview?: string;
}

export interface ChatUsage {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
}

export type ChatEvent =
  | { type: "start"; threadId: string; turnId: string; model: string }
  | { type: "delta"; text: string }
  | { type: "tool"; name: string; args: Record<string, unknown>; status: "start" | "done" | "error"; preview?: string; ms?: number }
  | { type: "usage"; usage: ChatUsage }
  | { type: "done"; message: ChatTurn; thread: ChatThread }
  | { type: "error"; message: string };

export interface ChatRequest {
  message: string;
  threadId?: string | null;
  /** Additional context the UI wants the model to see, e.g. a selected frame. */
  focusFrameIds?: string[];
}

export interface SearchResponse {
  query: string;
  hits: FrameHit[];
  wiki: WikiPageStub[];
  chronicles: Chronicle[];
  tookMs: number;
}

export interface TimelineHour {
  hour: string;
  label: string;
  frameCount: number;
  seconds: number;
  apps: string[];
  topTitle: string | null;
  chronicle: Chronicle | null;
}

export interface TodayData {
  date: string;
  now: number;
  name: string;
  capture: CaptureStatus;
  stats: Stats;
  focus: {
    seconds: number;
    topApp: string | null;
    topDomain: string | null;
    topProject: string | null;
    switches: number;
  };
  current: Frame | null;
  recent: ActivityEvent[];
  timeline: TimelineHour[];
  dayChronicle: Chronicle | null;
  loops: Loop[];
  todos: Todo[];
  wikiHighlights: WikiPageStub[];
}

export interface Stats {
  frames: number;
  framesToday: number;
  chronicles: number;
  wikiPages: number;
  wikiFacts: number;
  openLoops: number;
  todosOpen: number;
  chatTurns: number;
  trackedSecondsToday: number;
  topApps: Array<{ app: string; seconds: number }>;
  topDomains: Array<{ domain: string; seconds: number }>;
  topProjects: Array<{ project: string; seconds: number }>;
  usage: { inputTokens: number; outputTokens: number; cachedTokens: number; calls: number };
  lastFrameAt: number | null;
}

export interface LlmSettingsPublic {
  provider: "off" | "openai" | "anthropic" | "opencode-go" | "mock";
  baseUrl: string;
  chatModel: string;
  backgroundModel: string;
  embeddingModel: string;
  apiKeySet: boolean;
  apiKeyPreview: string;
  temperature: number;
  maxOutputTokens: number;
  configured: boolean;
}

export interface VoiceSettings {
  enabled: boolean;
  autoSend: boolean;
  speakReplies: boolean;
  hexCliPath: string;
}

export interface VoiceModel {
  id: string;
  name: string;
  language: string;
  installed: boolean;
}

export interface VoiceStatus {
  available: boolean;
  engine: "hex";
  appVersion: string | null;
  model: VoiceModel | null;
  cliPath: string | null;
  error: string | null;
}

export interface TranscriptionResponse {
  text: string;
  engine: "hex";
  model: string | null;
  ms: number;
}

export interface PublicSettings {
  port: number;
  name: string;
  capture: {
    enabled: boolean;
    intervalMs: number;
    dedupeWindowSecs: number;
    maxContentChars: number;
    clipboard: boolean;
    blacklistApps: string[];
    blacklistDomains: string[];
    boilerplateEnabled: boolean;
  };
  redactionEnabled: boolean;
  llm: LlmSettingsPublic;
  schedules: { chronicleMinutes: number; wikiHour: number; briefHour: number };
  voice: VoiceSettings;
  timezone: string;
  timezoneConfigured: boolean;
  version: string;
}

export interface SettingsPatch {
  name?: string;
  capture?: Partial<PublicSettings["capture"]>;
  redactionEnabled?: boolean;
  llm?: {
    provider?: LlmSettingsPublic["provider"];
    baseUrl?: string;
    apiKey?: string;
    chatModel?: string;
    backgroundModel?: string;
    embeddingModel?: string;
    temperature?: number;
    maxOutputTokens?: number;
  };
  schedules?: Partial<PublicSettings["schedules"]>;
  voice?: Partial<VoiceSettings>;
  timezone?: string;
}

export interface HealthResponse {
  ok: boolean;
  version: string;
  uptimeSec: number;
  capture: { paused: boolean; lastFrameAt: number | null };
  memory: { frames: number; wikiPages: number; chronicles: number };
  llm: { provider: string; configured: boolean; chatModel: string; backgroundModel: string };
  dbPath: string;
}

export interface SeenBoot {
  token: string;
  version: string;
  port: number;
  name: string;
  timezone: string;
  timezoneConfigured: boolean;
  llmConfigured: boolean;
}

export interface McpClientSnippet {
  client: "claude-code" | "cursor" | "codex" | "gemini" | "claude-desktop";
  title: string;
  kind: "command" | "json" | "toml";
  body: string;
  configPath: string | null;
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}

export interface SearchOptions {
  query: string;
  limit?: number;
  app?: string | null;
  domain?: string | null;
  from?: number | null;
  to?: number | null;
  sort?: SearchSort;
}

export interface CaptureAgentConfig {
  endpoint: string;
  token: string;
  intervalSec: number;
  clipboard: boolean;
  blacklistApps: string[];
  blacklistDomains: string[];
  maxChars: number;
}

/** Union of every event an MCP/chat tool can be asked to return. */
export type ToolResult = unknown;
