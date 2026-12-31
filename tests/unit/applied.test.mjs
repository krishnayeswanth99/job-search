import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../../extension/src/content/applied.js', import.meta.url), 'utf8');

function page({ url, text, submitted = 0 }) {
  let reads = 0;
  const sandbox = {
    location: { href: url },
    document: { body: { get innerText() { reads++; return text; } }, addEventListener() {} },
    sessionStorage: { getItem() { return String(submitted); } },
    setTimeout() {},
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return { check: () => sandbox.JC.applied.check(), reads: () => reads };
}

test('confirmation detection avoids a layout read on ordinary job pages', () => {
  const job = page({ url: 'https://app.careerpuck.com/job-board/lyft/job/9003096002?gh_jid=9003096002', text: 'Thank you for applying in the past.' });
  assert.equal(job.check().confirmed, false);
  assert.equal(job.reads(), 0);
});

test('confirmation detection still checks visible text on a confirmation URL or after submit', () => {
  const url = 'https://job-boards.greenhouse.io/embed/job_app';
  for (const input of [{ url: url + '/confirmation' }, { url, submitted: Date.now() }]) {
    const confirmed = page({ ...input, text: 'Thank you for applying.' });
    assert.equal(confirmed.check().confirmed, true);
    assert.equal(confirmed.reads(), 1);
    assert.equal(page({ ...input, text: 'Application form' }).check().confirmed, false);
  }
});
