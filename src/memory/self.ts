/**
 * Identify capture rows that are Seen's own web UI.
 *
 * The UI can be open in any browser, so the process name is not enough. The
 * reliable signals are the loopback port the daemon listens on and the exact
 * browser tab title Seen uses.
 */

const BROWSER_SUFFIX = /^(?:Seen|Koi)(?:\s*[-\u2013\u2014]\s*(Brave|Google Chrome|Chromium|Microsoft Edge|Firefox|Safari|Arc|Opera|Vivaldi))$/i;

export function isSeenUiTitle(title: string | null | undefined): boolean {
  if (!title) return false;
  const normalized = title.replace(/\s+/g, " ").trim();
  return normalized === "Seen" || normalized === "Koi" || BROWSER_SUFFIX.test(normalized);
}

export function isSeenUiUrl(url: string | null | undefined, port: number): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    const loopback = host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "0.0.0.0";
    return loopback && Number(parsed.port) === port;
  } catch {
    return false;
  }
}

export function isSelfCaptureMetadata(
  url: string | null | undefined,
  title: string | null | undefined,
  port: number,
): boolean {
  return isSeenUiUrl(url, port) || isSeenUiTitle(title);
}
