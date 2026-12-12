export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFn = (level: LogLevel, message: string, meta?: unknown) => void;

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function threshold(): number {
  const raw = (process.env.SEEN_LOG ?? process.env.KOI_LOG ?? "info").toLowerCase();
  return LEVELS[raw as LogLevel] ?? LEVELS.info;
}

export function createLogger(scope: string): LogFn {
  const min = threshold();
  return (level, message, meta) => {
    if (LEVELS[level] < min) return;
    const ts = new Date().toISOString();
    const base = `${ts} ${level.toUpperCase().padEnd(5)} ${scope}: ${message}`;
    const line = meta === undefined ? base : `${base} ${safeMeta(meta)}`;
    const stream = level === "error" || level === "warn" ? console.error : console.log;
    stream(line);
  };
}

function safeMeta(meta: unknown): string {
  if (meta instanceof Error) return meta.message;
  try {
    const json = JSON.stringify(meta);
    return json.length > 2000 ? `${json.slice(0, 2000)}…` : json;
  } catch {
    return String(meta);
  }
}
