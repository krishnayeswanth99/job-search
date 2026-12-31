/* Job Copilot popup. All page data is rendered with textContent (never innerHTML). */
const $ = (id) => document.getElementById(id);
let tabId = null;
let lastPayload = null;
let lastJobs = [];
let detected = null; // last detect() result for this tab
const isAggregator = () => !!(detected && detected.portal && ((globalThis.JC.PORTALS.find((p) => p.id === detected.portal) || {}).aggregator));

function send(cmd, payload) {
  return chrome.runtime.sendMessage({ type: 'jc:popup', tabId, cmd, payload: payload || {} });
}

function el(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null) n.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) n.append(k.nodeType ? k : document.createTextNode(String(k)));
  return n;
}

function showResult(title, body, payload, jobs) {
  $('result').hidden = false;
  $('result-title').textContent = title;
  $('result-body').replaceChildren(body);
  lastPayload = payload;
  lastJobs = jobs || [];
  $('btn-save-all').hidden = !lastJobs.length;
  $('btn-more').hidden = !(payload && payload.jobs);
  $('btn-links').hidden = !(payload && payload.jobs && payload.jobs.length);
}

async function savedJobs() {
  const { savedJobs } = await chrome.storage.local.get('savedJobs');
  return savedJobs || [];
}

async function saveJobs(jobs) {
  const list = await savedJobs();
  const keys = new Set(list.map((j) => j.url || j.title + j.company));
  let added = 0;
  for (const j of jobs) {
    const k = j.url || j.title + j.company;
    if (keys.has(k)) continue;
    keys.add(k);
    const copy = Object.assign({}, j, { savedAt: new Date().toISOString(), status: 'saved' });
    delete copy.description;
    list.push(copy);
    added++;
  }
  await chrome.storage.local.set({ savedJobs: list });
  await refreshSavedCount();
  return added;
}

async function refreshSavedCount() {
  const n = (await savedJobs()).length;
  $('saved-count').textContent = n ? `${n} saved job${n === 1 ? '' : 's'}` : '';
}

function jobRow(j) {
  const sub = [j.company, j.location, j.salary, j.postedAt].filter(Boolean).join(' · ');
  const saveBtn = el('button', { class: 'small', onclick: async (e) => {
    const n = await saveJobs([j]);
    e.target.textContent = n ? 'Saved' : 'Already saved';
    e.target.disabled = true;
  } }, 'Save');
  return el('div', { class: 'job' },
    el('div', { class: 'meta' },
      j.url ? el('a', { class: 'title', href: j.url, target: '_blank', rel: 'noopener' }, j.title) : el('span', { class: 'title' }, j.title),
      el('span', { class: 'sub' }, sub, j.appliedAt || j.status === 'applied' ? el('span', { class: 'pill applied' }, `✓ Applied${j.appliedAt ? ' ' + new Date(j.appliedAt).toLocaleDateString() : ''}`) : null, j.easyApply ? el('span', { class: 'pill' }, 'Easy Apply') : null, j.remote ? el('span', { class: 'pill' }, 'Remote') : null),
      j.applyUrl ? el('a', { class: 'sub apply-link', href: j.applyUrl, target: '_blank', rel: 'noopener' }, `Apply on ${j.applyHost || 'employer site'} ↗`) : j.applyError ? el('span', { class: 'sub muted' }, 'No employer link found') : null
    ),
    saveBtn
  );
}

// Opened in Chrome's side panel (popup.html?panel=1): stays open, follows the active tab.
const isPanel = new URLSearchParams(location.search).has('panel');
if (isPanel) document.body.classList.add('panel');
const closePopup = () => {
  if (!isPanel) window.close();
};

