import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { TimeReport } from "@shared/types";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, type DB } from "../src/db/index";
import { closeDbAndRemoveTempHome } from "./temp-cleanup";
import { addDays, dateKey, startOfDay, startOfMonth, startOfWeek } from "../src/core/time";
import {
  UNCLASSIFIED_PROJECT,
  addTimeRule,
  classifySegment,
  deleteTimeRule,
  getTimeReport,
  listTimeRules,
} from "../src/memory/time";

const home = mkdtempSync(join(tmpdir(), "seen-a2-time-"));
process.env.SEEN_HOME = home;
const db: DB = openDb(join(home, "seen.db"));

afterAll(() => {
  if (process.env.SEEN_HOME === home) delete process.env.SEEN_HOME;
  closeDbAndRemoveTempHome(db, home);
});

beforeEach(() => {
  db.exec("DELETE FROM time_ledger; DELETE FROM time_rules;");
});

const ts = (date: Date): number => Math.floor(date.getTime() / 1000);

function atHour(day: Date, hour: number): number {
  const date = new Date(day);
  date.setHours(hour, 0, 0, 0);
  return ts(date);
}

function seedRule(input: {
  id: string;
  name?: string;
  app?: string | null;
  domain?: string | null;
  title?: string | null;
  project: string;
  createdAt: number;
  enabled?: boolean;
  source?: "user" | "llm";
}): void {
  db.query(
    "INSERT INTO time_rules(rule_id, name, match_app, match_domain, match_title, project, source, enabled, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(
    input.id,
    input.name ?? input.project,
    input.app ?? null,
    input.domain ?? null,
    input.title ?? null,
    input.project,
    input.source ?? "user",
    input.enabled === false ? 0 : 1,
    input.createdAt,
  );
}

function seedLedger(hourTs: number, app: string, title: string, seconds: number, domain = ""): void {
  db.query(
    "INSERT INTO time_ledger(hour_ts, app, domain, title, seconds) VALUES (?,?,?,?,?)",
  ).run(hourTs, app, domain, title, seconds);
}

function projectSeconds(report: TimeReport, name: string): number {
  return report.projects.find((project) => project.project === name)?.seconds ?? 0;
}

describe("time rules", () => {
  test("addTimeRule, listTimeRules and deleteTimeRule round-trip", () => {
    const added = addTimeRule(db, { project: " Deep Work ", matchApp: " code " });
    expect(added.ruleId.startsWith("rule_")).toBe(true);
    expect(added.name).toBe("Deep Work");
    expect(added.matchApp).toBe("code");
    expect(added.matchDomain).toBeNull();
    expect(added.matchTitle).toBeNull();
    expect(added.project).toBe("Deep Work");
    expect(added.source).toBe("user");
    expect(added.enabled).toBe(true);
    expect(added.createdAt).toBeGreaterThan(0);

    const listed = listTimeRules(db);
    expect(listed).toHaveLength(1);
    expect(listed[0]!.ruleId).toBe(added.ruleId);

    expect(deleteTimeRule(db, added.ruleId)).toBe(true);
    expect(deleteTimeRule(db, added.ruleId)).toBe(false);
    expect(listTimeRules(db)).toEqual([]);
    expect(() => addTimeRule(db, { project: "   " })).toThrow();
  });

  test("classifySegment is first-match, case-insensitive, wildcard-aware and domain-suffix aware", () => {
    seedRule({ id: "r1", app: "slack", project: "Comms", createdAt: 100 });
    seedRule({ id: "r2", title: "release", project: "Release", createdAt: 200 });
    seedRule({ id: "r3", domain: "github.com", project: "Code", createdAt: 300 });
    seedRule({
      id: "r4",
      app: "chrome",
      domain: "docs.example.com",
      project: "Docs",
      createdAt: 400,
    });
    seedRule({ id: "r5", app: "finder", project: "Files", createdAt: 500, enabled: false });
    seedRule({ id: "r6", project: "Catch all", createdAt: 600 });

    const rules = listTimeRules(db);
    expect(classifySegment(rules, { app: "Slack", domain: null, title: "general" })).toBe("Comms");
    expect(classifySegment(rules, { app: "Slack", title: "Release notes" })).toBe("Comms");
    expect(classifySegment(rules, { app: "Safari", title: "x", domain: "www.github.com" })).toBe(
      "Code",
    );
    expect(classifySegment(rules, { app: "Safari", title: "x", domain: "gist.github.com" })).toBe(
      "Code",
    );
    expect(
      classifySegment(rules, { app: "Chrome", title: "x", domain: "docs.example.com" }),
    ).toBe("Docs");
    expect(classifySegment(rules, { app: "Chrome", title: "x", domain: "github.com" })).toBe(
      "Code",
    );
    expect(
      classifySegment(rules, { app: "Safari", title: "x", domain: "docs.example.com" }),
    ).toBe("Catch all");
    expect(classifySegment(rules, { app: "Finder", title: "Files" })).toBe("Catch all");
    expect(classifySegment(rules, { app: "Safari", title: "x", domain: "github.com.evil.com" })).toBe(
      "Catch all",
    );

    db.query("UPDATE time_rules SET enabled = 0 WHERE rule_id = 'r6'").run();
    expect(classifySegment(listTimeRules(db), { app: "Finder" })).toBeNull();
    expect(classifySegment([], { app: "Finder" })).toBeNull();
  });
});

