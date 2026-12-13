import test from "node:test";
import assert from "node:assert/strict";
import { createModelAdapter } from "../server/ai.js";
import { outputSchema } from "../server/output-schema.js";
import { modelQuestion } from "../server/assessment/validation.js";

test("question schema allows line breaks while retaining one question", () => {
  const pattern = new RegExp(
    outputSchema("question", {}).properties.question.pattern,
  );
  assert.equal(pattern.test("React render 时为什么更新 state？"), true);
  assert.equal(pattern.test("阅读以下代码：\nconst count = 1;\ncount 的值是多少？"), true);
  assert.equal(pattern.test("第一个问题？第二个问题？"), false);
  const followUp = new RegExp(outputSchema("evaluate", {}).properties.nextQuestion.pattern);
  assert.equal(followUp.test("考虑变量作用域：\r\n这个变量可以在哪里访问？"), true);
});

test("question validation preserves multiline code and still rejects multiple questions", () => {
  const question = "阅读以下代码：\nconst count = 1;\ncount 的值是多少？";
  assert.equal(modelQuestion(question), question);
  assert.throws(() => modelQuestion("第一个问题？\n第二个问题？"), /一个问题/);
});

test("a configured local thinking control reaches Ollama without exposing reasoning text", async () => {
  const ai = createModelAdapter({
    env: {
      AI_LEARN_BASE_URL: "http://127.0.0.1:11434/v1",
      AI_LEARN_MODEL: "qwen3:4b",
      AI_LEARN_API_KEY: "ollama",
      AI_LEARN_REASONING_EFFORT: "none",
      AI_LEARN_TEMPERATURE: "0",
    },
    request: async (url, options) => {
      assert.equal(url, "http://127.0.0.1:11434/v1/chat/completions");
      const body = JSON.parse(options.body);
      assert.equal(body.reasoning_effort, "none");
      assert.equal(body.temperature, 0);
      assert.equal(body.response_format.type, "json_object");
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: '{"question":"这里如何更新状态？"}',
                reasoning_content: "not returned to application",
              },
            },
          ],
        }),
      );
    },
  });
  assert.deepEqual(await ai.question({}), { question: "这里如何更新状态？" });
});

test("providers without explicit thinking control keep their existing request envelope", async () => {
  const ai = createModelAdapter({
    env: { AI_LEARN_MODEL: "remote-model", AI_LEARN_API_KEY: "test-value" },
    request: async (_url, options) => {
      assert.equal(
        Object.hasOwn(JSON.parse(options.body), "reasoning_effort"),
        false,
      );
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: { content: '{"question":"什么是状态？"}' },
            },
          ],
        }),
      );
    },
  });
  assert.deepEqual(await ai.question({}), { question: "什么是状态？" });
});

test("structured point generation requires the requested point ID on the model boundary", async () => {
  const ai = createModelAdapter({
    env: {
      AI_LEARN_MODEL: "qwen3:4b",
      AI_LEARN_API_KEY: "ollama",
      AI_LEARN_JSON_SCHEMA: "1",
    },
    request: async (_url, options) => {
      const format = JSON.parse(options.body).response_format;
      assert.equal(format.type, "json_schema");
      assert.equal(
        format.json_schema.schema.properties.id.const,
        "state-update",
      );
      assert.ok(format.json_schema.schema.required.includes("id"));
      assert.ok(
        format.json_schema.schema.required.includes("assessmentCriteria"),
      );
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: { content: '{"id":"state-update"}' },
            },
          ],
        }),
      );
    },
  });
  assert.equal(
    (
      await ai.point({
        point: { id: "state-update", title: "状态更新", targetLevel: "应用" },
      })
    ).id,
    "state-update",
  );
});

test("structured report evidence is restricted to real learner turns for that point", async () => {
  const ai = createModelAdapter({
    env: {
      AI_LEARN_MODEL: "qwen3:4b",
      AI_LEARN_API_KEY: "ollama",
      AI_LEARN_JSON_SCHEMA: "1",
    },
    request: async (_url, options) => {
      const schema = JSON.parse(options.body).response_format.json_schema
        .schema;
      const point = schema.properties.pointResults.items.oneOf[0];
      assert.equal(point.properties.pointId.const, "p1");
      assert.deepEqual(point.properties.evidenceTurnIds.items.enum, [
        "learner-real-1",
      ]);
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: { content: '{"pointResults":[]}' },
            },
          ],
        }),
      );
    },
  });
  await ai.report({
    course: { points: [{ id: "p1" }] },
    evaluations: [{ pointId: "p1", coverage: "tested" }],
    turns: [
      { id: "teacher-1", pointId: "p1", role: "assistant" },
      { id: "learner-real-1", pointId: "p1", role: "learner" },
      { id: "other-point-1", pointId: "p2", role: "learner" },
    ],
  });
});

test("report requests preserve answers and formal grades without resending long teaching content", async () => {
  const ai = createModelAdapter({
    env: { AI_LEARN_MODEL: "qwen3:4b", AI_LEARN_API_KEY: "ollama" },
    request: async (_url, options) => {
      const content = JSON.parse(options.body).messages[1].content;
      assert.ok(content.length < 5000);
      assert.ok(content.includes("辅助后完成"));
      assert.ok(content.includes("我的真实回答"));
      assert.ok(content.includes("能解释状态更新"));
      assert.ok(content.includes("real-answer-1"));
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: { content: '{"pointResults":[]}' },
            },
          ],
        }),
      );
    },
  });
  await ai.report({
    course: {
      id: "v1",
      overview: "long teaching text".repeat(1000),
      points: [
        {
          id: "p1",
          title: "状态更新",
          explanation: "irrelevant repetition".repeat(1000),
          assessmentCriteria: ["能解释状态更新"],
        },
      ],
    },
    evaluations: [
      {
        pointId: "p1",
        judgment: "assisted",
        coverage: "tested",
        evidenceTurnIds: ["real-answer-1"],
      },
    ],
    turns: [
      {
        id: "real-answer-1",
        pointId: "p1",
        role: "learner",
        content: "我的真实回答",
      },
    ],
    evaluationEvents: [],
  });
});
