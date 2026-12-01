// SDK-01c at runtime: what verifyWebhook and events.get/list hand back narrows on
// `type` to that type's `data`, and an event type this SDK does not know passes
// through untouched (only the typing is closed).
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { Othrfund } from "./client.ts";
import type { Event } from "./types.ts";
import { verifyWebhook } from "./webhooks.ts";

const secret = `whsec_${Buffer.from("sdk01c-tester-secret-32-bytes!!!").toString("base64")}`;

function delivery(event: object) {
  const body = JSON.stringify(event);
  const id = (event as { id: string }).id;
  const ts = Math.floor(Date.now() / 1000).toString();
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const sig = createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64");
  return { body, headers: { "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": `v1,${sig}` } };
}

const referral = (status: string) => ({
  id: "ref_1",
  object: "referral",
  status,
  status_changed_at: "2026-12-01T00:00:00Z",
});
const base = (id: string, type: string, data: object) => ({
  id,
  object: "event",
  type,
  api_version: "2026-12-01",
  environment: "sandbox",
  test: false,
  created_at: "2026-12-01T00:00:00Z",
  data,
});

// What a handler written against the union reads, per type.
function read(e: Event): string {
  switch (e.type) {
    case "referral.created":
      return `created:${e.data.object.status}`;
    case "referral.status_changed":
      return `status_changed:${e.data.previous_status}->${e.data.object.status}`;
    case "referral.document_added":
      return `document_added:${e.data.document.id}`;
    case "referral.funding_secured":
      return `funding_secured:${e.data.previous_status}`;
    case "referral.declined":
      return `declined:${e.data.previous_status}`;
    case "referral.withdrawn":
      return `withdrawn:${e.data.previous_status}`;
    default:
      return "unknown";
  }
}

const known: [object, string][] = [
  [base("evt_1", "referral.created", { object: referral("submitted") }), "created:submitted"],
  [
    base("evt_2", "referral.status_changed", { object: referral("screening"), previous_status: "data_collection" }),
    "status_changed:data_collection->screening",
  ],
  [
    base("evt_3", "referral.document_added", { object: referral("submitted"), document: { id: "doc_1" } }),
    "document_added:doc_1",
  ],
  [
    base("evt_4", "referral.funding_secured", { object: referral("funding_secured"), previous_status: "matched" }),
    "funding_secured:matched",
  ],
  [
    base("evt_5", "referral.declined", { object: referral("declined"), previous_status: "screening" }),
    "declined:screening",
  ],
  [
    base("evt_6", "referral.withdrawn", { object: referral("withdrawn"), previous_status: "submitted" }),
    "withdrawn:submitted",
  ],
];

for (const [event, expected] of known) {
  const type = (event as { type: string }).type;
  test(`verifyWebhook returns a ${type} delivery that narrows on type`, async () => {
    const { body, headers } = delivery(event);
    const verified = await verifyWebhook(body, headers, secret);
    assert.deepEqual(verified, event);
    assert.equal(read(verified), expected);
  });
}

test("an event type this SDK does not know verifies and reaches the default branch", async () => {
  const future = base("evt_9", "payout.created", { object: { id: "po_1", object: "payout" } });
  const { body, headers } = delivery(future);
  const verified = await verifyWebhook(body, headers, secret);
  assert.deepEqual(verified, future);
  assert.equal(read(verified), "unknown");
});

test("events.get and events.list hand back the events as sent, unknown types included", async () => {
  const events = [known[1]?.[0], base("evt_9", "payout.created", { object: { id: "po_1" } })];
  const fetch = (async (input: string | URL) => {
    const url = new URL(String(input));
    const body = url.pathname.endsWith("/events")
      ? { object: "list", data: events, has_more: false, next_cursor: null }
      : events[0];
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  const othrfund = new Othrfund({ apiKey: "of_test_k", baseUrl: "https://api.example/v1", fetch });

  const one = await othrfund.events.get("evt_2");
  assert.equal(read(one), "status_changed:data_collection->screening");
  const page = await othrfund.events.list();
  assert.deepEqual(page.data.map(read), ["status_changed:data_collection->screening", "unknown"]);
});
