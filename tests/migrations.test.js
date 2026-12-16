import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { openStore } from "../server/db.js";

function temporaryDatabase(t) {
  const directory = mkdtempSync(join(tmpdir(), "ai-learn-migrations-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, "test.db");
}

test("a new database has the entire versioned schema and reopens at the same version", (t) => {
  const path = temporaryDatabase(t);
  for (let attempt = 0; attempt < 2; attempt++) {
    const { db } = openStore(path);
    try {
      assert.equal(db.prepare("PRAGMA user_version").get().user_version, 5);
      assert.equal(db.prepare("SELECT count(*) AS n FROM course_versions").get().n, 0);
      assert.equal(db.prepare("SELECT count(*) AS n FROM assessment_reports").get().n, 0);
      assert.equal(db.prepare("SELECT count(*) AS n FROM assessment_mastery").get().n, 0);
      assert.equal(db.prepare("SELECT count(*) AS n FROM assessment_round_checkpoints").get().n, 0);
      assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    } finally {
      db.close();
    }
  }
});

test("a failed baseline leaves the old schema and version intact", (t) => {
  const path = temporaryDatabase(t);
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE assessments (id TEXT PRIMARY KEY)");
  old.close();

  assert.throws(() => openStore(path), /no such column: owner_id/);
  const reopened = new DatabaseSync(path);
  try {
    assert.equal(reopened.prepare("PRAGMA user_version").get().user_version, 0);
    assert.deepEqual(
      reopened.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(row => row.name),
      ["assessments"],
    );
  } finally {
    reopened.close();
  }
});

test("concurrent first starts both open the migrated database", async (t) => {
  const path = temporaryDatabase(t);
  const storeModule = new URL("../server/db.js", import.meta.url).href;
  const gate = new Int32Array(new SharedArrayBuffer(4));
  const workers = Array.from({ length: 2 }, () => new Worker(
    `const { parentPort, workerData } = require("node:worker_threads");
    (async () => {
      const { openStore } = await import(workerData.storeModule);
      parentPort.postMessage("ready");
      Atomics.wait(workerData.gate, 0, 0);
      const { db } = openStore(workerData.path);
      try {
        parentPort.postMessage(db.prepare("PRAGMA user_version").get().user_version);
      } finally {
        db.close();
      }
    })().catch(error => { throw error; });`,
    { eval: true, workerData: { path, storeModule, gate } },
  ));
  try {
    await Promise.all(workers.map(worker => once(worker, "message")));
    const results = workers.map(worker => once(worker, "message"));
    Atomics.store(gate, 0, 1);
    Atomics.notify(gate, 0);
    assert.deepEqual(await Promise.all(results), [[5], [5]]);
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()));
  }
});

test("an older application rejects a database with a newer schema", (t) => {
  const path = temporaryDatabase(t);
  const db = new DatabaseSync(path);
  db.exec("PRAGMA user_version = 9999");
  db.close();

  assert.throws(() => openStore(path), /9999/);
  const reopened = new DatabaseSync(path);
  try {
    assert.equal(reopened.prepare("PRAGMA user_version").get().user_version, 9999);
    assert.equal(reopened.prepare("PRAGMA journal_mode").get().journal_mode, "delete");
    assert.equal(reopened.prepare("SELECT count(*) AS n FROM sqlite_schema").get().n, 0);
  } finally {
    reopened.close();
  }
});

test("a generation job cannot borrow another topic's version", (t) => {
  const { db } = openStore(temporaryDatabase(t));
  try {
    db.exec(`
      INSERT INTO teams(id,code_hash) VALUES ('team','hash');
      INSERT INTO users(id,username,password_hash,team_id,role)
        VALUES ('u','demo','fixture','team','member');
      INSERT INTO topics(id,team_id,creator_id,client_request_id,title,audience,requirements,created_at)
        VALUES ('a','team','u','r1','A','student','','2026-12-13'),
               ('b','team','u','r2','B','student','','2026-12-13');
      INSERT INTO course_versions(id,topic_id) VALUES ('v','a');
    `);
    assert.throws(() => db.exec(`
      INSERT INTO generation_jobs(id,topic_id,version_id,created_at)
        VALUES ('bad','b','v','2026-12-13')
    `), /topic_version_mismatch/);
  } finally { db.close(); }
});

