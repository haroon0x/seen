# Packaging Seen

Seen ships as one folder per operating system. The folder holds the
compiled program plus the data files it reads from disk. A user downloads
one folder (usually compressed as a `.zip` on Windows or a `.tar.gz` on
Linux), unpacks it, and runs the program inside it. No Bun install and no
source checkout are needed to run a bundle.

## Build the bundles

You need Bun 1.3.14 and the project dependencies installed first:

```bash
bun install
bun scripts/package.ts
```

Run the command from the repo root. On each run the script:

1. Removes `dist/seen-linux-x64/` and `dist/seen-windows-x64/` if they
   exist, so a rerun never mixes old and new files.
2. Builds the web UI into `web-dist/` (the same step as `bun run build`).
3. Compiles the CLI with Bun cross-compilation:
   `bun build src/cli.ts --compile --target=bun-linux-x64` for Linux and
   `--target=bun-windows-x64` for Windows.
4. Copies `web-dist/`, `LICENSE`, and `README.md` beside each binary,
   plus the `agent/windows/` scripts beside the Windows binary.
5. Prints both bundle trees with file sizes.

The `dist/` folder is gitignored. To hand a bundle to someone, compress
the whole folder, not just the binary:

```bash
tar -czf seen-linux-x64.tar.gz -C dist seen-linux-x64
```

On Windows, compress `dist/seen-windows-x64/` as a zip file instead.

## Bundle layout

Linux bundle:

```
seen-linux-x64/
|-- seen                    compiled program, Linux x64
|-- web-dist/
|   |-- index.html
|   |-- assets/             built JavaScript and CSS
|   |-- fonts/
|   `-- seen-mark.svg
|-- LICENSE
`-- README.md
```

Windows bundle:

```
seen-windows-x64/
|-- seen.exe                compiled program, Windows x64
|-- web-dist/
|   |-- index.html
|   |-- assets/             built JavaScript and CSS
|   |-- fonts/
|   `-- seen-mark.svg
|-- agent/
|   `-- windows/
|       |-- capture.ps1     capture agent
|       |-- install.ps1     capture installer
|       |-- lib.ps1
|       |-- preview.ps1
|       `-- README.md
|-- LICENSE
`-- README.md
```

Most of the size is the Bun runtime inside the compiled program. In the
build used to write this file, the Linux binary was 95,058,048 bytes and
the Windows binary was 98,946,048 bytes. The web UI and agent scripts
together are under 1 MB.

## Run a bundle

Linux:

```bash
cd seen-linux-x64
./seen serve --open
```

Windows, in PowerShell:

```powershell
cd seen-windows-x64
.\seen.exe serve --open
```

Either way the daemon creates its home folder on first start (by default
`~/.seen` on Linux) and serves the web UI at `http://localhost:7333`
unless you pass `--port`.

To start Windows capture from a bundle, start the daemon first so the
token file exists, then run the shipped installer with that token:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\agent\windows\install.ps1 -Token "<token>"
```

## Why files ride beside the binary

The compiled program contains the daemon and CLI code, but the web UI is
a folder of static files that the server reads from disk (`index.html`,
the JavaScript and CSS under `assets/`, fonts, and the icon). The server
does not have those files inside the binary, so `web-dist/` must sit
next to it. The same applies to `LICENSE` and `README.md`.

Inside a compiled binary, `import.meta.dir` points at a virtual folder
inside Bun, not at the real folder on disk. The server therefore finds
the web UI by looking, in this order, for the first folder that contains
`index.html`:

1. `web-dist/` beside the executable (`process.execPath` folder)
2. `web-dist/` one level above the executable folder
3. `web-dist/` at the repo root (the dev layout, where `src/server.ts`
   sits one level below the root)
4. `web-dist/` in the current working directory

This keeps `bun src/cli.ts serve` working in a checkout and lets a
packaged binary find its UI from any working directory.

The Windows agent scripts ride beside `seen.exe` for a similar reason.
`seen capture` loads `agent/windows/capture.ps1` from beside the
executable, and `install.ps1` copies the scripts that sit in its own
folder to `%LOCALAPPDATA%\Seen\agent`. Shipping the whole
`agent/windows/` tree keeps both paths working from the bundle.

## Known limits

- This is a folder you unpack and run, not an installer. There is no
  setup program, no uninstaller, and no automatic update.
- The Windows program is not code-signed yet. Windows SmartScreen may
  warn about `seen.exe` on first run. Signing is a follow-up.
- The Linux bundle has no desktop entry, icon, or PATH setup yet. The
  user runs `./seen serve` from the folder. A `.desktop` file is a
  follow-up.
- There is no Linux capture helper yet, so the Linux bundle is the
  daemon and web UI only. You can still post frames to it through the
  ingest endpoint from another source. Capture from the screen works
  on Windows today, through the shipped agent.
- Move or copy the whole folder, not just the binary. The binary alone
  cannot find the web UI, and on Windows it also cannot find the
  capture agent.
- Bundles are x64 only: Linux x64 and Windows x64.
- The Windows binary is built by cross-compilation. It has been checked
  to be a Windows x64 executable file, but it was not run during the
  packaging work here because no Windows machine was available. Test
  `seen.exe help`, `seen.exe serve`, and the capture installer on a
  real Windows machine before a public release.
