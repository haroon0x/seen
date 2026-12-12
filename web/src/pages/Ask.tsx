import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowUp,
  Loader2,
  MessageSquareText,
  Mic,
  PanelRight,
  Plus,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  Wrench,
  X,
} from "lucide-react";
import type {
  ChatEvent,
  ChatThread,
  ChatToolTrace,
  ChatTurn,
  ChatUsage,
  PublicSettings,
  VoiceSettings,
  VoiceStatus,
} from "@shared/types";
import { api, saveSettings, streamChat } from "../lib/api";
import { useApi, useAutoResizeTextarea } from "../lib/hooks";
import { clock, relative, truncate } from "../lib/format";
import { formatClipDuration, useSpeech, useVoiceInput, type VoicePhase } from "../lib/voice";
import { useUi } from "../components/UiProvider";
import { Markdown } from "../components/Markdown";
import { Badge, Button, Kbd, Skeleton, cx } from "../components/primitives";

interface DisplayTurn {
  turnId: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  model?: string | null;
  tools?: ChatToolTrace[];
  streaming?: boolean;
  failed?: boolean;
}

interface ActiveTool {
  name: string;
  startedAt: number;
}

const SUGGESTIONS = ["What was I doing an hour ago?", "Summarize what I did today in three lines."];

const VOICE_DEFAULTS: VoiceSettings = { enabled: true, autoSend: true, speakReplies: false, hexCliPath: "" };

