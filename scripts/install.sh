#!/usr/bin/env bash
# Seen installer for Linux.
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/haroon0x/seen/main/scripts/install.sh | bash
#
# Or download this file, then run:
#   bash install.sh
#
# What this script does:
#   1. Asks the GitHub API for the latest release of haroon0x/seen.
#   2. Downloads the release asset whose name ends with linux-x64.tar.gz.
#   3. Removes any old copy in ${XDG_DATA_HOME:-$HOME/.local/share}/seen, then extracts the new copy there.
#   4. Links the binary at $HOME/.local/bin/seen.
#   5. Runs seen help to check that the downloaded program starts.
#
# Requirements: Linux, curl, and tar. python3 is used if it is present to read
# the GitHub API reply. grep and sed are used as a fallback if python3 is not present.
#
# Note on macOS: no macOS binary is built by scripts/package.ts yet, so this
# script stops on macOS instead of installing the Linux binary, which would not run there.
# The bash code avoids newer bash features, so the parsing parts also work in the older bash shipped on macOS.

set -eu

prog="seen-install"
api_url="https://api.github.com/repos/haroon0x/seen/releases/latest"

os_name=$(uname -s)
case "$os_name" in
  Linux)
    ;;
  Darwin)
    echo "$prog: error: a macOS build is not shipped yet." >&2
    echo "$prog: this script downloads the Linux build (seen-...-linux-x64.tar.gz), which does not run on macOS." >&2
    echo "$prog: stopping before download. Use a Linux computer to install the current Linux build." >&2
    exit 1
    ;;
  *)
    echo "$prog: error: unsupported operating system '$os_name'. This installer is for Linux." >&2
    exit 1
    ;;
esac

if [ -z "${HOME:-}" ]; then
  echo "$prog: error: HOME is not set, so the install folder cannot be worked out." >&2
  exit 1
fi

if ! command -v curl >/dev/null 2>&1; then
  echo "$prog: error: curl is required but was not found in PATH. Install curl, then run this script again." >&2
  exit 1
fi

if ! command -v tar >/dev/null 2>&1; then
  echo "$prog: error: tar is required but was not found in PATH. Install tar, then run this script again." >&2
  exit 1
fi

install_dir="${XDG_DATA_HOME:-$HOME/.local/share}/seen"
bin_dir="$HOME/.local/bin"
binary_path="$install_dir/seen"
link_path="$bin_dir/seen"

if [ -z "$install_dir" ] || [ "$install_dir" = "/" ] || [ "$install_dir" = "$HOME" ]; then
  echo "$prog: error: refusing to use an unexpected install folder '$install_dir'." >&2
  exit 1
fi

tmp_dir=$(mktemp -d)
trap 'rm -rf "$tmp_dir"' EXIT

echo "$prog: asking GitHub for the latest release..."
if ! api_json=$(curl -fsSL -H "Accept: application/vnd.github+json" -H "User-Agent: seen-installer" "$api_url"); then
  echo "$prog: error: could not get the latest release info from the GitHub API. Check your internet connection, then run this script again." >&2
  exit 1
fi

if [ -z "$api_json" ]; then
  echo "$prog: error: the GitHub API reply was empty. Check your internet connection, then run this script again." >&2
  exit 1
fi

download_url=""
if command -v python3 >/dev/null 2>&1; then
  if ! download_url=$(printf '%s' "$api_json" | python3 -c '
import json
import sys

try:
    data = json.load(sys.stdin)
except Exception as exc:
    sys.stderr.write("seen-install: could not read the GitHub API reply as JSON: %s\n" % exc)
    sys.exit(1)

for asset in data.get("assets", []):
    name = asset.get("name", "")
    if name.endswith("linux-x64.tar.gz"):
        print(asset.get("browser_download_url", ""))
        break
else:
    sys.exit(1)
'); then
    echo "$prog: error: python3 could not read the GitHub API reply. Run this script again, or report the error output above." >&2
    exit 1
  fi
else
  download_url=$(printf '%s\n' "$api_json" | grep -E -o '"browser_download_url"[[:space:]]*:[[:space:]]*"[^"]*linux-x64\.tar\.gz"' | head -n 1 | sed 's/.*:[[:space:]]*"//; s/"$//')
fi

if [ -z "$download_url" ]; then
  echo "$prog: error: the latest release has no file ending with linux-x64.tar.gz. The release may be incomplete. Check https://github.com/haroon0x/seen/releases/latest and try again later." >&2
  exit 1
fi

archive_path="$tmp_dir/seen-linux-x64.tar.gz"
echo "$prog: downloading $download_url"
if ! curl -fsSL -o "$archive_path" "$download_url"; then
  echo "$prog: error: download failed. Check your internet connection, then run this script again." >&2
  exit 1
fi

if [ ! -s "$archive_path" ]; then
  echo "$prog: error: download finished but the downloaded file is empty. Run this script again." >&2
  exit 1
fi

echo "$prog: installing to $install_dir"
if [ -L "$install_dir" ]; then
  rm -f "$install_dir"
elif [ -e "$install_dir" ]; then
  rm -rf "$install_dir"
fi
mkdir -p "$install_dir"

if ! tar -xzf "$archive_path" -C "$install_dir"; then
  echo "$prog: error: could not extract the downloaded file into $install_dir. The file may be damaged. Run this script again." >&2
  exit 1
fi

# The release tar.gz puts seen at the top level. This step also handles an
# archive that has one top level folder, so older layouts still install.
if [ ! -f "$binary_path" ] && [ -f "$install_dir/seen-linux-x64/seen" ]; then
  nested_dir="$install_dir/seen-linux-x64"
  find "$nested_dir" -mindepth 1 -maxdepth 1 -exec mv -f {} "$install_dir/" \;
  rmdir "$nested_dir"
fi

if [ ! -f "$binary_path" ]; then
  echo "$prog: error: the extracted files do not contain seen in $install_dir. The downloaded file may be damaged or may have the wrong layout. Run this script again." >&2
  exit 1
fi
chmod +x "$binary_path"

mkdir -p "$bin_dir"
if ! ln -sf "$binary_path" "$link_path"; then
  echo "$prog: error: could not create the link $link_path. The program is installed at $binary_path, so run it by that full path." >&2
  exit 1
fi

path_has_bin_dir=0
case ":$PATH:" in
  *":$bin_dir:"*)
    path_has_bin_dir=1
    ;;
esac

echo "$prog: running smoke check: $binary_path help"
if ! "$binary_path" help; then
  echo "$prog: error: smoke check failed. seen help did not run correctly. Files are in $install_dir, but the program did not start correctly." >&2
  exit 1
fi

echo
echo "$prog: Seen is installed."
echo "  folder: $install_dir"
echo "  program: $binary_path"
echo "  link: $link_path"
echo
echo "Next steps:"
if [ "$path_has_bin_dir" -eq 1 ]; then
  echo "  Run: seen help"
  echo "  Run: seen serve"
  echo "  seen serve starts the Seen daemon and web UI and prints the local address."
else
  echo "  $bin_dir is not on your PATH in this shell yet."
  echo "  For now, run: $binary_path help"
  echo "  To use the short name seen in new terminals, add this line to your shell startup file (for example ~/.bashrc or ~/.zshrc):"
  echo "    export PATH=\"$HOME/.local/bin:\$PATH\""
  echo "  Then open a new terminal and run: seen serve"
  echo "  seen serve starts the Seen daemon and web UI and prints the local address."
fi
echo
echo "Note: the Linux capture agent is not shipped yet. This download includes the daemon and UI only, so screen capture is not available in this Linux package yet."
