"""Seen Linux capture spike (throwaway prototype, not shipped).
Mirrors the Windows CaptureFrame contract with AT-SPI2: foreground
app/window, deduped text, bounds, breadcrumb, browser URL. No
screenshots. Run in a desktop session: python3 spike_capture.py
Stdout: CaptureFrame JSON (content truncated to 500 chars), or a
{"skipped": true, "reason": ...} object. Stderr ends in one summary.
Exits: 0 frame, 1 skipped (no_foreground, password_field,
ax_read_failed, empty), 2 setup failed (remedy text on stderr).
Polling note: AT-SPI has no GetForegroundWindow, so foreground is an
ACTIVE frame, else the frame holding the FOCUSED descendant.
"""
import json, re, sys, time
from urllib.parse import urlparse

MAX_NODES, MAX_DEPTH, MAX_CHARS, MAX_ELEMENTS = 400, 12, 40000, 200
TIME_BUDGET, PREVIEW_CHARS = 5.0, 500
PASSWORD_ROLE_ID, FG_BUDGET, FG_DEPTH = 40, 2000, 8  # 40 = PASSWORD_TEXT
TEXT_ROLES = {"terminal", "document-web", "text", "entry"}
FRAME_ROLES = {"frame", "window", "dialog", "document-frame", "alert"}
BROWSERS = {"firefox", "zen", "librewolf", "chromium", "chrome", "brave", "edge", "vivaldi"}
REMEDY = "gsettings set org.gnome.desktop.interface toolkit-accessibility true"
def load_atspi():  # Lazy import so py_compile passes without the typelib.
    try:
        import gi
        gi.require_version("Atspi", "2.0")
        from gi.repository import Atspi
        return Atspi
    except Exception as exc:
        print("seen linux spike: PyGObject Atspi unavailable (%s: %s)" % (type(exc).__name__, exc), file=sys.stderr)
        print("Install python3-gi and gir1.2-atspi-2.0, then run inside a desktop session.", file=sys.stderr)
        return None

def _call(obj, method, *args, default=None):
    try:
        return getattr(obj, method)(*args)
    except Exception:
        return default
def _unwrap(value):  # Unpack nested Gio variants to a plain value.
    for _ in range(5):
        if isinstance(value, (tuple, list)) and len(value) == 1:
            value = value[0]
        elif hasattr(value, "unpack"):
            try:
                value = value.unpack()
            except Exception:
                break
        else:
            break
    return value
def a11y_enabled_status():
    """org.a11y.Status IsEnabled via the a11y bus, then the GNOME
    toolkit-accessibility schema. True, False or None (unverifiable)."""
    try:
        from gi.repository import Gio
    except Exception:
        return None
    try:
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        got = bus.call_sync("org.a11y.Bus", "/org/a11y/bus", "org.a11y.Bus", "GetAddress", None, None, Gio.DBusCallFlags.NONE, 2000, None)
        address = _unwrap(got)
        if isinstance(address, str) and address:
            conn = Gio.DBusConnection.new_for_address_sync(address, Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None)
            got = conn.call_sync("org.a11y.Status", "/org/a11y/Status", "org.freedesktop.DBus.Properties", "Get", Gio.Variant("(ss)", ["org.a11y.Status", "IsEnabled"]), None, Gio.DBusCallFlags.NONE, 2000, None)
            value = _unwrap(got)
            if isinstance(value, bool):
                return value
    except Exception:
        pass  # Fall through to the gsettings schema check.
    try:
        source = Gio.SettingsSchemaSource.get_default()
        schema = source.lookup("org.gnome.desktop.interface", True) if source else None
        if schema is None:
            return None
        return bool(Gio.Settings.new_full(schema, None, None).get_boolean("toolkit-accessibility"))  # fallthrough
    except Exception:
        return None
def print_remedy(status):
    state = "is disabled" if status is False else "could not be verified (org.a11y.Status IsEnabled)"
    print("seen linux spike: toolkit accessibility %s." % state, file=sys.stderr)
    print("Enable it, then restart the target app (logout and login is safest):", file=sys.stderr)
    print("  " + REMEDY, file=sys.stderr)
    print("On KDE, enable accessibility in System Settings instead.", file=sys.stderr)
