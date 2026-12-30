import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadJC } from './load.mjs';

const JC = loadJC(['shared/llm.js', 'shared/gemma-usage.js']);
const { gemmaUsage: usage, llm } = JC;
const model = 'gemma-4-26b-a4b-it';
const other = 'gemma-4-31b-it';
const config = { provider: 'gemma', model, apiKey: 'test-only' };
const defaultTime = Date.parse('2026-12-29T15:00:00Z');

function fixture(start = defaultTime) {
  let now = start;
  let data = {};
  const storage = {
    async get(key) { return { [key]: structuredClone(data[key]) }; },
    async set(patch) { data = { ...data, ...structuredClone(patch) }; },
  };
  return {
    storage, clock: () => now,
    advance(ms) { now += ms; },
    tracker: usage.createTracker(storage, () => now),
    state(selected = model, limits) { return usage.snapshot(data.gemmaUsage, selected, limits, now); },
  };
}

test('Gemma allows only the two free hosted model IDs and uses the fixed Google endpoint', () => {
  const r = llm.buildRequest({ ...config, baseUrl: 'https://paid.example.com' }, 'hi', { type: 'object' });
  const body = JSON.parse(r.init.body);
  assert.equal(r.url, `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`);
  assert.equal(r.init.redirect, 'error');
  assert.equal(r.init.headers['x-goog-api-key'], 'test-only');
  assert.deepEqual(body.generationConfig.responseJsonSchema, { type: 'object' });
  assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, 'minimal');
  assert.equal(body.tools, undefined);
  assert.throws(() => llm.buildRequest({ ...config, model: 'gemini-3.5-flash-lite' }, 'hi'), /approved free Gemma/);
  assert.throws(() => llm.buildRequest({ ...config, model: '../paid-model' }, 'hi'), /approved free Gemma/);
  const legacy = llm.normalizeConfig({ ...config, provider: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' });
  assert.equal(legacy.provider, 'gemma');
  assert.equal(llm.readResponse(config, { candidates: [{ content: { parts: [{ thought: true, text: 'ignore' }, { text: 'OK' }] } }] }), 'OK');
});

test('concurrent reservations persist counts, including failed requests, and keep models independent', async () => {
  const f = fixture();
  const limits = { rpd: 2 };
  const results = await Promise.allSettled(Array.from({ length: 3 }, () => f.tracker.reserve(model, 'hello', limits)));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 2);
  assert.match(results.find((r) => r.status === 'rejected').reason.message, /Daily request cap/);
  const restarted = usage.createTracker(f.storage, f.clock);
  await assert.rejects(restarted.reserve(model, 'hi', limits), /Daily request cap/);
  await restarted.reserve(other, 'hi', limits);
  assert.equal(f.state(model).requests, 2);
  assert.equal(f.state(other).requests, 1);
  assert.equal(f.state(model).estimated, 2);
});

test('rolling minute checks and Pacific midnight reset preserve recent requests', async () => {
  const f = fixture(Date.parse('2026-12-30T07:59:59Z'));
  const limits = { rpd: 1, rpm: 1 };
  await f.tracker.reserve(model, 'hi', limits);
  assert.equal(f.state().day, '2026-12-29');
  f.advance(2000);
  assert.equal(f.state().day, '2026-12-30');
  assert.equal(f.state().requests, 0);
  await assert.rejects(f.tracker.reserve(model, 'hi', limits), /Request-per-minute cap/);
  f.advance(60000);
  await f.tracker.reserve(model, 'hi', limits);
  assert.equal(f.state().requests, 1);
  assert.equal(f.state().rpm, 1);
});

test('token reservations are corrected by reported usage, with output and thinking counted', async () => {
  const f = fixture();
  const tokens = usage.estimateInput('hello');
  const limits = { tpm: tokens * 2 - 1 };
  const first = await f.tracker.reserve(model, 'hello', limits);
  await assert.rejects(f.tracker.reserve(model, 'hello', limits), /input-token cap would be exceeded/i);
  await f.tracker.record(first, { usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 3, thoughtsTokenCount: 2, totalTokenCount: 13 } }, 200);
  assert.equal(f.state().inputTokens, 8);
  assert.equal(f.state().outputTokens, 5);
  assert.equal(f.state().tpm, 8);
  assert.equal(f.state().estimated, 0);
  await f.tracker.reserve(model, 'hello', limits);
  await assert.rejects(f.tracker.reserve(other, 'hello', { tpm: 10 }), /larger than/);
  await assert.rejects(f.tracker.reserve(other, 'hello', { rpd: 0 }), /Daily request cap/);
  assert.equal(usage.limitsOf({ rpd: 999999 }).rpd, 14400);
});

test('Google minute and daily rate-limit responses pause the matching model', async () => {
  const f = fixture();
  const one = await f.tracker.reserve(model, 'hi');
  await f.tracker.record(one, { error: { details: [{ retryDelay: '90s' }] } }, 429);
  await assert.rejects(f.tracker.reserve(model, 'hi'), /Try again in 90s/);
  f.advance(90000);
  const two = await f.tracker.reserve(model, 'hi');
  await f.tracker.record(two, { error: { details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } }, 429);
  await assert.rejects(f.tracker.reserve(model, 'hi'), /Google daily quota reached/);
  await f.tracker.reserve(other, 'hi');
  f.advance(24 * 60 * 60 * 1000);
  await f.tracker.reserve(model, 'hi');
  assert.equal(f.state().requests, 1);
});

test('Gemma completion reserves every attempt and never sends an untracked or over-cap request', async () => {
  const f = fixture();
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    assert.equal(f.state().requests, calls.length);
    if (calls.length === 1) return { ok: false, status: 400, json: async () => ({ error: { message: 'schema not supported' } }) };
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }], usageMetadata: { promptTokenCount: 20, totalTokenCount: 25 } }) };
  };
  await assert.rejects(llm.completer(config, fetch)('hi', null), /tracking is required/);
  const complete = llm.completer({ ...config, limits: { rpd: 2 } }, fetch, f.tracker);
  assert.equal(await complete('hi', { type: 'object' }), '{"ok":true}');
  assert.equal(calls.length, 2);
  assert.equal(f.state().requests, 2);
  assert.equal(f.state().estimated, 1);
  assert.equal(f.state().outputTokens, 5);
  assert.equal(calls[1].body.generationConfig.responseJsonSchema, undefined);
  await assert.rejects(complete('again', null), /Daily request cap/);
  assert.equal(calls.length, 2);
});
