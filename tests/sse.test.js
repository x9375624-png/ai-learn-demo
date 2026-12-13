import assert from "node:assert/strict";
import { test } from "node:test";
import { readSSE } from "../shared/sse.js";
import { createModelAdapter } from "../server/ai.js";

const encoder = new TextEncoder();
function stream(chunks) {
  return new ReadableStream({ start(controller) {
    for (const chunk of chunks) controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
    controller.close();
  } });
}

test("SSE frames survive arbitrary blocks including a split UTF-8 character and CRLF boundary", async () => {
  const bytes = encoder.encode('event: start\r\ndata: 你\r\n\r\n: ping\n\ndata: next\n\n');
  const events = [];
  for await (const event of readSSE(stream(Array.from(bytes, (byte) => Uint8Array.of(byte))))) events.push(event);
  assert.deepEqual(events, [{ type: "start", data: "你" }, { type: "message", data: "next" }]);
});

test("tutor adapter streams only visible content and requires a complete model reply", async () => {
  const frame = (choice) => "data: " + JSON.stringify({ choices: [choice] }) + "\n\n";
  let completed = true;
  const adapter = createModelAdapter({
    env: { AI_LEARN_API_KEY: "test", AI_LEARN_MODEL: "test-model" },
    async request(_url, options) {
      const body = JSON.parse(options.body);
      assert.equal(body.stream, true);
      assert.equal(body.response_format, undefined);
      return new Response(stream([
        frame({ delta: { reasoning_content: "private", content: "请解释" } }),
        frame({ delta: { content: "这段代码？" } }),
        ...(completed ? [frame({ finish_reason: "stop" }), "data: [DONE]\n\n"] : []),
      ]), { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  const chunks = [];
  assert.equal(await adapter.tutorReply({ action: "opening" }, (chunk) => chunks.push(chunk)), "请解释这段代码？");
  assert.deepEqual(chunks, ["请解释", "这段代码？"]);
  completed = false;
  await assert.rejects(adapter.tutorReply({ action: "opening" }, () => {}), /中断/);
});