def enum_int(value):
    try:
        return int(value)
    except Exception:
        raw = getattr(value, "value", None)
        return raw if isinstance(raw, int) else None
def clean_text(value):
    return "" if value is None else " ".join(str(value).replace("\x00", " ").split())
def node_name(node):
    return clean_text(_call(node, "get_name", default=""))
def node_role_name(node):
    return str(_call(node, "get_role_name", default="") or "").strip().lower()
def node_role_id(node):
    return enum_int(_call(node, "get_role"))
def state_has(node, wanted_name, bit):
    """State set check tolerant of bitmask, enum and string sets."""
    states = _call(node, "get_state_set")
    if isinstance(states, int) and not isinstance(states, bool):
        return bool(states & (1 << bit)) or bool(states & bit)
    try:
        for state in states or []:
            label = "".join(ch for ch in str(getattr(state, "name", None) or state).upper() if ch.isalnum() or ch == "_")
            value = enum_int(state)
            if wanted_name.upper() in label or (value is not None and value in (1 << bit, bit)):
                return True
    except Exception:
        return False
    return False
def get_children(node):
    count = _call(node, "get_child_count", default=0)
    if not isinstance(count, int) or count <= 0:
        return []
    return [c for c in (_call(node, "get_child_at_index", i) for i in range(count)) if c is not None]
def find_foreground(desktop, deadline):
    """Poll the desktop tree, return (app_node, frame_node, visited).

    First frame with ACTIVE state wins. If none appears within the
    search budget, fall back to the frame holding the FOCUSED node.
    """
    visited, focused_candidate = 0, None

    def frame_ancestor(node, app_node):
        current = node
        for _ in range(MAX_DEPTH):
            if node_role_name(current) in FRAME_ROLES:
                return current
            parent = _call(current, "get_parent")
            if parent is None:
                break
            current = parent
        return app_node

    for app_index in range(_call(desktop, "get_child_count", default=0) or 0):
        if visited >= FG_BUDGET or time.monotonic() > deadline:
            break
        app_node = _call(desktop, "get_child_at_index", app_index)
        if app_node is None:
            continue
        stack = [(child, 0) for child in reversed(get_children(app_node))]
        while stack and visited < FG_BUDGET and time.monotonic() <= deadline:
            node, depth = stack.pop()
            visited += 1
            if node_role_name(node) in FRAME_ROLES and state_has(node, "ACTIVE", 1):
                return app_node, node, visited
            if focused_candidate is None and state_has(node, "FOCUSED", 12):
                focused_candidate = (app_node, frame_ancestor(node, app_node))
            if depth < FG_DEPTH:
                stack.extend((child, depth + 1) for child in reversed(get_children(node)))
    if focused_candidate is not None:
        return focused_candidate[0], focused_candidate[1], visited
    return None, None, visited
def read_text_value(node):
    """Capped Text interface read, empty string on any error."""
    count = _call(node, "get_character_count")
    limit = min(MAX_CHARS, count) if isinstance(count, int) and count > 0 else MAX_CHARS
    text = _call(node, "get_text", 0, limit, default="")
    return text if isinstance(text, str) else clean_text(text)
def get_extents(atspi, node):
    """(x, y, width, height) in screen coords, or None."""
    enum = getattr(atspi, "CoordType", None)
    coord = next((getattr(enum, a) for a in ("SCREEN", "ATSPI_COORD_TYPE_SCREEN", "COORD_TYPE_SCREEN") if hasattr(enum, a)), 0) if enum else 0
    result = _call(node, "get_extents", coord)
    try:
        if isinstance(result, (tuple, list)) and len(result) >= 4:
            return tuple(int(result[i]) for i in range(4))
        if result is not None and hasattr(result, "x"):
            return (int(result.x), int(result.y), int(getattr(result, "width", getattr(result, "w", 0))), int(getattr(result, "height", getattr(result, "h", 0))))
    except Exception:
        return None
    return None
def attribute_map(node):
    """Document attributes as lowercase keys, empty dict on error."""
    attrs = _call(node, "get_attributes")
    items = list(attrs.items()) if isinstance(attrs, dict) else [(str(i).split(":", 1)[0], str(i).split(":", 1)[1]) for i in (attrs or []) if ":" in str(i)]
    result = {}
    for key, val in items:
        if isinstance(val, (list, tuple)):
            val = " ".join(str(p) for p in val)
        result[str(key).strip().lower()] = str(val).strip()
    return result
