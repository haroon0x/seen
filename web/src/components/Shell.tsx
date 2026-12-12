import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import {
  Clock3,
  Command,
  LayoutDashboard,
  MessageSquareText,
  Moon,
  Network,
  Search,
  Settings2,
  Sun,
} from "lucide-react";
import type { CaptureStatus, SeenBoot } from "@shared/types";
import { useApi, useTheme } from "../lib/hooks";
import { relative } from "../lib/format";
import { useUi } from "./UiProvider";
import { SeenWordmark } from "./SeenMark";
import { Kbd, cx } from "./primitives";

const NAV = [
  { to: "/", label: "Today", icon: LayoutDashboard, end: true },
  { to: "/ask", label: "Ask", icon: MessageSquareText },
  { to: "/timeline", label: "Timeline", icon: Clock3 },
  { to: "/wiki", label: "Wiki", icon: Network },
  { to: "/search", label: "Search", icon: Search },
];

const TITLES: Record<string, string> = {
  "/": "Today",
  "/ask": "Ask Seen",
  "/timeline": "Timeline",
  "/wiki": "Wiki",
  "/search": "Search",
  "/settings": "Settings",
};

export function Shell({ boot }: { boot: SeenBoot }) {
  const { theme, toggle } = useTheme();
  const { openPalette } = useUi();
  const location = useLocation();
  const navigate = useNavigate();
  const title = TITLES[location.pathname] ?? (location.pathname.startsWith("/wiki/") ? "Wiki" : "Seen");

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <NavLink to="/" aria-label="Seen home">
            <SeenWordmark />
          </NavLink>
        </div>

        <nav className="nav" aria-label="Primary">
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) => cx("nav-item", isActive && "is-active")}
            >
              <item.icon size={18} strokeWidth={1.45} />
              <span>{item.label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-foot">
          <CapturePill />
          <NavLink to="/settings" className={({ isActive }) => cx("nav-item nav-settings", isActive && "is-active")}>
            <Settings2 size={18} strokeWidth={1.45} />
            <span>Settings</span>
          </NavLink>
          <div className="sidebar-version">
            <span className="local-dot" /> local only · v{boot.version}
          </div>
        </div>
      </aside>

      <div className="main-column">
        <header className="topbar">
          <div className="topbar-left">
            <span className="topbar-title">{title}</span>
            <span className="topbar-date">
              {new Date().toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}
            </span>
          </div>
          <div className="topbar-actions">
            <button type="button" className="search-trigger" onClick={openPalette}>
              <Search size={15} strokeWidth={1.5} />
              <span>Search memory</span>
              <Kbd>
                {/Mac|iPhone|iPad/.test(navigator.platform) ? <Command size={10} strokeWidth={1.6} /> : "ctrl"} K
              </Kbd>
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={toggle}
              aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
              title={theme === "dark" ? "Light theme" : "Dark theme"}
            >
              {theme === "dark" ? <Sun size={17} strokeWidth={1.5} /> : <Moon size={17} strokeWidth={1.5} />}
            </button>
            <button
              type="button"
              className="avatar"
              onClick={() => navigate("/settings")}
              aria-label="Settings"
              title="Settings"
            >
              {(boot.name || "you").slice(0, 1).toUpperCase()}
            </button>
          </div>
        </header>

        <main className="app-main">
          <Outlet />
        </main>
      </div>

      <nav className="mobile-nav" aria-label="Mobile">
        {NAV.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            className={({ isActive }) => cx("mobile-nav-item", isActive && "is-active")}
          >
            <item.icon size={19} strokeWidth={1.45} />
            <span>{item.label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

function CapturePill() {
  const { data } = useApi<CaptureStatus>("/api/capture/status", [], 20000);
  const status = data;
  const last = status?.lastFrameAt ?? null;
  const now = Math.floor(Date.now() / 1000);
  const live = last != null && now - last < 120;
  const paused = status?.paused ?? false;
  const state = paused ? "paused" : live ? "capturing" : "waiting";
  return (
    <NavLink to="/settings" className={cx("capture-pill", `is-${state}`)} title={last ? `last frame ${relative(last)}` : "no frames yet"}>
      <span className="capture-dot" />
      <span className="capture-copy">
        <strong>{state}</strong>
        <em>{last ? relative(last) : "no frames yet"}</em>
      </span>
    </NavLink>
  );
}
