import type { ErrorEnvelope, ErrorIssue } from "./types.ts";

/**
 * A non-2xx answer of the API, built from the error envelope (SPEC §5.3).
 * Branch on `type` and `code`, never on `message`. Both are open sets: new
 * values may appear. A response without an envelope (a proxy's HTML page, say)
 * gets type `api_error` and code `unexpected_response`.
 */
export class OthrfundError extends Error {
  override readonly name = "OthrfundError";
  readonly status: number;
  readonly type: string;
  readonly code: string;
  /** The field at fault, or the existing id for `already_exists`. */
  readonly param: string | null;
  /** Every validation problem, for `validation_error`. */
  readonly issues: ErrorIssue[];
  readonly docUrl: string | null;
  readonly requestId: string | null;

  constructor(status: number, envelope: ErrorEnvelope | null, requestId: string | null) {
    super(envelope?.message ?? `Unexpected response (HTTP ${status})`);
    this.status = status;
    this.type = envelope?.type ?? "api_error";
    this.code = envelope?.code ?? "unexpected_response";
    this.param = envelope?.param ?? null;
    this.issues = envelope?.issues ?? [];
    this.docUrl = envelope?.doc_url ?? null;
    this.requestId = envelope?.request_id ?? requestId;
  }
}

/** Reads a non-2xx response into an OthrfundError. */
export async function toOthrfundError(res: Response): Promise<OthrfundError> {
  let envelope: ErrorEnvelope | null = null;
  try {
    const body = (await res.json()) as { error?: ErrorEnvelope } | null;
    if (body?.error && typeof body.error.type === "string" && typeof body.error.code === "string") {
      envelope = body.error;
    }
  } catch {
    // not JSON: no envelope
  }
  return new OthrfundError(res.status, envelope, res.headers.get("X-Request-Id"));
}

/** Thrown by `verifyWebhook` when a delivery is not authentic or too old. */
export class WebhookVerificationError extends Error {
  override readonly name = "WebhookVerificationError";
}
