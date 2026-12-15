import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture } from "../scripts/benchmark-topics.js";

test("cursor pages preserve legacy order, search and team boundaries", t => {
  const { db, request } = fixture();
  t.after(() => db.close());
  const list = (query, team) => JSON.parse(request(query, team));
  const legacy = list();
  assert.deepEqual(Object.keys(legacy), ["topics"]);
  assert.equal(legacy.topics.length, 100);
  assert.equal(legacy.topics[0].id, "095");
  for (const query of ["", "tOPic 01", "学员", "练习", "不存在"]) {
    const all = [];
    let cursor;
    do {
      const page = list({ query, limit: "7", cursor });
      assert.ok(page.topics.length <= 7);
      all.push(...page.topics);
      cursor = page.nextCursor;
      assert.ok(all.length <= 100 && (!cursor || page.topics.length));
    } while (cursor);
    assert.deepEqual(all, list({ query }).topics);
    assert.equal(new Set(all.map(row => row.id)).size, query === "不存在" ? 0 : query === "tOPic 01" ? 10 : 100);
  }
  const cursor = list({ limit: "2" }).nextCursor;
  assert.deepEqual(list({ limit: "2", cursor }, "b").topics, []);
  db.exec("UPDATE topics SET deleted_at='today' WHERE id='096'");
  assert.equal(list({ limit: "2", cursor }).topics[0].id, "097");
  assert.equal(list().topics.length, 99);
  for (const query of [{ limit: "0" }, { limit: "101" }, { limit: ["1"] }, { cursor }, { limit: "5", cursor: "bad" }])
    assert.throws(() => request(query), /分页参数/);
});

test("detail retains the full snapshot while list needs only the summary", t => {
  const { db, request } = fixture();
  t.after(() => db.close());
  const { topic, course } = JSON.parse(request({}, "a", "095"));
  assert.equal(course.points.length, 80);
  assert.ok(course.points[0].explanation);
  assert.equal(topic.estimatedMinutes, 120);
  db.exec("ALTER TABLE course_versions RENAME COLUMN course_json TO unavailable");
  assert.deepEqual(JSON.parse(request({ limit: "1" })).topics, [topic]);
});