export function Ask() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { toast, openFrame } = useUi();
  const initialQuery = params.get("q") ?? "";
  const initialThread = params.get("thread") ?? null;

  const [messages, setMessages] = useState<DisplayTurn[]>([]);
  const [threadId, setThreadId] = useState<string | null>(initialThread);
  const [threadTitle, setThreadTitle] = useState<string>("New conversation");
  const [input, setInput] = useState(initialQuery);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeTool, setActiveTool] = useState<ActiveTool | null>(null);
  const [usage, setUsage] = useState<ChatUsage | null>(null);
  const [railOpen, setRailOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(true);
  const [speakingTurnId, setSpeakingTurnId] = useState<string | null>(null);
  const [voiceSettings, setVoiceSettings] = useState<VoiceSettings>(VOICE_DEFAULTS);
  const abortRef = useRef<AbortController | null>(null);
  const autoSent = useRef(false);
  const lastSentRef = useRef("");
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useAutoResizeTextarea(input);

  const threads = useApi<ChatThread[]>("/api/threads", [], 20000);
  const settings = useApi<PublicSettings>("/api/settings");
  const voiceStatus = useApi<VoiceStatus>("/api/voice/status", [], 30000);
  const modelReady = settings.data?.llm.configured ?? false;

  const speech = useSpeech();
  const phaseRef = useRef<VoicePhase>("idle");
  const streamingRef = useRef(false);
  const voiceSettingsRef = useRef(voiceSettings);
  const beginVoiceRef = useRef<() => void>(() => {});

  voiceSettingsRef.current = voiceSettings;
  streamingRef.current = streaming;

  useEffect(() => {
    const fromSettings = settings.data?.voice;
    if (fromSettings) setVoiceSettings({ ...VOICE_DEFAULTS, ...fromSettings });
  }, [settings.data]);

  const voice = useVoiceInput({
    onTranscript(text: string, meta) {
      const clean = text.trim();
      if (!clean) {
        toast("Hex could not hear any words. Try again.", "neutral");
        return;
      }
      if (voiceSettingsRef.current.autoSend && !streamingRef.current) {
        toast(meta.model ? `heard you · ${meta.model}` : `heard you · ${Math.round(meta.ms)}ms`, "success");
        void send(clean);
      } else {
        setInput(clean);
        requestAnimationFrame(() => textareaRef.current?.focus());
        toast(
          streamingRef.current
            ? "Transcript added to the composer while Seen is answering."
            : "Transcript added to the composer.",
          "neutral",
        );
      }
    },
    onError(message: string) {
      toast(message, "error");
    },
  });
  phaseRef.current = voice.phase;

  const beginVoice = () => {
    if (!voice.supported) {
      toast("This browser cannot record audio. Type your question instead.", "error");
      return;
    }
    const latest = phaseRef.current;
    if (latest === "idle") {
      if (!voiceSettings.enabled) {
        toast("Voice input is turned off in Seen settings.", "neutral");
        return;
      }
      const status = voiceStatus.data;
      if (status && !status.available) {
        toast(voiceUnavailableMessage(status), "neutral");
        voiceStatus.reload();
        return;
      }
    }
    voice.toggle();
  };
  beginVoiceRef.current = beginVoice;

  const updateVoiceSettings = async (patch: Partial<VoiceSettings>) => {
    const previous = voiceSettings;
    setVoiceSettings((current) => ({ ...current, ...patch }));
    try {
      await saveSettings({ voice: patch });
      settings.reload();
    } catch (err) {
      setVoiceSettings(previous);
      toast(err instanceof Error ? err.message : "could not save voice settings", "error");
    }
  };

  const toggleSpeakReplies = () => {
    const next = !voiceSettings.speakReplies;
    if (!next) {
      stopSpeaking();
    }
    void updateVoiceSettings({ speakReplies: next });
  };

  const stopSpeaking = () => {
    speech.stop();
    setSpeakingTurnId(null);
  };

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!event.ctrlKey || !event.shiftKey) return;
      if (event.code !== "Space" && event.key !== " ") return;
      event.preventDefault();
      if (event.repeat) return;
      beginVoiceRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!initialThread || (initialThread === threadId && messages.length)) return;
    loadThread(initialThread);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialThread]);

  useEffect(() => {
    if (!initialQuery || autoSent.current || streaming) return;
    autoSent.current = true;
    void send(initialQuery);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQuery]);

  useEffect(() => {
    const node = bottomRef.current;
    if (node) node.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, streaming, activeTool]);

  async function loadThread(id: string) {
    if (phaseRef.current !== "idle") voice.cancel();
    stopSpeaking();
    try {
      const data = await api<{ thread: ChatThread; turns: ChatTurn[] }>(`/api/threads/${encodeURIComponent(id)}`);
      setThreadId(data.thread.threadId);
      setThreadTitle(data.thread.title);
      setMessages(
        data.turns
          .filter((turn) => turn.role !== "system")
          .map((turn) => ({
            turnId: turn.turnId,
            role: turn.role as "user" | "assistant",
            content: turn.content,
            createdAt: turn.createdAt,
            model: turn.model,
            tools: turn.toolCalls,
          })),
      );
      setUsage(null);
      setError(null);
    } catch (err) {
      toast(err instanceof Error ? err.message : "could not load that thread", "error");
    }
  }

  async function send(raw?: string) {
    const message = (raw ?? input).trim();
    if (!message || streaming) return;
    lastSentRef.current = message;
    if (phaseRef.current === "recording" || phaseRef.current === "starting") voice.cancel();
    stopSpeaking();
    setInput((current) => (raw !== undefined && current.trim() !== message ? current : ""));
    setError(null);
    setUsage(null);
    const localUserId = `local_user_${Date.now()}`;
    const localAssistantId = `local_assistant_${Date.now()}`;
    const now = Math.floor(Date.now() / 1000);
    setMessages((current) => [
      ...current,
      { turnId: localUserId, role: "user", content: message, createdAt: now },
      { turnId: localAssistantId, role: "assistant", content: "", createdAt: now, streaming: true, tools: [] },
    ]);
    setStreaming(true);
    const controller = new AbortController();
    abortRef.current = controller;
    let assistantId = localAssistantId;
    let currentTools: ChatToolTrace[] = [];

    const updateAssistant = (patch: Partial<DisplayTurn>) => {
      setMessages((current) => current.map((turn) => (turn.turnId === assistantId ? { ...turn, ...patch } : turn)));
    };

    try {
      await streamChat(
        { message, threadId },
        {
          onEvent(event: ChatEvent) {
            if (event.type === "start") {
              setThreadId(event.threadId);
              setThreadTitle((title) => (title === "New conversation" ? truncate(message, 56) : title));
              replaceParams(event.threadId);
            } else if (event.type === "delta") {
              setMessages((current) =>
                current.map((turn) =>
                  turn.turnId === assistantId ? { ...turn, content: turn.content + event.text } : turn,
                ),
              );
            } else if (event.type === "tool") {
              if (event.status === "start") {
                setActiveTool({ name: event.name, startedAt: performance.now() });
              } else {
                setActiveTool(null);
                currentTools = [
                  ...currentTools,
                  {
                    name: event.name,
                    args: event.args,
                    ok: event.status !== "error",
                    ms: event.ms ?? 0,
                    preview: event.preview,
                  },
                ];
                updateAssistant({ tools: currentTools });
              }
            } else if (event.type === "usage") {
              setUsage(event.usage);
            } else if (event.type === "done") {
              setActiveTool(null);
              assistantId = event.message.turnId;
              setMessages((current) =>
                current.map((turn) =>
                  turn.turnId === localAssistantId
                    ? {
                        turnId: event.message.turnId,
                        role: "assistant",
                        content: event.message.content,
                        createdAt: event.message.createdAt,
                        model: event.message.model,
                        tools: event.message.toolCalls ?? currentTools,
                      }
                    : turn,
                ),
              );
              setThreadId(event.thread.threadId);
              setThreadTitle(event.thread.title);
              replaceParams(event.thread.threadId);
              threads.reload();
              if (speech.supported && voiceSettingsRef.current.speakReplies && event.message.content.trim()) {
                setSpeakingTurnId(event.message.turnId);
                speech.speak(event.message.content, () => setSpeakingTurnId(null));
              }
            } else if (event.type === "error") {
              setError(event.message);
              updateAssistant({ streaming: false, failed: true });
            }
          },
          onError(err) {
            setError(err.message);
            updateAssistant({ streaming: false, failed: true });
          },
        },
        controller.signal,
      );
    } finally {
      setStreaming(false);
      setActiveTool(null);
      abortRef.current = null;
      setMessages((current) => current.map((turn) => (turn.streaming ? { ...turn, streaming: false } : turn)));
    }
  }

  function replaceParams(id: string) {
    const next = new URLSearchParams(params);
    next.delete("q");
    next.set("thread", id);
    setParams(next, { replace: true });
  }

  function newChat() {
    abortRef.current?.abort();
    if (phaseRef.current !== "idle") voice.cancel();
    stopSpeaking();
    setMessages([]);
    setThreadId(null);
    setThreadTitle("New conversation");
    setInput("");
    setError(null);
    setUsage(null);
    autoSent.current = false;
    setParams({}, { replace: true });
    textareaRef.current?.focus();
  }

  async function removeThread(id: string) {
    try {
      await api(`/api/threads/${encodeURIComponent(id)}`, { method: "DELETE" });
      threads.reload();
      if (id === threadId) newChat();
      toast("conversation deleted");
    } catch (err) {
      toast(err instanceof Error ? err.message : "could not delete", "error");
    }
  }

  const handleSpeakTurn = useCallback(
    (turnId: string, text: string) => {
      if (!speech.supported) return;
      if (speakingTurnId === turnId) {
        speech.stop();
        setSpeakingTurnId(null);
        return;
      }
      setSpeakingTurnId(turnId);
      speech.speak(text, () => setSpeakingTurnId(null));
    },
    [speech, speakingTurnId],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  };

  const lastAssistant = [...messages].reverse().find((turn) => turn.role === "assistant");
  const lastTools = lastAssistant?.tools ?? [];
  const voiceView = voiceStatusView(voiceStatus.data, voiceStatus.loading, Boolean(voiceStatus.error));
  const micLabel =
    voice.phase === "recording"
      ? "Stop recording and transcribe"
      : voice.phase === "starting"
        ? "Cancel microphone request"
        : voice.phase === "transcribing"
          ? "Cancel transcription"
          : "Start voice input";

  return (
    <div className={cx("ask-page", railOpen && "rail-open", !contextOpen && "context-closed")}>
      <aside className="thread-rail">
        <div className="thread-rail-head">
          <Button variant="soft" size="sm" icon={<Plus size={15} strokeWidth={1.6} />} onClick={newChat} className="new-thread">
            new conversation
          </Button>
        </div>
        <div className="thread-list">
          {threads.loading && !threads.data ? (
            <>
              <Skeleton className="sk-thread" />
              <Skeleton className="sk-thread" />
              <Skeleton className="sk-thread" />
            </>
          ) : threads.data?.length ? (
            threads.data.map((thread) => (
              <div key={thread.threadId} className={cx("thread-item", thread.threadId === threadId && "is-active")}>
                <button
                  type="button"
                  className="thread-open"
                  onClick={() => {
                    setRailOpen(false);
                    navigate(`/ask?thread=${encodeURIComponent(thread.threadId)}`);
                    loadThread(thread.threadId);
                  }}
                >
                  <span className="thread-title">{thread.title}</span>
                  <span className="thread-meta">{relative(thread.updatedAt)}</span>
                </button>
                <button type="button" className="thread-delete" aria-label="Delete conversation" onClick={() => removeThread(thread.threadId)}>
                  <Trash2 size={13} strokeWidth={1.5} />
                </button>
              </div>
            ))
          ) : (
            <p className="rail-empty">No conversations yet.</p>
          )}
        </div>
        <div className="thread-rail-foot">
          <div className={cx("model-pill", modelReady ? "is-ready" : "is-local")}>
            <span />
            {modelReady ? settings.data?.llm.chatModel : "local recall"}
          </div>
          <Button variant="ghost" size="sm" icon={<Settings2 size={14} strokeWidth={1.5} />} onClick={() => navigate("/settings#model")}>
            model
          </Button>
        </div>
      </aside>

      <section className="chat-panel">
        <header className="chat-head">
          <button type="button" className="icon-btn mobile-rail-toggle" onClick={() => setRailOpen((open) => !open)} aria-label="Conversations">
            <MessageSquareText size={18} strokeWidth={1.5} />
          </button>
          <div className="chat-title">
            <h1>{threadTitle}</h1>
            <span className="muted small">{threadId ? `thread · ${threadId.slice(-6)}` : "new thread"}</span>
          </div>
          <div className="chat-head-actions">
            {usage ? (
              <span className="usage-chip" title="tokens for the last answer">
                {usage.inputTokens} in · {usage.outputTokens} out
              </span>
            ) : null}
            <button
              type="button"
              className={cx("icon-btn", "speak-toggle", voiceSettings.speakReplies && speech.supported && "is-on")}
              onClick={toggleSpeakReplies}
              aria-pressed={voiceSettings.speakReplies && speech.supported}
              aria-label={speech.supported ? "Read replies aloud" : "This browser cannot read replies aloud"}
              title={
                !speech.supported
                  ? "This browser cannot read replies aloud"
                  : voiceSettings.speakReplies
                    ? "Replies are read aloud · click to mute"
                    : "Read replies aloud"
              }
              disabled={!speech.supported}
            >
              {voiceSettings.speakReplies && speech.supported ? (
                <Volume2 size={17} strokeWidth={1.5} />
              ) : (
                <VolumeX size={17} strokeWidth={1.5} />
              )}
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setContextOpen((open) => !open)}
              aria-label="Toggle evidence panel"
              title="Evidence"
            >
              <PanelRight size={17} strokeWidth={1.5} />
            </button>
          </div>
        </header>

        {!modelReady ? (
          <div className="local-banner">
            <Sparkles size={15} strokeWidth={1.5} />
            <span>Local recall only. Connect a model to reason.</span>
            <Button variant="ghost" size="sm" onClick={() => navigate("/settings#model")}>
              connect a model
            </Button>
          </div>
        ) : null}

        <div className="chat-scroll">
          {messages.length === 0 ? (
            <div className="chat-empty">
              <div className="chat-empty-mark" style={{ background: "#fbf8f2" }}>
                <img src="/mascot-head.png" alt="" width={40} height={40} style={{ borderRadius: 12 }} />
              </div>
              <h2 className="display">What should I remember?</h2>

              <div className="suggestion-grid">
                {SUGGESTIONS.map((suggestion) => (
                  <button key={suggestion} type="button" className="suggestion" onClick={() => void send(suggestion)}>
                    <ArrowUp size={13} strokeWidth={1.6} />
                    {suggestion}
                  </button>
                ))}
              </div>

              {voice.supported && voiceStatus.data?.available ? (
                <VoiceInvite
                  supported={voice.supported}
                  enabled={voiceSettings.enabled}
                  phase={voice.phase}
                  level={voice.level}
                  elapsedMs={voice.elapsedMs}
                  status={voiceStatus.data}
                  autoSend={voiceSettings.autoSend}
                  speakReplies={voiceSettings.speakReplies}
                  speechSupported={speech.supported}
                  onToggle={beginVoice}
                  onRetryStatus={() => voiceStatus.reload()}
                  onToggleAutoSend={() => void updateVoiceSettings({ autoSend: !voiceSettings.autoSend })}
                  onToggleSpeak={toggleSpeakReplies}
                  view={voiceView}
                />
              ) : null}
            </div>
          ) : (
            <div className="messages">
              {messages.map((turn) => (
                <Message
                  key={turn.turnId}
                  turn={turn}
                  speechSupported={speech.supported}
                  speakingTurnId={speakingTurnId}
                  onSpeak={handleSpeakTurn}
                  onOpenFrame={openFrame}
                />
              ))}
              {activeTool ? (
                <div className="tool-live">
                  <span className="tool-spinner" />
                  reading <strong>{prettyTool(activeTool.name)}</strong>…
                </div>
              ) : null}
              {error ? (
                <div className="chat-error">
                  {error}
                  <span className="chat-error-actions">
                    <button
                      type="button"
                      onClick={() => {
                        if (lastSentRef.current) void send(lastSentRef.current);
                      }}
                      disabled={streaming || !lastSentRef.current}
                    >
                      retry
                    </button>
                    <button type="button" onClick={() => setError(null)}>dismiss</button>
                  </span>
                </div>
              ) : null}
              <div ref={bottomRef} />
            </div>
          )}
        </div>

        <div className="composer-wrap">
          {voice.phase !== "idle" ? (
            <RecorderStrip
              phase={voice.phase}
              level={voice.level}
              elapsedMs={voice.elapsedMs}
              onStop={voice.stop}
              onCancel={voice.cancel}
            />
          ) : null}
          <div className={cx("composer", voice.phase === "recording" && "is-listening")}>
            <textarea
              ref={textareaRef}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={onKeyDown}
              placeholder={
                voice.phase === "recording"
                  ? "Listening…"
                  : modelReady
                    ? "Ask Seen anything about your screen…"
                    : "Ask what Seen remembers…"
              }
              rows={1}
              spellCheck={false}
              aria-label="Message Seen"
            />
            <button
              type="button"
              className={cx(
                "composer-mic",
                voice.phase === "recording" && "is-recording",
                voice.phase === "starting" && "is-waiting",
                voice.busy && "is-busy",
                (voice.phase === "recording" || voice.phase === "starting") && "is-active",
              )}
              aria-label={micLabel}
              aria-pressed={voice.phase === "recording"}
              title={
                voice.supported
                  ? voice.phase === "recording"
                    ? "Stop and transcribe"
                    : "Record a question · Ctrl+Shift+Space"
                  : "This browser cannot record audio"
              }
              onClick={beginVoice}
              disabled={!voice.supported}
            >
              {voice.phase === "recording" ? (
                <Square size={13} strokeWidth={1.8} fill="currentColor" />
              ) : voice.busy ? (
                <Loader2 className="icon spin" size={16} />
              ) : (
                <Mic size={17} strokeWidth={1.7} />
              )}
            </button>
            {streaming ? (
              <button type="button" className="composer-send is-stop" aria-label="Stop" onClick={() => abortRef.current?.abort()}>
                <Square size={14} strokeWidth={1.8} fill="currentColor" />
              </button>
            ) : (
              <button type="button" className="composer-send" aria-label="Send" onClick={() => void send()} disabled={!input.trim()}>
                <ArrowUp size={18} strokeWidth={1.8} />
              </button>
            )}
          </div>
          <div className="composer-hint">
            <span className="composer-keys">
              {voice.supported ? (
                <>
                  <Mic size={11} strokeWidth={1.7} />
                  <Kbd>Ctrl</Kbd>+<Kbd>Shift</Kbd>+<Kbd>Space</Kbd>
                  <span className="hint-sep">·</span>
                </>
              ) : null}
              <Kbd>↵</Kbd> send
            </span>
            <span className="composer-hint-right">
              {voice.supported ? (
                <button
                  type="button"
                  className={cx("hint-chip", voiceSettings.autoSend && "is-on")}
                  aria-pressed={voiceSettings.autoSend}
                  onClick={() => void updateVoiceSettings({ autoSend: !voiceSettings.autoSend })}
                  title="When a transcript is ready, send it immediately instead of filling the composer"
                >
                  auto-send
                </button>
              ) : null}
            </span>
          </div>
        </div>
      </section>

      <aside className="context-rail">
        <div className="context-head">
          <span className="eyebrow">evidence</span>
          <Badge tone={modelReady ? "sage" : "muted"}>{modelReady ? "tool grounded" : "local"}</Badge>
        </div>
        {lastTools.length ? (
          <div className="trace-list">
            {lastTools.map((tool, index) => (
              <div key={`${tool.name}-${index}`} className="trace">
                <div className="trace-head">
                  <Wrench size={13} strokeWidth={1.5} />
                  <strong>{prettyTool(tool.name)}</strong>
                  <span className={tool.ok ? "trace-ok" : "trace-fail"}>{tool.ok ? `${tool.ms}ms` : "failed"}</span>
                </div>
                {tool.preview ? <p>{tool.preview}</p> : null}
              </div>
            ))}
          </div>
        ) : (
          <div className="context-empty">
            <Wrench size={18} strokeWidth={1.3} />
            <p>No tool steps yet.</p>
          </div>
        )}
        <div className="context-note">
          <strong>{modelReady ? settings.data?.llm.chatModel : "no model"}</strong>
        </div>
      </aside>

      <button type="button" className="rail-scrim" aria-label="Close conversations" onClick={() => setRailOpen(false)} />
    </div>
  );
}

