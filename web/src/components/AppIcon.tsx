import {
  AppWindow,
  Braces,
  Code2,
  FileText,
  Globe2,
  Mail,
  MessageCircle,
  Music2,
  PenTool,
  Presentation,
  TerminalSquare,
} from "lucide-react";
import { appTone, initials, type Tone } from "../lib/format";
import { cx } from "./primitives";

type IconComponent = typeof AppWindow;

const RULES: Array<[RegExp, IconComponent]> = [
  [/chrome|brave|edge|firefox|safari|arc|opera/i, Globe2],
  [/code|cursor|vscode|zed|sublime|idea|webstorm|nvim|vim/i, Code2],
  [/slack|discord|teams|telegram|whatsapp|signal|messages/i, MessageCircle],
  [/mail|gmail|outlook|thunderbird|proton/i, Mail],
  [/terminal|iterm|warp|powershell|cmd|alacritty|kitty/i, TerminalSquare],
  [/notion|docs|word|pages|obsidian|logseq|notes/i, FileText],
  [/figma|sketch|affinity/i, PenTool],
  [/keynote|powerpoint|slides|pitch/i, Presentation],
  [/spotify|music|apple music/i, Music2],
  [/postman|insomnia/i, Braces],
];

export function appIcon(app: string): IconComponent {
  for (const [pattern, Icon] of RULES) if (pattern.test(app)) return Icon;
  return AppWindow;
}

export function AppIcon({
  app,
  size = 34,
  showLabel = false,
  className,
}: {
  app: string;
  size?: number;
  showLabel?: boolean;
  className?: string;
}) {
  const Icon = appIcon(app);
  const tone: Tone = appTone(app);
  return (
    <span className={cx("app-icon", `tone-${tone}`, className)} title={app} style={{ width: size, height: size }}>
      {Icon ? <Icon size={Math.round(size * 0.46)} strokeWidth={1.6} /> : <span>{initials(app)}</span>}
      {showLabel ? <span className="app-icon-label">{app}</span> : null}
    </span>
  );
}
