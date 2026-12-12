/**
 * Secret redaction for captured text.
 *
 * Captured accessibility text routinely contains tokens the agent happened to
 * have on screen (a settings page, a terminal, a billing dashboard). We strip
 * the well-known shapes before anything is written to SQLite, and we strip the
 * whole substring rather than masking it so the secret is gone, not merely
 * hidden.
 *
 * The bank is intentionally biased toward precision: a missed false positive
 * costs a mangled sentence, a missed true positive leaks a credential. Each
 * rule that can fire on prose (bearer/basic auth, generic assignments) checks
 * the shape of the value before it redacts.
 *
 * Replacement marker: `[REDACTED:<type>]`. Types are stable strings so tests,
 * counters and the UI can group them.
 */

export interface RedactResult {
  text: string;
  count: number;
  types: string[];
}

interface RedactState {
  count: number;
  types: Set<string>;
}

interface Rule {
  type: string;
  re: RegExp;
  /** Return the match unchanged to decline a redaction. */
  replace?: (match: string, ...groups: string[]) => string;
}

const marker = (type: string): string => `[REDACTED:${type}]`;

function applyRule(text: string, rule: Rule, state: RedactState): string {
  return text.replace(rule.re, (match: string, ...groups: string[]) => {
    const captured = groups.slice(0, -2);
    const replacement = rule.replace ? rule.replace(match, ...captured) : marker(rule.type);
    if (replacement === match) return match;
    state.count += 1;
    state.types.add(rule.type);
    return replacement;
  });
}

// ---------------------------------------------------------------------------
// Credential shapes

