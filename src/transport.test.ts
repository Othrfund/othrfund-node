// Retries, idempotency and errors of the transport, with a fake fetch and a
// fake sleep that records every delay.
import assert from "node:assert/strict";
import { test } from "node:test";
import { OthrfundError } from "./errors.ts";
import { encodeMultipart } from "./multipart.ts";
import { type Call, createTransport, MAX_IN_PROGRESS_RETRIES, parseRetryAfter } from "./transport.ts";

interface Seen {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

type Reply = Response | Error | (() => Response);

function fakeFetch(replies: Reply[]) {
  const seen: Seen[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>));
    const raw = init?.body;
    const body =
      raw === undefined || raw === null
        ? undefined
        : typeof raw === "string"
          ? raw
          : Buffer.from(raw as Uint8Array).toString("latin1");
    seen.push({ url: String(input), method: init?.method ?? "GET", headers, body });
    const reply = replies.shift();
    if (reply === undefined) throw new Error("fake fetch: no reply left");
    if (reply instanceof Error) throw reply;
    return typeof reply === "function" ? reply() : reply;
  };
  return { fetch: fetch as typeof globalThis.fetch, seen };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

const apiError = (status: number, type: string, code: string, headers: Record<string, string> = {}) =>
  json(
    status,
    {
      error: {
        type,
        code,
        message: "…",
        param: null,
        issues: [],
        doc_url: `https://developer.othrfund.com/docs/errors#${code}`,
        request_id: "req_1",
      },
    },
    headers,
  );

function transport(replies: Reply[], maxRetries = 2) {
  const { fetch, seen } = fakeFetch(replies);
  const delays: number[] = [];
  const send = createTransport({
    apiKey: "of_test_key",
    baseUrl: "https://api.example/v1/",
    timeout: 1000,
    maxRetries,
    sdkHeader: "typescript/9.9.9",
    fetch,
    sleep: async (ms) => {
      delays.push(ms);
    },
  });
  return { send, seen, delays };
}

const createCall: Call = { method: "POST", path: "/referrals", body: { a: 1 }, idempotency: "key" };
const getCall: Call = { method: "GET", path: "/me", idempotency: "none" };

test("every request sends the key, the API version and the SDK header", async () => {
  const { send, seen } = transport([json(200, { ok: true })]);
  assert.deepEqual(await send(getCall), { ok: true });
  assert.equal(seen[0]?.url, "https://api.example/v1/me");
  assert.equal(seen[0]?.headers.Authorization, "Bearer of_test_key");
  assert.equal(seen[0]?.headers["Othrfund-Version"], "2026-12-01");
  assert.equal(seen[0]?.headers["Othrfund-SDK"], "typescript/9.9.9");
  assert.equal(seen[0]?.headers["Idempotency-Key"], undefined, "a GET has no idempotency key");
});

test("query parameters skip undefined and null", async () => {
  const { send, seen } = transport([json(200, {})]);
  await send({
    ...getCall,
    path: "/referrals",
    query: { limit: 2, after: undefined, status: null, "created[gte]": "x" },
  });
  assert.equal(seen[0]?.url, "https://api.example/v1/referrals?limit=2&created%5Bgte%5D=x");
});

test("a 5xx is retried with backoff and then succeeds", async () => {
  const { send, seen, delays } = transport([apiError(503, "api_error", "unavailable"), json(200, { ok: 1 })]);
  assert.deepEqual(await send(getCall), { ok: 1 });
  assert.equal(seen.length, 2);
  assert.equal(delays.length, 1);
  assert.ok(delays[0] !== undefined && delays[0] >= 250 && delays[0] <= 500, `first backoff ${delays[0]}`);
});

test("a 429 waits for Retry-After before the retry", async () => {
  const { send, delays } = transport([
    apiError(429, "rate_limit_error", "rate_limited", { "Retry-After": "3" }),
    json(200, {}),
  ]);
  await send(getCall);
  assert.deepEqual(delays, [3000]);
});

test("Retry-After as an HTTP date, and nonsense ignored", () => {
  const now = Date.parse("2026-12-01T10:00:00Z");
  assert.equal(parseRetryAfter("Tue, 01 Dec 2026 10:00:02 GMT", now), 2000);
  assert.equal(parseRetryAfter("Tue, 01 Dec 2026 09:00:00 GMT", now), 0);
  assert.equal(parseRetryAfter("soon", now), null);
  assert.equal(parseRetryAfter(null, now), null);
  assert.equal(parseRetryAfter("3600", now), 60_000, "capped at a minute");
});

