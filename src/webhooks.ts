import { WebhookVerificationError } from "./errors.ts";
import type { Event } from "./types.ts";

/** Deliveries signed more than this many seconds before or after now are refused. */
export const WEBHOOK_TOLERANCE_SECONDS = 5 * 60;

/** A Fetch `Headers`, or a plain object such as Node's `req.headers` (any case). */
export type WebhookHeaders = Headers | Record<string, string | string[] | undefined>;

function header(headers: WebhookHeaders, name: string): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) return Array.isArray(value) ? value.join(" ") : value;
  }
  return undefined;
}

function base64(text: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/**
 * Checks a webhook delivery per Standard Webhooks and returns the event.
 *
 * `rawBody` must be the body exactly as received (not re-serialised JSON).
 * `secret` is the endpoint's `whsec_…` secret. Valid when any `v1` signature
 * in `webhook-signature` is the HMAC-SHA256 of `id.timestamp.body` and the
 * timestamp is within five minutes of now; otherwise it throws a
 * `WebhookVerificationError`. While a secret rolls, both signatures are sent
 * and either verifies.
 *
 *   const event = await verifyWebhook(await request.text(), request.headers, process.env.OTHRFUND_WEBHOOK_SECRET);
 */
export async function verifyWebhook(
  rawBody: string | Uint8Array,
  headers: WebhookHeaders,
  secret: string,
  now: Date = new Date(),
): Promise<Event> {
  const id = header(headers, "webhook-id");
  const timestamp = header(headers, "webhook-timestamp");
  const signatures = header(headers, "webhook-signature");
  if (!id || !timestamp || !signatures) throw new WebhookVerificationError("Missing webhook-* headers");

  if (!/^\d{1,15}$/.test(timestamp)) throw new WebhookVerificationError("Invalid webhook-timestamp");
  const age = Math.floor(now.getTime() / 1000) - Number(timestamp);
  if (age > WEBHOOK_TOLERANCE_SECONDS) throw new WebhookVerificationError("Message timestamp too old");
  if (age < -WEBHOOK_TOLERANCE_SECONDS) throw new WebhookVerificationError("Message timestamp too new");

  const keyBytes = base64(secret.startsWith("whsec_") ? secret.slice("whsec_".length) : secret);
  if (!keyBytes || keyBytes.length === 0) throw new WebhookVerificationError("Invalid secret");
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);

  const body = typeof rawBody === "string" ? new TextEncoder().encode(rawBody) : rawBody;
  const prefix = new TextEncoder().encode(`${id}.${timestamp}.`);
  const signed = new Uint8Array(prefix.length + body.length);
  signed.set(prefix);
  signed.set(body, prefix.length);

  for (const entry of signatures.split(" ")) {
    const [version, signature] = entry.split(",", 2);
    if (version !== "v1" || !signature) continue;
    const bytes = base64(signature);
    // crypto.subtle.verify compares in constant time.
    if (bytes && (await crypto.subtle.verify("HMAC", key, bytes, signed))) {
      try {
        return JSON.parse(new TextDecoder().decode(body)) as Event;
      } catch {
        throw new WebhookVerificationError("Payload is not JSON");
      }
    }
  }
  throw new WebhookVerificationError("No matching signature found");
}
