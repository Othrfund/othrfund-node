import { encodeMultipart } from "./multipart.ts";
import { PagePromise } from "./pagination.ts";
import { type Call, createTransport, type Send } from "./transport.ts";
import type {
  DeletedWebhookEndpoint,
  DocumentUploadParams,
  Event,
  EventType,
  Me,
  Page,
  Query,
  Referral,
  ReferralCreateParams,
  ReferralDocument,
  RequestLog,
  RequestLogDetail,
  RequestOptions,
  SandboxReferralAdvanceParams,
  WebhookDelivery,
  WebhookDeliveryWithAttempts,
  WebhookEndpoint,
  WebhookEndpointCreateParams,
  WebhookEndpointRollSecretParams,
  WebhookEndpointTestParams,
  WebhookEndpointUpdateParams,
  WebhookEndpointWithSecret,
} from "./types.ts";

export const VERSION = "0.1.0";
export const DEFAULT_BASE_URL = "https://api.othrfund.com/v1";

export interface OthrfundOptions {
  /** Defaults to the `OTHRFUND_API_KEY` environment variable. */
  apiKey?: string;
  /** Defaults to `https://api.othrfund.com/v1`. */
  baseUrl?: string;
  /** Milliseconds per attempt; default 60 000. */
  timeout?: number;
  /** Retries after the first attempt; default 2. */
  maxRetries?: number;
  /** A fetch implementation; defaults to the global fetch. */
  fetch?: typeof fetch;
}

const seg = (id: string) => encodeURIComponent(id);

function list<T>(send: Send, path: string, query?: object): PagePromise<T> {
  return new PagePromise<T>(
    (after) => send<Page<T>>({ method: "GET", path, query: { ...query, after }, idempotency: "none" }),
    (query as { after?: string } | undefined)?.after,
  );
}

const get = <T>(send: Send, path: string) => send<T>({ method: "GET", path, idempotency: "none" });

function post<T>(send: Send, path: string, body: unknown, options?: RequestOptions): Promise<T> {
  const call: Call = { method: "POST", path, body, idempotency: "key", idempotencyKey: options?.idempotencyKey };
  return send<T>(call);
}

function referralsResource(send: Send) {
  return {
    create: (params: ReferralCreateParams, options?: RequestOptions) =>
      post<Referral>(send, "/referrals", params, options),
    get: (id: string) => get<Referral>(send, `/referrals/${seg(id)}`),
    list: (query?: Query<"listReferrals">) => list<Referral>(send, "/referrals", query),
    withdraw: (id: string, options?: RequestOptions) =>
      post<Referral>(send, `/referrals/${seg(id)}/withdraw`, undefined, options),
    documents: {
      upload: async (id: string, params: DocumentUploadParams, options?: RequestOptions) => {
        const body = await encodeMultipart(params.category, params.file, params.filename);
        return post<ReferralDocument>(send, `/referrals/${seg(id)}/documents`, body, options);
      },
    },
  };
}

function sandboxResource(send: Send) {
  return {
    referrals: {
      advance: (id: string, params: SandboxReferralAdvanceParams, options?: RequestOptions) =>
        post<Referral>(send, `/sandbox/referrals/${seg(id)}/advance`, params, options),
    },
  };
}

