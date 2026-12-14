// The links in index.html and js/ must carry the current version (run: node scripts/stamp.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { stamped, version } from "../scripts/stamp.mjs";

test("every link carries the current version", () => {
  const stale = Object.keys(stamped());
  assert.deepEqual(stale, [], `out of date: ${stale.join(", ")} (version ${version()}); run node scripts/stamp.mjs`);
});