// ------------------------------------------------------- live: what was filled
const SOURCE_TAG = {
  profile: ['profile', 'profile'],
  resume: ['resume', 'resume'],
  'saved-answer': ['saved answer', 'profile'],
  override: ['pasted / AI', 'ai'],
  ai: ['AI draft', 'ai'],
  coverLetter: ['file', 'resume'],
};
async function renderLive() {
  if (!tabId) return;
  const key = 'fill:' + tabId;
  const data = (await chrome.storage.session.get(key).catch(() => ({})))[key];
  const { debugLog } = await chrome.storage.session.get('debugLog').catch(() => ({}));
  const steps = (debugLog || []).filter((e) => e.tabId === tabId && e.type === 'extension-step' && e.detail && e.detail.step).slice(-12).reverse();
  if (!data && !steps.length) return;
  $('live').hidden = false;
  if (data) {
    $('live-when').textContent = new Date(data.at).toLocaleTimeString();
    const need = data.needsInput || [];
    const fl = Object.values(data.flags || {});
    const nWrong = fl.filter((v) => v === 'wrong').length;
    const nUnsure = fl.filter((v) => v === 'unsure').length;
    $('live-summary').textContent = `${data.filled.length} filled · ${need.length} left for you${nWrong ? ` · ${nWrong} the AI thinks are wrong` : ''}${nUnsure ? ` · ${nUnsure} it couldn't confirm` : ''}${data.corrected && data.corrected.length ? ` · corrected ${data.corrected.length} the site got wrong` : ''}`;
    $('live-filled-count').textContent = `(${data.filled.length})`;
    const showBtn = (selector) => (selector ? el('button', { class: 'small', onclick: () => send('showField', { selector }) }, 'Show') : el('span'));
    $('live-needs').replaceChildren(
      ...(need.length ? [el('div', { class: 'live-needs-head small-text' }, 'Left for you')] : []),
      ...need.map((f) =>
        el('div', { class: 'live-row' },
          el('div', { class: 'live-q' }, f.label || '(unlabelled)', f.required ? ' *' : ''),
          showBtn(f.selector),
          el('div', { class: 'live-a empty' }, f.reason + (f.suggested ? ` · suggested: ${f.suggested}` : ''))
        )
      )
    );
    $('live-filled').replaceChildren(
      ...data.filled.map((f) => {
        const [tag, cls] = SOURCE_TAG[f.source] || [f.source || 'filled', ''];
        const flag = (data.flags || {})[f.selector];
        return el('div', { class: 'live-row' + (flag ? ' flagged ' + flag : '') },
          el('div', { class: 'live-q' }, f.label || '(unlabelled)', flag ? el('span', { class: 'flag ' + flag }, flag === 'wrong' ? ' ✗ AI thinks this is wrong' : ' ? AI could not confirm') : null),
          el('span', { class: `tag ${cls}` }, tag),
          el('div', { class: 'live-a' + (f.value ? '' : ' empty') }, f.value || '(filled)'),
          f.selector ? el('div', {}, showBtn(f.selector)) : null
        );
      })
    );
  }
  $('live-steps').replaceChildren(
    ...steps.map((e) => {
      const d = e.detail;
      const extra = d.field ? ` (${d.field})` : d.changed && d.changed.length ? `: ${d.changed.join('; ')}` : d.required ? `: ${[].concat(d.required).join(', ')}` : d.siteErrors ? `: ${d.siteErrors.join('; ')}` : d.reason ? `: ${d.reason}` : d.problems && d.problems.length ? `: ${d.problems.join('; ')}` : '';
      return el('li', {}, `${new Date(e.at).toLocaleTimeString()} ${d.step}${extra}`);
    })
  );
}
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'session' && tabId && (ch['fill:' + tabId] || ch.debugLog)) {
    clearTimeout(renderLive.t);
    renderLive.t = setTimeout(renderLive, 200);
  }
  if (area === 'session' && tabId && (ch['fill:' + tabId] || ch['ai-answer:' + tabId])) scheduleAskRefresh();
  if (area === 'local' && (ch.settings || ch[globalThis.JC.gemmaUsage.STORAGE_KEY] || ch[globalThis.JC.zaiUsage.STORAGE_KEY])) {
    renderHostedStatus();
    if (tabId && !$('ask').hidden) scheduleAskRefresh();
  }
});

async function renderHostedStatus() {
  const JC = globalThis.JC;
  const stored = await chrome.storage.local.get(['settings', JC.gemmaUsage.STORAGE_KEY, JC.zaiUsage.STORAGE_KEY]);
  const config = JC.llm.normalizeConfig(stored.settings && stored.settings.llm);
  $('gemma-status').hidden = !config || config.provider !== 'gemma';
  if (!$('gemma-status').hidden) {
    const state = JC.gemmaUsage.snapshot(stored[JC.gemmaUsage.STORAGE_KEY], config.model, config.limits);
    $('gemma-status').textContent = `Gemma free tier · ${state.requests.toLocaleString()} / ${state.limits.rpd.toLocaleString()} requests today${state.blocked ? ' · ' + state.blocked : ''}`;
  }
  const zai = JC.llm.zaiConfig(stored.settings);
  $('zai-status').hidden = !zai;
  if (zai) {
    const usage = stored[JC.zaiUsage.STORAGE_KEY];
    const state = JC.zaiUsage.snapshot(usage, zai.model);
    const models = JC.llm.ZAI_MODELS.map((model) => ({ model, ...JC.zaiUsage.snapshot(usage, model) }));
    const total = models.reduce((sum, model) => sum + model.requests, 0);
    const failed = models.reduce((sum, model) => sum + model.failed, 0);
    const alternative = state.canTryAlternate && models.find((model) => model.model !== zai.model && !model.blocked);
    $('zai-status').textContent = `Free Z.ai · ${total.toLocaleString()} attempts today (UTC)${failed ? ` · ${failed} failed` : ''}${state.active ? ' · one request running' : ''}${state.blocked ? ` · ${zai.model}: ${state.blocked}` : ''}${alternative ? ` ${alternative.model} available to retry.` : ''}`;
  }
}
renderHostedStatus();
setInterval(() => {
  if (!$('gemma-status').hidden || !$('zai-status').hidden) renderHostedStatus();
  if (!$('ask').hidden && !askBusy && !answerRunning && askOptions.some((model) => String(model.blocked || '').startsWith('Z.ai model paused'))) scheduleAskRefresh();
}, 5000);
if (isPanel) {
  // The side panel stays open: follow the tab you switch to, and reload with the page.
  chrome.tabs.onActivated.addListener(() => location.reload());
  chrome.tabs.onUpdated.addListener((id, info) => {
    if (id === tabId && info.status === 'complete') setTimeout(() => location.reload(), 600);
  });
} else if (chrome.sidePanel) {
  $('open-panel').hidden = false;
  $('open-panel').addEventListener('click', async (e) => {
    e.preventDefault();
    const w = await chrome.windows.getCurrent();
    await chrome.sidePanel.open({ windowId: w.id }).catch(() => {});
    window.close();
  });
}

