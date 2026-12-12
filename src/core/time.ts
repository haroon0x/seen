import type { ChronicleLevel } from "@shared/types";

/**
 * Period keys are local time because "my day" means the user's day.
 * Set TZ before import/boot from config.timezone when it differs from the host.
 */

const pad = (n: number) => String(n).padStart(2, "0");

export function dateKey(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function hourKey(d: Date = new Date()): string {
  return `${dateKey(d)}T${pad(d.getHours())}`;
}

export function isoWeekKey(d: Date = new Date()): string {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${pad(week)}`;
}

export function monthKey(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

export function yearKey(d: Date = new Date()): string {
  return String(d.getFullYear());
}

export function periodKey(level: ChronicleLevel, d: Date = new Date()): string {
  switch (level) {
    case "hour":
      return hourKey(d);
    case "day":
      return dateKey(d);
    case "week":
      return isoWeekKey(d);
    case "month":
      return monthKey(d);
    case "year":
      return yearKey(d);
  }
}

export function parsePeriodKey(level: ChronicleLevel, key: string): Date {
  if (level === "hour") {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})$/.exec(key);
    if (!m) throw new Error(`Invalid hour period key: ${key}`);
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]));
  }
  if (level === "day") {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
    if (!m) throw new Error(`Invalid day period key: ${key}`);
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }
  if (level === "week") {
    const m = /^(\d{4})-W(\d{2})$/.exec(key);
    if (!m) throw new Error(`Invalid week period key: ${key}`);
    const year = Number(m[1]);
    const week = Number(m[2]);
    const jan4 = new Date(year, 0, 4);
    const day = jan4.getDay() || 7;
    const monday = new Date(year, 0, 4 - day + 1 + (week - 1) * 7);
    monday.setHours(0, 0, 0, 0);
    return monday;
  }
  if (level === "month") {
    const m = /^(\d{4})-(\d{2})$/.exec(key);
    if (!m) throw new Error(`Invalid month period key: ${key}`);
    return new Date(Number(m[1]), Number(m[2]) - 1, 1);
  }
  const m = /^(\d{4})$/.exec(key);
  if (!m) throw new Error(`Invalid year period key: ${key}`);
  return new Date(Number(m[1]), 0, 1);
}

export const LEVEL_SECONDS: Record<ChronicleLevel, number> = {
  hour: 3600,
  day: 86400,
  week: 7 * 86400,
  month: 30 * 86400,
  year: 365 * 86400,
};

export function periodRange(level: ChronicleLevel, key: string): { start: number; end: number } {
  const start = parsePeriodKey(level, key);
  const end = new Date(start);
  switch (level) {
    case "hour":
      end.setHours(end.getHours() + 1);
      break;
    case "day":
      end.setDate(end.getDate() + 1);
      break;
    case "week":
      end.setDate(end.getDate() + 7);
      break;
    case "month":
      end.setMonth(end.getMonth() + 1);
      break;
    case "year":
      end.setFullYear(end.getFullYear() + 1);
      break;
  }
  return { start: Math.floor(start.getTime() / 1000), end: Math.floor(end.getTime() / 1000) };
}

export function previousPeriod(level: ChronicleLevel, key: string): string {
  const start = parsePeriodKey(level, key);
  switch (level) {
    case "hour":
      start.setHours(start.getHours() - 1);
      return hourKey(start);
    case "day":
      start.setDate(start.getDate() - 1);
      return dateKey(start);
    case "week":
      start.setDate(start.getDate() - 7);
      return isoWeekKey(start);
    case "month":
      start.setMonth(start.getMonth() - 1);
      return monthKey(start);
    case "year":
      start.setFullYear(start.getFullYear() - 1);
      return yearKey(start);
  }
}

export function periodLabel(level: ChronicleLevel, key: string): string {
  const d = parsePeriodKey(level, key);
  switch (level) {
    case "hour":
      return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    case "day":
      return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
    case "week":
      return `Week ${key.split("-W")[1]}`;
    case "month":
      return d.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    case "year":
      return key;
  }
}

export function addDays(d: Date, days: number): Date {
  const copy = new Date(d);
  copy.setDate(copy.getDate() + days);
  return copy;
}

export function startOfDay(d: Date = new Date()): Date {
  const copy = new Date(d);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

export function startOfWeek(d: Date = new Date()): Date {
  const copy = startOfDay(d);
  const day = copy.getDay() || 7;
  copy.setDate(copy.getDate() - day + 1);
  return copy;
}

export function startOfMonth(d: Date = new Date()): Date {
  const copy = startOfDay(d);
  copy.setDate(1);
  return copy;
}

export function timeLabel(ts: number, withDate = false): string {
  const d = new Date(ts * 1000);
  if (withDate) {
    return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

export function durationLabel(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h}h ${rest}m` : `${h}h`;
}
