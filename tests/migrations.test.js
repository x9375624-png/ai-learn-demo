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
      assert.equal(db.prepare("PRAGMA user_version").get().user_version, 2);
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
    assert.deepEqual(await Promise.all(results), [[2], [2]]);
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
