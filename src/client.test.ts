// The client's methods end to end over a fake fetch: paths, bodies,
// per-request idempotency keys, pagination and the API-key default.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Othrfund, VERSION } from "./client.ts";
import { OthrfundError } from "./errors.ts";

interface Seen {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: unknown;
}

function client(handler: (seen: Seen) => Response, extra: { maxRetries?: number } = {}) {
  const seen: Seen[] = [];
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const raw = init?.body;
    const body = typeof raw === "string" ? JSON.parse(raw) : raw;
    const s = {
      method: init?.method ?? "GET",
      url: new URL(String(input)),
      headers: init?.headers as Record<string, string>,
      body,
    };
    seen.push(s);
    return handler(s);
  }) as typeof globalThis.fetch;
  return { othrfund: new Othrfund({ apiKey: "of_test_k", baseUrl: "https://api.example/v1", fetch, ...extra }), seen };
}

const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

test("VERSION matches package.json and goes into Othrfund-SDK", async () => {
  const pkg = JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")) as { version: string };
  assert.equal(VERSION, pkg.version);
  const { othrfund, seen } = client(() => ok({ object: "me" }));
  await othrfund.me.get();
  assert.equal(seen[0]?.headers["Othrfund-SDK"], `typescript/${pkg.version}`);
});

test("the API key defaults to OTHRFUND_API_KEY, and none at all throws", () => {
  const saved = process.env.OTHRFUND_API_KEY;
  try {
    process.env.OTHRFUND_API_KEY = "of_test_env";
    assert.ok(new Othrfund());
    delete process.env.OTHRFUND_API_KEY;
    assert.throws(() => new Othrfund(), /OTHRFUND_API_KEY/);
  } finally {
    if (saved === undefined) delete process.env.OTHRFUND_API_KEY;
    else process.env.OTHRFUND_API_KEY = saved;
  }
});

test("each method calls its operation's method and path", async () => {
  const { othrfund, seen } = client(() => ok({ object: "list", data: [], has_more: false, next_cursor: null }));
  const form = { category: "accounting" as const, file: new File(["x"], "a.pdf") };
  const calls: [() => PromiseLike<unknown>, string, string][] = [
    [() => othrfund.referrals.create({} as never), "POST", "/v1/referrals"],
    [() => othrfund.referrals.get("ref_1"), "GET", "/v1/referrals/ref_1"],
    [() => othrfund.referrals.list(), "GET", "/v1/referrals"],
    [() => othrfund.referrals.documents.upload("ref_1", form), "POST", "/v1/referrals/ref_1/documents"],
    [() => othrfund.referrals.withdraw("ref_1"), "POST", "/v1/referrals/ref_1/withdraw"],
    [
      () => othrfund.sandbox.referrals.advance("ref_1", { to: "screening" }),
      "POST",
      "/v1/sandbox/referrals/ref_1/advance",
    ],
    [() => othrfund.events.list(), "GET", "/v1/events"],
    [() => othrfund.events.get("evt_1"), "GET", "/v1/events/evt_1"],
    [() => othrfund.eventTypes.list(), "GET", "/v1/event_types"],
    [() => othrfund.webhookEndpoints.list(), "GET", "/v1/webhook_endpoints"],
    [() => othrfund.webhookEndpoints.create({ url: "https://x" }), "POST", "/v1/webhook_endpoints"],
    [() => othrfund.webhookEndpoints.get("we_1"), "GET", "/v1/webhook_endpoints/we_1"],
    [() => othrfund.webhookEndpoints.update("we_1", {}), "PATCH", "/v1/webhook_endpoints/we_1"],
    [() => othrfund.webhookEndpoints.delete("we_1"), "DELETE", "/v1/webhook_endpoints/we_1"],
    [() => othrfund.webhookEndpoints.rollSecret("we_1"), "POST", "/v1/webhook_endpoints/we_1/roll_secret"],
    [
      () => othrfund.webhookEndpoints.test("we_1", { event_type: "referral.created" }),
      "POST",
      "/v1/webhook_endpoints/we_1/test",
    ],
    [() => othrfund.webhookEndpoints.deliveries.list("we_1"), "GET", "/v1/webhook_endpoints/we_1/deliveries"],
    [
      () => othrfund.webhookEndpoints.deliveries.get("we_1", "wd_1"),
      "GET",
      "/v1/webhook_endpoints/we_1/deliveries/wd_1",
    ],
    [
      () => othrfund.webhookEndpoints.deliveries.retry("we_1", "wd_1"),
      "POST",
      "/v1/webhook_endpoints/we_1/deliveries/wd_1/retry",
    ],
    [() => othrfund.logs.list(), "GET", "/v1/logs"],
    [() => othrfund.logs.get("req_1"), "GET", "/v1/logs/req_1"],
    [() => othrfund.me.get(), "GET", "/v1/me"],
  ];
  for (const [run, method, path] of calls) {
    await run();
    const last = seen.at(-1);
    assert.equal(`${last?.method} ${last?.url.pathname}`, `${method} ${path}`);
  }
  const keyed = seen.filter((s) => s.headers["Idempotency-Key"]).map((s) => s.url.pathname);
  assert.deepEqual(keyed, [
    "/v1/referrals",
    "/v1/referrals/ref_1/documents",
    "/v1/referrals/ref_1/withdraw",
    "/v1/sandbox/referrals/ref_1/advance",
    "/v1/webhook_endpoints/we_1/test",
    "/v1/webhook_endpoints/we_1/deliveries/wd_1/retry",
  ]);
});