function webhookEndpointsResource(send: Send) {
  const endpoint = (id: string) => `/webhook_endpoints/${seg(id)}`;
  return {
    list: (query?: Query<"listWebhookEndpoints">) => list<WebhookEndpoint>(send, "/webhook_endpoints", query),
    /** Returns the secret once. Takes no Idempotency-Key, so it is retried only on 429. */
    create: (params: WebhookEndpointCreateParams) =>
      send<WebhookEndpointWithSecret>({
        method: "POST",
        path: "/webhook_endpoints",
        body: params,
        idempotency: "unsafe",
      }),
    get: (id: string) => get<WebhookEndpoint>(send, endpoint(id)),
    update: (id: string, params: WebhookEndpointUpdateParams) =>
      send<WebhookEndpoint>({ method: "PATCH", path: endpoint(id), body: params, idempotency: "none" }),
    delete: (id: string) => send<DeletedWebhookEndpoint>({ method: "DELETE", path: endpoint(id), idempotency: "none" }),
    /** Returns the new secret once. Takes no Idempotency-Key, so it is retried only on 429. */
    rollSecret: (id: string, params?: WebhookEndpointRollSecretParams) =>
      send<WebhookEndpointWithSecret>({
        method: "POST",
        path: `${endpoint(id)}/roll_secret`,
        body: params,
        idempotency: "unsafe",
      }),
    test: (id: string, params: WebhookEndpointTestParams, options?: RequestOptions) =>
      post<WebhookDelivery>(send, `${endpoint(id)}/test`, params, options),
    deliveries: {
      list: (id: string, query?: Query<"listWebhookDeliveries">) =>
        list<WebhookDelivery>(send, `${endpoint(id)}/deliveries`, query),
      get: (id: string, deliveryId: string) =>
        get<WebhookDeliveryWithAttempts>(send, `${endpoint(id)}/deliveries/${seg(deliveryId)}`),
      retry: (id: string, deliveryId: string, options?: RequestOptions) =>
        post<WebhookDelivery>(send, `${endpoint(id)}/deliveries/${seg(deliveryId)}/retry`, undefined, options),
    },
  };
}

function eventsResource(send: Send) {
  return {
    get: (id: string) => get<Event>(send, `/events/${seg(id)}`),
    list: (query?: Query<"listEvents">) => list<Event>(send, "/events", query),
  };
}

function eventTypesResource(send: Send) {
  return {
    /** Every event type with a sample; one page, never paginated. */
    list: () => list<EventType>(send, "/event_types"),
  };
}

function logsResource(send: Send) {
  return {
    list: (query?: Query<"listRequestLogs">) => list<RequestLog>(send, "/logs", query),
    get: (id: string) => get<RequestLogDetail>(send, `/logs/${seg(id)}`),
  };
}

function meResource(send: Send) {
  return { get: () => get<Me>(send, "/me") };
}

/**
 * The Othrfund API client.
 *
 *   const othrfund = new Othrfund({ apiKey: process.env.OTHRFUND_API_KEY });
 *   const referral = await othrfund.referrals.create({ … });
 *
 * Methods return the API's objects (snake_case) and throw `OthrfundError` for
 * an API error. Network errors, `409 request_in_progress` (twice at most), 429
 * and 5xx are retried with backoff that honours `Retry-After`; every POST
 * keeps one `Idempotency-Key` across its retries.
 */
export class Othrfund {
  readonly referrals: ReturnType<typeof referralsResource>;
  readonly sandbox: ReturnType<typeof sandboxResource>;
  readonly events: ReturnType<typeof eventsResource>;
  readonly eventTypes: ReturnType<typeof eventTypesResource>;
  readonly webhookEndpoints: ReturnType<typeof webhookEndpointsResource>;
  readonly logs: ReturnType<typeof logsResource>;
  readonly me: ReturnType<typeof meResource>;

  constructor(options: OthrfundOptions = {}) {
    const apiKey = options.apiKey ?? globalThis.process?.env?.OTHRFUND_API_KEY;
    if (!apiKey) throw new Error("Othrfund: no API key. Pass { apiKey } or set OTHRFUND_API_KEY.");
    const send = createTransport({
      apiKey,
      baseUrl: options.baseUrl ?? DEFAULT_BASE_URL,
      timeout: options.timeout ?? 60_000,
      maxRetries: options.maxRetries ?? 2,
      sdkHeader: `typescript/${VERSION}`,
      fetch: options.fetch ?? ((input, init) => globalThis.fetch(input, init)),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
    this.referrals = referralsResource(send);
    this.sandbox = sandboxResource(send);
    this.events = eventsResource(send);
    this.eventTypes = eventTypesResource(send);
    this.webhookEndpoints = webhookEndpointsResource(send);
    this.logs = logsResource(send);
    this.me = meResource(send);
  }
}