async function init() {
  const forTab = Number(new URLSearchParams(location.search).get('tab')); // tests open the panel for a given tab
  const [tab] = forTab ? [await chrome.tabs.get(forTab).catch(() => null)] : await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab && tab.id;
  renderLive();
  document.querySelectorAll('#open-options, [data-open-options]').forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
  }));

  const { profile } = await chrome.storage.local.get('profile');
  $('profile-banner').hidden = !!profile;
  refreshSavedCount();

  if (!tab || !/^https?:/.test(tab.url || '')) {
    $('portal').textContent = 'Not a web page';
    $('page-type').textContent = '—';
    document.querySelectorAll('.actions button').forEach((b) => (b.disabled = true));
    return;
  }

  const d = await send('detect');
  detected = d;
  if (!d || d.ok === false) {
    $('portal').textContent = new URL(tab.url).hostname;
    $('page-type').textContent = (d && d.error) || 'Reload the tab to activate Job Copilot';
    return;
  }
  $('portal').textContent = d.portalName || new URL(d.url).hostname;
  const labels = { listings: `Job listings (${d.jobCount || 0})`, job: 'Job posting', application: 'Application form', unknown: d.jobCount ? `Page with ${d.jobCount} job links` : 'No jobs detected' };
  $('page-type').textContent = labels[d.pageType] || d.pageType;
  if (d.login && d.login.required) {
    $('login-banner').hidden = false;
    $('login-banner').textContent = `This page needs you to ${d.login.kind === 'signup' ? 'create an account' : 'sign in'}${d.login.providers.length ? ` (options: ${d.login.providers.join(', ')})` : ''}. Do that in the tab, then reopen this popup.`;
  }
  if (d.pageType !== 'application') $('btn-autofill').classList.remove('primary');
  // Job boards / aggregators: offer to jump to the employer's application.
  const ext = d.apply && d.apply.kind === 'external';
  if (d.redirect || d.interstitial || ext) {
    $('btn-follow').hidden = false;
    $('btn-follow').classList.add('primary');
    $('btn-follow').textContent = d.interstitial ? `Continue: ${d.interstitial.button}` : ext && d.apply.target ? `Go to application (${new URL(d.apply.target).hostname})` : 'Go to application';
  }
  // Dynamic modals may appear after detect(), and automatic fills can finish after the panel opens.
  refreshAsk();
  if (d.application) $('btn-next').hidden = false;
  if (d.application || d.pageType === 'job') {
    $('btn-tailor').hidden = false;
    const { drafts } = await chrome.storage.local.get('drafts');
    const info = await chrome.runtime.sendMessage({ type: 'jc:draft-for-tab', tabId }).catch(() => null);
    const dr = drafts && info && drafts[info.key];
    if (dr) $('btn-tailor').textContent = dr.status === 'approved' ? 'Tailored draft approved ✓ (open / edit)' : 'Tailored draft ready: review & approve';
    else if (info && info.coverLetterRequired) $('btn-tailor').textContent = 'Cover letter required – prepare documents';
  }
  if (isAggregator()) {
    $('btn-queue').hidden = false;
    refreshQueue();
  }
  if (d.apply && d.apply.kind === 'easy-apply') $('page-type').textContent += ` · ${d.apply.text} (on-site)`;
  if (d.pageType === 'listings' || d.jobCount) $('btn-jobs').classList.add('primary');
}

