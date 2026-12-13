import { chromium, expect } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { createApp } from "../server/app.js";
import { makeAssessmentAI } from "../tests/assessment-fixtures.js";
const dir = await mkdtemp(join(tmpdir(), "ai-learn-session-"));
const app = createApp({
  dbPath: join(dir, "session.db"),
  ai: makeAssessmentAI(),
});
const server = app.listen(4183, "127.0.0.1");
const browser = await chromium.launch({ channel: "msedge", headless: true });
const context = await browser.newContext();
const first = await context.newPage(),
  second = await context.newPage();
async function register(page, name) {
  await page.getByRole("button", { name: "创建账号", exact: true }).click();
  await page.getByRole("textbox", { name: "用户名", exact: true }).fill(name);
  await page.getByLabel("密码", { exact: true }).fill("test-password-2026");
  await page
    .getByRole("textbox", { name: "团队口令", exact: true })
    .fill("session-team-test-2026");
  await page.getByRole("button", { name: "注册并进入", exact: true }).click();
  await page.getByText(name, { exact: true }).waitFor();
}
try {
  await first.goto("http://127.0.0.1:4183");
  await register(first, "alice-session");
  const { user } = await (
    await context.request.get("http://127.0.0.1:4183/api/me")
  ).json();
  await first.evaluate(
    (id) =>
      sessionStorage.setItem(
        `ai-learn:draft:${id}:old-session`,
        "private draft",
      ),
    user.id,
  );
  await first.route('**/api/me', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '测试：会话服务暂时不可用。' }) }));
  await first.evaluate(() => window.dispatchEvent(new Event('focus')));
  await first.getByText('测试：会话服务暂时不可用。', { exact: true }).waitFor();
  assert.equal(await first.evaluate(id => sessionStorage.getItem(`ai-learn:draft:${id}:old-session`), user.id), 'private draft');
  await first.getByText('alice-session', { exact: true }).waitFor();
  await first.unroute('**/api/me');
  await second.goto("http://127.0.0.1:4183");
  await second.getByText("alice-session", { exact: true }).waitFor();
  await second.getByRole("button", { name: "退出", exact: true }).click();
  await expect(
    first.getByRole("heading", { name: "进入学习工坊", exact: true }),
  ).toBeVisible({ timeout: 4000 });
  assert.equal(
    await first.evaluate(
      (id) => sessionStorage.getItem(`ai-learn:draft:${id}:old-session`),
      user.id,
    ),
    null,
  );
  await register(second, "bob-session");
  await expect(first.getByText("bob-session", { exact: true })).toBeVisible({
    timeout: 4000,
  });
  await first.getByRole("button", { name: "测评历史", exact: true }).click();
  await first.getByText("还没有测评记录", { exact: true }).waitFor();
  const stale = await context.request.post("http://127.0.0.1:4183/api/topics", {
    headers: { "X-AI-Learn-Principal": user.id },
    data: {
      title: "stale write",
      audience: "learner",
      clientRequestId: "stale-request",
    },
  });
  assert.equal(stale.status(), 409);
  console.log(
    "Two-tab logout/login identity, outgoing draft cleanup, and stale write rejection passed.",
  );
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