function seed(db) {
  db.exec(`
    INSERT INTO teams(id,code_hash) VALUES ('t','hash');
    INSERT INTO users VALUES ('u','demo','fixture','t','member');
    INSERT INTO topics(id,team_id,creator_id,client_request_id,title,audience,requirements,created_at)
      VALUES ('a','t','u','1','A','student','','today'), ('b','t','u','2','B','student','','today');
    INSERT INTO course_versions(id,topic_id) VALUES ('v','a');
    INSERT INTO assessments(id,owner_id,client_request_id,version_id,topic_id,topic_title,snapshot_json,created_at)
      VALUES ('x','u','x','v','a','A','{}','today'), ('y','u','y','v','a','A','{}','today');
    INSERT INTO assessment_jobs(id,assessment_id,kind,created_at) VALUES ('j','x','question','today');
    UPDATE assessments SET current_job_id='j' WHERE id='x';
  `);
}

const wrongTopic = "INSERT INTO assessments(id,owner_id,client_request_id,version_id,topic_id,topic_title,snapshot_json,created_at) VALUES ('z','u','z','v','b','B','{}','today')";
const wrongJob = "UPDATE assessments SET current_job_id='j' WHERE id='y'";

test("ownership holds across inserts, switches, replacements and parent edits", (t) => {
  using db = openStore(temporaryDatabase(t)).db;
  seed(db);
  assert.throws(() => db.exec(wrongTopic), /topic_version_mismatch/);
  assert.throws(() => db.exec("UPDATE course_versions SET topic_id='b'"), /topic_version_mismatch/);
  db.exec("INSERT INTO generation_jobs(id,topic_id,version_id,created_at) VALUES ('g','a','v','today')");
  assert.throws(() => db.exec("UPDATE generation_jobs SET topic_id='b'"), /topic_version_mismatch/);
  for (const sql of [
    wrongJob,
    "UPDATE assessments SET current_job_id='missing' WHERE id='x'",
    "UPDATE assessment_jobs SET assessment_id='y'",
    "UPDATE assessment_jobs SET id='k'",
    "DELETE FROM assessment_jobs",
    "INSERT OR REPLACE INTO assessment_jobs(id,assessment_id,kind,created_at) VALUES ('k','x','question','today')",
  ]) assert.throws(() => db.exec(sql), /assessment_job_mismatch/);
  db.exec(`
    UPDATE assessment_jobs SET status='completed';
    INSERT INTO assessment_jobs(id,assessment_id,kind,created_at) VALUES ('k','x','report','today');
    UPDATE assessments SET current_job_id='k' WHERE id='x';
    DELETE FROM assessment_jobs WHERE id='j';
  `);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});

