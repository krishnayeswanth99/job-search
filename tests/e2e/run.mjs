// End-to-end test: loads the unpacked extension into Chromium and exercises it
// against fixture pages served at real portal hostnames (via request routing).
//   node tests/e2e/run.mjs            (headless)
//   HEADED=1 node tests/e2e/run.mjs   (watch it)
import { createRequire } from 'node:module';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

// createRequire also honours NODE_PATH / globally installed playwright.
const { chromium } = createRequire(import.meta.url)('playwright');

const here = path.dirname(fileURLToPath(import.meta.url));
const extPath = path.resolve(here, '../../extension');
const fx = (f) => readFileSync(path.join(here, 'fixtures', f), 'utf8');

const ROUTES = {
  'https://job-boards.greenhouse.io/acme/jobs/identity-choices': fx('identity-choices.html'),
  'https://job-boards.greenhouse.io/acme/jobs/region-intelligence': fx('region-intelligence.html'),
  'https://job-boards.greenhouse.io/acme/jobs/123': fx('greenhouse-job.html'),
  'https://job-boards.greenhouse.io/embed/job_app?for=acme&token=123': fx('greenhouse-job.html'),
  'https://jobs.lever.co/acme': fx('lever-list.html'),
  'https://www.linkedin.com/jobs/search/?keywords=engineer': fx('linkedin-search.html'),
  'https://acme.wd5.myworkdayjobs.com/en-US/careers/login': fx('workday-login.html'),
  'https://evil.example.com/apply': fx('untrusted-form.html'),
  'https://www.acme-robotics.com/careers': fx('company-embed.html'),
  'https://job-boards.greenhouse.io/globex/jobs/77': fx('greenhouse-job.html'),
  'https://job-boards.greenhouse.io/acme/jobs/124': fx('greenhouse-job.html'),
  'https://job-boards.greenhouse.io/initech/jobs/5': fx('greenhouse-job.html'),
  'https://jobs.lever.co/parsetest/22222222-3333-4444-5555-666666666666/apply': fx('lever-parse.html'),
  'https://jobs.lever.co/learntest/apply-1': fx('learn-form.html'),
  'https://acme.wd5.myworkdayjobs.com/en-US/careers/job/New-York-NY/ML-Engineer_123': fx('workday-job.html'),
  'https://acme.wd5.myworkdayjobs.com/en-US/careers/job/New-York-NY/ML-Engineer_123/apply/selfIdentify': fx('workday-selfid.html'),
  'https://acme.wd5.myworkdayjobs.com/en-US/careers/job/New-York-NY/ML-Engineer_123/apply/myInformation': fx('workday-info.html'),
  'https://uab.taleo.net/careersection/application.jss?lang=en&reqNo=330171&signedin=1&isOnLogoutPage=true&iss=https://accounts.google.com&scope=email+https://www.googleapis.com/auth/userinfo.email+openid': fx('taleo-application.html'),
  'https://uab.taleo.net/careersection/application.jss?lang=en&reqNo=330172': fx('taleo-application.html'),
  'https://uab.taleo.net/careersection/application.jss?lang=en&reqNo=330173': fx('taleo-resume.html'),
  'https://acme.wd5.myworkdayjobs.com/en-US/careers/job/New-York-NY/ML-Engineer_123/apply/questions': fx('workday-prompt.html'),
  'https://acme.wd5.myworkdayjobs.com/en-US/careers/job/New-York-NY/ML-Engineer_123/apply/questions?v=2': fx('workday-prompt.html'),
  'https://careers.acme-robotics.example/jobs/data-scientist': fx('employer-apply-modal.html'),
  'https://careers.acme-robotics.example/apply/multi-step': fx('multi-step.html'),
  'https://jobs.gem.com/acme/test-job': fx('gem-form.html'),
  'https://www.linkedin.com/jobs/search-results/?currentJobId=4483723475&keywords=data%20scientist': fx('linkedin-new-search.html'),
  'https://job-boards.greenhouse.io/acme/jobs/dropdowns': fx('misc-dropdowns.html'),
  'https://careers.acme-robotics.example/apply/ai-questions': fx('ai-questions.html'),
  'https://www.ziprecruiter.com/jobs/v2/test-ai-retry': fx('ziprecruiter-1click.html'),
  'https://www.ziprecruiter.com/jobs/v2/test-1click': fx('ziprecruiter-1click.html'),
  'https://acme.wd5.myworkdayjobs.com/en-US/careers/job/New-York-NY/ML-Engineer_123/apply/myExperience': fx('workday-experience.html'),
  'https://acme.wd5.myworkdayjobs.com/en-US/careers/job/New-York-NY/ML-Engineer_123/apply/myExperience?v=skills': fx('workday-experience.html'),
  'https://careers.acme-robotics.example/jobs/data-scientist?v=2': fx('employer-apply-modal.html'),
  'https://job-boards.greenhouse.io/panelco/jobs/1': fx('greenhouse-job.html'),
  'https://job-boards.greenhouse.io/draftco/jobs/1': fx('greenhouse-job.html').replace('</form>', '<div class="field"><label for="cl">Cover Letter</label><textarea id="cl" name="cover_letter_text" required></textarea></div></form>'),
  'https://job-boards.greenhouse.io/acme/jobs/ai-check': '<html><head><meta charset="utf-8"></head><body><form><label for="seg">Segundo nombre</label><input id="seg" name="legalName.fullName"><label for="em">Email</label><input id="em" name="email"></form></body></html>',
  'https://jobs.lever.co/learntest/apply-2': fx('learn-form.html'),
  'https://careers-acme.icims.com/jobs/1234/data-scientist/candidate': fx('icims-like.html'),
  'https://www.linkedin.com/jobs/view/4000000009/': fx('linkedin-external.html'),
  'https://job-boards.greenhouse.io/acme/jobs/123?gh_src=linkedin': fx('greenhouse-job.html'),
  'https://www.indeed.com/applystart?jk=abc&url=https%3A%2F%2Fjob-boards.greenhouse.io%2Facme%2Fjobs%2F123': fx('indeed-applystart.html'),
  'https://jobright.ai/jobs/info/abc123': fx('jobright-job.html'),
  'https://jobright.ai/jobs/info/def456': fx('jobright-modal.html'),
  'https://jobright.ai/jobs/recommend': fx('jobright-feed.html'),
  'https://jobright.ai/jobs/recommend?v=2': fx('jobright-feed.html'),
  'https://jobright.ai/jobs/recommend?v=3': fx('jobright-feed.html'),
  'https://jobright.ai/jobs/recommend?v=4': fx('jobright-feed.html'),
  'https://jobright.ai/jobs/recommend?v=5': fx('jobright-feed.html'),
  'https://jobright.ai/jobs/recommend?v=6': fx('jobright-feed.html'),
  'https://jobright.ai/jobs/info/real01': fx('jobright-real-job.html'),
  'https://jobright.ai/jobs/info/real01?nt=1': fx('jobright-real-job.html'),
  'https://jobright.ai/jobs/info/fab001': fx('jobright-flash.html'),
  'https://jobright.ai/jobs/info/fab001?rec=1': fx('jobright-flash.html'),
  'https://jobs.lever.co/acme/11111111-1111-1111-1111-111111111111/apply': '<html><body><form id="application-form"><label>Full name<input name="name"></label><label>Email<input name="email" type="email"></label><label>Phone<input name="phone"></label><label>Resume/CV<input type="file" name="resume"></label></form></body></html>',
};