describe("getTimeReport periods", () => {
  test("today and yesterday use local day boundaries", () => {
    const today = startOfDay(new Date());
    seedLedger(atHour(today, 10), "Code", "editor", 120);
    seedLedger(atHour(addDays(today, -1), 10), "Code", "editor", 60);

    const reportToday = getTimeReport(db, { period: "today" });
    expect(reportToday.from).toBe(dateKey(today));
    expect(reportToday.to).toBe(dateKey(today));
    expect(reportToday.fromTs).toBe(ts(today));
    expect(reportToday.toTs).toBe(ts(addDays(today, 1)));
    expect(reportToday.projectSeconds).toBe(0);
    expect(reportToday.unclassifiedSeconds).toBe(120);
    expect(reportToday.projects.map((project) => project.project)).toEqual([
      UNCLASSIFIED_PROJECT,
    ]);
    expect(reportToday.accountingBasis).toBe("foreground-window-time");

    const reportYesterday = getTimeReport(db, { period: "yesterday" });
    expect(reportYesterday.from).toBe(dateKey(addDays(today, -1)));
    expect(reportYesterday.to).toBe(dateKey(addDays(today, -1)));
    expect(reportYesterday.unclassifiedSeconds).toBe(60);
  });

  test("last_7_days and last_30_days include today and exclude the older boundary", () => {
    const today = startOfDay(new Date());
    seedLedger(atHour(today, 9), "Code", "today", 10);
    seedLedger(atHour(addDays(today, -6), 9), "Code", "six", 20);
    seedLedger(atHour(addDays(today, -7), 9), "Code", "seven", 40);
    seedLedger(atHour(addDays(today, -29), 9), "Code", "twentynine", 80);
    seedLedger(atHour(addDays(today, -30), 9), "Code", "thirty", 160);
    seedRule({ id: "code", app: "code", project: "Coding", createdAt: 100 });

    const last7 = getTimeReport(db, { period: "last_7_days" });
    expect(last7.from).toBe(dateKey(addDays(today, -6)));
    expect(last7.to).toBe(dateKey(today));
    expect(last7.projectSeconds).toBe(30);
    expect(last7.projects[0]!.project).toBe("Coding");

    const last30 = getTimeReport(db, { period: "last_30_days" });
    expect(last30.projectSeconds).toBe(150);
  });

  test("this_week and last_week start on Monday", () => {
    const weekStart = startOfWeek(new Date());
    const lastWeekStart = addDays(weekStart, -7);
    seedLedger(ts(new Date(weekStart.getTime() + 3600_000)), "Week", "current", 5);
    seedLedger(ts(new Date(lastWeekStart.getTime() + 3600_000)), "LastWeek", "last", 7);
    seedLedger(ts(new Date(weekStart.getTime() - 3600_000)), "LastWeek", "sunday", 11);
    seedRule({ id: "w1", app: "week", project: "Weekly", createdAt: 100 });
    seedRule({ id: "w2", app: "lastweek", project: "LastWeekly", createdAt: 200 });

    const thisWeek = getTimeReport(db, { period: "this_week" });
    expect(thisWeek.from).toBe(dateKey(weekStart));
    expect(thisWeek.to).toBe(dateKey(addDays(weekStart, 6)));
    expect(thisWeek.projectSeconds).toBe(5);
    expect(projectSeconds(thisWeek, "LastWeekly")).toBe(0);

    const lastWeek = getTimeReport(db, { period: "last_week" });
    expect(lastWeek.from).toBe(dateKey(lastWeekStart));
    expect(lastWeek.to).toBe(dateKey(addDays(lastWeekStart, 6)));
    expect(lastWeek.projectSeconds).toBe(18);
  });

  test("this_month covers the whole calendar month", () => {
    const monthStart = startOfMonth(new Date());
    const nextMonth = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 1);
    const previousLast = addDays(monthStart, -1);
    previousLast.setHours(23, 0, 0, 0);
    seedLedger(ts(new Date(monthStart.getTime() + 3600_000)), "Month", "current", 9);
    seedLedger(ts(previousLast), "PrevMonth", "previous", 13);
    seedRule({ id: "m1", app: "month", project: "Monthly", createdAt: 100 });
    seedRule({ id: "m2", app: "prevmonth", project: "Previous", createdAt: 200 });

    const report = getTimeReport(db, { period: "this_month" });
    expect(report.from).toBe(dateKey(monthStart));
    expect(report.to).toBe(dateKey(addDays(nextMonth, -1)));
    expect(report.projectSeconds).toBe(9);
    expect(projectSeconds(report, "Previous")).toBe(0);
  });

  test("explicit from/to are inclusive local dates and override period", () => {
    seedLedger(atHour(new Date(2026, 0, 5), 10), "Safari", "docs", 100);
    seedLedger(atHour(new Date(2026, 0, 6), 23), "Safari", "docs", 50);
    seedLedger(atHour(new Date(2026, 0, 7), 0), "Safari", "docs", 999);

    const report = getTimeReport(db, {
      period: "today",
      from: "2026-01-05",
      to: "2026-01-06",
    });
    expect(report.from).toBe("2026-01-05");
    expect(report.to).toBe("2026-01-06");
    expect(report.fromTs).toBe(ts(new Date(2026, 0, 5)));
    expect(report.toTs).toBe(ts(new Date(2026, 0, 7)));
    expect(report.unclassifiedSeconds).toBe(150);
    expect(report.projects[0]!.byDay).toEqual({ "2026-01-05": 100, "2026-01-06": 50 });

    const fromOnly = getTimeReport(db, { from: "2026-01-06" });
    expect(fromOnly.from).toBe("2026-01-06");
    expect(fromOnly.to).toBe(dateKey(new Date()));
    expect(fromOnly.unclassifiedSeconds).toBe(1049);

    expect(getTimeReport(db, { period: "nonsense" }).from).toBe(dateKey(new Date()));
  });
});

