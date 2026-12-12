import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, resolve, sep } from "node:path";
import { spawn } from "node:child_process";
import { errorResponse, jsonResponse, safeEqual } from "./api/http";
import { handleApi } from "./api/routes";
import type { ApiState } from "./api/state";
import { ensureHome, homeDir, isLlmConfigured, loadConfig, readToken, tokenPath, writeEffectivePort, type SeenConfig } from "./config";
import { closeDb, openDb } from "./db";
import { createLogger } from "./core/logger";
import { createLLM } from "./llm";
import { startScheduler } from "./derive/scheduler";
import { publicSettings } from "./config";
import { nowSec } from "./core/util";

export interface SeenServerOptions {
  port?: number;
  hostname?: string;
  openBrowser?: boolean;
  noScheduler?: boolean;
}

export interface SeenServerHandle {
  url: string;
  port: number;
  db: ReturnType<typeof openDb>;
  getConfig(): SeenConfig;
  stop(): Promise<void>;
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "0.0.0.0"]);

function hostnameOf(host: string): string | null {
  try {
    return new URL(`http://${host}`).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return null;
  }
}

function validateHost(req: Request): Response | null {
  const host = req.headers.get("host");
  if (!host) return jsonResponse({ error: { code: "bad_host", message: "Missing Host header" } }, { status: 400 });
  const name = hostnameOf(host);
  if (!name || !LOOPBACK.has(name)) {
    return jsonResponse({ error: { code: "forbidden_host", message: "Seen only answers on loopback" } }, { status: 403 });
  }
  return null;
}

function validateOrigin(req: Request): Response | null {
  const origin = req.headers.get("origin");
  if (!origin) return null;
  if (origin === "null") {
    return jsonResponse({ error: { code: "forbidden_origin", message: "Origin not allowed" } }, { status: 403 });
  }
  try {
    const name = new URL(origin).hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (!LOOPBACK.has(name)) {
      return jsonResponse({ error: { code: "forbidden_origin", message: "Origin not allowed" } }, { status: 403 });
    }
  } catch {
    return jsonResponse({ error: { code: "forbidden_origin", message: "Origin not allowed" } }, { status: 403 });
  }
  return null;
}

function validateAuth(req: Request, token: string, pathname: string): Response | null {
  if (pathname === "/api/health") return null;
  const header = req.headers.get("authorization");
  const supplied = header?.toLowerCase().startsWith("bearer ")
    ? header.slice(7).trim()
    : (req.headers.get("x-seen-token") ?? req.headers.get("x-koi-token") ?? "").trim();
  if (!supplied || !safeEqual(supplied, token)) {
    return jsonResponse(
      { error: { code: "unauthorized", message: "Missing or invalid Seen token" } },
      { status: 401, headers: { "www-authenticate": "Bearer" } },
    );
  }
  return null;
}

function webRoot(): string {
  // Packaged binaries put web-dist beside the executable. In a checkout,
  // src/server.ts sits one level below the repo root, so the
  // import.meta.dir candidate (the original repo layout) applies in dev.
  // process.execPath is
  // the Bun binary under `bun src/cli.ts` and the standalone file when
  // compiled, so the executable candidates simply miss in dev.
  const exeDir = dirname(resolve(process.execPath || import.meta.dir));
  const candidates = [
    join(exeDir, "web-dist"),
    resolve(exeDir, "..", "web-dist"),
    resolve(import.meta.dir, "..", "web-dist"),
    resolve(process.cwd(), "web-dist"),
  ];
  for (const candidate of candidates) {
    if (existsSync(join(candidate, "index.html"))) return candidate;
  }
  return resolve(import.meta.dir, "..", "web-dist");
}

function securityHeaders(html = false): Record<string, string> {
  const headers: Record<string, string> = {
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "permissions-policy": "camera=(), microphone=(self), geolocation=()",
    "cross-origin-opener-policy": "same-origin",
  };
  if (html) {
    headers["content-security-policy"] =
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
  }
  return headers;
}

function injectBoot(html: string, state: ApiState): string {
  const boot = {
    token: state.token,
    version: publicSettings(state.config).version,
    port: state.port,
    name: state.config.name,
    timezone: publicSettings(state.config).timezone,
    timezoneConfigured: Boolean(state.config.timezone),
    llmConfigured: isLlmConfigured(state.config),
  };
  const json = JSON.stringify(boot).replace(/</g, "\\u003c");
  const tag = `<script>window.__SEEN_BOOT__=${json};</script>`;
  return html.includes("<!--SEEN_BOOT-->") ? html.replace("<!--SEEN_BOOT-->", tag) : html.replace("</head>", `${tag}</head>`);
}

