// Tester probes for SDK-01 (SPEC §5.3, §6.3, §9): the public Othrfund client
// against a fake fetch, written from the spec rather than from the builder's tests.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { Othrfund, OthrfundError, verifyWebhook, WebhookVerificationError } from "./index.ts";
import { createTransport, parseRetryAfter } from "./transport.ts";

interface Seen {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Uint8Array | string | undefined;
}

type Reply = Response | Error | ((signal: AbortSignal | undefined) => Promise<Response>);

function fakeFetch(replies: Reply[]) {
  const seen: Seen[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    seen.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: { ...((init?.headers ?? {}) as Record<string, string>) },
      body: init?.body as Uint8Array | string | undefined,
    });
    const reply = replies.shift();
    if (reply === undefined) throw new Error("fake fetch: no reply left");
    if (reply instanceof Error) throw reply;
    if (typeof reply === "function") return reply(init?.signal ?? undefined);
    return reply;
  };
  return { fetch: fetch as typeof globalThis.fetch, seen };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

// Retry-After: 0 keeps the real client's sleeps at zero.
const apiError = (
  status: number,
  type: string,
  code: string,
  headers: Record<string, string> = { "Retry-After": "0" },
) =>
  json(
    status,
    { error: { type, code, message: "…", param: null, issues: [], doc_url: null, request_id: "req_x" } },
    headers,
  );

function client(replies: Reply[], options: { maxRetries?: number; timeout?: number } = {}) {
  const { fetch, seen } = fakeFetch(replies);
  const othrfund = new Othrfund({ apiKey: "of_test_probe", baseUrl: "https://api.example/v1", fetch, ...options });
  return { othrfund, seen };
}

const referral = { id: "ref_1", object: "referral" };
const params = {
  company: { name: "Acme", country: "GB" },
  contact: { name: "A", email: "a@example.com" },
} as never;

const asText = (b: Seen["body"]) => (typeof b === "string" ? b : Buffer.from(b ?? new Uint8Array()).toString("latin1"));

test("probe: POST 500 then 200 resends the same Idempotency-Key and the same bytes", async () => {
  const { othrfund, seen } = client([apiError(500, "api_error", "internal"), json(201, referral)]);
  assert.deepEqual(await othrfund.referrals.create(params), referral);
  assert.equal(seen.length, 2);
  const [a, b] = seen;
  assert.ok(a?.headers["Idempotency-Key"], "a key is generated");
  assert.equal(a?.headers["Idempotency-Key"], b?.headers["Idempotency-Key"]);
  assert.equal(asText(a?.body), asText(b?.body));
  assert.equal(a?.headers["Othrfund-Version"], "2026-12-01");
  assert.match(a?.headers["Othrfund-SDK"] ?? "", /^typescript\/\d+\.\d+\.\d+$/);
});

test("probe: two separate POSTs get two different generated keys", async () => {
  const { othrfund, seen } = client([json(201, referral), json(201, referral)]);
  await othrfund.referrals.create(params);
  await othrfund.referrals.create(params);
  assert.notEqual(seen[0]?.headers["Idempotency-Key"], seen[1]?.headers["Idempotency-Key"]);
});

test("probe: a caller's idempotencyKey is used on every attempt", async () => {
  const { othrfund, seen } = client([apiError(502, "api_error", "bad_gateway"), json(201, referral)]);
  await othrfund.referrals.create(params, { idempotencyKey: "mine-1" });
  assert.deepEqual(
    seen.map((s) => s.headers["Idempotency-Key"]),
    ["mine-1", "mine-1"],
  );
});