$('btn-follow').addEventListener('click', async () => {
  $('btn-follow').disabled = true;
  $('btn-follow').textContent = 'Opening the application… (waiting for the site)';
  // On job boards/aggregators open the employer's site in a new tab and keep the feed.
  const r = await send('followApply', isAggregator() ? { newTab: true } : {});
  $('btn-follow').disabled = false;
  $('btn-follow').textContent = 'Go to application';
  if (r && r.ok) return closePopup();
  showResult('Open the application', el('p', {}, (r && r.reason) || 'Click the Apply button on the page.'), r);
});

$('btn-next').addEventListener('click', async () => {
  const r = await send('nextStep');
  if (r && r.ok) return showResult('Next step', el('p', {}, `Clicked "${r.clicked}". The next page will be autofilled when it loads (or click Autofill).`), r);
  showResult(r && r.submit ? 'Last step' : 'No Next button', el('p', {}, (r && r.reason) || 'No Next button found.'), r);
});

async function fillApplication(fillMissing = false, together = false) {
  $('btn-autofill').disabled = $('btn-fill-missing').disabled = $('btn-together').disabled = true;
  if (together) $('btn-together').textContent = 'Waiting for Simplify…';
  const r = await (together ? chrome.runtime.sendMessage({ type: 'jc:simplify-autofill', tabId }) : send('autofill', { fillMissing })).catch((error) => ({ ok: false, error: error.message || String(error) }));
  $('btn-autofill').disabled = $('btn-fill-missing').disabled = $('btn-together').disabled = false;
  $('btn-together').textContent = 'Autofill with Simplify + Job Copilot';
  if (!r || r.ok === false) return showResult('Autofill failed', el('p', {}, (r && r.error) || 'Unknown error'), r);
  const body = el('div', {},
    el('p', { class: 'ok' }, `Filled ${r.filledCount} field${r.filledCount === 1 ? '' : 's'}.`),
    r.corrected && r.corrected.length ? el('p', {}, `Corrected what the site's resume reader filled in: ${r.corrected.map((c) => c.label).join(', ')}. These stay as in your profile while you review (unless you edit them).`) : null,
    r.needsInput.length ? el('div', {}, el('strong', {}, `Needs your input (${r.needsInput.length}):`), el('ul', { class: 'plain' }, r.needsInput.map((f) => el('li', {}, f.label || '(unlabelled)', f.required ? ' *' : '', el('span', { class: 'muted' }, ` — ${f.reason}`))))) : null,
    el('p', { class: 'muted' }, r.fillMissing ? 'Existing answers were preserved. Review the remaining questions before you submit.' : 'Review everything before you submit. Ask the AI to answer the custom questions.')
  );
  showResult(together ? 'Combined autofill' : fillMissing || r.fillMissing ? 'Filled missing fields' : 'Autofill', body, r);
  refreshAsk(true);
}
$('btn-autofill').addEventListener('click', () => fillApplication());
$('btn-fill-missing').addEventListener('click', () => fillApplication(true));
$('btn-together').addEventListener('click', () => fillApplication(true, true));
async function renderCompanionMode() {
  const { settings } = await chrome.storage.local.get('settings');
  $('btn-autofill').textContent = settings?.companionMode ? 'Fill missing fields' : 'Autofill this application';
  $('btn-fill-missing').hidden = !!settings?.companionMode;
}
renderCompanionMode();
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes.settings) renderCompanionMode(); });

$('btn-jobs').addEventListener('click', async () => {
  const r = await send('extractJobs');
  if (!r || r.ok === false) return showResult('No jobs found', el('p', {}, (r && r.error) || ''), r);
  if (!r.jobs.length) return showResult('No jobs found', el('p', {}, 'Scroll to load results, or open a search results page.'), r);
  showResult(`${r.jobs.length} jobs on this tab`, el('div', {}, r.jobs.map(jobRow)), r, r.jobs);
});

$('btn-job').addEventListener('click', async () => {
  const r = await send('extractJob');
  if (!r || r.ok === false) return showResult('No job posting', el('p', {}, (r && r.error) || ''), r);
  const j = r.job;
  const body = el('div', {}, jobRow(j), j.apply ? el('p', {}, 'Apply button: ', el('strong', {}, j.apply.text)) : null, el('pre', {}, (j.description || '').slice(0, 1500)));
  showResult('Job posting', body, r, [j]);
});

$('btn-copy').addEventListener('click', async () => {
  if (!lastPayload) return;
  await navigator.clipboard.writeText(JSON.stringify(lastPayload, null, 2));
  $('btn-copy').textContent = 'Copied';
  setTimeout(() => ($('btn-copy').textContent = 'Copy for Claude'), 1200);
});

