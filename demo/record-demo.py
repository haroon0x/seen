#!/usr/bin/env python3
"""Record a short Seen terminal demo as an asciinema cast (v2).

Runs a real interactive bash session under a PTY (100x32), types the demo
commands with short pauses between them, and records every byte the shell
prints into demo/demo.cast with timestamps. Nothing is fabricated: the cast
contains exactly what each command printed.

A fresh SEEN_HOME is created under /tmp for each run and deleted afterwards.
Only demo.cast is kept. Before the session starts, an "effective-port" file
holding a currently free local port is written into that temp home, so that
`seen status` reads the demo database instead of talking to any unrelated
Seen daemon that happens to be running on the default port.
"""

import codecs
import fcntl
import json
import os
import pty
import select
import shutil
import signal
import socket
import struct
import sys
import tempfile
import termios
import time
from pathlib import Path

DEMO_DIR = Path(__file__).resolve().parent
REPO_ROOT = DEMO_DIR.parent
CAST_PATH = DEMO_DIR / "demo.cast"

WIDTH = 100
HEIGHT = 32
PAUSE_SECONDS = 0.7
SECRET_ENV_VARS = (
    "SEEN_LLM_API_KEY",
    "KOI_LLM_API_KEY",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
)


class RecordingStopped(Exception):
    """Raised by the signal handler so the cast is finalized on Ctrl-C."""


def pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def demo_commands(temp_home: str):
    return [
        (f"bun scripts/seed-demo.ts --home {temp_home}", 40),
        (f"export SEEN_HOME={temp_home}", 10),
        ("bun src/cli.ts status", 20),
        ("bun src/cli.ts search Harborlight | head -n 12", 20),
        ('timeout 20 bun src/cli.ts ask "What was the Slack chart bug?"', 30),
        ("bun src/cli.ts doctor | head -n 15", 20),
    ]


class Recorder:
    def __init__(self, fd: int, out, start: float):
        self.fd = fd
        self.out = out
        self.start = start
        self.decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
        self.since_send = ""
        self.eof = False
        self.event_count = 0
        self.last_elapsed = 0.0

    def record(self, text: str) -> None:
        if not text:
            return
        elapsed = time.monotonic() - self.start
        self.last_elapsed = elapsed
        self.event_count += 1
        line = json.dumps([round(elapsed, 6), "o", text], ensure_ascii=False)
        self.out.write(line + "\n")
        self.out.flush()

    @staticmethod
    def prompt_at_end(text: str) -> bool:
        if not text.endswith("$ "):
            return False
        line_start = max(text.rfind("\n"), text.rfind("\r"))
        last_line = text[line_start + 1 :]
        return len(last_line) <= 120

    def pump(self, timeout: float, stop_at_prompt: bool = False) -> bool:
        """Read PTY output for up to timeout seconds, recording as we go."""
        deadline = time.monotonic() + timeout
        while not self.eof:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            ready, _, _ = select.select([self.fd], [], [], min(0.1, remaining))
            if not ready:
                continue
            try:
                chunk = os.read(self.fd, 4096)
            except OSError:
                self.eof = True
                break
            if not chunk:
                self.eof = True
                break
            text = self.decoder.decode(chunk)
            self.since_send += text
            self.record(text)
            if stop_at_prompt and self.prompt_at_end(self.since_send):
                return True
        return stop_at_prompt and self.prompt_at_end(self.since_send)


def spawn_shell(temp_home: str):
    master, slave = pty.openpty()
    winsize = struct.pack("HHHH", HEIGHT, WIDTH, 0, 0)
    fcntl.ioctl(slave, termios.TIOCSWINSZ, winsize)

    env = dict(os.environ)
    env["TERM"] = "xterm-256color"
    env["SHELL"] = "/bin/bash"
    env["PS1"] = "$ "
    env["PROMPT_COMMAND"] = ""
    env["COLUMNS"] = str(WIDTH)
    env["LINES"] = str(HEIGHT)
    env.pop("SEEN_HOME", None)
    env.pop("KOI_HOME", None)
    for name in SECRET_ENV_VARS:
        env.pop(name, None)

    pid = os.fork()
    if pid == 0:
        # Child: new session, slave as controlling terminal, then exec bash.
        os.close(master)
        os.setsid()
        fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
        os.dup2(slave, 0)
        os.dup2(slave, 1)
        os.dup2(slave, 2)
        if slave > 2:
            os.close(slave)
        os.chdir(REPO_ROOT)
        os.execve("/bin/bash", ["/bin/bash", "--norc", "-i"], env)
        os._exit(127)

    os.close(slave)
    return pid, master