// ------------------------------------------------------------------ voice UI

interface VoiceInviteProps {
  supported: boolean;
  enabled: boolean;
  phase: VoicePhase;
  level: number;
  elapsedMs: number;
  status: VoiceStatus | null;
  autoSend: boolean;
  speakReplies: boolean;
  speechSupported: boolean;
  view: { label: string; tone: "ready" | "idle" | "warn" };
  onToggle: () => void;
  onRetryStatus: () => void;
  onToggleAutoSend: () => void;
  onToggleSpeak: () => void;
}

function VoiceInvite({
  supported,
  enabled,
  phase,
  level,
  elapsedMs,
  status,
  autoSend,
  speakReplies,
  speechSupported,
  view,
  onToggle,
  onRetryStatus,
  onToggleAutoSend,
  onToggleSpeak,
}: VoiceInviteProps) {
  const recording = phase === "recording";
  const starting = phase === "starting";
  const transcribing = phase === "transcribing";
  const canRecord = supported && enabled;
  const subline = starting
    ? "waiting for microphone permission…"
    : !supported
      ? "This browser can't record. Type instead."
      : !enabled
        ? "Voice is off in settings."
        : null;

  return (
    <div className={cx("voice-invite", recording && "is-recording", !canRecord && "is-off")}>
      <button
        type="button"
        className="voice-invite-main"
        onClick={onToggle}
        disabled={!supported || starting}
        aria-label={recording ? "Stop recording and transcribe" : "Record a question by voice"}
        aria-pressed={recording}
        title={supported ? "Click or press Ctrl+Shift+Space to talk" : "This browser cannot record audio"}
      >
        <span className="voice-invite-orb">
          {recording ? (
            <Square size={20} strokeWidth={1.8} fill="currentColor" />
          ) : transcribing ? (
            <Loader2 className="icon spin" size={22} />
          ) : (
            <Mic size={22} strokeWidth={1.5} />
          )}
        </span>
        <span className="voice-invite-copy">
          {recording ? <span className="voice-invite-kicker">listening</span> : null}
          {transcribing ? <span className="voice-invite-kicker">transcribing</span> : null}
          <strong className="display">
            {recording ? formatClipDuration(elapsedMs) : transcribing ? "Writing it down…" : "Ask Seen out loud"}
          </strong>
          {subline ? <span className="voice-invite-sub">{subline}</span> : null}
        </span>
        {recording ? (
          <LevelMeter level={level} />
        ) : (
          <span className="voice-invite-key" aria-hidden="true">
            <Kbd>Ctrl</Kbd>
            <span>+</span>
            <Kbd>Shift</Kbd>
            <span>+</span>
            <Kbd>Space</Kbd>
          </span>
        )}
      </button>
      <div className="voice-invite-foot">
        <span className={cx("voice-status", `is-${view.tone}`)}>
          <span className="voice-status-dot" />
          {view.label}
        </span>
        {status && !status.available ? (
          <button type="button" className="voice-retry" onClick={onRetryStatus}>
            check again
          </button>
        ) : null}
        <span className="voice-invite-foot-actions">
          <button
            type="button"
            role="switch"
            aria-checked={autoSend}
            className={cx("voice-chip", autoSend && "is-on")}
            onClick={onToggleAutoSend}
            title={autoSend ? "A transcript is sent as soon as it is ready" : "A transcript fills the composer for review"}
          >
            {autoSend ? "send on stop" : "review first"}
          </button>
          <button
            type="button"
            role="switch"
            aria-checked={speakReplies && speechSupported}
            className={cx("voice-chip", speakReplies && speechSupported && "is-on")}
            onClick={onToggleSpeak}
            disabled={!speechSupported}
            title={speechSupported ? "Read assistant replies out loud" : "This browser cannot speak replies"}
          >
            {speakReplies && speechSupported ? "speaks replies" : "silent replies"}
          </button>
        </span>
      </div>
    </div>
  );
}