test("probe: multipart upload retried after 503 resends identical bytes and boundary", async () => {
  const { othrfund, seen } = client([apiError(503, "api_error", "unavailable"), json(201, { id: "doc_1" })]);
  const file = new File([new Uint8Array([0, 1, 2, 255, 10, 13])], "a.pdf", { type: "application/pdf" });
  await othrfund.referrals.documents.upload("ref_1", { category: "accounting", file } as never);
  const [a, b] = seen;
  assert.ok(a?.body instanceof Uint8Array, "multipart is encoded once to bytes");
  assert.deepEqual(Buffer.from(a.body as Uint8Array), Buffer.from(b?.body as Uint8Array));
  assert.match(a?.headers["Content-Type"] ?? "", /^multipart\/form-data; boundary=/);
  assert.equal(a?.headers["Content-Type"], b?.headers["Content-Type"]);
  assert.equal(a?.headers["Idempotency-Key"], b?.headers["Idempotency-Key"]);
  assert.match(asText(a.body), /filename="a.pdf"/);
  assert.match(asText(a.body), /name="category"\r\n\r\naccounting/);
});

test("probe: a timeout mid-request is retried with the same key", async () => {
  const hang = (signal: AbortSignal | undefined) =>
    new Promise<Response>((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason)));
  const { othrfund, seen } = client([hang, json(201, referral)], { timeout: 30 });
  assert.deepEqual(await othrfund.referrals.create(params), referral);
  assert.equal(seen.length, 2);
  assert.equal(seen[0]?.headers["Idempotency-Key"], seen[1]?.headers["Idempotency-Key"]);
});

test("probe: Retry-After as an HTTP date in the past retries at once", async () => {
  const delays: number[] = [];
  const { fetch, seen } = fakeFetch([
    apiError(429, "rate_limit_error", "rate_limited", { "Retry-After": "Wed, 21 Oct 2015 07:28:00 GMT" }),
    json(200, { ok: true }),
  ]);
  const send = createTransport({
    apiKey: "k",
    baseUrl: "https://x/v1",
    timeout: 1000,
    maxRetries: 2,
    sdkHeader: "typescript/0",
    fetch,
    sleep: async (ms) => {
      delays.push(ms);
    },
  });
  assert.deepEqual(await send({ method: "GET", path: "/me", idempotency: "none" }), { ok: true });
  assert.equal(seen.length, 2);
  assert.deepEqual(delays, [0]);
  assert.equal(parseRetryAfter("-5"), 0);
});

test("probe: maxRetries 0 makes exactly one attempt", async () => {
  const { othrfund, seen } = client([apiError(503, "api_error", "unavailable")], { maxRetries: 0 });
  await assert.rejects(othrfund.me.get(), (e: unknown) => e instanceof OthrfundError && e.status === 503);
  assert.equal(seen.length, 1);
});

test("probe: 401 is not retried and carries type/code/param/issues/requestId", async () => {
  const { othrfund, seen } = client([
    json(
      401,
      {
        error: {
          type: "authentication_error",
          code: "invalid_api_key",
          message: "bad",
          param: "authorization",
          issues: [{ path: "a", message: "b" }],
          doc_url: "https://d",
          request_id: "req_401",
        },
      },
      { "Retry-After": "0" },
    ),
  ]);
  await assert.rejects(othrfund.me.get(), (e: unknown) => {
    assert.ok(e instanceof OthrfundError);
    assert.equal(e.status, 401);
    assert.equal(e.type, "authentication_error");
    assert.equal(e.code, "invalid_api_key");
    assert.equal(e.param, "authorization");
    assert.deepEqual(e.issues, [{ path: "a", message: "b" }]);
    assert.equal(e.requestId, "req_401");
    return true;
  });
  assert.equal(seen.length, 1);
});

test("probe: 409 request_in_progress retries are capped even with a large maxRetries", async () => {
  const inProgress = () => apiError(409, "idempotency_error", "request_in_progress");
  const { othrfund, seen } = client([inProgress(), inProgress(), inProgress(), inProgress(), inProgress()], {
    maxRetries: 4,
  });
  await assert.rejects(
    othrfund.referrals.create(params),
    (e: unknown) => e instanceof OthrfundError && e.status === 409,
  );
  assert.ok(seen.length <= 3, `attempts ${seen.length}`);
});

