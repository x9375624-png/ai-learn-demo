import test from "node:test";
import assert from "node:assert/strict";
import { createProgressQueue } from "../src/features/learning/progressQueue.js";

test("a slow earlier read position cannot overwrite the latest selected point", async () => {
  let release, stored;
  const blocked = new Promise((r) => {
    release = r;
  });
  const queue = createProgressQueue(async (version, point) => {
    if (point === "first") await blocked;
    stored = point;
  });
  const first = queue.save("v1", "first");
  const second = queue.save("v1", "second");
  await new Promise((r) => setImmediate(r));
  assert.equal(stored, undefined);
  release();
  await Promise.all([first, second]);
  assert.equal(stored, "second");
});

test("a rejected write does not prevent retry and a disposed session skips queued writes", async () => {
  let release,
    count = 0;
  const blocked = new Promise((r) => {
    release = r;
  });
  const queue = createProgressQueue(async () => {
    count++;
    if (count === 1) {
      await blocked;
      throw new Error("offline");
    }
  });
  const first = queue.save("v", "a").catch(() => {});
  const pending = queue.save("v", "b");
  await new Promise((r) => setImmediate(r));
  queue.dispose();
  release();
  await Promise.all([first, pending]);
  assert.equal(count, 1);
  const retry = createProgressQueue(async () => {
    count++;
  });
  await retry.save("v", "b");
  assert.equal(count, 2);
});