function fallbackHtml(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Seen</title>
<style>body{font:16px/1.5 system-ui;background:#f4efe6;color:#191512;max-width:680px;margin:12vh auto;padding:0 24px}
code{background:#e7ddce;padding:2px 6px;border-radius:4px}pre{background:#191512;color:#f4efe6;padding:16px;border-radius:10px;overflow:auto}</style>
</head><body><h1>Seen</h1><p>The daemon is running, but the web interface has not been built yet.</p>
<pre>cd seen
bun run build
bun run start</pre>
<p>Then reload <a href="/">this page</a>. For development, run <code>bun run dev</code> and open <code>http://localhost:5173</code>.</p>
</body></html>`;
}

function serveStatic(req: Request, url: URL, state: ApiState): Response {
  const root = webRoot();
  const pathname = decodeURIComponent(url.pathname);
  const isAsset = extname(pathname) !== "" && !pathname.endsWith(".html");
  const wantsIndex = pathname === "/" || pathname === "/index.html" || (!isAsset && !pathname.startsWith("/api/"));

  if (wantsIndex) {
    const indexFile = resolve(root, "index.html");
    if (existsSync(indexFile)) {
      const html = injectBoot(readFileSync(indexFile, "utf8"), state);
      return new Response(html, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          ...securityHeaders(true),
        },
      });
    }
    return new Response(fallbackHtml(), {
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...securityHeaders(true) },
    });
  }

  const target = resolve(root, `.${pathname}`);
  if (!target.startsWith(`${root}${sep}`) || !existsSync(target) || !statSync(target).isFile()) {
    return jsonResponse({ error: { code: "not_found", message: "Not found" } }, { status: 404 });
  }
  const headers: Record<string, string> = {
    ...securityHeaders(false),
    "cache-control": pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
  };
  const file = Bun.file(target);
  if (file.type) headers["content-type"] = file.type;
  return new Response(file, { headers });
}

export async function createSeenServer(options: SeenServerOptions = {}): Promise<SeenServerHandle> {
  ensureHome();
  let config = loadConfig();
  if (options.port != null) config = { ...config, port: options.port };
  if (config.timezone) process.env.TZ = config.timezone;

  const log = createLogger("seen");
  const db = openDb();
  const token = readToken();
  const port = config.port;

  let scheduler: ApiState["scheduler"] = null;
  const state: ApiState = {
    db,
    config,
    token,
    port,
    startedAt: nowSec(),
    home: homeDir(),
    llm: createLLM(config),
    scheduler,
    log,
    reload() {
      state.config = loadConfig();
      if (state.config.timezone) process.env.TZ = state.config.timezone;
      state.llm = createLLM(state.config);
      restartScheduler();
    },
  };

  function restartScheduler(): void {
    scheduler?.stop();
    scheduler = null;
    if (options.noScheduler) return;
    try {
      scheduler = startScheduler({ db, config: state.config, llm: state.llm, log });
      state.scheduler = scheduler;
    } catch (error) {
      log("error", "scheduler failed to start", error);
    }
  }

  const server = Bun.serve({
    port,
    hostname: "127.0.0.1",
    development: false,
    maxRequestBodySize: 32 * 1024 * 1024,
    async fetch(req) {
      try {
        const hostError = validateHost(req);
        if (hostError) return hostError;
        const url = new URL(req.url);
        const originError = validateOrigin(req);
        if (originError) return originError;
        if (url.pathname.startsWith("/api/")) {
          const authError = validateAuth(req, token, url.pathname);
          if (authError) return authError;
          return await handleApi(req, url, state);
        }
        if (req.method !== "GET" && req.method !== "HEAD") {
          return jsonResponse({ error: { code: "method_not_allowed", message: "Method not allowed" } }, { status: 405 });
        }
        return serveStatic(req, url, state);
      } catch (error) {
        log("error", "request failed", error);
        return errorResponse(error);
      }
    },
    error(error) {
      log("error", "server error", error);
      return jsonResponse({ error: { code: "internal_error", message: "Internal server error" } }, { status: 500 });
    },
  });

  const actualPort = server.port ?? port;
  state.port = actualPort;
  writeEffectivePort(actualPort);
  restartScheduler();

  const url = `http://localhost:${actualPort}`;
  log("info", `Seen listening on ${url}`);
  log("info", `token: ${token.slice(0, 6)}…${token.slice(-4)} (${tokenPath()})`);

  if (options.openBrowser) openBrowser(url);

  return {
    url,
    port: actualPort,
    db,
    getConfig: () => state.config,
    async stop() {
      scheduler?.stop();
      await server.stop(true);
      closeDb(db);
    },
  };
}


export function openBrowser(url: string): void {
  const platform = process.platform;
  const command = platform === "darwin" ? "open" : platform === "win32" ? "cmd" : "xdg-open";
  const args = platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.unref();
  } catch {
    // opening a browser is best effort
  }
  if (platform === "linux" && existsSync("/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe")) {
    try {
      const child = spawn(
        "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe",
        ["-NoProfile", "-Command", `Start-Process '${url}'`],
        { stdio: "ignore", detached: true },
      );
      child.unref();
    } catch {
      // ignore
    }
  }
}
