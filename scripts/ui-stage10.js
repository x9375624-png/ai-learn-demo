import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { createApp } from "../server/app.js";
import { makeAssessmentAI } from "../tests/assessment-fixtures.js";
import { setTimeout as wait } from "node:timers/promises";

let releaseCounter;
const counterGate = new Promise((resolve) => { releaseCounter = resolve; });
let releaseRepair;
const repairGate = new Promise((resolve) => { releaseRepair = resolve; });
let levelupAttempts = 0;
let countNarratives = 0;
let countEvaluations = 0;
const ai = makeAssessmentAI({
  async outline(input) {
    const outline = await makeAssessmentAI().outline(input);
    return { ...outline, points: [...outline.points, { id: "transfer", title: "迁移练习", targetLevel: "迁移" }] };
  },
  async assessRound({ answer }) {
    countEvaluations++;
    if (answer.includes("快照")) return {
      correctness: "partial", covered: [], missing: [0], misconceptions: [0], rationale: "能描述外部引用，但误把绑定当成值快照。",
    };
    return { correctness: "correct", covered: [0], missing: [], misconceptions: [],
      resolvedMisconceptions: answer.includes("更新") ? [0] : [], rationale: "结合示例解释了读取变量绑定的结果。" };
  },
  async tutorReply({ action, point, formatFeedback }, emit) {
    if (action === "counter") {
      emit("如果外部变量后来改变，");
      await counterGate;
      emit("再调用闭包时会读取什么？");
      return "如果外部变量后来改变，再调用闭包时会读取什么？";
    }
    if (action === "levelup") {
      if (++levelupAttempts === 1) return "你猜会输出什么？为什么？";
      assert.match(formatFeedback, /只能提出一个问题/);
      emit("在这个新情境中，");
      await repairGate;
      emit("你能预测代码输出什么吗？");
      return "在这个新情境中，你能预测代码输出什么吗？";
    }
    const text = {
      opening: `你能用自己的话解释「${point.title}」中的概念吗？`,
      hint: "先分析变量是在何时读取的。你能指出读变量的是哪条语句吗？",
      explain: "闭包在调用时可以读取词法环境中的变量绑定。试着在外部改变变量再观察。",
      conclude: "你的解释补上了这个知识点的关键依据。",
    }[action];
    emit(text);
    return text;
  },
  async narrative({ turns }) {
    if (++countNarratives === 1) throw Error("test narrative interrupted");
    if (turns.length === 1) {
      const { pointId, id } = turns[0];
      const evidenceIds = [id];
      return {
        claims: [{ pointId, title: "概念解释", description: "记录了对概念的解释。", evidenceIds }],
        suggestions: [{ pointId, action: "回顾示例并尝试改写。", evidenceIds }],
      };
    }
    return {
      claims: [
        { pointId: "intro", title: "辨别变量绑定", description: "先把闭包理解成值快照，随后通过反例解释了变量更新后的读值。", evidenceIds: turns.slice(0, 2).map((turn) => turn.id) },
        { pointId: "practice", title: "新场景作答", description: "能解释概念，选择跳过了应用层追问。", evidenceIds: turns.filter((turn) => turn.pointId === "practice").map((turn) => turn.id) },
      ],
      suggestions: [{ pointId: "practice", action: "先预测外部变量改写前后的两次输出，再实际运行并解释差异。", evidenceIds: [turns[2].id] }],
    };
  },
});
const app = createApp({ dbPath: ":memory:", ai, worker: { pollMs: 15 }, assessmentWorker: { pollMs: 15 } });
const server = await new Promise((resolve) => {
  const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
});
const origin = "http://127.0.0.1:" + server.address().port;
let browser;
try {
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();
  const browserErrors = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.setDefaultTimeout(10000);
  const button = (name) => page.getByRole("button", { name, exact: typeof name === "string" });
  const heading = (name) => page.getByRole("heading", { name, exact: true });
  const text = (value) => page.getByText(value, { exact: true });
  async function request(path, body) {
    const response = body ? await page.request.post(origin + "/api" + path, { data: body }) : await page.request.get(origin + "/api" + path);
    const json = await response.json();
    assert.ok(response.ok(), JSON.stringify(json));
    return json;
  }
  await request("/auth/register", { username: "stage-ten-browser", password: "test-password", teamCode: "mock-course-team" });
  const topic = await request("/topics", { title: "JavaScript 闭包", audience: "学过 JavaScript 基础", clientRequestId: "topic" });
  for (let tries = 0; tries < 100; tries++) {
    if ((await request("/jobs/" + topic.jobId)).job.status === "completed") break;
    assert.ok(tries < 99, "fixture course never completed");
    await wait(20);
  }
  await page.goto(origin + "/#/topics/" + topic.topicId);
  await button("开始测评").click();
  await heading("测评说明").waitFor();
  await text("目标 迁移").waitFor();

  await button("开始测评").click();
  await heading("掌握图谱").waitFor();
  const sessionUrl = page.url();
  if (process.env.BASELINE_DIST) {
    const { readFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const root = process.env.BASELINE_DIST;
    const html = await readFile(join(root, "index.html"), "utf8");
    const baseline = html.match(/src="(\/assets\/index-[\w-]+\.js)"/)[1];
    const bundle = origin + "/assets/*.js";

    await wait(1500);
    for (const phase of ["before", "after"]) {
      await page.route(bundle, route => route.fulfill({
        path: phase === "before" ? join(root, baseline) : join("dist", new URL(route.request().url()).pathname),
        contentType: "application/javascript",
      }));
      const rows = [];
      const record = async res => {
        if (!/\/api\/assessments\/[^/]+(\/revision)?$/.test(res.url())) return;
        const bytes = (await res.body()).length;
        rows.push([res.url().endsWith("/revision") ? "revision" : "full", bytes, res.request().timing().responseEnd, res.status()]);
      };
      page.on("response", record);
      const start = performance.now();
      await page.reload();
      await heading("掌握图谱").waitFor();
      await wait(60000 - (performance.now() - start));
      page.off("response", record);
      await page.unroute(bundle);
      assert.ok(rows.length && rows.every(row => row[3] === 200));
      console.log(phase, JSON.stringify(rows));
      assert.equal(page.url(), sessionUrl);
    }
  }
  const peer = await page.context().newPage();
  peer.setDefaultTimeout(10000);
  await peer.route("**/events", route => route.abort());
  await peer.goto(sessionUrl);
  await peer.getByText("连接中断，正在同步已保存的会话…").waitFor();
  const input = page.getByRole("textbox", { name: "你的回答", exact: true });
  await page.getByRole("checkbox", { name: "显示评估过程" }).check();
  await input.fill("闭包保留创建时的值快照。");
  const gap = await input.evaluate((element) => element.getBoundingClientRect().top - element.labels[0].firstElementChild.getBoundingClientRect().bottom);
  assert.ok(gap >= 11, "answer label and focus outline need breathing room");
  await input.press("Enter");
  await input.press("Space");
  assert.equal(await input.inputValue(), "闭包保留创建时的值快照。\n ");
  await page.route("**/api/assessments/*/answers", async (route) => {
    const accepted = await route.fetch();
    assert.equal(accepted.status(), 202);
    await route.fulfill({ status: 202, contentType: "application/json", body: '{"assessment":' });
  }, { times: 1 });
  await input.press("Control+Enter");
  await text("如果外部变量后来改变，").waitFor();
  assert.equal(await input.inputValue(), "");
  await text("部分正确 · 理解 · 反例引导").waitFor();
  assert.equal(await input.isDisabled(), true);

  // A second tab without SSE must catch up via revision + full GET.
  await peer.getByText("闭包保留创建时的值快照。", { exact: true }).waitFor();
  await peer.unroute("**/events");
  await peer.getByText("如果外部变量后来改变，", { exact: true }).waitFor();
  await peer.close();
  app.locals.closeAssessmentStreams();
  await text("连接中断，正在同步已保存的会话…").waitFor();
  await text("如果外部变量后来改变，").waitFor();
  assert.equal(await text("如果外部变量后来改变，").count(), 1);
  releaseCounter();
  await text("如果外部变量后来改变，再调用闭包时会读取什么？").waitFor();
  await page.goto(origin + "/#/learn/" + topic.topicId);
  await button("开始测评").click();
  await page.waitForURL(origin + "/#/topics/" + topic.topicId + "/assessment", { timeout: 3000 });
  await heading("测评说明").waitFor();
  await button("继续测评").click();
  assert.equal(page.url(), sessionUrl);
  await input.fill("它读取更新后的变量绑定。");
  await button("提交回答").click();
  await text("你能用自己的话解释「练习」中的概念吗？").waitFor();
  await input.fill("解释变量的绑定和调用时的求值过程。");
  await button("提交回答").click();
  for (let i = 0; i < 100 && levelupAttempts < 2; i++) await wait(25);
  assert.equal(levelupAttempts, 2);
  await text("导师正在回复…").waitFor();
  await wait(250);
  assert.equal(await page.getByText(/模型输出格式无效/).count(), 0);
  assert.equal(await text("在这个新情境中，").count(), 0);
  assert.equal(await input.isDisabled(), true);
  releaseRepair();
  await text("在这个新情境中，你能预测代码输出什么吗？").waitFor();
  await page.getByRole("checkbox", { name: "显示评估过程" }).check();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  await page.setViewportSize({ width: 1440, height: 960 });

  await button("我不知道").click();
  await text("先分析变量是在何时读取的。你能指出读变量的是哪条语句吗？").waitFor();
  await button("我不知道").click();
  await text("你能用自己的话解释「迁移练习」中的概念吗？").waitFor();
  assert.equal(countEvaluations, 3);
  await button("提前结束").click();
  await button("结束并生成报告").click();
  await heading("认知画像生成中断").waitFor();
  await text("80 分").waitFor();
  await text("已测 2/3 个知识点").waitFor();

  await page.waitForResponse(res => res.url().endsWith("/report") && res.ok(), { timeout: 5000 });
  await button("重试生成画像与建议").click();
  await heading("认知画像").waitFor();
  await heading("辨别变量绑定").waitFor();
  await text("本次追问中取得纠正证据。").waitFor();
  await text("80 分").waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  await page.setViewportSize({ width: 1440, height: 960 });
  await button("查看第 1 轮原话").first().click();
  await text("部分正确 · 理解 · 反例引导").waitFor();
  assert.equal(await page.locator('[data-ui~="evidence-selected"]').count(), 2);

  await button("查看报告").click();
  await button("前往 练习 复习").click();
  await heading("练习").waitFor();
  await button("测评历史").click();
  await button("查看报告").first().click();
  await button("重新测评").click();
  await heading("准备重新测评").waitFor();
  await button("开始新测评").click();
  await heading("掌握图谱").waitFor();
  assert.notEqual(page.url(), sessionUrl);
  assert.equal((await request("/assessments")).assessments.length, 2);
  const originalId = sessionUrl.split("/").at(-1);
  await page.goto(origin + "/#/reports/" + originalId);
  await heading("认知画像").waitFor();
  const repeat = button("只复测这个知识点");
  assert.equal(await repeat.count(), 2);
  await repeat.first().click();
  await text("你能用自己的话解释「基础」中的概念吗？").waitFor();
  await input.fill("复测时读取变量最新的值。");
  await button("提交回答").click();
  await heading("两次作答对比").waitFor();
  await text("已测 1/1 个知识点").waitFor();
  const grid = page.locator('[data-ui~="retest-grid"]');
  for (const quote of ["它读取更新后的变量绑定。", "复测时读取变量最新的值。", "提示 1 次", "提示 0 次"])
    assert.ok((await grid.innerText()).includes(quote), quote);
  const columns = () => grid.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(" ").length);
  assert.equal(await columns(), 2);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await columns(), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.setViewportSize({ width: 1440, height: 960 });
  await grid.getByRole("button", { name: "查看第 1 轮原话" }).first().click();
  await page.waitForURL(url => url.href.startsWith(sessionUrl + "?evidence="));
  await button("查看报告").click();
  await heading("辨别变量绑定").waitFor();
  const { report } = await request("/assessments/" + originalId + "/report");
  const { assessment: second } = await request("/assessments", {
    clientRequestId: "practice-only", courseVersionId: report.courseVersionId,
    retest: { assessmentId: originalId, reportId: report.id, pointId: "practice" },
  });
  assert.deepEqual(second.mastery.map(point => point.pointId), ["practice"]);
  await page.goto(origin + "/#/assessments/" + second.id);
  await text("你能用自己的话解释「练习」中的概念吗？").waitFor();
  await button("提前结束").click();
  await button("结束并生成报告").click();
  await text("已测 0/1 个知识点").waitFor();
  await text("没有作答，未计分").waitFor();
  assert.equal(await repeat.count(), 0);
  assert.ok((await grid.innerText()).includes("解释变量的绑定和调用时的求值过程。"));
  await page.goto(origin + "/#/reports/" + originalId);
  await heading("辨别变量绑定").waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  const both = button("开始队列复测（2 点）");
  await both.waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await button("使用过提示").click();
  await button("答错或不知道").click();
  await button("开始队列复测（1 点）").waitFor();
  await text("1. 基础").waitFor();
  await button("出现误区").click();
  await button("遗漏要点").click();
  await text("请至少选择一个条件").waitFor();
  await button("使用过提示").click();
  await both.click();
  await text("你能用自己的话解释「基础」中的概念吗？").waitFor();
  await input.fill("队列复测第一点。");
  await button("提交回答").click();
  await text("你能用自己的话解释「练习」中的概念吗？").waitFor();
  await button("我不知道").click();
  await text("先分析变量是在何时读取的。你能指出读变量的是哪条语句吗？").waitFor();
  await button("我不知道").click();
  await heading("两次作答对比").waitFor();
  await text("已测 2/2 个知识点").waitFor();
  assert.equal(await grid.count(), 2);
  const [intro, practice] = await grid.allInnerTexts();
  assert.match(intro, /队列复测第一点/);
  assert.match(intro, /它读取更新后的变量绑定/);
  assert.match(practice, /解释变量的绑定和调用时的求值过程/);
  assert.doesNotMatch(practice, /队列复测第一点/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual((await request("/assessments/" + originalId + "/report")).report, report);
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto(origin + "/#/reports/" + originalId);
  await heading("辨别变量绑定").waitFor();
  const removed = await page.request.delete(origin + "/api/assessments/" + originalId);
  assert.equal(removed.status(), 200);
  await text("找不到对应测评。").first().waitFor();
  assert.equal(await heading("认知画像").count(), 0);
  assert.equal((await page.request.get(origin + "/api/assessments/" + originalId + "/revision")).status(), 404);
  for (const [route, endpoint] of [
    ["topics", "/api/topics"],
    ["history", "/api/assessments"],
    ["jobs/" + topic.jobId, "/api/jobs/" + topic.jobId],
  ]) {
    const matches = res => new URL(res.url()).pathname === endpoint && res.ok();
    const initial = page.waitForResponse(matches);
    await page.goto(origin + "/#/" + route);
    await initial;
    await page.waitForResponse(matches, { timeout: 5000 });
  }
  assert.deepEqual(browserErrors, []);
  console.log("Stage 10 Edge acceptance passed with deterministic model responses and real HTTP/SSE, including narrative retry and single-point and queue retest comparisons.");
} finally {
  releaseCounter();
  releaseRepair();
  await browser?.close();
  app.locals.closeAssessmentStreams();
  await new Promise((resolve) => server.close(resolve));
  await app.locals.close();
}