test("the retries stop at maxRetries and throw the last error", async () => {
  const { send, seen } = transport(
    [
      apiError(500, "api_error", "internal"),
      apiError(502, "api_error", "internal"),
      apiError(503, "api_error", "unavailable"),
    ],
    2,
  );
  await assert.rejects(send(getCall), (err: unknown) => err instanceof OthrfundError && err.status === 503);
  assert.equal(seen.length, 3);
});

test("maxRetries 0 makes one attempt", async () => {
  const { send, seen } = transport([apiError(500, "api_error", "internal")], 0);
  await assert.rejects(send(getCall), OthrfundError);
  assert.equal(seen.length, 1);
});

test("a POST keeps one generated Idempotency-Key and the exact same bytes across its retries", async () => {
  const { send, seen } = transport([
    new TypeError("fetch failed"),
    apiError(500, "api_error", "internal"),
    json(201, { id: "ref_1" }),
  ]);
  await send(createCall);
  assert.equal(seen.length, 3);
  const keys = new Set(seen.map((s) => s.headers["Idempotency-Key"]));
  assert.equal(keys.size, 1);
  const [key] = keys;
  assert.match(key ?? "", /^[0-9a-f-]{36}$/);
  assert.deepEqual(new Set(seen.map((s) => s.body)), new Set(['{"a":1}']));
});

test("two POSTs get two different keys; a caller's own key is sent as it is", async () => {
  const { send, seen } = transport([
    json(201, {}),
    json(201, {}),
    apiError(500, "api_error", "internal"),
    json(201, {}),
  ]);
  await send(createCall);
  await send(createCall);
  await send({ ...createCall, idempotencyKey: "my-key-1" });
  assert.notEqual(seen[0]?.headers["Idempotency-Key"], seen[1]?.headers["Idempotency-Key"]);
  assert.equal(seen[2]?.headers["Idempotency-Key"], "my-key-1");
  assert.equal(seen[3]?.headers["Idempotency-Key"], "my-key-1", "kept on the retry");
});

test("a multipart POST resends the exact same bytes, boundary included", async () => {
  const form = await encodeMultipart(
    "accounting",
    new File(["%PDF-1.7 fixture"], "accounts.pdf", { type: "application/pdf" }),
  );
  const { send, seen } = transport([apiError(503, "api_error", "unavailable"), json(201, { id: "doc_1" })]);
  await send({ method: "POST", path: "/referrals/ref_1/documents", body: form, idempotency: "key" });
  const [first, second] = seen;
  assert.ok(first && second);
  assert.match(first.headers["Content-Type"] ?? "", /^multipart\/form-data; boundary=othrfund-[0-9a-f]{32}$/);
  assert.equal(first.headers["Content-Type"], second.headers["Content-Type"]);
  assert.equal(first.body, second.body);
  assert.ok(first.body?.includes('filename="accounts.pdf"'));
  assert.ok(first.body?.includes("%PDF-1.7 fixture"));
});

test(`409 request_in_progress is retried at most ${MAX_IN_PROGRESS_RETRIES} times, whatever maxRetries says`, async () => {
  const inProgress = () => apiError(409, "idempotency_error", "request_in_progress");
  const { send, seen } = transport([inProgress, inProgress, inProgress, inProgress, inProgress], 10);
  await assert.rejects(
    send(createCall),
    (err: unknown) => err instanceof OthrfundError && err.code === "request_in_progress",
  );
  assert.equal(seen.length, 1 + MAX_IN_PROGRESS_RETRIES);
});

test("409 request_in_progress then success", async () => {
  const { send, seen } = transport([
    apiError(409, "idempotency_error", "request_in_progress"),
    json(201, { id: "ref_1" }),
  ]);
  assert.deepEqual(await send(createCall), { id: "ref_1" });
  assert.equal(seen[0]?.headers["Idempotency-Key"], seen[1]?.headers["Idempotency-Key"]);
});

test("other 4xx answers are not retried and carry the envelope", async () => {
  const body = {
    error: {
      type: "invalid_request_error",
      code: "validation_error",
      message: "Invalid referral",
      param: "company.name",
      issues: [{ path: "company.name", message: "is required" }],
      doc_url: "https://developer.othrfund.com/docs/errors#validation_error",
      request_id: "req_abc",
    },
  };
  const { send, seen } = transport([json(422, body), json(409, {})]);
  const err = await send(createCall).catch((e: unknown) => e);
  assert.ok(err instanceof OthrfundError);
  assert.equal(seen.length, 1);
  assert.equal(err.status, 422);
  assert.equal(err.type, "invalid_request_error");
  assert.equal(err.code, "validation_error");
  assert.equal(err.param, "company.name");
  assert.deepEqual(err.issues, [{ path: "company.name", message: "is required" }]);
  assert.equal(err.requestId, "req_abc");
  assert.equal(err.docUrl, "https://developer.othrfund.com/docs/errors#validation_error");
  assert.equal(err.message, "Invalid referral");
});

