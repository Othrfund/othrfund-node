// The committed types must match openapi/: run `make gen` after changing the contract.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const pkg = join(import.meta.dirname, "..");
const target = "src/generated/openapi.ts";
const bin = (dir: string, name: string) => join(pkg, dir, "node_modules/.bin", name);

test("src/generated/openapi.ts is up to date with openapi/openapi.yaml", () => {
  const raw = execFileSync(bin(".", "openapi-typescript"), ["../../openapi/openapi.yaml"], {
    cwd: pkg,
    encoding: "utf8",
  });
  const formatted = execFileSync(bin("../..", "biome"), ["format", `--stdin-file-path=${target}`], {
    cwd: pkg,
    input: raw,
    encoding: "utf8",
  });
  assert.ok(formatted === readFileSync(join(pkg, target), "utf8"), "stale generated types: run `make gen`");
});
