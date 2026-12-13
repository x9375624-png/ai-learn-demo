import test from "node:test";
import assert from "node:assert/strict";
import { loadModelEnv } from "../server/config.js";

test("external provider settings can be read without inheriting old database or port settings", () => {
  const env = loadModelEnv(
    { AI_LEARN_ENV_FILE: "external.env" },
    () =>
      "DEEPSEEK_API_KEY=test-secret\nDEEPSEEK_BASE_URL=https://api.deepseek.com\nDEEPSEEK_MODEL=existing-model\nPORT=3001\nAI_LEARN_DB_PATH=old.db",
  );
  assert.equal(env.AI_LEARN_API_KEY, "test-secret");
  assert.equal(env.AI_LEARN_MODEL, "existing-model");
  assert.equal(env.AI_LEARN_BASE_URL, "https://api.deepseek.com");
  assert.equal(env.PORT, undefined);
  assert.equal(env.AI_LEARN_DB_PATH, undefined);
});
test("current process settings override external settings and missing file errors never echo secrets", () => {
  const env = loadModelEnv(
    {
      AI_LEARN_API_KEY: "current",
      AI_LEARN_MODEL: "chosen",
      AI_LEARN_ENV_FILE: "external.env",
    },
    () => "OPENAI_API_KEY=previous\nOPENAI_MODEL=other",
  );
  assert.equal(env.AI_LEARN_API_KEY, "current");
  assert.equal(env.AI_LEARN_MODEL, "chosen");
  assert.throws(
    () =>
      loadModelEnv({ AI_LEARN_ENV_FILE: "external.env" }, () => {
        throw new Error("sensitive path or secret");
      }),
    /^Error: 无法读取指定的外部模型配置文件。$/,
  );
});
