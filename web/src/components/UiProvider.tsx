import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertCircle, CheckCircle2, Info } from "lucide-react";
import { CommandPalette } from "./CommandPalette";
import { FrameDrawer } from "./FrameDrawer";
import { SeenMark } from "./SeenMark";
import { cx } from "./primitives";

type ToastTone = "neutral" | "success" | "error";

interface Toast {
  id: number;
  message: string;
  tone: ToastTone;
}

export interface OpenFrameOptions {
  /** Evidence text the drawer's canvas should highlight, e.g. a wiki fact. */
  highlightText?: string;
}

interface FrameTarget {
  id: string;
  highlightText?: string;
}

interface UiContextValue {
  toast: (message: string, tone?: ToastTone) => void;
  openFrame: (id: string, options?: OpenFrameOptions) => void;
  openPalette: () => void;
}

const UiContext = createContext<UiContextValue | null>(null);

export function useUi(): UiContextValue {
  const ctx = useContext(UiContext);
  if (!ctx) throw new Error("useUi must be used inside UiProvider");
  return ctx;
}

export function UiProvider({ children }: { children: ReactNode }) {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [frameTarget, setFrameTarget] = useState<FrameTarget | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);

  const toast = useCallback((message: string, tone: ToastTone = "neutral") => {
    const id = nextId.current++;
    setToasts((current) => [...current.slice(-3), { id, message, tone }]);
    window.setTimeout(() => {
      setToasts((current) => current.filter((item) => item.id !== id));
    }, 4200);
  }, []);

  const openFrame = useCallback((id: string, options?: OpenFrameOptions) => {
    const highlightText = options?.highlightText?.trim();
    setFrameTarget(highlightText ? { id, highlightText } : { id });
  }, []);

  const openPalette = useCallback(() => setPaletteOpen(true), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      } else if (event.key === "/" && !typing) {
        event.preventDefault();
        setPaletteOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <UiContext.Provider value={{ toast, openFrame, openPalette }}>
      {children}
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} onOpenFrame={openFrame} />
      <FrameDrawer
        frameId={frameTarget?.id ?? null}
        highlightText={frameTarget?.highlightText}
        onClose={() => setFrameTarget(null)}
        onNotify={toast}
      />
      <div className="toast-stack" aria-live="polite">
        {toasts.map((item) => (
          <div key={item.id} className={cx("toast", `toast-${item.tone}`)}>
            {item.tone === "success" ? (
              <CheckCircle2 size={16} strokeWidth={1.6} />
            ) : item.tone === "error" ? (
              <AlertCircle size={16} strokeWidth={1.6} />
            ) : (
              <Info size={16} strokeWidth={1.6} />
            )}
            <span>{item.message}</span>
          </div>
        ))}
      </div>
    </UiContext.Provider>
  );
}

export function Splash({ message = "waking up" }: { message?: string }) {
  return (
    <div className="splash">
      <div className="splash-mark" style={{ background: "#fbf8f2", borderRadius: 999, padding: 6, display: "inline-flex" }}>
        <img src="/mascot-head.png" alt="" width={64} height={64} style={{ borderRadius: 999 }} />
      </div>
      <div className="splash-word">seen</div>
      <div className="splash-status">{message}</div>
    </div>
  );
}

export function BootError({ error }: { error: Error }) {
  return (
    <div className="splash">
      <div className="splash-mark is-error">
        <SeenMark size={54} />
      </div>
      <div className="splash-word">seen</div>
      <p className="splash-error">The daemon is not answering.</p>
      <p className="splash-hint">{error.message}</p>
      <p className="splash-hint">
        Start it with <code>bun run start</code> in <code>seen/</code>, then reload.
      </p>
      <button type="button" className="btn btn-outline btn-sm" onClick={() => window.location.reload()}>
        Reload
      </button>
    </div>
  );
}
