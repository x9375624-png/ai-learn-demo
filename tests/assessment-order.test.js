import { test } from "node:test";
import assert from "node:assert/strict";
import { isOlder } from "../src/api/assessmentOrder.js";

test("late HTTP responses cannot undo SSE revisions or job claims", () => {
  const state = (revision, status, attempt) => ({
    id: "session", revision, sync: [revision, "job", status, attempt],
  });
  const latest = state(4, "running", 2);
  assert.ok(isOlder(latest, state(3, "completed", 3)));
  assert.ok(isOlder(latest, state(4, "running", 1)));
  assert.ok(isOlder(latest, state(4, "queued", 2)));
  assert.equal(isOlder(latest, state(5, "queued", 2)), false);
  assert.equal(isOlder(undefined, undefined), false);
});