function RecorderStrip({
  phase,
  level,
  elapsedMs,
  onStop,
  onCancel,
}: {
  phase: VoicePhase;
  level: number;
  elapsedMs: number;
  onStop: () => void;
  onCancel: () => void;
}) {
  const recording = phase === "recording";
  const starting = phase === "starting";
  const transcribing = phase === "transcribing";
  return (
    <div className={cx("recorder", recording && "is-recording", transcribing && "is-transcribing")} role="status" aria-live="polite">
      <span className={cx("rec-dot", (starting || transcribing) && "is-quiet")} />
      <span className="rec-time">{formatClipDuration(elapsedMs)}</span>
      {starting || transcribing ? (
        <Loader2 className="icon spin" size={13} />
      ) : (
        <LevelMeter level={level} compact />
      )}
      <span className="rec-actions">
        {recording ? (
          <button type="button" className="rec-stop" onClick={onStop} title="Stop and transcribe">
            <Square size={10} strokeWidth={1.8} fill="currentColor" /> Stop
          </button>
        ) : null}
        <button
          type="button"
          className="rec-cancel"
          onClick={onCancel}
          aria-label={transcribing ? "Cancel transcription" : starting ? "Cancel microphone request" : "Cancel recording"}
          title={transcribing ? "Cancel transcription" : "Cancel"}
        >
          <X size={14} strokeWidth={1.7} />
        </button>
      </span>
    </div>
  );
}

