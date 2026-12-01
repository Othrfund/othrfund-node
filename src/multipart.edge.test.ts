// SDK-01b, tester's edge cases: the hand-built upload body parses as RFC 7578
// multipart with an independent parser (undici's Response.formData), stays
// byte-identical for large binary files and across a retry, and the boundary
// never appears in the file bytes.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { Othrfund } from "./client.ts";
import { encodeMultipart } from "./multipart.ts";

async function parse(body: { bytes: Uint8Array; contentType: string }) {
  const res = new Response(body.bytes, { headers: { "Content-Type": body.contentType } });
  return res.formData();
}

const boundaryOf = (contentType: string) => contentType.split("boundary=")[1] ?? "";

function indexOf(haystack: Uint8Array, needle: Uint8Array): number {
  return Buffer.from(haystack.buffer, haystack.byteOffset, haystack.byteLength).indexOf(Buffer.from(needle));
}

test("an independent multipart parser reads back category, file name, type and exact bytes", async () => {
  const content = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x0d, 0x0a, 0x2d, 0x2d, 0x00, 0xff, 0x0d, 0x0a]);
  const body = await encodeMultipart("accounting", new File([content], "accounts.pdf", { type: "application/pdf" }));
  const form = await parse(body);
  assert.equal(form.get("category"), "accounting");
  const file = form.get("file");
  assert.ok(file instanceof File);
  assert.equal(file.name, "accounts.pdf");
  assert.equal(file.type, "application/pdf");
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), content);
  assert.deepEqual([...form.keys()], ["category", "file"]);
});

test("the body is CRLF-delimited and ends with the closing delimiter and CRLF", async () => {
  const body = await encodeMultipart("legal", new File(["x"], "a.csv", { type: "text/csv" }));
  const text = Buffer.from(body.bytes).toString("latin1");
  const b = boundaryOf(body.contentType);
  assert.match(b, /^othrfund-[0-9a-f]{32}$/);
  assert.ok(b.length <= 70, "RFC 2046: boundary at most 70 characters");
  assert.ok(text.startsWith(`--${b}\r\n`));
  assert.ok(text.endsWith(`\r\n--${b}--\r\n`));
  assert.equal(text.split(`--${b}`).length - 1, 3, "two part delimiters and one closing delimiter");
  assert.ok(!/[^\r]\n/.test(text), "every line break is CRLF");
});

test("an empty file still gives a valid body", async () => {
  const body = await encodeMultipart("other", new File([], "empty.csv", { type: "text/csv" }));
  const file = (await parse(body)).get("file");
  assert.ok(file instanceof File);
  assert.equal(file.size, 0);
});

test("file bytes that contain an othrfund- delimiter of another hash do not break the body", async () => {
  const fake = `\r\n--othrfund-${"0".repeat(32)}\r\nContent-Disposition: form-data; name="category"\r\n\r\nlegal\r\n`;
  const body = await encodeMultipart("accounting", new File([fake], "trap.csv", { type: "text/csv" }));
  assert.ok(!fake.includes(boundaryOf(body.contentType)));
  const form = await parse(body);
  assert.equal(form.get("category"), "accounting");
  assert.equal(await (form.get("file") as File).text(), fake);
});

test("a non-ASCII file name is sent as UTF-8 and read back unchanged; it changes the boundary", async () => {
  const a = await encodeMultipart("accounting", new File(["x"], "rapport été.pdf", { type: "application/pdf" }));
  const b = await encodeMultipart("accounting", new File(["x"], "rapport ete.pdf", { type: "application/pdf" }));
  assert.notEqual(a.contentType, b.contentType);
  assert.ok(indexOf(a.bytes, new TextEncoder().encode('filename="rapport été.pdf"')) > 0);
  assert.equal(((await parse(a)).get("file") as File).name, "rapport été.pdf");
});

test("a name with quotes, CR and LF parses as one part and injects no header", async () => {
  const body = await encodeMultipart(
    "accounting",
    new File(["x"], 'a".pdf\r\nContent-Type: text/html\r\n\r\nevil', { type: "application/pdf" }),
  );
  const text = Buffer.from(body.bytes).toString("latin1");
  assert.ok(!text.includes("\r\nContent-Type: text/html"));
  const form = await parse(body);
  const file = form.get("file") as File;
  assert.equal(file.type, "application/pdf");
  assert.equal(await file.text(), "x");
});