$('btn-more').addEventListener('click', async () => {
  $('btn-more').disabled = true;
  $('btn-more').textContent = 'Scrolling…';
  const r = await send('loadMoreJobs', { rounds: 8 });
  $('btn-more').disabled = false;
  $('btn-more').textContent = 'Scroll for more';
  if (!r || r.ok === false) return showResult('Could not load more', el('p', {}, (r && r.error) || ''), r);
  showResult(`${r.jobs.length} jobs on this tab (+${r.added} new)`, el('div', {}, r.jobs.map(jobRow)), r, r.jobs);
});

$('btn-links').addEventListener('click', async () => {
  $('btn-links').disabled = true;
  const agg = isAggregator();
  $('btn-links').textContent = agg ? 'Going through jobs… (progress on the icon)' : 'Opening jobs… (about 2 s each)';
  $('btn-stop').hidden = !agg;
  if (agg) $('result-title').textContent = 'Clicking Apply on each job and saving the employer links. Links are saved as they are found, so you can close this popup.';
  // Jobright and similar only reveal the employer link after clicking Apply: go through every job.
  const r = await send('resolveApplyLinks', agg ? { limit: 50, viaApply: true } : { limit: 15 });
  $('btn-links').disabled = false;
  $('btn-links').textContent = 'Find apply links';
  $('btn-stop').hidden = true;
  if (!r || r.ok === false) return showResult('Could not find apply links', el('p', {}, (r && r.error) || ''), r);
  const head = r.blocked
    ? `${r.resolved} found, then the site showed a security check. Open a job by hand to continue.`
    : `Found ${r.resolved} apply link${r.resolved === 1 ? '' : 's'}${r.failed ? `, ${r.failed} not found` : ''}${r.stopped ? ' (stopped)' : ''}${r.remaining ? ` · ${r.remaining} left: click again` : ''}`;
  const body = el('div', {}, r.jobs.map(jobRow));
  if (r.failed && r.log) body.prepend(el('details', {}, el('summary', {}, 'What happened (for troubleshooting)'), el('pre', {}, JSON.stringify(r.log.filter((x) => x.result === 'not found').slice(0, 5), null, 1))));
  showResult(head, body, r, r.jobs);
});

$('btn-stop').addEventListener('click', async () => {
  await send('stopResolve');
  $('btn-stop').textContent = 'Stopping…';
});

$('btn-save-all').addEventListener('click', async () => {
  const n = await saveJobs(lastJobs);
  $('btn-save-all').textContent = `Saved ${n}`;
});

// ------------------------------------------------- ask Claude / ChatGPT (no API)
let askRefreshTimer = null;
let askRevision = 0;
let askBusy = false;
let askOpened = false;
let nanoAvailability = null;
let askOptions = [];
let askEligible = 0;
let answerRunning = false;
let lastAnswerSignature = '';
const NANO_LANG = { expectedInputs: [{ type: 'text', languages: ['en'] }], expectedOutputs: [{ type: 'text', languages: ['en'] }] };

function scheduleAskRefresh() {
  clearTimeout(askRefreshTimer);
  askRefreshTimer = setTimeout(() => refreshAsk(), 250);
}

async function askContext() {
  const id = tabId;
  if (!id) return null;
  const [scan, tab, stored, local] = await Promise.all([
    send('scanForm').catch(() => null),
    chrome.tabs.get(id).catch(() => null),
    chrome.storage.session.get(['fill:' + id, 'ai-answer:' + id]).catch(() => ({})),
    chrome.storage.local.get(['settings', globalThis.JC.gemmaUsage.STORAGE_KEY, globalThis.JC.zaiUsage.STORAGE_KEY]),
  ]);
  if (!scan || !scan.ok || !tab || id !== tabId) return null;
  const data = stored['fill:' + id];
  const fill = data && data.url === tab.url ? data : null;
  const answer = stored['ai-answer:' + id];
  const matchingAnswer = answer && answer.url === tab.url ? answer : null;
  const fields = globalThis.JC.ask.mergeOpenFields(scan.fields, fill && fill.needsInput);
  const refs = new Set(fields.map((f) => f.ref));
  const state = matchingAnswer && (!matchingAnswer.questionIds || matchingAnswer.questionIds.some((ref) => refs.has(ref))) ? matchingAnswer : null;
  return { scan, fill, state, fields, questions: globalThis.JC.ask.questionsFrom(fields), eligible: globalThis.JC.ask.autoQuestionsFrom(fields), settings: local.settings, usage: local[globalThis.JC.gemmaUsage.STORAGE_KEY], zaiUsage: local[globalThis.JC.zaiUsage.STORAGE_KEY] };
}

async function currentQuestions() {
  const ctx = await askContext();
  return ctx ? ctx.questions : [];
}

