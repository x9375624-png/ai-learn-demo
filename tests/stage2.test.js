import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createModelAdapter, ModelError } from "../server/ai.js";
import { createApp } from "../server/app.js";
import { makeAssessmentAI } from "./assessment-fixtures.js";
import { DatabaseSync } from "node:sqlite";

const credentials = (name) => ({
  username: name,
  password: "test-password",
  teamCode: "class-one-secret",
});
const timing = { pollMs: 10, leaseMs: 250, heartbeatMs: 40 };

function restoreLegacySchema(db, version) {
  db.exec("DROP TABLE assessment_retests; DROP TRIGGER summarize_INSERT; DROP TRIGGER summarize_UPDATE; DROP TABLE course_summaries; DROP INDEX active_topics_order");
  for (const { name } of db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND name LIKE '%_mismatch'").all())
    db.exec("DROP TRIGGER " + name);
  db.exec(`
    DROP INDEX assessments_current_job;
    DROP TABLE assessment_round_checkpoints;
    DROP TABLE assessment_mastery;
    DROP TABLE assessment_start_aliases;
    ALTER TABLE assessment_jobs DROP COLUMN format_retries;
    ALTER TABLE assessment_jobs DROP COLUMN format_error;
  `);
  if (version === 0) db.exec("ALTER TABLE assessments DROP COLUMN deleted_at");
  db.exec("PRAGMA user_version = " + version);
}

function database(t) {
  const dir = mkdtempSync(join(tmpdir(), "ai-learn-assessment-"));
  const instances = [];
  t.after(async () => {
    for (const instance of instances.reverse()) await instance.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return async (ai = makeAssessmentAI(), assessmentWorker = timing, legacyAssessments = true) => {
    const app = createApp({
      dbPath: join(dir, "test.db"),
      ai,
      worker: { pollMs: 10 },
      assessmentWorker,
      legacyAssessments,
    });
    const server = await new Promise((resolve) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    let closing;
    const instance = {
      dbPath: join(dir, "test.db"),
      store: app.locals.store,
      client() {
        let cookie;
        return async (path, method = "GET", body) => {
          const response = await fetch(
            "http://127.0.0.1:" + server.address().port + "/api" + path,
            {
              method,
              headers: {
                ...(cookie ? { cookie } : {}),
                ...(body ? { "Content-Type": "application/json" } : {}),
              },
              body: body && JSON.stringify(body),
            },
          );
          if (response.headers.has("set-cookie"))
            cookie = response.headers.get("set-cookie").split(";")[0];
          return { status: response.status, body: await response.json() };
        };
      },
      close() {
        return (closing ??= new Promise((resolve) =>
          server.close(resolve),
        ).then(() => app.locals.close()));
      },
    };
    instances.push(instance);
    return instance;
  };
}

async function poll(read, predicate) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const { status, body } = await read();
    assert.equal(status, 200);
    if (predicate(body)) return body;
    await delay(20);
  }
  assert.fail("等待后台状态超时");
}

async function publish(client) {
  const { status } = await client(
    "/auth/register",
    "POST",
    credentials("learner"),
  );
  assert.equal(status, 200);
  const {
    body: { topicId, jobId },
  } = await client("/topics", "POST", {
    title: "移动开发",
    audience: "初学者",
    requirements: "",
    clientRequestId: "topic",
  });
  await poll(
    () => client("/jobs/" + jobId),
    (body) => body.job.status === "completed",
  );
  const {
    body: { course },
  } = await client("/topics/" + topicId);
  return { topicId, courseVersionId: course.id };
}

async function create(client, courseVersionId, clientRequestId = "session") {
  const result = await client("/assessments", "POST", {
    courseVersionId,
    clientRequestId,
  });
  assert.equal(result.status, 202);
  return result.body.assessment;
}

const assessmentPath = (id) => "/assessments/" + id;
const settled = async (client, path) =>
  (
    await poll(
      () => client(path),
      (body) => !body.assessment.processing,
    )
  ).assessment;
const submit = (client, path, state, clientRequestId, action = "answer") =>
  client(path + "/answers", "POST", {
    clientRequestId,
    expectedRevision: state.revision,
    action,
    content: "本次回答",
  });

test("single-point retests bind a private, completed report to a new isolated attempt", async (t) => {
  const instance = await database(t)(makeAssessmentAI({
    async tutorReply({ action }) { return action === "opening" ? "如何解释这个概念？" : "已记录。"; },
    async assessRound() {
      return { correctness: "correct", covered: [], missing: [], misconceptions: [], rationale: "符合要求。" };
    },
    async narrative({ turns }) {
      const { pointId, id } = turns[0];
      const evidenceIds = [id];
      return {
        claims: [{ pointId, title: "概念解释", description: "记录了对概念的解释。", evidenceIds }],
        suggestions: [{ pointId, action: "回顾示例并尝试改写。", evidenceIds }],
      };
    },
  }), timing, false);
  const owner = instance.client();
  const peer = instance.client();
  const { courseVersionId } = await publish(owner);
  assert.equal((await peer("/auth/register", "POST", credentials("peer"))).status, 200);
  const source = await create(owner, courseVersionId);
  const path = assessmentPath(source.id);
  const start = (retest, clientRequestId = "repeat", client = owner, version = courseVersionId) =>
    client("/assessments", "POST", { courseVersionId: version, clientRequestId, retest });
  const link = { assessmentId: source.id, reportId: "pending", pointId: "intro" };
  assert.equal((await start(link)).status, 409);
  await submit(owner, path, await settled(owner, path), "hint", "hint");
  await submit(owner, path, await settled(owner, path), "original");
  const next = await settled(owner, path);
  assert.equal(next.currentPointId, "practice");
  await owner(path + "/finish", "POST", { clientRequestId: "end", expectedRevision: next.revision });
  const original = await settled(owner, path);
  const saved = (await owner(path + "/report")).body;
  link.reportId = saved.report.id;
  assert.equal((await start(link, "peer", peer)).status, 404);
  assert.equal((await start(link, "wrong", owner, "other-version")).status, 409);
  assert.equal((await start({ ...link, reportId: "other" })).status, 409);
  for (const pointId of ["practice", "missing", ["intro"], null])
    assert.equal((await start({ ...link, pointId })).status, 400);
  assert.equal((await start(link, "session")).status, 409);
  assert.equal((await owner("/assessments")).body.assessments.length, 1);

  const child = (await start(link)).body.assessment;
  assert.equal((await start(link)).body.assessment.id, child.id);
  const history = (await owner("/assessments")).body.assessments;
  assert.equal(history.length, 2);
  assert.equal(history.find(item => item.id === child.id).retestTitle, "基础");
  assert.equal((await owner("/assessments/active?courseVersionId=" + courseVersionId)).body.assessmentId, null);
  const childPath = assessmentPath(child.id);
  const first = await settled(owner, childPath);
  assert.deepEqual(first.mastery.map(p => p.pointId), ["intro"]);
  assert.equal(first.hintLevel, 0);
  await owner(childPath + "/answers", "POST", {
    clientRequestId: "new", expectedRevision: first.revision, action: "answer", content: "复测原话",
  });
  const done = await settled(owner, childPath);
  assert.equal(done.status, "completed");
  assert.ok(done.turns.every(turn => turn.pointId === "intro"));
  const result = (await owner(childPath + "/report")).body;
  assert.equal(result.statistics.total, 1);
  assert.deepEqual(result.retest, link);
  assert.equal(result.previous.hintCount, 1);
  assert.equal(result.previous.turns[0].content, "本次回答");
  assert.notEqual(result.previous.turns[0].id, result.statistics.pointResults[0].evidenceTurnIds[0]);
  assert.deepEqual((await owner(path)).body.assessment, original);
  assert.deepEqual((await owner(path + "/report")).body, saved);
  assert.equal((await peer(childPath + "/report")).status, 404);
  const queue = { assessmentId: source.id, reportId: link.reportId, filters: ["hints"], pointIds: ["intro"] };
  assert.equal((await start(queue, "queue", peer)).status, 404);
  assert.equal((await start(queue, "queue", owner, "other-version")).status, 409);
  assert.equal((await start(queue)).status, 409);
  for (const change of [
    { filters: [] }, { filters: ["incorrect"] }, { filters: ["bad"] }, { pointIds: [] },
    { pointIds: ["intro", "practice"] }, { pointIds: ["missing"] }, { pointId: "intro" },
  ]) assert.equal((await start({ ...queue, ...change }, "queue")).status, 400);
  const queued = (await start({ ...queue, pointIds: ["intro", "intro"] }, "queue")).body.assessment;
  assert.deepEqual(queued.mastery.map(p => p.pointId), ["intro"]);
  assert.equal((await start(queue, "queue")).body.assessment.id, queued.id);
  assert.equal((await start({ ...queue, filters: ["missing", "hints"] }, "queue")).status, 409);
  const queuePath = assessmentPath(queued.id);
  await submit(owner, queuePath, await settled(owner, queuePath), "again");
  assert.equal((await settled(owner, queuePath)).status, "completed");
  const comparison = (await owner(queuePath + "/report")).body.comparisons[0];
  assert.deepEqual(comparison.previous, result.previous);
  assert.equal(comparison.hintCount, 0);
  assert.deepEqual((await owner(path + "/report")).body, saved);
  await owner(path, "DELETE");
  assert.equal((await start(queue, "deleted-queue")).status, 404);
  assert.equal((await owner(queuePath + "/report")).body.comparisons[0].previous, null);
  assert.equal((await start(link, "deleted")).status, 404);
  assert.equal((await owner(childPath + "/report")).body.previous, null);
  assert.deepEqual(instance.store.db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("only the owner can delete a completed assessment and its report becomes inaccessible", async (t) => {
  const open = database(t);
  const instance = await open();
  const owner = instance.client();
  const { topicId, courseVersionId } = await publish(owner);
  const initial = await create(owner, courseVersionId);
  const path = assessmentPath(initial.id);
  const state = await settled(owner, path);
  await owner(path + '/finish', 'POST', { clientRequestId: 'end', expectedRevision: state.revision });
  await settled(owner, path);
  assert.ok((await owner(path + '/report')).body.report);
  const otherOwn = await create(owner, courseVersionId, 'keep-own');
  const peer = instance.client();
  await peer('/auth/register', 'POST', credentials('delete-peer'));
  const peerRecord = await create(peer, courseVersionId, 'peer-record');
  const activePath = '/assessments/active?courseVersionId=' + courseVersionId;
  assert.equal((await owner(activePath)).body.assessmentId, otherOwn.id);
  assert.equal((await peer(activePath)).body.assessmentId, peerRecord.id);
  assert.equal((await instance.client()(activePath)).status, 401);
  assert.equal((await peer(path, 'DELETE', { userId: 'learner' })).status, 404);
  // Even the team admin cannot delete another learner's record.
  assert.equal((await owner(assessmentPath(peerRecord.id), 'DELETE')).status, 404);
  assert.equal((await instance.client()(path, 'DELETE')).status, 401);
  assert.equal((await owner(path, 'DELETE')).status, 200);
  for (const [suffix, method] of [['', 'GET'], ['/report', 'GET'], ['/answers', 'POST'], ['/retry', 'POST'], ['/finish', 'POST']]) {
    assert.equal((await owner(path + suffix, method, method === 'POST' ? {} : undefined)).status, 404);
  }
  assert.equal((await owner('/assessments')).body.assessments.some(a => a.id === initial.id), false);
  assert.equal((await owner('/topics/' + topicId)).status, 200);
  assert.equal((await owner(assessmentPath(otherOwn.id))).status, 200);
  assert.equal((await peer(assessmentPath(peerRecord.id))).status, 200);
  assert.equal((await owner(path, 'DELETE')).status, 200, 'owner retry is idempotent');
  await instance.close();
  const legacy = new DatabaseSync(instance.dbPath);
  restoreLegacySchema(legacy, 1);
  legacy.close();
  const reopened = await open();
  const again = reopened.client();
  await again('/auth/login', 'POST', credentials('learner'));
  assert.equal((await again(path)).status, 404);
  assert.equal((await again(path + '/report')).status, 404);
  const legacyActive = (await again(assessmentPath(otherOwn.id))).body.assessment;
  assert.equal(legacyActive.id, otherOwn.id);
  assert.equal(legacyActive.mastery, undefined);
  assert.equal(reopened.store.db.prepare("PRAGMA user_version").get().user_version, 5);
  assert.ok(reopened.store.db.prepare('SELECT deleted_at FROM assessments WHERE id=?').get(initial.id).deleted_at);
});

test("deletion fences out an in-flight model response without appending new turns", async (t) => {
  let release, began;
  const started = new Promise(resolve => { began = resolve; });
  const pending = new Promise(resolve => { release = resolve; });
  t.after(() => release());
  const open = database(t);
  const instance = await open(makeAssessmentAI({ async question() {
    began(); await pending; return { question: '迟到的问题？' };
  } }));
  const client = instance.client();
  const { courseVersionId } = await publish(client);
  const initial = await create(client, courseVersionId);
  await started;
  assert.equal((await client(assessmentPath(initial.id), 'DELETE')).status, 200);
  release();
  await instance.close();
  const reopened = await open();
  assert.equal(reopened.store.db.prepare('SELECT count(*) AS n FROM assessment_turns WHERE assessment_id=?').get(initial.id).n, 0);
  assert.equal(reopened.store.db.prepare('SELECT count(*) AS n FROM assessment_reports WHERE assessment_id=?').get(initial.id).n, 0);
});

test("existing databases migrate safely and deleted queued assessments never restart or regain snapshot access", async (t) => {
  const open = database(t);
  const instance = await open(makeAssessmentAI(), { ...timing, enabled: false });
  const client = instance.client();
  const { topicId, courseVersionId } = await publish(client);
  const initial = await create(client, courseVersionId);
  await instance.close();
  const old = new DatabaseSync(instance.dbPath);
  restoreLegacySchema(old, 0);
  old.close();
  const migrated = await open(makeAssessmentAI(), { ...timing, enabled: false });
  assert.equal(migrated.store.db.prepare("PRAGMA user_version").get().user_version, 5);
  const owner = migrated.client();
  await owner('/auth/login', 'POST', credentials('learner'));
  assert.equal((await owner(assessmentPath(initial.id))).status, 200);
  assert.equal((await owner(assessmentPath(initial.id), 'DELETE')).status, 200);
  await owner('/topics/' + topicId, 'DELETE');
  assert.equal((await owner('/topics/' + topicId + '/versions/' + courseVersionId)).status, 404);
  const duplicate = await owner('/assessments', 'POST', { courseVersionId, clientRequestId: 'session' });
  assert.equal(duplicate.status, 409);
  await migrated.close();
  let calls = 0;
  const reopened = await open(makeAssessmentAI({ async question() { calls++; return { question: '不应生成？' }; } }));
  const again = reopened.client();
  await again('/auth/login', 'POST', credentials('learner'));
  assert.deepEqual((await again('/assessments')).body.assessments, []);
  await delay(60);
  assert.equal(calls, 0);
});

test("first question is asynchronous, creation deduplicates per owner and soft deletion preserves private history", async (t) => {
  const instance = await database(t)();
  const client = instance.client();
  const { topicId, courseVersionId } = await publish(client);
  const initial = await create(client, courseVersionId);
  assert.equal(initial.processing, true);
  assert.deepEqual(initial.turns, []);
  assert.equal((await create(client, courseVersionId)).id, initial.id);
  const path = assessmentPath(initial.id);
  const state = await settled(client, path);
  assert.deepEqual(
    state.turns.map((turn) => [turn.role, turn.kind, turn.pointId]),
    [["assistant", "question", "intro"]],
  );
  const other = instance.client();
  await other("/auth/register", "POST", credentials("peer"));
  for (const [suffix, method] of [
    ["", "GET"],
    ["/answers", "POST"],
    ["/retry", "POST"],
    ["/finish", "POST"],
    ["/report", "GET"],
  ]) {
    assert.equal(
      (
        await other(
          path + suffix,
          method,
          method === "POST" ? { userId: "learner" } : undefined,
        )
      ).status,
      404,
    );
  }
  assert.deepEqual((await other("/assessments")).body.assessments, []);
  const independentSession = await create(client, courseVersionId, "session-2");
  assert.notEqual(independentSession.id, initial.id);
  await client("/topics/" + topicId, "DELETE");
  assert.equal(
    (
      await client("/assessments", "POST", {
        courseVersionId,
        clientRequestId: "new-deleted",
      })
    ).status,
    404,
  );
  const version = "/topics/" + topicId + "/versions/" + courseVersionId;
  assert.equal((await other(version)).status, 404);
  assert.equal((await client(version)).body.course.id, courseVersionId);
  assert.equal((await client(version)).body.canAssess, false);
  assert.equal((await client(path)).body.assessment.canStartNew, false);
  const {
    body: { assessments },
  } = await client("/assessments");
  assert.equal(assessments.length, 2);
  assert.equal(
    assessments.find((row) => row.id === initial.id).topicTitle,
    "移动开发",
  );
});

test("accepted concurrent answer survives failure/reopen and retry generates no duplicate learner turn", async (t) => {
  const start = database(t);
  const first = await start(
    makeAssessmentAI({
      async evaluate() {
        throw new Error("offline");
      },
    }),
  );
  const client = first.client();
  const { courseVersionId } = await publish(client);
  const initial = await create(client, courseVersionId);
  const path = assessmentPath(initial.id);
  const ready = await settled(client, path);
  const results = await Promise.all([
    submit(client, path, ready, "a"),
    submit(client, path, ready, "b"),
  ]);
  assert.deepEqual(results.map((result) => result.status).sort(), [202, 409]);
  const acceptedIndex = results.findIndex((result) => result.status === 202);
  const failed = await settled(client, path);
  assert.ok(failed.error);
  assert.equal(failed.canRetry, true);
  assert.equal(
    failed.turns.filter((turn) => turn.role === "learner").length,
    1,
  );
  await first.close();
  const reopened = (await start()).client();
  await reopened("/auth/login", "POST", credentials("learner"));
  const duplicate = await submit(
    reopened,
    path,
    ready,
    acceptedIndex === 0 ? "a" : "b",
  );
  assert.equal(duplicate.status, 200);
  assert.equal(
    duplicate.body.assessment.turns.filter((turn) => turn.role === "learner")
      .length,
    1,
  );
  assert.equal(
    (await reopened(path + "/retry", "POST", {})).body.assessment.processing,
    true,
  );
  const advanced = await settled(reopened, path);
  assert.equal(advanced.currentPointId, "practice");
  assert.equal(advanced.evaluations[0].judgment, "independent");
  assert.equal(
    advanced.turns.filter((turn) => turn.role === "learner").length,
    1,
  );
});

test("a point receives at most three learner answers and two visible hints", async (t) => {
  const baseline = makeAssessmentAI();
  const ai = makeAssessmentAI({
    async evaluate(input) {
      return { ...(await baseline.evaluate(input)), judgment: "partial" };
    },
  });
  const client = (await database(t)(ai)).client();
  const { courseVersionId } = await publish(client);
  const path = assessmentPath((await create(client, courseVersionId)).id);
  let state = await settled(client, path);
  for (let index = 1; index <= 2; index++) {
    assert.equal(
      (await submit(client, path, state, "hint-" + index, "hint")).status,
      202,
    );
    state = await settled(client, path);
    assert.equal(state.hintLevel, index);
    assert.equal(state.answerCount, 0);
  }
  assert.equal(
    (await submit(client, path, state, "hint-3", "hint")).status,
    409,
  );
  for (let index = 1; index <= 3; index++) {
    assert.equal(
      (await submit(client, path, state, "answer-" + index)).status,
      202,
    );
    state = await settled(client, path);
    assert.equal(state.currentPointId, index < 3 ? "intro" : "practice");
  }
  const introTurns = state.turns.filter((turn) => turn.pointId === "intro");
  assert.equal(introTurns.filter((turn) => turn.kind === "hint").length, 2);
  assert.equal(introTurns.filter((turn) => turn.role === "learner").length, 3);
  assert.equal(state.evaluations[0].judgment, "partial");
});

test("unknown never claims mastery, subsequent success is assisted, and report validates evidence before publication", async (t) => {
  const baseline = makeAssessmentAI();
  let invalid = true;
  const ai = makeAssessmentAI({
    async report(input) {
      const report = await baseline.report(input);
      if (invalid) report.pointResults[0].evidenceTurnIds = [input.turns[0].id];
      report.pointResults[1].recommendation =
        "这个知识点已通过测评，无需复习。";
      return report;
    },
  });
  const client = (await database(t)(ai)).client();
  const { courseVersionId } = await publish(client);
  const path = assessmentPath((await create(client, courseVersionId)).id);
  const ready = await settled(client, path);
  assert.equal(
    (await submit(client, path, ready, "unknown", "unknown")).status,
    202,
  );
  const unknown = await settled(client, path);
  assert.equal(unknown.evaluations[0].judgment, "needs_review");
  assert.equal(unknown.hintLevel, 1);
  assert.equal(unknown.answerCount, 1);
  assert.equal((await submit(client, path, unknown, "answer")).status, 202);
  const assisted = await settled(client, path);
  assert.equal(assisted.evaluations[0].judgment, "assisted");
  assert.equal(
    (
      await client(path + "/finish", "POST", {
        clientRequestId: "finish",
        expectedRevision: assisted.revision,
      })
    ).status,
    202,
  );
  const failed = await poll(
    () => client(path + "/report"),
    (body) => body.job?.status === "failed",
  );
  assert.equal(failed.report, null);
  assert.ok(failed.job.error);
  invalid = false;
  await client(path + "/retry", "POST", {});
  const { report } = await poll(
    () => client(path + "/report"),
    (body) => body.job?.status === "completed",
  );
  assert.equal(report.courseVersionId, courseVersionId);
  assert.deepEqual(
    report.pointResults.map((point) => point.judgment),
    ["assisted", "untested"],
  );
  assert.equal(report.pointResults[0].evidenceTurnIds.length, 2);
  assert.deepEqual(report.pointResults[1].evidenceTurnIds, []);
  assert.doesNotMatch(report.pointResults[1].recommendation, /已通过/);
  assert.match(report.retentionNotice, /长期保持/);
  assert.equal((await settled(client, path)).endReason, "early");
});

test("a queued assessment job completes after reopening the database", async (t) => {
  const start = database(t);
  const disabled = await start(makeAssessmentAI(), { enabled: false });
  const client = disabled.client();
  const { courseVersionId } = await publish(client);
  const initial = await create(client, courseVersionId);
  await disabled.close();
  const reopened = (await start()).client();
  await reopened("/auth/login", "POST", credentials("learner"));
  const ready = await settled(reopened, assessmentPath(initial.id));
  assert.equal(ready.turns.length, 1);
  assert.equal(ready.turns[0].kind, "question");
});

test("a reclaimed lease fences out a delayed question from the previous worker", async (t) => {
  const start = database(t);
  const entered = Promise.withResolvers();
  const blocked = Promise.withResolvers();
  const first = await start(
    makeAssessmentAI({
      async question() {
        entered.resolve();
        await blocked.promise;
        return { question: "迟到的结果会被丢弃吗？" };
      },
    }),
  );
  try {
    const client = first.client();
    const { courseVersionId } = await publish(client);
    const initial = await create(client, courseVersionId);
    await Promise.race([
      entered.promise,
      delay(2000, null, { ref: false }).then(() =>
        assert.fail("问题任务未启动"),
      ),
    ]);
    first.store.db
      .prepare(
        "UPDATE assessment_jobs SET lease_until = ? WHERE assessment_id = ?",
      )
      .run(Date.now() - 1, initial.id);
    const secondClient = (await start()).client();
    await secondClient("/auth/login", "POST", credentials("learner"));
    const path = assessmentPath(initial.id);
    const reclaimed = await settled(secondClient, path);
    assert.equal(reclaimed.turns.length, 1);
    assert.match(reclaimed.turns[0].content, /基础/);
    blocked.resolve();
    await first.close();
    assert.deepEqual(
      (await settled(secondClient, path)).turns,
      reclaimed.turns,
    );
  } finally {
    blocked.resolve();
  }
});

test("retrying next-question failure preserves the saved evaluation checkpoint", async (t) => {
  const baseline = makeAssessmentAI();
  let fail = true;
  let evaluations = 0;
  const client = (
    await database(t)(
      makeAssessmentAI({
        async question(input) {
          if (input.point.id === "practice" && fail) {
            fail = false;
            return { question: "练习一？练习二？" };
          }
          return baseline.question(input);
        },
        async evaluate(input) {
          evaluations++;
          return baseline.evaluate(input);
        },
      }),
    )
  ).client();
  const { courseVersionId } = await publish(client);
  const path = assessmentPath((await create(client, courseVersionId)).id);
  const ready = await settled(client, path);
  await submit(client, path, ready, "answer");
  const checkpoint = await settled(client, path);
  assert.match(checkpoint.error, /一个问题/);
  assert.equal(checkpoint.currentPointId, "practice");
  assert.equal(checkpoint.evaluations[0].judgment, "independent");
  await client(path + "/retry", "POST", {});
  const recovered = await settled(client, path);
  assert.equal(recovered.error, null);
  assert.equal(
    recovered.turns.filter((turn) => turn.kind === "question").length,
    2,
  );
  assert.equal(evaluations, 1);
});

test("the OpenAI-compatible assessment adapter bounds requests and rejects truncated model output", async () => {
  let finishReason = "stop";
  const adapter = createModelAdapter({
    env: {
      AI_LEARN_BASE_URL: "https://model.example/v1/",
      AI_LEARN_API_KEY: "test-key",
      AI_LEARN_MODEL: "test-model",
      AI_LEARN_MAX_TOKENS: "2048",
    },
    async request(url, init) {
      assert.equal(url, "https://model.example/v1/chat/completions");
      assert.equal(init.headers.Authorization, "Bearer test-key");
      assert.ok(init.signal instanceof AbortSignal);
      assert.equal(init.redirect, "error");
      const body = JSON.parse(init.body);
      assert.equal(body.model, "test-model");
      assert.equal(body.max_tokens, 2048);
      assert.equal(body.response_format.type, "json_object");
      assert.deepEqual(JSON.parse(body.messages[1].content), {
        point: { id: "intro" },
      });
      return Response.json({
        choices: [
          {
            finish_reason: finishReason,
            message: { content: '{"question":"问题？"}' },
          },
        ],
      });
    },
  });
  assert.deepEqual(await adapter.question({ point: { id: "intro" } }), {
    question: "问题？",
  });
  finishReason = "length";
  await assert.rejects(
    adapter.question({ point: { id: "intro" } }),
    ModelError,
  );
});

test("the model adapter releases upstream error bodies and reports only the HTTP status", async () => {
  let released = false;
  const adapter = createModelAdapter({
    env: { AI_LEARN_API_KEY: "test-key", AI_LEARN_MODEL: "test-model" },
    async request() {
      return new Response(
        new ReadableStream({
          cancel() {
            released = true;
          },
        }),
        { status: 429 },
      );
    },
  });
  await assert.rejects(
    adapter.report({ course: { id: 'error-course', points: [{ id: 'p1', title: '概念', assessmentCriteria: ['能解释概念'] }, { id: 'p2', title: '应用', assessmentCriteria: ['能应用概念'] }] }, evaluations: [], turns: [], evaluationEvents: [] }),
    (error) => error instanceof ModelError && /HTTP 429/.test(error.message),
  );
  assert.equal(released, true);
});

test("natural completion rejects cross-point and empty evidence, then publishes after retry", async (t) => {
  const baseline = makeAssessmentAI();
  let invalidEvidence = "other-point";
  const client = (
    await database(t)(
      makeAssessmentAI({
        async report(input) {
          const report = await baseline.report(input);
          if (invalidEvidence === "other-point")
            report.pointResults[0].evidenceTurnIds =
              report.pointResults[1].evidenceTurnIds;
          if (invalidEvidence === "empty")
            report.pointResults[0].evidenceTurnIds = [];
          return report;
        },
      }),
    )
  ).client();
  const { topicId, courseVersionId } = await publish(client);
  const path = assessmentPath((await create(client, courseVersionId)).id);
  for (const pointId of ["intro", "practice"]) {
    const ready = await settled(client, path);
    assert.equal(ready.currentPointId, pointId);
    assert.equal(
      (await submit(client, path, ready, "answer-" + pointId)).status,
      202,
    );
  }
  const firstFailure = await poll(
    () => client(path + "/report"),
    (body) => body.job?.status === "failed",
  );
  assert.equal(firstFailure.report, null);
  assert.match(firstFailure.job.error, /证据轮次/);
  assert.equal((await client(path)).body.assessment.status, "finishing");

  invalidEvidence = "empty";
  await client(path + "/retry", "POST", {});
  const secondFailure = await poll(
    () => client(path + "/report"),
    (body) => body.job?.status === "failed",
  );
  assert.equal(secondFailure.report, null);
  assert.equal(secondFailure.job.attempt, 2);

  invalidEvidence = null;
  await client(path + "/retry", "POST", {});
  const { report } = await poll(
    () => client(path + "/report"),
    (body) => body.job?.status === "completed",
  );
  const done = (await client(path)).body.assessment;
  assert.equal(done.status, "completed");
  assert.equal(done.endReason, "completed");
  assert.deepEqual(
    report.pointResults.map((point) => point.judgment),
    ["independent", "independent"],
  );
  for (const point of report.pointResults) {
    assert.deepEqual(
      point.evidenceTurnIds,
      done.turns
        .filter(
          (turn) => turn.pointId === point.pointId && turn.role === "learner",
        )
        .map((turn) => turn.id),
    );
  }
  await client("/topics/" + topicId, "DELETE");
  assert.deepEqual((await client(path + "/report")).body.report, report);
});

test("an early report derives coverage and scope from actual evidence instead of model summary", async (t) => {
  const baseline = makeAssessmentAI();
  const client = (
    await database(t)(
      makeAssessmentAI({
        async report(input) {
          return {
            ...(await baseline.report(input)),
            summary: "学生不会第二个知识点，以后也绝不会忘记第一个知识点。",
          };
        },
      }),
    )
  ).client();
  const { courseVersionId } = await publish(client);
  const path = assessmentPath((await create(client, courseVersionId)).id);
  const ready = await settled(client, path);
  await client(path + "/finish", "POST", {
    clientRequestId: "finish",
    expectedRevision: ready.revision,
  });
  const { report } = await poll(
    () => client(path + "/report"),
    (body) => Boolean(body.report),
  );
  assert.match(report.summary, /未测[： ]?2/);
  assert.match(report.summary, /未测不作能力判断/);
  assert.match(report.summary, /未验证长期保持/);
  assert.doesNotMatch(report.summary, /不会|忘记/);
});

test("a report cannot attribute independent performance to an assisted point", async (t) => {
  const baseline = makeAssessmentAI();
  let wording = "comment";
  const client = (
    await database(t)(
      makeAssessmentAI({
        async report(input) {
          const report = await baseline.report(input);
          if (wording === "comment") report.pointResults[0].comment = "本次独立完成。";
          if (wording === "advice") report.pointResults[0].recommendation = "你已独立完成，不必再练习。";
          if (wording === "future") report.pointResults[0].recommendation = "下次尝试独立完成。";
          return report;
        },
      }),
    )
  ).client();
  const { courseVersionId } = await publish(client);
  const path = assessmentPath((await create(client, courseVersionId)).id);
  const ready = await settled(client, path);
  await submit(client, path, ready, "hint", "hint");
  const hinted = await settled(client, path);
  await submit(client, path, hinted, "answer");
  const answered = await settled(client, path);
  assert.equal(answered.evaluations[0].judgment, "assisted");
  await client(path + "/finish", "POST", {
    clientRequestId: "finish",
    expectedRevision: answered.revision,
  });
  const { report, job } = await poll(
    () => client(path + "/report"),
    (body) => ["failed", "completed"].includes(body.job?.status),
  );
  assert.equal(job.status, "failed");
  assert.equal(report, null);
  wording = "advice";
  await client(path + "/retry", "POST", {});
  const advised = await poll(() => client(path + "/report"), (body) => ["failed", "completed"].includes(body.job?.status));
  assert.equal(advised.job.status, "failed");
  assert.equal(advised.report, null);
  wording = "future";
  await client(path + "/retry", "POST", {});
  const accepted = await poll(() => client(path + "/report"), (body) => ["failed", "completed"].includes(body.job?.status));
  assert.equal(accepted.job.status, "completed");
  assert.equal(accepted.report.pointResults[0].recommendation, "下次尝试独立完成。");
});

test("a later success on the same point does not confirm an earlier misconception was corrected", async (t) => {
  const baseline = makeAssessmentAI();
  const start = database(t);
  const first = await start(
    makeAssessmentAI({
      async evaluate(input) {
        const result = await baseline.evaluate(input);
        return {
          ...result,
          judgment: "partial",
          misconception: "把回调当作同步操作。",
        };
      },
    }),
  );
  const client = first.client();
  const { courseVersionId } = await publish(client);
  const path = assessmentPath((await create(client, courseVersionId)).id);
  const ready = await settled(client, path);
  await submit(client, path, ready, "wrong");
  const partial = await settled(client, path);
  const wrong = partial.turns.find((turn) => turn.role === "learner");
  await first.close();

  const reopened = (
    await start(
      makeAssessmentAI({
        async evaluate(input) {
          return { ...(await baseline.evaluate(input)), misconception: null };
        },
        async report(input) {
          assert.equal(input.evaluationEvents[0].learnerTurnId, wrong.id);
          assert.equal(
            input.evaluationEvents[0].misconception,
            "把回调当作同步操作。",
          );
          return baseline.report(input);
        },
      }),
    )
  ).client();
  await reopened("/auth/login", "POST", credentials("learner"));
  await reopened(path + "/answers", "POST", {
    clientRequestId: "later-success",
    expectedRevision: partial.revision,
    action: "answer",
    content: "给出界面生命周期的另一个例子。",
  });
  const corrected = await settled(reopened, path);
  const correction = corrected.turns
    .filter((turn) => turn.role === "learner")
    .at(-1);
  await reopened(path + "/finish", "POST", {
    clientRequestId: "finish",
    expectedRevision: corrected.revision,
  });
  const { report } = await poll(
    () => reopened(path + "/report"),
    (body) => ["failed", "completed"].includes(body.job?.status),
  );
  assert.ok(report);
  assert.deepEqual(report.pointResults[0].misconceptions, [
    {
      description: "把回调当作同步操作。",
      observedTurnIds: [wrong.id],
      correctionTurnIds: [correction.id],
      status: "correction_unverified",
    },
  ]);
  assert.deepEqual(report.pointResults[1].misconceptions, []);
});
