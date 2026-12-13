import test from 'node:test';
import assert from 'node:assert/strict';
import { createModelAdapter } from '../server/ai.js';

test('DeepSeek non-thinking configuration sends the explicit provider toggle', async () => {
  let sent;
  const ai = createModelAdapter({ env: { AI_LEARN_BASE_URL: 'https://api.deepseek.com', AI_LEARN_MODEL: 'deepseek-flash', AI_LEARN_API_KEY: 'test-value', AI_LEARN_THINKING: 'disabled' }, request: async (_url, options) => {
    sent = JSON.parse(options.body);
    return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{"question":"什么是状态？"}' } }] }));
  } });
  await ai.question({});
  assert.deepEqual(sent.thinking, { type: 'disabled' });
  assert.equal(Object.hasOwn(sent, 'reasoning_effort'), false);
  assert.equal(sent.response_format.type, 'json_object');
});