function modelControls() {
  const selected = askOptions.find((option) => option.value === $('ask-model').value);
  $('btn-ask-local').disabled = askBusy || answerRunning || !askEligible || !selected || !!selected.blocked;
  $('ask-model').disabled = askBusy || answerRunning || !askEligible;
  $('btn-ask-local').textContent = answerRunning || askBusy ? 'Answering…' : 'Answer / retry';
  if (!askEligible) $('ask-local-note').textContent = 'Remaining questions need your input or an explicitly pasted answer.';
  else if (!selected) $('ask-local-note').textContent = 'Select an AI model in Settings, or use the prompt below.';
  else if (selected.blocked) $('ask-local-note').textContent = selected.blocked;
  else if (selected.note) $('ask-local-note').textContent = selected.note;
  else $('ask-local-note').textContent = 'Only currently unanswered eligible questions are sent.';
}

function answerStatus(state) {
  if (!state) return '';
  const model = state.model || state.provider || 'AI';
  if (state.status === 'running') return `${model} is answering ${state.requested || 0} open question(s)${state.fallback ? ' · retrying with ' + state.fallback : ''}…`;
  const parts = [`${model}: filled ${state.filledCount || 0} of ${state.requested || 0} question(s).`];
  if (state.fallback) parts.push(`Retried technical failures with ${state.fallback}.`);
  if (state.askMe && state.askMe.length) parts.push('Needs your input: ' + state.askMe.join('; ') + '.');
  if (state.problems && state.problems.length) parts.push('Model response: ' + state.problems.join(' | '));
  return parts.join(' ');
}

async function refreshAsk(force = false) {
  const revision = ++askRevision;
  if (force) askOpened = true;
  const ctx = await askContext();
  if (revision !== askRevision) return;
  if (!ctx) {
    if (force) {
      $('ask').hidden = false;
      askEligible = 0;
      modelControls();
      $('ask-status').textContent = 'Open the application form, then refresh questions.';
    }
    return;
  }
  const form = askOpened || ctx.scan.application || (detected && detected.application) || (ctx.fill && ((ctx.fill.filled || []).length || (ctx.fill.needsInput || []).length)) || ctx.state;
  $('ask').hidden = !form;
  if (!form) return;
  askEligible = ctx.eligible.length;
  answerRunning = !!(ctx.state && ctx.state.status === 'running' && Date.now() - ctx.state.at < 360000);
  $('ask-count').textContent = ctx.questions.length ? `${ctx.questions.length} unanswered · ${askEligible} AI-eligible` : 'No AI-eligible questions';
  for (const id of ['btn-ask-copy', 'btn-ask-claude', 'btn-ask-gpt', 'btn-ask-fill']) $(id).disabled = !ctx.questions.length;
  const JC = globalThis.JC;
  const config = JC.llm.normalizeConfig((ctx.settings && ctx.settings.llm) || { provider: 'nano' });
  const gemma = JC.llm.gemmaConfig(ctx.settings);
  const zai = JC.llm.zaiConfig(ctx.settings);
  const previousChoice = $('ask-model').value;
  const models = [];
  if (config.provider !== 'nano' && config.provider !== 'rules') {
    const quota = config.provider === 'gemma' ? JC.gemmaUsage.snapshot(ctx.usage, config.model, config.limits) : null;
    const zaiState = config.provider === 'zai' ? JC.zaiUsage.snapshot(ctx.zaiUsage, config.model) : null;
    models.push({ value: 'selected', label: `Selected: ${config.model || config.provider}`, blocked: config.provider === 'gemma' || config.provider === 'zai' ? JC.llm.problem(config) || (quota && quota.blocked) || (zaiState && zaiState.blocked) : '', note: quota ? `Gemma: ${quota.requests} / ${quota.limits.rpd} requests today.` : zaiState ? `Free Z.ai: ${zaiState.requests} requests today (UTC).` : '' });
  }
  if (nanoAvailability === null) {
    nanoAvailability = typeof LanguageModel !== 'undefined' ? await LanguageModel.availability(NANO_LANG).catch(() => 'unavailable') : 'unavailable';
    if (revision !== askRevision) return;
  }
  // Show Nano even when it cannot run, and explain why without hiding the retry controls.
  models.push({ value: 'nano', label: 'Gemini Nano (on-device)', blocked: nanoAvailability === 'unavailable' ? 'Nano is unavailable on this computer. Choose another model.' : '', note: nanoAvailability === 'available' ? 'Runs locally on your computer.' : 'First use downloads the on-device model.' });
  if (gemma) for (const model of JC.llm.GEMMA_MODELS) {
    if (config.provider === 'gemma' && config.model === model) continue;
    const quota = JC.gemmaUsage.snapshot(ctx.usage, model, gemma.limits);
    models.push({ value: 'gemma:' + model, label: `Free Gemma ${model.includes('26b') ? '26B' : '31B'}`, blocked: quota.blocked, note: `Gemma: ${quota.requests} / ${quota.limits.rpd} requests today.` });
  }
  else if (config.provider !== 'gemma') models.push({ value: 'gemma-unconfigured', label: 'Gemma (configure in Settings)', blocked: 'Add a free-tier Gemma key in Settings to use hosted retries.' });
  if (zai) for (const model of JC.llm.ZAI_MODELS) {
    if (config.provider === 'zai' && config.model === model) continue;
    const state = JC.zaiUsage.snapshot(ctx.zaiUsage, model);
    models.push({ value: 'zai:' + model, label: `Free Z.ai ${model}`, blocked: state.blocked, note: `Free Z.ai: ${state.requests} requests today (UTC). Calls are queued.` });
  }
  else if (config.provider !== 'zai') models.push({ value: 'zai-unconfigured', label: 'Z.ai (configure in Settings)', blocked: 'Add a free Z.ai Standard API key in Settings to use hosted retries.' });
  askOptions = models;
  $('ask-model').replaceChildren(...models.map((model) => el('option', { value: model.value }, model.label)));
  if (models.some((m) => m.value === previousChoice)) $('ask-model').value = previousChoice;
  else $('ask-model').value = (models.find((m) => !m.blocked) || models[0]).value;
  modelControls();
  if (ctx.state) {
    const signature = JSON.stringify(ctx.state);
    if (!askBusy && signature !== lastAnswerSignature) {
      lastAnswerSignature = signature;
      $('ask-status').textContent = answerStatus(ctx.state);
    }
  } else if (lastAnswerSignature && !askBusy) {
    lastAnswerSignature = '';
    $('ask-status').textContent = '';
  }
}