for (const [name, call] of [
  [
    "webhookEndpoints.create",
    (o: Othrfund) => o.webhookEndpoints.create({ url: "https://x", enabled_events: [] } as never),
  ],
  ["webhookEndpoints.rollSecret", (o: Othrfund) => o.webhookEndpoints.rollSecret("we_1")],
] as const) {
  test(`probe: ${name} sends no Idempotency-Key and is not retried on 5xx`, async () => {
    const { othrfund, seen } = client([apiError(500, "api_error", "internal"), json(200, {})]);
    await assert.rejects(call(othrfund), (e: unknown) => e instanceof OthrfundError && e.status === 500);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.headers["Idempotency-Key"], undefined);
  });

  test(`probe: ${name} is not retried after a network error`, async () => {
    const { othrfund, seen } = client([new TypeError("fetch failed"), json(200, {})]);
    await assert.rejects(call(othrfund), TypeError);
    assert.equal(seen.length, 1);
  });

  test(`probe: ${name} is retried on 429`, async () => {
    const { othrfund, seen } = client([
      apiError(429, "rate_limit_error", "rate_limited"),
      json(200, { secret: "whsec_x" }),
    ]);
    assert.deepEqual(await call(othrfund), { secret: "whsec_x" });
    assert.equal(seen.length, 2);
    assert.equal(seen[1]?.headers["Idempotency-Key"], undefined);
  });
}

test("probe: pagination fetches nothing until awaited and stops when has_more is false", async () => {
  const page = (ids: string[], has_more: boolean, next_cursor: string | null) =>
    json(200, { object: "list", data: ids.map((id) => ({ id })), has_more, next_cursor });
  const { othrfund, seen } = client([
    page(["a", "b"], true, "b"),
    page(["c"], false, "c"),
    page(["never"], false, null),
  ]);
  const pages = othrfund.referrals.list({ status: "screening", limit: 2 } as never);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(seen.length, 0, "no request before await");
  const ids: string[] = [];
  for await (const r of pages) ids.push((r as { id: string }).id);
  assert.deepEqual(ids, ["a", "b", "c"]);
  assert.equal(seen.length, 2, "stops when has_more is false even with a next_cursor");
  const second = new URL(seen[1]?.url ?? "");
  assert.equal(second.searchParams.get("after"), "b");
  assert.equal(second.searchParams.get("status"), "screening", "filters carry over to later pages");
  assert.equal(second.searchParams.get("limit"), "2");
});

test("probe: await on a list returns one page", async () => {
  const { othrfund, seen } = client([
    json(200, { object: "list", data: [{ id: "x" }], has_more: true, next_cursor: "x" }),
  ]);
  const page = await othrfund.events.list();
  assert.equal(page.data.length, 1);
  assert.equal(seen.length, 1);
});

test("probe: apiKey defaults to OTHRFUND_API_KEY; no key is a clear error", () => {
  const saved = process.env.OTHRFUND_API_KEY;
  try {
    process.env.OTHRFUND_API_KEY = "of_test_from_env";
    const { fetch, seen } = fakeFetch([json(200, {})]);
    const o = new Othrfund({ fetch });
    return o.me.get().then(() => {
      assert.equal(seen[0]?.headers.Authorization, "Bearer of_test_from_env");
      assert.equal(seen[0]?.url, "https://api.othrfund.com/v1/me");
      delete process.env.OTHRFUND_API_KEY;
      assert.throws(() => new Othrfund(), /OTHRFUND_API_KEY/);
      assert.throws(() => new Othrfund({ apiKey: "" }), /API key/);
    });
  } finally {
    if (saved === undefined) delete process.env.OTHRFUND_API_KEY;
    else process.env.OTHRFUND_API_KEY = saved;
  }
});

