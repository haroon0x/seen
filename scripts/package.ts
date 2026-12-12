#!/usr/bin/env bun
// Build the web UI, compile the CLI to standalone binaries with Bun, and
// copy the data files each binary needs beside it into dist/.
//
// Run from the repo root:
//   bun scripts/package.ts
//
// Output (cleaned and rebuilt on every run):
//   dist/seen-linux-x64/    seen (Linux x64), web-dist/, LICENSE, README.md
//   dist/seen-windows-x64/  seen.exe (Windows x64), web-dist/,
//                           agent/windows/, LICENSE, README.md
//
// Prerequisites: dependencies installed (`bun install`). The web build
// runs through Vite, so it needs node_modules present.

import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const distDir = join(root, "dist");
const linuxDir = join(distDir, "seen-linux-x64");
const windowsDir = join(distDir, "seen-windows-x64");
const linuxBin = join(linuxDir, "seen");
const windowsBin = join(windowsDir, "seen.exe");

function fail(message: string): never {
  console.error(`package: error: ${message}`);
  process.exit(1);
}

function run(label: string, command: string, args: string[]): void {
  console.log(`package: ${label}`);
  console.log(`package:   ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit" });
  if (result.error) {
    fail(`${label} could not start (${result.error.message}). Is Bun on PATH?`);
  }
  if (result.status !== 0) {
    fail(`${label} failed with exit code ${result.status ?? "unknown"}.`);
  }
}

function copyRequired(from: string, to: string, label: string): void {
  if (!existsSync(from)) fail(`${label} not found at ${from}`);
  cpSync(from, to, { recursive: true });
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB"];
  let value = bytes;
  let unit = "B";
  for (const next of units) {
    if (value < 1024) break;
    value /= 1024;
    unit = next;
  }
  return `${value.toFixed(1)} ${unit} (${bytes.toLocaleString("en-US")} bytes)`;
}

function printTree(dir: string): void {
  const files: string[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.push(full);
    }
  };
  walk(dir);
  files.sort();
  console.log(`${dir}/`);
  let total = 0;
  for (const file of files) {
    const size = statSync(file).size;
    total += size;
    const relative = file.slice(dir.length + 1);
    console.log(`  ${relative}  ${formatSize(size)}`);
  }
  console.log(`  total  ${formatSize(total)}`);
}

// Start from a clean copy of the two bundle folders. This only removes
// folders this script owns under dist/.
for (const dir of [linuxDir, windowsDir]) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
}

// 1. Build the web UI into web-dist/.
run("building the web UI (bun run build)", "bun", ["run", "build"]);
const webDist = join(root, "web-dist");
if (!existsSync(join(webDist, "index.html"))) {
  fail(`web build did not produce ${join(webDist, "index.html")}`);
}

// 2. Compile the CLI to standalone binaries. Bun cross-compiles with
// --target=bun-<os>-<arch> when --compile is set (checked against
// `bun build --help` on Bun 1.3.14).
const cliEntry = join(root, "src", "cli.ts");
run("compiling the Linux binary", "bun", [
  "build",
  cliEntry,
  "--compile",
  "--target=bun-linux-x64",
  `--outfile=${linuxBin}`,
]);
run("compiling the Windows binary", "bun", [
  "build",
  cliEntry,
  "--compile",
  "--target=bun-windows-x64",
  `--outfile=${windowsBin}`,
]);
if (!existsSync(linuxBin)) fail(`Linux binary missing at ${linuxBin}`);
if (!existsSync(windowsBin)) fail(`Windows binary missing at ${windowsBin}`);
chmodSync(linuxBin, 0o755);

// 3. Copy the data files each binary needs beside it.
for (const bundleDir of [linuxDir, windowsDir]) {
  copyRequired(webDist, join(bundleDir, "web-dist"), "web-dist/");
  copyRequired(join(root, "LICENSE"), join(bundleDir, "LICENSE"), "LICENSE");
  copyRequired(join(root, "README.md"), join(bundleDir, "README.md"), "README.md");
}

// The Windows capture installer (install.ps1) copies its sibling scripts
// from its own folder, and `seen capture` loads capture.ps1 from
// agent/windows/ beside the executable. Ship the whole agent/windows
// tree so both keep working from the bundle.
copyRequired(
  join(root, "agent", "windows"),
  join(windowsDir, "agent", "windows"),
  "agent/windows/",
);

// 4. Print the final tree with file sizes.
console.log("package: done. Bundle contents:");
printTree(linuxDir);
printTree(windowsDir);
console.log("package: bundles are in dist/seen-linux-x64 and dist/seen-windows-x64.");