test("path ids are escaped", async () => {
  const { othrfund, seen } = client(() => ok({}));
  await othrfund.referrals.get("ref_1/../x");
  assert.equal(seen[0]?.url.pathname, "/v1/referrals/ref_1%2F..%2Fx");
});

test("create sends the JSON body and the caller's idempotency key", async () => {
  const { othrfund, seen } = client(() => ok({ id: "ref_1", object: "referral" }, 201));
  const params = {
    external_id: "swoop-123",
    company: { name: "Fixture 1 Ltd", country: "GB" },
    contact: { name: "Fixture Contact", email: "contact@fixture1.example" },
  };
  const referral = await othrfund.referrals.create(params, { idempotencyKey: "swoop-123-create" });
  assert.equal(referral.id, "ref_1");
  assert.deepEqual(seen[0]?.body, params);
  assert.equal(seen[0]?.headers["Content-Type"], "application/json");
  assert.equal(seen[0]?.headers["Idempotency-Key"], "swoop-123-create");
});

test("a POST retried after 503 + Retry-After: 0 keeps its key", async () => {
  let n = 0;
  const { othrfund, seen } = client(() =>
    n++ === 0
      ? new Response(JSON.stringify({ error: { type: "api_error", code: "unavailable" } }), {
          status: 503,
          headers: { "Retry-After": "0" },
        })
      : ok({ id: "ref_1" }),
  );
  await othrfund.referrals.withdraw("ref_1");
  assert.equal(seen.length, 2);
  assert.ok(seen[0]?.headers["Idempotency-Key"]);
  assert.equal(seen[0]?.headers["Idempotency-Key"], seen[1]?.headers["Idempotency-Key"]);
});

test("errors are OthrfundError with the envelope", async () => {
  const { othrfund } = client(
    () =>
      new Response(
        JSON.stringify({
          error: {
            type: "conflict_error",
            code: "already_exists",
            message: "…",
            param: "ref_9",
            issues: [],
            request_id: "req_2",
          },
        }),
        { status: 409 },
      ),
  );
  const err = await othrfund.referrals.create({} as never).catch((e: unknown) => e);
  assert.ok(err instanceof OthrfundError);
  assert.deepEqual(
    [err.status, err.type, err.code, err.param, err.requestId],
    [409, "conflict_error", "already_exists", "ref_9", "req_2"],
  );
});

test("await list() gives one page; for await walks every page through next_cursor", async () => {
  const pages: Record<string, unknown> = {
    "": { object: "list", data: [{ id: "a" }, { id: "b" }], has_more: true, next_cursor: "b" },
    b: { object: "list", data: [{ id: "c" }], has_more: true, next_cursor: "c" },
    c: { object: "list", data: [], has_more: false, next_cursor: null },
  };
  const { othrfund, seen } = client((s) => ok(pages[s.url.searchParams.get("after") ?? ""]));

  const page = await othrfund.referrals.list({ limit: 2, status: "screening" });
  assert.deepEqual(
    page.data.map((r) => r.id),
    ["a", "b"],
  );
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.url.search, "?limit=2&status=screening");

  const ids: string[] = [];
  for await (const referral of othrfund.referrals.list({ limit: 2, status: "screening" })) ids.push(referral.id);
  assert.deepEqual(ids, ["a", "b", "c"]);
  assert.deepEqual(
    seen.slice(1).map((s) => s.url.search),
    ["?limit=2&status=screening", "?limit=2&status=screening&after=b", "?limit=2&status=screening&after=c"],
  );
});

test("a list started with after begins there; nothing is fetched until awaited", async () => {
  const { othrfund, seen } = client(() => ok({ object: "list", data: [], has_more: false, next_cursor: null }));
  const pending = othrfund.events.list({ after: "evt_5" });
  assert.equal(seen.length, 0);
  await pending;
  assert.equal(seen[0]?.url.searchParams.get("after"), "evt_5");
});

test("uploading the same file twice with one idempotencyKey sends identical bytes and Content-Type", async () => {
  const { othrfund, seen } = client(() => ok({ id: "doc_1", object: "referral_document" }, 201));
  const upload = () =>
    othrfund.referrals.documents.upload(
      "ref_1",
      { category: "accounting", file: new File(["%PDF-1.7 fixture"], "accounts.pdf", { type: "application/pdf" }) },
      { idempotencyKey: "upload-1" },
    );
  await upload();
  await upload();
  const [a, b] = seen;
  assert.ok(a && b);
  assert.equal(a.headers["Idempotency-Key"], "upload-1");
  assert.equal(b.headers["Idempotency-Key"], "upload-1");
  assert.equal(a.headers["Content-Type"], b.headers["Content-Type"]);
  assert.match(a.headers["Content-Type"] ?? "", /^multipart\/form-data; boundary=othrfund-[0-9a-f]{32}$/);
  assert.deepEqual(a.body, b.body);
});

test("upload of a Blob without filename throws before sending; with filename it is sent", async () => {
  const { othrfund, seen } = client(() => ok({ id: "doc_1" }, 201));
  await assert.rejects(
    othrfund.referrals.documents.upload("ref_1", { category: "accounting", file: new Blob(["x"]) }),
    /filename/,
  );
  assert.equal(seen.length, 0);
  await othrfund.referrals.documents.upload("ref_1", {
    category: "accounting",
    file: new Blob(["x"]),
    filename: "a.csv",
  });
  assert.equal(seen.length, 1);
});