describe("getTimeReport grouping", () => {
  test("unclassified time is a final project and excluded from projectSeconds", () => {
    seedRule({ id: "r1", app: "code", project: "Alpha", createdAt: 100 });
    seedRule({ id: "r2", app: "ignored", project: "Ignored", createdAt: 200, enabled: false });
    const today = startOfDay(new Date());
    seedLedger(atHour(today, 9), "Code", "editor", 100);
    seedLedger(atHour(today, 10), "Finder", "files", 300);

    const report = getTimeReport(db, { period: "today" });
    expect(report.projects.map((project) => project.project)).toEqual(["Alpha", UNCLASSIFIED_PROJECT]);
    expect(report.projectSeconds).toBe(100);
    expect(report.unclassifiedSeconds).toBe(300);
    expect(report.rulesCount).toBe(1);
  });

  test("topSegments caps at six per project and byDay uses local dates", () => {
    seedRule({ id: "r1", app: "code", project: "Alpha", createdAt: 100 });
    const today = startOfDay(new Date());
    const todayTs = atHour(today, 9);
    const titles = ["a", "b", "c", "d", "e", "f", "g", "h"];
    titles.forEach((title, index) => {
      seedLedger(todayTs, "Code", title, (8 - index) * 10);
    });
    seedLedger(atHour(addDays(today, -1), 15), "Code", "yesterday", 25);

    const report = getTimeReport(db, { period: "last_7_days" });
    const alpha = report.projects.find((project) => project.project === "Alpha")!;
    expect(alpha.topSegments).toHaveLength(6);
    expect(alpha.topSegments.map((segment) => segment.seconds)).toEqual([80, 70, 60, 50, 40, 30]);
    expect(alpha.topSegments[0]!.app).toBe("Code");
    expect(alpha.topSegments[0]!.domain).toBeNull();
    expect(alpha.byDay[dateKey(today)]).toBe(360);
    expect(alpha.byDay[dateKey(addDays(today, -1))]).toBe(25);
    expect(alpha.seconds).toBe(385);
  });
});