// verifyWebhook: the official Standard Webhooks vector plus edges.
const secret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
const msgId = "msg_p5jXN8AQM9LWM0D4loKWxJek";
const ts = 1614265330;
const body = '{"test": 2432232314}';
const sig = "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=";
const at = (s: number) => new Date(s * 1000);
const hdrs = (o: Record<string, string> = {}) => ({
  "webhook-id": msgId,
  "webhook-timestamp": String(ts),
  "webhook-signature": sig,
  ...o,
});
const signWith = (b: string, t: string, key = secret) =>
  `v1,${createHmac("sha256", Buffer.from(key.slice(6), "base64"))
    .update(`${msgId}.${t}.${b}`)
    .digest("base64")}`;
const refused = (p: Promise<unknown>) => assert.rejects(p, WebhookVerificationError);

test("probe: official vector, string and raw bytes", async () => {
  assert.deepEqual(await verifyWebhook(body, hdrs(), secret, at(ts)), { test: 2432232314 });
  assert.deepEqual(await verifyWebhook(new TextEncoder().encode(body), new Headers(hdrs()), secret, at(ts)), {
    test: 2432232314,
  });
});

test("probe: raw bytes that are not valid UTF-8 are signed as bytes", async () => {
  const bytes = new Uint8Array([0x7b, 0x7d, 0xff]); // "{}" + an invalid byte
  const mac = createHmac("sha256", Buffer.from(secret.slice(6), "base64"))
    .update(Buffer.concat([Buffer.from(`${msgId}.${ts}.`), Buffer.from(bytes)]))
    .digest("base64");
  // The signature check must pass on the exact bytes; the body is not JSON, so it fails only at parsing.
  await assert.rejects(
    verifyWebhook(bytes, hdrs({ "webhook-signature": `v1,${mac}` }), secret, at(ts)),
    (e: unknown) => e instanceof WebhookVerificationError && e.message === "Payload is not JSON",
  );
});

test("probe: tampered body, wrong secret", async () => {
  await refused(verifyWebhook('{"test": 2432232315}', hdrs(), secret, at(ts)));
  await refused(verifyWebhook(`${body} `, hdrs(), secret, at(ts)));
  await refused(verifyWebhook(body, hdrs(), "whsec_QWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXo=", at(ts)));
});

test("probe: timestamp +-300 s passes, +-301 s is refused (signature re-made for each)", async () => {
  for (const delta of [300, -300]) {
    assert.ok(await verifyWebhook(body, hdrs(), secret, at(ts + delta)));
  }
  for (const delta of [301, -301]) {
    await refused(verifyWebhook(body, hdrs(), secret, at(ts + delta)));
  }
  // A freshly signed delivery 301 s in the future, valid signature, still refused.
  const future = String(ts + 301);
  await refused(
    verifyWebhook(
      body,
      hdrs({ "webhook-timestamp": future, "webhook-signature": signWith(body, future) }),
      secret,
      at(ts),
    ),
  );
});

test("probe: non-numeric timestamps are refused even with a matching signature", async () => {
  for (const bad of ["abc", "1614265330.5", "1.6e9", "+1614265330", "-1", " 1614265330", ""]) {
    await refused(
      verifyWebhook(body, hdrs({ "webhook-timestamp": bad, "webhook-signature": signWith(body, bad) }), secret, at(ts)),
    );
  }
});

test("probe: several signatures, one valid, in any position", async () => {
  const wrong = "v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
  for (const s of [`${wrong} ${sig}`, `${sig} ${wrong}`, `v1a,xyz ${wrong} ${sig}`, `garbage ${sig}`]) {
    assert.ok(await verifyWebhook(body, hdrs({ "webhook-signature": s }), secret, at(ts)), s);
  }
  await refused(verifyWebhook(body, hdrs({ "webhook-signature": `${wrong} v2,${sig.slice(3)}` }), secret, at(ts)));
});

test("probe: Node-style headers object with an array value", async () => {
  const h: Record<string, string | string[]> = {
    "Webhook-Id": msgId,
    "WEBHOOK-TIMESTAMP": String(ts),
    "webhook-signature": ["v1,AAAA", sig],
  };
  assert.ok(await verifyWebhook(body, h, secret, at(ts)));
});
