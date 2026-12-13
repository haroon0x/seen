/**
 * Bootstrap and health are the only unauthenticated surface that matters for
 * the local UI. Bootstrap used to leak the bearer token; the web app gets its
 * token from the server-injected HTML boot object, so the JSON endpoint no
 * longer needs to be open.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSeenServer, type SeenServerHandle } from "../src/server";
import { removeTempHome } from "./temp-cleanup";

let home: string;
let server: SeenServerHandle;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "seen-auth-test-"));
  process.env.SEEN_HOME = home;
  server = await createSeenServer({ port: 0, noScheduler: true, openBrowser: false });
});

afterEach(async () => {
  await server.stop();
  if (process.env.SEEN_HOME === home) delete process.env.SEEN_HOME;
  removeTempHome(home);
});

describe("local API auth", () => {
  it("allows health without a token", async () => {
    const response = await fetch(`${server.url}/api/health`);
    expect(response.status).toBe(200);
  });

  it("does not leak the bearer token through /api/bootstrap", async () => {
    const response = await fetch(`${server.url}/api/bootstrap`);
    expect(response.status).toBe(401);
    const body = (await response.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe("unauthorized");
  });

  it("returns bootstrap to a token holder", async () => {
    const token = readTokenForTest(server);
    const response = await fetch(`${server.url}/api/bootstrap`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { token?: string };
    expect(body.token).toBe(token);
  });
});

function readTokenForTest(handle: SeenServerHandle): string {
  // The token file is created by the server's home initialization.
  const { readFileSync } = require("node:fs") as typeof import("node:fs");
  return readFileSync(join(home, "api-token"), "utf8").trim();
}
