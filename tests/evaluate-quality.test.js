import assert from "node:assert/strict";
import { test } from "node:test";
import { runQuality, summarize } from "../scripts/evaluate-quality.js";

test("offline evaluation keeps empty denominators distinct from zero", async () => {
  const empty = summarize([]);
  for (const key of ["agreement", "validEvidence", "hintErrors"]) assert.equal(empty[key], "无样本");
  const report = await runQuality();
  assert.equal(report.dataset, "closure-v1");
  assert.deepEqual(report.summary, { agreement: "20/20", validEvidence: "20/20",
    hintErrors: "0/4", hintedReports: 4, timeouts: 0, failures: 0 });
});

test("faults are recorded by case and later samples still run", async () => {
  const { rows, summary } = await runQuality("faults");
  assert.deepEqual(summary, { agreement: "17/20", validEvidence: "17/18",
    hintErrors: "1/4", hintedReports: 4, timeouts: 1, failures: 5 });
  assert.deepEqual(rows.filter(r => r.errors.length).map(r => r.caseId),
    ["closure-01", "closure-02", "closure-03", "closure-04", "closure-13"]);
  assert.match(rows[1].errors[0], /证据/);
  assert.match(rows[2].errors[0], /JSON/);
  assert.equal(rows[3].timeout, true);
  assert.equal(rows[12].hintError, true);
  assert.ok(rows.every(r => r.elapsedMs >= 0));
});
