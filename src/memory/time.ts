import type { TimeProject, TimeReport, TimeRule, TimeSegment } from "@shared/types";
import type { DB } from "../db/index";
import { addDays, dateKey, startOfDay, startOfMonth, startOfWeek } from "../core/time";
import { newId, nowSec } from "../core/util";

/**
 * Passive time reporting. The ledger stores foreground-window seconds bucketed
 * by local hour; rules map (app, domain, title) triples to projects. Seconds are
 * real numbers in the DB and whole seconds in the report.
 */

export const UNCLASSIFIED_PROJECT = "Unclassified";
export const TOP_SEGMENTS_PER_PROJECT = 6;

const PERIODS = new Set([
  "today",
  "yesterday",
  "this_week",
  "last_week",
  "this_month",
  "last_7_days",
  "last_30_days",
]);

export interface TimeRuleInput {
  name?: string;
  matchApp?: string | null;
  matchDomain?: string | null;
  matchTitle?: string | null;
  project: string;
  source?: "user" | "llm";
  enabled?: boolean;
}

interface RuleRow {
  rule_id: string;
  name: string;
  match_app: string | null;
  match_domain: string | null;
  match_title: string | null;
  project: string;
  source: "user" | "llm";
  enabled: number;
  created_at: number;
}

interface LedgerRow {
  hour_ts: number;
  app: string;
  domain: string;
  title: string;
  seconds: number;
}

interface ReportRange {
  fromKey: string;
  toKey: string;
  fromTs: number;
  endTs: number;
}

interface ProjectAccumulator {
  seconds: number;
  byDay: Map<string, number>;
  segments: Map<string, TimeSegment>;
}

const secondsOf = (date: Date): number => Math.floor(date.getTime() / 1000);

function trimToNull(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function rowToRule(row: RuleRow): TimeRule {
  return {
    ruleId: String(row.rule_id),
    name: String(row.name ?? ""),
    matchApp: row.match_app ?? null,
    matchDomain: row.match_domain ?? null,
    matchTitle: row.match_title ?? null,
    project: String(row.project ?? ""),
    source: row.source === "llm" ? "llm" : "user",
    enabled: Number(row.enabled ?? 0) === 1,
    createdAt: Number(row.created_at ?? 0),
  };
}

export function listTimeRules(db: DB): TimeRule[] {
  const rows = db
    .query(
      "SELECT rule_id, name, match_app, match_domain, match_title, project, source, enabled, created_at FROM time_rules ORDER BY created_at ASC, rowid ASC",
    )
    .all() as RuleRow[];
  return rows.map(rowToRule);
}

export function addTimeRule(db: DB, input: TimeRuleInput): TimeRule {
  const project = input.project.trim();
  if (!project) throw new Error("Time rule needs a project");
  const ruleId = newId("rule");
  const createdAt = nowSec();
  const name = trimToNull(input.name) ?? project;
  db.query(
    "INSERT INTO time_rules(rule_id, name, match_app, match_domain, match_title, project, source, enabled, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(
    ruleId,
    name,
    trimToNull(input.matchApp),
    trimToNull(input.matchDomain),
    trimToNull(input.matchTitle),
    project,
    input.source === "llm" ? "llm" : "user",
    input.enabled === false ? 0 : 1,
    createdAt,
  );
  const row = db
    .query(
      "SELECT rule_id, name, match_app, match_domain, match_title, project, source, enabled, created_at FROM time_rules WHERE rule_id = ?",
    )
    .get(ruleId) as RuleRow | null;
  if (!row) throw new Error("Time rule was not stored");
  return rowToRule(row);
}

export function deleteTimeRule(db: DB, id: string): boolean {
  const result = db.query("DELETE FROM time_rules WHERE rule_id = ?").run(id);
  return result.changes > 0;
}

function normalized(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function stripWww(domain: string): string {
  return domain.replace(/^www\./, "").replace(/\.$/, "");
}

function domainMatches(ruleDomain: string, segmentDomain: string | null | undefined): boolean {
  const want = stripWww(normalized(ruleDomain));
  const have = stripWww(normalized(segmentDomain));
  if (!want || !have) return false;
  return have === want || have.endsWith(`.${want}`);
}

/**
 * First enabled rule that matches wins. A rule with no matchers is a wildcard.
 * Multiple matchers on one rule must all match. App and title are
 * case-insensitive contains; domain matches equality or any subdomain.
 */
export function classifySegment(
  rules: TimeRule[],
  seg: { app: string; domain?: string | null; title?: string },
): string | null {
  const app = normalized(seg.app);
  const title = normalized(seg.title);
  for (const rule of rules) {
    if (!rule.enabled) continue;
    const matchApp = normalized(rule.matchApp);
    const matchTitle = normalized(rule.matchTitle);
    const matchDomain = normalized(rule.matchDomain);
    if (!matchApp && !matchTitle && !matchDomain) return rule.project;
    if (matchApp && !app.includes(matchApp)) continue;
    if (matchTitle && !title.includes(matchTitle)) continue;
    if (matchDomain && !domainMatches(matchDomain, seg.domain)) continue;
    return rule.project;
  }
  return null;
}

function parseDateInput(value: string | undefined): Date | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const date = new Date(year, month, day);
  if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) return null;
  return startOfDay(date);
}

function rangeFromDates(from: Date, to: Date): ReportRange {
  return {
    fromKey: dateKey(from),
    toKey: dateKey(to),
    fromTs: secondsOf(from),
    endTs: secondsOf(addDays(to, 1)),
  };
}

