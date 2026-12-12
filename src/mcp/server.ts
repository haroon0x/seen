/**
 * Seen's MCP stdio server.
 *
 * Newline-delimited JSON-RPC 2.0 on stdin/stdout. The process reads the local
 * SQLite store directly and read-only, so it works whether or not the Seen
 * daemon is running. Stdout carries protocol frames and nothing else; every
 * log goes to stderr.
 */

import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { dbPath } from "../config";
import type { DB } from "../db";
import { closeDb, openDb } from "../db";
import { MCP_TOOLS, ToolError, callTool, serverInstructions } from "./tools";

const PROTOCOL_VERSION = "2024-11-05";
const SERVER_INFO = { name: "seen", version: "0.1.0" } as const;

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

type JsonRpcId = string | number | null;

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: { code: number; message: string };
}

interface DbState {
  db: DB | null;
  unavailable: string | null;
}

// ---------------------------------------------------------------- utilities

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeId(value: unknown): JsonRpcId {
  return typeof value === "string" || typeof value === "number" ? value : null;
}

/** Diagnostics only, and never stdout: that stream belongs to JSON-RPC. */
function log(level: "debug" | "warn" | "error", message: string): void {
  if (level === "debug" && (process.env.SEEN_LOG ?? process.env.KOI_LOG ?? "").toLowerCase() !== "debug") return;
  process.stderr.write(`${new Date().toISOString()} ${level.toUpperCase()} mcp: ${message}\n`);
}

function resultResponse(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

function errorResponse(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function toolErrorResponse(id: JsonRpcId, message: string): JsonRpcResponse {
  return resultResponse(id, {
    content: [{ type: "text", text: message }],
    isError: true,
  });
}

function send(frame: JsonRpcResponse): void {
  process.stdout.write(`${JSON.stringify(frame)}\n`);
}

// ---------------------------------------------------------------- database

const MISSING_DB_HINT =
  'Start Seen with "seen serve" so it creates the store and begins capturing, then retry. This MCP server only reads an existing database and never creates one.';

/**
 * Open the store once, read-only. A missing, locked or uninitialised database
 * is a reported condition, not a crash: initialize and tools/list still work
 * and tool calls explain the problem.
 */
function openReadonly(): DbState {
  const file = dbPath();
  if (!existsSync(file)) {
    return { db: null, unavailable: `Seen database not found at ${file}. ${MISSING_DB_HINT}` };
  }

  let db: DB | null = null;
  try {
    db = openDb(file, { readonly: true });
    // Match the writer's patience: a checkpoint by the daemon can briefly hold
    // a lock, and a read should wait rather than fail a tool call.
    db.exec("PRAGMA busy_timeout = 5000");
    const probe = db
      .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'frames'")
      .get() as { name?: string } | null;
    if (!probe) {
      closeDb(db);
      return {
        db: null,
        unavailable: `Seen database at ${file} has no frames table, so it is not an initialised Seen store. ${MISSING_DB_HINT}`,
      };
    }
    return { db, unavailable: null };
  } catch (error) {
    if (db) closeDb(db);
    const message = error instanceof Error ? error.message : String(error);
    return {
      db: null,
      unavailable: `Seen database at ${file} could not be opened read-only: ${message}. ${MISSING_DB_HINT}`,
    };
  }
}

// ---------------------------------------------------------------- dispatch

async function handleToolCall(
  id: JsonRpcId,
  params: unknown,
  state: DbState,
): Promise<JsonRpcResponse> {
  if (!isPlainObject(params)) {
    return errorResponse(id, INVALID_PARAMS, "Invalid params: expected an object with name and arguments");
  }
  const name = params.name;
  if (typeof name !== "string" || !name.trim()) {
    return errorResponse(id, INVALID_PARAMS, "Invalid params: name must be a non-empty string");
  }
  if (!MCP_TOOLS.some((tool) => tool.name === name)) {
    return errorResponse(id, INVALID_PARAMS, `Invalid params: unknown tool "${name}"`);
  }
  const args = params.arguments === undefined || params.arguments === null ? {} : params.arguments;
  if (!isPlainObject(args)) {
    return errorResponse(id, INVALID_PARAMS, "Invalid params: arguments must be an object");
  }
  if (!state.db) {
    return toolErrorResponse(id, state.unavailable ?? "Seen database is unavailable.");
  }

  try {
    const value = await callTool(state.db, name, args);
    return resultResponse(id, { content: [{ type: "text", text: JSON.stringify(value) }] });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!(error instanceof ToolError)) log("error", `tool ${name} failed: ${message}`);
    return toolErrorResponse(id, message);
  }
}

async function handleMessage(message: unknown, state: DbState): Promise<JsonRpcResponse | null> {
  if (!isPlainObject(message)) {
    return errorResponse(null, INVALID_REQUEST, "Invalid Request: expected a JSON-RPC object");
  }

  const method = message.method;
  const hasId = Object.prototype.hasOwnProperty.call(message, "id");
  const id = normalizeId(message.id);

  if (typeof method !== "string" || !method) {
    return errorResponse(id, INVALID_REQUEST, "Invalid Request: method must be a non-empty string");
  }

  // A valid method without an id is a notification; JSON-RPC forbids replying.
  if (!hasId) return null;

  switch (method) {
    case "initialize": {
      const params = isPlainObject(message.params) ? message.params : {};
      const requested =
        typeof params.protocolVersion === "string" && params.protocolVersion
          ? params.protocolVersion
          : PROTOCOL_VERSION;
      return resultResponse(id, {
        protocolVersion: requested,
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_INFO.name, version: SERVER_INFO.version },
        instructions: serverInstructions(),
      });
    }

    case "ping":
      return resultResponse(id, {});

    case "tools/list":
      return resultResponse(id, { tools: MCP_TOOLS });

    case "tools/call":
      return handleToolCall(id, message.params, state);

    case "notifications/initialized":
      // Permitted as a request by tolerant clients even though it is normally a
      // notification; answer with an empty result instead of an error.
      return resultResponse(id, {});

    default:
      return errorResponse(id, METHOD_NOT_FOUND, `Method not found: ${method}`);
  }
}

// ---------------------------------------------------------------- stdio loop

/**
 * Serve until stdin closes. Frames are processed in arrival order, so a client
 * that writes several requests at once sees responses in the same order.
 */
export async function runStdioServer(): Promise<void> {
  const state = openReadonly();
  if (state.unavailable) log("warn", state.unavailable);
  else log("debug", `reading ${dbPath()} read-only`);

  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      let message: unknown;
      try {
        message = JSON.parse(trimmed);
      } catch {
        send(errorResponse(null, PARSE_ERROR, "Parse error: invalid JSON"));
        continue;
      }

      const response = await handleMessage(message, state);
      if (response) send(response);
    }
  } finally {
    lines.close();
    if (state.db) {
      try {
        closeDb(state.db);
      } catch {
        // closing a read-only handle must never fail the process
      }
    }
  }
}

if (import.meta.main) {
  runStdioServer().catch((error) => {
    log("error", error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
