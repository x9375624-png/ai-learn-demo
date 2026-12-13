// Resume only an automatically created verification account in the isolated live-test DB.
import { randomBytes, createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "@playwright/test";
import { createApp } from "../server/app.js";
import { sessionCookieName } from "../server/auth.js";
import { loadModelEnv } from "../server/config.js";

const env = loadModelEnv();
if (
  env.AI_LEARN_BASE_URL !== "http://127.0.0.1:11434/v1" ||
  env.AI_LEARN_MODEL !== "qwen3:4b"
)
  throw new Error("此脚本只允许当前本机 qwen3:4b 验证配置。");
const recordPath = new URL(
  "../docs/local-ollama-validation.json",
  import.meta.url,
);
const previous = JSON.parse(await readFile(recordPath, "utf8"));
const app = createApp({
  env,
  dbPath: fileURLToPath(
    new URL("../data/real-verification.db", import.meta.url),
  ),
  assessmentWorker: { enabled: true },
});
const db = app.locals.store.db;
const row = db
  .prepare(
    `SELECT a.id,a.owner_id,a.topic_id,a.version_id,u.username FROM assessments a JOIN users u ON u.id=a.owner_id ORDER BY a.created_at DESC LIMIT 1`,
  )
  .get();
if (!row || !row.username.startsWith("live-check-")) {
  await app.locals.close();
  throw new Error("没有可恢复的自动化验证记录。");
}
const token = randomBytes(32).toString("hex"),
  tokenHash = createHash("sha256").update(token).digest("hex");
db.prepare(
  "INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,?,?)",
).run(tokenHash, row.owner_id, Date.now() + 600000);
const cookie = `${sessionCookieName}=${token}`;
const server = app.listen(4181, "127.0.0.1");
let browser;
const result = {
  ...previous,
  updatedAt: new Date().toISOString(),
  steps: [...previous.steps],
  attempts: [
    ...(previous.attempts || []),
    { at: previous.checkedAt, error: previous.error, passed: previous.passed },
  ],
};
async function api(path, method = "GET") {
  const response = await fetch(`http://127.0.0.1:4181/api${path}`, {
    method,
    headers: { cookie, "Content-Type": "application/json" },
    ...(method === "POST" ? { body: "{}" } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}
try {
  await api(`/assessments/${row.id}/retry`, "POST");
  let assessment;
  for (let i = 0; i < 400; i++) {
    ({ assessment } = await api(`/assessments/${row.id}`));
    if (assessment.error) throw new Error(assessment.error);
    if (assessment.status === "completed") break;
    await delay(1000);
  }
  if (assessment.status !== "completed") throw new Error("恢复报告等待超时。");
  const { report } = await api(`/assessments/${row.id}/report`);
  if (report.courseVersionId !== row.version_id)
    throw new Error("报告版本不匹配。");
  for (const point of report.pointResults)
    for (const id of point.evidenceTurnIds) {
      if (
        !assessment.turns.some(
          (t) =>
            t.id === id && t.role === "learner" && t.pointId === point.pointId,
        )
      )
        throw new Error("报告证据不匹配。");
    }
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  await context.addCookies([
    {
      name: sessionCookieName,
      value: token,
      url: "http://127.0.0.1:4181",
      httpOnly: true,
      sameSite: "Strict",
    },
  ]);
  const page = await context.newPage();
  for (const [path, name] of [
    [`/assessments/${row.id}`, "11-real-assessment.png"],
    [`/reports/${row.id}`, "12-real-report.png"],
  ]) {
    await page.goto(`http://127.0.0.1:4181/#${path}`);
    await page.waitForLoadState("networkidle");
    await page.screenshot({
      path: fileURLToPath(
        new URL(`../docs/screenshots/${name}`, import.meta.url),
      ),
      fullPage: true,
    });
  }
  result.steps.push({
    name: "真实报告失败后从已保存测评恢复，证据校验通过",
    passed: true,
    assessmentId: row.id,
    answerTurns: assessment.turns.filter((t) => t.role === "learner").length,
    judgments: report.pointResults.map((p) => p.judgment),
  });
  result.passed = true;
  delete result.error;
  console.log(
    "Local Ollama report resumed successfully; real evidence and screenshots verified.",
  );
} catch (error) {
  result.passed = false;
  result.error = error.message;
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
  db.prepare("DELETE FROM sessions WHERE token_hash=?").run(tokenHash);
  await app.locals.close();
  await writeFile(recordPath, JSON.stringify(result, null, 2) + "\n");
}