const PROFILE = {
  personal: { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com', phone: '+1 555 0100', city: 'London', country: 'United Kingdom' },
  links: { linkedin: 'https://www.linkedin.com/in/ada' },
  authorization: { authorizedToWork: 'Yes', requiresSponsorship: 'No' },
  work: { desiredSalary: '$175,000', desiredHourlyRate: '85' },
  answers: [{ question: 'Why do you want to work at Acme?', answer: 'I love robots.' }],
};

// Tiny local file server for attachFile({ url }).
const server = createServer((req, res) => {
  if (req.url === '/tailored-resume.pdf') {
    res.writeHead(200, { 'content-type': 'application/pdf' });
    return res.end('%PDF-1.4 tailored');
  }
  res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const filePort = server.address().port;

const userDataDir = mkdtempSync(path.join(os.tmpdir(), 'jc-e2e-'));
const context = await chromium.launchPersistentContext(userDataDir, {
  channel: 'chromium',
  headless: !process.env.HEADED,
  args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
});

let passed = 0;
let failed = 0;
async function check(name, fn) {
  // ONLY="part of a check name" runs just the matching checks (the setup before them still runs).
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
  try {
    await fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`  FAIL ${name}\n       ${String(e.message).split('\n').join('\n       ')}`);
  }
}

try {
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (!/^https?:/.test(url) || url.startsWith('http://127.0.0.1')) return route.continue();
    if (url === 'https://jobright.ai/__fixtures/jobright-flow.js') return route.fulfill({ status: 200, contentType: 'application/javascript', body: fx('jobright-flow.js') });
    if (/^https:\/\/job-boards\.greenhouse\.io\/embed\/job_app\?for=kodiak&token=\d+/.test(url)) return route.fulfill({ status: 200, contentType: 'text/html', body: fx('greenhouse-apply-confirm.html') });
    const body = ROUTES[url];
    if (body) return route.fulfill({ status: 200, contentType: 'text/html', body });
    // Jobright-style job pages behind the feed fixture: the employer link is in embedded data,
    // or a redirect link, or missing; job 6 answers with a security check.
    const jr = url.match(/^https:\/\/jobright\.ai\/jobs\/info\/([0-9a-f]{24})$/);
    if (jr) {
      const n = parseInt(jr[1].slice(0, 4), 16);
      const page =
        n === 6
          ? '<html><head><title>Security check | Jobright</title></head><body>One quick security check</body></html>'
          : n % 3 === 0
            ? `<html><body><h1>Software Engineer ${n}</h1><script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"job":{"originalUrl":"https:\\u002F\\u002Fjobs.lever.co\\u002Facme\\u002F${n}"}}}}</script></body></html>`
            : n % 3 === 1
              ? `<html><body><h1>Software Engineer ${n}</h1><a href="https://jobright.ai/redirect?url=https%3A%2F%2Fjob-boards.greenhouse.io%2Facme%2Fjobs%2F${n}">Apply</a></body></html>`
              : `<html><body><h1>Software Engineer ${n}</h1><button>Apply</button></body></html>`;
      return route.fulfill({ status: 200, contentType: 'text/html', body: page });
    }
    return route.fulfill({ status: 404, body: '' });
  });

  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker');
  const extId = new URL(sw.url()).host;

  // Seed profile + a stored resume through an extension page.
  const ext = await context.newPage();
  await ext.goto(`chrome-extension://${extId}/options/options.html`);
  await ext.evaluate(async (profile) => {
    await chrome.storage.local.set({
      profile: globalThis.JC.normalizeProfile(profile),
      resume: { name: 'ada-resume.pdf', type: 'application/pdf', dataBase64: btoa('%PDF-1.4 base') },
    });
  }, PROFILE);

  // Runs a command the way the popup does (origin = popup).
  const popupCmd = async (page, cmd, payload) => {
    const tabId = await ext.evaluate(async (url) => (await chrome.tabs.query({ url })).at(0)?.id, page.url());
    return ext.evaluate(({ tabId, cmd, payload }) => chrome.runtime.sendMessage({ type: 'jc:popup', tabId, cmd, payload }), { tabId, cmd, payload });
  };
  const bridge = (page, expr) => page.evaluate(expr);
  const open = async (url) => {
    const p = await context.newPage();
    await p.goto(url);
    await p.waitForFunction(() => window.jobCopilot && window.jobCopilot.installed, null, { timeout: 10000 });
    return p;
  };

  console.log('Job Copilot e2e');

  const gh = await open('https://job-boards.greenhouse.io/acme/jobs/123');
  await check('region intelligence: geographic, demographic and previous answer choices', async () => {
    const saved = await ext.evaluate(() => chrome.storage.local.get(['profile', 'settings']));
    try {
      await ext.evaluate(async (s) => {
        const profile = globalThis.JC.normalizeProfile({
          ...s.profile,
          personal: { ...s.profile.personal, country: 'India', state: 'Telangana' },
          eeo: { gender: 'Male' },
          answers: [
            { question: 'Region of residence', answer: 'East Asia', source: 'remembered' },
            { question: 'Region preference', answer: 'East Asia' },
          ],
        });
        await chrome.storage.local.set({ profile, settings: { ...s.settings, aiCheck: false, aiAnswer: false, autoNext: false } });
      }, saved);
      const p = await open('https://job-boards.greenhouse.io/acme/jobs/region-intelligence');
      const result = await bridge(p, () => window.jobCopilot.autofill());
      assert.equal(result.ok, true, JSON.stringify(result));
      const values = await p.evaluate(() => ['region', 'continent', 'wrong-region', 'state', 'country', 'preference', 'gender', 'birth-sex', 'ethnicity', 'origin'].map((id) => document.getElementById(id).value));
      assert.deepEqual(values, ['South Asia', 'Asia', '', 'Telangana', 'India', 'East Asia', 'Man', 'Prefer not to answer', 'Prefer not to answer', 'Prefer not to answer']);
      assert.equal(await p.textContent('#custom-region'), 'South Asia');
      assert.equal(await p.locator('input[name="gender_identity"]:checked').inputValue(), 'man');
      // The user can correct a prefilled value, and that choice survives a second autofill.
      await p.locator('#region').click();
      await p.selectOption('#region', 'Asia');
      assert.equal(await p.inputValue('#region'), 'Asia', 'user selected Asia');
      await p.locator('#region').press('Escape');
      await bridge(p, () => window.jobCopilot.autofill());
      assert.equal(await p.inputValue('#region'), 'Asia', 'second autofill keeps the user selection');
      await p.click('#next');
      await p.waitForTimeout(500);
      const answers = await ext.evaluate(async () => (await chrome.storage.local.get('profile')).profile.answers);
      assert.ok(answers.some((a) => a.question === 'Region' && a.answer === 'Asia'), JSON.stringify(answers));
      assert.ok(!answers.some((a) => /gender|ethnicity|sex assigned|region of origin/i.test(a.question)), JSON.stringify(answers));
      await p.close();
    } finally {
      await ext.evaluate((s) => chrome.storage.local.set({ profile: s.profile, settings: s.settings || {} }), saved);
    }
  });
  await check('region intelligence: the same form adapts to profiles from around the world', async () => {
    const saved = await ext.evaluate(() => chrome.storage.local.get(['profile', 'settings']));
    const cases = [
      ['DEU', 'Berlin', 'Female', 'Western Europe', 'Europe', 'Germany', 'Europe / Africa', 'Woman', ''],
      ['BRA', 'São Paulo', 'Nonbinary', 'South America', 'Americas', 'Brazil', 'South America', 'Non-binary', ''],
      ['USA', 'Georgia', 'Male', 'North America', 'Americas', 'United States', 'US & Canada', 'Man', 'Georgia'],
      ['NZL', 'Auckland', 'Female', 'Oceania', 'Oceania', 'New Zealand', 'Australia / New Zealand', 'Woman', ''],
    ];
    try {
      for (const [country, state, gender, region, continent, countryLabel, customRegion, genderLabel, subdivision] of cases) {
        await ext.evaluate(async ({ s, country, state, gender }) => {
          const profile = globalThis.JC.normalizeProfile({ ...s.profile, personal: { ...s.profile.personal, country, state }, eeo: { gender }, answers: [] });
          await chrome.storage.local.set({ profile, settings: { ...s.settings, aiCheck: false, aiAnswer: false, autoNext: false } });
        }, { s: saved, country, state, gender });
        const p = await open('https://job-boards.greenhouse.io/acme/jobs/region-intelligence');
        const result = await bridge(p, () => window.jobCopilot.autofill());
        assert.equal(result.ok, true, country);
        const actual = await p.evaluate(() => ['region', 'continent', 'country', 'gender', 'subdivision'].map((id) => document.getElementById(id).value));
        assert.deepEqual(actual, [region, continent, countryLabel, genderLabel, subdivision], country);
        assert.equal(await p.textContent('#custom-region'), customRegion, country);
        await p.close();
      }
    } finally {
      await ext.evaluate((s) => chrome.storage.local.set({ profile: s.profile, settings: s.settings || {} }), saved);
    }
  });
  await check('identity choices: race, ethnicity and sexual orientation stay distinct', async () => {
    const saved = await ext.evaluate(() => chrome.storage.local.get(['profile', 'settings']));
    const cases = [
      { eeo: { race: 'South Asian', hispanicLatino: 'No', sexualOrientation: 'Heterosexual' }, race: 'Asian (Not Hispanic or Latino)', neutral: 'Asian', narrow: '', multiple: ['asian'], hispanic: 'No', orientation: 'Straight (heterosexual)', specific: 'Heterosexual', generic: 'Straight', custom: 'Straight' },
      { eeo: { race: 'Asian', sexualOrientation: 'Gay or Lesbian' }, race: '', neutral: 'Asian', narrow: '', multiple: ['asian'], hispanic: 'Prefer not to answer', orientation: 'Gay or Lesbian', specific: '', generic: 'Gay or Lesbian', custom: 'Gay or Lesbian' },
      { eeo: { race: 'Asian, White', hispanicLatino: 'No', sexualOrientation: 'Bisexual' }, race: '', neutral: 'Two or more races', narrow: '', multiple: ['asian', 'white'], hispanic: 'No', orientation: 'Bisexual', specific: 'Bisexual', generic: 'Bisexual', custom: 'Bisexual' },
      { eeo: {}, answers: [{ question: 'What is your race or ethnicity?', answer: 'Black' }, { question: 'What is your sexual orientation?', answer: 'Bisexual' }], race: 'Prefer not to answer', neutral: 'Black or African American', narrow: '', multiple: ['black'], hispanic: 'Prefer not to answer', orientation: 'Bisexual', specific: 'Bisexual', generic: 'Bisexual', custom: 'Bisexual' },
    ];
    try {
      for (const c of cases) {
        await ext.evaluate(async ({ s, c }) => {
          const profile = globalThis.JC.normalizeProfile({ ...s.profile, personal: { ...s.profile.personal, country: 'Germany' }, eeo: c.eeo, answers: c.answers || [] });
          await chrome.storage.local.set({ profile, settings: { ...s.settings, aiCheck: false, aiAnswer: false, autoNext: false } });
        }, { s: saved, c });
        const p = await open('https://job-boards.greenhouse.io/acme/jobs/identity-choices');
        const result = await bridge(p, () => window.jobCopilot.autofill());
        assert.equal(result.ok, true, JSON.stringify(c.eeo));
        const actual = await p.evaluate(() => ['race', 'race-neutral', 'race-narrow', 'hispanic', 'orientation', 'orientation-specific', 'generic', 'membership'].map((id) => document.getElementById(id).value));
        assert.deepEqual(actual, [c.race, c.neutral, c.narrow, c.hispanic, c.orientation, c.specific, c.generic, 'Prefer not to answer'], JSON.stringify(c.eeo));
        assert.deepEqual(await p.locator('input[name="race_multi"]:checked').evaluateAll((els) => els.map((e) => e.value)), c.multiple);
        assert.equal(await p.textContent('#custom-orientation'), c.custom);
        assert.equal(await p.locator('#unrelated-menu [data-picked]').count(), 0, 'never select from another open dropdown');
        await p.click('#next');
        await p.waitForTimeout(200);
        const answers = await ext.evaluate(async () => (await chrome.storage.local.get('profile')).profile.answers);
        assert.deepEqual(answers.map((a) => ({ question: a.question, answer: a.answer })), c.answers || [], 'no demographic answers automatically remembered');
        await p.close();
      }
    } finally {
      await ext.evaluate((s) => chrome.storage.local.set({ profile: s.profile, settings: s.settings || {} }), saved);
    }
  });
  await check('bridge: detect greenhouse application', async () => {
    const d = await bridge(gh, () => window.jobCopilot.detect());
    assert.equal(d.portal, 'greenhouse');
    assert.equal(d.pageType, 'application');
    assert.equal(d.login.required, false);
  });
  await check('bridge: extractJob merges DOM + JSON-LD', async () => {
    const r = await bridge(gh, () => window.jobCopilot.extractJob());
    assert.equal(r.job.title, 'Senior Software Engineer');
    assert.equal(r.job.company, 'Acme Robotics');
    assert.match(r.job.salary, /180000/);
    assert.match(r.job.description, /Kubernetes/);
    assert.equal(r.job.apply.text, 'Submit Application');
  });
  await check('bridge: scanForm lists fields with selectors, no profile values', async () => {
    const r = await bridge(gh, () => window.jobCopilot.scanForm());
    assert.ok(r.application);
    const byLabel = Object.fromEntries(r.fields.map((f) => [f.label, f]));
    assert.equal(byLabel['First Name'].profileKey, 'firstName');
    assert.equal(byLabel['Resume/CV'].type, 'file');
    assert.ok(byLabel['Veteran Status'].options.length === 3);
    assert.ok(!JSON.stringify(r).includes('ada@example.com'));
  });
  await check('bridge: autofill fills profile fields, saved answers, resume; leaves custom + consent', async () => {
    const r = await bridge(gh, () => window.jobCopilot.autofill());
    assert.equal(r.ok, true, r.error);
    const vals = await gh.evaluate(() => ({
      fn: first_name.value, ln: last_name.value, em: email.value, li: q1.value, auth: q2.selectedOptions[0].text, spon: q3.selectedOptions[0].text,
      why: q4.value, robot: q5.value, gender: gender.selectedOptions[0].text, vet: document.querySelector('input[name=veteran]:checked')?.value,
      consent: consent.checked, resume: resume.files[0]?.name, events: window.__events, submitted: !!window.__submitted,
    }));
    assert.deepEqual(
      { fn: vals.fn, ln: vals.ln, em: vals.em, li: vals.li, auth: vals.auth, spon: vals.spon, why: vals.why, gender: vals.gender, vet: vals.vet, resume: vals.resume },
      { fn: 'Ada', ln: 'Lovelace', em: 'ada@example.com', li: 'https://www.linkedin.com/in/ada', auth: 'Yes', spon: 'No', why: 'I love robots.', gender: 'Decline To Self Identify', vet: '3', resume: 'ada-resume.pdf' }
    );
    assert.equal(vals.robot, '');
    assert.equal(vals.consent, false);
    assert.equal(vals.submitted, false);
    assert.ok(vals.events > 5, 'input events dispatched');
    const needs = r.needsInput.map((f) => f.label);
    assert.ok(needs.includes('What is your favorite robot?'), JSON.stringify(needs));
    assert.ok(needs.some((l) => /privacy policy/.test(l)));
  });
  await check('companion autofill: preserves another autofill’s values, fills blanks and pauses automatic filling', async () => {
    const saved = await ext.evaluate(() => chrome.storage.local.get('settings'));
    const p = await open('https://job-boards.greenhouse.io/globex/jobs/77');
    try {
      await ext.evaluate(() => chrome.storage.local.set({ settings: { companionMode: true, aiCheck: false, aiAnswer: false, autoFillOpened: true, autoNext: true } }));
      await p.evaluate(() => {
        first_name.value = 'Simplify first name';
        email.value = 'other@example.com';
        q4.value = 'Answer from the other extension';
        q2.selectedIndex = 2;
      });
      const r = await bridge(p, () => window.jobCopilot.autofill({ overwrite: true }));
      assert.equal(r.ok, true, r.error);
      assert.equal(r.fillMissing, true);
      assert.deepEqual(await p.evaluate(() => ({ name: first_name.value, last: last_name.value, email: email.value, answer: q4.value, auth: q2.selectedIndex, resume: resume.files.length, submitted: !!window.__submitted })), { name: 'Simplify first name', last: 'Lovelace', email: 'other@example.com', answer: 'Answer from the other extension', auth: 2, resume: 0, submitted: false });
      assert.ok(r.needsInput.some(f => /resume upload may reparse/i.test(f.reason)));
      // The old profile-value guard must stay off, including after the other extension changes a field.
      await p.evaluate(() => { last_name.value = 'Simplify updated last'; });
      await p.waitForTimeout(2200);
      assert.equal(await p.inputValue('#last_name'), 'Simplify updated last');
      const tabId = await ext.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, p.url());
      await ext.evaluate(async id => { await chrome.storage.session.set({ ['applying:' + id]: { key: 'companion-test' } }); chrome.tabs.reload(id); }, tabId);
      await p.waitForFunction(() => window.jobCopilot?.installed && document.getElementById('first_name')?.value === '');
      await p.waitForTimeout(2500);
      assert.equal(await p.inputValue('#first_name'), '', 'automatic autofill stays paused');
      await ext.evaluate(async s => { await chrome.storage.local.set({ settings: { ...s.settings, companionMode: false, aiCheck: false, aiAnswer: false } }); }, saved);
      await p.evaluate(() => { first_name.value = 'Simplify one-off'; });
      const oneOff = await bridge(p, () => window.jobCopilot.autofill({ fillMissing: true, overwrite: true }));
      assert.equal(oneOff.fillMissing, true);
      assert.equal(await p.inputValue('#first_name'), 'Simplify one-off');
      assert.equal(await p.inputValue('#last_name'), 'Lovelace');
    } finally {
      await ext.evaluate(async s => { if (s.settings === undefined) await chrome.storage.local.remove('settings'); else await chrome.storage.local.set(s); }, saved);
      await p.close();
    }
  });

  await check('combined Simplify autofill: clicks the visible panel and waits for delayed values before filling gaps', async () => {
    const saved = await ext.evaluate(() => chrome.storage.local.get('settings'));
    const p = await context.newPage();
    await p.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        if (!document.getElementById('first_name')) return;
        const host = document.createElement('div');
        host.className = 'simplify-jobs-shadow-root';
        host.style.cssText = 'position:fixed; top:10px; right:10px; z-index:9999';
        const shadow = host.attachShadow({ mode: 'open' });
        const button = document.createElement('button');
        button.id = 'fill-button';
        button.textContent = 'Autofill This Page';
        shadow.append(button);
        document.body.append(host);
        window.__simplifyClicks = 0;
        button.addEventListener('click', () => {
          window.__simplifyClicks++;
          button.textContent = 'Autofilling'; button.disabled = true;
          setTimeout(() => { document.getElementById('first_name').value = 'Simplify first'; }, 400);
          setTimeout(() => { button.textContent = 'Run Autofill Again'; button.disabled = false; }, 1100);
          setTimeout(() => { document.getElementById('q4').value = 'Simplify delayed answer'; }, 1800);
        });
      });
    });
    try {
      await ext.evaluate(() => chrome.storage.local.set({ settings: { companionMode: true, simplifyConfirmed: false, aiCheck: false, aiAnswer: false } }));
      await p.goto('https://job-boards.greenhouse.io/acme/jobs/124');
      await p.waitForFunction(() => window.jobCopilot?.installed && window.__simplifyClicks === 0);
      const tabId = await ext.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, p.url());
      const run = () => ext.evaluate(id => chrome.runtime.sendMessage({ type: 'jc:simplify-autofill', tabId: id }), tabId);
      const blocked = await run();
      assert.equal(blocked.ok, false);
      assert.match(blocked.error, /Continue and submit automatically/);
      assert.equal(await p.evaluate(() => window.__simplifyClicks), 0);
      await ext.evaluate(() => chrome.storage.local.set({ settings: { companionMode: true, simplifyConfirmed: true, aiCheck: false, aiAnswer: false } }));
      const result = await run();
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.simplify.changed, true);
      assert.equal(await p.inputValue('#first_name'), 'Simplify first');
      assert.equal(await p.inputValue('#last_name'), 'Lovelace');
      assert.equal(await p.inputValue('#q4'), 'Simplify delayed answer');
      assert.equal(await p.evaluate(() => window.__simplifyClicks), 1);
      assert.equal(await p.evaluate(() => !!window.__submitted), false);
      const again = await run();
      assert.equal(again.simplify.alreadyFilled, true);
      assert.equal(await p.evaluate(() => window.__simplifyClicks), 1);
      // Automatic combined mode uses the same guarded flow on application pages opened by Job Copilot.
      await ext.evaluate(async id => { await chrome.storage.local.set({ settings: { companionMode: true, simplifyConfirmed: true, autoSimplify: true, autoFillOpened: true, aiCheck: false, aiAnswer: false } }); await chrome.storage.session.set({ ['applying:' + id]: { key: 'combined-test' } }); chrome.tabs.reload(id); }, tabId);
      await p.waitForFunction(() => window.jobCopilot?.installed && window.__simplifyClicks === 0);
      await p.waitForFunction(() => window.__simplifyClicks === 1 && document.getElementById('last_name').value === 'Lovelace', null, { timeout: 30000 });
      assert.equal(await p.inputValue('#q4'), 'Simplify delayed answer');
      assert.equal(await p.evaluate(() => !!window.__submitted), false);
    } finally {
      await ext.evaluate(async s => { if (s.settings === undefined) await chrome.storage.local.remove('settings'); else await chrome.storage.local.set(s); }, saved);
      await p.close();
    }
  });

  await check('autofill: annual vs hourly pay, ranges, ambiguous pay left for the user', async () => {
    const v = await gh.evaluate(() => ({ sal: sal.value, rate: rate.value, band: payband.selectedOptions[0].text, pay: pay.value, cur: cur.value }));
    assert.deepEqual(v, { sal: '175000', rate: '85', band: '$150,001 - $200,000', pay: '', cur: '' });
    const r = await bridge(gh, () => window.jobCopilot.last);
    const amb = r.needsInput.find((f) => f.label === 'What is your desired pay?');
    assert.ok(amb, 'ambiguous pay reported');
    assert.equal(amb.payPeriod, 'unknown');
    assert.match(amb.reason, /hourly or annual/);
  });
  await check('profile is the source of truth: resume first, site parsing corrected, late overwrite restored, user edits respected', async () => {
    const p = await open('https://jobs.lever.co/parsetest/22222222-3333-4444-5555-666666666666/apply');
    const r = await bridge(p, () => window.jobCopilot.autofill());
    assert.equal(r.ok, true, r.error);
    assert.ok(r.parseWaitMs >= 800, 'waited for the site to parse the resume');
    const v = await p.evaluate(() => ({ fn: fn.value, ln: ln.value, ph: ph.value, li: li.value, proud: proud.value }));
    assert.equal(v.fn, 'ADA', 'same name in other case: left as the site wrote it');
    assert.equal(v.ln, 'Lovelace', 'different last name: profile wins');
    assert.equal(v.ph, '+1 555 0100', 'different phone: profile wins');
    assert.equal(v.li, 'linkedin.com/in/ada/', 'same link in another format: left alone');
    assert.match(v.proud, /analytical engine/, "the site's answer to a custom question is kept");
    assert.deepEqual(r.corrected.map((c) => c.label).sort(), ['Last name ✱', 'Phone'].sort());
    // The site changes the email again later: the guard puts the profile email back.
    await p.waitForTimeout(4500);
    assert.equal(await p.evaluate(() => em.value), 'ada@example.com');
    // You edit a field yourself: the guard leaves it alone from then on.
    await p.fill('#ln', 'Byron');
    await p.evaluate(() => { ln.value = 'Changed by site'; });
    await p.waitForTimeout(1500);
    assert.equal(await p.evaluate(() => ln.value), 'Changed by site');
  });

  await check('learn from another autofill: label -> profile field learned (no values), sensitive labels never, reused next time', async () => {
    const before = await ext.evaluate(async () => Object.keys((await chrome.storage.local.get('learnedLabels')).learnedLabels || {}).length);
    const p = await open('https://jobs.lever.co/learntest/apply-1');
    // Another extension fills two fields (script events, not the user's typing).
    await p.evaluate(() => {
      const fill = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
      fill('cn', '+1 555 0100');
      fill('dob', '1815-12-10');
    });
    await p.waitForTimeout(600);
    const learned = await ext.evaluate(async () => (await chrome.storage.local.get('learnedLabels')).learnedLabels || {});
    assert.equal(learned['contact no'] && learned['contact no'].key, 'phone', JSON.stringify(learned));
    assert.ok(!Object.keys(learned).some((k) => /birth/.test(k)), 'date of birth never learned');
    assert.ok(!JSON.stringify(learned).includes('555'), 'values are never stored');
    // Next form: Job Copilot fills "Contact No." itself, and its own filling teaches nothing new.
    const q = await open('https://jobs.lever.co/learntest/apply-2');
    await bridge(q, () => window.jobCopilot.autofill({}));
    assert.equal(await q.evaluate(() => cn.value), '+1 555 0100');
    assert.equal(await q.evaluate(() => dob.value), '');
    const after = await ext.evaluate(async () => Object.keys((await chrome.storage.local.get('learnedLabels')).learnedLabels || {}).length);
    assert.equal(after, before + 1);
  });

  await check('Workday: employer Apply -> "Apply Manually" -> form; button dropdowns (Phone Device Type, Country) filled', async () => {
    const p = await open('https://acme.wd5.myworkdayjobs.com/en-US/careers/job/New-York-NY/ML-Engineer_123');
    assert.equal((await bridge(p, () => window.jobCopilot.detect())).pageType, 'job');
    const s1 = await bridge(p, () => window.jobCopilot.startApplication());
    assert.equal(s1.ok, true, JSON.stringify(s1));
    assert.equal(s1.chose, 'Apply Manually');
    await p.waitForSelector('#fn');
    const scan = await bridge(p, () => window.jobCopilot.scanForm());
    const dev = scan.fields.find((f) => f.label === 'Phone Device Type');
    assert.ok(dev && dev.profileKey === 'phoneType' && dev.combobox, JSON.stringify(scan.fields.map((f) => [f.label, f.type, f.profileKey])));
    const r = await bridge(p, () => window.jobCopilot.autofill());
    const v = await p.evaluate(() => ({ fn: fn.value, dev: document.getElementById('phone-device-type').textContent, country: document.getElementById('country').textContent }));
    assert.ok(v.fn.length > 0);
    assert.equal(v.dev, 'Mobile');
    assert.equal(v.country, 'United Kingdom');
    assert.ok(!r.needsInput.some((f) => /device type|country/i.test(f.label)), JSON.stringify(r.needsInput));
  });

  await check('Workday Self Identify: signature date gets today (typed into spin boxes), prompt pill kept, no restore loop', async () => {
    const p = await open('https://acme.wd5.myworkdayjobs.com/en-US/careers/job/New-York-NY/ML-Engineer_123/apply/selfIdentify');
    const scan = await bridge(p, () => window.jobCopilot.scanForm());
    const keys = Object.fromEntries(scan.fields.map((f) => [f.label, f.profileKey || null]));
    assert.equal(keys.Month, 'todayMonth', JSON.stringify(keys));
    assert.equal(keys.Year, 'todayYear', JSON.stringify(keys));
    await bridge(p, () => window.jobCopilot.autofill());
    const d = new Date();
    const v = await p.evaluate(() => [...document.querySelectorAll('[role="spinbutton"]')].map((e) => e.value));
    assert.deepEqual(v, [String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'), String(d.getFullYear())]);
    assert.equal(await p.evaluate(() => cpc.value), '');
    await p.waitForTimeout(2500);
    const log = await ext.evaluate(async () => new Promise((r) => chrome.runtime.sendMessage({ type: 'jc:debug-get' }, r)));
    const restores = ((log && log.log) || []).filter((e) => e.detail && /restored profile value/.test(e.detail.step || '') && /Country Phone Code|Month|Day|Year/.test(e.detail.field || ''));
    assert.equal(restores.length, 0, JSON.stringify(restores.slice(0, 3)));
  });

  await check('Workday My Information: two-level "How did you hear" picker, middle name not given the full name', async () => {
    const saved = await ext.evaluate(async () => (await chrome.storage.local.get('profile')).profile);
    await ext.evaluate(async (p) => chrome.storage.local.set({ profile: Object.assign({}, p, { howDidYouHear: 'LinkedIn' }) }), saved);
    try {
      const p = await open('https://acme.wd5.myworkdayjobs.com/en-US/careers/job/New-York-NY/ML-Engineer_123/apply/myInformation');
      const r = await bridge(p, () => window.jobCopilot.autofill());
      if (process.env.DEBUG) console.log(JSON.stringify(r.filled), JSON.stringify(await ext.evaluate(async () => new Promise((r) => chrome.runtime.sendMessage({ type: 'jc:debug-get' }, r)).then((l) => (l.log || []).slice(-12)))));
      const v = await p.evaluate(() => ({ src: src.textContent, first: document.getElementById('name--legalName--firstName').value, middle: document.getElementById('name--legalName--middleName').value, suffix: document.getElementById('name--legalName--suffix').value }));
      assert.equal(v.src, 'LinkedIn', JSON.stringify(r.needsInput));
      assert.equal(v.first, 'Ada');
      assert.equal(v.middle, '');
      assert.equal(v.suffix, '');
    } finally {
      await ext.evaluate(async (p) => chrome.storage.local.set({ profile: p }), saved);
    }
  });

  await check('on-device check: a field it says no profile field fits is cleared and outlined', async () => {
    await ext.evaluate(() => chrome.storage.local.set({ __testNanoReply: '{"checks": {"f1": "none"}}' }));
    try {
      const p = await open('https://job-boards.greenhouse.io/acme/jobs/ai-check');
      await bridge(p, () => window.jobCopilot.autofill());
      await p.waitForFunction(() => document.getElementById('seg').value === '' && document.getElementById('seg').hasAttribute('data-jc-needs-input'), null, { timeout: 8000 });
      assert.equal(await p.evaluate(() => em.value), 'ada@example.com');
      const tid = await ext.evaluate(async (url) => (await chrome.tabs.query({ url })).at(0)?.id, p.url());
      let log = null;
      for (let i = 0; i < 20; i++) {
        log = await ext.evaluate(async () => new Promise((r) => chrome.runtime.sendMessage({ type: 'jc:debug-get' }, r)));
        if ((log.log || []).some((e) => e.tabId === tid && e.detail && e.detail.step === 'on-device check applied')) break;
        await p.waitForTimeout(250);
      }
      const steps = ((log && log.log) || []).filter((e) => e.tabId === tid && e.detail && e.detail.step === 'on-device check applied');
      assert.ok(steps.some((st) => st.detail.changed.length === 1), JSON.stringify(steps));
    } finally {
      await ext.evaluate(() => chrome.storage.local.remove('__testNanoReply'));
    }
  });

  await check('Taleo after Google sign-in: auth words in the query string are not a login page', async () => {
    const p = await open('https://uab.taleo.net/careersection/application.jss?lang=en&reqNo=330171&signedin=1&isOnLogoutPage=true&iss=https://accounts.google.com&scope=email+https://www.googleapis.com/auth/userinfo.email+openid');
    const d = await bridge(p, () => window.jobCopilot.detect());
    assert.equal(d.login.required, false, JSON.stringify(d.login));
    assert.equal(d.pageType, 'application');
  });

  await check('application tab: a form that appears in place after sign-in is autofilled', async () => {
    const url = 'https://uab.taleo.net/careersection/application.jss?lang=en&reqNo=330172';
    const p = await open(url);
    assert.equal((await bridge(p, () => window.jobCopilot.detect())).login.required, true);
    await ext.evaluate(async (url) => {
      const [t] = await chrome.tabs.query({ url });
      await chrome.storage.session.set({ ['applying:' + t.id]: { at: Date.now(), key: 'test-taleo', title: 'Data Scientist' } });
    }, url);
    await p.click('#google');
    await p.waitForFunction(() => document.getElementById('fn') && document.getElementById('fn').value === 'Ada', null, { timeout: 20000 });
    assert.equal(await p.evaluate(() => em.value), 'ada@example.com');
  });

  await check('Taleo resume selection: picks "Upload a resume", then "My computer", then attaches the resume', async () => {
    const p = await open('https://uab.taleo.net/careersection/application.jss?lang=en&reqNo=330173');
    const r = await bridge(p, () => window.jobCopilot.autofill());
    const v = await p.evaluate(() => ({ up: document.getElementById('r-up').checked, pc: !!document.getElementById('s-pc') && document.getElementById('s-pc').checked, file: document.getElementById('file') ? document.getElementById('file').files.length : -1 }));
    assert.deepEqual(v, { up: true, pc: true, file: 1 }, JSON.stringify(r));
    assert.ok(!r.needsInput.some((f) => /resume/i.test(f.label)), JSON.stringify(r.needsInput));
  });

  await check('Workday prompt search (Enter) finds "LinkedIn"; experience yes/no answered from the resume only with evidence', async () => {
    const saved = await ext.evaluate(async () => (await chrome.storage.local.get(['profile', 'resumeText'])));
    await ext.evaluate(async (s) => chrome.storage.local.set({ profile: Object.assign({}, s.profile, { howDidYouHear: 'LinkedIn' }), resumeText: 'Ada Lovelace\nSoftware engineer at Acme Robotics. Built analytics services in Python on AWS.\n' + 'Shipped dashboards and data pipelines. '.repeat(15) }), saved);
    try {
      const p = await open('https://acme.wd5.myworkdayjobs.com/en-US/careers/job/New-York-NY/ML-Engineer_123/apply/questions');
      const r = await bridge(p, () => window.jobCopilot.autofill());
      const v = await p.evaluate(() => ({ pill: document.getElementById('pills').textContent, q1: q1y.checked, q2: q2y.checked || q2n.checked, cc: cc.options[cc.selectedIndex].text, q3no: q3n.checked }));
      assert.equal(v.cc, 'United States of America (+1)'); // +1, no +1 option for the profile's country: the main +1 country
      assert.equal(await p.evaluate(() => wq1.textContent), 'Yes'); // question text above a "Select One Required" button
      assert.equal(v.q3no, true);
      assert.equal(v.pill, 'LinkedIn', JSON.stringify(r.needsInput));
      assert.equal(v.q1, true, JSON.stringify(r));
      assert.equal(v.q2, false);
    } finally {
      await ext.evaluate(async (s) => chrome.storage.local.set({ profile: s.profile, resumeText: s.resumeText || '' }), saved);
    }
  });

  await check('employer page: Apply -> pop-up "Apply manually" (not LinkedIn) -> "Continue as guest" -> form', async () => {
    const p = await open('https://careers.acme-robotics.example/jobs/data-scientist');
    const r = await bridge(p, () => window.jobCopilot.followApply());
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.form, true, JSON.stringify(r.steps));
    assert.equal(await p.evaluate(() => !!window.__linkedin), false);
    assert.ok(await p.evaluate(() => !!document.getElementById('fn')));
  });

  await check('your own Apply click on an employer page: start choices taken, then the form is autofilled', async () => {
    const p = await open('https://careers.acme-robotics.example/jobs/data-scientist?v=2');
    await p.click('#apply');
    await p.waitForFunction(() => document.getElementById('fn') && document.getElementById('fn').value === 'Ada', null, { timeout: 25000 });
    assert.equal(await p.evaluate(() => em.value), 'ada@example.com');
    assert.equal(await p.evaluate(() => !!window.__linkedin), false);
  });

  await check('application tab: fills a page, clicks "Save and Continue", fills the next page, never clicks Submit', async () => {
    const url = 'https://careers.acme-robotics.example/apply/multi-step';
    const p = await open(url);
    await ext.evaluate(async (url) => {
      const [t] = await chrome.tabs.query({ url });
      await chrome.storage.session.set({ ['applying:' + t.id]: { at: Date.now(), key: 'test-multi', title: 'Data Scientist' } });
      chrome.tabs.reload(t.id);
    }, url);
    await p.waitForFunction(() => window.__step1 && document.getElementById('city') && document.getElementById('city').value === 'London', null, { timeout: 30000 });
    assert.equal(await p.evaluate(() => window.__step1.fn), 'Ada');
    await p.waitForTimeout(6000);
    assert.equal(await p.evaluate(() => window.__submitted), false);
    assert.equal(await p.evaluate(() => document.getElementById('submit').style.outline.includes('solid')), true);
  });

  await check('Workday My Experience: adds and fills a block per job and school, dates typed, degree picked, skills added', async () => {
    const saved = await ext.evaluate(async () => (await chrome.storage.local.get('profile')).profile);
    const prof = Object.assign({}, saved, {
      work: Object.assign({}, saved.work, { skills: 'Python, SQL, Rust', languages: 'English (native), Spanish (intermediate)' }),
      experience: [
        { title: 'Senior Data Scientist', company: 'Acme Robotics', location: 'London', start: '2022-03', end: '', current: true, description: '• Built forecasting models.' },
        { title: 'Data Analyst', company: 'Beta Corp', location: 'Leeds', start: '2019-07', end: '2022-02', current: false, description: '• Dashboards.' },
        { title: 'Research Fellow', company: 'Gamma Lab', location: 'London', start: '2021-01', current: true, details: 'Built a research prototype.' },
      ],
      educationHistory: [{ school: 'University of Oxford', degree: 'M.S.', fieldOfStudy: 'Statistics', start: '2017-09', end: '2019-06', gpa: '3.8/4.0' }, { school: 'Example College', degree: 'B.S.', fieldOfStudy: 'Mathematics', start: '2013-09', end: '2017-06', gpa: '3.5/4.0' }],
    });
    await ext.evaluate(async (p) => chrome.storage.local.set({ profile: p }), prof);
    try {
      const p = await open('https://acme.wd5.myworkdayjobs.com/en-US/careers/job/New-York-NY/ML-Engineer_123/apply/myExperience');
      const r = await bridge(p, () => window.jobCopilot.autofill());
      const v = await p.evaluate(() => {
        const q = (s) => [...document.querySelectorAll(s)].map((e) => (e.type === 'checkbox' ? e.checked : e.value || e.textContent));
        return {
          titles: q('[id$="--jobTitle"]'),
          companies: q('[id$="--companyName"]'),
          current: q('[id$="--currentlyWorkHere"]'),
          startMonth: q('#we-list [id$="--startDate-dateSectionMonth-input"]'),
          startYear: q('#we-list [id$="--startDate-dateSectionYear-input"]'),
          endYear: q('#we-list [id$="--endDate-dateSectionYear-input"]'),
          eduStart: q('#ed-list [id$="--startDate-dateSectionYear-input"]'),
          eduEnd: q('#ed-list [id$="--endDate-dateSectionYear-input"]'),
          gpa: q('#ed-list [id$="--gpa"]'),
          gpaScale: q('#ed-list [id$="--gpaScale"]'),
          desc: q('[id$="--roleDescription"]'),
          schools: q('[id$="--schoolName"]'),
          degrees: q('[id$="--degree"]'),
          fields: q('[id$="--fieldOfStudy"]'),
          skills: q('#skill-pills li'),
          langs: q('[id$="--language"]'),
          native: q('[id$="--native"]'),
          levels: [...document.querySelectorAll('.lang')].map((d) => [...d.querySelectorAll('button')].slice(1).map((b) => b.textContent)),
          web: document.getElementById('web').value,
        };
      });
      const msg = JSON.stringify({ v, needsInput: r.needsInput });
      assert.deepEqual(v.titles, ['Senior Data Scientist', 'Data Analyst', 'Research Fellow'], msg);
      assert.deepEqual(v.companies, ['Acme Robotics', 'Beta Corp', 'Gamma Lab'], msg);
      assert.deepEqual(v.current, [true, false, true], msg);
      assert.deepEqual(v.startMonth, ['03', '07', '01'], msg);
      assert.deepEqual(v.startYear, ['2022', '2019', '2021'], msg);
      assert.deepEqual(v.endYear, ['', '2022', ''], msg);
      assert.match(v.desc[0], /forecasting/);
      assert.match(v.desc[2], /research prototype/);
      assert.deepEqual(v.eduStart, ['2017', '2013'], msg);
      assert.deepEqual(v.eduEnd, ['2019', '2017'], msg);
      assert.deepEqual(v.gpa, ['3.8', '3.5'], msg);
      assert.deepEqual(v.gpaScale, ['4.0', '4.0'], msg);
      assert.deepEqual(v.schools, ['University of Oxford', 'Example College'], msg);
      assert.deepEqual(v.degrees, ['Masters', 'Bachelors'], msg);
      assert.deepEqual(v.langs, ['English', 'Spanish'], msg);
      assert.deepEqual(v.native, [true, false], msg);
      assert.deepEqual(v.levels, [Array(5).fill('5 - Fluent'), Array(5).fill('3 - Intermediate')], msg);
      assert.deepEqual(v.fields, ['Statistics', 'Mathematics'], msg);
      assert.deepEqual(v.skills, ['Python (Programming Language)', 'SQL'], msg);
      assert.equal(v.web, '');
      // A site may restore entries in a different order from the saved profile.
      await p.evaluate(() => {
        const list = document.getElementById('we-list');
        list.prepend(list.children[1]);
        list.firstElementChild.querySelector('textarea').value = '';
      });
      await bridge(p, () => window.jobCopilot.autofill());
      assert.deepEqual(await p.locator('#we-list [name="companyName"]').evaluateAll(nodes => nodes.map(node => node.value)), ['Beta Corp', 'Acme Robotics', 'Gamma Lab']);
      assert.match(await p.locator('#we-list textarea').first().inputValue(), /Dashboards/);
      assert.equal(await p.locator('#ed-list > div').count(), 2);

    } finally {
      await ext.evaluate(async (p) => chrome.storage.local.set({ profile: p }), saved);
    }
  });

  await check('ZipRecruiter 1-Click Apply: you click it, the pop-up is filled (not the header search), no exit prompt, Continue left to you', async () => {
    const p = await open('https://www.ziprecruiter.com/jobs/v2/test-1click');
    await p.click('#oneclick');
    await p.waitForFunction(() => document.getElementById('s3') && document.getElementById('s3').textContent === 'Yes' && document.getElementById('s4').textContent !== 'Select', null, { timeout: 25000 });
    const v = await p.evaluate(() => ({ spon: s4.textContent, li: s1.value, search: hs.value, searchFlag: hs.hasAttribute('data-jc-needs-input'), exit: window.__exit }));
    assert.deepEqual(v, { spon: 'No', li: 'https://www.linkedin.com/in/ada', search: '', searchFlag: false, exit: false });
    await p.waitForTimeout(7000);
    assert.equal(await p.evaluate(() => window.__submitted), false);
  });

  await check('AI retry: questions appear on a dynamic form and only remaining answers go to the chosen model', async () => {
    const saved = await ext.evaluate(() => chrome.storage.local.get(['profile', 'settings', 'gemmaUsage', 'zaiUsage', '__testNanoReply']));
    let page, panel, opts, client, session, evaluateOffscreen;
    try {
      await ext.evaluate(async (s) => {
        const llm = { provider: 'gemma', model: 'gemma-4-26b-a4b-it', apiKey: 'test-key-only', limits: { rpd: 0 } };
        await chrome.storage.local.set({ profile: { ...s.profile, answers: [], experience: [{ title: 'Engineer', company: 'Acme', current: true, description: 'Built a Python forecasting project.' }] }, settings: { ...s.settings, llm, aiCheck: false, aiAnswer: true, autoNext: false } });
        await chrome.storage.local.remove(['gemmaUsage', 'zaiUsage', '__testNanoReply']);
      }, saved);
      // Start the offscreen document while the cap is closed, then simulate Google and Nano locally.
      const ping = await ext.evaluate(() => chrome.runtime.sendMessage({ type: 'jc:llm-test' }));
      assert.equal(ping.ok, false);
      client = await context.newCDPSession(ext);
      const targets = (await client.send('Target.getTargets')).targetInfos;
      const target = targets.find((t) => t.url === `chrome-extension://${extId}/offscreen/nano.html`);
      assert.ok(target);
      session = (await client.send('Target.attachToTarget', { targetId: target.targetId, flatten: false })).sessionId;
      let sequence = 0;
      evaluateOffscreen = (expression) => new Promise((resolve, reject) => {
        const id = ++sequence;
        const listener = ({ sessionId, message }) => {
          if (sessionId !== session) return;
          const r = JSON.parse(message);
          if (r.id !== id) return;
          clearTimeout(timer);
          client.off('Target.receivedMessageFromTarget', listener);
          if (r.error || r.result?.exceptionDetails) reject(new Error(JSON.stringify(r)));
          else resolve(r.result.result.value);
        };
        const timer = setTimeout(() => { client.off('Target.receivedMessageFromTarget', listener); reject(new Error('offscreen test timed out')); }, 10000);
        client.on('Target.receivedMessageFromTarget', listener);
        client.send('Target.sendMessageToTarget', { sessionId: session, message: JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }) }).catch((e) => { clearTimeout(timer); client.off('Target.receivedMessageFromTarget', listener); reject(e); });
      });
      await evaluateOffscreen(`globalThis.retryOriginalFetch = fetch; globalThis.retryOriginalNano = Object.getOwnPropertyDescriptor(globalThis, 'LanguageModel'); globalThis.retryCalls = [];
        globalThis.questionsForRetry = prompt => JSON.parse(prompt.split('Questions:\\n').at(-1));
        Object.defineProperty(globalThis, 'LanguageModel', { configurable: true, value: { availability: async () => 'available', create: async () => ({ prompt: async (text) => { const qs = questionsForRetry(text); retryCalls.push({ provider: 'nano', questions: qs.map(q => q.question) }); return JSON.stringify({ answers: Object.fromEntries(qs.map(q => [q.id, q.question.includes('Python') ? 'I built a Python forecasting project.' : 'ASK_ME'])) }); }, destroy() {} }) } });
        globalThis.fetch = async (url, init) => { const prompt = JSON.parse(init.body).contents[0].parts[0].text; const qs = questionsForRetry(prompt); retryCalls.push({ provider: url.includes('31b') ? '31b' : '26b', questions: qs.map(q => q.question), evidence: prompt.includes('Work accomplishments and project evidence') && prompt.includes('Built a Python forecasting project.'), employer: prompt.includes('at InMobi') && prompt.includes('advertising analytics') }); if (url.includes('26b')) return new Response(JSON.stringify({ error: { message: 'Temporarily overloaded' } }), { status: 503 }); return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ answers: Object.fromEntries(qs.map(q => [q.id, 'Yes, I can commute.'])) }) }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10, totalTokenCount: 110 } }), { status: 200 }); }; 'ready'`);
      await ext.evaluate(async () => { const { settings } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, llm: { ...settings.llm, limits: { rpd: 10 } } } }); });
      page = await open('https://www.ziprecruiter.com/jobs/v2/test-ai-retry');
      const tabId = await ext.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, page.url());
      const jobContext = await ext.evaluate(tabId => chrome.runtime.sendMessage({ type: 'jc:job-context', tabId }), tabId);
      assert.equal(jobContext.job.company, 'InMobi');
      assert.match(jobContext.job.description, /advertising analytics/);
      panel = await context.newPage();
      await panel.goto(`chrome-extension://${extId}/popup/popup.html?panel=1&tab=${tabId}`);
      await panel.waitForFunction(() => document.getElementById('page-type').textContent !== '…');
      assert.equal(await panel.locator('#ask').isVisible(), false);
      await page.click('#oneclick');
      await panel.waitForSelector('#ask:not([hidden])', { timeout: 30000 });
      await panel.waitForFunction(() => /Retried technical failures with Gemini Nano/.test(document.getElementById('ask-status').textContent), null, { timeout: 30000 });
      assert.match(await panel.textContent('#ask-status'), /503/);
      assert.equal(await page.inputValue('#s6'), 'I built a Python forecasting project.');
      assert.equal(await page.inputValue('#s5'), '');
      assert.match(await panel.textContent('#ask-count'), /1 AI-eligible/);
      // Headless Chrome has no built-in model; the fixture simulates its availability.
      await panel.evaluate(async () => { nanoAvailability = 'available'; await refreshAsk(true); });
      await panel.selectOption('#ask-model', 'nano');
      await panel.click('#btn-ask-local');
      await panel.waitForFunction(() => /Needs your input/.test(document.getElementById('ask-status').textContent) && !document.getElementById('btn-ask-local').disabled);
      assert.equal(await page.inputValue('#s5'), '', 'ASK_ME remains for the applicant');
      await panel.selectOption('#ask-model', 'gemma:gemma-4-31b-it');
      await panel.click('#btn-ask-local');
      await page.waitForFunction(() => document.getElementById('s5').value === 'Yes, I can commute.', null, { timeout: 20000 });
      await panel.waitForFunction(() => /No AI-eligible questions|0 AI-eligible/.test(document.getElementById('ask-count').textContent));
      const calls = await evaluateOffscreen('retryCalls');
      assert.deepEqual(calls.map((c) => c.provider), ['26b', 'nano', 'nano', '31b']);
      assert.equal(calls[0].evidence, true);
      assert.equal(calls[0].employer, true);
      assert.equal(calls[3].employer, true);
      assert.equal(calls[2].questions.length, 1);
      assert.equal(calls[3].questions.length, 1);
      assert.match(calls[3].questions[0], /San Mateo/);
      const result = await ext.evaluate(async () => chrome.storage.local.get(['settings', 'gemmaUsage']));
      assert.equal(result.settings.llm.model, 'gemma-4-26b-a4b-it', 'one-off retry preserves the default model');
      assert.equal(result.gemmaUsage['gemma-4-26b-a4b-it'].requests, 1);
      assert.equal(result.gemmaUsage['gemma-4-31b-it'].requests, 1);
      assert.equal(await page.evaluate(() => window.__submitted), false);
      const capture = () => ext.evaluate(async tabId => (await chrome.scripting.executeScript({ target: { tabId }, func: () => ({ items: JC.memory.capture(), context: JC.memory.context() }) }))[0].result, tabId);
      const unchanged = await capture();
      assert.equal(unchanged.context.company, 'inmobi');
      assert.ok(!unchanged.items.some(item => /Python project|commuting/i.test(item.question)), 'unedited drafts are not remembered');
      await page.fill('#s6', 'I personally built and deployed the forecasting project.');
      assert.ok((await capture()).items.some(item => item.answer === 'I personally built and deployed the forecasting project.'), 'applicant corrections may be remembered');


      // Configure Z.ai independently and exercise its tracked offscreen request path.
      await panel.close(); panel = null;
      await page.close(); page = null;
      await evaluateOffscreen(`globalThis.zaiCalls = []; globalThis.zaiActive = 0; globalThis.zaiPeak = 0;
        Object.defineProperty(globalThis, 'LanguageModel', { configurable: true, value: { availability: async () => 'unavailable' } });
        globalThis.fetch = async (url, init) => {
          if (url.includes('generativelanguage.googleapis.com')) return new Response(JSON.stringify({ error: { message: 'Temporarily overloaded' } }), { status: 503 });
          if (url !== 'https://api.z.ai/api/paas/v4/chat/completions') throw new Error('Unexpected endpoint: ' + url);
          const body = JSON.parse(init.body); const prompt = body.messages[1].content;
          const questions = prompt.includes('Questions:') ? JSON.parse(prompt.split('Questions:' + String.fromCharCode(10)).at(-1).split('Return only a JSON object matching this schema:')[0].trim()) : [];
          zaiCalls.push({ model: body.model, questions: questions.map(q => q.question), authorized: init.headers.authorization === 'Bearer synthetic-zai-key', format: body.response_format || null });
          zaiActive++; zaiPeak = Math.max(zaiPeak, zaiActive); await new Promise(resolve => setTimeout(resolve, 50)); zaiActive--;
          if (globalThis.zaiRateLimit && body.model === 'glm-4.7-flash') return new Response(JSON.stringify({ error: { code: '1305', message: 'The service may be temporarily overloaded, please try again later' } }), { status: 429, headers: { 'Retry-After': '30' } });
          const content = questions.length ? JSON.stringify({ answers: Object.fromEntries(questions.map(q => [q.id, q.question.includes('Python') ? 'I built a Python forecasting project.' : body.model === 'glm-4.5-flash' ? 'Yes, I can commute.' : 'ASK_ME'])) }) : 'OK';
          return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 2, total_tokens: 14 } }), { status: 200 });
        }; 'ready'`);
      opts = await context.newPage();
      await opts.goto(`chrome-extension://${extId}/options/options.html`);
      await opts.waitForFunction(() => document.getElementById('llm-provider').value === 'gemma');
      await opts.click('#llm-zai summary');
      await opts.fill('#zai-apiKey', 'synthetic-zai-key');
      await opts.check('#zai-auto-fallback');
      await opts.click('#zai-test');
      await opts.waitForFunction(() => /Works/.test(document.getElementById('zai-test-status').textContent));
      await opts.waitForFunction(() => /1 requests today/.test(document.getElementById('zai-usage').textContent));
      const pings = await ext.evaluate(() => Promise.all(['glm-4.7-flash', 'glm-4.5-flash'].map(model => chrome.runtime.sendMessage({ type: 'jc:llm-test', choice: 'zai:' + model }))));
      assert.ok(pings.every(ping => ping.ok), JSON.stringify(pings));
      assert.equal(await evaluateOffscreen('zaiPeak'), 1);
      await opts.close(); opts = null;
      page = await open('https://www.ziprecruiter.com/jobs/v2/test-ai-retry');
      const zaiTabId = await ext.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, page.url());
      panel = await context.newPage();
      await panel.goto(`chrome-extension://${extId}/popup/popup.html?panel=1&tab=${zaiTabId}`);
      await panel.waitForFunction(() => document.getElementById('page-type').textContent !== '…');
      await page.click('#oneclick');
      await panel.waitForFunction(() => /Retried technical failures with glm-4.7-flash/.test(document.getElementById('ask-status').textContent), null, { timeout: 30000 });
      assert.equal(await page.inputValue('#s6'), 'I built a Python forecasting project.');
      assert.equal(await page.inputValue('#s5'), '');
      await panel.selectOption('#ask-model', 'zai:glm-4.5-flash');
      await panel.click('#btn-ask-local');
      await page.waitForFunction(() => document.getElementById('s5').value === 'Yes, I can commute.', null, { timeout: 20000 });
      const zaiCalls = await evaluateOffscreen('zaiCalls');
      assert.equal(zaiCalls.length, 5);
      assert.ok(zaiCalls.every(call => call.authorized && call.format === null));
      assert.deepEqual(zaiCalls.slice(3).map(call => call.model), ['glm-4.7-flash', 'glm-4.5-flash']);
      assert.equal(zaiCalls[4].questions.length, 1);
      assert.match(zaiCalls[4].questions[0], /San Mateo/);
      const zaiResult = await ext.evaluate(() => chrome.storage.local.get(['settings', 'zaiUsage']));
      assert.equal(zaiResult.settings.llm.model, 'gemma-4-26b-a4b-it');
      assert.equal(zaiResult.settings.zaiRetry.autoFallback, true);
      assert.equal(zaiResult.zaiUsage.models['glm-4.7-flash'].requests, 3);
      assert.equal(zaiResult.zaiUsage.models['glm-4.5-flash'].requests, 2);
      assert.equal(zaiResult.zaiUsage.models['glm-4.7-flash'].inputTokens, 36);
      assert.equal(await page.evaluate(() => window.__submitted), false);

      // Selecting the native provider uses the same tracked endpoint and handles throttling.
      opts = await context.newPage();
      await opts.goto(`chrome-extension://${extId}/options/options.html`);
      await opts.waitForFunction(() => document.getElementById('llm-provider').value === 'gemma');
      await opts.selectOption('#llm-provider', 'zai');
      await opts.click('#llm-test');
      await opts.waitForFunction(() => /Works/.test(document.getElementById('llm-status').textContent));
      await evaluateOffscreen('globalThis.zaiRateLimit = true');
      const limited = await ext.evaluate(() => chrome.runtime.sendMessage({ type: 'jc:llm-test' }));
      assert.equal(limited.ok, false);
      assert.match(limited.error, /429/);
      const blocked = await ext.evaluate(() => chrome.runtime.sendMessage({ type: 'jc:llm-test' }));
      assert.equal(blocked.ok, false);
      assert.match(blocked.error, /paused/);
      assert.equal((await evaluateOffscreen('zaiCalls')).length, 7);
      assert.match(limited.error, /1305/);
      await opts.waitForFunction(() => /1305.*overloaded/.test(document.getElementById('zai-usage').textContent));
      await opts.close(); opts = null;
      await panel.close(); panel = null;
      await page.close(); page = null;

      // A new automatic fill uses the other free Flash model during the preferred model's cooldown.
      page = await open('https://www.ziprecruiter.com/jobs/v2/test-ai-retry');
      const alternateTabId = await ext.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, page.url());
      panel = await context.newPage();
      await panel.goto(`chrome-extension://${extId}/popup/popup.html?panel=1&tab=${alternateTabId}`);
      await panel.waitForFunction(() => /glm-4.7-flash.*1305.*glm-4.5-flash available/.test(document.getElementById('zai-status').textContent));
      await page.click('#oneclick');
      await page.waitForFunction(() => document.getElementById('s5')?.value === 'Yes, I can commute.' && document.getElementById('s6')?.value === 'I built a Python forecasting project.', null, { timeout: 20000 });
      await ext.waitForFunction(async tabId => (await chrome.storage.session.get('ai-answer:' + tabId))['ai-answer:' + tabId]?.status === 'done', alternateTabId);
      const alternateState = await ext.evaluate(async tabId => (await chrome.storage.session.get('ai-answer:' + tabId))['ai-answer:' + tabId], alternateTabId);
      assert.equal(alternateState.fallback, 'glm-4.5-flash');
      assert.deepEqual((await evaluateOffscreen('zaiCalls')).slice(7).map(call => call.model), ['glm-4.5-flash']);
      assert.equal(await page.evaluate(() => window.__submitted), false);

    } finally {
      if (evaluateOffscreen) await evaluateOffscreen('globalThis.fetch = retryOriginalFetch; if (retryOriginalNano) Object.defineProperty(globalThis, "LanguageModel", retryOriginalNano); else delete globalThis.LanguageModel; delete globalThis.retryCalls; delete globalThis.zaiRateLimit; delete globalThis.zaiCalls; if (session) { session.destroy(); session = null; } true').catch(() => {});
      if (session) await client.send('Target.detachFromTarget', { sessionId: session }).catch(() => {});
      if (client) await client.detach().catch(() => {});
      if (opts) await opts.close();
      if (panel) await panel.close();
      if (page) await page.close();
      await ext.evaluate(async (s) => {
        await chrome.storage.local.set({ profile: s.profile, settings: s.settings || {} });
        for (const key of ['gemmaUsage', 'zaiUsage', '__testNanoReply']) if (s[key] === undefined) await chrome.storage.local.remove(key); else await chrome.storage.local.set({ [key]: s[key] });
      }, saved);
    }
  });

  await check('on-device AI answers open questions by itself (never salary), and the page then waits for you', async () => {
    await ext.evaluate(() => chrome.storage.local.set({ __testNanoReply: 'BY_LABEL:' + JSON.stringify({ commuting: 'Yes, I can commute to San Mateo.', salary: '$200,000' }) }));
    try {
      const url = 'https://careers.acme-robotics.example/apply/ai-questions';
      const p = await open(url);
      const tid = await ext.evaluate(async (url) => {
        const [t] = await chrome.tabs.query({ url });
        await chrome.storage.session.set({ ['applying:' + t.id]: { at: Date.now(), key: 'test-ai', title: 'Engineer' } });
        chrome.tabs.reload(t.id);
        return t.id;
      }, url);
      await p.waitForFunction(() => document.getElementById('cm') && document.getElementById('cm').value.includes('San Mateo'), null, { timeout: 30000 });
      assert.notEqual(await p.evaluate(() => sal.value), '$200,000'); // salary: your profile's value or you, never the AI
      await p.waitForTimeout(6000);
      assert.equal(await p.evaluate(() => window.__next), false);
      const fill = await ext.evaluate(async (k) => (await chrome.storage.session.get(k))[k], 'fill:' + tid);
      assert.ok(fill.filled.some((f) => f.source === 'ai' && /San Mateo/.test(f.value)), JSON.stringify(fill.filled));
    } finally {
      await ext.evaluate(() => chrome.storage.local.remove('__testNanoReply'));
    }
  });

  await check('on-device answer check: an answer it calls wrong is outlined and marked for the side panel, nothing changed', async () => {
    const saved = await ext.evaluate(async () => chrome.storage.local.get(['profile', 'resumeText']));
    await ext.evaluate(async (s) => chrome.storage.local.set({ resumeText: 'Ada Lovelace\nSoftware engineer. Built analytics services in Python on AWS.\n' + 'Shipped dashboards. '.repeat(30), __testNanoReply: 'VERDICTS:' + JSON.stringify({ 'python or java': 'wrong' }) }), saved);
    try {
      const url = 'https://acme.wd5.myworkdayjobs.com/en-US/careers/job/New-York-NY/ML-Engineer_123/apply/questions?v=2';
      const p = await open(url);
      await bridge(p, () => window.jobCopilot.autofill());
      const tid = await ext.evaluate(async (url) => (await chrome.tabs.query({ url })).at(0)?.id, url);
      const flags = await ext.evaluate(async (k) => {
        for (let i = 0; i < 40; i++) {
          const f = ((await chrome.storage.session.get(k))[k] || {}).flags || {};
          if (Object.keys(f).length) return f;
          await new Promise((r) => setTimeout(r, 250));
        }
        return {};
      }, 'fill:' + tid);
      assert.deepEqual(Object.values(flags), ['wrong'], JSON.stringify(flags));
      const v = await p.evaluate(() => ({ yes: q1y.checked, outline: q1y.closest('fieldset').style.outline }));
      assert.equal(v.yes, true); // not changed
      assert.match(v.outline, /220, 38, 38|#dc2626/);
    } finally {
      await ext.evaluate(async (s) => { await chrome.storage.local.remove('__testNanoReply'); await chrome.storage.local.set({ resumeText: s.resumeText || '' }); }, saved);
    }
  });

  await check('Gem-style form: labels that are just text above the box, name-less radios, unlabelled resume drop zone', async () => {
    const p = await open('https://jobs.gem.com/acme/test-job');
    const d = await bridge(p, () => window.jobCopilot.detect());
    assert.equal(d.pageType, 'application', JSON.stringify(d));
    const scan = await bridge(p, () => window.jobCopilot.scanForm());
    const labels = scan.fields.map((f) => [f.label, f.profileKey || null, f.type]);
    assert.ok(labels.some(([l, k]) => l === 'First name' && k === 'firstName'), JSON.stringify(labels));
    const auth = scan.fields.find((f) => /authorized/i.test(f.label));
    assert.ok(auth && auth.type === 'radio' && auth.options.join('|') === 'Yes|No', JSON.stringify(labels));
    // Plain autofill (the popup's): the bridge only writes on known job sites.
    const tid = await ext.evaluate(async (url) => (await chrome.tabs.query({ url })).at(0)?.id, p.url());
    const r = await ext.evaluate(async (tabId) => chrome.runtime.sendMessage({ type: 'jc:popup', tabId, cmd: 'autofill', payload: {} }), tid);
    const v = await p.evaluate(() => {
      const q = (t) => document.querySelector(`[data-t="${t}"]`);
      return { fn: q('fn').value, ln: q('ln').value, em: q('em').value, ph: q('ph').value, li: q('li').value, cv: q('cv').files.length, yes: document.getElementById('r-yes').checked, submitted: window.__submitted };
    });
    assert.deepEqual(v, { fn: 'Ada', ln: 'Lovelace', em: 'ada@example.com', ph: '+1 555 0100', li: 'https://www.linkedin.com/in/ada', cv: 1, yes: true, submitted: false }, JSON.stringify(r.needsInput));
    assert.ok(r.needsInput.some((f) => /motivated/i.test(f.label)));
  });

  await check('dropdowns: type-to-search location ignores another open menu; long virtual list is scrolled; "Upload a file" under Resume/CV', async () => {
    const saved = await ext.evaluate(async () => (await chrome.storage.local.get('profile')).profile);
    await ext.evaluate(async (p) => chrome.storage.local.set({ profile: Object.assign({}, p, { education: Object.assign({}, p.education, { degree: 'M.S.' }) }) }), saved);
    try {
      const p = await open('https://job-boards.greenhouse.io/acme/jobs/dropdowns');
      const r = await bridge(p, () => window.jobCopilot.autofill());
      const v = await p.evaluate(() => ({ loc: loc.value, deg: deg.textContent, up: up.files.length }));
      if (process.env.DEBUG) console.log(await p.evaluate(() => JSON.stringify(window.__locLog)));
      assert.deepEqual(v, { loc: 'London, England, United Kingdom', deg: "Master's Degree", up: 1 }, JSON.stringify(v) + JSON.stringify(r.needsInput.map((f) => f.label + ": " + f.reason)));
      assert.ok(!r.needsInput.some((f) => /location|degree|upload/i.test(f.label)), JSON.stringify(r.needsInput));
    } finally {
      await ext.evaluate(async (p) => chrome.storage.local.set({ profile: p }), saved);
    }
  });

  await check('skills picker: job-description skills first, resume-backed skills added, picker names remembered', async () => {
    const saved = await ext.evaluate(async () => chrome.storage.local.get(['profile', 'resumeText', 'skillMemory']));
    await ext.evaluate(async (s) => chrome.storage.local.set({ profile: Object.assign({}, s.profile, { work: Object.assign({}, s.profile.work, { skills: 'Rust, SQL, Python' }), experience: [], educationHistory: [] }), resumeText: 'Built recommendation models with PyTorch and Python.' + ' Shipped things.'.repeat(30), skillMemory: {} }), saved);
    try {
      const url = 'https://acme.wd5.myworkdayjobs.com/en-US/careers/job/New-York-NY/ML-Engineer_123/apply/myExperience?v=skills';
      const p = await open(url);
      await ext.evaluate(async (url) => {
        const [t] = await chrome.tabs.query({ url });
        await chrome.storage.session.set({ ['applying:' + t.id]: { at: Date.now(), key: 'test-skills', title: 'ML Engineer', description: 'Requirements: strong Python and PyTorch. Kubernetes is a plus.' } });
      }, url);
      await bridge(p, () => window.jobCopilot.autofill());
      const pills = await p.evaluate(() => [...document.querySelectorAll('#skill-pills li')].map((e) => e.textContent));
      assert.deepEqual(pills.slice(0, 2), ['Python (Programming Language)', 'PyTorch'], JSON.stringify(pills)); // JD first, PyTorch from the resume
      assert.ok(!pills.includes('Kubernetes')); // the JD wants it, the resume doesn't show it
      assert.ok(pills.includes('SQL'));
      const mem = await ext.evaluate(async () => (await chrome.storage.local.get('skillMemory')).skillMemory);
      assert.equal(mem.names.python, 'Python (Programming Language)');
    } finally {
      await ext.evaluate(async (s) => chrome.storage.local.set({ profile: s.profile, resumeText: s.resumeText || '', skillMemory: s.skillMemory || {} }), saved);
    }
  });

  await check('tailored draft: written from the profile, edited, approved; autofill attaches its PDF and fills the letter', async () => {
    const saved = await ext.evaluate(async () => chrome.storage.local.get(['profile', 'drafts']));
    const prof = Object.assign({}, saved.profile, {
      experience: [{ title: 'Senior Data Scientist', company: 'Acme Robotics', start: '2022-03', end: '', current: true, description: '• Built forecasting models that cut stockouts 18%.', details: 'Owned the demand-forecasting platform on Kubernetes, serving 40 warehouses.' }],
    });
    const reply = JSON.stringify({ summary: 'Engineer who ships forecasting systems.', experience: [{ job: 0, bullets: ['Ran forecasting on Kubernetes for 40 warehouses', 'Cut stockouts 18% with forecasting models'] }], skills: ['Kubernetes'], coverLetter: 'Dear Acme Team,\n\nI build forecasting systems on Kubernetes.\n\nAda Lovelace', notes: ['Check the cover letter tone.'] });
    await ext.evaluate(async (a) => chrome.storage.local.set({ profile: a.prof, __testNanoReply: a.reply }), { prof, reply });
    try {
      const g = await open('https://job-boards.greenhouse.io/draftco/jobs/1');
      const tid = await ext.evaluate(async (url) => (await chrome.tabs.query({ url })).at(0)?.id, g.url());
      await bridge(g, () => window.jobCopilot.autofill());
      assert.equal(await g.evaluate(() => resume.files[0].name), 'ada-resume.pdf');
      const pg = await context.newPage();
      await pg.goto(`chrome-extension://${extId}/draft/draft.html?tab=${tid}`);
      await pg.waitForFunction(() => !document.getElementById('btn-generate').disabled);
      assert.equal(await pg.isChecked('#make-letter'), true);
      await pg.click('#btn-generate');
      await pg.waitForSelector('#draft:not([hidden]) #experience textarea', { timeout: 20000 }).catch(async (e) => { throw new Error('status: ' + (await pg.textContent('#status')) + ' / model: ' + (await pg.textContent('#model'))); });
      assert.match(await pg.inputValue('#experience textarea'), /40 warehouses/);
      assert.match(await pg.textContent('#warnings'), /cover letter tone/);
      await pg.fill('#summary', 'Engineer who ships forecasting systems at scale.');
      await pg.click('#btn-approve');
      await pg.waitForFunction(() => /Approved/.test(document.getElementById('approved').textContent));
      const drafts = await ext.evaluate(async () => (await chrome.storage.local.get('drafts')).drafts);
      const d = Object.values(drafts).find((x) => x.status === 'approved' && x.summary.includes('at scale'));
      assert.ok(d && d.files && d.files.resume && d.files.coverLetter, JSON.stringify(Object.keys(drafts)));
      const r = await ext.evaluate(async (tabId) => chrome.runtime.sendMessage({ type: 'jc:popup', tabId, cmd: 'autofill', payload: {} }), tid);
      const v = await g.evaluate(() => ({ cv: resume.files[0] && resume.files[0].name, cl: cl.value }));
      assert.equal(v.cv, d.files.resume.name, JSON.stringify(r.needsInput));
      assert.match(v.cl, /^Dear Acme Team,/);
      // Clear the combined draft and check that cover-letter-only approval leaves the base resume intact.
      await pg.click('#btn-clear');
      await pg.waitForFunction(() => document.getElementById('draft').hidden);
      await g.reload();
      await g.waitForFunction(() => !!window.jobCopilot);
      await pg.uncheck('#make-resume');
      await pg.click('#btn-generate');
      await pg.waitForSelector('#draft:not([hidden]) #letter');
      assert.equal(await pg.locator('#summary-card').isVisible(), false);
      await pg.click('#btn-approve');
      await pg.waitForFunction(() => /Approved/.test(document.getElementById('approved').textContent));
      const onlyLetter = await ext.evaluate(async (key) => (await chrome.storage.local.get('drafts')).drafts[key], d.key);
      assert.equal(onlyLetter.files.resume, undefined);
      assert.ok(onlyLetter.files.coverLetter);
      await ext.evaluate(async (tabId) => chrome.runtime.sendMessage({ type: 'jc:popup', tabId, cmd: 'autofill', payload: {} }), tid);
      assert.equal(await g.evaluate(() => resume.files[0].name), 'ada-resume.pdf');
      assert.match(await g.inputValue('#cl'), /^Dear Acme Team,/);
      await pg.close();
    } finally {
      await ext.evaluate(async (s) => { await chrome.storage.local.remove('__testNanoReply'); await chrome.storage.local.set({ profile: s.profile, drafts: s.drafts || {} }); }, saved);
    }
  });

  await check('local document draft: cover letter only works with no language model, and approval autofills', async () => {
    const saved = await ext.evaluate(async () => chrome.storage.local.get(['settings', 'drafts']));
    await ext.reload();
    await ext.selectOption('#llm-provider', 'rules');
    await ext.waitForFunction(async () => (await chrome.storage.local.get('settings')).settings?.llm?.provider === 'rules');
    await ext.click('#llm-test');
    await ext.waitForFunction(() => /Local rules ready/.test(document.getElementById('llm-status').textContent));
    await ext.evaluate(async () => chrome.storage.local.set({ drafts: {} }));
    try {
      const g = await open('https://job-boards.greenhouse.io/draftco/jobs/1');
      const tid = await ext.evaluate(async (url) => (await chrome.tabs.query({ url })).at(-1)?.id, g.url());
      const pg = await context.newPage();
      await pg.goto(`chrome-extension://${extId}/draft/draft.html?tab=${tid}`);
      await pg.waitForFunction(() => !document.getElementById('btn-generate').disabled);
      assert.match(await pg.textContent('#model'), /Local profile/);
      assert.equal(await pg.isChecked('#make-letter'), true);
      await pg.uncheck('#make-resume');
      await pg.click('#btn-generate');
      await pg.waitForSelector('#draft:not([hidden]) #letter');
      assert.match(await pg.inputValue('#letter'), /Ada Lovelace/);
      await pg.click('#btn-approve');
      await pg.waitForFunction(() => /Approved and autofilled/.test(document.getElementById('status').textContent));
      const files = await g.evaluate(() => ({ cv: resume.files[0].name, letter: cl.value }));
      assert.equal(files.cv, 'ada-resume.pdf');
      assert.match(files.letter, /Ada Lovelace/);
      await pg.close();
      await g.close();
    } finally {
      await ext.evaluate(async (s) => chrome.storage.local.set({ settings: s.settings || {}, drafts: s.drafts || {} }), saved);
    }
  });

  await check('document editing: local preview, editable LaTeX exports and no-model preparation', async () => {
    const saved = await ext.evaluate(() => chrome.storage.local.get(['profile', 'settings', 'drafts', 'gemmaUsage']));
    try {
      await ext.evaluate(async (s) => {
        const profile = globalThis.JC.normalizeProfile({ ...s.profile, experience: [{ title: 'Data Scientist', company: 'Acme', current: true, start: '2022-01', description: 'Improved forecasting by 18%.' }], summary: 'Data scientist.', work: { ...s.profile.work, skills: 'Python, SQL' } });
        await chrome.storage.local.set({ profile, drafts: {}, settings: { ...s.settings, llm: { provider: 'gemma', apiKey: 'test-key-only', model: 'gemma-4-e2b-it', requestsPerDay: 0 } } });
      }, saved);
      const pg = await context.newPage();
      await pg.goto(`chrome-extension://${extId}/draft/draft.html?general=1`);
      await pg.waitForFunction(() => !document.getElementById('btn-template').disabled);
      await pg.check('#make-letter');
      await pg.click('#btn-template');
      await pg.waitForSelector('#draft:not([hidden]) #summary');
      assert.match(await pg.textContent('#status'), /Local template prepared/);
      await pg.fill('#summary', 'Forecasting and R&D engineer — 18% improvement.');
      await pg.fill('#letter', 'Dear team,\n\nMy work includes forecasting and R&D.\n\nAda Lovelace');
      await pg.click('#preview-resume');
      await pg.waitForSelector('#preview-pages:not([hidden]) canvas', { timeout: 15000 }).catch(async () => { throw new Error(await pg.textContent('#preview-status')); });
      assert.match(await pg.textContent('#preview-status'), /Resume · 1 page/);
      assert.ok(await pg.locator('#ats-check').isVisible());
      const atsSummary = await pg.textContent('#ats-summary');
      const recovered = atsSummary.match(/(\d+) of (\d+) resume items recovered/);
      assert.ok(recovered && recovered[1] === recovered[2], atsSummary + ' / ' + await pg.textContent('#ats-findings'));
      assert.match(atsSummary, /Text fits within the page margins/);
      assert.match(await pg.textContent('#ats-text'), /Improved forecasting by 18%/);
      const longResume = await pg.evaluate(async () => {
        const doc = { name: 'Ada Lovelace', contact: ['https://example.com/' + 'W'.repeat(180)], summary: 'Data scientist.', experience: Array.from({ length: 4 }, (_, i) => ({
          heading: `Senior Data Scientist — ${'Very Long Company Name '.repeat(5)}${i}`, meta: 'Very Long Location Name, United States · 2021 – Present',
          bullets: Array.from({ length: 12 }, (_, j) => `Achievement ${i}.${j}: ` + 'Designed scalable forecasting systems that supported reliable data analytics and reporting. '.repeat(3).trim()),
        })), education: [], skills: ['Python', 'SQL'], languages: '' };
        const pdfjs = await import('../vendor/pdfjs/pdf.min.mjs');
        pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('vendor/pdfjs/pdf.worker.min.mjs');
        const loading = pdfjs.getDocument({ data: JC.pdf.resume(doc), isEvalSupported: false, useSystemFonts: true, useWasm: false });
        try {
          const pdf = await loading.promise;
          const pages = [];
          for (let i = 1; i <= pdf.numPages; i++) {
            const page = await pdf.getPage(i);
            pages.push({ bounds: page.view, items: (await page.getTextContent()).items });
          }
          return { pages: pdf.numPages, ...JC.ats.check({ doc, pages }) };
        } finally { await loading.destroy(); }
      });
      assert.ok(longResume.pages > 1);
      assert.deepEqual(longResume.missing, []);
      assert.deepEqual(longResume.overflow, []);

      const nonwhite = await pg.locator('#preview-pages canvas').first().evaluate((canvas) => {
        const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
        return pixels.some((value, i) => i % 4 !== 3 && value < 200);
      });
      assert.ok(nonwhite, 'rendered PDF contains visible text');
      await pg.click('#preview-letter');
      await pg.waitForFunction(() => /Cover letter · 1 page/.test(document.getElementById('preview-status').textContent));
      await pg.click('#btn-approve');
      await pg.waitForFunction(() => /Approved/.test(document.getElementById('approved').textContent));
      const stored = await ext.evaluate(async () => chrome.storage.local.get(['drafts', 'gemmaUsage']));
      const approved = stored.drafts.general;
      assert.equal(approved.status, 'approved');
      assert.equal(approved.model, 'rules');
      assert.ok(approved.files.resume && approved.files.coverLetter);
      assert.match(approved.sources.resume, /Forecasting and R\\&D engineer/);
      assert.match(approved.sources.coverLetter, /My work includes forecasting and R\\&D/);
      assert.deepEqual(stored.gemmaUsage, saved.gemmaUsage, 'no Gemma usage on local template preparation');
      for (const [button, kind] of [['#btn-resume-tex', 'resume'], ['#btn-letter-tex', 'coverLetter']]) {
        const pending = pg.waitForEvent('download');
        await pg.click(button);
        const download = await pending;
        assert.match(download.suggestedFilename(), /\.tex$/);
        assert.equal(readFileSync(await download.path(), 'utf8'), approved.sources[kind]);
      }
      const pending = pg.waitForEvent('download');
      await pg.click('#btn-resume');
      const download = await pending;
      assert.equal(readFileSync(await download.path()).toString('base64'), approved.files.resume.dataBase64);
      await pg.close();
    } finally {
      await ext.evaluate(async (s) => {
        await chrome.storage.local.set({ profile: s.profile, settings: s.settings || {}, drafts: s.drafts || {} });
        if (s.gemmaUsage) await chrome.storage.local.set({ gemmaUsage: s.gemmaUsage });
        else await chrome.storage.local.remove('gemmaUsage');
      }, saved);
    }
  });

  await check('Gemma usage: options show actual usage, settings preserve the quota and the daily cap blocks further calls', async () => {
    const saved = await ext.evaluate(async () => chrome.storage.local.get(['settings', 'gemmaUsage', 'drafts']));
    const opts = await context.newPage();
    let cdp, session, evaluateOffscreen;
    try {
      await ext.evaluate(async () => chrome.storage.local.remove('gemmaUsage'));
      await opts.goto(`chrome-extension://${extId}/options/options.html`);
      await opts.selectOption('#llm-provider', 'gemma');
      await opts.fill('#gemma-apiKey', 'test-key-only');
      // Start the offscreen document with a zero cap; no network request is allowed.
      await opts.fill('#gemma-rpd', '0');
      await opts.click('#llm-test');
      await opts.waitForFunction(() => !document.getElementById('llm-test').disabled && /Works|Didn't work/.test(document.getElementById('llm-status').textContent));
      assert.match(await opts.textContent('#llm-status'), /Daily request cap reached/);

      // Offscreen extension documents are not intercepted by Playwright's page routes.
      // Attach to that document and substitute its fetch before allowing a request.
      cdp = await context.newCDPSession(opts);
      const targets = (await cdp.send('Target.getTargets')).targetInfos;
      const target = targets.find((t) => t.url === `chrome-extension://${extId}/offscreen/nano.html`);
      assert.ok(target, 'Gemma uses the extension offscreen document');
      session = (await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: false })).sessionId;
      let nextId = 0;
      evaluateOffscreen = (expression) => new Promise((resolve, reject) => {
        const id = ++nextId;
        const timeout = setTimeout(() => {
          cdp.off('Target.receivedMessageFromTarget', onResponse);
          reject(new Error('Timed out evaluating the offscreen test fixture'));
        }, 10000);
        const onResponse = ({ sessionId, message }) => {
          if (sessionId !== session) return;
          const response = JSON.parse(message);
          if (response.id !== id) return;
          clearTimeout(timeout);
          cdp.off('Target.receivedMessageFromTarget', onResponse);
          if (response.error || response.result?.exceptionDetails) reject(new Error(JSON.stringify(response)));
          else resolve(response.result.result.value);
        };
        cdp.on('Target.receivedMessageFromTarget', onResponse);
        cdp.send('Target.sendMessageToTarget', { sessionId: session, message: JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }) }).catch((error) => {
          clearTimeout(timeout);
          cdp.off('Target.receivedMessageFromTarget', onResponse);
          reject(error);
        });
      });
      await evaluateOffscreen(`globalThis.originalGemmaFetch = globalThis.fetch; globalThis.gemmaTestCalls = []; globalThis.fetch = async (url) => {
        globalThis.gemmaTestCalls.push(url);
        return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'OK' }] } }], usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 2, totalTokenCount: 42 } }), { status: 200 });
      }; 'ready'`);
      await opts.fill('#gemma-rpd', '1');
      await opts.click('#llm-test');
      await opts.waitForFunction(() => !document.getElementById('llm-test').disabled && /Works|Didn't work/.test(document.getElementById('llm-status').textContent));
      assert.match(await opts.textContent('#llm-status'), /Works/);
      const calls = await evaluateOffscreen('gemmaTestCalls');
      assert.equal(calls.length, 1);
      assert.match(calls[0], /gemma-4-26b-a4b-it:generateContent$/);
      await opts.waitForFunction(() => /1 \/ 1 requests today/.test(document.getElementById('gemma-usage').textContent));
      assert.match(await opts.textContent('#gemma-usage'), /40 input tokens/);
      await opts.uncheck('#aiCheck');
      await opts.waitForFunction(async () => (await chrome.storage.local.get('settings')).settings?.aiCheck === false);
      const config = await opts.evaluate(async () => (await chrome.storage.local.get('settings')).settings.llm);
      assert.equal(config.provider, 'gemma');
      assert.equal(config.limits.rpd, 1);
      await opts.reload();
      await opts.waitForFunction(() => /1 \/ 1 requests today/.test(document.getElementById('gemma-usage').textContent));
      await opts.click('#llm-test');
      await opts.waitForFunction(() => /Daily request cap reached/.test(document.getElementById('llm-status').textContent));
      assert.equal((await evaluateOffscreen('gemmaTestCalls')).length, 1, 'blocked request must not reach Google');
      const application = await open('https://job-boards.greenhouse.io/draftco/jobs/1');
      const tabId = await ext.evaluate(async (url) => (await chrome.tabs.query({ url })).at(-1)?.id, application.url());
      const panel = await context.newPage();
      await panel.goto(`chrome-extension://${extId}/popup/popup.html?tab=${tabId}`);
      await panel.waitForFunction(() => /1 \/ 1 requests today.*Daily request cap reached/.test(document.getElementById('gemma-status').textContent));
      await panel.close();
      const draftPage = await context.newPage();
      await draftPage.goto(`chrome-extension://${extId}/draft/draft.html?tab=${tabId}`);
      await draftPage.waitForFunction(() => !document.getElementById('btn-generate').disabled);
      await draftPage.uncheck('#make-resume');
      await draftPage.click('#btn-generate');
      await draftPage.waitForSelector('#draft:not([hidden]) #letter');
      assert.match(await draftPage.textContent('#warnings'), /Daily request cap reached/);
      assert.match(await draftPage.inputValue('#letter'), /Ada Lovelace/);
      assert.equal((await evaluateOffscreen('gemmaTestCalls')).length, 1, 'template fallback must not call a paid model');
      await draftPage.close();
      await application.close();
      await opts.selectOption('#gemma-model', 'gemma-4-31b-it');
      await opts.click('#llm-test');
      await opts.waitForFunction(() => /Works/.test(document.getElementById('llm-status').textContent));
      const finalCalls = await evaluateOffscreen('gemmaTestCalls');
      assert.equal(finalCalls.length, 2);
      assert.match(finalCalls[1], /gemma-4-31b-it:generateContent$/);
    } finally {
      if (evaluateOffscreen) await evaluateOffscreen('if (globalThis.originalGemmaFetch) { globalThis.fetch = globalThis.originalGemmaFetch; delete globalThis.originalGemmaFetch; delete globalThis.gemmaTestCalls; } true').catch(() => {});
      if (session) await cdp.send('Target.detachFromTarget', { sessionId: session }).catch(() => {});
      if (cdp) await cdp.detach().catch(() => {});
      await opts.close();
      await ext.evaluate(async (s) => {
        await chrome.storage.local.set({ settings: s.settings || {}, drafts: s.drafts || {} });
        if (s.gemmaUsage) await chrome.storage.local.set({ gemmaUsage: s.gemmaUsage });
        else await chrome.storage.local.remove('gemmaUsage');
      }, saved);
    }
  });

  await check("LinkedIn's newer search page: link-less job cards are all listed; the job pane is read", async () => {
    const p = await open('https://www.linkedin.com/jobs/search-results/?currentJobId=4483723475&keywords=data%20scientist');
    const r = await bridge(p, () => window.jobCopilot.extractJobs());
    const ids = r.jobs.map((j) => j.jobId);
    assert.deepEqual(ids, ['4483723475', '4191961576', '4448124115'], JSON.stringify(r.jobs));
    const pt = r.jobs.find((j) => j.jobId === '4191961576');
    assert.equal(pt.title, 'Data Scientist, Proprietary Research');
    assert.equal(pt.company, 'Point72');
    assert.equal(pt.url, 'https://www.linkedin.com/jobs/view/4191961576/');
    assert.equal(r.jobs[2].easyApply, true);
    const j = await bridge(p, () => window.jobCopilot.extractJob());
    assert.equal(j.job.title, 'Data Scientist, Amazon Ads Marketing Decision Science');
    assert.equal(j.job.company, 'Amazon');
    assert.match(j.job.description, /3\+ years of machine learning/);
  });

  await check('bridge: fillField answers a custom question', async () => {
    const r = await bridge(gh, () => window.jobCopilot.fillField({ label: 'What is your favorite robot?', value: 'Curiosity rover' }));
    assert.equal(r.ok, true, r.error);
    assert.equal(await gh.evaluate(() => q5.value), 'Curiosity rover');
  });
  await check('answer memory: new answers remembered on Submit, reused next time (company-specific only for that company)', async () => {
    await gh.fill('#q6', 'Your robots are the best.');
    await gh.click('#submit');
    await gh.waitForTimeout(800);
    const answers = await ext.evaluate(async () => (await chrome.storage.local.get('profile')).profile.answers);
    const robot = answers.find((a) => a.question === 'What is your favorite robot?');
    const excite = answers.find((a) => a.question === 'What excites you about joining us?');
    assert.deepEqual([robot && robot.answer, robot && robot.scope, robot && robot.source], ['Curiosity rover', 'any', 'remembered']);
    assert.deepEqual([excite && excite.scope, excite && excite.company], ['company', 'acme']);
    assert.ok(!answers.some((a) => /email|phone|first name|salary|gender|veteran/i.test(a.question)), JSON.stringify(answers.map((a) => a.question)));
    assert.equal(answers.filter((a) => a.question === 'Why do you want to work at Acme?').length, 1, 'manual answer not duplicated');

    const other = await open('https://job-boards.greenhouse.io/globex/jobs/77');
    await bridge(other, () => window.jobCopilot.autofill());
    assert.deepEqual(await other.evaluate(() => [q5.value, q6.value]), ['Curiosity rover', '']);
    const again = await open('https://job-boards.greenhouse.io/acme/jobs/124');
    await bridge(again, () => window.jobCopilot.autofill());
    assert.deepEqual(await again.evaluate(() => [q5.value, q6.value]), ['Curiosity rover', 'Your robots are the best.']);
  });
  await check('bridge: attachFile from localhost replaces resume', async () => {
    const r = await gh.evaluate((port) => window.jobCopilot.attachFile({ kind: 'resume', url: `http://127.0.0.1:${port}/tailored-resume.pdf` }), filePort);
    assert.equal(r.ok, true, r.error);
    assert.equal(await gh.evaluate(() => resume.files[0].name), 'tailored-resume.pdf');
  });
  await check('bridge: attachFile refuses non-local URLs', async () => {
    const r = await bridge(gh, () => window.jobCopilot.attachFile({ kind: 'resume', url: 'https://attacker.example/x.pdf' }));
    assert.equal(r.ok, false);
  });
  await check('bridge: last result mirrored for non-awaiting tools', async () => {
    await bridge(gh, () => {
      window.jobCopilot.ping();
    });
    await gh.waitForFunction(() => window.jobCopilot.last && window.jobCopilot.last.version);
  });

  const lever = await open('https://jobs.lever.co/acme');
  await check('lever: extract listings', async () => {
    const r = await bridge(lever, () => window.jobCopilot.extractJobs());
    assert.equal(r.count, 3);
    assert.deepEqual(r.jobs.map((j) => j.title), ['Backend Engineer', 'Data Scientist', 'Product Designer']);
    assert.equal(r.jobs[0].location, 'Remote - US');
    assert.equal(r.jobs[0].remote, true);
  });

  const li = await open('https://www.linkedin.com/jobs/search/?keywords=engineer');
  await check('linkedin: extract cards + open job panel', async () => {
    const r = await bridge(li, () => window.jobCopilot.extractJobs());
    assert.equal(r.count, 2);
    assert.equal(r.jobs[0].title, 'Machine Learning Engineer');
    assert.equal(r.jobs[0].company, 'Globex');
    assert.equal(r.jobs[0].easyApply, true);
    assert.equal(r.jobs[0].url, 'https://www.linkedin.com/jobs/view/4000000001/');
    const j = await bridge(li, () => window.jobCopilot.extractJob());
    assert.equal(j.job.title, 'Machine Learning Engineer');
    assert.equal(j.job.easyApply, true);
  });

  const wd = await open('https://acme.wd5.myworkdayjobs.com/en-US/careers/login');
  await check('workday: login wall detected', async () => {
    const d = await bridge(wd, () => window.jobCopilot.detect());
    assert.equal(d.login.required, true);
    assert.equal(d.login.kind, 'signin');
    assert.ok(d.login.providers.includes('google'));
  });

  const evil = await open('https://evil.example.com/apply');
  await check('untrusted site: bridge autofill refused', async () => {
    const r = await bridge(evil, () => window.jobCopilot.autofill());
    assert.equal(r.ok, false);
    assert.match(r.error, /not a trusted job site/);
    assert.equal(await evil.evaluate(() => fn.value), '');
  });
  await check('untrusted site: forged _origin in payload is ignored', async () => {
    const r = await bridge(evil, () => window.jobCopilot.autofill({ _origin: 'popup' }));
    assert.equal(r.ok, false);
  });
  await check('untrusted site: popup autofill (user click) works', async () => {
    const r = await popupCmd(evil, 'autofill');
    assert.equal(r.ok, true, r.error);
    assert.equal(await evil.evaluate(() => fn.value + ' ' + em.value), 'Ada ada@example.com');
  });

  const embed = await open('https://www.acme-robotics.com/careers');
  await check('iframe embed: detect + autofill reach the Greenhouse frame', async () => {
    await embed.waitForTimeout(500);
    const d = await bridge(embed, () => window.jobCopilot.detect());
    assert.equal(d.pageType, 'application');
    assert.match(d.applicationFrame, /greenhouse/);
    const r = await bridge(embed, () => window.jobCopilot.autofill());
    assert.equal(r.ok, true, r.error);
    assert.ok(r.filledCount >= 8, `filled ${r.filledCount} ${JSON.stringify(r.errors)} skipped=${JSON.stringify(r.skipped.slice(0, 4))}`);
    const frame = embed.frames().find((f) => f.url().includes('greenhouse'));
    assert.equal(await frame.evaluate(() => first_name.value), 'Ada');
  });

  // ---- resume upload -> parse -> review -> edit -> save (options page)
  const resumeTxt = readFileSync(path.join(here, '../fixtures/resumes/classic-us.txt'), 'utf8');
  const resumeHtml = '<html><body style="font:12px Arial;width:7in">' + resumeTxt.split('\n').map((l) => {
    const [a, b] = l.split(/\s{4,}/);
    const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    return b ? `<div style="display:flex;justify-content:space-between"><span>${esc(a)}</span><span>${esc(b)}</span></div>` : `<div>${esc(l) || '&nbsp;'}</div>`;
  }).join('') + '</body></html>';
  const pdfBrowser = await chromium.launch();
  const pdfPage = await pdfBrowser.newPage();
  await pdfPage.setContent(resumeHtml);
  const resumePdf = await pdfPage.pdf({ format: 'Letter' });
  await pdfBrowser.close();

  const readReview = (page) => page.$$eval('.review-row', (rows) => Object.fromEntries(rows.map((r) => [r.querySelector('.review-label').firstChild.textContent.trim(), { value: (r.querySelector('input:not([type=checkbox]), textarea') || {}).value ?? (r.querySelector('ul') || {}).innerText, checked: r.querySelector('input[type=checkbox]').checked }])));

  await check('options: uploading a PDF resume suggests profile fields for review', async () => {
    const errors = [];
    const opt = await context.newPage();
    opt.on('pageerror', (e) => errors.push(e.message));
    opt.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await opt.goto(`chrome-extension://${extId}/options/options.html`);
    await opt.evaluate(async () => {
      const p = globalThis.JC.emptyProfile();
      p.personal.firstName = 'Janet'; // user-entered value must not be overwritten by default
      await chrome.storage.local.set({ profile: p });
    });
    await opt.reload();
    await opt.setInputFiles('#resume-file', { name: 'jane-doe.pdf', mimeType: 'application/pdf', buffer: resumePdf });
    await opt.waitForSelector('.review-row', { timeout: 15000 });
    const rv = await readReview(opt);
    assert.ok(!/\bnull\b/.test(await opt.textContent('#resume-review')), 'no stray "null" text');
    assert.deepEqual(rv['Email'], { value: 'jane.doe@gmail.com', checked: true });
    assert.deepEqual(rv['First name'], { value: 'Jane', checked: false });
    assert.equal(rv['Current / most recent title'].value, 'Senior Software Engineer');
    assert.equal(rv['Current / most recent company'].value, 'Stripe');
    assert.equal(rv['LinkedIn URL'].value, 'https://www.linkedin.com/in/janedoe');
    assert.equal(rv['Degree (e.g. Bachelor of Science)'].value, 'B.S.');
    assert.match(rv['Key skills (comma-separated)'].value, /Kubernetes/);
    assert.equal(rv['Work experience (3)'].checked, true);
    assert.match(rv['Work experience (3)'].value, /Senior Software Engineer at Stripe/);

    // Edit a suggestion, then save.
    const titleRow = opt.locator('.review-row', { hasText: 'Current / most recent title' });
    await titleRow.locator('input:not([type=checkbox])').fill('Staff Software Engineer');
    await opt.getByRole('button', { name: 'Save selected to profile' }).click();
    await opt.waitForSelector('.review .ok');
    const saved = await opt.evaluate(async () => (await chrome.storage.local.get(['profile', 'resume'])));
    assert.equal(saved.profile.work.currentTitle, 'Staff Software Engineer');
    assert.equal(saved.profile.personal.email, 'jane.doe@gmail.com');
    assert.equal(saved.profile.personal.firstName, 'Janet');
    assert.equal(saved.profile.experience.length, 3);
    assert.equal(saved.profile.experience[1].company, 'Dropbox');
    assert.equal(saved.profile.educationHistory[0].fieldOfStudy, 'Computer Science');
    assert.equal(await opt.locator('#experience-list .history-entry').count(), 3);
    assert.equal(saved.resume.name, 'jane-doe.pdf');
    // The editable profile form shows the saved values.
    assert.equal(await opt.inputValue('input[data-section="work"][data-key="currentTitle"]'), 'Staff Software Engineer');
    const [pdf] = await Promise.all([opt.waitForEvent('download'), opt.click('#download-profile-resume')]);
    assert.match(pdf.suggestedFilename(), /Janet-Doe-Resume\.pdf$/);
    assert.equal((await opt.evaluate(async () => (await chrome.storage.local.get('resume')).resume)).name, 'jane-doe.pdf');
    await opt.click('#use-profile-resume');
    await opt.waitForFunction(async () => (await chrome.storage.local.get('resume')).resume?.name === 'Janet-Doe-Resume.pdf');
    const generated = await opt.evaluate(() => chrome.storage.local.get(['resume', 'resumeText']));
    assert.equal(atob(generated.resume.dataBase64).slice(0, 8), '%PDF-1.4');
    assert.match(generated.resumeText, /Janet Doe/);
    assert.match(generated.resumeText, /Stripe/);
    await opt.fill('#summary', 'Updated professional summary for the generated resume.');
    await opt.waitForFunction(async () => (await chrome.storage.local.get('resumeText')).resumeText.includes('Updated professional summary'));
    assert.deepEqual(errors, []);
  });

  await check('options: DOCX resume is read too', async () => {
    const opt = await context.newPage();
    await opt.goto(`chrome-extension://${extId}/options/options.html`);
    await opt.setInputFiles('#resume-file', path.join(here, '../fixtures/resumes/classic-us.docx'));
    await opt.waitForSelector('.review-row', { timeout: 15000 });
    const rv = await readReview(opt);
    assert.equal(rv['Email'].value, 'jane.doe@gmail.com');
    assert.equal(rv['Current / most recent company'].value, 'Stripe');
  });

  // ---- "Read with Claude": the Claude API is mocked; we check what is sent and how replies/errors are handled.
  const claudeCalls = [];
  let claudeReply = null;
  await context.route('https://api.anthropic.com/**', async (route) => {
    const req = route.request();
    claudeCalls.push({ url: req.url(), headers: await req.allHeaders(), body: req.postDataJSON() });
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    return route.fulfill(Object.assign({ contentType: 'application/json', headers: Object.assign({ 'request-id': 'req_test' }, cors) }, claudeReply));
  });
  const claudeJson = {
    personal: { firstName: 'Jane', lastName: 'Doe', email: 'jane.doe@gmail.com', phone: '(415) 555-0134', phoneCountryCode: '', address1: '', city: 'San Francisco', state: 'CA', postalCode: '94105', country: 'United States' },
    links: { linkedin: 'https://www.linkedin.com/in/janedoe', github: 'https://github.com/janedoe', portfolio: '', website: 'https://janedoe.dev', twitter: '' },
    work: { currentTitle: 'Senior Software Engineer', currentCompany: 'Stripe', yearsExperience: '7', skills: 'Go, Python, Kubernetes' },
    education: { school: 'University of California, Berkeley', degree: 'B.S.', fieldOfStudy: 'Computer Science', graduationYear: '2017', gpa: '3.8/4.0' },
    summary: 'Backend engineer with 7 years building distributed systems.',
    notes: ['Years of experience exclude the 2016 internship.'],
  };
  const okReply = (json) => ({ status: 200, body: JSON.stringify({ id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: JSON.stringify(json) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1200, output_tokens: 300 } }) });
  const setClaude = (v) => ext.evaluate((v) => chrome.storage.local.set({ claudeApi: v }), v);

  await check('Claude: reads the PDF via the API and shows results for review', async () => {
    await setClaude({ apiKey: 'sk-ant-test-0000', model: 'claude-haiku-5-5', autoRead: false });
    claudeReply = okReply(claudeJson);
    claudeCalls.length = 0;
    const opt = await context.newPage();
    const errors = [];
    opt.on('pageerror', (e) => errors.push(e.message));
    await opt.goto(`chrome-extension://${extId}/options/options.html`);
    await opt.setInputFiles('#resume-file', { name: 'jane-doe.pdf', mimeType: 'application/pdf', buffer: resumePdf });
    await opt.waitForSelector('.review-row');
    assert.equal(claudeCalls.length, 0, 'autoRead off: nothing sent on upload');
    await opt.click('#resume-claude');
    await opt.waitForSelector('.review h3:has-text("read by Claude Haiku 5.5")', { timeout: 15000 });
    const call = claudeCalls.find((c) => c.body);
    assert.ok(call, 'request sent');
    assert.match(call.url, /\/v1\/messages$/);
    // SDK 1.x (API version 2026-10-21) sends the key as a bearer token; older versions used x-api-key.
    assert.ok(call.headers['authorization'] === 'Bearer sk-ant-test-0000' || call.headers['x-api-key'] === 'sk-ant-test-0000', 'API key sent');
    assert.equal(call.headers['anthropic-dangerous-direct-browser-access'], 'true');
    assert.equal(call.body.model, 'claude-haiku-5-5');
    assert.equal(call.body.output_config.format.type, 'json_schema');
    assert.equal(call.body.output_config.effort, 'low');
    assert.equal(call.body.messages[0].content[0].type, 'document');
    assert.equal(call.body.messages[0].content[0].source.media_type, 'application/pdf');
    assert.ok(!('fallbacks' in call.body), 'Haiku: no fallbacks param');
    const rv = await readReview(opt);
    assert.equal(rv['Years of experience'].value, '7');
    assert.equal(rv['School / university'].value, 'University of California, Berkeley');
    assert.match(await opt.textContent('#resume-review'), /exclude the 2016 internship/);
    assert.match(await opt.textContent('#resume-review'), /from Claude/);
    assert.deepEqual(errors, []);
  });

  await check('Claude: auto-read on upload, Sonnet sends server-side fallback', async () => {
    await setClaude({ apiKey: 'sk-ant-test-0000', model: 'claude-sonnet-5-5', autoRead: true });
    claudeReply = okReply(claudeJson);
    claudeCalls.length = 0;
    const opt = await context.newPage();
    await opt.goto(`chrome-extension://${extId}/options/options.html`);
    await opt.setInputFiles('#resume-file', path.join(here, '../fixtures/resumes/classic-us.docx'));
    await opt.waitForSelector('.review h3:has-text("read by Claude Sonnet 5.5")', { timeout: 15000 });
    const call = claudeCalls.find((c) => c.body);
    assert.equal(call.body.model, 'claude-sonnet-5-5');
    assert.equal(call.body.fallbacks, 'default');
    assert.match(call.headers['anthropic-beta'] || '', /server-side-fallback-2026-07-01/);
    assert.equal(call.body.messages[0].content[0].type, 'text', 'DOCX goes as extracted text');
    assert.match(call.body.messages[0].content[0].text, /<resume>\nJANE DOE/);
  });

  await check('Claude: bad key falls back to the built-in reader with a clear message', async () => {
    await setClaude({ apiKey: 'sk-ant-bad', model: 'claude-haiku-5-5', autoRead: true });
    claudeReply = { status: 401, body: JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }) };
    const opt = await context.newPage();
    await opt.goto(`chrome-extension://${extId}/options/options.html`);
    await opt.setInputFiles('#resume-file', { name: 'jane-doe.pdf', mimeType: 'application/pdf', buffer: resumePdf });
    await opt.waitForSelector('.review-row', { timeout: 20000 });
    const txt = await opt.textContent('#resume-review');
    assert.match(txt, /API key was rejected/);
    assert.match(txt, /built-in reader/);
    assert.equal((await readReview(opt))['Email'].value, 'jane.doe@gmail.com');
    await setClaude({ apiKey: '', model: 'claude-haiku-5-5', autoRead: false });
  });

  // ---- From job boards / aggregators to the real application
  await check('LinkedIn external Apply: detected, click opens new tab, reported in openedTabs', async () => {
    await ext.evaluate(async () => {
      const { settings } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: Object.assign({}, settings, { bridgeEnabled: true }) });
    });
    const p = await open('https://www.linkedin.com/jobs/view/4000000009/');
    const d = await bridge(p, () => window.jobCopilot.detect());
    assert.equal(d.apply.kind, 'external');
    assert.equal(d.apply.newTab, true);
    // By hand: the click opens a new tab, which detect() reports.
    const [child] = await Promise.all([context.waitForEvent('page'), p.click(d.apply.selector)]);
    await child.waitForLoadState('domcontentloaded');
    await p.waitForTimeout(300);
    const d2 = await bridge(p, () => window.jobCopilot.detect());
    assert.ok(d2.openedTabs && d2.openedTabs.some((t) => /greenhouse\.io\/acme\/jobs\/123/.test(t.url)), JSON.stringify(d2.openedTabs));
    // followApply: the scripted button's window.open is caught, so it reaches the ATS in the same tab.
    const f = await bridge(p, () => window.jobCopilot.followApply());
    assert.equal(f.ok, true, JSON.stringify(f));
    assert.equal(f.to, 'https://job-boards.greenhouse.io/acme/jobs/123?gh_src=linkedin');
    await p.waitForURL('https://job-boards.greenhouse.io/acme/jobs/123?gh_src=linkedin');
  });

  await check('Indeed redirect + "leaving Indeed" screen: followApply lands on the ATS form', async () => {
    const p = await open('https://www.indeed.com/applystart?jk=abc&url=https%3A%2F%2Fjob-boards.greenhouse.io%2Facme%2Fjobs%2F123');
    const d = await bridge(p, () => window.jobCopilot.detect());
    assert.equal(d.pageType, 'redirect');
    assert.equal(d.redirect.target, 'https://job-boards.greenhouse.io/acme/jobs/123');
    assert.equal(d.interstitial.button, 'Continue');
    const f = await bridge(p, () => window.jobCopilot.followApply());
    assert.equal(f.ok, true);
    await p.waitForURL('https://job-boards.greenhouse.io/acme/jobs/123');
    await p.waitForFunction(() => window.jobCopilot && window.jobCopilot.installed);
    assert.equal((await bridge(p, () => window.jobCopilot.detect())).pageType, 'application');
  });

  await check('Jobright-style aggregator: unwraps redirect link, same-tab follow, "Did you apply?" prompt', async () => {
    const p = await open('https://jobright.ai/jobs/info/abc123');
    const d = await bridge(p, () => window.jobCopilot.detect());
    assert.equal(d.portal, 'jobright');
    assert.equal(d.apply.kind, 'external');
    assert.equal(d.apply.target, 'https://jobs.lever.co/acme/11111111-1111-1111-1111-111111111111/apply');
    assert.equal(d.appliedPrompt.yes, 'Yes, I applied');
    assert.equal(d.appliedPrompt.no, 'No, not yet');
    // Dismiss the prompt the honest way (not applied yet), then follow.
    await p.click(d.appliedPrompt.noSelector);
    await p.evaluate(() => document.getElementById('did').remove());
    const f = await bridge(p, () => window.jobCopilot.followApply());
    assert.equal(f.ok, true);
    await p.waitForURL('**/jobs.lever.co/acme/**/apply');
    await p.waitForFunction(() => window.jobCopilot && window.jobCopilot.installed);
    assert.equal((await bridge(p, () => window.jobCopilot.detect())).pageType, 'application');
  });

  await check('Jobright "customize your resume?" pop-up: picks "Apply without customizing", lands on the ATS', async () => {
    const p = await open('https://jobright.ai/jobs/info/def456');
    const d = await bridge(p, () => window.jobCopilot.detect());
    assert.equal(d.apply.text, 'Apply', 'plain Apply preferred over the site\'s autofill button');
    assert.equal(d.apply.kind, 'external');
    // The scripted button's destination is found in the page itself, so Apply can go straight there.
    assert.equal(d.apply.target, 'https://jobs.lever.co/acme/11111111-1111-1111-1111-111111111111/apply');
    // The pop-up path still works when it does open.
    await p.click(d.apply.selector);
    const d2 = await bridge(p, () => window.jobCopilot.detect());
    assert.equal(d2.interstitial.kind, 'upsell');
    assert.equal(d2.interstitial.button, 'Apply without customizing');
    assert.equal(d2.interstitial.href, 'https://jobs.lever.co/acme/11111111-1111-1111-1111-111111111111/apply');
    const f = await bridge(p, () => window.jobCopilot.followApply());
    assert.equal(f.ok, true);
    await p.waitForURL('**/jobs.lever.co/acme/**/apply');
    await p.waitForFunction(() => window.jobCopilot && window.jobCopilot.installed);
    assert.equal((await bridge(p, () => window.jobCopilot.detect())).pageType, 'application');
  });

  await check('Jobright-style infinite feed: link-less cards read, jobs kept after they scroll away, loadMoreJobs', async () => {
    const p = await open('https://jobright.ai/jobs/recommend');
    const first = await bridge(p, () => window.jobCopilot.extractJobs());
    assert.equal(first.count, 8);
    const j0 = first.jobs[0];
    assert.deepEqual([j0.title, j0.company, j0.location, j0.salary], ['Software Engineer 0', 'Company 0', 'Remote · United States', '$100K/yr - $150K/yr']);
    assert.match(j0.url, /^https:\/\/jobright\.ai\/jobs\/info\/[0-9a-f]{24}$/);
    assert.ok(j0.selector);
    // The user scrolls by hand: new cards load, old ones leave the page, but stay remembered.
    for (let i = 0; i < 2; i++) {
      await p.evaluate(() => { const l = document.getElementById('list'); l.scrollTop = l.scrollHeight; });
      await p.waitForTimeout(700);
    }
    const second = await bridge(p, () => window.jobCopilot.extractJobs());
    assert.equal(second.count, 24, 'remembers cards that left the page');
    assert.equal(await p.evaluate(() => document.getElementById('list').children.length), 16);
    // Claude / popup: scroll automatically until no more jobs load.
    const more = await bridge(p, () => window.jobCopilot.loadMoreJobs({ rounds: 10 }));
    assert.equal(more.count, 40);
    assert.equal(more.added, 16);
  });

  await check('Jobright feed: resolveApplyLinks finds the employer link per job, stops at a security check', async () => {
    const p = await open('https://jobright.ai/jobs/recommend');
    await bridge(p, () => window.jobCopilot.extractJobs());
    const r = await bridge(p, () => window.jobCopilot.resolveApplyLinks({ limit: 6, delayMs: 0 }));
    assert.equal(r.ok, true, r.error);
    assert.deepEqual([r.resolved, r.failed, r.blocked], [4, 2, false]);
    const [j0, j1, j2] = r.jobs;
    assert.deepEqual([j0.applyUrl, j0.applyHost, j0.applyVia], ['https://jobs.lever.co/acme/0', 'jobs.lever.co', 'page-data']);
    assert.deepEqual([j1.applyUrl, j1.applyVia], ['https://job-boards.greenhouse.io/acme/jobs/1', 'page-link']);
    assert.ok(!j2.applyUrl && j2.applyError);
    // Next batch: job 6 answers with a security check, so it stops there instead of pushing on.
    const r2 = await bridge(p, () => window.jobCopilot.resolveApplyLinks({ limit: 6, delayMs: 0 }));
    assert.equal(r2.blocked, true);
    assert.equal(r2.resolved, 0);
    assert.match(r2.note, /security check/);
  });

  await check('Jobright Apply that flashes a tab, then shows a pop-up: followApply waits and reaches the employer form', async () => {
    // By hand: the flashed tab is remembered (its address is the real link).
    const p = await open('https://jobright.ai/jobs/info/fab001');
    await p.click('#plain');
    await p.waitForTimeout(1500);
    const d = await bridge(p, () => window.jobCopilot.detect());
    assert.ok(d.flashedTabs && d.flashedTabs.some((t) => t.url === 'https://job-boards.greenhouse.io/acme/jobs/123'), JSON.stringify(d.flashedTabs));
    assert.equal(d.interstitial.href, 'https://job-boards.greenhouse.io/acme/jobs/123', 'employer link in the pop-up, any wording');
    // Claude / popup button: one call clicks Apply, waits for the pop-up and follows its link.
    const q = await open('https://jobright.ai/jobs/info/fab001');
    const f = await bridge(q, () => window.jobCopilot.followApply());
    assert.equal(f.ok, true, JSON.stringify(f));
    await q.waitForURL('https://job-boards.greenhouse.io/acme/jobs/123');
    await q.waitForFunction(() => window.jobCopilot && window.jobCopilot.installed);
    assert.equal((await bridge(q, () => window.jobCopilot.detect())).pageType, 'application');
  });

  await check('Jobright real flow (from recording): followApply clicks through the pop-ups and catches the employer address', async () => {
    const p = await open('https://jobright.ai/jobs/info/real01');
    const f = await bridge(p, () => window.jobCopilot.followApply());
    assert.equal(f.ok, true, JSON.stringify(f));
    assert.equal(f.to, 'https://job-boards.greenhouse.io/embed/job_app?for=kodiak&token=4511215009&jr_id=6afcbc072ac165125e4cbf9e');
    await p.waitForURL(/job-boards\.greenhouse\.io\/embed\/job_app\?for=kodiak&token=4511215009/);
    await p.waitForFunction(() => window.jobCopilot && window.jobCopilot.installed);
    assert.equal((await bridge(p, () => window.jobCopilot.detect())).pageType, 'application');
  });

  await check('Jobright real flow: newTab keeps Jobright open and opens the employer form next to it; upsell never chosen', async () => {
    const p = await open('https://jobright.ai/jobs/info/real01?nt=1');
    const [tab, f] = await Promise.all([context.waitForEvent('page'), bridge(p, () => window.jobCopilot.followApply({ newTab: true }))]);
    assert.equal(f.action, 'opened-tab');
    await tab.waitForLoadState('domcontentloaded');
    assert.match(tab.url(), /token=4511215009/);
    assert.match(p.url(), /jobright\.ai\/jobs\/info\/real01/);
    assert.equal(await p.evaluate(() => !!window.__fixResume), false, '"Fix My Resume Now" never clicked');
    assert.equal(await p.evaluate(() => typeof window.open === 'function' && !String(window.open).includes('fakeWindow')), true, 'window.open restored');
  });

  await check('Jobright feed: resolveApplyLinks({ viaApply }) goes through every card one after another, scrolling for more', async () => {
    const p = await open('https://jobright.ai/jobs/recommend?v=2');
    const jobs = await bridge(p, () => window.jobCopilot.extractJobs());
    assert.equal(jobs.jobs[0].jobId, '0000a1b2c3d4e5f6a7b8c9d0');
    assert.equal(jobs.count, 8, 'only 8 cards loaded at first');
    const r = await bridge(p, () => window.jobCopilot.resolveApplyLinks({ viaApply: true, limit: 12, delayMs: 0 }));
    assert.equal(r.resolved, 12, JSON.stringify(r.log && r.log.filter((x) => x.result === 'not found').slice(0, 2)));
    // Jobs resolved by an earlier test are already saved and skipped; everything this run touched was resolved.
    assert.equal(r.log.length, 12);
    assert.ok(r.log.every((x) => x.result !== 'not found'));
    assert.equal(r.jobs.find((j) => j.jobId === '0007a1b2c3d4e5f6a7b8c9d0').applyVia, 'apply-button');
    const j11 = r.jobs.find((j) => j.jobId === '000ba1b2c3d4e5f6a7b8c9d0');
    assert.equal(j11.applyUrl, 'https://job-boards.greenhouse.io/embed/job_app?for=kodiak&token=4511215011&jr_id=000ba1b2c3d4e5f6a7b8c9d0', 'reached a card that needed scrolling');
    assert.ok(r.log[0].steps.some((x) => /caught employer address/.test(x.step)), JSON.stringify(r.log[0].steps));
    await p.waitForTimeout(800);
    assert.equal(await p.evaluate(() => document.querySelectorAll('.ant-modal-root').length), 0, 'pop-ups closed');
    assert.equal(await p.evaluate(() => window.__answered), null, '"Did you apply?" left unanswered');
    assert.equal(await p.evaluate(() => !!window.__fixResume), false);
    // Saved permanently: a fresh load of the feed shows the links again.
    const saved = await ext.evaluate(async () => (await chrome.storage.local.get('applyLinks')).applyLinks);
    assert.equal(saved['https://jobright.ai/jobs/info/0007a1b2c3d4e5f6a7b8c9d0'].applyHost, 'job-boards.greenhouse.io');
    const again = await open('https://jobright.ai/jobs/recommend?v=4');
    await again.waitForTimeout(300);
    const j7 = (await bridge(again, () => window.jobCopilot.extractJobs())).jobs.find((j) => j.jobId === '0007a1b2c3d4e5f6a7b8c9d0');
    assert.match(j7.applyUrl, /token=4511215007/);
  });

  const setSetting = (patch) => ext.evaluate(async (patch) => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: Object.assign({}, settings, patch) });
  }, patch);

  await check('Jobright by hand: the link a tab opens after your own clicks is saved for that job', async () => {
    await setSetting({ autoContinue: false, autoFillOpened: false }); // purely manual here
    const p = await open('https://jobright.ai/jobs/recommend?v=3');
    const card = '[id="0003a1b2c3d4e5f6a7b8c9d0"] button';
    await p.click(card); // your click on Apply with Autofill
    await p.waitForSelector('.index_cancelButton__hvybW');
    const [tab] = await Promise.all([context.waitForEvent('page'), p.click('.index_cancelButton__hvybW')]); // Apply Without Customizing
    await tab.waitForLoadState('domcontentloaded');
    await p.waitForTimeout(800);
    const j = (await bridge(p, () => window.jobCopilot.extractJobs())).jobs.find((x) => x.jobId === '0003a1b2c3d4e5f6a7b8c9d0');
    assert.equal(j.applyUrl, 'https://job-boards.greenhouse.io/embed/job_app?for=kodiak&token=4511215003&jr_id=0003a1b2c3d4e5f6a7b8c9d0');
    assert.equal(j.applyVia, 'your-click');
    assert.ok(!j.appliedAt, 'not applied yet: only the form was opened');
    // Jobright's "Did you apply?" is up meanwhile; it must stay unanswered until a confirmation.
    await p.waitForSelector('text=Did you apply ?');
    await p.waitForTimeout(500);
    assert.equal(await p.evaluate(() => window.__answered), null);
    // Submit on the employer's form: the confirmation marks the job applied and answers Jobright with Yes.
    await tab.waitForFunction(() => window.jobCopilot && window.jobCopilot.installed);
    await tab.click('#submit');
    await tab.waitForSelector('text=Thank you for applying');
    const td = await bridge(tab, () => window.jobCopilot.detect());
    assert.match(td.submitted && td.submitted.text, /thank you for applying/i);
    await p.waitForFunction(() => window.__answered === 'yes', null, { timeout: 8000 });
    const j2 = (await bridge(p, () => window.jobCopilot.extractJobs())).jobs.find((x) => x.jobId === '0003a1b2c3d4e5f6a7b8c9d0');
    assert.ok(j2.appliedAt, 'job marked applied');
    const apps = await ext.evaluate(async () => (await chrome.storage.local.get('applications')).applications);
    assert.ok(apps.some((a) => a.key === 'https://jobright.ai/jobs/info/0003a1b2c3d4e5f6a7b8c9d0' && /thank you for applying/i.test(a.confirmation)));
    await tab.close();
    await setSetting({ autoContinue: true, autoFillOpened: true });
  });

  await check('Jobright assist: you click Apply, it takes "Apply Without Customizing", opens the employer form and autofills it', async () => {
    const p = await open('https://jobright.ai/jobs/recommend?v=5');
    const before = new Set(context.pages());
    await p.click('[id="0004a1b2c3d4e5f6a7b8c9d0"] button');
    // Jobright's own pop-up check opens (and closes) a blank tab first; wait for the employer form tab.
    let tab = null;
    for (let i = 0; i < 60 && !tab; i++) {
      tab = context.pages().find((pg) => !before.has(pg) && /job-boards\.greenhouse\.io\//.test(pg.url()));
      if (!tab) await p.waitForTimeout(250);
    }
    assert.ok(tab, 'employer form opened in a new tab');
    // Tabs opened by the extension skip the test's request routing on their first load (they'd hit the
    // real site); load the same address again through the routing, within the autofill retry window.
    await tab.goto('https://job-boards.greenhouse.io/embed/job_app?for=kodiak&token=4511215004&jr_id=0004a1b2c3d4e5f6a7b8c9d0');
    await tab.waitForFunction(() => document.getElementById('email') && document.getElementById('email').value !== '', null, { timeout: 15000 });
    assert.equal(await p.evaluate(() => !!window.__fixResume), false, 'never chose "Fix My Resume Now"');
    assert.equal(await p.evaluate(() => window.__answered), null, '"Did you apply?" not answered before a submission');
    const j = (await bridge(p, () => window.jobCopilot.extractJobs())).jobs.find((x) => x.jobId === '0004a1b2c3d4e5f6a7b8c9d0');
    assert.match(j.applyUrl, /token=4511215004/);
    await tab.close();
  });

  await check('applied: an application page without a submit is never marked; confirmation text alone (no submit, no confirmation URL) is not enough', async () => {
    const p = await open('https://job-boards.greenhouse.io/embed/job_app?for=kodiak&token=4511215099');
    await p.evaluate(() => { document.body.insertAdjacentHTML('beforeend', '<p>Thank you for applying in the past! Apply again below.</p>'); });
    await p.waitForTimeout(2000);
    const d = await bridge(p, () => window.jobCopilot.detect());
    assert.ok(!d.submitted, JSON.stringify(d.submitted));
    const apps = await ext.evaluate(async () => (await chrome.storage.local.get('applications')).applications || []);
    assert.ok(!apps.some((a) => /token=4511215099/.test(a.applyUrl)));
  });

  await check('Apply one by one: opens each job\'s employer form in turn; submit -> next, close tab -> skip -> next', async () => {
    const p = await open('https://jobright.ai/jobs/recommend?v=6');
    const tabId = await ext.evaluate(async (url) => (await chrome.tabs.query({ url })).at(0)?.id, p.url());
    const waitForAppTab = async (seen) => {
      for (let i = 0; i < 80; i++) {
        const t = context.pages().find((pg) => !seen.has(pg) && /job-boards\.greenhouse\.io\//.test(pg.url()));
        if (t) return t;
        await p.waitForTimeout(250);
      }
      return null;
    };
    const state = () => ext.evaluate((id) => chrome.runtime.sendMessage({ type: 'jc:queue-state', tabId: id }), tabId);
    let seen = new Set(context.pages());
    await ext.evaluate((id) => chrome.runtime.sendMessage({ type: 'jc:queue-start', tabId: id }), tabId);
    const t1 = await waitForAppTab(seen);
    assert.ok(t1, 'first job opened');
    const s1 = await state();
    assert.equal(s1.current.title, 'Software Engineer 0');
    // (extension-opened tabs skip the test routing on first load: load the fixture form, then submit)
    await t1.goto('https://job-boards.greenhouse.io/embed/job_app?for=kodiak&token=4511215000&jr_id=0000a1b2c3d4e5f6a7b8c9d0');
    seen = new Set(context.pages());
    await t1.waitForFunction(() => window.jobCopilot && window.jobCopilot.installed);
    await t1.click('#submit');
    const t2 = await waitForAppTab(seen); // after the confirmation: tab closes, next job opens
    assert.ok(t2, 'second job opened after the confirmed submission');
    assert.equal(t1.isClosed(), true, 'applied tab closed');
    const s2 = await state();
    assert.equal(s2.applied, 1);
    assert.equal(s2.current.title, 'Software Engineer 1');
    assert.equal(await p.evaluate(() => window.__answered), 'yes', 'Jobright told "Yes, I applied!" for the submitted job');
    // Closing the tab skips the job and moves on.
    seen = new Set(context.pages());
    await t2.close();
    const t3 = await waitForAppTab(seen);
    assert.ok(t3, 'third job opened after skipping');
    const s3 = await state();
    assert.deepEqual([s3.applied, s3.skipped, s3.current.title], [1, 1, 'Software Engineer 2']);
    await ext.evaluate((id) => chrome.runtime.sendMessage({ type: 'jc:queue-stop', tabId: id }), tabId);
    assert.equal((await state()).active, false);
    await t3.close();
  });

  await check('ask Claude/ChatGPT bridge: unanswered questions outlined, prompt built, pasted reply fills the right fields', async () => {
    const g = await open('https://job-boards.greenhouse.io/initech/jobs/5');
    await bridge(g, () => window.jobCopilot.autofill());
    // "What excites you about joining us?" was remembered for Acme only, so it's open here, and outlined.
    assert.equal(await g.evaluate(() => q6.value), '');
    assert.match(await g.evaluate(() => q6.style.outline), /124, 58, 237|#7c3aed/);
    const tabId = await ext.evaluate(async (url) => (await chrome.tabs.query({ url })).at(0)?.id, g.url());
    const pop = await context.newPage();
    await pop.goto(`chrome-extension://${extId}/popup/popup.html`);
    const out = await pop.evaluate(async (tabId) => {
      const send = (cmd, payload) => chrome.runtime.sendMessage({ type: 'jc:popup', tabId, cmd, payload: payload || {} });
      const qs = JC.ask.questionsFrom((await send('scanForm')).fields);
      const q6 = qs.find((q) => /excites you/.test(q.label));
      const prompt = JC.ask.buildPrompt({ questions: qs, job: (await send('extractJob')).job, profile: (await chrome.storage.local.get('profile')).profile });
      const reply = '```json\n' + JSON.stringify({ answers: { [q6.id]: 'Your robots help people.', [qs[0].id === q6.id ? 'x' : qs[0].id]: 'ASK_ME' } }) + '\n```';
      const parsed = JC.ask.parseReply(reply, qs);
      const r = await send('autofill', { overrides: parsed.overrides });
      return { n: qs.length, hasQ6: !!q6, promptHasQ6: prompt.includes(q6.id), askMe: parsed.askMe.length, filled: r.filledCount };
    }, tabId);
    assert.ok(out.hasQ6 && out.promptHasQ6, JSON.stringify(out));
    assert.equal(await g.evaluate(() => q6.value), 'Your robots help people.');
    assert.equal(await g.evaluate(() => q6.style.outline), '', 'outline cleared once answered');
    await pop.close();
  });

  await check('side panel: lists each question with its answer and source, what is left, recent steps; bridge gets no values', async () => {
    const g = await open('https://job-boards.greenhouse.io/panelco/jobs/1');
    const r = await bridge(g, () => window.jobCopilot.autofill());
    assert.ok(r.filled.length && r.filled.every((f) => f.value === undefined), 'no profile values through the bridge');
    const tabId = await ext.evaluate(async (url) => (await chrome.tabs.query({ url })).at(0)?.id, g.url());
    const pan = await context.newPage();
    await pan.goto(`chrome-extension://${extId}/popup/popup.html?panel=1&tab=${tabId}`);
    await pan.waitForSelector('#live:not([hidden]) .live-row', { timeout: 10000 });
    const rows = await pan.$$eval('#live-filled .live-row', (rs) => rs.map((r) => ({ q: r.querySelector('.live-q').textContent, a: r.querySelector('.live-a').textContent, tag: r.querySelector('.tag').textContent })));
    const first = rows.find((x) => /first name/i.test(x.q));
    const name = await ext.evaluate(async () => (await chrome.storage.local.get('profile')).profile.personal.firstName);
    assert.deepEqual(first, { q: 'First Name', a: name, tag: 'profile' }, JSON.stringify(rows));
    assert.match(await pan.textContent('#live-needs'), /favorite robot/i);
    await pan.locator('#live-needs button', { hasText: 'Show' }).first().click();
    assert.equal(await pan.evaluate(() => document.body.classList.contains('panel')), true);
    await pan.close();
  });


  await check('iCIMS-style form: custom dropdown chosen by clicking, phone "Type" -> Mobile, former-employee ID left alone', async () => {
    const p = await open('https://careers-acme.icims.com/jobs/1234/data-scientist/candidate');
    const r = await bridge(p, () => window.jobCopilot.autofill());
    assert.equal(r.ok, true, r.error);
    const v = await p.evaluate(() => ({ fn: fn.value, pt: pt.selectedOptions[0].text, hear: hear.value, eid: eid.value, listOpen: !document.getElementById('hear-list').hidden }));
    assert.equal(v.pt, 'Mobile');
    assert.equal(v.hear, 'Job Board', 'no LinkedIn option: falls back to the Job Board category');
    assert.equal(v.eid, '');
    const extra = await p.evaluate(() => ({ spec: spec.value, tz: tz.selectedIndex }));
    assert.ok(extra.spec.length > 0, '"Please specify" after the source gets the specific site');
    assert.ok(extra.tz > 0, 'time zone chosen from the browser time zone');
    assert.equal(v.listOpen, false, 'dropdown closed after choosing');
    assert.ok(v.fn.length > 0);
    const labels = r.needsInput.map((f) => f.label);
    assert.ok(!labels.some((l) => /employee id|hear about|^type$/i.test(l)), JSON.stringify(labels));
    // The Next button is below the clipped area: "Next step" clicks it anyway; on the last step it only points at Submit.
    const n1 = await bridge(p, () => window.jobCopilot.nextStep());
    assert.equal(n1.clicked, 'Next');
    await p.waitForSelector('#step2');
    const n2 = await bridge(p, () => window.jobCopilot.nextStep());
    assert.equal(n2.ok, false);
    assert.equal(n2.submit, 'Submit');
    assert.match(await p.evaluate(() => sub.style.outline), /solid/);
  });

  await check('recorder: logs clicks, window.open, flashed tab and the pop-up with its links', async () => {
    const p = await open('https://jobright.ai/jobs/info/fab001?rec=1');
    const tabId = await ext.evaluate(async (url) => (await chrome.tabs.query({ url })).at(0)?.id, p.url());
    assert.equal((await ext.evaluate((id) => chrome.runtime.sendMessage({ type: 'jc:rec-start', tabId: id }), tabId)).ok, true);
    await p.waitForTimeout(300);
    await p.click('#plain');
    await p.waitForTimeout(2000);
    const r = await ext.evaluate((id) => chrome.runtime.sendMessage({ type: 'jc:rec-stop', tabId: id }), tabId);
    assert.equal(r.ok, true, r.error);
    const ev = r.report.events;
    const types = ev.map((e) => e.type);
    const click = ev.find((e) => e.type === 'click');
    assert.equal(click.target.text, 'Apply');
    assert.equal(click.trusted, true);
    assert.ok(ev.some((e) => e.type === 'window-open' && e.url === 'https://job-boards.greenhouse.io/acme/jobs/123'), JSON.stringify(types));
    assert.ok(types.includes('tab-opened') && types.includes('tab-closed'), JSON.stringify(types));
    const overlay = ev.find((e) => e.type === 'overlay' && (e.overlay.links || []).some((l) => l.href === 'https://job-boards.greenhouse.io/acme/jobs/123'));
    assert.ok(overlay, 'pop-up with the employer link recorded');
    // Stopped: further clicks are not recorded.
    await p.click('#auto');
    const q = await ext.evaluate((id) => chrome.runtime.sendMessage({ type: 'jc:rec-query', tabId: id }), tabId);
    assert.equal(q.on, false);
  });

  await check('debug log (always on): extension steps and autofill results captured without starting a recording; no form values', async () => {
    const r = await ext.evaluate(() => chrome.runtime.sendMessage({ type: 'jc:debug-get' }));
    const types = new Set(r.log.map((e) => e.type));
    assert.ok(types.has('extension-step') && types.has('autofill'), JSON.stringify([...types]));
    assert.ok(r.log.some((e) => e.type === 'extension-step' && e.detail && /caught employer address|opening the employer application/.test(JSON.stringify(e.detail))));
    const text = JSON.stringify(r.log);
    assert.ok(!text.includes('ada@example.com') && !text.includes('Lovelace'), 'no profile values in the log');
  });

  await check('bridge disabled: commands refused', async () => {
    await ext.evaluate(async () => {
      const { settings } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: Object.assign({}, settings, { bridgeEnabled: false }) });
    });
    const r = await bridge(lever, () => window.jobCopilot.extractJobs());
    assert.equal(r.ok, false);
    assert.match(r.error, /disabled/);
  });

  await check('popup renders without errors', async () => {
    const errors = [];
    const p = await context.newPage();
    p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(`chrome-extension://${extId}/popup/popup.html`);
    await p.waitForTimeout(500);
    assert.deepEqual(errors, []);
  });
} finally {
  await context.close();
  server.close();
  rmSync(userDataDir, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