function LevelMeter({ level, compact = false }: { level: number; compact?: boolean }) {
  const bars = compact ? 12 : 18;
  return (
    <span className={cx("level-meter", compact && "is-compact")} aria-hidden="true">
      {Array.from({ length: bars }, (_, index) => {
        const factor = 0.28 + 0.72 * Math.abs(Math.sin((index + 1) * 1.9));
        const height = Math.max(8, Math.round(Math.min(1, level) * factor * 100));
        return <span key={index} style={{ height: `${height}%` }} />;
      })}
    </span>
  );
}

function voiceStatusView(
  status: VoiceStatus | null,
  loading: boolean,
  errored: boolean,
): { label: string; tone: "ready" | "idle" | "warn" } {
  if (status?.available) {
    const model = status.model?.name || status.model?.id || "local model";
    return { label: `Hex · ${model}`, tone: "ready" };
  }
  if (loading && !status) return { label: "checking Hex…", tone: "idle" };
  if (status && !status.available) {
    return { label: "Hex unavailable", tone: "warn" };
  }
  if (errored) {
    return { label: "Hex status unavailable", tone: "warn" };
  }
  return { label: "checking Hex…", tone: "idle" };
}

function voiceUnavailableMessage(status: VoiceStatus | null): string {
  switch (status?.error) {
    case "hex_not_found":
      return "Hex was not found. Install Hex or point Seen at it in Settings.";
    case "hex_unavailable":
      return "Hex is installed but not answering. Open Hex once, then check again.";
    case null:
    case undefined:
      return "Voice is unavailable right now. You can type instead.";
    default:
      return `Voice is unavailable (${status?.error ?? "unknown"}). You can type instead.`;
  }
}

