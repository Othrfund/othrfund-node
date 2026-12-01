// The multipart body of `referrals.documents.upload`, built by hand. Its
// boundary comes from its content, so the same upload always gives the same
// bytes: a repeat with the same Idempotency-Key is then a replay, not a
// `422 idempotency_key_reused` (a FormData picks a random boundary each time).
//
// Boundary rule (shared with the Python and Go SDKs): `othrfund-` + the first
// 32 hex characters of sha256(category NUL filename NUL content-type NUL file bytes).

import type { DocumentCategory } from "./types.ts";

/** A body that is already bytes, sent as it is on every attempt. */
export class RawBody {
  readonly bytes: Uint8Array;
  readonly contentType: string;
  constructor(bytes: Uint8Array, contentType: string) {
    this.bytes = bytes;
    this.contentType = contentType;
  }
}

const utf8 = (s: string) => new TextEncoder().encode(s);

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** A file name safe inside a quoted header value. */
const quoted = (name: string) => name.replace(/"/g, "%22").replace(/\r/g, "%0D").replace(/\n/g, "%0A");

export async function encodeMultipart(category: DocumentCategory, file: Blob): Promise<RawBody> {
  const filename = file instanceof File ? file.name : "blob";
  const type = file.type || "application/octet-stream";
  const content = new Uint8Array(await file.arrayBuffer());

  const digest = await crypto.subtle.digest("SHA-256", concat([utf8(`${category}\0${filename}\0${type}\0`), content]));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  const boundary = `othrfund-${hex.slice(0, 32)}`;

  const bytes = concat([
    utf8(`--${boundary}\r\nContent-Disposition: form-data; name="category"\r\n\r\n${category}\r\n`),
    utf8(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${quoted(filename)}"\r\n` +
        `Content-Type: ${type}\r\n\r\n`,
    ),
    content,
    utf8(`\r\n--${boundary}--\r\n`),
  ]);
  return new RawBody(bytes, `multipart/form-data; boundary=${boundary}`);
}