$('btn-questions').addEventListener('click', async () => {
  await refreshAsk(true);
  $('ask').scrollIntoView({ block: 'start', behavior: 'smooth' });
});
$('btn-ask-refresh').addEventListener('click', () => { nanoAvailability = null; refreshAsk(true); });
$('ask-model').addEventListener('change', modelControls);
$('btn-ask-local').addEventListener('click', async () => {
  const choice = $('ask-model').value;
  const selected = askOptions.find((model) => model.value === choice);
  if (!askEligible || !selected || selected.blocked || askBusy || answerRunning) return;
  askBusy = true;
  modelControls();
  const status = (text) => ($('ask-status').textContent = text);
  try {
    // The first download must be initiated directly by the user's click in the extension page.
    if (choice === 'nano' && nanoAvailability !== 'available') {
      status('Downloading the on-device model. Keep this panel open…');
      const monitor = (m) => m.addEventListener('downloadprogress', (e) => status(`Downloading Gemini Nano: ${Math.round((e.loaded || 0) * 100)}%`));
      let session;
      try { session = await LanguageModel.create({ ...NANO_LANG, monitor }); }
      catch (_) { session = await LanguageModel.create({ monitor }); }
      session.destroy();
      nanoAvailability = 'available';
    }
    status(`Answering the remaining questions with ${selected.label}…`);
    const r = await chrome.runtime.sendMessage({ type: 'jc:ai-answer-open', tabId, choice });
    if (!r || !r.ok) throw new Error((r && r.error) || 'No reply from the model.');
    status(answerStatus({ ...r, model: selected.label }));
  } catch (e) {
    status('AI could not answer: ' + (e.message || e) + '. Choose another model or copy the prompt.');
  } finally {
    askBusy = false;
    refreshAsk(true);
  }
});
$('btn-ask-copy').addEventListener('click', async () => {
  const qs = await currentQuestions();
  if (!qs.length) return ($('ask-status').textContent = 'No unanswered questions on this form. Run Autofill first if you haven\'t.');
  const job = await chrome.runtime.sendMessage({ type: 'jc:job-context', tabId }).catch(() => null);
  const { profile, resumeText } = await chrome.storage.local.get(['profile', 'resumeText']);
  const prompt = globalThis.JC.ask.buildPrompt({ questions: qs, job: job && job.job, profile, resumeText });
  await navigator.clipboard.writeText(prompt);
  $('ask-status').textContent = `Prompt copied (${qs.length} question${qs.length === 1 ? '' : 's'}, ${Math.round(prompt.length / 1000)}k characters). Paste it into Claude or ChatGPT, then paste the reply here.`;
});
$('btn-ask-claude').addEventListener('click', () => chrome.tabs.create({ url: 'https://claude.ai/new' }));
$('btn-ask-gpt').addEventListener('click', () => chrome.tabs.create({ url: 'https://chatgpt.com/' }));
$('btn-ask-fill').addEventListener('click', async () => {
  let parsed;
  try {
    parsed = globalThis.JC.ask.parseReply($('ask-reply').value, await currentQuestions());
  } catch (e) {
    $('ask-status').textContent = e.message;
    return;
  }
  const n = Object.keys(parsed.overrides).length;
  if (!n && !parsed.askMe.length) return ($('ask-status').textContent = 'The reply had no answers for the questions on this form (was it for another page?).');
  const r = await send('autofill', { overrides: parsed.overrides, aiPass: true });
  const manual = ((r && r.needsInput) || []).filter((f) => parsed.overrides[(f.selector || '').replace(/^\[data-jc-ref="|"\]$/g, '')]);
  const parts = [`Filled ${r && r.filledCount != null ? r.filledCount : n} field(s).`];
  if (parsed.askMe.length) parts.push(`Needs your own answer: ${parsed.askMe.join('; ')}.`);
  if (manual.length) parts.push(`Pick by hand (custom dropdowns): ${manual.map((f) => `${f.label} → ${f.suggested || ''}`).join('; ')}.`);
  parts.push('Review, then Submit yourself. Answers you submit are remembered for next time.');
  $('ask-status').textContent = parts.join(' ');
  refreshAsk();
});

