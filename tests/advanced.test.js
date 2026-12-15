import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "../server/app.js";
import { makeAssessmentAI } from "./assessment-fixtures.js";
import { setTimeout as wait } from "node:timers/promises";

test("layered assessments resume idempotently, preserve checkpoints and finish with valid reports", async (t) => {
  let evaluations = 0;
  let replies = 0;
  let narratives = 0;
  let practiceOpenings = 0;
  let invalidOpenings = 0;
  let alwaysInvalid = false;
  const ai = makeAssessmentAI({
    async assessRound() {
      evaluations++;
      return { correctness: "correct", covered: [], missing: [], misconceptions: [], rationale: "解释符合要点。" };
    },
    async tutorReply({ action, point, formatFeedback }, delta) {
      if (alwaysInvalid) {
        invalidOpenings++;
        return "有什么作用？什么时候会调用？";
      }
      if (action === "opening" && point.id === "practice" && ++practiceOpenings === 1)
        return "这里做了什么？为什么？";
      if (action === "opening" && point.id === "practice" && practiceOpenings === 2)
        assert.match(formatFeedback, /只能提出一个问题/);
      if (action === "conclude" && ++replies === 1) throw Error("temporary tutor failure");
      const result = action === "conclude" ? "已完成这个知识点。" : "请用自己的话说明这个概念？";
      delta(result.slice(0, 4));
      delta(result.slice(4));
      return result;
    },
    async narrative({ turns }) {
      if (++narratives === 1) throw Error("temporary narrative failure");
      return {
        claims: [{ pointId: "intro", title: "解释概念", description: "能说明基本概念。", evidenceIds: [turns[0].id] }],
        suggestions: [{ pointId: "intro", action: "回看示例并改写一个例子。", evidenceIds: [turns[0].id] }],
      };
    },
  });
  const app = createApp({ dbPath: ":memory:", ai, worker: { pollMs: 10 }, assessmentWorker: { pollMs: 10 } });
  const server = await new Promise((resolve) => {
    const service = app.listen(0, "127.0.0.1", () => resolve(service));
  });
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await app.locals.close();
  });
  let cookie;
  const origin = "http://127.0.0.1:" + server.address().port;
  async function call(path, body) {
    const response = await fetch(origin + "/api" + path, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", ...(cookie ? { cookie } : {}) },
      body: body && JSON.stringify(body),
    });
    if (response.headers.has("set-cookie")) cookie = response.headers.get("set-cookie").split(";")[0];
    const result = await response.json();
    assert.ok(response.ok, JSON.stringify(result));
    return result;
  }
  async function until(get, ready) {
    for (let i = 0; i < 160; i++) {
      const value = await get();
      if (ready(value)) return value;
      await wait(15);
    }
    assert.fail("state never settled");
  }
  await call("/auth/register", { username: "stage-ten", password: "test-password", teamCode: "test-team-secret" });
  const topic = await call("/topics", { title: "JavaScript 闭包", audience: "初学者", clientRequestId: "topic" });
  await until(() => call("/jobs/" + topic.jobId), ({ job }) => job.status === "completed");
  const { course } = await call("/topics/" + topic.topicId);
  const { assessment: created } = await call("/assessments", { courseVersionId: course.id, clientRequestId: "start" });
  assert.ok(created.mastery);
  const resumeCommand = { courseVersionId: course.id, clientRequestId: "resume", reuseActive: true };
  assert.equal((await call("/assessments", resumeCommand)).assessment.id, created.id);
  const path = "/assessments/" + created.id;
  const state = async () => (await call(path)).assessment;
  const settled = () => until(state, (session) => !session.processing);
  const first = await settled();
  assert.deepEqual(await call(path + "/revision"), { sync: first.sync });
  assert.equal(first.sync[0], first.revision);
  const command = { clientRequestId: "one", expectedRevision: first.revision, action: "answer", content: "  sample\n    indentation" };
  await call(path + "/answers", command);
  const failed = await settled();
  assert.notDeepEqual(failed.sync, first.sync);
  assert.deepEqual(await call(path + "/revision"), { sync: failed.sync });
  assert.equal(failed.canRetry, true);
  assert.equal(failed.evaluationEvents[0].correctness, "correct");
  assert.equal(failed.mastery[0].status, "mastered");
  await call(path + "/answers", command);
  await call(path + "/retry", {});
  const next = await settled();
  assert.equal(evaluations, 1);
  assert.equal(next.turns.filter((turn) => turn.role === "learner").length, 1);
  assert.equal(next.turns.find((turn) => turn.role === "learner").content, command.content);
  assert.equal(next.currentPointId, "practice");
  assert.equal(next.canRetry, false);
  assert.equal(practiceOpenings, 2);
  assert.equal(next.turns.filter((turn) => turn.pointId === "practice").length, 1);
  await call(path + "/finish", { clientRequestId: "end", expectedRevision: next.revision });
  await settled();
  const pending = await call(path + "/report");
  assert.equal(pending.status, "narrativeFailed");
  assert.equal(pending.statistics.score, 100);
  assert.equal(pending.statistics.tested, 1);
  await call(path + "/report/narrative", {});
  await settled();
  const ready = await call(path + "/report");
  assert.equal(ready.status, "ready");
  assert.equal(ready.report.statistics.id, pending.statistics.id);
  assert.equal(ready.report.narrative.claims[0].evidenceIds[0], next.turns.find((turn) => turn.role === "learner").id);
  assert.equal((await call("/assessments", resumeCommand)).assessment.id, created.id);

  const empty = (await call("/assessments", { courseVersionId: course.id, clientRequestId: "empty" })).assessment;
  const emptyPath = "/assessments/" + empty.id;
  const emptyReady = await until(async () => (await call(emptyPath)).assessment, (session) => !session.processing);
  await call(emptyPath + "/finish", { clientRequestId: "early", expectedRevision: emptyReady.revision });
  const emptyReport = await until(() => call(emptyPath + "/report"), (result) => result.status === "ready");
  assert.equal(emptyReport.statistics.score, null);
  assert.equal(emptyReport.statistics.tested, 0);
  assert.equal(narratives, 2);

  const natural = (await call("/assessments", { courseVersionId: course.id, clientRequestId: "natural" })).assessment;
  const naturalPath = "/assessments/" + natural.id;
  for (let round = 1; round <= 3; round++) {
    const session = await until(async () => (await call(naturalPath)).assessment, (item) => !item.processing);
    await call(naturalPath + "/answers", { clientRequestId: "answer-" + round, expectedRevision: session.revision, action: "answer", content: "回答 " + round });
  }
  const naturalReport = await until(() => call(naturalPath + "/report"), (result) => result.status === "ready");
  assert.equal(naturalReport.statistics.score, 100);
  assert.equal(naturalReport.statistics.tested, 2);
  assert.equal((await call(naturalPath)).assessment.endReason, "completed");

  alwaysInvalid = true;
  const invalid = (await call("/assessments", { courseVersionId: course.id, clientRequestId: "invalid" })).assessment;
  const invalidPath = "/assessments/" + invalid.id;
  const exhausted = await until(async () => (await call(invalidPath)).assessment, (session) => !session.processing);
  assert.equal(invalidOpenings, 3);
  assert.equal(exhausted.canRetry, true);
  assert.equal(exhausted.turns.length, 0);
  alwaysInvalid = false;
  await call(invalidPath + "/retry", {});
  const repaired = await until(async () => (await call(invalidPath)).assessment, (session) => !session.processing);
  assert.equal(repaired.turns.length, 1);
  assert.equal(repaired.canRetry, false);
});
