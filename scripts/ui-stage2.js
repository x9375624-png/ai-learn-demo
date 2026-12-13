import { chromium } from "@playwright/test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { createApp } from "../server/app.js";
import { makeAssessmentAI } from "../tests/assessment-fixtures.js";
import { assertButtonContrast } from './browser-utils.js';

const dir = await mkdtemp(join(tmpdir(), "ai-learn-assessment-ui-"));
const output = new URL("../docs/screenshots/", import.meta.url);
await mkdir(output, { recursive: true });
const app = createApp({
  dbPath: join(dir, "ui.sqlite"),
  ai: makeAssessmentAI(),
  legacyAssessments: true,
  worker: { pollMs: 20 },
  assessmentWorker: { pollMs: 20 },
});
const server = app.listen(4182, "127.0.0.1");
const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const shot = (name) =>
  page.screenshot({
    path: fileURLToPath(new URL(name, output)),
    fullPage: true,
  });
try {
  await page.goto("http://127.0.0.1:4182");
  await page.getByRole("button", { name: "创建账号", exact: true }).click();
  await page
    .getByRole("textbox", { name: "用户名", exact: true })
    .fill("assessment-ui");
  await page.getByLabel("密码", { exact: true }).fill("test-password-2026");
  await page
    .getByRole("textbox", { name: "团队口令", exact: true })
    .fill("assessment-ui-team-2026");
  await page.getByRole("button", { name: "注册并进入", exact: true }).click();
  await page.getByRole("button", { name: "创建第一个主题", exact: true }).click();
  await page
    .getByRole("textbox", { name: "学习主题", exact: true })
    .fill("JavaScript 闭包");
  await page
    .getByRole("textbox", { name: "学习对象", exact: true })
    .fill("本科生");
  await page.getByRole("button", { name: "开始生成", exact: true }).click();
  await page.getByRole("button", { name: "查看学习主题", exact: true }).click();
  await page.getByRole("button", { name: "开始测评", exact: true }).click();
  await page.getByRole("heading", { name: "测评说明" }).waitFor();
  await page.getByRole("button", { name: "开始测评", exact: true }).click();
  await page
    .getByRole("button", { name: "需要提示", exact: true })
    .waitFor({ state: "visible" });
  await page.getByRole("button", { name: "需要提示", exact: true }).click();
  await page.getByText("已使用 1 级提示", { exact: true }).waitFor();
  await page
    .getByRole("textbox", { name: "你的回答", exact: true })
    .fill("独立回答：我用自己的话解释这个知识点，并给出使用示例。");
  await page.getByRole("button", { name: "提交回答", exact: true }).click();
  await page.getByText("辅助后完成", { exact: true }).first().waitFor();
  await shot("06-assessment.png");
  await page.setViewportSize({ width: 390, height: 844 }); await shot('10-assessment-mobile.png');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.reload();
  await page.getByRole("button", { name: "提前结束", exact: true }).click();
  await page
    .getByRole("button", { name: "结束并生成报告", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "本次学习报告", exact: true })
    .waitFor();
  await page
    .getByRole("button", { name: /^查看回答第 / })
    .first()
    .waitFor();
  await shot("07-report.png");
  await page.setViewportSize({ width: 390, height: 844 }); await shot('11-report-mobile.png');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.route("**/api/assessments/*/report", (route) =>
    route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ error: "测试：记录已不可访问。" }),
    }),
  );
  await page.getByText("测试：记录已不可访问。", { exact: true }).waitFor();
  await page
    .getByText("从这次回答中看到什么", { exact: true })
    .waitFor({ state: "hidden", timeout: 4000 });
  await page.unroute("**/api/assessments/*/report");
  await page.getByText("从这次回答中看到什么", { exact: true }).waitFor();
  await page.getByText("未测", { exact: true }).first().waitFor();
  await page
    .getByRole("button", { name: /^查看回答第 / })
    .first()
    .click();
  await page
    .getByText("独立回答：我用自己的话解释这个知识点，并给出使用示例。", {
      exact: true,
    })
    .waitFor();
  await page.getByRole("button", { name: "查看报告", exact: true }).click();
  await page
    .getByRole("button", { name: "复习这个知识点", exact: true })
    .first()
    .click();
  await page.getByRole("heading", { name: "概念解释", exact: true }).waitFor();
  await page.getByRole("button", { name: "测评历史", exact: true }).click();
  await page
    .getByRole("button", { name: "查看报告", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "重新测评", exact: true }).click();
  await page.getByRole("button", { name: "我不知道", exact: true }).waitFor();
  await page.getByRole("button", { name: "我不知道", exact: true }).click();
  await page.getByText("我不知道", { exact: true }).first().waitFor();
  await page.getByRole("button", { name: "测评历史", exact: true }).click();
  assert.equal(
    await page.getByText("JavaScript 闭包", { exact: true }).count(),
    2,
  );
  await shot("08-history.png");
  await page.setViewportSize({ width: 390, height: 844 });
  await assertButtonContrast(page.getByRole('button', { name: '测评历史', exact: true }));
  await shot("09-history-mobile.png");
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  assert.deepEqual(errors, []);
  console.log(
    "Stage 2 browser acceptance passed; test-double AI explicitly injected.",
  );
} catch (e) {
  await shot("stage2-failure.png");
  console.error((await page.locator("body").innerText()).slice(-4000));
  throw e;
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
  await app.locals.close();
  await rm(dir, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}