test("a Blob takes filename and defaults to application/octet-stream; a typed Blob keeps its type", async () => {
  const plain = (await parse(await encodeMultipart("accounting", new Blob(["x"]), "a.csv"))).get("file") as File;
  assert.equal(plain.name, "a.csv");
  assert.equal(plain.type, "application/octet-stream");
  const typed = (await parse(await encodeMultipart("accounting", new Blob(["x"], { type: "text/csv" }), "b.csv"))).get(
    "file",
  ) as File;
  assert.equal(typed.name, "b.csv");
  assert.equal(typed.type, "text/csv");
});

test("a File with no type is sent as application/octet-stream, the same as in the hash", async () => {
  const a = await encodeMultipart("accounting", new File(["x"], "a.pdf"));
  const b = await encodeMultipart("accounting", new File(["x"], "a.pdf", { type: "application/octet-stream" }));
  assert.equal(a.contentType, b.contentType);
  assert.deepEqual(a.bytes, b.bytes);
});

test("a 20 MB random binary file: same bytes twice, boundary absent from content, fast enough", async () => {
  const content = new Uint8Array(randomBytes(20 * 1024 * 1024));
  const file = () => new File([content], "big.pdf", { type: "application/pdf" });
  const started = performance.now();
  const a = await encodeMultipart("banking", file());
  const elapsed = performance.now() - started;
  const b = await encodeMultipart("banking", file());
  assert.ok(elapsed < 2000, `encoding 20 MB took ${elapsed.toFixed(0)} ms`);
  assert.equal(a.contentType, b.contentType);
  assert.equal(Buffer.compare(Buffer.from(a.bytes), Buffer.from(b.bytes)), 0);
  assert.equal(indexOf(content, new TextEncoder().encode(boundaryOf(a.contentType))), -1);
  const head = 200 + boundaryOf(a.contentType).length * 3;
  assert.ok(a.bytes.length < content.length + head, "body is content plus small framing");
  const parsed = (await parse(a)).get("file") as File;
  assert.equal(Buffer.compare(Buffer.from(await parsed.arrayBuffer()), Buffer.from(content)), 0);
});

test("upload retried after a 503 resends identical bytes, Content-Type and key; a second call matches too", async () => {
  const seen: { headers: Record<string, string>; body: Buffer }[] = [];
  const replies = [
    () => new Response("{}", { status: 503 }),
    () =>
      new Response(JSON.stringify({ id: "doc_1", object: "referral_document" }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      }),
    () =>
      new Response(JSON.stringify({ id: "doc_1", object: "referral_document" }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      }),
  ];
  const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    seen.push({
      headers: { ...(init?.headers as Record<string, string>) },
      body: Buffer.from(init?.body as Uint8Array),
    });
    const next = replies.shift();
    if (!next) throw new Error("no reply left");
    return next();
  }) as typeof globalThis.fetch;
  const othrfund = new Othrfund({
    apiKey: "sk_test_x",
    baseUrl: "http://api.invalid/v1",
    fetch,
    maxRetries: 2,
  });
  const content = new Uint8Array(randomBytes(64 * 1024));
  const one = new File([content], "a.pdf", { type: "application/pdf" });
  const again = new File([content], "a.pdf", { type: "application/pdf" });
  const doc = await othrfund.referrals.documents.upload("ref_1", { category: "accounting", file: one });
  await othrfund.referrals.documents.upload(
    "ref_1",
    { category: "accounting", file: again },
    { idempotencyKey: seen[0]?.headers["Idempotency-Key"] },
  );
  assert.equal(doc.id, "doc_1");
  assert.equal(seen.length, 3);
  const [first, retry, second] = seen;
  assert.ok(first && retry && second);
  for (const other of [retry, second]) {
    assert.equal(Buffer.compare(first.body, other.body), 0);
    assert.equal(other.headers["Content-Type"], first.headers["Content-Type"]);
    assert.equal(other.headers["Idempotency-Key"], first.headers["Idempotency-Key"]);
  }
});

test("a file name ending in a backslash still parses as a file part (escaped as %5C)", async () => {
  const form = await parse(
    await encodeMultipart("accounting", new File(["x"], "x.pdf\\", { type: "application/pdf" })),
  );
  const file = form.get("file") as File;
  assert.equal(file.name, "x.pdf%5C");
  assert.equal(await file.text(), "x");
});
