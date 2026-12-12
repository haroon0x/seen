/**
 * Seen schema. Mirrors the useful half of Goldfish's 66-table store without the
 * legacy tables: raw evidence -> time tree + entity graph -> work state.
 *
 * Every derived row cites frame ids. Facts are bitemporal: rows are
 * invalidated or re-confirmed, never overwritten.
 */
export const SCHEMA_VERSION = 2;

export const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- ---------------------------------------------------------------- capture
CREATE TABLE IF NOT EXISTS frames (
  frame_id    TEXT PRIMARY KEY,
  content        TEXT NOT NULL,
  body           TEXT NOT NULL DEFAULT '',
  body_v         INTEGER NOT NULL DEFAULT 1,
  app            TEXT NOT NULL,
  window_title   TEXT NOT NULL DEFAULT '',
  url            TEXT,
  domain         TEXT,
  captured_at    INTEGER NOT NULL,
  last_seen_at   INTEGER NOT NULL,
  duration_s     REAL NOT NULL DEFAULT 0,
  sighting_count INTEGER NOT NULL DEFAULT 1,
  focused_name   TEXT,
  focused_role   TEXT,
  focused_path   TEXT,
  content_hash   TEXT NOT NULL,
  surface        TEXT NOT NULL DEFAULT '',
  trust          TEXT NOT NULL DEFAULT 'untrusted' CHECK (trust IN ('untrusted','user','assistant')),
  sensitive      INTEGER NOT NULL DEFAULT 0,
  schema_v       INTEGER NOT NULL DEFAULT 1
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_frames_hash ON frames(content_hash);
CREATE INDEX IF NOT EXISTS idx_frames_last_seen ON frames(last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_frames_captured ON frames(captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_frames_app_seen ON frames(app, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_frames_domain_seen ON frames(domain, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_frames_surface_seen ON frames(surface, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_frames_app_domain_time ON frames(app, domain, last_seen_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS frames_fts USING fts5(
  content,
  app,
  window_title,
  domain,
  focused_name,
  content='frames',
  content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS frames_ai AFTER INSERT ON frames BEGIN
  INSERT INTO frames_fts(rowid, content, app, window_title, domain, focused_name)
  VALUES (new.rowid, new.content, new.app, new.window_title, new.domain, new.focused_name);
END;

CREATE TRIGGER IF NOT EXISTS frames_ad AFTER DELETE ON frames BEGIN
  INSERT INTO frames_fts(frames_fts, rowid, content, app, window_title, domain, focused_name)
  VALUES ('delete', old.rowid, old.content, old.app, old.window_title, old.domain, old.focused_name);
END;

CREATE TRIGGER IF NOT EXISTS frames_au AFTER UPDATE OF content, app, window_title, domain, focused_name ON frames BEGIN
  INSERT INTO frames_fts(frames_fts, rowid, content, app, window_title, domain, focused_name)
  VALUES ('delete', old.rowid, old.content, old.app, old.window_title, old.domain, old.focused_name);
  INSERT INTO frames_fts(rowid, content, app, window_title, domain, focused_name)
  VALUES (new.rowid, new.content, new.app, new.window_title, new.domain, new.focused_name);
END;

-- Reconstructed UIA control map for a captured frame. Geometry is absolute
-- screen pixels exactly as the agent read it; annotations below are normalized
-- against the union box, so a frame can be redrawn without the screen.
CREATE TABLE IF NOT EXISTS frame_elements (
  frame_id   TEXT NOT NULL REFERENCES frames(frame_id) ON DELETE CASCADE,
  element_index INTEGER NOT NULL,
  role          TEXT NOT NULL DEFAULT '',
  name          TEXT NOT NULL DEFAULT '',
  value         TEXT NOT NULL DEFAULT '',
  depth         INTEGER NOT NULL DEFAULT 0,
  x             INTEGER NOT NULL,
  y             INTEGER NOT NULL,
  width         INTEGER NOT NULL DEFAULT 0,
  height        INTEGER NOT NULL DEFAULT 0,
  focused       INTEGER NOT NULL DEFAULT 0,
  offscreen     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (frame_id, element_index)
);

CREATE INDEX IF NOT EXISTS idx_frame_elements ON frame_elements(frame_id);

CREATE TABLE IF NOT EXISTS frame_annotations (
  annotation_id TEXT PRIMARY KEY,
  frame_id   TEXT NOT NULL REFERENCES frames(frame_id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('box','arrow','note')),
  x1            REAL NOT NULL,
  y1            REAL NOT NULL,
  x2            REAL NOT NULL,
  y2            REAL NOT NULL,
  text          TEXT,
  color         TEXT NOT NULL DEFAULT 'accent',
  created_at    INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_frame_annotations ON frame_annotations(frame_id);

CREATE TABLE IF NOT EXISTS working_memory (
  wm_id       INTEGER PRIMARY KEY AUTOINCREMENT,
  frame_id TEXT NOT NULL REFERENCES frames(frame_id) ON DELETE CASCADE,
  added_at    INTEGER NOT NULL,
  relevance   REAL NOT NULL DEFAULT 1.0
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_wm_frame ON working_memory(frame_id);
CREATE INDEX IF NOT EXISTS idx_wm_relevance ON working_memory(relevance DESC, added_at DESC);

-- Hourly sighting ledger. A frame can recur in several hours; keeping the
-- occurrences here lets the timeline answer "what was on screen at 15:00"
-- without splitting the frame row.
CREATE TABLE IF NOT EXISTS activity_events (
  hour_ts       INTEGER NOT NULL,
  frame_id   TEXT NOT NULL REFERENCES frames(frame_id) ON DELETE CASCADE,
  first_seen_at INTEGER NOT NULL,
  last_seen_at  INTEGER NOT NULL,
  seconds       REAL NOT NULL DEFAULT 0,
  sightings     INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (hour_ts, frame_id)
);

CREATE INDEX IF NOT EXISTS idx_activity_hour ON activity_events(hour_ts);
CREATE INDEX IF NOT EXISTS idx_activity_frame ON activity_events(frame_id);

CREATE TABLE IF NOT EXISTS capture_agents (
  client_id     TEXT PRIMARY KEY,
  first_seen_at INTEGER NOT NULL,
  last_seen_at  INTEGER NOT NULL,
  frames        INTEGER NOT NULL DEFAULT 0,
  last_app      TEXT,
  platform      TEXT
);

CREATE TABLE IF NOT EXISTS boilerplate_frags (
  surface     TEXT NOT NULL,
  text        TEXT NOT NULL,
  df          INTEGER NOT NULL DEFAULT 0,
  total       INTEGER NOT NULL DEFAULT 0,
  detector_v  INTEGER NOT NULL DEFAULT 1,
  first_seen  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL,
  PRIMARY KEY (surface, text)
);

CREATE INDEX IF NOT EXISTS idx_boiler_surface_df ON boilerplate_frags(surface, df DESC);

CREATE TABLE IF NOT EXISTS boilerplate_meta (
  surface    TEXT PRIMARY KEY,
  frames     INTEGER NOT NULL DEFAULT 0,
  fitted_at  INTEGER NOT NULL,
  detector_v INTEGER NOT NULL DEFAULT 1
);

-- ---------------------------------------------------------------- time tree
CREATE TABLE IF NOT EXISTS chronicle (
  chronicle_id  TEXT PRIMARY KEY,
  level         TEXT NOT NULL CHECK (level IN ('hour','day','week','month','year')),
  period_key    TEXT NOT NULL,
  summary_text  TEXT NOT NULL,
  frame_ids  TEXT NOT NULL DEFAULT '[]',
  child_ids     TEXT NOT NULL DEFAULT '[]',
  token_count   INTEGER NOT NULL DEFAULT 0,
  generated_at  INTEGER NOT NULL,
  model_used    TEXT,
  is_dirty      INTEGER NOT NULL DEFAULT 0,
  error         TEXT,
  UNIQUE (level, period_key)
);

CREATE INDEX IF NOT EXISTS idx_chronicle_level_period ON chronicle(level, period_key);
CREATE INDEX IF NOT EXISTS idx_chronicle_generated ON chronicle(generated_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS chronicle_fts USING fts5(
  summary_text,
  content='chronicle',
  content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS chronicle_ai AFTER INSERT ON chronicle BEGIN
  INSERT INTO chronicle_fts(rowid, summary_text) VALUES (new.rowid, new.summary_text);
END;
CREATE TRIGGER IF NOT EXISTS chronicle_ad AFTER DELETE ON chronicle BEGIN
  INSERT INTO chronicle_fts(chronicle_fts, rowid, summary_text) VALUES ('delete', old.rowid, old.summary_text);
END;
CREATE TRIGGER IF NOT EXISTS chronicle_au AFTER UPDATE OF summary_text ON chronicle BEGIN
  INSERT INTO chronicle_fts(chronicle_fts, rowid, summary_text) VALUES ('delete', old.rowid, old.summary_text);
  INSERT INTO chronicle_fts(rowid, summary_text) VALUES (new.rowid, new.summary_text);
END;

-- ---------------------------------------------------------------- entity axis
CREATE TABLE IF NOT EXISTS wiki_pages (
  slug          TEXT PRIMARY KEY,
  type          TEXT NOT NULL DEFAULT 'topic',
  title         TEXT NOT NULL,
  aliases       TEXT NOT NULL DEFAULT '[]',
  summary       TEXT NOT NULL DEFAULT '',
  body          TEXT NOT NULL DEFAULT '',
  links         TEXT NOT NULL DEFAULT '[]',
  frame_ids  TEXT NOT NULL DEFAULT '[]',
  mention_count INTEGER NOT NULL DEFAULT 0,
  first_seen    INTEGER NOT NULL,
  last_seen     INTEGER NOT NULL,
  is_dirty      INTEGER NOT NULL DEFAULT 0,
  updated_at    INTEGER NOT NULL,
  model_used    TEXT,
  source_rev    TEXT
);

CREATE INDEX IF NOT EXISTS idx_wiki_type ON wiki_pages(type, mention_count DESC);
CREATE INDEX IF NOT EXISTS idx_wiki_last_seen ON wiki_pages(last_seen DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS wiki_fts USING fts5(
  title,
  aliases,
  summary,
  body,
  content='wiki_pages',
  content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS wiki_ai AFTER INSERT ON wiki_pages BEGIN
  INSERT INTO wiki_fts(rowid, title, aliases, summary, body)
  VALUES (new.rowid, new.title, new.aliases, new.summary, new.body);
END;
CREATE TRIGGER IF NOT EXISTS wiki_ad AFTER DELETE ON wiki_pages BEGIN
  INSERT INTO wiki_fts(wiki_fts, rowid, title, aliases, summary, body)
  VALUES ('delete', old.rowid, old.title, old.aliases, old.summary, old.body);
END;
CREATE TRIGGER IF NOT EXISTS wiki_au AFTER UPDATE OF title, aliases, summary, body ON wiki_pages BEGIN
  INSERT INTO wiki_fts(wiki_fts, rowid, title, aliases, summary, body)
  VALUES ('delete', old.rowid, old.title, old.aliases, old.summary, old.body);
  INSERT INTO wiki_fts(rowid, title, aliases, summary, body)
  VALUES (new.rowid, new.title, new.aliases, new.summary, new.body);
END;

CREATE TABLE IF NOT EXISTS wiki_facts (
  fact_id            INTEGER PRIMARY KEY AUTOINCREMENT,
  slug               TEXT NOT NULL REFERENCES wiki_pages(slug) ON DELETE CASCADE,
  fact               TEXT NOT NULL,
  as_of              TEXT,
  source_frame_id TEXT,
  created_at         INTEGER NOT NULL,
  last_confirmed_at  INTEGER NOT NULL,
  invalid_at         INTEGER,
  importance         REAL NOT NULL DEFAULT 0.5
);

CREATE INDEX IF NOT EXISTS idx_facts_slug ON wiki_facts(slug, invalid_at, last_confirmed_at DESC);
CREATE INDEX IF NOT EXISTS idx_facts_current ON wiki_facts(invalid_at) WHERE invalid_at IS NULL;

CREATE TABLE IF NOT EXISTS wiki_relations (
  relation_id        INTEGER PRIMARY KEY AUTOINCREMENT,
  from_slug          TEXT NOT NULL REFERENCES wiki_pages(slug) ON DELETE CASCADE,
  predicate          TEXT NOT NULL,
  to_slug            TEXT NOT NULL,
  valid_from         INTEGER,
  valid_to           INTEGER,
  source_frame_id TEXT
);

CREATE INDEX IF NOT EXISTS idx_relations_from ON wiki_relations(from_slug, predicate);
CREATE INDEX IF NOT EXISTS idx_relations_to ON wiki_relations(to_slug, predicate);

CREATE TABLE IF NOT EXISTS wiki_embeddings (
  slug       TEXT NOT NULL,
  model      TEXT NOT NULL,
  source_rev TEXT NOT NULL,
  dim        INTEGER NOT NULL,
  vec        BLOB NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (slug, model)
);

-- ---------------------------------------------------------------- work state
CREATE TABLE IF NOT EXISTS open_loops (
  loop_id            TEXT PRIMARY KEY,
  title              TEXT NOT NULL,
  detail             TEXT NOT NULL DEFAULT '',
  status             TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','dismissed','aged')),
  due_at             INTEGER,
  source_frame_id TEXT,
  evidence_ids       TEXT NOT NULL DEFAULT '[]',
  dedupe_key         TEXT UNIQUE,
  confidence         REAL NOT NULL DEFAULT 0.5,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  closed_at          INTEGER
);

CREATE INDEX IF NOT EXISTS idx_loops_status ON open_loops(status, due_at);
CREATE INDEX IF NOT EXISTS idx_loops_updated ON open_loops(updated_at DESC);

CREATE TABLE IF NOT EXISTS todos (
  todo_id            TEXT PRIMARY KEY,
  title              TEXT NOT NULL,
  status             TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done')),
  source_frame_id TEXT,
  created_at         INTEGER NOT NULL,
  completed_at       INTEGER
);

CREATE INDEX IF NOT EXISTS idx_todos_status ON todos(status, created_at);

CREATE TABLE IF NOT EXISTS nudges (
  nudge_id            TEXT PRIMARY KEY,
  kind                TEXT NOT NULL,
  text                TEXT NOT NULL,
  created_at          INTEGER NOT NULL,
  seen_at             INTEGER,
  dismissed_at        INTEGER,
  dedupe_key          TEXT UNIQUE,
  source_frame_ids TEXT NOT NULL DEFAULT '[]'
);

CREATE INDEX IF NOT EXISTS idx_nudges_created ON nudges(created_at DESC);

-- ---------------------------------------------------------------- time ledger
CREATE TABLE IF NOT EXISTS time_ledger (
  hour_ts INTEGER NOT NULL,
  app     TEXT NOT NULL,
  domain  TEXT NOT NULL DEFAULT '',
  title   TEXT NOT NULL DEFAULT '',
  seconds REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (hour_ts, app, domain, title)
);

CREATE INDEX IF NOT EXISTS idx_ledger_hour ON time_ledger(hour_ts);

CREATE TABLE IF NOT EXISTS time_rules (
  rule_id      TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  match_app    TEXT,
  match_domain TEXT,
  match_title  TEXT,
  project      TEXT NOT NULL,
  source       TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user','llm')),
  enabled      INTEGER NOT NULL DEFAULT 1,
  created_at   INTEGER NOT NULL
);

-- ---------------------------------------------------------------- chat
CREATE TABLE IF NOT EXISTS chat_threads (
  thread_id  TEXT PRIMARY KEY,
  title      TEXT NOT NULL DEFAULT 'New conversation',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  archived   INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_threads_updated ON chat_threads(updated_at DESC);

CREATE TABLE IF NOT EXISTS chat_turns (
  turn_id    TEXT PRIMARY KEY,
  thread_id  TEXT NOT NULL REFERENCES chat_threads(thread_id) ON DELETE CASCADE,
  role       TEXT NOT NULL CHECK (role IN ('user','assistant','system')),
  content    TEXT NOT NULL,
  model      TEXT,
  tool_calls TEXT NOT NULL DEFAULT '[]',
  usage      TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  folded     INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_turns_thread ON chat_turns(thread_id, created_at);

-- ---------------------------------------------------------------- ops
CREATE TABLE IF NOT EXISTS llm_calls (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  kind          TEXT NOT NULL,
  model         TEXT,
  input_tokens  INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  latency_ms    INTEGER NOT NULL DEFAULT 0,
  ok            INTEGER NOT NULL DEFAULT 1,
  error         TEXT,
  created_at    INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_llm_created ON llm_calls(created_at DESC);

CREATE TABLE IF NOT EXISTS usage_counters (
  key        TEXT PRIMARY KEY,
  count      INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS mcp_calls (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  ts         INTEGER NOT NULL,
  tool       TEXT NOT NULL,
  client     TEXT,
  ok         INTEGER NOT NULL DEFAULT 1,
  ms         INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_mcp_ts ON mcp_calls(ts DESC);

CREATE TABLE IF NOT EXISTS events (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,
  ts   INTEGER NOT NULL,
  kind TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts DESC);

`;

export const DEFAULT_TIME_RULES = [
  { name: "Comms", matchDomain: "mail.google.com", project: "Comms" },
  { name: "Comms", matchApp: "Slack", project: "Comms" },
  { name: "Comms", matchApp: "Discord", project: "Comms" },
  { name: "Build", matchApp: "Cursor", project: "Build" },
  { name: "Build", matchApp: "VS Code", project: "Build" },
  { name: "Build", matchApp: "Terminal", project: "Build" },
  { name: "Build", matchApp: "iTerm", project: "Build" },
  { name: "Design", matchApp: "Figma", project: "Design" },
  { name: "Planning", matchApp: "Linear", project: "Planning" },
  { name: "Planning", matchApp: "Notion", project: "Planning" },
  { name: "Research", matchApp: "Brave", project: "Research" },
  { name: "Research", matchApp: "Chrome", project: "Research" },
  { name: "Research", matchApp: "Firefox", project: "Research" },
  { name: "Research", matchApp: "Safari", project: "Research" },
];
