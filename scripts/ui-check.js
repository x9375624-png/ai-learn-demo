// Browser acceptance runs against a real HTTP server and SQLite, only the AI boundary is substituted.
import { chromium } from "@playwright/test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { createApp } from "../server/app.js";
import { createTestAI } from "../tests/fixtures.js";
import { assertButtonContrast } from './browser-utils.js';

const dir = await mkdtemp(join(tmpdir(), "ai-learn-ui-"));
const output = new URL("../docs/screenshots/", import.meta.url);
await mkdir(output, { recursive: true });
const ai = createTestAI({
  beforePoint: () => new Promise((r) => setTimeout(r, 400)),
});
const originalPoint = ai.point;
ai.point = (input) => {
  if (input.topic.title === "失败课程") throw new Error("injected failure");
  return originalPoint(input);
};
const runtime = createApp({
  dbPath: join(dir, "test.sqlite"),
  ai,
  worker: { pollMs: 30 },
});
const app = runtime.app || runtime;
const server = app.listen(4180, "127.0.0.1");
const browser = await chromium.launch({ headless: true, channel: "msedge" });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
try {
  await page.goto("http://127.0.0.1:4180");
  await page.getByRole("button", { name: "创建账号", exact: true }).click();
  await page
    .getByRole("textbox", { name: "用户名", exact: true })
    .fill("ui-learner");
  await page.getByLabel("密码", { exact: true }).fill("ui-password-2026");
  await page
    .getByRole("textbox", { name: "团队口令", exact: true })
    .fill("ui-test-team-2026");
  await page.getByRole("button", { name: "注册并进入", exact: true }).click();
  await page.getByText("还没有学习主题", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "新增主题", exact: true }).count(), 0);
  await page.screenshot({
    path: fileURLToPath(new URL("01-empty.png", output)),
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "创建第一个主题", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "开始生成", exact: true }).click();
  await page.getByText("请填写学习主题和学习对象。", { exact: true }).waitFor();
  await page
    .getByRole("textbox", { name: "学习主题", exact: true })
    .fill("JavaScript 闭包");
  await page
    .getByRole("textbox", { name: "学习对象", exact: true })
    .fill("计算机专业本科生");
  await page.getByRole("button", { name: "开始生成", exact: true }).click();
  await page.getByRole("heading", { name: "学习内容生成中" }).waitFor();
  await page.screenshot({
    path: fileURLToPath(new URL("02-generation.png", output)),
    fullPage: true,
  });
  await page.getByRole("button", { name: "返回主题列表", exact: true }).click();
  await page.getByText("2 个知识点", { exact: true }).waitFor();
  await page.screenshot({ path: fileURLToPath(new URL("13-topic-list.png", output)), fullPage: true });
  await page
    .getByRole("button", { name: /JavaScript 闭包/ })
    .first()
    .click();
  if (page.url().includes("/jobs/"))
    await page
      .getByRole("button", { name: "查看学习主题", exact: true })
      .click({ timeout: 30000 });
  await page
    .getByRole("button", { name: "开始学习", exact: true })
    .waitFor({ timeout: 30000 });
  await page.screenshot({
    path: fileURLToPath(new URL("03-detail.png", output)),
    fullPage: true,
  });
  await page.getByRole("button", { name: "开始学习", exact: true }).click();
  await page.getByRole("heading", { name: "概念解释", exact: true }).waitFor();
  await page.screenshot({
    path: fileURLToPath(new URL("04-learning.png", output)),
    fullPage: true,
  });
  const nav = page.getByRole("button", { name: /^知识点 2 / });
  await nav.click();
  const url = page.url();
  await page.reload();
  await page.getByRole("heading", { name: "概念解释", exact: true }).waitFor();
  assert.equal(page.url(), url);
  await page.setViewportSize({ width: 390, height: 844 });
  await assertButtonContrast(page.getByRole('button', { name: /^知识点 2 / }));
  await page.screenshot({
    path: fileURLToPath(new URL("05-mobile.png", output)),
    fullPage: true,
  });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole("button", { name: "返回主题详情", exact: true }).click();
  await page.getByRole("button", { name: "继续学习", exact: true }).click();
  await page.getByRole("button", { name: /^知识点 2 / }).waitFor();
  await page.getByRole("button", { name: "返回主题详情", exact: true }).click();
  await page.getByRole("button", { name: "删除主题", exact: true }).click();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: "删除主题", exact: true }).click();
  await page.getByRole("button", { name: "确认删除", exact: true }).click();
  await page.getByText("还没有学习主题", { exact: true }).waitFor();
  await page.getByRole("button", { name: "创建第一个主题", exact: true }).click();
  await page
    .getByRole("textbox", { name: "学习主题", exact: true })
    .fill("失败课程");
  await page
    .getByRole("textbox", { name: "学习对象", exact: true })
    .fill("初学者");
  await page.getByRole("button", { name: "开始生成", exact: true }).click();
  await page
    .getByRole("button", { name: "从检查点继续", exact: true })
    .waitFor();
  await page
    .getByRole("button", { name: "主题信息与管理", exact: true })
    .click();
  await page.getByRole("button", { name: "删除主题", exact: true }).click();
  await page.getByRole("button", { name: "确认删除", exact: true }).click();
  await page.getByText("还没有学习主题", { exact: true }).waitFor();
  await page
    .getByRole("textbox", { name: "搜索主题或学习对象", exact: true })
    .fill("不存在的内容");
  await page.getByText("没有相关主题", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "新增主题", exact: true }).count(), 1);
  assert.equal(await page.getByRole("button", { name: "创建第一个主题", exact: true }).count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: fileURLToPath(new URL("14-search-empty-mobile.png", output)), fullPage: true });
  await page.getByRole("button", { name: "清空搜索", exact: true }).click();
  await page.getByText("还没有学习主题", { exact: true }).waitFor();
  assert.equal(await page.getByRole("textbox", { name: "搜索主题或学习对象", exact: true }).inputValue(), "");
  assert.equal(await page.getByRole("button", { name: "新增主题", exact: true }).count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    "Stage 1 browser acceptance passed; real screenshots saved. AI is an injected test double.",
  );
} catch (e) {
  await page.screenshot({
    path: fileURLToPath(new URL("failure.png", output)),
    fullPage: true,
  });
  console.error((await page.locator("body").innerText()).slice(-3000));
  throw e;
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  await app.locals.close();
  await rm(dir, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 150,
  });
}
