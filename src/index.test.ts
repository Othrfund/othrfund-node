import assert from "node:assert/strict";
import { test } from "node:test";
import { VERSION } from "./index.ts";

test("the stub has a version", () => {
  assert.equal(VERSION, "0.0.0");
});
