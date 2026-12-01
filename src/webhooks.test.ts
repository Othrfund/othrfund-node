// verifyWebhook against the Standard Webhooks test vector of the spec
// (github.com/standard-webhooks/standard-webhooks, spec/standard-webhooks.md)
// and the cases its reference libraries test.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { WebhookVerificationError } from "./errors.ts";
import { verifyWebhook } from "./webhooks.ts";

// The published vector.
const secret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
const id = "msg_p5jXN8AQM9LWM0D4loKWxJek";
const timestamp = "1614265330";
const payload = '{"test": 2432232314}';
const signature = "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=";
const at = (seconds: number) => new Date(seconds * 1000);
const now = at(Number(timestamp));

const headers = (extra: Record<string, string> = {}): Record<string, string> => ({
  "webhook-id": id,
  "webhook-timestamp": timestamp,
  "webhook-signature": signature,
  ...extra,
});

function sign(body: string, msgId: string, ts: string, key = secret): string {
  const raw = Buffer.from(key.replace(/^whsec_/, ""), "base64");
  return `v1,${createHmac("sha256", raw).update(`${msgId}.${ts}.${body}`).digest("base64")}`;
}

const refused = (promise: Promise<unknown>, message?: RegExp) =>
  assert.rejects(
    promise,
    (err: unknown) => err instanceof WebhookVerificationError && (!message || message.test(err.message)),
  );

test("the published vector verifies and returns the parsed body", async () => {
  assert.deepEqual(await verifyWebhook(payload, headers(), secret, now), { test: 2432232314 });
});

test("the secret works without its whsec_ prefix too", async () => {
  assert.deepEqual(await verifyWebhook(payload, headers(), secret.slice(6), now), { test: 2432232314 });
});

test("a raw Uint8Array body, a Headers object and mixed-case header names work", async () => {
  const body = new TextEncoder().encode(payload);
  assert.ok(await verifyWebhook(body, new Headers(headers()), secret, now));
  const mixed = { "Webhook-Id": id, "WEBHOOK-TIMESTAMP": timestamp, "Webhook-Signature": signature };
  assert.ok(await verifyWebhook(payload, mixed, secret, now));
});

test("a changed body, id or timestamp is refused", async () => {
  await refused(verifyWebhook(`${payload} `, headers(), secret, now), /signature/);
  await refused(verifyWebhook(payload, headers({ "webhook-id": "msg_other" }), secret, now), /signature/);
  const ts = String(Number(timestamp) + 1);
  await refused(verifyWebhook(payload, headers({ "webhook-timestamp": ts }), secret, now), /signature/);
});

test("another secret is refused", async () => {
  await refused(verifyWebhook(payload, headers(), "whsec_QWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXo=", now), /signature/);
});

test("a missing header is refused", async () => {
  for (const name of ["webhook-id", "webhook-timestamp", "webhook-signature"]) {
    const { [name]: _, ...rest } = headers();
    await refused(verifyWebhook(payload, rest, secret, now), /Missing/);
  }
});

test("a timestamp outside five minutes is refused, at five minutes it passes", async () => {
  const t = Number(timestamp);
  assert.ok(await verifyWebhook(payload, headers(), secret, at(t + 300)));
  assert.ok(await verifyWebhook(payload, headers(), secret, at(t - 300)));
  await refused(verifyWebhook(payload, headers(), secret, at(t + 301)), /too old/);
  await refused(verifyWebhook(payload, headers(), secret, at(t - 301)), /too new/);
});

test("a timestamp that is not an integer is refused before the signature counts", async () => {
  for (const ts of ["not-a-time", "1614265330.5", ""]) {
    const h = headers({ "webhook-timestamp": ts, "webhook-signature": sign(payload, id, ts) });
    await refused(verifyWebhook(payload, h, secret, now));
  }
});

test("several signatures: any valid v1 entry verifies (a rolling secret)", async () => {
  const other = sign(payload, id, timestamp, "whsec_QWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXo=");
  const many = `${other} v1,Ceo5qEr07ixe2NLpvHk3FH9bwy/WavXrAFQ/9tdO6mc= ${signature}`;
  assert.ok(await verifyWebhook(payload, headers({ "webhook-signature": many }), secret, now));
  assert.ok(await verifyWebhook(payload, headers({ "webhook-signature": `${signature} ${other}` }), secret, now));
});

test("only v1 signatures count: v1a, v2 or a bare value are ignored", async () => {
  const sig = signature.slice(3);
  for (const value of [`v1a,${sig}`, `v2,${sig}`, sig, "v1,", "v1,not base64!"]) {
    await refused(verifyWebhook(payload, headers({ "webhook-signature": value }), secret, now), /signature/);
  }
});

test("an Othrfund-shaped delivery signed now verifies with the default clock", async () => {
  const body = JSON.stringify({ id: "evt_1", object: "event", type: "referral.created", data: {} });
  const ts = String(Math.floor(Date.now() / 1000));
  const event = await verifyWebhook(
    body,
    { "webhook-id": "evt_1", "webhook-timestamp": ts, "webhook-signature": sign(body, "evt_1", ts) },
    secret,
  );
  assert.equal(event.type, "referral.created");
});

test("a correctly signed body that is not JSON is refused as a verification error", async () => {
  const body = "not json";
  const h = headers({ "webhook-signature": sign(body, id, timestamp) });
  await refused(verifyWebhook(body, h, secret, now), /^Payload is not JSON$/);
});

test("a timestamp with non-ASCII digits is refused, even when signed", async () => {
  for (const ts of ["١٦١٤٢٦٥٣٣٠", "１６１４２６５３３０", "161426533٠"]) {
    const h = headers({ "webhook-timestamp": ts, "webhook-signature": sign(payload, id, ts) });
    await refused(verifyWebhook(payload, h, secret, now), /Invalid webhook-timestamp/);
  }
});