def stop_child(pid: int) -> None:
    try:
        done, _ = os.waitpid(pid, os.WNOHANG)
        if done == pid:
            return
    except ChildProcessError:
        return
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    deadline = time.monotonic() + 3.0
    while time.monotonic() < deadline:
        try:
            done, _ = os.waitpid(pid, os.WNOHANG)
        except ChildProcessError:
            return
        if done == pid:
            return
        time.sleep(0.05)
    try:
        os.kill(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    try:
        os.waitpid(pid, 0)
    except ChildProcessError:
        pass


def token_in_cast(temp_home: Path) -> bool:
    token_path = temp_home / "api-token"
    if not token_path.exists():
        return False
    token = token_path.read_text(encoding="utf-8").strip()
    if not token:
        return False
    seen = ""
    for line in CAST_PATH.read_text(encoding="utf-8").splitlines()[1:]:
        line = line.strip()
        if not line:
            continue
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        if len(event) == 3 and event[1] == "o":
            seen += str(event[2])
    return token in seen


def main() -> int:
    DEMO_DIR.mkdir(parents=True, exist_ok=True)
    temp_home = Path(tempfile.mkdtemp(prefix="seen-demo-", dir="/tmp"))
    exit_code = 0
    recorder = None
    child_pid = None
    master_fd = None
    stopped = False

    def on_signal(signum, frame):
        raise RecordingStopped()

    old_int = signal.signal(signal.SIGINT, on_signal)
    old_term = signal.signal(signal.SIGTERM, on_signal)

    try:
        # Pin status to a free port so it reads the demo database locally.
        (temp_home / "effective-port").write_text(
            f"{pick_free_port()}\n", encoding="utf-8"
        )

        start = time.monotonic()
        header = {
            "version": 2,
            "width": WIDTH,
            "height": HEIGHT,
            "timestamp": int(time.time()),
            "env": {"TERM": "xterm-256color", "SHELL": "/bin/bash"},
        }
        with CAST_PATH.open("w", encoding="utf-8") as out:
            out.write(json.dumps(header, ensure_ascii=False) + "\n")
            out.flush()

            child_pid, master_fd = spawn_shell(str(temp_home))
            recorder = Recorder(master_fd, out, start)

            if not recorder.pump(10, stop_at_prompt=True):
                print("warning: initial shell prompt not seen", file=sys.stderr)

            commands = demo_commands(str(temp_home))
            for index, (command, timeout) in enumerate(commands):
                recorder.since_send = ""
                os.write(master_fd, (command + "\n").encode("utf-8"))
                if not recorder.pump(timeout, stop_at_prompt=True):
                    print(
                        f"warning: prompt not seen within {timeout}s "
                        f"after command {index + 1}",
                        file=sys.stderr,
                    )
                    if recorder.eof:
                        break
                is_last = index == len(commands) - 1
                recorder.pump(0.5 if is_last else PAUSE_SECONDS)
    except RecordingStopped:
        stopped = True
        exit_code = 130
        print("recording stopped by signal; partial cast kept", file=sys.stderr)
    finally:
        signal.signal(signal.SIGINT, old_int)
        signal.signal(signal.SIGTERM, old_term)
        if child_pid is not None:
            stop_child(child_pid)
        if master_fd is not None:
            try:
                os.close(master_fd)
            except OSError:
                pass

    leaked = False
    try:
        leaked = token_in_cast(temp_home)
    finally:
        shutil.rmtree(temp_home, ignore_errors=True)

    duration = recorder.last_elapsed if recorder is not None else 0.0
    events = recorder.event_count if recorder is not None else 0
    size = CAST_PATH.stat().st_size if CAST_PATH.exists() else 0
    print(f"cast: {CAST_PATH}")
    print(f"duration: {duration:.1f}s")
    print(f"size: {size} bytes")
    print(f"events: {events}")
    print(f"temp home removed: {not temp_home.exists()}")
    print(f"api token in cast: {'YES (FAIL)' if leaked else 'no'}")
    if leaked:
        exit_code = 1
    if stopped:
        exit_code = 130
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
