import assert from "node:assert/strict";
import { test } from "node:test";
import { modelTutorQuestion } from "../server/assessment/validation.js";
import { updateTutorDraft } from "../src/features/assessment/tutorDraft.js";

test("tutor validation permits question-mark operators in code but only one student-facing question", () => {
  const question = '请先看代码。\n```js\nconst value = obj?.score ? 1 : 0;\n```\n你预计 value 是多少？';
  assert.equal(modelTutorQuestion(question), question);
  const task = "请说明点击后按钮数字改变的原因。";
  assert.equal(modelTutorQuestion(task), task);
  const withInstruction = "按钮最终显示哪个值？请结合上面的代码说明原因。";
  assert.equal(modelTutorQuestion(withInstruction), withInstruction);
  assert.throws(() => modelTutorQuestion("阅读下面的代码。"), /作答任务/);
  assert.throws(() => modelTutorQuestion("你预期什么？为什么？"), /只能/);
});

test("one tutor message accumulates ordered chunks and rejects duplicates, other sessions and gaps", () => {
  const start = { id: "job", attempt: 1, sessionId: "session" };
  let draft = updateTutorDraft(null, "start", start);
  draft = updateTutorDraft(draft, "delta", { ...start, seq: 1, text: "你好" });
  assert.equal(updateTutorDraft(draft, "delta", { ...start, seq: 1, text: "你好" }).text, "你好");
  assert.equal(updateTutorDraft(draft, "delta", { ...start, sessionId: "old", seq: 2, text: "坏" }).text, "你好");
  assert.throws(() => updateTutorDraft(draft, "delta", { ...start, seq: 3, text: "missing" }), /顺序/);
  draft = updateTutorDraft(draft, "delta", { ...start, seq: 2, text: "，请继续" });
  assert.equal(draft.text, "你好，请继续");
  assert.equal(updateTutorDraft(draft, "start", { ...start, attempt: 2 }).text, "");
});
