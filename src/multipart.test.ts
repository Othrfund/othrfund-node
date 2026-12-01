// The document upload body: built by hand with a boundary derived from its
// content, so a repeated upload with the same Idempotency-Key and the same
// file sends identical bytes (otherwise 422 idempotency_key_reused).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { encodeMultipart } from "./multipart.ts";

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");
const pdf = () => new File(["%PDF-1.7 fixture"], "accounts.pdf", { type: "application/pdf" });

test("the same input twice gives identical bytes and boundary", async () => {
  const a = await encodeMultipart("accounting", pdf());
  const b = await encodeMultipart("accounting", pdf());
  assert.equal(a.contentType, b.contentType);
  assert.deepEqual(a.bytes, b.bytes);
});

test("the boundary is othrfund- and the first 32 hex of the sha256 of the fields and file bytes", async () => {
  const { contentType } = await encodeMultipart("accounting", pdf());
  const want = createHash("sha256")
    .update(
      Buffer.concat([Buffer.from("accounting\0accounts.pdf\0application/pdf\0"), Buffer.from("%PDF-1.7 fixture")]),
    )
    .digest("hex")
    .slice(0, 32);
  assert.equal(contentType, `multipart/form-data; boundary=othrfund-${want}`);
});

test("a different category, file name, type or content gives a different boundary", async () => {
  const base = (await encodeMultipart("accounting", pdf())).contentType;
  const others = [
    await encodeMultipart("bank_statement" as never, pdf()),
    await encodeMultipart("accounting", new File(["%PDF-1.7 fixture"], "other.pdf", { type: "application/pdf" })),
    await encodeMultipart("accounting", new File(["%PDF-1.7 fixture"], "accounts.pdf", { type: "text/csv" })),
    await encodeMultipart("accounting", new File(["%PDF-1.7 other"], "accounts.pdf", { type: "application/pdf" })),
  ];
  for (const other of others) assert.notEqual(other.contentType, base);
});

test("the body has both parts, the exact file bytes and the closing boundary", async () => {
  const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0x0d, 0x0a]);
  const { bytes: body, contentType } = await encodeMultipart(
    "accounting",
    new File([bytes], "a.pdf", { type: "application/pdf" }),
  );
  const boundary = contentType.split("boundary=")[1];
  const want =
    `--${boundary}\r\nContent-Disposition: form-data; name="category"\r\n\r\naccounting\r\n` +
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.pdf"\r\nContent-Type: application/pdf\r\n\r\n` +
    `${text(bytes)}\r\n--${boundary}--\r\n`;
  assert.equal(text(body), want);
});

test("a Blob takes its name from filename and defaults to application/octet-stream", async () => {
  const blob = await encodeMultipart("accounting", new Blob(["x"]), "accounts.csv");
  assert.ok(text(blob.bytes).includes('filename="accounts.csv"\r\nContent-Type: application/octet-stream\r\n'));
});

test("filename overrides a File's own name", async () => {
  const body = await encodeMultipart("accounting", new File(["x"], "a.pdf"), "b.pdf");
  assert.ok(text(body.bytes).includes('filename="b.pdf"'));
});

test("a Blob without filename, or an empty name, is refused before anything is sent", async () => {
  await assert.rejects(encodeMultipart("accounting", new Blob(["x"])), /filename/);
  await assert.rejects(encodeMultipart("accounting", new File(["x"], "")), /filename/);
  await assert.rejects(encodeMultipart("accounting", new Blob(["x"]), ""), /filename/);
});

test("quotes, backslashes and line breaks in a name are escaped", async () => {
  const odd = await encodeMultipart("accounting", new File(["x"], 'a"b\r\nc.pdf'));
  assert.ok(text(odd.bytes).includes('filename="a%22b%0D%0Ac.pdf"'));
  const slash = await encodeMultipart("accounting", new File(["x"], "x.pdf\\"));
  assert.ok(text(slash.bytes).includes('filename="x.pdf%5C"\r\n'));
  const mid = await encodeMultipart("accounting", new File(["x"], 'a\\"b.pdf'));
  assert.ok(text(mid.bytes).includes('filename="a%5C%22b.pdf"'));
});
