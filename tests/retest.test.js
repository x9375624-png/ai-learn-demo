import test from "node:test";
import assert from "node:assert/strict";
import { retestQueue } from "../shared/retest.js";

test("queue combines round evidence in report order and excludes untested or unsupported points", () => {
  const point = pointId => ({ pointId, title: pointId, evidenceTurnIds: [pointId], status: "mastered" });
  const stats = { pointResults: [
    point("b"), point("a"), point("c"), { ...point("d"), status: "not_tested" },
    { ...point("e"), evidenceTurnIds: [] },
  ] };
  const session = {
    turns: ["c", "d", "e"].map(pointId => ({ pointId, kind: "hint" })),
    evaluationEvents: [
      { pointId: "a", correctness: "partial", missing: [0], misconceptions: [1], nextAction: "counter" },
      { pointId: "a", correctness: "correct", missing: [], misconceptions: [], resolvedMisconceptions: [1] },
      { pointId: "b", correctness: "incorrect", missing: [], misconceptions: [], nextAction: "hint" },
    ],
  };
  const ids = (...keys) => retestQueue(stats, session, keys).map(p => p.pointId);
  assert.deepEqual(ids("misconception"), ["a"]);
  assert.deepEqual(ids("missing"), ["a"]);
  assert.deepEqual(ids("incorrect"), ["b"]);
  assert.deepEqual(ids("hints"), ["b", "a", "c"]);
  assert.deepEqual(ids("missing", "hints", "misconception", "incorrect"), ["b", "a", "c"]);
  assert.deepEqual(ids(), []);
});
