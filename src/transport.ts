import { OthrfundError, toOthrfundError } from "./errors.ts";
import { RawBody } from "./multipart.ts";

export const API_VERSION = "2026-12-01";

/** At most this many retries on `409 request_in_progress`: a stuck key answers it for up to 24 h. */
export const MAX_IN_PROGRESS_RETRIES = 2;
const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 8_000;
const MAX_RETRY_AFTER_MS = 60_000;

export interface TransportOptions {
  apiKey: string;
  baseUrl: string;
  /** Milliseconds per attempt. */
  timeout: number;
  maxRetries: number;
  sdkHeader: string;
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
}

export type Idempotency =
  /** A GET, PATCH or DELETE: safe to repeat as it is. */
  | "none"
  /** A POST that takes `Idempotency-Key`: one key for every attempt. */
  | "key"
  /** A POST without `Idempotency-Key` (it returns a secret): retried only on 429, which runs nothing. */
  | "unsafe";

export interface Call {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  query?: object;
  /** JSON (serialised once) or a RawBody (multipart, sent byte for byte). */
  body?: unknown;
  idempotency: Idempotency;
  idempotencyKey?: string;
}

export type Send = <T>(call: Call) => Promise<T>;

interface Encoded {
  bytes: Uint8Array | string | undefined;
  contentType: string | undefined;
}

/** Turns the body into the exact bytes every attempt sends. */
async function encode(body: unknown): Promise<Encoded> {
  if (body === undefined) return { bytes: undefined, contentType: undefined };
  if (body instanceof RawBody) return { bytes: body.bytes, contentType: body.contentType };
  return { bytes: JSON.stringify(body), contentType: "application/json" };
}

function queryString(query: object | undefined): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null) params.append(key, String(value));
  }
  const s = params.toString();
  return s ? `?${s}` : "";
}

/** Milliseconds from a `Retry-After` header (seconds or an HTTP date), or null. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | null {
  if (value === null || value.trim() === "") return null;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
  if (Number.isNaN(ms)) return null;
  return Math.min(Math.max(ms, 0), MAX_RETRY_AFTER_MS);
}

/** Exponential backoff with jitter: about 0.5 s, 1 s, 2 s … at most 8 s. */
export function backoff(retry: number, random = Math.random): number {
  const ms = Math.min(BASE_DELAY_MS * 2 ** retry, MAX_DELAY_MS);
  return ms / 2 + (random() * ms) / 2;
}

type Outcome = { retry: false } | { retry: true; inProgress: boolean };

async function shouldRetry(res: Response, idempotency: Idempotency): Promise<Outcome> {
  if (res.status === 429) return { retry: true, inProgress: false };
  if (idempotency === "unsafe") return { retry: false };
  if (res.status >= 500) return { retry: true, inProgress: false };
  if (res.status === 409) {
    const body = (await res
      .clone()
      .json()
      .catch(() => null)) as { error?: { code?: unknown } } | null;
    const code = body?.error?.code;
    if (code === "request_in_progress") return { retry: true, inProgress: true };
  }
  return { retry: false };
}

export function createTransport(options: TransportOptions): Send {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");

  return async <T>(call: Call): Promise<T> => {
    const { bytes, contentType } = await encode(call.body);
    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: `Bearer ${options.apiKey}`,
      "Othrfund-Version": API_VERSION,
      "Othrfund-SDK": options.sdkHeader,
    };
    if (contentType) headers["Content-Type"] = contentType;
    if (call.idempotency === "key") headers["Idempotency-Key"] = call.idempotencyKey ?? crypto.randomUUID();
    const url = baseUrl + call.path + queryString(call.query);

    let inProgressRetries = 0;
    for (let retry = 0; ; retry++) {
      const canRetry = retry < options.maxRetries;
      let res: Response;
      try {
        res = await options.fetch(url, {
          method: call.method,
          headers,
          body: bytes as RequestInit["body"],
          signal: AbortSignal.timeout(options.timeout),
          // A redirect is never followed: a followed 301 on a POST would return another resource.
          redirect: "manual",
        });
      } catch (err) {
        // A network error or a timeout: the request may have run, so only a keyed or safe call repeats.
        if (!canRetry || call.idempotency === "unsafe") throw err;
        await options.sleep(backoff(retry));
        continue;
      }
      if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
        // Not an answer of the API, and not retried.
        await res.body?.cancel();
        throw new OthrfundError(res.status, null, res.headers.get("X-Request-Id"));
      }
      if (res.ok) {
        try {
          return (await res.json()) as T;
        } catch {
          // A 2xx that is not JSON (or is empty) is no answer of the API.
          throw new OthrfundError(res.status, null, res.headers.get("X-Request-Id"));
        }
      }

      const outcome = await shouldRetry(res, call.idempotency);
      const capped = outcome.retry && outcome.inProgress && inProgressRetries >= MAX_IN_PROGRESS_RETRIES;
      if (!outcome.retry || !canRetry || capped) throw await toOthrfundError(res);
      if (outcome.inProgress) inProgressRetries++;
      await res.body?.cancel();
      await options.sleep(parseRetryAfter(res.headers.get("Retry-After")) ?? backoff(retry));
    }
  };
}