function Message({
  turn,
  speechSupported,
  speakingTurnId,
  onSpeak,
  onOpenFrame,
}: {
  turn: DisplayTurn;
  speechSupported: boolean;
  speakingTurnId: string | null;
  onSpeak: (turnId: string, text: string) => void;
  onOpenFrame: (id: string) => void;
}) {
  if (turn.role === "user") {
    return (
      <div className="message message-user">
        <div className="bubble bubble-user">{turn.content}</div>
        <span className="message-time">{clock(turn.createdAt)}</span>
      </div>
    );
  }
  const parts = turn.content.split(/\s*\|\|\|\s*/).filter((part) => part.trim() !== "");
  const visibleTools = turn.tools ?? [];
  const speaking = speakingTurnId === turn.turnId;
  const evidenceFrameId =
    visibleTools
      .map((tool) => {
        const value = tool.args?.frameId ?? tool.args?.id;
        return typeof value === "string" && value ? value : null;
      })
      .find((value): value is string => Boolean(value)) ?? null;
  return (
    <div className="message message-assistant">
      <div className="assistant-avatar">
        <span className="seen-dot" />
      </div>
      <div className="assistant-body">
        {visibleTools.length ? (
          <div className="inline-tools">
            {visibleTools.slice(0, 4).map((tool, index) => (
              <span key={`${tool.name}-${index}`} className="inline-tool">
                <Wrench size={11} strokeWidth={1.5} />
                {prettyTool(tool.name)}
              </span>
            ))}
          </div>
        ) : null}
        {turn.content ? (
          parts.length > 1 ? (
            <div className="bubble-stack">
              {parts.map((part, index) => (
                <div key={index} className="bubble bubble-assistant">
                  <Markdown text={part} />
                </div>
              ))}
            </div>
          ) : (
            <div className="bubble bubble-assistant">
              <Markdown text={turn.content} />
            </div>
          )
        ) : turn.streaming ? (
          <div className="bubble bubble-assistant typing">
            <span />
            <span />
            <span />
          </div>
        ) : null}
        {turn.failed ? <span className="message-error">the answer stopped early</span> : null}
        <div className="assistant-foot">
          <span className="message-time">{clock(turn.createdAt)}</span>
          {turn.model ? <span className="model-tag">{turn.model}</span> : null}
          {turn.tools?.length ? (
            evidenceFrameId ? (
              <button type="button" className="evidence-link" onClick={() => onOpenFrame(evidenceFrameId)}>
                {turn.tools.length} {turn.tools.length === 1 ? "tool step" : "tool steps"}
              </button>
            ) : (
              <span className="evidence-link">{turn.tools.length} {turn.tools.length === 1 ? "tool step" : "tool steps"}</span>
            )
          ) : null}
          {speechSupported && turn.content.trim() && !turn.streaming ? (
            <button
              type="button"
              className={cx("message-speak", speaking && "is-speaking")}
              onClick={() => onSpeak(turn.turnId, turn.content)}
              aria-label={speaking ? "Stop reading this answer" : "Read this answer aloud"}
              title={speaking ? "Stop reading" : "Read aloud"}
            >
              {speaking ? <VolumeX size={12} strokeWidth={1.7} /> : <Volume2 size={12} strokeWidth={1.7} />}
              <span>{speaking ? "stop" : "read aloud"}</span>
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function prettyTool(name: string): string {
  return name.replaceAll("_", " ").replaceAll("snapshots", "frames");
}