/** A bearer token that is plausibly a credential, not an English word. */
function looksLikeOpaqueToken(token: string): boolean {
  if (token.length < 12) return false;
  if (/\d/.test(token)) return true;
  if (/[._~+/=@#$%^&*!-]/.test(token)) return true;
  const mixedCase = /[a-z]/.test(token) && /[A-Z]/.test(token);
  if (mixedCase && token.length >= 16) return true;
  return token.length >= 32;
}

/**
 * Basic credentials are base64. Require a credential shape (`=`, symbols,
 * digits) or a padded-looking 12+ base64 string, so "Basic authentication"
 * stays prose while `Basic dXNlcjpwYXNz` is treated as a secret.
 */
function looksLikeBasicToken(token: string): boolean {
  if (/\d/.test(token) || /[+/=]/.test(token)) return token.length >= 8;
  const mixedCase = /[a-z]/.test(token) && /[A-Z]/.test(token);
  return mixedCase && token.length >= 12 && token.length % 4 === 0;
}

// PEM blocks, including RSA/EC/OPENSSH/ENCRYPTED and the PGP "PRIVATE KEY BLOCK".
const PEM_RE =
  /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]{0,60000}?-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g;

// Header.payload.signature; the header of a JWT always starts with `eyJ`.
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;

const BEARER_RE = /\bBearer\s+([A-Za-z0-9\-._~+/]{12,}={0,2})/gi;
const BASIC_RE = /\bBasic\s+([A-Za-z0-9+/]{8,}={0,2})/gi;

const VENDOR_RULES: Rule[] = [
  { type: "aws_key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { type: "github_token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/g },
  { type: "gitlab_token", re: /\bgl(?:pat|ptt|rt|dt|cbt|imt)-[A-Za-z0-9_-]{20,}\b/g },
  { type: "slack_token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { type: "stripe_key", re: /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
  { type: "anthropic_key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { type: "openai_key", re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}\b/g },
  { type: "google_key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { type: "sendgrid_key", re: /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g },
  { type: "npm_token", re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { type: "pypi_token", re: /\bpypi-AgEIcHlwaS5vcmc[A-Za-z0-9_-]{10,}\b/g },
  { type: "huggingface_token", re: /\bhf_[A-Za-z0-9]{30,}\b/g },
  { type: "twilio_key", re: /\bSK[0-9a-fA-F]{32}\b/g },
];

const CONNECTION_URI_RE =
  /\b(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|mariadb|rediss?|amqps?|mssql|clickhouse|cassandra|jdbc:[a-z0-9]+):\/\/[^\s"'<>]{4,}/gi;

// ADO.NET / ODBC style: `Server=...;Database=...;Password=...`
const CONNECTION_DSN_RE =
  /\b[A-Za-z][A-Za-z0-9 ]{0,30}=(?:[^;\n]{0,200});(?:[A-Za-z][A-Za-z0-9 ]{0,30}=[^;\n]{0,200};?){1,10}/g;

// Any URL carrying user:password@.
const URL_CREDENTIALS_RE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:[^\s/@]+@[^\s"'<>]+/gi;

const HTTP_URL_RE = /\bhttps?:\/\/[^\s"'<>]+/gi;


const CARD_RE = /\b(?:\d[ -]?){12,18}\d\b/g;
const IBAN_RE = /\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b/g;
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const CVV_RE = /\b(cvv2?|cvc2?|csc|card security code|security code)\b(\s*[:=]?\s*)(\d{3,4})\b/gi;

/** Assignment key names that denote credentials, including env-var style names. */
const KEY_QUALIFIERS = new Set([
  "api",
  "private",
  "secret",
  "access",
  "signing",
  "client",
  "auth",
  "session",
  "refresh",
  "encryption",
  "master",
  "account",
  "aws",
  "github",
  "gitlab",
  "stripe",
  "openai",
  "anthropic",
  "huggingface",
  "npm",
  "pypi",
  "sendgrid",
  "twilio",
]);

/**
 * True for `password`, `token`, `api_key`, `AWS_SECRET_ACCESS_KEY`,
 * `refreshToken` and similar, false for `sort_key`, `tokenizer`, `monkey`.
 */
function isSecretKeyName(raw: string): boolean {
  const snake = raw.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  const segments = snake.split(/[_.-]+/).filter(Boolean);
  if (segments.length === 0) return false;
  if (
    segments.some(
      (segment) =>
        segment === "password" ||
        segment === "passwd" ||
        segment === "pwd" ||
        segment === "passphrase" ||
        segment === "token" ||
        segment === "secret" ||
        segment === "apikey",
    )
  ) {
    return true;
  }
  if (segments[segments.length - 1] !== "key") return false;
  if (segments.length === 1) return true;
  return segments.slice(0, -1).some((segment) => KEY_QUALIFIERS.has(segment));
}

// An assignment key is an identifier or dotted path, so `config.apiKey` and
// `AWS_SECRET_ACCESS_KEY` are matched; the key name is validated separately.
const ASSIGNMENT_KEY_SOURCE = "[A-Za-z][A-Za-z0-9_.-]{0,60}";

const QUOTED_SECRET_RE = new RegExp(
  `(\\b${ASSIGNMENT_KEY_SOURCE}\\b["']?\\s*[:=]\\s*)(["'\`])([^"'\`\\n]{2,200})\\2`,
  "gi",
);
const UNQUOTED_SECRET_RE = new RegExp(
  `(\\b${ASSIGNMENT_KEY_SOURCE}\\b["']?\\s*[:=]\\s*)([^\\s"'\`;,\\[\\]]{4,200})`,
  "gi",
);

function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = digits.charCodeAt(i) - 48;
    if (n < 0 || n > 9) return false;
    if (double) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    double = !double;
  }
  return digits.length > 0 && sum % 10 === 0;
}

function ibanValid(value: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(value)) return false;
  if (value.length < 15 || value.length > 34) return false;
  const rearranged = `${value.slice(4)}${value.slice(0, 4)}`;
  const digits = rearranged.replace(/[A-Z]/g, (ch) => String(ch.charCodeAt(0) - 55));
  let remainder = 0;
  for (const digit of digits) {
    remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

/** Values that read as prose, not secrets, even after `password:` */
const SECRET_STOPWORDS = new Set([
  "required",
  "optional",
  "forgotten",
  "expired",
  "invalid",
  "incorrect",
  "unknown",
  "hidden",
  "masked",
  "redacted",
  "removed",
  "changed",
  "updated",
  "missing",
  "empty",
  "none",
  "null",
  "undefined",
  "true",
  "false",
  "string",
  "number",
  "boolean",
  "value",
  "user",
  "username",
  "prompt",
  "field",
  "reset",
  "policy",
  "manager",
  "vault",
]);

/**
 * Decide whether an assignment value is secret enough to redact.
 * `key` is the assignment name; `quoted` means the value was quoted, which is
 * strong evidence the author meant a literal value.
 */
function isSecretValue(value: string, key: string, quoted: boolean): boolean {
  const v = value.trim();
  if (!v) return false;
  if (/REDACTED/i.test(v)) return false;
  if (/^<.*>$/.test(v) || /^\$\{.*\}$/.test(v)) return false;
  if (/^[*x•.\s]+$/i.test(v)) return false;

  const lower = v.toLowerCase();
  if (SECRET_STOPWORDS.has(lower)) return false;

  const normalizedKey = key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  const hasDigit = /\d/.test(v);
  const hasSymbol = /[^\p{L}\p{N}]/u.test(v);
  const mixedCase = /\p{Ll}/u.test(v) && /\p{Lu}/u.test(v);

  // Bare `key =` is common in documentation; demand a credential-looking value.
  if (normalizedKey === "key") return v.length >= 8 && (hasDigit || hasSymbol);
  if (quoted) return v.length >= 2;

  // The key name already says this is a credential; a short alphabetic value is
  // still a password. Other keys need a credential-looking value.
  const strongKey =
    /(?:password|passwd|pwd|passphrase|token|secret)/.test(normalizedKey) ||
    /(?:api|private|access|signing|client|session|refresh|encryption)_?key$/.test(normalizedKey);
  if (v.length >= 12) return true;
  return v.length >= 6 && (strongKey || hasDigit || hasSymbol || mixedCase);
}

function assignmentKey(prefix: string): string {
  return prefix
    .replace(/[:=]\s*$/, "")
    .trim()
    .replace(/^["']+|["']+$/g, "");
}

function redactQuotedAssignments(text: string, state: RedactState): string {
  return text.replace(QUOTED_SECRET_RE, (match, prefix: string, quote: string, value: string) => {
    const key = assignmentKey(prefix);
    if (!isSecretKeyName(key) || !isSecretValue(value, key, true)) return match;
    state.count += 1;
    state.types.add("secret");
    return `${prefix}${quote}${marker("secret")}${quote}`;
  });
}

function redactUnquotedAssignments(text: string, state: RedactState): string {
  return text.replace(UNQUOTED_SECRET_RE, (match, prefix: string, value: string) => {
    const key = assignmentKey(prefix);
    if (!isSecretKeyName(key)) return match;
    const trailing = /[.,;:)\]}]+$/.exec(value)?.[0] ?? "";
    const core = value.slice(0, value.length - trailing.length);
    if (!isSecretValue(core, key, false)) return match;
    state.count += 1;
    state.types.add("secret");
    return `${prefix}${marker("secret")}${trailing}`;
  });
}

const SENSITIVE_URL_PARAM =
  /^(?:token|access[_-]?token|refresh[_-]?token|id[_-]?token|auth(?:orization)?|auth[_-]?token|api[_-]?key|apikey|secret|client[_-]?secret|password|pwd|key|sig|signature|session(?:[_-]?id)?|credentials?)$/i;

function isSensitiveUrlParam(name: string): boolean {
  return SENSITIVE_URL_PARAM.test(name) || /(?:^|[_-])(?:token|secret|key|sig|signature)$/i.test(name);
}

function redactTokenizedUrls(text: string, state: RedactState): string {
  return text.replace(HTTP_URL_RE, (match) => {
    let url: URL;
    try {
      url = new URL(match);
    } catch {
      return match;
    }
    let changed = 0;
    for (const name of [...url.searchParams.keys()]) {
      if (!isSensitiveUrlParam(name)) continue;
      const value = url.searchParams.get(name) ?? "";
      if (!value || /REDACTED/i.test(value)) continue;
      url.searchParams.set(name, marker("url_token"));
      changed += 1;
    }
    if (!changed) return match;
    state.count += changed;
    state.types.add("url_token");
    return url.toString();
  });
}

const RULES: Rule[] = [
  { type: "private_key", re: PEM_RE },
  { type: "jwt", re: JWT_RE },
  ...VENDOR_RULES,
  {
    type: "bearer",
    re: BEARER_RE,
    replace: (match, token) => (looksLikeOpaqueToken(token ?? "") ? marker("bearer") : match),
  },
  {
    type: "basic_auth",
    re: BASIC_RE,
    replace: (match, token) => (looksLikeBasicToken(token ?? "") ? marker("basic_auth") : match),
  },
  { type: "connection_string", re: CONNECTION_URI_RE },
  {
    type: "connection_string",
    re: CONNECTION_DSN_RE,
    replace: (match) => (/(?:password|pwd)\s*=/i.test(match) ? marker("connection_string") : match),
  },
  { type: "connection_string", re: URL_CREDENTIALS_RE },
  {
    type: "card",
    re: CARD_RE,
    replace: (match) => {
      const digits = match.replace(/\D/g, "");
      return digits.length >= 13 && digits.length <= 19 && luhnValid(digits) ? marker("card") : match;
    },
  },
  {
    type: "iban",
    re: IBAN_RE,
    replace: (match) => (ibanValid(match) ? marker("iban") : match),
  },
  { type: "ssn", re: SSN_RE },
  {
    type: "cvv",
    re: CVV_RE,
    replace: (_match, label, separator) => `${label ?? ""}${separator ?? ""}${marker("cvv")}`,
  },
];

/**
 * Redact secrets from captured text. Idempotent: already-redacted markers are
 * not redacted again.
 */
export function redactText(text: string): RedactResult {
  if (!text) return { text: text ?? "", count: 0, types: [] };
  const state: RedactState = { count: 0, types: new Set() };
  let output = text;
  for (const rule of RULES) output = applyRule(output, rule, state);
  output = redactTokenizedUrls(output, state);
  output = redactQuotedAssignments(output, state);
  output = redactUnquotedAssignments(output, state);
  return { text: output, count: state.count, types: [...state.types].sort() };
}

/**
 * Roles that identify a secure entry field. The capture agent uses this to skip
 * a frame's text entirely rather than relying on pattern matching for a value
 * the accessibility API already marks as protected.
 */
export function isPasswordRole(role: string | null | undefined): boolean {
  if (!role) return false;
  const normalized = role.trim().toLowerCase();
  if (!normalized) return false;
  return /(password|passwd|pwd|passcode|passphrase|secure)/.test(normalized);
}
