import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createApp } from "../server/app.js";
import { makeAI } from "./fixtures.js";

async function start(dbPath, ai, worker, env) {
  const app = createApp({ dbPath, ai, worker, env });
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  assert.ok(
    server.address().port > 0,
    "HTTP listener must bind an ephemeral port",
  );
  let closing;
  return {
    store: app.locals.store,
    worker: app.locals.worker,
    origin: "http://127.0.0.1:" + server.address().port,
    client() {
      let cookie;
      const request = async (path, method = "GET", body, headers = {}) => {
        const response = await fetch(
          "http://127.0.0.1:" + server.address().port + "/api" + path,
          {
            method,
            headers: {
              ...(cookie ? { cookie } : {}),
              ...(body ? { "content-type": "application/json" } : {}),
              ...headers,
            },
            body: body && JSON.stringify(body),
          },
        );
        const setCookie = response.headers.get("set-cookie");
        if (setCookie) cookie = setCookie.split(";")[0];
        return {
          status: response.status,
          body: await response.json(),
          setCookie,
        };
      };
      return request;
    },
    close() {
      return (closing ??= new Promise((resolve) => server.close(resolve)).then(
        () => app.locals.close(),
      ));
    },
  };
}

function database(t) {
  const dir = mkdtempSync(join(tmpdir(), "ai-learn-"));
  const instances = [];
  t.after(async () => {
    for (const instance of instances.reverse()) await instance.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    async start(ai, worker, env) {
      const instance = await start(join(dir, "test.db"), ai, worker, env);
      instances.push(instance);
      return instance;
    },
  };
}

const credentials = (username, teamCode = "class-one-secret") => ({
  username,
  password: "test-password",
  teamCode,
});
const register = (request, username, teamCode) =>
  request("/auth/register", "POST", credentials(username, teamCode));
const topicData = {
  title: "移动开发",
  audience: "初学者",
  requirements: "用课程练习讲解",
  clientRequestId: "topic-request",
};

async function waitJob(request, id, status) {
  for (let i = 0; i < 200; i++) {
    const result = await request("/jobs/" + id);
    assert.equal(result.status, 200);
    if (result.body.job.status === status) return result.body.job;
    await delay(20);
  }
  assert.fail("任务未达到预期状态 " + status);
}

test("HTTP authentication, team access, deduplication and private reading progress", async (t) => {
  const instance = await database(t).start(makeAI());
  const admin = instance.client(),
    owner = instance.client(),
    peer = instance.client(),
    other = instance.client();
  assert.equal((await admin("/me")).status, 401);
  assert.equal((await register(admin, "short", "short")).status, 400);
  const adminResult = await register(admin, "admin");
  assert.equal(adminResult.body.user.role, "admin");
  assert.match(adminResult.setCookie, /HttpOnly/i);
  assert.match(adminResult.setCookie, /SameSite=Strict/i);
  const ownerResult = await register(owner, "owner");
  assert.equal(ownerResult.body.user.role, "member");
  assert.equal(adminResult.body.user.teamId, ownerResult.body.user.teamId);
  await register(peer, "peer");
  await register(other, "other", "class-two-secret");
  assert.equal(
    (await register(other, "owner", "class-two-secret")).status,
    409,
  );
  assert.equal(
    (await owner("/topics", "POST", { ...topicData, title: " " })).status,
    400,
  );
  const first = await owner("/topics", "POST", topicData);
  assert.equal(first.status, 202);
  const duplicate = await owner("/topics", "POST", topicData);
  assert.deepEqual(duplicate.body, first.body);
  const { topicId, jobId } = first.body;
  const path = "/topics/" + topicId;
  assert.equal((await other(path)).status, 404);
  assert.equal((await other("/jobs/" + jobId)).status, 404);
  assert.equal((await peer("/jobs/" + jobId)).body.job.canRetry, false);
  assert.equal((await admin("/jobs/" + jobId)).body.job.canRetry, true);
  assert.equal((await owner("/jobs/" + jobId)).body.job.canRetry, true);
  assert.equal((await peer(path, "DELETE")).status, 403);
  assert.equal((await peer("/jobs/" + jobId + "/retry", "POST")).status, 403);
  await waitJob(owner, jobId, "completed");
  const detail = (await peer(path)).body;
  assert.equal(detail.course.points.length, 2);
  assert.equal(detail.canDelete, false);
  assert.equal(
    (await peer("/topics?query=" + encodeURIComponent("移动"))).body.topics
      .length,
    1,
  );
  const progress = "/reading-progress/" + detail.course.id;
  assert.equal(
    (await other(progress, "PUT", { pointId: "intro" })).status,
    404,
  );
  assert.equal((await peer(progress, "PUT", { pointId: "bogus" })).status, 400);
  assert.equal(
    (await peer(progress, "PUT", { pointId: "practice" })).status,
    200,
  );
  assert.equal((await peer(path)).body.readingPointId, "practice");
  assert.equal((await owner(path)).body.readingPointId, null);
  assert.equal((await admin(path, "DELETE")).status, 200);
  assert.equal((await peer(path)).status, 404);
  const versionPath = path + "/versions/" + detail.course.id;
  assert.deepEqual((await peer(versionPath)).body.course, detail.course);
  assert.equal((await owner(versionPath)).status, 404);
  await owner("/auth/logout", "POST");
  assert.equal((await owner("/me")).status, 401);
  assert.equal(
    (await owner("/auth/login", "POST", credentials("owner"))).status,
    200,
  );
});

test("learning chat uses the authorized point and accepts bounded follow-up history", async (t) => {
  const ai = makeAI();
  const calls = [];
  ai.explain = async (input) => {
    calls.push(input);
    return { answer: "可以把它想成一个小例子。" };
  };
  const instance = await database(t).start(ai);
  const owner = instance.client();
  const outsider = instance.client();
  await register(owner, "chat-owner");
  await register(outsider, "chat-outsider", "class-two-secret");
  const { body: { topicId, jobId } } = await owner("/topics", "POST", topicData);
  await waitJob(owner, jobId, "completed");
  const { body: { course } } = await owner("/topics/" + topicId);
  const point = course.points[0];
  const path = `/topics/${topicId}/versions/${course.id}/learning-chat`;
  const body = {
    pointId: point.id,
    question: "能换个例子吗？",
    history: [{ question: "这是什么意思？", answer: "可以先看定义。" }],
    point: { title: "客户端传来的标题" },
  };
  assert.equal((await outsider(path, "POST", body)).status, 404);
  assert.equal((await owner(path, "POST", { ...body, pointId: "missing" })).status, 400);
  assert.equal((await owner(path, "POST", { ...body, history: Array(5).fill(body.history[0]) })).status, 400);
  assert.deepEqual((await owner(path, "POST", body)).body, { answer: "可以把它想成一个小例子。" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].point.title, point.title);
  assert.deepEqual(calls[0].history, body.history);
  assert.equal(calls[0].question, body.question);
});

test("validated checkpoints survive failure and database reopen", async (t) => {
  const db = database(t);
  const broken = makeAI({
    beforePoint(id) {
      if (id === "practice") throw new Error("fixture failure");
    },
  });
  const first = await db.start(broken);
  try {
    const client = first.client();
    await register(client, "owner");
    const { jobId } = (await client("/topics", "POST", topicData)).body;
    const failed = await waitJob(client, jobId, "failed");
    assert.equal(failed.completedCount, 1);
    assert.deepEqual(broken.calls.points, ["intro", "practice"]);
  } finally {
    await first.close();
  }
  const good = makeAI();
  const second = await db.start(good);
  const client = second.client();
  await client("/auth/login", "POST", credentials("owner"));
  const [topic] = (await client("/topics")).body.topics;
  assert.equal(topic.status, "failed");
  assert.equal(
    (await client("/jobs/" + topic.jobId + "/retry", "POST")).status,
    200,
  );
  const complete = await waitJob(client, topic.jobId, "completed");
  assert.equal(complete.attempt, 2);
  assert.equal(good.calls.outline, 0);
  assert.deepEqual(good.calls.points, ["practice"]);
});

test("a renewed lease prevents another worker from duplicating a slow model call", async (t) => {
  const db = database(t);
  const ai = makeAI({
    async beforeOutline() {
      await delay(320);
    },
  });
  const worker = { pollMs: 10, leaseMs: 150, heartbeatMs: 25 };
  const first = await db.start(ai, worker);
  await db.start(ai, worker);
  const client = first.client();
  await register(client, "owner");
  const { jobId } = (await client("/topics", "POST", topicData)).body;
  const complete = await waitJob(client, jobId, "completed");
  assert.equal(complete.attempt, 1);
  assert.equal(ai.calls.outline, 1);
  assert.deepEqual(ai.calls.points, ["intro", "practice"]);
});

test("health reports missing configuration and the worker records a retryable error", async (t) => {
  const instance = await database(t).start(undefined, { pollMs: 10 }, {});
  const client = instance.client();
  const health = (await client("/health")).body;
  assert.deepEqual(Object.keys(health).sort(), ["configured", "provider"]);
  assert.equal(health.configured, false);
  await register(client, "owner");
  const { jobId } = (await client("/topics", "POST", topicData)).body;
  const job = await waitJob(client, jobId, "failed");
  assert.match(job.error, /模型/);
  assert.equal(job.completedCount, 0);
});

test("an expired lease is reclaimed and a stale worker cannot publish", async (t) => {
  const db = database(t);
  const { promise: entered, resolve: enter } = Promise.withResolvers();
  const { promise: blocked, resolve: release } = Promise.withResolvers();
  const stale = makeAI({
    async beforePoint(id) {
      if (id === "practice") {
        enter();
        await blocked;
      }
    },
  });
  const timings = { pollMs: 10, leaseMs: 500, heartbeatMs: 100 };
  const first = await db.start(stale, timings);
  const owner = first.client();
  try {
    await register(owner, "owner");
    const { topicId, jobId } = (await owner("/topics", "POST", topicData)).body;
    await Promise.race([
      entered,
      delay(2000, null, { ref: false }).then(() =>
        assert.fail("原任务未到达第二个知识点"),
      ),
    ]);

    // Expire the first worker's token after it has persisted the first checkpoint.
    first.store.db
      .prepare("UPDATE generation_jobs SET lease_until = 0 WHERE id = ?")
      .run(jobId);
    const replacement = makeAI();
    const point = replacement.point;
    replacement.point = async (input) => ({
      ...(await point(input)),
      explanation: "替代任务写入的解释",
    });
    await db.start(replacement, timings);
    const job = await waitJob(owner, jobId, "completed");
    assert.equal(job.attempt, 2);
    assert.equal(replacement.calls.outline, 0);
    assert.deepEqual(replacement.calls.points, ["practice"]);

    release();
    await first.close();
    const observer = await db.start(makeAI());
    const client = observer.client();
    await client("/auth/login", "POST", credentials("owner"));
    const { course } = (await client("/topics/" + topicId)).body;
    assert.equal(course.points[0].explanation, "核心概念解释");
    assert.equal(course.points[1].explanation, "替代任务写入的解释");
  } finally {
    release();
  }
});

test("a malformed model point is rejected before its checkpoint", async (t) => {
  const fixture = makeAI();
  const point = fixture.point;
  fixture.point = async (input) => {
    const result = await point(input);
    return input.point.id === "practice"
      ? { ...result, id: "wrong-id" }
      : result;
  };
  const instance = await database(t).start(fixture);
  const owner = instance.client();
  await register(owner, "owner");
  const { topicId, jobId } = (await owner("/topics", "POST", topicData)).body;
  const failed = await waitJob(owner, jobId, "failed");
  assert.equal(failed.completedCount, 1);
  assert.match(failed.error, /知识点 ID/);
  assert.equal((await owner("/topics/" + topicId)).body.course, null);
  assert.deepEqual(
    instance.store.db
      .prepare("SELECT point_id FROM point_checkpoints")
      .all()
      .map((row) => row.point_id),
    ["intro"],
  );
});

test("topic requirements can be omitted or blank, with type and length limits", async (t) => {
  const instance = await database(t).start(makeAI(), { enabled: false });
  const owner = instance.client();
  await register(owner, "owner");
  const { requirements, ...required } = topicData;
  for (const [id, input] of [
    ["omitted", {}],
    ["blank", { requirements: "" }],
  ]) {
    const created = await owner("/topics", "POST", {
      ...required,
      ...input,
      clientRequestId: id,
    });
    assert.equal(created.status, 202);
    assert.equal(
      (await owner("/topics/" + created.body.topicId)).body.topic.requirements,
      "",
    );
  }
  for (const value of [null, 123, "x".repeat(2001)]) {
    assert.equal(
      (await owner("/topics", "POST", { ...required, requirements: value }))
        .status,
      400,
    );
  }
});

test("only same-origin browser requests may mutate authentication and topics", async (t) => {
  const instance = await database(t).start(makeAI(), { enabled: false });
  const owner = instance.client();
  const foreign = { origin: "https://other.example" };
  assert.equal(
    (await owner("/auth/register", "POST", credentials("owner"), foreign))
      .status,
    403,
  );
  await register(owner, "owner");
  assert.equal(
    (await owner("/auth/login", "POST", credentials("owner"), foreign)).status,
    403,
  );
  assert.equal(
    (await owner("/topics", "POST", topicData, foreign)).status,
    403,
  );
  assert.equal(
    (
      await owner("/topics", "POST", topicData, {
        origin: instance.origin.replace("http:", "https:"),
      })
    ).status,
    403,
  );
  assert.equal(
    (await owner("/topics", "POST", topicData, { origin: "null" })).status,
    403,
  );
  assert.equal(
    (await owner("/topics", "POST", topicData, { origin: instance.origin }))
      .status,
    202,
  );
});

test("SQLite writer contention does not abort polling or heartbeats", async (t) => {
  const db = database(t);
  const { promise: entered, resolve: enter } = Promise.withResolvers();
  const { promise: blocked, resolve: release } = Promise.withResolvers();
  const ai = makeAI({
    async beforeOutline() {
      enter();
      await blocked;
    },
  });
  const timing = { pollMs: 20, leaseMs: 500, heartbeatMs: 25 };
  const first = await db.start(ai, timing);
  const second = await db.start(ai, timing);
  const writer = await db.start(ai, { enabled: false });
  first.store.db.exec("PRAGMA busy_timeout = 1");
  second.store.db.exec("PRAGMA busy_timeout = 1");
  const client = first.client();
  try {
    await register(client, "owner");
    const { jobId } = (await client("/topics", "POST", topicData)).body;
    await Promise.race([
      entered,
      delay(2000, null, { ref: false }).then(() => assert.fail("任务未启动")),
    ]);
    writer.store.db.exec("BEGIN IMMEDIATE");
    try {
      assert.doesNotThrow(() => second.worker.wake());
      await delay(90);
    } finally {
      writer.store.db.exec("ROLLBACK");
    }

    release();
    const job = await waitJob(client, jobId, "completed");
    assert.equal(job.attempt, 1);
    assert.equal(ai.calls.outline, 1);
  } finally {
    release();
  }
});

test("mobile sessions read courses and sync progress, but cannot create courses or survive logout", async (t) => {
  const instance = await database(t).start(makeAI());
  const web = instance.client();
  await register(web, "reader");
  const { body: { topicId, jobId } } = await web("/topics", "POST", topicData);
  await waitJob(web, jobId, "completed");

  const mobile = instance.client();
  const login = await mobile("/mobile/auth/login", "POST", credentials("reader"));
  assert.equal(login.status, 200);
  assert.equal(login.setCookie, null);
  const headers = { Authorization: "Bearer " + login.body.token };
  const path = "/topics/" + topicId;
  const detail = await mobile(path, "GET", undefined, headers);
  assert.equal(detail.status, 200);
  const progress = "/reading-progress/" + detail.body.course.id;
  assert.equal((await mobile(progress, "PUT", { pointId: "practice" }, headers)).status, 200);
  assert.equal((await web(path)).body.readingPointId, "practice");
  assert.equal((await mobile("/topics", "POST", topicData, headers)).status, 403);
  assert.equal((await mobile("/mobile/auth/logout", "POST", undefined, headers)).status, 200);
  assert.equal((await mobile(path, "GET", undefined, headers)).status, 401);
  assert.equal((await web(path)).status, 200);
});
