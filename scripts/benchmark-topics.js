import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { openStore } from "../server/db.js";
import { addTopics } from "../server/topics.js";

export function fixture() {
  const store = openStore(":memory:");
  const { db } = store;
  db.exec(`INSERT INTO teams VALUES ('a','a'), ('b','b');
    INSERT INTO users VALUES ('u','u','x','a','member'), ('v','v','x','b','member')`);
  const points = Array.from({ length: 80 }, (_, i) => ({
    id: "p" + i, title: "知识点" + i, explanation: "合成课程示例内容".repeat(60),
  }));
  store.transaction(() => {
    for (let i = 0; i < 100; i++) {
      const id = String(i).padStart(3, "0");
      const date = new Date(1700000000000 + Math.floor(i / 5)).toISOString();
      db.prepare("INSERT INTO topics VALUES (?,'a','u',?,?,'学员','练习',?,NULL)")
        .run(id, id, "Topic " + id, date);
      db.prepare("INSERT INTO course_versions(id,topic_id,course_json) VALUES (?,?,?)")
        .run(id, id, JSON.stringify({ id, overview: "课程" + id, estimatedMinutes: 120, points }));
      db.prepare("INSERT INTO generation_jobs(id,topic_id,version_id,created_at,status) VALUES (?,?,?,?,'completed')")
        .run(id, id, id, date);
    }
  });
  const routes = new Map();
  addTopics({ get: (path, handler) => routes.set(path, handler), post() {}, put() {}, delete() {} }, store);
  function request(query = {}, teamId = "a", id) {
    let body;
    routes.get(id ? "/topics/:id" : "/topics")({ query, user: { teamId, id: "u" }, params: { id } },
      { json: value => { body = JSON.stringify(value); } });
    return body;
  }
  return { db, request };
}

if (import.meta.main) {
  const { db, request } = fixture();
  try {
    const full = request();
    assert.equal(JSON.parse(full).topics.length, 100);
    console.log("sha256", createHash("sha256").update(full).digest("hex"));
    for (const query of [{}, { limit: "20" }]) {
      const count = JSON.parse(request(query)).topics.length;
      if (query.limit && count === 100) continue;
      assert.equal(count, Number(query.limit ?? 100));
      for (let i = 0; i < 10; i++) request(query);
      const times = [];
      for (let i = 0; i < 100; i++) {
        const start = performance.now();
        request(query);
        times.push(performance.now() - start);
      }
      times.sort((a, b) => a - b);
      console.log({ count, bytes: Buffer.byteLength(request(query)), medianMs: times[49], p95Ms: times[94] });
    }
  } finally {
    db.close();
  }
}
