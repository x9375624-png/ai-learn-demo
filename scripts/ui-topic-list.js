import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { createApp } from "../server/app.js";
import { makeAssessmentAI } from "../tests/assessment-fixtures.js";

const app = createApp({ dbPath: ":memory:", ai: makeAssessmentAI() });
const server = await new Promise(resolve => {
  const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
});
let browser;
try {
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const origin = "http://127.0.0.1:" + server.address().port;
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  async function post(path, data) {
    const response = await page.request.post(origin + "/api" + path, { data });
    assert.ok(response.ok(), await response.text());
  }
  await post("/auth/register", { username: "topic-list", password: "test-password", teamCode: "synthetic-team" });
  for (let i = 0; i < 21; i++) {
    await post("/topics", { title: "合成课程" + i, audience: "学员", clientRequestId: "topic-" + i });
  }
  await page.goto(origin + "/#/topics");
  const cards = page.getByRole("button", { name: /^打开主题 合成课程/ });
  const next = page.getByRole("button", { name: "下一页", exact: true });
  await next.waitFor();
  assert.equal(await cards.count(), 20);
  await next.click();
  const first = page.getByRole("button", { name: "返回首页", exact: true });
  await first.waitFor();
  assert.equal(await cards.count(), 1);
  await first.click();
  await next.click();
  await first.waitFor();
  await page.getByPlaceholder("搜索主题或学习对象").fill("合成课程20");
  await page.getByText("合成课程20", { exact: true }).waitFor();
  assert.equal(await cards.count(), 1);
  assert.ok(!page.url().includes("cursor="));
  console.log("Topic list Edge acceptance passed");
} finally {
  await browser?.close();
  app.locals.closeAssessmentStreams();
  await new Promise(resolve => server.close(resolve));
  await app.locals.close();
}
