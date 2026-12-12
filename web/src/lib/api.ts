import type {
  AnnotateInput,
  ChatEvent,
  ChatRequest,
  SeenBoot,
  PublicSettings,
  SettingsPatch,
  FrameAnnotation,
  FrameDetail,
  TranscriptionResponse,
} from "@shared/types";

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

let bootPromise: Promise<SeenBoot> | null = null;
let token = "";

export async function getBoot(): Promise<SeenBoot> {
  if (window.__SEEN_BOOT__) {
    token = window.__SEEN_BOOT__.token;
    return window.__SEEN_BOOT__;
  }
  if (!bootPromise) {
    bootPromise = fetch("/api/bootstrap", { headers: { accept: "application/json" } })
      .then(async (res) => {
        if (!res.ok) throw new ApiError(res.status, "bootstrap_failed", "Cannot reach the Seen daemon");
        const data = (await res.json()) as SeenBoot;
        token = data.token;
        return data;
      })
      .catch((error) => {
        bootPromise = null;
        throw error;
      });
  }
  return bootPromise;
}

export function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { ...extra, authorization: `Bearer ${token}` };
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!token) await getBoot();
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${token}`);
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const response = await fetch(path, { ...init, headers });
  if (!response.ok) {
    let code = "http_error";
    let message = `${response.status} ${response.statusText}`;
    try {
      const body = (await response.json()) as { error?: { code?: string; message?: string } };
      code = body.error?.code ?? code;
      message = body.error?.message ?? message;
    } catch {
      // keep the status message
    }
    throw new ApiError(response.status, code, message);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/**
 * Evidence canvas endpoints. The DTOs themselves live in `shared/types.ts`;
 * these helpers only pin the request paths and return types.
 */
export function frameDetailPath(frameId: string): string {
  return `/api/snapshots/${encodeURIComponent(frameId)}`;
}

export function frameAnnotationsPath(frameId: string): string {
  return `/api/snapshots/${encodeURIComponent(frameId)}/annotations`;
}

export function annotationPath(annotationId: string): string {
  return `/api/annotations/${encodeURIComponent(annotationId)}`;
}

export function fetchFrameDetail(frameId: string): Promise<FrameDetail> {
  return api<FrameDetail>(frameDetailPath(frameId));
}

export function createFrameAnnotation(frameId: string, input: AnnotateInput): Promise<FrameAnnotation> {
  return api<FrameAnnotation>(frameAnnotationsPath(frameId), {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function deleteFrameAnnotation(annotationId: string): Promise<{ deleted: boolean }> {
  return api<{ deleted: boolean }>(annotationPath(annotationId), { method: "DELETE" });
}

/**
 * Settings writes are a single PATCH. Voice preferences ride the same route so
 * the Ask page and Settings page cannot drift apart.
 */
export function saveSettings(patch: SettingsPatch): Promise<PublicSettings> {
  return api<PublicSettings>("/api/settings", { method: "PATCH", body: JSON.stringify(patch) });
}

/**
 * Raw audio body to the local daemon; the daemon forwards it to the local Hex
 * CLI. No multipart wrapper, no cloud endpoint. Codec parameters are stripped
 * because the route validates exact content types.
 */
export function transcribeAudio(blob: Blob, signal?: AbortSignal): Promise<TranscriptionResponse> {
  const baseType = (blob.type || "audio/webm").split(";")[0]!.trim().toLowerCase();
  return api<TranscriptionResponse>("/api/voice/transcribe", {
    method: "POST",
    headers: { "content-type": baseType || "audio/webm" },
    body: blob,
    signal,
  });
}

export async function downloadExport(): Promise<void> {
  if (!token) await getBoot();
  const response = await fetch("/api/export?format=jsonl", { headers: authHeaders() });
  if (!response.ok) throw new ApiError(response.status, "export_failed", "Export failed");
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `seen-frames-${new Date().toISOString().slice(0, 10)}.jsonl`;
  anchor.click();
  URL.revokeObjectURL(url);
}

export interface ChatHandlers {
  onEvent(event: ChatEvent): void;
  onError(error: Error): void;
}

export async function streamChat(request: ChatRequest, handlers: ChatHandlers, signal?: AbortSignal): Promise<void> {
  if (!token) await getBoot();
  let response: Response;
  try {
    response = await fetch("/api/chat/stream", {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json", accept: "text/event-stream" }),
      body: JSON.stringify(request),
      signal,
    });
  } catch (error) {
    if ((error as Error).name === "AbortError") return;
    handlers.onError(error instanceof Error ? error : new Error(String(error)));
    return;
  }
  if (!response.ok || !response.body) {
    let message = `Chat failed (${response.status})`;
    try {
      const body = (await response.json()) as { error?: { message?: string } };
      message = body.error?.message ?? message;
    } catch {
      // ignore
    }
    handlers.onError(new ApiError(response.status, "chat_failed", message));
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf("\n\n");
      while (boundary >= 0) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        for (const line of frame.split("\n")) {
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload) continue;
          try {
            handlers.onEvent(JSON.parse(payload) as ChatEvent);
          } catch {
            // skip malformed frame
          }
        }
        boundary = buffer.indexOf("\n\n");
      }
    }
  } catch (error) {
    if ((error as Error).name !== "AbortError") {
      handlers.onError(error instanceof Error ? error : new Error(String(error)));
    }
  }
}
