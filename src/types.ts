// Named types over the generated contract (src/generated/openapi.ts, `make gen`).
import type { components, operations } from "./generated/openapi.ts";

type S = components["schemas"];

export type Money = S["Money"];
export type Metadata = S["Metadata"];
export type Referral = S["Referral"];
export type ReferralStatus = S["ReferralStatus"];
export type ReferralDocument = S["ReferralDocument"];
export type ReferralCreateParams = S["ReferralCreateParams"];
export type DocumentCategory = S["DocumentCategory"];
export type SandboxReferralAdvanceParams = S["SandboxReferralAdvanceParams"];
export type EventType = Omit<S["EventType"], "sample"> & { sample: Event };
export type EventTypeName = S["EventTypeName"];
export type WebhookEndpoint = S["WebhookEndpoint"];
export type WebhookEndpointWithSecret = S["WebhookEndpointWithSecret"];
export type WebhookEndpointCreateParams = S["WebhookEndpointCreateParams"];
export type WebhookEndpointUpdateParams = S["WebhookEndpointUpdateParams"];
export type WebhookEndpointRollSecretParams = S["WebhookEndpointRollSecretParams"];
export type WebhookEndpointTestParams = S["WebhookEndpointTestParams"];
export type DeletedWebhookEndpoint = S["DeletedWebhookEndpoint"];
export type WebhookDelivery = S["WebhookDelivery"];
export type WebhookDeliveryWithAttempts = Omit<S["WebhookDeliveryWithAttempts"], "payload"> & { payload: Event };
export type RequestLog = S["RequestLog"];
export type RequestLogDetail = S["RequestLogDetail"];
export type Me = S["Me"];
export type ErrorIssue = S["ErrorIssue"];
export type ErrorEnvelope = S["Error"]["error"];

// The contract's generic `Event` has an untyped `data` (generated as
// `Record<string, never>`); the typed shapes live in the six webhook schemas,
// generated as `Event & { type?: …; data?: … }`. Take that second part and
// make `type` and `data` required, so `Event` narrows on `type`.
type EventBase = Omit<S["Event"], "type" | "data">;
// A mismatch after regen yields never; events.test-d.ts catches it.
type Typed<K extends keyof S> = S[K] extends S["Event"] & (infer X extends { type?: string; data?: object })
  ? EventBase & { type: NonNullable<X["type"]>; data: NonNullable<X["data"]> }
  : never;

export type ReferralCreatedEvent = Typed<"ReferralCreatedEvent">;
export type ReferralStatusChangedEvent = Typed<"ReferralStatusChangedEvent">;
export type ReferralDocumentAddedEvent = Typed<"ReferralDocumentAddedEvent">;
export type ReferralFundingSecuredEvent = Typed<"ReferralFundingSecuredEvent">;
export type ReferralDeclinedEvent = Typed<"ReferralDeclinedEvent">;
export type ReferralWithdrawnEvent = Typed<"ReferralWithdrawnEvent">;
export type ReferralStatusEventData = S["ReferralStatusEventData"];

/**
 * An event: switch on `type` and `data` takes that type's shape. Types added
 * after this SDK version can still arrive at runtime. The union is closed, so
 * in a `default` branch `e` is `never`; widen it to log such an event:
 *
 *   default: {
 *     const unknown = e as { type: string; id: string };
 *     console.log("unhandled", unknown.type, unknown.id);
 *   }
 */
export type Event =
  | ReferralCreatedEvent
  | ReferralStatusChangedEvent
  | ReferralDocumentAddedEvent
  | ReferralFundingSecuredEvent
  | ReferralDeclinedEvent
  | ReferralWithdrawnEvent;

/** The query parameters of an operation, by operationId. */
export type Query<K extends keyof operations> = NonNullable<operations[K]["parameters"]["query"]>;

/** One page of a list: `{ object: "list", data, has_more, next_cursor }`. */
export interface Page<T> {
  object: "list";
  data: T[];
  has_more: boolean;
  next_cursor: string | null;
}

/** Options of a single POST that accepts an `Idempotency-Key`. */
export interface RequestOptions {
  /** Sent as `Idempotency-Key`. Without it the SDK makes one, reused across the request's retries. */
  idempotencyKey?: string;
}

/** The body of `referrals.documents.upload`: the file and its category. */
export interface DocumentUploadParams {
  category: DocumentCategory;
  /** A `File`, or a `Blob` together with `filename`. */
  file: Blob;
  /**
   * The file name, with its extension (`accounts-2025.pdf`): required for a
   * plain `Blob`, optional for a `File` (it overrides `File.name`). Without any
   * name the upload throws before sending, since the API refuses it (415).
   * A `\`, `"`, CR or LF in the name is sent %-encoded (`%5C`, `%22`, `%0D`, `%0A`).
   */
  filename?: string;
}
