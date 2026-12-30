import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadJC } from './load.mjs';

const JC = loadJC(['shared/llm.js', 'shared/zai-usage.js']);
const { llm, zaiUsage } = JC;
const cfg = { provider: 'zai', model: 'glm-4.7-flash', apiKey: 'test-only' };
function fixture() {
  let now = Date.parse('2026-12-30T12:00:00Z');
  let data = {};
  const storage = {
    async get(key) { return { [key]: structuredClone(data[key]) }; },
    async set(patch) { data = { ...data, ...structuredClone(patch) }; },
  };
  return { tracker: zaiUsage.createTracker(storage, () => now), advance(ms) { now += ms; }, state(model = cfg.model) { return zaiUsage.snapshot(data.zaiUsage, model, now); } };
}

test('Z.ai tracks usage across both free models and allows only one active request', async () => {
  const f = fixture();
  const one = await f.tracker.reserve(cfg.model);
  assert.equal(f.state().requests, 1);
  assert.equal(f.state().active, true);
  await assert.rejects(f.tracker.reserve('glm-4.5-flash'), /already in progress/);
  await f.tracker.record(one, { usage: { prompt_tokens: 40, completion_tokens: 12 } }, 200);
  await f.tracker.record(one, { usage: { prompt_tokens: 40, completion_tokens: 12 } }, 200);
  assert.equal(f.state().inputTokens, 40);
  assert.equal(f.state().outputTokens, 12);
  assert.equal(f.state().reported, 1);
  const two = await f.tracker.reserve('glm-4.5-flash');
  await f.tracker.record(two, null, 0);
  assert.equal(f.state('glm-4.5-flash').failed, 1);
  assert.equal(f.state().active, false);
  await assert.rejects(f.tracker.reserve('glm-4.7-flashx'), /Unrecognized free/);
  f.advance(24 * 60 * 60 * 1000);
  assert.equal(f.state().requests, 0);
});

test('Z.ai records overload and cooldown per model and recovers abandoned leases', async () => {
  const f = fixture();
  const one = await f.tracker.reserve(cfg.model);
  await f.tracker.record(one, { error: { code: '1305' } }, 429, '90');
  assert.equal(f.state().failed, 1);
  assert.match(f.state().lastError, /1305.*overloaded/);
  assert.equal(f.state().canTryAlternate, true);
  await assert.rejects(f.tracker.reserve(cfg.model), /Try again in 90s/);
  const two = await f.tracker.reserve('glm-4.5-flash');
  await f.tracker.record(two, { usage: { prompt_tokens: 10, total_tokens: 15 } }, 200);
  assert.equal(f.state('glm-4.5-flash').outputTokens, 5);
  f.advance(90000);
  await f.tracker.reserve(cfg.model);
  f.advance(135001);
  await f.tracker.reserve('glm-4.5-flash');
});

test('Z.ai completion records each attempt and never retries a rate-limit response or calls a paid model', async () => {
  const f = fixture();
  let calls = 0;
  const fetch = async () => {
    calls++;
    assert.equal(f.state().requests, calls);
    if (calls === 1) return { ok: false, status: 429, json: async () => ({ error: { code: '1302', message: 'High concurrency' } }) };
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'OK' } }], usage: { prompt_tokens: 50, completion_tokens: 5 } }) };
  };
  await assert.rejects(llm.completer(cfg, fetch)('hi'), /tracking is required/);
  await assert.rejects(llm.completer({ ...cfg, model: 'glm-4.7-flashx' }, fetch, f.tracker)('hi'), /approved free/);
  assert.equal(calls, 0);
  const complete = llm.completer(cfg, fetch, f.tracker);
  await assert.rejects(complete('hi', { type: 'object' }), /429/);
  await assert.rejects(complete('hi'), /paused/);
  assert.equal(calls, 1);
  f.advance(30000);
  assert.equal(await complete('hi'), 'OK');
  assert.equal(f.state().requests, 2);
  assert.equal(f.state().reported, 1);
});


test('Z.ai distinguishes account access errors from temporary overload and retains useful diagnostics', async () => {
  const f = fixture();
  const one = await f.tracker.reserve(cfg.model);
  await f.tracker.record(one, { error: { code: '1113', message: 'Insufficient balance' } }, 429);
  assert.match(f.state().blocked, /1113.*Check account access/);
  assert.equal(f.state().canTryAlternate, false);
  f.advance(30000);
  assert.equal(f.state().blocked, '');
  assert.match(f.state().lastError, /1113/);
  const two = await f.tracker.reserve(cfg.model);
  await f.tracker.record(two, {}, 200);
  assert.equal(f.state().lastError, '');
  assert.equal(f.state().canTryAlternate, false);
});