function versionTwo(path) {
  const { db } = openStore(path);
  db.exec("DROP TABLE assessment_retests; DROP TRIGGER summarize_INSERT; DROP TRIGGER summarize_UPDATE; DROP TABLE course_summaries; DROP INDEX active_topics_order");
  for (const { name } of db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND name LIKE '%_mismatch'").all())
    db.exec("DROP TRIGGER " + name);
  db.exec("DROP INDEX assessments_current_job; PRAGMA user_version=2");
  seed(db);
  return db;
}

test("v2 upgrade preserves report references and deleted assessments", (t) => {
  const path = temporaryDatabase(t);
  const old = versionTwo(path);
  old.exec(`
    INSERT INTO assessment_turns VALUES ('answer','x',1,'learner','answer','binding','p',0);
    INSERT INTO assessment_reports VALUES ('x','{"evidenceTurnIds":["answer"]}');
    UPDATE assessments SET deleted_at='today' WHERE id='y';
  `);
  old.close();
  using db = openStore(path).db;
  assert.equal(db.prepare("PRAGMA user_version").get().user_version, 5);
  assert.equal(db.prepare("SELECT content FROM assessment_reports r JOIN assessment_turns t ON t.assessment_id=r.assessment_id AND t.id=json_extract(report_json,'$.evidenceTurnIds[0]')").get().content, "binding");
  assert.equal(db.prepare("SELECT deleted_at FROM assessments WHERE id='y'").get().deleted_at, "today");
  assert.throws(() => db.exec(wrongJob), /assessment_job_mismatch/);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("dirty v2 aborts with all three counts and leaves rows untouched", (t) => {
  const path = temporaryDatabase(t);
  const old = versionTwo(path);
  old.exec(wrongTopic);
  old.exec(wrongJob);
  old.exec("INSERT INTO generation_jobs(id,topic_id,version_id,created_at) VALUES ('g','b','v','today')");
  old.close();
  assert.throws(() => openStore(path), /generation_jobs=1, assessments=1, current_jobs=1/);
  using db = new DatabaseSync(path);
  assert.equal(db.prepare("PRAGMA user_version").get().user_version, 2);
  assert.equal(db.prepare("SELECT current_job_id FROM assessments WHERE id='y'").get().current_job_id, "j");
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name LIKE '%_mismatch'").get().n, 0);
});

test("v5 adds empty retest links without changing existing v4 reports", t => {
  const path = temporaryDatabase(t);
  const old = openStore(path).db;
  try {
    old.exec("DROP TABLE assessment_retests; PRAGMA user_version=4");
    seed(old);
    old.exec("INSERT INTO assessment_reports VALUES ('x', '{}')");
  } finally { old.close(); }
  using db = openStore(path).db;
  assert.equal(db.prepare("PRAGMA user_version").get().user_version, 5);
  assert.equal(db.prepare("SELECT report_json FROM assessment_reports WHERE assessment_id='x'").get().report_json, "{}");
  assert.deepEqual(db.prepare("SELECT * FROM assessment_retests").all(), []);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("v4 backfills v3 snapshots and records later publication atomically", t => {
  const path = temporaryDatabase(t);
  const old = openStore(path).db;
  old.exec("DROP TABLE assessment_retests; DROP TRIGGER summarize_INSERT; DROP TRIGGER summarize_UPDATE; DROP TABLE course_summaries; DROP INDEX active_topics_order; PRAGMA user_version=3");
  seed(old);
  const snapshot = JSON.stringify({ overview: "合成", points: [{}, {}], estimatedMinutes: 24 });
  old.prepare("UPDATE course_versions SET course_json=? WHERE id='v'").run(snapshot);
  old.exec("INSERT INTO course_versions(id, topic_id) VALUES ('w','b')");
  old.close();
  const { db } = openStore(path);
  try {
    const rows = () => db.prepare("SELECT * FROM course_summaries ORDER BY version_id").all();
    assert.equal(rows().length, 1);
    assert.deepEqual({ ...rows()[0] }, { version_id: "v", overview: "合成", point_count: 2, estimated_minutes: 24 });
    assert.equal(db.prepare("SELECT course_json FROM course_versions WHERE id='v'").get().course_json, snapshot);
    assert.throws(() => db.exec("UPDATE course_versions SET course_json=NULL WHERE id='v'"), /immutable/);
    const publish = db.prepare("UPDATE course_versions SET course_json=? WHERE id='w'");
    db.exec("BEGIN");
    publish.run(snapshot);
    assert.equal(rows().length, 2);
    db.exec("ROLLBACK");
    assert.equal(rows().length, 1);
    publish.run(snapshot);
    assert.equal(rows()[1].point_count, 2);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
});
