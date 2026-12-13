// This is an opt-in live-provider check. It never injects fixture model replies.
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "@playwright/test";
import { createApp } from "../server/app.js";
import { loadModelEnv } from "../server/config.js";

const env = loadModelEnv();
const localOllama =
  env.AI_LEARN_BASE_URL === "http://127.0.0.1:11434/v1" &&
  env.AI_LEARN_MODEL === "qwen3:4b";
const result = {
  checkedAt: new Date().toISOString(),
  modelConfigured: Boolean(env.AI_LEARN_API_KEY && env.AI_LEARN_MODEL),
  source: "real provider, no fixture replies",
  provider: localOllama ? "ollama-local" : "configured-provider",
  model: env.AI_LEARN_MODEL,
  steps: [],
  limitations: [
    "自动化验证账号和人工编写的模拟学习者作答，不能证明真人学习效果或长期保持。",
  ],
};
const dataDir = new URL("../data/", import.meta.url),
  output = new URL("../docs/screenshots/", import.meta.url);
await mkdir(dataDir, { recursive: true });
await mkdir(output, { recursive: true });
const app = createApp({
  legacyAssessments: true,
  env,
  dbPath: fileURLToPath(new URL("real-verification.db", dataDir)),
});
const server = app.listen(4181, "127.0.0.1");
let cookie, browser, assessmentId;
const base = "http://127.0.0.1:4181";
async function api(path, method = "GET", body) {
  const response = await fetch(`${base}/api${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
    body: body && JSON.stringify(body),
  });
  if (response.headers.has("set-cookie"))
    cookie = response.headers.get("set-cookie").split(";")[0];
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}
async function wait(path, key, predicate) {
  let previous;
  for (let i = 0; i < 600; i++) {
    const data = await api(path),
      item = data[key];
    if (item.error || item.status === "failed")
      throw new Error(item.error || "后台任务失败。");
    const progress = item.stage
      ? `${item.stage}: ${item.completedCount}/${item.totalCount}`
      : `${item.status}: revision ${item.revision}`;
    if (progress !== previous) {
      console.log(progress);
      previous = progress;
    }
    if (predicate(item)) return item;
    await delay(1000);
  }
  throw new Error("真实模型验证等待超时。");
}
async function shot(path, name) {
  if (!browser)
    browser = await chromium.launch({ headless: true, channel: "msedge" });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const [nameCookie, value] = cookie.split("=");
  await context.addCookies([
    { name: nameCookie, value, url: base, httpOnly: true, sameSite: "Strict" },
  ]);
  const page = await context.newPage();
  await page.goto(`${base}/#${path}`);
  await page.waitForLoadState("networkidle");
  await page.screenshot({
    path: fileURLToPath(new URL(name, output)),
    fullPage: true,
  });
  await context.close();
}
try {
  if (!result.modelConfigured) throw new Error("未配置真实模型。");
  const suffix = randomUUID().slice(0, 8);
  await api("/auth/register", "POST", {
    username: `live-check-${suffix}`,
    password: randomUUID(),
    teamCode: randomUUID(),
  });
  const created = await api("/topics", "POST", {
    title: "React state 更新与渲染",
    audience: "学过 JavaScript 的 React 初学者",
    requirements:
      "只生成2个知识点，讲清 useState 与函数式更新，每个知识点解释120字以内，给一个简短 JavaScript 示例。",
    clientRequestId: randomUUID(),
  });
  await wait(
    `/jobs/${created.jobId}`,
    "job",
    (job) => job.status === "completed",
  );
  const { course } = await api(`/topics/${created.topicId}`);
  result.steps.push({
    name: "真实课程生成及结构校验",
    passed: true,
    topicId: created.topicId,
    versionId: course.id,
    pointCount: course.points.length,
  });
  await shot(`/learn/${created.topicId}`, "10-real-learning.png");
  let { assessment } = await api("/assessments", "POST", {
    courseVersionId: course.id,
    clientRequestId: randomUUID(),
  });
  assessmentId = assessment.id;
  assessment = await wait(
    `/assessments/${assessmentId}`,
    "assessment",
    (a) => !a.processing,
  );
  result.steps.push({ name: "真实首题生成", passed: true });
  await api(`/assessments/${assessmentId}/answers`, "POST", {
    clientRequestId: randomUUID(),
    expectedRevision: assessment.revision,
    action: "hint",
    content: "",
  });
  assessment = await wait(
    `/assessments/${assessmentId}`,
    "assessment",
    (a) => !a.processing,
  );
  result.steps.push({ name: "真实提示生成", passed: true });
  // These inputs are deliberately authored test answers, never fake AI output.
  const answer =
    "我理解 useState 给组件保存每次渲染使用的状态。调用 setter 会排队更新并触发后续渲染，直接修改普通变量不会让界面跟着改变。依赖旧值更新时写 setCount(c => c + 1)，连续调用三次函数式更新会累计三次，而直接使用本轮 count 的 setCount(count + 1) 会反复写入同一个计算值。对象状态也应创建新对象，不能原地修改。";
  for (let i = 0; i < 6 && assessment.status === "active"; i++) {
    await api(`/assessments/${assessmentId}/answers`, "POST", {
      clientRequestId: randomUUID(),
      expectedRevision: assessment.revision,
      action: "answer",
      content: answer,
    });
    assessment = await wait(
      `/assessments/${assessmentId}`,
      "assessment",
      (a) => !a.processing || a.status === "completed",
    );
  }
  if (assessment.status === "active") {
    await api(`/assessments/${assessmentId}/finish`, "POST", {
      clientRequestId: randomUUID(),
      expectedRevision: assessment.revision,
    });
    assessment = await wait(
      `/assessments/${assessmentId}`,
      "assessment",
      (a) => a.status === "completed",
    );
  }
  const { report } = await api(`/assessments/${assessmentId}/report`);
  if (!report || report.courseVersionId !== course.id)
    throw new Error("报告未正确关联课程版本。");
  for (const p of report.pointResults)
    for (const id of p.evidenceTurnIds) {
      if (
        !assessment.turns.some(
          (t) => t.id === id && t.role === "learner" && t.pointId === p.pointId,
        )
      )
        throw new Error("真实报告证据非法。");
    }
  result.steps.push({
    name: "真实逐题测评与证据报告",
    passed: true,
    assessmentId,
    answerTurns: assessment.turns.filter((t) => t.role === "learner").length,
    judgments: report.pointResults.map((p) => p.judgment),
  });
  await shot(`/assessments/${assessmentId}`, "11-real-assessment.png");
  await shot(`/reports/${assessmentId}`, "12-real-report.png");
  console.log(
    "Real provider course, assessment, hint, and evidence report completed.",
  );
  result.passed = true;
} catch (error) {
  result.passed = false;
  result.error = error.message;
  if (assessmentId) result.assessmentId = assessmentId;
  console.error("真实模型验证未通过：" + error.message);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await new Promise((r) => server.close(r));
  await app.locals.close();
  await writeFile(
    new URL(
      localOllama
        ? "../docs/local-ollama-validation.json"
        : "../docs/real-validation.json",
      import.meta.url,
    ),
    JSON.stringify(result, null, 2) + "\n",
  );
}
