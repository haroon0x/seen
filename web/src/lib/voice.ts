/**
 * Voice capture and speech output for Ask.
 *
 * Audio never leaves this machine. MediaRecorder holds the clip in browser
 * memory, the clip is POSTed only to the local Seen daemon, and the daemon hands
 * it to the local Hex CLI. The blob is released as soon as the request settles;
 * nothing is stored here.
 *
 * Speech output uses the browser's built-in `speechSynthesis`, so it has no
 * network path and needs no dependency. Both sides degrade quietly: typing
 * always works, and a browser without MediaRecorder or speechSynthesis simply
 * reports `supported: false`.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, transcribeAudio } from "./api";

export type VoicePhase = "idle" | "starting" | "recording" | "transcribing";

export interface VoiceTranscriptMeta {
  model: string | null;
  ms: number;
}

export interface VoiceInputOptions {
  /** Called once per successful local transcription with a non-empty transcript. */
  onTranscript: (text: string, meta: VoiceTranscriptMeta) => void;
  /** Called with a sentence a person can act on when capture or transcription fails. */
  onError: (message: string) => void;
}

export interface VoiceInput {
  /** False when this browser cannot record at all; the UI must stay usable. */
  supported: boolean;
  phase: VoicePhase;
  /** Smoothed input level, 0..1, for the meter. Zero when not recording. */
  level: number;
  /** Milliseconds since recording started. Zero when idle. */
  elapsedMs: number;
  busy: boolean;
  start: () => void;
  stop: () => void;
  cancel: () => void;
  toggle: () => void;
}

/** Below this a clip is a tap, not speech. The server treats empty audio the same way. */
const MIN_BLOB_BYTES = 400;
const METER_PAINT_MS = 50;

const MIME_CANDIDATES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/ogg",
  "audio/mp4",
  "audio/mpeg",
];

interface CaptureSession {
  stream: MediaStream;
  recorder: MediaRecorder;
  chunks: Blob[];
  context: AudioContext | null;
  source: MediaStreamAudioSourceNode | null;
  analyser: AnalyserNode | null;
  raf: number | null;
  startedAt: number;
  mimeType: string;
  cancelled: boolean;
}

function captureSupported(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  return typeof MediaRecorder !== "undefined" && typeof navigator.mediaDevices?.getUserMedia === "function";
}

function pickMimeType(): string {
  if (typeof MediaRecorder.isTypeSupported !== "function") return "";
  for (const candidate of MIME_CANDIDATES) {
    try {
      if (MediaRecorder.isTypeSupported(candidate)) return candidate;
    } catch {
      // some browsers throw on exotic types; try the next one
    }
  }
  return "";
}

function stopStream(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // a track that is already ended is fine
    }
  }
}

function releaseCapture(session: CaptureSession): void {
  if (session.raf !== null) {
    cancelAnimationFrame(session.raf);
    session.raf = null;
  }
  try {
    session.source?.disconnect();
  } catch {
    // already disconnected
  }
  if (session.context) {
    void session.context.close().catch(() => {
      // closing twice is harmless
    });
    session.context = null;
  }
  stopStream(session.stream);
}

function describeCaptureError(error: unknown): string {
  const name = error instanceof DOMException ? error.name : "";
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return "Microphone permission was blocked. Allow the microphone for this page, then tap the mic again.";
    case "NotFoundError":
    case "DevicesNotFoundError":
      return "No microphone was found on this machine. You can type instead.";
    case "NotReadableError":
    case "TrackStartError":
      return "The microphone is busy in another app. Close it and try again.";
    case "OverconstrainedError":
      return "The microphone did not accept the requested settings. Try again.";
    default:
      return error instanceof Error && error.message
        ? `Could not start the microphone: ${error.message}`
        : "Could not start the microphone.";
  }
}

function transcribeErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 404) return "Voice is not available on this daemon yet. Type instead.";
    switch (error.code) {
      case "voice_disabled":
        return "Voice is turned off in Seen settings. You can type instead.";
      case "hex_not_found":
        return "Hex was not found. Install Hex or set its path in Settings, then try again.";
      case "hex_unavailable":
        return "Hex is installed but did not answer. Open Hex once, then try again.";
      case "transcribe_failed":
        return "Hex could not transcribe that clip. Try again.";
      case "transcribe_timeout":
        return "Transcription timed out. Try a shorter clip.";
      case "empty_audio":
        return "Hex heard no speech in that clip. Tap the mic, then speak.";
      case "audio_too_large":
        return "That clip was too large. Try a shorter one.";
      case "invalid_audio":
        return "That audio format was not accepted. Try again.";
      default:
        return error.message || "Transcription failed.";
    }
  }
  if (error instanceof TypeError) return "Could not reach the Seen daemon to transcribe.";
  return error instanceof Error && error.message ? error.message : "Transcription failed.";
}

/**
 * Local microphone capture. Click to start, click again to stop; the stop path
 * uploads, transcribes and reports once. `cancel` abandons the clip and any
 * request without a message, which is also what unmount does.
 */
export function useVoiceInput(options: VoiceInputOptions): VoiceInput {
  const [supported] = useState(captureSupported);
  const [phase, setPhase] = useState<VoicePhase>("idle");
  const [level, setLevel] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);

  const optionsRef = useRef(options);
  const phaseRef = useRef<VoicePhase>("idle");
  const sessionRef = useRef<CaptureSession | null>(null);
  const uploadRef = useRef<AbortController | null>(null);
  const requestRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    optionsRef.current = options;
  });

  const applyPhase = useCallback((next: VoicePhase) => {
    phaseRef.current = next;
    if (mountedRef.current) setPhase(next);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
      uploadRef.current?.abort();
      uploadRef.current = null;
      const session = sessionRef.current;
      sessionRef.current = null;
      if (!session) return;
      session.cancelled = true;
      try {
        if (session.recorder.state !== "inactive") session.recorder.stop();
      } catch {
        // stopping an ended recorder is harmless
      }
      releaseCapture(session);
    };
  }, []);

  const start = useCallback(() => {
    if (!supported) {
      optionsRef.current.onError("This browser cannot record audio. Type your question instead.");
      return;
    }
    if (sessionRef.current || uploadRef.current) return;
    const request = ++requestRef.current;
    applyPhase("starting");

    const attachAnalyser = (session: CaptureSession) => {
      try {
        const context = new window.AudioContext();
        const source = context.createMediaStreamSource(session.stream);
        const analyser = context.createAnalyser();
        analyser.fftSize = 512;
        analyser.smoothingTimeConstant = 0.6;
        source.connect(analyser);
        session.context = context;
        session.source = source;
        session.analyser = analyser;
        void context.resume().catch(() => {
          // the meter falls back to a still bar
        });
      } catch {
        // the analyser is decorative; recording still works without it
      }
    };

    const startMeter = (session: CaptureSession) => {
      const analyser = session.analyser;
      const buffer = analyser ? new Uint8Array(analyser.fftSize) : null;
      let lastPaint = 0;
      const tick = (now: number) => {
        if (session.cancelled || sessionRef.current !== session || !mountedRef.current) return;
        session.raf = requestAnimationFrame(tick);
        if (now - lastPaint < METER_PAINT_MS) return;
        lastPaint = now;
        let next = 0;
        if (analyser && buffer) {
          analyser.getByteTimeDomainData(buffer);
          let sum = 0;
          for (let index = 0; index < buffer.length; index += 1) {
            const sample = (buffer[index]! - 128) / 128;
            sum += sample * sample;
          }
          next = Math.min(1, Math.sqrt(sum / buffer.length) * 3.6);
        }
        setLevel(next);
        setElapsedMs(Math.round(performance.now() - session.startedAt));
      };
      session.raf = requestAnimationFrame(tick);
    };

    void (async () => {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
      } catch (error) {
        if (requestRef.current !== request) return;
        applyPhase("idle");
        optionsRef.current.onError(describeCaptureError(error));
        return;
      }
      if (requestRef.current !== request || !mountedRef.current) {
        stopStream(stream);
        return;
      }

      const mimeType = pickMimeType();
      let recorder: MediaRecorder;
      try {
        recorder = mimeType
          ? new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 128000 })
          : new MediaRecorder(stream);
      } catch {
        try {
          recorder = new MediaRecorder(stream);
        } catch {
          stopStream(stream);
          if (requestRef.current === request) applyPhase("idle");
          optionsRef.current.onError("This browser could not start an audio recorder. Type your question instead.");
          return;
        }
      }

      const session: CaptureSession = {
        stream,
        recorder,
        chunks: [],
        context: null,
        source: null,
        analyser: null,
        raf: null,
        startedAt: performance.now(),
        mimeType: recorder.mimeType || mimeType || "audio/webm",
        cancelled: false,
      };
      sessionRef.current = session;
      attachAnalyser(session);

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) session.chunks.push(event.data);
      };
      recorder.onerror = () => {
        if (session.cancelled) return;
        session.cancelled = true;
        if (sessionRef.current === session) sessionRef.current = null;
        releaseCapture(session);
        applyPhase("idle");
        optionsRef.current.onError("Recording stopped unexpectedly. Try again.");
      };
      recorder.onstop = () => {
        const wasCurrent = sessionRef.current === session;
        if (wasCurrent) sessionRef.current = null;
        const capturedMs = Math.round(performance.now() - session.startedAt);
        releaseCapture(session);
        if (session.cancelled || !mountedRef.current || requestRef.current !== request) return;

        const blob = new Blob(session.chunks, { type: session.mimeType });
        session.chunks = [];
        if (blob.size < MIN_BLOB_BYTES) {
          applyPhase("idle");
          setLevel(0);
          setElapsedMs(0);
          optionsRef.current.onError("Nothing was recorded. Tap the mic, wait a moment, then speak.");
          return;
        }

        const controller = new AbortController();
        uploadRef.current = controller;
        applyPhase("transcribing");
        setLevel(0);
        setElapsedMs(capturedMs);
        void (async () => {
          try {
            const result = await transcribeAudio(blob, controller.signal);
            if (!mountedRef.current || requestRef.current !== request) return;
            const text = (result.text ?? "").trim();
            if (!text) {
              optionsRef.current.onError("Hex could not hear any words. Try again, a little closer to the mic.");
            } else {
              optionsRef.current.onTranscript(text, { model: result.model ?? null, ms: result.ms ?? 0 });
            }
          } catch (error) {
            if ((error as Error).name === "AbortError") return;
            if (mountedRef.current) optionsRef.current.onError(transcribeErrorMessage(error));
          } finally {
            if (uploadRef.current === controller) uploadRef.current = null;
            if (mountedRef.current && requestRef.current === request) {
              applyPhase("idle");
              setElapsedMs(0);
            }
          }
        })();
      };

      try {
        recorder.start(250);
      } catch {
        session.cancelled = true;
        sessionRef.current = null;
        releaseCapture(session);
        applyPhase("idle");
        optionsRef.current.onError("This browser could not start recording. Type your question instead.");
        return;
      }
      startMeter(session);
      applyPhase("recording");
    })();
  }, [supported, applyPhase]);

  const stop = useCallback(() => {
    if (phaseRef.current === "transcribing") {
      uploadRef.current?.abort();
      return;
    }
    const session = sessionRef.current;
    if (!session) return;
    if (session.recorder.state === "inactive") return;
    applyPhase("transcribing");
    try {
      session.recorder.stop();
    } catch {
      session.cancelled = true;
      sessionRef.current = null;
      releaseCapture(session);
      applyPhase("idle");
    }
  }, [applyPhase]);

  const cancel = useCallback(() => {
    requestRef.current += 1;
    uploadRef.current?.abort();
    uploadRef.current = null;
    const session = sessionRef.current;
    sessionRef.current = null;
    if (session) {
      session.cancelled = true;
      try {
        if (session.recorder.state !== "inactive") session.recorder.stop();
      } catch {
        // already stopped
      }
      releaseCapture(session);
    }
    if (mountedRef.current) {
      setLevel(0);
      setElapsedMs(0);
    }
    applyPhase("idle");
  }, [applyPhase]);

  const toggle = useCallback(() => {
    switch (phaseRef.current) {
      case "idle":
        start();
        break;
      case "starting":
      case "transcribing":
        cancel();
        break;
      case "recording":
        stop();
        break;
    }
  }, [start, stop, cancel]);

  return {
    supported,
    phase,
    level,
    elapsedMs,
    busy: phase === "starting" || phase === "transcribing",
    start,
    stop,
    cancel,
    toggle,
  };
}