def is_browser_app(app_name):
    normalized = re.sub(r"\.exe$", "", clean_text(app_name).casefold())
    tokens = [tok for tok in re.split(r"[^a-z0-9]+", normalized) if tok]
    return normalized in BROWSERS or any(tok in BROWSERS for tok in tokens)
def normalize_url(raw):
    """Windows ConvertTo-SeenHttpUrl, simplified. None if not http(s)."""
    value = str(raw).strip() if raw is not None else ""
    if not value or len(value) > 4096 or any(ch.isspace() for ch in value):
        return None
    if re.match(r"https?://", value, re.IGNORECASE):
        candidate = value
    elif re.match(r"[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:[0-9]+)?([/?#].*)?$", value, re.IGNORECASE) and re.search(r"\.[a-z]{2,}(:[0-9]+)?([/?#].*)?$", value, re.IGNORECASE):
        candidate = "https://" + value  # bare host, as in the address bar
    else:
        return None
    try:
        parsed = urlparse(candidate)
        host = parsed.hostname
    except Exception:
        return None
    return candidate if parsed.scheme.lower() in ("http", "https") and host else None
def domain_from_url(url):
    try:
        host = (urlparse(url).hostname or "").lower().rstrip(".")
    except Exception:
        return None
    return (host[4:] if host.startswith("www.") else host) or None
def walk_tree(atspi, frame_node, deadline, collect_browser):
    """Stack DFS with the Windows caps. Password nodes are never read.

    A focused password node aborts the whole walk. Any other password
    node is skipped with its subtree, before any name or text read.
    Browser DocURL and URI attributes are collected on document nodes
    during the same walk, sharing its node and time caps.
    """
    lines, seen, elements, doc_urls, uri_urls = [], set(), [], [], []
    focused, chars, node_count = None, 0, 0
    capped = node_capped = timed_out = False

    def add_line(raw):
        nonlocal chars, capped
        text = clean_text(raw)
        if len(text) < 2:
            return
        key = text.casefold()
        if key in seen:
            return
        seen.add(key)
        if capped:
            return
        remaining = MAX_CHARS - chars
        if remaining <= 0:
            capped = True
            return
        if len(text) > remaining:
            text, capped = text[:remaining], True
        lines.append(text)
        chars += len(text) + 1

    stack = [(frame_node, 0, ())]
    while stack:
        if node_count >= MAX_NODES:
            node_capped = True
            break
        if time.monotonic() > deadline:
            timed_out = True
            break
        node, depth, ancestors = stack.pop()
        node_count += 1
        role_name = node_role_name(node)
        if node_role_id(node) == PASSWORD_ROLE_ID or "password" in role_name:
            if state_has(node, "FOCUSED", 12):
                return {"focusedPassword": True, "lines": [], "elements": [], "focused": None, "nodes": node_count, "capped": capped, "nodeCapped": node_capped, "timedOut": timed_out, "docUrls": doc_urls, "uriUrls": uri_urls}
            continue  # Skip this node and its whole subtree.
        name = node_name(node)
        focused_flag = state_has(node, "FOCUSED", 12)
        if focused_flag and focused is None:
            kept = [a for a in ancestors if a and a.casefold() != name.casefold()]
            focused = {"name": name or None, "role": role_name or "unknown", "path": kept[-3:]}
        if collect_browser and "document" in role_name:
            attrs = attribute_map(node)
            if attrs.get("docurl"):
                doc_urls.append(attrs["docurl"])
            for key in ("uri", "url"):
                if attrs.get(key):
                    uri_urls.append(attrs[key])
                    break
        value = ""
        if role_name in TEXT_ROLES:
            value = read_text_value(node)
            parts = value.splitlines()
            for part in parts:
                add_line(part)
            if not parts:
                add_line(name)
        else:
            add_line(name)
        if len(elements) < MAX_ELEMENTS:
            extents = get_extents(atspi, node)
            if extents is not None and extents[2] > 0 and extents[3] > 0:
                elements.append({"index": node_count - 1, "role": role_name or "unknown", "name": name[:500], "value": clean_text(" ".join(value.splitlines()))[:500], "x": extents[0], "y": extents[1], "width": extents[2], "height": extents[3], "depth": depth, "focused": focused_flag, "offscreen": state_has(node, "OFFSCREEN", 17)})
        if depth < MAX_DEPTH:
            child_ancestors = ancestors + (name,)
            for child in reversed(get_children(node)):
                stack.append((child, depth + 1, child_ancestors))
    return {"focusedPassword": False, "lines": lines, "elements": elements, "focused": focused, "nodes": node_count, "capped": capped, "nodeCapped": node_capped, "timedOut": timed_out, "docUrls": doc_urls, "uriUrls": uri_urls}