// ------------------------------------------------------- apply one by one
async function refreshQueue() {
  const q = await chrome.runtime.sendMessage({ type: 'jc:queue-state', tabId });
  const on = !!(q && q.active);
  $('btn-queue').hidden = on || !isAggregator();
  $('queue-box').hidden = !on && !(q && q.finishedReason);
  if (!q) return;
  const counts = `Applied ${q.applied || 0} · skipped ${q.skipped || 0}${q.failed ? ` · couldn't open ${q.failed}` : ''}`;
  $('queue-status').textContent = on
    ? `${q.current ? `Now: ${q.current.title || 'job'} (fill in anything missing, then Submit; closing its tab skips it).` : 'Opening the next job…'} ${counts}`
    : `Finished: ${q.finishedReason || ''}. ${counts}${q.lastError ? ` · last problem: ${q.lastError}` : ''}`;
  $('btn-q-skip').hidden = $('btn-q-stop').hidden = !on;
  if (on) setTimeout(refreshQueue, 1500);
}
$('btn-queue').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'jc:queue-start', tabId });
  $('btn-queue').hidden = true;
  refreshQueue();
});
$('btn-q-skip').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'jc:queue-skip', tabId }).then(refreshQueue));
$('btn-q-stop').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'jc:queue-stop', tabId }).then(refreshQueue));

// ------------------------------------------------------------- debug log (always on)
$('btn-debug').addEventListener('click', async () => {
  const r = await chrome.runtime.sendMessage({ type: 'jc:debug-get' });
  const text = JSON.stringify({ kind: 'job-copilot-debug-log', version: r.version, userAgent: r.userAgent, copiedAt: new Date().toISOString(), events: r.log }, null, 1);
  try {
    await navigator.clipboard.writeText(text);
    $('debug-status').textContent = `Copied ${r.log.length} recent steps. Paste them to Claude.`;
  } catch (_) {
    $('debug-status').textContent = 'Copy failed.';
  }
});

// ---------------------------------------------------------------- recorder
async function refreshRec() {
  if (!tabId) return;
  const r = await chrome.runtime.sendMessage({ type: 'jc:rec-query', tabId });
  $('btn-rec').textContent = r && r.on ? 'Stop & copy report' : 'Record what I do';
  $('btn-rec').classList.toggle('primary', !!(r && r.on));
  $('rec-status').textContent = r && r.on ? `Recording this tab (${r.events} events). Do the steps on the page, then reopen this popup and stop.` : '';
}
$('btn-rec').addEventListener('click', async () => {
  const q = await chrome.runtime.sendMessage({ type: 'jc:rec-query', tabId });
  if (q && q.on) {
    const r = await chrome.runtime.sendMessage({ type: 'jc:rec-stop', tabId });
    if (!r || !r.ok) return ($('rec-status').textContent = (r && r.error) || 'Could not stop.');
    const text = JSON.stringify(r.report, null, 1);
    // Offer a file too: big reports are easier to attach than to paste, and the clipboard can fail.
    const save = $('rec-save');
    save.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    save.download = `job-copilot-recording-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
    save.hidden = false;
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch (_) {
      /* clipboard blocked: use the file link */
    }
    $('rec-status').textContent = copied
      ? `Copied the report (${r.report.events.length} events, ${Math.round(text.length / 1024)} KB). Paste it to Claude, or save it as a file:`
      : `Report ready (${r.report.events.length} events). Copying failed, so save it as a file and attach it:`;
    $('btn-rec').textContent = 'Record what I do';
    $('btn-rec').classList.remove('primary');
    return;
  }
  await chrome.runtime.sendMessage({ type: 'jc:rec-start', tabId });
  await refreshRec();
});

init();
refreshRec();

$('btn-tailor').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('draft/draft.html?tab=' + tabId) }));
