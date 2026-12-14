import assert from "node:assert/strict";
import { test } from "node:test";
import data from "./quality/cases.json" with { type: "json" };
import { createModelAdapter, ModelFormatError } from "../server/ai.js";
import { evaluate, narrative } from "../server/assessment/advanced.js";
import { modelEvaluation } from "../server/assessment/validation.js";
import { decideRound, initialPoint, finalizePoint, masteryStatistics } from "../shared/mastery.js";
import { makeAssessmentAI } from "./assessment-fixtures.js";

const [point, unseen] = data.course.points;
const mock = makeAssessmentAI({
  async assessRound({ answer }) {
    const fixture = data.cases.find(item => item.answer === answer);
    if (!fixture) throw new Error("Unknown fixture");
    if (/^closure-0[5-8]$/.test(fixture.caseId)) return { correctness: "partial", covered: [0], missing: [1], misconceptions: [], rationale: "说明不完整" };
    if (/^closure-(09|1[012])$/.test(fixture.caseId)) return { correctness: "incorrect", covered: [], missing: [0, 1], misconceptions: [0], rationale: "绑定行为错误" };
    return { correctness: "correct", covered: [0, 1], missing: [], misconceptions: [], rationale: "解释了绑定和更新" };
  },
});

function sample(item) {
  const turn = { id: item.caseId.replace("closure-", "turn-"), pointId: item.pointId,
    role: "learner", kind: "answer", content: item.answer, hintLevel: item.hintCount };
  const statistics = masteryStatistics([
    { ...finalizePoint({ ...initialPoint("理解"), passedLevels: [1], roundCount: 1 }), pointId: point.id, evidenceTurnIds: [turn.id] },
    { ...finalizePoint(initialPoint("理解")), pointId: unseen.id, evidenceTurnIds: [] },
  ]);
  const raw = {
    claims: [{ title: "闭包", description: "解释了绑定。", pointId: point.id, evidenceIds: [turn.id] }],
    suggestions: [{ pointId: unseen.id, action: "尝试解释作用域。", evidenceIds: [] }],
  };
  return { turn, statistics, raw };
}

test("fixed course contains four unique answers in each category", () => {
  assert.equal(new Set(data.cases.map(item => item.answer)).size, 20);
  for (const category of ["correct", "partial", "misconception", "hinted", "paraphrase"])
    assert.equal(data.cases.filter(item => item.category === category).length, 4);
});

for (const item of data.cases) test(item.caseId + " " + item.category, async () => {
  const { turn, statistics, raw: report } = sample(item);
  const state = initialPoint(point.targetLevel);
  const raw = await mock.assessRound({ point, question: item.question, answer: turn.content });
  const result = evaluate(raw, point, state, turn, []);
  const decision = decideRound(state, result);
  assert.equal(result.correctness === "correct", item.expectedCorrect);
  assert.equal(decision.point.status === "mastered", item.expectedCorrect);
  assert.equal(decision.action, { partial: "probe", misconception: "counter" }[item.category] ?? "conclude");
  // Independent means no assistance, even for an unsuccessful attempt.
  const judgment = { correct: "independent", partial: "partial", incorrect: "needs_review" }[result.correctness];
  const evaluation = modelEvaluation({ judgment, feedback: result.rationale, misconception: null }, point, [turn], "answer", turn.hintLevel);
  assert.equal(evaluation.judgment !== "assisted", item.expectedIndependent);
  assert.deepEqual(evaluation.evidenceTurnIds, item.allowedEvidence);
  const tested = { ...finalizePoint(decision.point), pointId: item.pointId, evidenceTurnIds: evaluation.evidenceTurnIds };
  const observed = masteryStatistics([tested, statistics.pointResults[1]]);
  report.claims[0].description = result.rationale;
  const published = narrative(report, observed, [turn], []);
  assert.deepEqual(published.claims[0].evidenceIds, item.allowedEvidence);
});

test("malformed JSON fails inside the adapter without network access", async () => {
  const adapter = createModelAdapter({
    env: { AI_LEARN_MODEL: "mock", AI_LEARN_API_KEY: "fixture" },
    request: async () => Response.json({ choices: [{ message: { content: "{" } }] }),
  });
  await assert.rejects(adapter.assessRound({ point, turns: [] }), ModelFormatError);
});

for (const [label, change] of [
  ["invented", null], ["other assessment", {}], ["other point", { pointId: unseen.id }],
  ["assistant", { role: "assistant" }], ["hint", { kind: "hint" }],
]) test("reject evidence from " + label, () => {
  const { raw, statistics, turn } = sample(data.cases[0]);
  const turns = change ? [turn, { ...turn, id: "bad", ...change }] : [turn];
  raw.claims[0].evidenceIds = ["bad"];
  if (change && label !== "other assessment") statistics.pointResults[0].evidenceTurnIds.push("bad");
  assert.throws(() => narrative(raw, statistics, turns, []), ModelFormatError);
});

test("reject independent claim after a hint", () => {
  const { raw, statistics, turn } = sample(data.cases[12]);
  assert.equal(narrative(raw, statistics, [turn], []).claims.length, 1);
  raw.claims[0].description = "本次独立完成了闭包题。";
  assert.throws(() => narrative(raw, statistics, [turn], []), ModelFormatError);
});

test("reject ability verdict for untested point", () => {
  const { raw, statistics, turn } = sample(data.cases[0]);
  raw.suggestions[0].action = "你不会作用域，需要重学。";
  assert.throws(() => narrative(raw, statistics, [turn], []), ModelFormatError);
});