def pick_browser_url(doc_urls, uri_urls):
    """First normalizable candidate, DocURL first. Prints candidates."""
    candidates = list(doc_urls) + list(uri_urls)
    for candidate in candidates:
        print("seen linux spike: url candidate=%s" % candidate, file=sys.stderr)
    for candidate in candidates:
        url = normalize_url(candidate)
        if url:
            return url, domain_from_url(url)
    return None, None
def summary_line(app, nodes, capped, node_capped, timed_out, element_count, walk_ms, skip_reason):
    flag = lambda v: str(bool(v)).lower()
    return "seen linux spike: app=%s nodes=%d capped=%s nodeCapped=%s timedOut=%s elements=%d walkMs=%d skip=%s" % (app or "unknown", nodes, flag(capped), flag(node_capped), flag(timed_out), element_count, walk_ms, skip_reason or "-")
def emit_skipped(reason, app="", nodes=0, capped=False, node_capped=False, timed_out=False, element_count=0, walk_ms=0):
    payload = {"skipped": True, "reason": reason}
    if app:
        payload["app"] = app
    print(json.dumps(payload, indent=2))
    print(summary_line(app, nodes, capped, node_capped, timed_out, element_count, walk_ms, reason), file=sys.stderr)
    return 1
def main():
    start = time.monotonic()
    deadline = start + TIME_BUDGET
    atspi = load_atspi()
    if atspi is None:
        return 2
    status = a11y_enabled_status()
    if status is not True:
        print_remedy(status)
        return 2
    desktop = _call(atspi, "get_desktop", 0)
    if desktop is None:
        print("seen linux spike: no AT-SPI desktop (registry not responding).", file=sys.stderr)
        print_remedy(None)
        return 2
    app_node, frame_node, searched = find_foreground(desktop, deadline)
    if frame_node is None:
        return emit_skipped("no_foreground", nodes=searched)
    app_name = node_name(app_node) or "unknown"
    walk_start = time.monotonic()
    try:
        result = walk_tree(atspi, frame_node, deadline, is_browser_app(app_name))
    except Exception as exc:
        print("seen linux spike: walk failed (%s: %s)" % (type(exc).__name__, exc), file=sys.stderr)
        return emit_skipped("ax_read_failed", app=app_name, walk_ms=int((time.monotonic() - walk_start) * 1000))
    walk_ms = int((time.monotonic() - walk_start) * 1000)
    common = {"nodes": result["nodes"], "capped": result["capped"], "node_capped": result["nodeCapped"], "timed_out": result["timedOut"], "element_count": len(result["elements"]), "walk_ms": walk_ms}
    if result["focusedPassword"]:
        return emit_skipped("password_field", app=app_name, **common)
    content = "\n".join(result["lines"]).strip()
    if not content:
        return emit_skipped("empty", app=app_name, **common)
    url, domain = pick_browser_url(result["docUrls"], result["uriUrls"]) if is_browser_app(app_name) else (None, None)
    frame = {"app": app_name, "windowTitle": node_name(frame_node), "url": url, "domain": domain, "content": content[:PREVIEW_CHARS], "capturedAt": int(time.time()), "focused": result["focused"], "elements": result["elements"], "source": "linux-atspi-spike", "trust": "untrusted"}
    print(json.dumps(frame, indent=2))
    print(summary_line(app_name, result["nodes"], result["capped"], result["nodeCapped"], result["timedOut"], len(result["elements"]), walk_ms, ""), file=sys.stderr)
    return 0

if __name__ == "__main__":
    sys.exit(main())