function namedPeriodRange(period: string, now: Date): ReportRange {
  const today = startOfDay(now);
  switch (period) {
    case "yesterday": {
      const start = addDays(today, -1);
      return rangeFromDates(start, start);
    }
    case "this_week": {
      const start = startOfWeek(now);
      return rangeFromDates(start, addDays(start, 6));
    }
    case "last_week": {
      const thisWeek = startOfWeek(now);
      const start = addDays(thisWeek, -7);
      return rangeFromDates(start, addDays(start, 6));
    }
    case "this_month": {
      const start = startOfMonth(now);
      const next = new Date(start.getFullYear(), start.getMonth() + 1, 1);
      return rangeFromDates(start, addDays(next, -1));
    }
    case "last_7_days":
      return rangeFromDates(addDays(today, -6), today);
    case "last_30_days":
      return rangeFromDates(addDays(today, -29), today);
    case "today":
    default:
      return rangeFromDates(today, today);
  }
}

function resolveRange(opts: { period?: string; from?: string; to?: string }): ReportRange {
  const explicitFrom = parseDateInput(opts.from);
  const explicitTo = parseDateInput(opts.to);
  if (explicitFrom || explicitTo) {
    // An explicit from wins over period; a missing to means today (inclusive).
    const from = explicitFrom ?? explicitTo;
    const to = explicitTo ?? startOfDay(new Date());
    if (from) return rangeFromDates(from, to);
  }
  const requested = (opts.period ?? "today").trim().toLowerCase();
  const period = PERIODS.has(requested) ? requested : "today";
  return namedPeriodRange(period, new Date());
}

function accumulatorFor(map: Map<string, ProjectAccumulator>, project: string): ProjectAccumulator {
  let acc = map.get(project);
  if (!acc) {
    acc = { seconds: 0, byDay: new Map(), segments: new Map() };
    map.set(project, acc);
  }
  return acc;
}

function projectToDto(project: string, acc: ProjectAccumulator): TimeProject {
  const byDay: Record<string, number> = {};
  for (const day of [...acc.byDay.keys()].sort()) {
    byDay[day] = Math.round(acc.byDay.get(day) ?? 0);
  }
  const topSegments = [...acc.segments.values()]
    .sort((a, b) => b.seconds - a.seconds || a.app.localeCompare(b.app) || a.title.localeCompare(b.title))
    .slice(0, TOP_SEGMENTS_PER_PROJECT)
    .map((segment) => ({ ...segment, seconds: Math.round(segment.seconds) }));
  return { project, seconds: Math.round(acc.seconds), byDay, topSegments };
}

export function getTimeReport(
  db: DB,
  opts: { period?: string; from?: string; to?: string } = {},
): TimeReport {
  const range = resolveRange(opts);
  const rules = listTimeRules(db);
  const rows = db
    .query(
      "SELECT hour_ts, app, domain, title, seconds FROM time_ledger WHERE hour_ts >= ? AND hour_ts < ? ORDER BY hour_ts ASC",
    )
    .all(range.fromTs, range.endTs) as LedgerRow[];

  const classification = new Map<string, string | null>();
  const projects = new Map<string, ProjectAccumulator>();

  for (const row of rows) {
    const domain = row.domain || null;
    const segmentKey = JSON.stringify([row.app, domain, row.title]);
    let project = classification.get(segmentKey);
    if (project === undefined) {
      project = classifySegment(rules, { app: row.app, domain, title: row.title });
      classification.set(segmentKey, project);
    }
    const seconds = Number(row.seconds ?? 0);
    if (!Number.isFinite(seconds) || seconds <= 0) continue;
    const label = project ?? UNCLASSIFIED_PROJECT;
    const acc = accumulatorFor(projects, label);
    acc.seconds += seconds;
    const day = dateKey(new Date(Number(row.hour_ts) * 1000));
    acc.byDay.set(day, (acc.byDay.get(day) ?? 0) + seconds);
    const segment = acc.segments.get(segmentKey);
    if (segment) segment.seconds += seconds;
    else acc.segments.set(segmentKey, { app: row.app, domain, title: row.title, seconds });
  }

  const unclassifiedAcc = projects.get(UNCLASSIFIED_PROJECT);
  const dtos = [...projects.entries()]
    .filter(([project]) => project !== UNCLASSIFIED_PROJECT)
    .map(([project, acc]) => projectToDto(project, acc))
    .sort((a, b) => b.seconds - a.seconds || a.project.localeCompare(b.project));
  if (unclassifiedAcc) dtos.push(projectToDto(UNCLASSIFIED_PROJECT, unclassifiedAcc));

  let projectSeconds = 0;
  for (const [project, acc] of projects) {
    if (project !== UNCLASSIFIED_PROJECT) projectSeconds += acc.seconds;
  }

  return {
    from: range.fromKey,
    fromTs: range.fromTs,
    to: range.toKey,
    // Exclusive end: every ledger hour on the `to` local date is counted.
    toTs: range.endTs,
    projects: dtos,
    // Classified projects only; unmatched time is the Unclassified bucket.
    projectSeconds: Math.round(projectSeconds),
    unclassifiedSeconds: Math.round(unclassifiedAcc?.seconds ?? 0),
    rulesCount: rules.filter((rule) => rule.enabled).length,
    accountingBasis: "foreground-window-time",
  };
}
