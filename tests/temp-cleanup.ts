/**
 * Shared temp home cleanup for tests.
 *
 * On Windows a SQLite file cannot be removed while its handle is open, and
 * Bun 1.3.x close() (closeDb calls db.close() with no argument) does not
 * finalize every prepared statement: statements past the query cache limit
 * and statements from prepare() stay outstanding until GC collects them.
 * That leaves the connection as a zombie holding the WAL files, so the
 * rmSync after closeDb fails with EBUSY on Windows. A forced GC after the
 * close lets those statements finalize, the zombie connection finishes
 * closing, and the temp home can be removed.
 */

import { rmSync } from "node:fs";
import { closeDb, type DB } from "../src/db";

function collectOutstandingSqliteStatements(): void {
  if (process.platform !== "win32") return;
  if (typeof Bun === "undefined" || typeof Bun.gc !== "function") return;
  Bun.gc(true);
}

/** Close a test database, let outstanding statements finalize, then remove its temp home. */
export function closeDbAndRemoveTempHome(db: DB, home: string): void {
  closeDb(db);
  collectOutstandingSqliteStatements();
  rmSync(home, { recursive: true, force: true });
}

/**
 * Remove a temp home whose database was already closed by its owner (for
 * example a server handle whose stop() closes its internal database).
 */
export function removeTempHome(home: string): void {
  collectOutstandingSqliteStatements();
  rmSync(home, { recursive: true, force: true });
}
