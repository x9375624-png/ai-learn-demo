import assert from "node:assert/strict";
import { test } from "node:test";
import { initialPoint, decideRound, finalizePoint, masteryStatistics } from "../shared/mastery.js";

test("targets start at the correct level and pass one level at a time", () => {
  assert.equal(initialPoint("记忆").currentLevel, 0);
  const start = initialPoint("应用");
  assert.equal(start.currentLevel, 1);
  const first = decideRound(start, { correctness: "correct", misconceptions: [] });
  assert.equal(first.action, "levelup");
  assert.deepEqual(first.point.passedLevels, [1]);
  assert.equal(first.point.currentLevel, 2);
  const end = decideRound(first.point, { correctness: "correct", misconceptions: [] });
  assert.equal(end.point.status, "mastered");
});

test("server selects counterexamples, focused followups and enforces cumulative limits", () => {
  const start = initialPoint("迁移");
  const counter = decideRound(start, { correctness: "partial", misconceptions: [0] });
  assert.equal(counter.action, "counter");
  const probe = decideRound(counter.point, { correctness: "partial", misconceptions: [] });
  assert.equal(probe.action, "probe");
  assert.equal(decideRound(probe.point, { correctness: "partial", misconceptions: [] }).action, "conclude");
  const wrong = decideRound(start, { correctness: "incorrect", misconceptions: [] });
  assert.equal(wrong.action, "hint");
  assert.equal(decideRound(wrong.point, { correctness: "incorrect", misconceptions: [0] }).action, "explain");
  assert.equal(decideRound({ ...start, roundCount: 6 }, { correctness: "partial", misconceptions: [0] }).action, "conclude");
});

test("statistics exclude untested points and use passed levels on early finish", () => {
  const first = decideRound(initialPoint("理解"), { correctness: "correct", misconceptions: [] });
  const second = decideRound(initialPoint("应用"), { correctness: "correct", misconceptions: [] });
  const third = initialPoint("迁移");
  assert.equal(finalizePoint(third).status, "not_tested");
  const result = masteryStatistics([first.point, finalizePoint(second.point), finalizePoint(third)]);
  assert.equal(result.score, 80);
  assert.equal(result.tested, 2);
  assert.equal(result.total, 3);
  assert.equal(masteryStatistics([finalizePoint(third)]).score, null);
});
