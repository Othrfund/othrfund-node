// Type tests, checked by `tsc --noEmit` (not run): `Event.data` narrows on `type` without casts.
import type { components } from "./generated/openapi.ts";
import type {
  Event,
  EventType,
  Othrfund,
  Referral,
  ReferralStatus,
  verifyWebhook,
  WebhookDeliveryWithAttempts,
} from "./index.ts";

// The union covers exactly the contract's event types, both ways: a seventh
// webhook type in openapi.yaml (or a Typed<K> that became never) fails here.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
export const eventTypesMatchContract: Same<components["schemas"]["EventTypeNameParam"], Event["type"]> = true;

export function handle(e: Event): ReferralStatus | string | undefined {
  switch (e.type) {
    case "referral.created":
      return e.data.object.status;
    case "referral.status_changed": {
      const now: ReferralStatus = e.data.object.status;
      const before: ReferralStatus = e.data.previous_status;
      return `${before} -> ${now}`;
    }
    case "referral.document_added":
      return e.data.document.id;
    case "referral.funding_secured":
    case "referral.declined":
    case "referral.withdrawn":
      return e.data.previous_status;
    default:
      return undefined;
  }
}

// The `default` branch from the `Event` JSDoc compiles as written, where `e` is `never`.
export function logUnhandled(e: Event): void {
  switch (e.type) {
    case "referral.created":
    case "referral.status_changed":
    case "referral.document_added":
    case "referral.funding_secured":
    case "referral.declined":
    case "referral.withdrawn":
      return;
    default: {
      const closed: never = e;
      void closed;
      const unknown = e as { type: string; id: string };
      console.log("unhandled", unknown.type, unknown.id);
    }
  }
}

export function narrowing(e: Event): void {
  if (e.type === "referral.status_changed") {
    const referral: Referral = e.data.object;
    const previous: ReferralStatus = e.data.previous_status;
    void referral;
    void previous;
    // @ts-expect-error a status change has no document
    void e.data.document;
    // @ts-expect-error not a field of the referral
    void e.data.object.nope;
  }
  if (e.type === "referral.created") {
    // @ts-expect-error created carries no previous status
    void e.data.previous_status;
  }
  // @ts-expect-error data is unknown until type is checked
  void e.data.previous_status;
  // @ts-expect-error not an event type
  if (e.type === "referral.nope") return;
}

// The SDK entry points hand back the typed union.
export async function entryPoints(client: Othrfund, verify: typeof verifyWebhook): Promise<void> {
  const one: Event = await client.events.get("evt_1");
  const page = await client.events.list();
  const listed: Event | undefined = page.data[0];
  const verified: Event = await verify("{}", {}, "whsec_");
  const sample: Event = ({} as EventType).sample;
  const payload: Event = ({} as WebhookDeliveryWithAttempts).payload;
  void [one, listed, verified, sample, payload];
}