test("409 already_exists is not retried", async () => {
  const { send, seen } = transport([apiError(409, "conflict_error", "already_exists"), json(201, {})]);
  await assert.rejects(
    send(createCall),
    (err: unknown) => err instanceof OthrfundError && err.code === "already_exists",
  );
  assert.equal(seen.length, 1);
});

test("a response without an envelope becomes api_error / unexpected_response with the header's request id", async () => {
  const { send } = transport([
    new Response("<html>bad gateway</html>", { status: 400, headers: { "X-Request-Id": "req_hdr" } }),
  ]);
  const err = await send(getCall).catch((e: unknown) => e);
  assert.ok(err instanceof OthrfundError);
  assert.equal(err.type, "api_error");
  assert.equal(err.code, "unexpected_response");
  assert.equal(err.requestId, "req_hdr");
  assert.deepEqual(err.issues, []);
  assert.equal(err.param, null);
});

test("a network error after the last retry is thrown as it is", async () => {
  const { send, seen } = transport([new TypeError("a"), new TypeError("b"), new TypeError("fetch failed")]);
  await assert.rejects(send(getCall), { name: "TypeError", message: "fetch failed" });
  assert.equal(seen.length, 3);
});

test("an unsafe POST (endpoint create, roll_secret) has no key and is retried only on 429", async () => {
  const unsafe: Call = {
    method: "POST",
    path: "/webhook_endpoints",
    body: { url: "https://x" },
    idempotency: "unsafe",
  };
  const a = transport([apiError(429, "rate_limit_error", "rate_limited", { "Retry-After": "0" }), json(201, {})]);
  await a.send(unsafe);
  assert.equal(a.seen.length, 2);
  assert.equal(a.seen[0]?.headers["Idempotency-Key"], undefined);

  const b = transport([apiError(500, "api_error", "internal"), json(201, {})]);
  await assert.rejects(b.send(unsafe), OthrfundError);
  assert.equal(b.seen.length, 1);

  const c = transport([new TypeError("fetch failed"), json(201, {})]);
  await assert.rejects(c.send(unsafe), TypeError);
  assert.equal(c.seen.length, 1);
});

test("a 2xx whose body is not JSON, or is empty, becomes api_error / unexpected_response", async () => {
  for (const body of ["<html>ok</html>", ""]) {
    const { send } = transport([new Response(body, { status: 200, headers: { "X-Request-Id": "req_2xx" } })]);
    const err = await send(getCall).catch((e: unknown) => e);
    assert.ok(err instanceof OthrfundError, `body ${JSON.stringify(body)}`);
    assert.equal(err.status, 200);
    assert.equal(err.type, "api_error");
    assert.equal(err.code, "unexpected_response");
    assert.equal(err.requestId, "req_2xx");
  }
});

test("a 30x is never followed or retried: it is api_error / unexpected_response with its status", async () => {
  const redirect = new Response(JSON.stringify({ object: "list", data: [] }), {
    status: 301,
    headers: { Location: "https://api.example/v1/referrals", "X-Request-Id": "req_301" },
  });
  // What fetch gives for a redirect under redirect: "manual" in a browser: an opaque response with status 0.
  const opaque = {
    type: "opaqueredirect",
    status: 0,
    ok: false,
    headers: new Headers(),
    body: null,
  } as unknown as Response;
  for (const [reply, status] of [
    [redirect, 301],
    [opaque, 0],
  ] as const) {
    const inits: RequestInit[] = [];
    const send = createTransport({
      apiKey: "of_test_key",
      baseUrl: "https://api.example/v1",
      timeout: 1000,
      maxRetries: 3,
      sdkHeader: "typescript/9.9.9",
      fetch: (async (_url: string, init: RequestInit) => {
        inits.push(init);
        return reply;
      }) as unknown as typeof fetch,
      sleep: async () => {},
    });
    const err = await send(createCall).catch((e: unknown) => e);
    assert.ok(err instanceof OthrfundError, `status ${status}`);
    assert.equal(err.status, status);
    assert.equal(err.type, "api_error");
    assert.equal(err.code, "unexpected_response");
    assert.equal(inits.length, 1, "not retried");
    assert.equal(inits[0]?.redirect, "manual", "not followed");
  }
});
