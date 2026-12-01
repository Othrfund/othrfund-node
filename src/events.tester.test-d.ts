// Type tests (tsc --noEmit, never run), SDK-01c tester: what a consumer can rely on in `Event`.
import type {
  Event,
  Othrfund,
  Referral,
  ReferralCreatedEvent,
  ReferralDeclinedEvent,
  ReferralDocument,
  ReferralDocumentAddedEvent,
  ReferralFundingSecuredEvent,
  ReferralStatus,
  ReferralStatusChangedEvent,
  ReferralStatusEventData,
  ReferralWithdrawnEvent,
} from "./index.ts";

// The six cases cover the union: the default branch sees `never`.
export function exhaustive(e: Event): string {
  switch (e.type) {
    case "referral.created":
    case "referral.status_changed":
    case "referral.document_added":
    case "referral.funding_secured":
    case "referral.declined":
    case "referral.withdrawn":
      return e.type;
    default: {
      const rest: never = e;
      return rest;
    }
  }
}

// Fields of the contract's Event stay on every member, and every known type carries the referral.
export function common(e: Event): Referral {
  const id: string = e.id;
  const object: "event" = e.object;
  const version: string = e.api_version;
  const test: boolean = e.test;
  const at: string = e.created_at;
  void [id, object, version, test, at];
  return e.data.object;
}

// The four status events share ReferralStatusEventData; created and document_added do not.
type Data<T extends { data: unknown }> = T["data"];
export const statusData: Data<
  ReferralStatusChangedEvent | ReferralFundingSecuredEvent | ReferralDeclinedEvent | ReferralWithdrawnEvent
>[] = [] as ReferralStatusEventData[];
export function documentAdded(e: ReferralDocumentAddedEvent): ReferralDocument {
  // @ts-expect-error document_added carries no previous status
  void e.data.previous_status;
  return e.data.document;
}
export function created(e: ReferralCreatedEvent): Referral {
  // @ts-expect-error created carries no document
  void e.data.document;
  return e.data.object;
}

// A member is assignable to the union; the union is not assignable to a member.
export const widen = (e: ReferralWithdrawnEvent): Event => e;
// @ts-expect-error an Event may be another type
export const narrowWithoutCheck = (e: Event): ReferralWithdrawnEvent => e;

// `type` and `data` are required on every member (the generated webhook schemas have them optional).
export const typeRequired = (e: Event): string => e.type;
// @ts-expect-error data cannot be left out
export const noData: ReferralCreatedEvent = { ...({} as Omit<ReferralCreatedEvent, "data">) };

// The samples of eventTypes.list narrow like any event.
export async function samples(client: Othrfund): Promise<ReferralStatus | undefined> {
  const page = await client.eventTypes.list();
  for (const t of page.data) {
    if (t.sample.type === "referral.declined") return t.sample.data.previous_status;
  }
  return undefined;
}

// A delivery's payload narrows too.
export async function payload(client: Othrfund): Promise<string | undefined> {
  const d = await client.webhookEndpoints.deliveries.get("we_1", "whd_1");
  return d.payload.type === "referral.document_added" ? d.payload.data.document.filename : undefined;
}