/** Format a clip timer as m:ss. */
export function formatClipDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

// ------------------------------------------------------------------ speech out

export function speechSupported(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean(window.speechSynthesis) && typeof SpeechSynthesisUtterance !== "undefined";
}

/**
 * Readable text for speechSynthesis: drop code fences, links, list markers and
 * emphasis so the voice does not spell out markdown punctuation.
 */
export function stripMarkdownForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " Code block. ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^ {0,3}#{1,6}\s+/gm, "")
    .replace(/^ {0,3}>\s?/gm, "")
    .replace(/^ {0,3}(?:[-*+]|\d+[.)])\s+/gm, "")
    .replace(/\|\|\|/g, ". ")
    .replace(/\|/g, " ")
    .replace(/[*_~]{1,3}/g, "")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .trim();
}

export interface SpeechController {
  supported: boolean;
  speaking: boolean;
  /** Speak plain text; `onEnd` fires when the utterance finishes or errors. */
  speak: (text: string, onEnd?: () => void) => void;
  stop: () => void;
}

/**
 * Browser speech output. Only one utterance plays at a time; a second `speak`
 * replaces the first and `stop` clears the queue. The hook cancels on unmount
 * so a reply never keeps talking after someone leaves Ask.
 */
export function useSpeech(): SpeechController {
  const [supported] = useState(speechSupported);
  const [speaking, setSpeaking] = useState(false);
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      utteranceRef.current = null;
      try {
        window.speechSynthesis.cancel();
      } catch {
        // unsupported browsers are already excluded by `supported`
      }
    };
  }, []);

  const stop = useCallback(() => {
    utteranceRef.current = null;
    if (supported) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // nothing to cancel
      }
    }
    if (mountedRef.current) setSpeaking(false);
  }, [supported]);

  const speak = useCallback(
    (text: string, onEnd?: () => void) => {
      if (!supported) return;
      const clean = stripMarkdownForSpeech(text);
      if (!clean) return;
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
      const utterance = new SpeechSynthesisUtterance(clean.slice(0, 6000));
      utterance.rate = 1;
      utterance.pitch = 1;
      utterance.lang = typeof navigator !== "undefined" && navigator.language ? navigator.language : "en-US";
      const settle = () => {
        if (utteranceRef.current !== utterance) return;
        utteranceRef.current = null;
        if (mountedRef.current) setSpeaking(false);
        onEnd?.();
      };
      utterance.onend = settle;
      utterance.onerror = settle;
      utteranceRef.current = utterance;
      setSpeaking(true);
      try {
        window.speechSynthesis.speak(utterance);
      } catch {
        utteranceRef.current = null;
        setSpeaking(false);
      }
    },
    [supported],
  );

  return { supported, speaking, speak, stop };
}
