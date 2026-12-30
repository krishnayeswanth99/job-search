import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadJC } from './load.mjs';

const JC = loadJC(['shared/config.js', 'shared/llm.js']);
const L = JC.llm;

test('OpenAI-compatible requests: JSON schema first, then plain JSON, then free text', () => {
  const cfg = { provider: 'openai', baseUrl: 'http://localhost:11434/v1/', model: 'qwen2.5:7b-instruct' };
  const r0 = L.buildRequest(cfg, 'hi', { type: 'object' }, 0);
  assert.equal(r0.url, 'http://localhost:11434/v1/chat/completions');
  const b0 = JSON.parse(r0.init.body);
  assert.equal(b0.model, 'qwen2.5:7b-instruct');
  assert.equal(b0.response_format.type, 'json_schema');
  assert.equal(r0.init.headers.authorization, undefined);
  assert.equal(JSON.parse(L.buildRequest(cfg, 'hi', { type: 'object' }, 1).init.body).response_format.type, 'json_object');
  assert.equal(JSON.parse(L.buildRequest(cfg, 'hi', { type: 'object' }, 2).init.body).response_format, undefined);
  assert.equal(L.buildRequest(Object.assign({ apiKey: 'k' }, cfg), 'hi').init.headers.authorization, 'Bearer k');
  assert.equal(L.readResponse(cfg, { choices: [{ message: { content: '{"a":1}' } }] }), '{"a":1}');
});

test('Claude requests and what is missing', () => {
  const r = L.buildRequest({ provider: 'claude', apiKey: 'sk', model: 'claude-haiku-5-5' }, 'hi', { type: 'object' }, 0);
  assert.equal(r.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(r.init.headers['x-api-key'], 'sk');
  assert.equal(JSON.parse(r.init.body).output_config.format.type, 'json_schema');
  assert.equal(L.readResponse({ provider: 'claude' }, { content: [{ type: 'text', text: 'OK' }] }), 'OK');
  assert.match(L.problem({ provider: 'claude' }), /API key/);
  assert.match(L.problem({ provider: 'openai', baseUrl: 'x' }), /model name/);
  assert.equal(L.problem({ provider: 'nano' }), '');
});

test('completer falls back from JSON-schema mode when a server rejects it', async () => {
  const calls = [];
  const fake = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.response_format && body.response_format.type);
    if (body.response_format && body.response_format.type === 'json_schema') return { ok: false, status: 400, statusText: 'bad', json: async () => ({ error: { message: 'response_format not supported' } }) };
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }) };
  };
  const text = await L.completer({ provider: 'openai', baseUrl: 'http://x/v1', model: 'm' }, fake)('hi', { type: 'object' });
  assert.equal(text, '{"ok":true}');
  assert.deepEqual(calls, ['json_schema', 'json_object']);
});

test('native Ollama sends constrained JSON with a limited context and disabled thinking', async () => {
  const cfg = { provider: 'ollama', model: 'qwen3:1.7b' };
  const schema = { type: 'object', properties: { answer: { type: 'string' } } };
  const request = L.buildRequest(cfg, 'hi', schema);
  const body = JSON.parse(request.init.body);
  assert.equal(request.url, 'http://localhost:11434/api/chat');
  assert.deepEqual(body.format, schema);
  assert.equal(body.stream, false);
  assert.equal(body.think, false);
  assert.equal(body.options.num_ctx, 8192);
  assert.equal(JSON.parse(L.buildRequest(cfg, 'hi', schema, 1).init.body).format, 'json');
  assert.equal(L.readResponse(cfg, { message: { thinking: 'private', content: '{"answer":"yes"}' } }), '{"answer":"yes"}');
  assert.match(L.problem({ provider: 'ollama', model: 'qwen:cloud' }), /local model/);
  assert.throws(() => L.readResponse(cfg, { done_reason: 'length', message: { content: '{' } }), /output limit/);
});

test('Gemma retry uses only an explicitly configured tracked free account', () => {
  const config = { provider: 'gemma', model: L.GEMMA_MODELS[0], apiKey: 'test-only', limits: { rpd: 3 } };
  assert.equal(L.gemmaConfig({ llm: { provider: 'nano' }, gemmaRetry: config }).model, L.GEMMA_MODELS[0]);
  assert.equal(L.gemmaConfig({ llm: { provider: 'gemma', model: L.GEMMA_MODELS[1], apiKey: '' }, gemmaRetry: config }), null, 'clearing current key cannot resurrect an old account');
  assert.equal(L.gemmaConfig({ llm: { provider: 'openai', model: 'paid-model', apiKey: 'x' } }), null);
});

test('Z.ai free provider uses only official model IDs and the fixed chat endpoint', () => {
  const cfg = { provider: 'zai', model: 'glm-4.7-flash', apiKey: 'test-only', baseUrl: 'https://ignored.example' };
  const request = L.buildRequest(cfg, 'answer', { type: 'object' });
  const body = JSON.parse(request.init.body);
  assert.equal(request.url, 'https://api.z.ai/api/paas/v4/chat/completions');
  assert.equal(request.init.headers.authorization, 'Bearer test-only');
  assert.equal(request.init.redirect, 'error');
  assert.equal(body.model, 'glm-4.7-flash');
  assert.equal(body.stream, false);
  assert.equal(body.response_format, undefined);
  assert.match(body.messages[1].content, /JSON object matching this schema/);
  for (const model of ['glm-4.7', 'glm-4.7-flashx', 'glm-5.3-flash']) assert.throws(() => L.buildRequest({ ...cfg, model }, 'answer'), /approved free/);
  assert.equal(L.buildRequest({ ...cfg, model: 'glm-4.5-flash' }, 'answer').url, request.url);
  assert.equal(L.readResponse(cfg, { choices: [{ message: { content: '{"answers":{}}', reasoning_content: 'ignore me' } }] }), '{"answers":{}}');
  assert.throws(() => L.readResponse(cfg, { choices: [{ finish_reason: 'length', message: { content: '{' } }] }), /output limit/);
  assert.equal(L.normalizeConfig({ provider: 'openai', baseUrl: 'https://api.z.ai/api/paas/v4/', model: 'GLM-4.7-Flash', apiKey: 'test-only' }).provider, 'zai');
  assert.equal(L.normalizeConfig({ provider: 'openai', baseUrl: 'https://api.z.ai.attacker.example/api/paas/v4', model: 'glm-4.7-flash' }).provider, 'openai');
  assert.equal(L.zaiConfig({ llm: { provider: 'nano' }, zaiRetry: { ...cfg, autoFallback: true } }).autoFallback, true);
  assert.equal(L.zaiConfig({ llm: { ...cfg, apiKey: '' }, zaiRetry: cfg }), null);
});
