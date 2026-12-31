/*
 * Job Copilot: service worker.
 * - Runs commands in every frame of a tab and merges the results (application
 *   forms often live in iframes, e.g. Greenhouse embeds on company sites).
 * - Fetches local files for attachFile (localhost only).
 * - Maintains the toolbar badge.
 */
importScripts('shared/config.js', 'shared/profile-schema.js', 'shared/field-rules.js', 'shared/ask-prompt.js', 'shared/nano-check.js', 'shared/draft.js', 'shared/ai-tasks.js', 'shared/llm.js', 'shared/gemma-usage.js', 'shared/zai-usage.js', 'shared/pdf-writer.js', 'shared/latex-writer.js');

const gemmaTracker = self.JC.gemmaUsage.createTracker(chrome.storage.local);
const zaiTracker = self.JC.zaiUsage.createTracker(chrome.storage.local);

const FRAME_CMDS = new Set(['startApplication', 'nextStep', 'ping', 'detect', 'extractJobs', 'loadMoreJobs', 'resolveApplyLinks', 'stopResolve', 'extractJob', 'scanForm', 'autofill', 'fillField', 'attachFile', 'followApply', 'reviewFix', 'showField', 'flagFields']);

// ---------------------------------------------------- tabs opened by Apply buttons
// Job boards often open the employer's site in a new tab. Remember child tabs per
// opener so detect() can tell Claude where the application went.
const childTabs = new Map(); // openerTabId -> [{ tabId, url, title, openedAt }]
// ------------------------------------------------ "Record what I do" (debugging)
const recordings = new Map(); // tabId -> { startedAt, url, events: [] }
const REC_MAX_EVENTS = 400;
const REC_MAX_MS = 15 * 60 * 1000;
async function recSave(tabId) {
  const r = recordings.get(tabId);
  try {
    if (r) await chrome.storage.session.set({ ['rec:' + tabId]: r });
    else await chrome.storage.session.remove('rec:' + tabId);
  } catch (_) {
    /* session storage unavailable */
  }
}
async function recGet(tabId) {
  if (recordings.has(tabId)) return recordings.get(tabId);
  try {
    const v = (await chrome.storage.session.get('rec:' + tabId))['rec:' + tabId];
    if (v) recordings.set(tabId, v);
    return v || null;
  } catch (_) {
    return null;
  }
}
// ---------------------------------------------------- always-on debug log
// The last 300 notable events across tabs (extension steps, redirects caught, autofill results,
// confirmations, errors), so a problem can be reported without having started a recording.
const DEBUG_MAX = 300;
let debugQueue = Promise.resolve();
let learnQueue = Promise.resolve();
const DEBUG_TYPES = new Set(['extension-step', 'apply-link-saved', 'application-confirmed', 'tab-closed', 'autofill', 'error']);
function debugAdd(tabId, ev) {
  if (!DEBUG_TYPES.has(ev.type)) return;
  const entry = Object.assign({ at: new Date().toISOString(), tabId }, ev);
  debugQueue = debugQueue.then(async () => {
    try {
      const { debugLog } = await chrome.storage.session.get('debugLog');
      const log = (debugLog || []).concat(entry).slice(-DEBUG_MAX);
      await chrome.storage.session.set({ debugLog: log });
    } catch (_) {
      /* ignore */
    }
  });
}

async function recAdd(tabId, ev) {
  debugAdd(tabId, ev);
  const r = await recGet(tabId);
  if (!r) return;
  if (Date.now() - r.startedAt > REC_MAX_MS) return recStop(tabId);
  ev.t = ev.t || Date.now();
  ev.sinceStartMs = ev.t - r.startedAt;
  r.events.push(ev);
  if (r.events.length > REC_MAX_EVENTS) r.events.splice(0, r.events.length - REC_MAX_EVENTS);
  await recSave(tabId);
}
async function recStart(tabId) {
  const tab = await chrome.tabs.get(tabId);
  recordings.set(tabId, { startedAt: Date.now(), url: tab.url, version: self.JC.VERSION, userAgent: navigator.userAgent, events: [] });
  await recSave(tabId);
  await chrome.action.setBadgeText({ tabId, text: 'REC' });
  await chrome.action.setBadgeBackgroundColor({ tabId, color: '#dc2626' });
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => globalThis.JC && globalThis.JC.recorder && globalThis.JC.recorder.start() }).catch(() => {});
  return { ok: true };
}
async function recStop(tabId) {
  const r = await recGet(tabId);
  recordings.delete(tabId);
  await recSave(tabId);
  await chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => globalThis.JC && globalThis.JC.recorder && globalThis.JC.recorder.stop() }).catch(() => {});
  if (!r) return { ok: false, error: 'This tab was not being recorded.' };
  return { ok: true, report: Object.assign({ kind: 'job-copilot-recording', stoppedAt: Date.now(), durationMs: Date.now() - r.startedAt }, r) };
}

chrome.tabs.onCreated.addListener((tab) => {
  if (tab.openerTabId !== undefined) recAdd(tab.openerTabId, { type: 'tab-opened', tabId: tab.id, url: tab.pendingUrl || tab.url || '' });
  if (tab.openerTabId === undefined) return;
  // A tab opened by an application tab (a careers page opening its ATS in a new tab) is part of it.
  // Only right after an Apply click there, so other tabs you open from it stay normal tabs.
  if (Date.now() - (applyClickedAt.get(tab.openerTabId) || 0) < 15000)
    getApplying(tab.openerTabId).then((a) => {
      if (a) setApplying(tab.id, Object.assign({}, a, { openerTabId: a.openerTabId || tab.openerTabId }));
    });
  const list = childTabs.get(tab.openerTabId) || [];
  list.push({ tabId: tab.id, url: tab.pendingUrl || tab.url || '', title: tab.title || '', openedAt: new Date().toISOString() });
  childTabs.set(tab.openerTabId, list.slice(-5));
});
// ---------------------------------------------------- saved apply links
// Employer application links found for jobs on boards/aggregators: { [jobKey]: { applyUrl, ... } }.
let linkQueue = Promise.resolve();
function saveApplyLink(key, data) {
  linkQueue = linkQueue.then(async () => {
    const { applyLinks } = await chrome.storage.local.get('applyLinks');
    const all = applyLinks || {};
    all[key] = data;
    const keys = Object.keys(all);
    if (keys.length > 2000) for (const k of keys.slice(0, keys.length - 2000)) delete all[k];
    await chrome.storage.local.set({ applyLinks: all });
  });
  return linkQueue;
}

// The job card the user clicked last, per tab: a tab the site opens shortly after (Jobright's
// "Apply Without Customizing") is credited to that job.
const lastJob = new Map(); // tabId -> { key, title, company, at }

// Tabs where an application is in progress, so a confirmation there can be credited to the job
// (and the job board tab that opened it). Kept in session storage: applying can take a while.
async function setApplying(tabId, info) {
  try {
    await chrome.storage.session.set({ ['applying:' + tabId]: Object.assign({ at: Date.now() }, info) });
  } catch (_) {
    /* ignore */
  }
}
async function getApplying(tabId) {
  try {
    return (await chrome.storage.session.get('applying:' + tabId))['applying:' + tabId] || null;
  } catch (_) {
    return null;
  }
}

// ------------------------------------------------ "Apply one by one" queue
// queues: feedTabId -> { active, done: [jobKey], applied, skipped, failed, current: { key, title, tabId } }
// Kept in session storage too: the service worker is stopped after ~30 s idle (while you fill a form).
const queues = new Map();
const queuesReady = chrome.storage.session
  .get('queues')
  .then((v) => {
    for (const [k, q] of Object.entries(v.queues || {})) queues.set(Number(k), q);
  })
  .catch(() => {});
function qSave() {
  return chrome.storage.session.set({ queues: Object.fromEntries(queues) }).catch(() => {});
}
const QUEUE_MAX_FAILS = 3;
async function queueAdvance(feedTabId, why) {
  await queuesReady;
  const q = queues.get(feedTabId);
  if (!q || !q.active) return;
  q.current = null;
  await qSave();
  await chrome.action.setBadgeText({ tabId: feedTabId, text: `Q${q.applied + q.skipped + q.failed + 1}` }).catch(() => {});
  await chrome.action.setBadgeBackgroundColor({ tabId: feedTabId, color: '#7c3aed' }).catch(() => {});
  let r;
  try {
    await chrome.tabs.update(feedTabId, { active: true });
    r = await chrome.tabs.sendMessage(feedTabId, { type: 'jc:queue-next', skip: q.done });
  } catch (e) {
    r = { ok: false, done: true, reason: 'The job board tab is gone: ' + (e.message || e) };
  }
  recAdd(feedTabId, { type: 'extension-step', detail: { queue: true, why, next: r } });
  if (!r || r.done) {
    q.active = false;
    q.finishedReason = (r && r.reason) || 'finished';
    await qSave();
    await chrome.action.setBadgeText({ tabId: feedTabId, text: '' }).catch(() => {});
    return;
  }
  if (!r.ok) {
    q.done.push(r.key);
    q.failed++;
    q.lastError = `${r.title}: ${r.reason}`;
    if (q.failed >= QUEUE_MAX_FAILS && q.applied + q.skipped === 0) {
      q.active = false;
      q.finishedReason = 'Stopped: the first jobs could not be opened (' + r.reason + ')';
      await qSave();
      return;
    }
    await qSave();
    setTimeout(() => queueAdvance(feedTabId, 'previous job failed'), 1500);
    return;
  }
  // The employer tab was opened by jc:open-tab (queue: true), which sets q.current.
  q.done.push(r.key);
  await qSave();
}

async function markApplied(tabId, msg, senderUrl) {
  const info = await getApplying(tabId);
  const at = new Date().toISOString();
  const record = { at, confirmation: String(msg.text || '').slice(0, 200), pageTitle: String(msg.title || '').slice(0, 200), applyUrl: (info && info.applyUrl) || senderUrl || '', key: (info && info.key) || '', title: (info && info.title) || '', company: (info && info.company) || '' };
  const { applications, applyLinks, savedJobs } = await chrome.storage.local.get(['applications', 'applyLinks', 'savedJobs']);
  const apps = (applications || []).filter((a) => !(record.key && a.key === record.key) && a.applyUrl !== record.applyUrl);
  apps.push(record);
  const links = applyLinks || {};
  if (record.key) links[record.key] = Object.assign({}, links[record.key] || {}, { appliedAt: at, applyUrl: (links[record.key] && links[record.key].applyUrl) || record.applyUrl });
  const saved = (savedJobs || []).map((j) => (j.url && (j.url === record.key || j.applyUrl === record.applyUrl) ? Object.assign({}, j, { status: 'applied', appliedAt: at }) : j));
  await chrome.storage.local.set({ applications: apps.slice(-1000), applyLinks: links, savedJobs: saved });
  await chrome.action.setBadgeText({ tabId, text: '✓' }).catch(() => {});
  await chrome.action.setBadgeBackgroundColor({ tabId, color: '#16a34a' }).catch(() => {});
  if (info && info.openerTabId) chrome.tabs.sendMessage(info.openerTabId, { type: 'jc:applied', key: record.key, at }).catch(() => {});
  recAdd(tabId, { type: 'application-confirmed', key: record.key, url: senderUrl, text: record.confirmation });
  if (info && info.openerTabId) recAdd(info.openerTabId, { type: 'application-confirmed', key: record.key, url: senderUrl });
  // Apply one by one: move on to the next job after a confirmed submission.
  await queuesReady;
  for (const [feedTabId, q] of queues) {
    if (q.active && q.current && q.current.tabId === tabId) {
      q.applied++;
      q.current = null;
      await qSave();
      setTimeout(async () => {
        await chrome.tabs.remove(tabId).catch(() => {});
        queueAdvance(feedTabId, 'applied');
      }, 3000);
    }
  }
  return { ok: true, key: record.key };
}

// Autofill an employer form opened from a job board, once it has loaded (setting autoFillOpened).
const autofillDone = new Set();
const autofillPending = new Map();
const applyClickedAt = new Map(); // tabId -> when Apply was last clicked there (by Job Copilot or you)
const startedApply = new Set(); // "tabId|path" pages where the employer's Apply was clicked already
const pathOf = (u) => {
  try {
    const x = new URL(u);
    return x.origin + x.pathname;
  } catch (_) {
    return String(u || '');
  }
};
const startedCount = (tabId) => [...startedApply].filter((k) => k.startsWith(tabId + '|')).length;
const loginNoted = new Set(); // tabId -> timer (debounce: several load events per step)
const combinedActive = new Map();
async function simplifyThenFill(tabId) {
  const { settings } = await chrome.storage.local.get('settings');
  if (!settings?.simplifyConfirmed) return { ok: false, error: 'In Simplify settings, turn off Continue and submit automatically. Then enable combined autofill in Job Copilot settings.' };
  if (combinedActive.has(tabId)) return { ok: false, error: 'Combined autofill is already running in this tab.' };
  combinedActive.set(tabId, 'simplify');
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!settings.companionMode) await chrome.storage.session.set({ ['companion:' + tabId]: true });
    debugAdd(tabId, { type: 'extension-step', detail: { step: 'Starting Simplify autofill' } });
    // Run once in the top frame. Never retry a UI action when the page navigates mid-click.
    const results = await chrome.scripting.executeScript({ target: { tabId }, func: () => globalThis.JC?.simplify?.run() });
    const simplify = results[0]?.result;
    if (!simplify?.ok) {
      const error = simplify?.error || 'Simplify’s panel is unavailable. Open it and try again.';
      debugAdd(tabId, { type: 'extension-step', detail: { step: 'Simplify autofill stopped', reason: error } });
      return { ok: false, error };
    }
    if ((await chrome.tabs.get(tabId)).url !== tab.url) return { ok: false, error: 'The application changed during Simplify autofill. Review the new page.' };
    combinedActive.set(tabId, 'gaps');
    debugAdd(tabId, { type: 'extension-step', detail: { step: 'Simplify finished. Filling missing answers.' } });
    const result = await runCommand(tabId, 'autofill', { fillMissing: true }, 'popup', true);
    return { ...result, simplify };
  } catch (error) {
    return { ok: false, error: error.message || String(error) };
  } finally { combinedActive.delete(tabId); }
}

function automaticSimplify(settings) { return !!(settings?.companionMode && settings?.autoSimplify && settings?.simplifyConfirmed); }

function scheduleAutofill(tabId, openerTabId, pageKey) {
  clearTimeout(autofillPending.get(tabId));
  // Once per distinct form (multi-step forms: iCIMS, Workday, Taleo… get each step), identified by
  // the form's question labels, since some systems keep the same URL path across steps.
  const attempt = async (n) => {
    const { settings } = await chrome.storage.local.get('settings');
    const companionKey = 'companion:' + tabId;
    if (settings?.autoFillOpened === false || (settings?.companionMode && !automaticSimplify(settings)) || combinedActive.has(tabId) || (await chrome.storage.session.get(companionKey))[companionKey]) return;
    let tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch (_) {
      return;
    }
    if (tab.status !== 'complete' && n < 10) return setTimeout(() => attempt(n + 1), 1000);
    const d = await runCommand(tabId, 'detect', {}, 'popup').catch(() => null);
    if (d && d.login && d.login.required) {
      // Sign-in / create-account steps are the user's; the next page gets autofilled after.
      if (!loginNoted.has(tabId + '|' + tab.url)) {
        loginNoted.add(tabId + '|' + tab.url);
        debugAdd(tabId, { type: 'extension-step', detail: { step: 'sign-in or create-account page: waiting for you', url: tab.url } });
      }
      // Some sites show the form in place after sign-in (no new page load): keep checking.
      if (n < 200) autofillPending.set(tabId, setTimeout(() => attempt(n + 1), 4000));
      return;
    }
    const pathKey = tabId + '|' + pathOf(tab.url);
    if (d && !d.application && d.pageType === 'job' && !startedApply.has(pathKey) && startedCount(tabId) < 3) {
      // The employer's own job page (Workday, iCIMS, SmartRecruiters…): start the application.
      // Once per page, up to three pages per tab (job page -> "Apply online" page -> form).
      const { settings: st } = await chrome.storage.local.get('settings');
      if (!st || st.autoContinue !== false) {
        startedApply.add(pathKey);
        const s = await runCommand(tabId, 'startApplication', {}, 'popup').catch((e) => ({ ok: false, reason: String(e) }));
        debugAdd(tabId, { type: 'extension-step', detail: { step: 'started the application on the employer page', result: s && (s.chose || (s.login && 'sign-in') || (s.form && 'form') || s.reason), steps: s && s.steps } });
        return setTimeout(() => attempt(1), 2500);
      }
    }
    const scan = await runCommand(tabId, 'scanForm', {}, 'popup').catch(() => null);
    // Any page in an application tab with at least two questions we know how to answer counts,
    // not only pages that look like a classic application (later steps have no name or email).
    const keyed = ((scan && scan.fields) || []).filter((f) => f.profileKey && f.type !== 'file').length;
    if (!d || (!d.application && keyed < 2)) {
      if (n < 6) autofillPending.set(tabId, setTimeout(() => attempt(n + 1), 1500)); // forms rendered by JavaScript
      return;
    }
    const sig = tabId + '|' + ((scan && scan.fields) || []).map((f) => f.label).slice(0, 12).join('|');
    if (autofillDone.has(sig)) return;
    autofillDone.add(sig);
    const { settings: latestSettings } = await chrome.storage.local.get('settings');
    if ((latestSettings?.companionMode && !automaticSimplify(latestSettings)) || latestSettings?.autoFillOpened === false || combinedActive.has(tabId) || (await chrome.storage.session.get(companionKey))[companionKey]) return;
    const r = await (automaticSimplify(latestSettings) ? simplifyThenFill(tabId) : runCommand(tabId, 'autofill', {}, 'popup')).catch((e) => ({ ok: false, error: String(e) }));
    debugAdd(tabId, { type: 'extension-step', detail: { step: 'auto-filled application page', page: pageKey || tab.url, filled: r && r.filledCount, needsInput: r && r.needsInput && r.needsInput.length, error: r && r.error } });
    if (openerTabId) recAdd(openerTabId, { type: 'extension-step', detail: { step: 'autofilled employer form', tabId, filled: r && r.filledCount, needsInput: r && r.needsInput && r.needsInput.length, error: r && r.error } });
    if (r && r.ok) await maybeContinue(tabId, r);
    if (r && r.ok) {
      await chrome.action.setBadgeText({ tabId, text: 'FILL' }).catch(() => {});
      await chrome.action.setBadgeBackgroundColor({ tabId, color: '#16a34a' }).catch(() => {});
    }
  };
  autofillPending.set(tabId, setTimeout(() => attempt(0), 1500));
}

// Multi-page applications: after a page is filled with nothing required left for you, click Next /
// Continue / Save and Continue. Never Submit: on the last page the submit button is outlined for you.
const advanced = new Map(); // tabId -> pages advanced (a cap against loops)
async function maybeContinue(tabId, r) {
  const { settings } = await chrome.storage.local.get('settings');
  const companionKey = 'companion:' + tabId;
  if (r.fillMissing || settings?.autoNext === false || settings?.companionMode || (await chrome.storage.session.get(companionKey))[companionKey]) return;
  // Job boards' own forms (Easy Apply, 1-Click Apply): their "Continue" may submit right away.
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const portal = tab && tab.url ? self.JC.portalForHost(new URL(tab.url).hostname) : null;
  if (portal && (portal.aggregator || ['linkedin', 'indeed', 'glassdoor', 'wellfound'].includes(portal.id))) {
    debugAdd(tabId, { type: 'extension-step', detail: { step: `${portal.name}'s own application form: filled, Continue / Submit left to you` } });
    return;
  }
  const pending = aiAnswerPending.get(tabId);
  if (pending) {
    const a = await Promise.race([pending, new Promise((res) => setTimeout(() => res({ answered: 0, timeout: true }), 90000))]);
    if (a && a.answered) {
      debugAdd(tabId, { type: 'extension-step', detail: { step: 'AI answered questions on this page: read them, then click Continue yourself' } });
      return;
    }
    const key = 'fill:' + tabId;
    const latest = (await chrome.storage.session.get(key).catch(() => ({})))[key];
    if (latest) r = Object.assign({}, r, { needsInput: latest.needsInput });
  }
  // Answers the on-device AI thinks contradict your data: you look first.
  await Promise.race([aiQueue.catch(() => {}), new Promise((res) => setTimeout(res, 30000))]);
  const fk = 'fill:' + tabId;
  const flags = (((await chrome.storage.session.get(fk).catch(() => ({})))[fk] || {}).flags) || {};
  if (Object.values(flags).includes('wrong')) {
    debugAdd(tabId, { type: 'extension-step', detail: { step: 'AI thinks an answer here may be wrong: check it, then click Continue yourself' } });
    return;
  }
  const blocking = (r.needsInput || []).filter((f) => f.required);
  if (blocking.length) {
    debugAdd(tabId, { type: 'extension-step', detail: { step: 'waiting for you before Save and Continue', required: blocking.map((f) => (f.label || '').slice(0, 60)).slice(0, 10) } });
    return;
  }
  if ((advanced.get(tabId) || 0) >= 15) return;
  // Let the on-device check finish, and give you a moment to see the page.
  await Promise.race([aiQueue, new Promise((res) => setTimeout(res, 15000))]);
  await new Promise((res) => setTimeout(res, 2500));
  const n = await runCommand(tabId, 'nextStep', {}, 'popup').catch((e) => ({ ok: false, reason: String(e) }));
  if (n && n.ok && n.clicked) advanced.set(tabId, (advanced.get(tabId) || 0) + 1);
  debugAdd(tabId, {
    type: 'extension-step',
    detail: n && n.ok ? { step: `clicked "${n.clicked}"`, siteErrors: n.errors && n.errors.length ? n.errors : undefined } : { step: n && n.submit ? `last page: review it and click "${n.submit}" yourself` : 'no Next / Continue button found', reason: n && n.reason },
  });
}

// Application tabs (opened from a job board): autofill each new page or step as it loads.
chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  if (info.status !== 'complete' && !info.url) return;
  const applying = await getApplying(tabId);
  if (!applying) return;
  let page = '';
  try {
    const u = new URL(tab.url || info.url || '');
    page = u.origin + u.pathname; // query strings change on every step reload; the path marks the step
  } catch (_) {
    return;
  }
  scheduleAutofill(tabId, applying.openerTabId || null, page);
});

// Tabs whose job link is already known (opened by Job Copilot itself, or credited once): later
// redirects in those tabs (login pages, error pages, ATS hops) must not overwrite the saved link.
const linkSettledTabs = new Set();

async function creditOpenedTab(openerId, url, childTabId) {
  if (childTabId && linkSettledTabs.has(childTabId)) return;
  const lj = lastJob.get(openerId);
  if (!lj || Date.now() - lj.at > 90000) return;
  let opener;
  try {
    opener = await chrome.tabs.get(openerId);
  } catch (_) {
    return;
  }
  const real = self.JC.unwrapUrl(url);
  const host = (u) => {
    try {
      return new URL(u).hostname.replace(/^www\./, '');
    } catch (_) {
      return '';
    }
  };
  if (!/^https?:/i.test(real) || host(real) === host(opener.url || '')) return;
  const data = { applyUrl: real, applyHost: host(real), via: 'your-click', at: new Date().toISOString(), title: lj.title || '', company: lj.company || '' };
  lastJob.delete(openerId);
  if (childTabId) linkSettledTabs.add(childTabId);
  await saveApplyLink(lj.key, data);
  if (childTabId) {
    await setApplying(childTabId, { key: lj.key, title: lj.title, company: lj.company, location: lj.location, description: lj.description, openerTabId: openerId, applyUrl: real });
    scheduleAutofill(childTabId, openerId);
  }
  chrome.tabs.sendMessage(openerId, { type: 'jc:apply-link-seen', key: lj.key, data }).catch(() => {});
  recAdd(openerId, { type: 'apply-link-saved', key: lj.key, url: real });
}

// ---------------------------------------------------- real clicks (optional)
// With the user's opt-in (debugger permission), click like a real mouse via the DevTools protocol,
// so sites that ignore script clicks respond. Chrome shows a "debugging this browser" bar meanwhile.
const debugAttached = new Map(); // tabId -> detach timer
async function realClick(tabId, x, y) {
  if (!chrome.debugger) return { ok: false, error: 'Real clicks need the debugger permission (Job Copilot options).' };
  const target = { tabId };
  try {
    if (!debugAttached.has(tabId)) await chrome.debugger.attach(target, '1.3');
    clearTimeout(debugAttached.get(tabId));
    debugAttached.set(tabId, setTimeout(() => chrome.debugger.detach(target).catch(() => {}), 30000));
    await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
}
if (chrome.debugger) chrome.debugger.onDetach.addListener((src) => debugAttached.delete(src.tabId));

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.url && tab.openerTabId !== undefined) recAdd(tab.openerTabId, { type: 'tab-url', tabId, url: info.url });
  if (info.url && tab.openerTabId !== undefined && /^https?:/i.test(info.url)) creditOpenedTab(tab.openerTabId, info.url, tabId);
  if (!info.url && !info.title) return;
  for (const list of childTabs.values()) for (const c of list) if (c.tabId === tabId) Object.assign(c, { url: tab.url || c.url, title: tab.title || c.title });
});
// Tabs that open and close again within seconds (Jobright does this before its pop-up). Their
// address is often the real application link, so keep it, reported as detect().flashedTabs.
const flashedTabs = new Map(); // openerTabId -> [{ url, openedAt, closedAt }]
chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove(['fill:' + tabId, 'ai-answer:' + tabId, 'companion:' + tabId]).catch(() => {});
  aiAnswerPending.delete(tabId);
  aiAnswerActive.delete(tabId);
  verified.delete(tabId);
  // Apply one by one: closing the employer tab without submitting skips that job.
  queuesReady.then(() => {
    for (const [feedTabId, q] of queues) {
      if (q.active && q.current && q.current.tabId === tabId) {
        q.skipped++;
        q.current = null;
        setTimeout(() => queueAdvance(feedTabId, 'skipped (tab closed)'), 800);
      }
      if (feedTabId === tabId) queues.delete(tabId);
    }
    qSave();
  });
  for (const [opener, list] of childTabs) {
    const c = list.find((x) => x.tabId === tabId);
    if (c) recAdd(opener, { type: 'tab-closed', tabId, url: c.url, openForMs: Date.now() - Date.parse(c.openedAt) });
  }
  if (recordings.has(tabId)) {
    recordings.delete(tabId);
    recSave(tabId);
  }
  childTabs.delete(tabId);
  flashedTabs.delete(tabId);
  for (const [k, list] of childTabs) {
    const gone = list.find((c) => c.tabId === tabId);
    if (gone && Date.now() - Date.parse(gone.openedAt) < 15000 && /^https?:/.test(gone.url)) {
      flashedTabs.set(k, (flashedTabs.get(k) || []).concat({ url: gone.url, openedAt: gone.openedAt, closedAt: new Date().toISOString() }).slice(-5));
    }
    childTabs.set(k, list.filter((c) => c.tabId !== tabId));
  }
});

async function runInFrames(tabId, cmd, payload) {
  let results;
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: (c, p) => (globalThis.JC && globalThis.JC.handle ? globalThis.JC.handle(c, p) : null),
      args: [cmd, payload],
    });
  } catch (e) {
    // Some frames (e.g. chrome:// or blocked) can make allFrames fail; retry top frame only.
    results = await chrome.scripting.executeScript({
      target: { tabId },
      func: (c, p) => (globalThis.JC && globalThis.JC.handle ? globalThis.JC.handle(c, p) : null),
      args: [cmd, payload],
    });
  }
  return results.filter((r) => r && r.result).map((r) => Object.assign({ frameId: r.frameId }, r.result));
}

function merge(cmd, frames) {
  if (!frames.length) return { ok: false, error: 'Job Copilot is not running in this tab. Reload the tab (content scripts load on page load) and try again.' };
  const top = frames.find((f) => f.frameId === 0) || frames[0];
  const errors = frames.filter((f) => f.ok === false && f.error).map((f) => ({ frame: f.frame, error: f.error }));

  switch (cmd) {
    case 'ping':
      return top;
    case 'detect': {
      const app = frames.find((f) => f.application);
      const login = frames.map((f) => f.login).find((l) => l && l.required) || top.login;
      const submitted = frames.map((f) => f.submitted).find(Boolean);
      const out = Object.assign({}, top, { login, jobCount: top.jobCount || 0 });
      if (submitted) out.submitted = submitted;
      delete out.frameId;
      if (app && app !== top) {
        out.pageType = 'application';
        out.application = true;
        out.applicationFrame = app.url;
        out.portal = out.portal || app.portal;
        delete out.apply;
      }
      return out;
    }
    case 'resolveApplyLinks': {
      const f = frames.find((x) => x.frameId === 0) || frames[0];
      return Object.assign({}, f, { count: (f.jobs || []).length });
    }
    case 'loadMoreJobs':
    case 'extractJobs': {
      const seen = new Set();
      const jobs = [];
      for (const f of frames) for (const j of f.jobs || []) {
        const k = j.url || j.jobId || j.title + j.company;
        if (!seen.has(k)) {
          seen.add(k);
          jobs.push(j);
        }
      }
      return { ok: true, url: top.frame, portal: top.portal, count: jobs.length, added: frames.reduce((n, f) => n + (f.added || 0), 0), jobs };
    }
    case 'extractJob': {
      const withJob = frames.filter((f) => f.job && f.job.title);
      withJob.sort((a, b) => (b.job.description || '').length - (a.job.description || '').length);
      return withJob.length ? { ok: true, job: withJob[0].job, frame: withJob[0].frame } : { ok: false, error: 'No job posting found on this page.' };
    }
    case 'scanForm': {
      const fields = [];
      for (const f of frames) for (const x of f.fields || []) fields.push(Object.assign({ frame: f.isTop ? 'top' : f.frame }, x));
      return { ok: true, application: frames.some((f) => f.application), count: fields.length, fields };
    }
    case 'autofill': {
      const out = { ok: errors.length < frames.length, filledCount: 0, filled: [], skipped: [], needsInput: [], corrected: [], review: [], verify: [], errors };
      for (const f of frames) {
        if (!f.ok) continue;
        out.filledCount += f.filledCount || 0;
        if (f.parseWaitMs) out.parseWaitMs = Math.max(out.parseWaitMs || 0, f.parseWaitMs);
        out.corrected.push(...(f.corrected || []));
        const tag = (x) => Object.assign({ frame: f.isTop === false ? f.frame : 'top' }, x);
        out.filled.push(...(f.filled || []).map(tag));
        out.skipped.push(...(f.skipped || []).map(tag));
        out.needsInput.push(...(f.needsInput || []).map(tag));
        out.review.push(...(f.review || []).map(tag));
        out.verify.push(...(f.verify || []));
      }
      if (!out.ok) out.error = errors[0] && errors[0].error;
      out.reminder = 'Nothing was submitted. Review the form, answer needsInput items, then ask the user before clicking Submit.';
      return out;
    }
    case 'reviewFix': {
      const out = { ok: true, changed: [], flagged: [] };
      for (const f of frames) {
        out.changed.push(...(f.changed || []));
        out.flagged.push(...(f.flagged || []));
      }
      return out;
    }
    case 'followApply':
      return frames.find((f) => f.frameId === 0) || frames[0];
    case 'startApplication':
      return frames.find((f) => f.frameId === 0) || frames[0];
    case 'nextStep':
      return frames.find((f) => f.ok) || frames.find((f) => f.submit) || frames.find((f) => f.frameId === 0) || frames[0];
    case 'showField':
    case 'fillField':
    case 'attachFile': {
      const hit = frames.find((f) => f.ok);
      return hit || { ok: false, error: (errors[0] && errors[0].error) || 'field not found', errors };
    }
    default:
      return top;
  }
}

function isLocalUrl(u) {
  try {
    const url = new URL(u);
    return ['http:', 'https:'].includes(url.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  } catch (_) {
    return false;
  }
}

async function fetchAsFile(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`fetch ${url} -> HTTP ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length > 10 * 1024 * 1024) throw new Error('file larger than 10 MB');
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'resume.pdf');
  const type = res.headers.get('content-type') || (name.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream');
  return { name, type: type.split(';')[0], dataBase64: btoa(bin) };
}

// ------------------------------------------------------------ on-device check (Gemini Nano)
// The Prompt API isn't available in a service worker, so an offscreen page runs the model.
let offscreenReady = null;
async function ensureOffscreen() {
  if (!chrome.offscreen) throw new Error('offscreen pages need Chrome 109+');
  const has = chrome.runtime.getContexts ? (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length > 0 : false;
  if (has) return;
  offscreenReady =
    offscreenReady ||
    chrome.offscreen
      .createDocument({ url: 'offscreen/nano.html', reasons: ['DOM_PARSER'], justification: 'Run application AI tasks while the service worker is idle' })
      .catch((e) => {
        if (!/single offscreen|already/i.test(String(e))) throw e;
      })
      .finally(() => (offscreenReady = null));
  await offscreenReady;
}

/** The model chosen under "AI model" in options (Claude reuses the "Read my resume with Claude" key). */
async function llmConfig() {
  const { settings, claudeApi } = await chrome.storage.local.get(['settings', 'claudeApi']);
  const c = Object.assign({ provider: 'nano' }, (settings && settings.llm) || {});
  if (c.provider === 'claude') {
    c.apiKey = c.apiKey || (claudeApi && claudeApi.apiKey) || '';
    c.model = c.model || (claudeApi && claudeApi.model) || 'claude-haiku-5-5';
  }
  return self.JC.llm.normalizeConfig(c);
}

/** An overloaded free model can be replaced once with the other available free model. */
async function availableZaiAlternate(config) {
  if (config?.provider !== 'zai') return null;
  const { zaiUsage } = await chrome.storage.local.get(self.JC.zaiUsage.STORAGE_KEY);
  if (!self.JC.zaiUsage.snapshot(zaiUsage, config.model).canTryAlternate) return null;
  const model = self.JC.llm.ZAI_MODELS.find((id) => id !== config.model && !self.JC.zaiUsage.snapshot(zaiUsage, id).blocked);
  return model ? { ...config, model } : null;
}

/**
 * Run an AI task (src/shared/ai-tasks.js) on the chosen model. Nano, Ollama, Gemma and Z.ai run
 * in the offscreen page; other HTTP providers run here. Tests can store a canned Nano reply.
 */
async function runAI(kind, args, selectedConfig, oneOffFree = false) {
  const cfg = selectedConfig || await llmConfig();
  const { __testNanoReply } = await chrome.storage.local.get('__testNanoReply');
  args = Object.assign({ testReply: __testNanoReply }, args);
  if (cfg.provider === 'rules' && !args.testReply) {
    if (kind === 'ping') return { ok: true, reply: 'Local rules ready', ms: 0 };
    if (kind === 'tailor') return { ok: true, draft: self.JC.draft.fromProfile(args.profile, args.job, args.resumeText, args.documents) };
    return { ok: false, error: 'No language model is selected.' };
  }
  if (['nano', 'ollama', 'gemma', 'zai'].includes(cfg.provider) || args.testReply) {
    await ensureOffscreen();
    const send = (config, oneOff = false) => chrome.runtime.sendMessage({ target: 'offscreen', type: 'jc:ai', kind, args, config: ['ollama', 'gemma', 'zai'].includes(config.provider) ? config : undefined, oneOffGemma: oneOff && config.provider === 'gemma', oneOffZai: oneOff && config.provider === 'zai' });
    // Model tests and explicit answer retries always use the requested model. Other Z.ai
    // tasks can choose the other free model during a temporary service outage.
    if (cfg.provider === 'zai' && kind !== 'ping' && kind !== 'answer' && !selectedConfig) {
      const alternate = await availableZaiAlternate(cfg);
      if (alternate) return send(alternate, true);
      const response = await send(cfg, oneOffFree);
      if (response?.ok) return response;
      const retry = await availableZaiAlternate(cfg);
      return retry ? send(retry, true) : response;
    }
    return send(cfg, oneOffFree);
  }
  try {
    return await self.JC.aiTasks[kind](Object.assign({ batch: 8, small: false }, args), self.JC.llm.completer(cfg));
  } catch (e) {
    return { ok: false, error: `${cfg.provider === 'claude' ? 'Claude' : cfg.model || 'model'}: ${e.message || e}` };
  }
}

let aiQueue = Promise.resolve();
function aiCheck(tabId, review) {
  aiQueue = aiQueue.then(async () => {
    const { settings, profile } = await chrome.storage.local.get(['settings', 'profile']);
    if ((settings && (settings.aiCheck === false || settings.llm?.provider === 'rules')) || !profile) return;
    const t0 = Date.now();
    let res;
    try {
      res = await runAI('check', { review, profile });
    } catch (e) {
      res = { ok: false, error: String(e.message || e) };
    }
    if (!res || !res.ok) {
      debugAdd(tabId, { type: 'extension-step', detail: { step: 'AI field check skipped', reason: ((res && res.error) || 'no reply').slice(0, 200) } });
      return;
    }
    debugAdd(tabId, { type: 'extension-step', detail: { step: 'AI field check', checked: res.checked, ms: Date.now() - t0, disagreed: res.fixes.map((f) => `${f.label.slice(0, 60)}: ${f.from} -> ${f.to}`) } });
    if (!res.fixes.length) return;
    const byFrame = await runInFrames(tabId, 'reviewFix', { fixes: res.fixes, _origin: 'ai-check' }).catch(() => []);
    const out = merge('reviewFix', byFrame);
    debugAdd(tabId, { type: 'extension-step', detail: { step: 'on-device check applied', changed: (out.changed || []).map((c) => `${c.label.slice(0, 60)}: ${c.from} -> ${c.to}`), flagged: (out.flagged || []).map((c) => c.label.slice(0, 60)) } });
  });
  return aiQueue;
}

// Every answer put in (resume, saved, AI, choices, work history): the on-device AI says ok / wrong /
// unsure against your data. Doubtful ones are outlined on the page and marked in the side panel;
// nothing is changed. Each answer is checked once per tab.
const verified = new Map(); // tabId -> Set("selector|value")

/** The job behind an application tab: what this page shows, else what was kept when it was opened. */
async function jobFor(tabId) {
  const here = await runCommand(tabId, 'extractJob', {}, 'popup').catch(() => null);
  const h = (here && here.job) || {};
  const kept = (await getApplying(tabId)) || {};
  const employer = (job) => {
    const company = String(job.company || '').trim();
    let portal;
    try { portal = self.JC.portalForHost(new URL(job.url || job.key).hostname); } catch (_) {}
    // Older records could store a board's site name as the employer. Only explicit posting evidence establishes it.
    return portal && company.toLowerCase() === portal.name.toLowerCase() && !['posting', 'structured'].includes(job.companySource) ? '' : company;
  };
  const hereCompany = employer(h);
  const keptCompany = employer(kept);
  const currentPosting = ['posting', 'structured'].includes(h.companySource);
  const company = currentPosting && hereCompany ? hereCompany : keptCompany || hereCompany;
  const sameCompany = (a, b) => !a || !b || a.toLowerCase() === b.toLowerCase();
  const keptMatches = sameCompany(keptCompany, company);
  const hereMatches = sameCompany(hereCompany, company);
  const fromPosting = hereMatches && ['posting', 'structured'].includes(h.descriptionSource) && h.description;
  const description = fromPosting ? h.description : (keptMatches && kept.description) || (hereMatches && h.descriptionSource !== 'page' ? h.description : '') || '';
  return { title: (keptMatches && kept.title) || h.title || '', company, location: (currentPosting && h.location) || (keptMatches && kept.location) || h.location || '', description, url: h.url || kept.key || '' };
}
function aiVerify(tabId, items) {
  aiQueue = aiQueue.then(async () => {
    const { settings, profile, resumeText } = await chrome.storage.local.get(['settings', 'profile', 'resumeText']);
    if ((settings && (settings.aiCheck === false || settings.llm?.provider === 'rules')) || !profile) return;
    const seen = verified.get(tabId) || new Set();
    verified.set(tabId, seen);
    const fresh = items.filter((it) => !seen.has(it.selector + '|' + it.value));
    if (!fresh.length) return;
    fresh.forEach((it) => seen.add(it.selector + '|' + it.value));
    const t0 = Date.now();
    let res;
    try {
      const job = await jobFor(tabId).catch(() => null);
      res = await runAI('verify', { items: fresh, job, profile: self.JC.normalizeProfile(profile), resumeText });
    } catch (e) {
      res = { ok: false, error: String(e.message || e) };
    }
    if (!res || !res.ok) {
      debugAdd(tabId, { type: 'extension-step', detail: { step: 'AI answer check skipped', reason: ((res && res.error) || 'no reply').slice(0, 200) } });
      return;
    }
    debugAdd(tabId, { type: 'extension-step', detail: { step: `AI checked ${res.checked} answer${res.checked === 1 ? '' : 's'}`, ms: Date.now() - t0, doubtful: res.flags.map((f) => `${f.label.slice(0, 60)}: ${f.verdict}`) } });
    if (!res.flags.length) return;
    await runInFrames(tabId, 'flagFields', { flags: res.flags, _origin: 'ai-check' }).catch(() => []);
    const key = 'fill:' + tabId;
    const cur = (await chrome.storage.session.get(key).catch(() => ({})))[key];
    if (cur) {
      cur.flags = Object.assign({}, cur.flags || {}, Object.fromEntries(res.flags.map((f) => [f.selector, f.verdict])));
      await chrome.storage.session.set({ [key]: cur }).catch(() => {});
    }
  });
  return aiQueue;
}

// Unanswered questions after autofill: drafted by the on-device AI from the profile and resume only.
// Sensitive ones (EEO, signatures, salary, criminal history, IDs) are never answered automatically.
const aiAnswerPending = new Map(); // tabId -> most recent answer attempt (also used by auto-continue)
const aiAnswerActive = new Set();
const answerKey = (tabId) => 'ai-answer:' + tabId;

async function answerConfig(choice, settings) {
  if (choice === 'nano') return { provider: 'nano' };
  if (typeof choice === 'string' && choice.startsWith('gemma:')) {
    const model = choice.slice(6);
    const saved = self.JC.llm.gemmaConfig(settings);
    if (!saved || !self.JC.llm.GEMMA_MODELS.includes(model)) throw new Error('Configure a free Gemma API key in Settings first.');
    return { ...saved, model };
  }
  if (typeof choice === 'string' && choice.startsWith('zai:')) {
    const model = choice.slice(4);
    const saved = self.JC.llm.zaiConfig(settings);
    if (!saved || !self.JC.llm.ZAI_MODELS.includes(model)) throw new Error('Configure a free Z.ai API key in Settings first.');
    return { ...saved, model };
  }
  if (!choice || choice === 'selected') return llmConfig();
  throw new Error('Unknown retry model.');
}

async function openAnswerFields(tabId, expectedUrl) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || (expectedUrl && tab.url !== expectedUrl)) return null;
  const key = 'fill:' + tabId;
  const stored = (await chrome.storage.session.get(key).catch(() => ({})))[key];
  const scan = await runCommand(tabId, 'scanForm', {}, 'popup');
  if (!scan || !scan.ok) throw new Error((scan && scan.error) || 'Could not read the application.');
  const current = await chrome.tabs.get(tabId).catch(() => null);
  if (!current || current.url !== tab.url) return null;
  return { url: tab.url, fields: self.JC.ask.mergeOpenFields(scan.fields, stored && stored.url === tab.url ? stored.needsInput : []) };
}

async function nanoReady() {
  try {
    await ensureOffscreen();
    const result = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'jc:nano-availability' });
    return result && result.availability === 'available';
  } catch (_) {
    return false;
  }
}

function startAnswer(tabId, options = {}) {
  if (aiAnswerActive.has(tabId)) return options.manual ? Promise.resolve({ ok: false, error: 'An AI answer attempt is already running on this tab.' }) : aiAnswerPending.get(tabId);
  if (!options.manual && !self.JC.ask.autoQuestionsFrom(options.needsInput || []).length) {
    const done = Promise.resolve({ ok: true, answered: 0 });
    aiAnswerPending.set(tabId, done);
    return done;
  }
  aiAnswerActive.add(tabId);
  const pending = answerOpen(tabId, options).catch(async (e) => {
    const error = String(e.message || e);
    debugAdd(tabId, { type: 'extension-step', detail: { step: 'AI answering failed', reason: error } });
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab && (!options.url || tab.url === options.url)) await chrome.storage.session.set({ [answerKey(tabId)]: { url: tab.url, at: Date.now(), status: 'done', problems: [error], requested: 0, filledCount: 0 } }).catch(() => {});
    return { ok: false, answered: 0, error };
  }).finally(() => aiAnswerActive.delete(tabId));
  aiAnswerPending.set(tabId, pending);
  return pending;
}

async function answerOpen(tabId, { manual = false, needsInput, url, choice = 'selected', fillMissing = false } = {}) {
  const { settings, profile, resumeText } = await chrome.storage.local.get(['settings', 'profile', 'resumeText']);
  if (!profile) return { ok: false, answered: 0, error: 'Add your profile in options first.' };
  if (!manual && (settings && (settings.aiAnswer === false || settings.llm?.provider === 'rules'))) return { ok: true, answered: 0 };
  const cfg = await answerConfig(choice, settings);
  if (!cfg || cfg.provider === 'rules') return { ok: false, answered: 0, error: 'Select an AI model first.' };
  const key = answerKey(tabId);
  const initial = await openAnswerFields(tabId, url);
  if (!initial) return { ok: false, answered: 0, error: 'The application changed. Retry on the current page.' };
  url = initial.url;
  const restricted = needsInput && new Set(needsInput.map((f) => f.ref));
  let questions = self.JC.ask.autoQuestionsFrom(initial.fields).filter((q) => !restricted || restricted.has(q.id));
  if (!manual) questions = questions.slice(0, 12);
  if (!questions.length) return { ok: true, answered: 0, requested: 0, filledCount: 0, askMe: [], problems: [] };
  const t0 = Date.now();
  const base = { url, at: t0, provider: cfg.provider, model: cfg.model || cfg.provider, requested: questions.length, questionIds: questions.map((q) => q.id) };
  const publish = async (state) => {
    const page = await chrome.tabs.get(tabId).catch(() => null);
    if (page && page.url === url) await chrome.storage.session.set({ [key]: { ...base, ...state } }).catch(() => {});
  };
  await publish({ status: 'running' });
  await aiQueue.catch(() => {});
  const result = { ok: true, requested: questions.length, drafted: 0, answered: 0, filledCount: 0, askMe: [], problems: [], fallback: '' };
  try {
    const fresh = await openAnswerFields(tabId, url);
    if (!fresh) throw new Error('The application changed while waiting. Retry on the current page.');
    const eligible = new Set(self.JC.ask.autoQuestionsFrom(fresh.fields).map((q) => q.id));
    questions = questions.filter((q) => eligible.has(q.id));
    const job = questions.length && await jobFor(tabId);
    const run = async (group, config, oneOff = false) => {
      if (!group.length) return { ok: true, overrides: {}, askMe: [], askMeIds: [], failedIds: [], problems: [] };
      try {
        const res = await runAI('answer', { questions: group, job, profile: self.JC.normalizeProfile(profile), resumeText }, config, oneOff);
        return res && res.ok ? res : { overrides: {}, askMe: [], failedIds: group.map((q) => q.id), problems: [(res && res.error) || 'No reply from the model.'] };
      } catch (e) {
        return { overrides: {}, askMe: [], failedIds: group.map((q) => q.id), problems: [String(e.message || e)] };
      }
    };
    const oneOff = typeof choice === 'string' && /^(gemma|zai):/.test(choice);
    const primary = await run(questions, cfg, oneOff);
    let overrides = primary.overrides || {};
    result.askMe = [...(primary.askMe || [])];
    result.problems = [...(primary.problems || [])];
    // An explicit ASK_ME means the profile does not establish an answer. Retry only
    // technical failures and rescan before each attempt in case the applicant filled a field.
    let failed = new Set(primary.failedIds || []);
    const retryRemaining = async (config, label, oneOff = false) => {
      const open = await openAnswerFields(tabId, url);
      const current = new Set(open ? self.JC.ask.autoQuestionsFrom(open.fields).map((q) => q.id) : []);
      const retry = questions.filter((q) => failed.has(q.id) && current.has(q.id));
      if (!retry.length) { failed.clear(); return; }
      result.fallback = [result.fallback, label].filter(Boolean).join(' → ');
      await publish({ status: 'running', fallback: result.fallback, problems: result.problems });
      const extra = await run(retry, config, oneOff);
      overrides = { ...overrides, ...(extra.overrides || {}) };
      result.askMe.push(...(extra.askMe || []));
      result.problems.push(...(extra.problems || []));
      failed = new Set(extra.failedIds || []);
    };
    if (!manual && cfg.provider !== 'nano' && failed.size && await nanoReady()) {
      await retryRemaining({ provider: 'nano' }, 'Gemini Nano');
    }
    if (!manual && failed.size) {
      let triedZai = cfg.provider === 'zai' ? cfg : null;
      const zai = self.JC.llm.zaiConfig(settings);
      if (!triedZai && zai?.autoFallback === true) {
        triedZai = zai;
        await retryRemaining(zai, zai.model, true);
      }
      const alternate = failed.size && await availableZaiAlternate(triedZai);
      if (alternate) await retryRemaining(alternate, alternate.model, true);
    }
    result.drafted = Object.keys(overrides).length;
    const beforeFill = await openAnswerFields(tabId, url);
    if (!beforeFill) throw new Error('The application changed before answers could be filled.');
    const current = new Set(self.JC.ask.autoQuestionsFrom(beforeFill.fields).map((q) => q.id));
    overrides = Object.fromEntries(Object.entries(overrides).filter(([id]) => current.has(id)));
    if (Object.keys(overrides).length) {
      const fill = await runCommand(tabId, 'autofill', { overrides, overrideSource: 'ai', aiPass: true, fillMissing }, 'popup');
      result.answered = result.filledCount = (fill && fill.filledCount) || 0;
      if (!fill || !fill.ok) result.problems.push((fill && fill.error) || 'Could not fill the answers.');
    }
  } catch (e) {
    result.problems.push(String(e.message || e));
  }
  result.askMe = [...new Set(result.askMe)];
  result.problems = [...new Set(result.problems)];
  debugAdd(tabId, { type: 'extension-step', detail: { step: `AI drafted ${result.drafted} of ${result.requested} open answer${result.requested === 1 ? '' : 's'}`, filled: result.filledCount, ms: Date.now() - t0, askMe: result.askMe.slice(0, 8), problems: result.problems.slice(0, 3), fallback: result.fallback || undefined } });
  await publish({ status: 'done', ...result });
  return result;
}

async function runCommand(tabId, cmd, payload, origin, fromCombined = false) {
  if (cmd === 'autofill' && combinedActive.has(tabId) && !fromCombined && !(payload?.aiPass && combinedActive.get(tabId) === 'gaps')) return { ok: false, error: 'Wait for combined autofill to finish.' };
  if (!FRAME_CMDS.has(cmd) || cmd === 'reviewFix' || cmd === 'flagFields') return { ok: false, error: `unknown command: ${cmd}` };
  // Never trust an origin claimed by the page; it is set here from the sender.
  payload = Object.assign({}, payload, { _origin: origin });
  delete payload.files;

  if (cmd === 'attachFile') {
    if (payload.url) {
      if (!isLocalUrl(payload.url)) return { ok: false, error: 'attachFile only fetches from http://127.0.0.1 or http://localhost (serve the file locally first).' };
      try {
        payload.file = await fetchAsFile(payload.url);
      } catch (e) {
        return { ok: false, error: String(e.message || e) };
      }
    } else {
      const kind = payload.kind || 'resume';
      const stored = (await chrome.storage.local.get(kind))[kind];
      if (!stored) return { ok: false, error: `No ${kind} stored in Job Copilot options and no url given.` };
      payload.file = stored;
    }
  }
  if (cmd === 'autofill') {
    const { settings } = await chrome.storage.local.get('settings');
    const companionKey = 'companion:' + tabId;
    const explicit = payload.fillMissing;
    if (!payload.aiPass && explicit === true && !settings?.companionMode) await chrome.storage.session.set({ [companionKey]: true });
    else if (!payload.aiPass && explicit === false) await chrome.storage.session.remove(companionKey);
    payload.fillMissing = explicit === true || !!settings?.companionMode || !!(await chrome.storage.session.get(companionKey))[companionKey];
    // Skills pickers rank skills by the job description: give it the one kept with the application.
    const kept = await getApplying(tabId);
    if (!payload.jobDesc && kept && kept.description) payload.jobDesc = kept.description;
    // An approved tailored draft for this job: fill and attach from it.
    payload.draftKey = await draftKeyFor(tabId);
  }
  const out = merge(cmd, await runInFrames(tabId, cmd, payload));
  if (cmd === 'autofill') {
    const tab = await chrome.tabs.get(tabId).catch(() => ({}));
    debugAdd(tabId, { type: 'autofill', url: tab.url, from: origin, ok: out.ok, error: out.error, filled: out.filledCount, needsInput: (out.needsInput || []).map((f) => `${(f.label || '').slice(0, 80)} (${f.reason})`).slice(0, 30), corrected: (out.corrected || []).map((c) => c.label), parseWaitMs: out.parseWaitMs });
    if (!payload.fillMissing && out.review && out.review.length) aiCheck(tabId, out.review); // runs on its own, after the reply
    if (!payload.aiPass && out.verify && out.verify.length) aiVerify(tabId, out.verify);
    delete out.review;
    delete out.verify;
    // The side panel shows what was filled with what (values stay inside the extension).
    const previous = (await chrome.storage.session.get('fill:' + tabId).catch(() => ({})))['fill:' + tabId];
    const samePage = previous && previous.url === tab.url;
    const prior = payload.aiPass && samePage ? previous : null;
    const previousFlags = samePage ? previous.flags || {} : {};
    const filledNow = out.filled || [];
    const needNow = out.needsInput || [];
    const changed = new Set([...filledNow, ...needNow].map((f) => f.selector).filter(Boolean));
    const filled = [...(prior ? (prior.filled || []).filter((f) => !changed.has(f.selector)) : []), ...filledNow];
    const needsInput = [...(prior ? (prior.needsInput || []).filter((f) => !changed.has(f.selector)) : []), ...needNow];
    await chrome.storage.session
      .set({
        ['fill:' + tabId]: {
          at: Date.now(),
          url: tab.url,
          filled: filled.slice(0, 120),
          needsInput: needsInput.slice(0, 60).map((f) => ({ ...f, options: (f.options || []).slice(0, 50), suggested: f.suggested && String(f.suggested).slice(0, 120) })),
          corrected: [...(prior ? prior.corrected || [] : []), ...(out.corrected || [])],
          // Keep earlier flags only for fields still in this fill (a new page or step starts clean).
          flags: (() => {
            const keep = new Set(filled.map((f) => f.selector));
            return Object.fromEntries(Object.entries(previousFlags).filter(([sel]) => keep.has(sel)));
          })(),
        },
      })
      .catch(() => {});
    out.fillMissing = payload.fillMissing;
    if (!payload.aiPass && out.ok && origin !== 'bridge') startAnswer(tabId, { needsInput: out.needsInput || [], url: tab.url, fillMissing: payload.fillMissing });
    // Never return profile values to the page bridge.
    if (origin === 'bridge') out.filled = (out.filled || []).map((f) => Object.assign({}, f, { value: undefined }));
  } else if (out && out.ok === false && out.error) {
    debugAdd(tabId, { type: 'error', cmd, from: origin, error: String(out.error).slice(0, 300) });
  }
  if (cmd === 'detect') {
    const kids = (childTabs.get(tabId) || []).filter((c) => /^https?:/.test(c.url));
    if (kids.length) out.openedTabs = kids;
    const flashed = flashedTabs.get(tabId) || [];
    if (flashed.length) out.flashedTabs = flashed.map((f) => Object.assign({}, f, { url: self.JC.unwrapUrl ? self.JC.unwrapUrl(f.url) : f.url }));
  }
  return out;
}

// ------------------------------------------------------------------ badge
async function setBadge(tabId, status) {
  const { settings } = await chrome.storage.local.get('settings');
  if (settings && settings.showBadge === false) return chrome.action.setBadgeText({ tabId, text: '' });
  let text = '';
  let color = '#2563eb';
  if (status.login && status.login.required) {
    text = 'LOG';
    color = '#d97706';
  } else if (status.application) {
    text = 'FILL';
    color = '#16a34a';
  } else if (status.jobCount) {
    text = String(Math.min(status.jobCount, 999));
  } else if (status.pageType === 'job') {
    text = 'JOB';
  }
  await chrome.action.setBadgeBackgroundColor({ tabId, color });
  await chrome.action.setBadgeText({ tabId, text });
  const label = [status.portalName, status.pageType !== 'unknown' && status.pageType, status.jobCount && `${status.jobCount} jobs`].filter(Boolean).join(' · ');
  await chrome.action.setTitle({ tabId, title: label ? `Job Copilot: ${label}` : 'Job Copilot' });
}

let rememberQueue = Promise.resolve();
async function rememberAnswers(items, ctx) {
  const { settings, profile } = await chrome.storage.local.get(['settings', 'profile']);
  if ((settings && settings.rememberAnswers === false) || !profile || !Array.isArray(items)) return { ok: false };
  const p = self.JC.normalizeProfile(profile);
  const r = self.JC.rules.mergeAnswers(p.answers, items.slice(0, 60), { company: String((ctx && ctx.company) || '').slice(0, 80), host: String((ctx && ctx.host) || '').slice(0, 120) });
  p.answers = r.answers; // also persists updated use counts
  await chrome.storage.local.set({ profile: p });
  return { ok: true, added: r.added, updated: r.updated };
}

// Extension pages (popup, options) vs. content scripts running in web pages.
const isExtensionPage = (sender) => sender.id === chrome.runtime.id && String(sender.url || '').startsWith(chrome.runtime.getURL(''));
let settingsWrites = Promise.resolve();

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && (msg.target === 'offscreen' || /^jc:(draft-|llm-test)/.test(msg.type || ''))) return false; // handled elsewhere
  (async () => {
    const fromExt = isExtensionPage(sender);
    if (msg.type === 'jc:ai-heartbeat' && fromExt) return { ok: true };
    if (fromExt && sender.url === chrome.runtime.getURL('offscreen/nano.html')) {
      if (msg.type === 'jc:gemma-reserve') {
        const { settings } = await chrome.storage.local.get('settings');
        const current = msg.oneOffGemma ? self.JC.llm.gemmaConfig(settings) : await llmConfig();
        if (!current || current.provider !== 'gemma' || (!msg.oneOffGemma && current.model !== msg.model) || !self.JC.llm.GEMMA_MODELS.includes(msg.model) || current.apiKey !== msg.apiKey) throw new Error('Gemma settings changed. Retry with the selected model.');
        const reservation = await gemmaTracker.reserveTokens(msg.model, msg.tokens, current.limits);
        return { ok: true, reservation };
      }
      if (msg.type === 'jc:gemma-record') {
        await gemmaTracker.record(msg.reservation, msg.response, msg.status, msg.retryAfter);
        return { ok: true };
      }
      if (msg.type === 'jc:zai-reserve') {
        const { settings } = await chrome.storage.local.get('settings');
        const current = msg.oneOffZai ? self.JC.llm.zaiConfig(settings) : await llmConfig();
        if (!current || current.provider !== 'zai' || (!msg.oneOffZai && current.model !== msg.model) || !self.JC.llm.ZAI_MODELS.includes(msg.model) || current.apiKey !== msg.apiKey) throw new Error('Z.ai settings changed. Retry with a configured free model.');
        return { ok: true, reservation: await zaiTracker.reserve(msg.model) };
      }
      if (msg.type === 'jc:zai-record') {
        await zaiTracker.record(msg.reservation, msg.response, msg.status, msg.retryAfter);
        return { ok: true };
      }
    }
    if (msg.type === 'jc:settings-patch' && fromExt) {
      const write = settingsWrites.then(async () => {
        const { settings } = await chrome.storage.local.get('settings');
        const next = { ...settings, ...msg.patch };
        if (msg.patch.llm) {
          const selected = self.JC.llm.normalizeConfig(msg.patch.llm);
          const previous = self.JC.llm.normalizeConfig(settings && settings.llm);
          if (selected && selected.provider === 'gemma') next.gemmaRetry = selected;
          else if (previous && previous.provider === 'gemma') next.gemmaRetry = previous;
          if (selected && selected.provider === 'zai') next.zaiRetry = selected;
          else if (previous && previous.provider === 'zai' && !msg.patch.zaiRetry) next.zaiRetry = previous;
        }
        await chrome.storage.local.set({ settings: next });
        return { ok: true };
      });
      settingsWrites = write.catch(() => {});
      return write;
    }
    if (msg.type === 'jc:status' && sender.tab && !fromExt) {
      if (sender.frameId === 0) await setBadge(sender.tab.id, msg.status);
      return { ok: true };
    }
    if (msg.type === 'jc:applying' && sender.tab && !fromExt) {
      // followApply in the same tab: the job board page is replaced by the employer's form.
      if (msg.job && msg.job.key) {
        const prev = await getApplying(sender.tab.id);
        const kept = prev && prev.key ? Object.fromEntries(Object.entries(prev).filter(([, value]) => value)) : {};
        await setApplying(sender.tab.id, Object.assign({}, msg.job, kept, { openerTabId: (prev && prev.openerTabId) || null, applyUrl: msg.url }));
      }
      // Apply was clicked on this page already (by Job Copilot or by you): don't click it again,
      // just autofill what it opens.
      if (msg.job && msg.job.started) {
        applyClickedAt.set(sender.tab.id, Date.now());
        startedApply.add(sender.tab.id + '|' + pathOf(sender.url || sender.tab.url));
        scheduleAutofill(sender.tab.id, null, 'apply clicked');
      }
      return { ok: true };
    }
    if (msg.type === 'jc:applied-confirmed' && sender.tab && !fromExt) {
      return markApplied(sender.tab.id, msg, sender.url || sender.tab.url);
    }
    if (msg.type === 'jc:apply-link-save' && sender.tab && !fromExt) {
      if (msg.key && msg.data && /^https?:/i.test(String(msg.data.applyUrl || ''))) await saveApplyLink(String(msg.key).slice(0, 500), msg.data);
      return { ok: true };
    }
    if (msg.type === 'jc:last-job' && sender.tab && !fromExt) {
      lastJob.set(sender.tab.id, { key: String(msg.key || '').slice(0, 500), title: msg.title, company: msg.company, location: msg.location, description: String(msg.description || '').slice(0, 6500), at: Date.now() });
      return { ok: true };
    }
    if (msg.type === 'jc:progress' && sender.tab && !fromExt) {
      await chrome.action.setBadgeText({ tabId: sender.tab.id, text: String(msg.text || '').slice(0, 5) });
      if (msg.text) await chrome.action.setBadgeBackgroundColor({ tabId: sender.tab.id, color: '#7c3aed' });
      return { ok: true };
    }
    if (msg.type === 'jc:real-click' && sender.tab && !fromExt && sender.frameId === 0) {
      const { settings } = await chrome.storage.local.get('settings');
      if (!settings || !settings.realClicks) return { ok: false, error: 'Real clicks are turned off.' };
      return realClick(sender.tab.id, Number(msg.x), Number(msg.y));
    }
    if (msg.type === 'jc:open-tab' && sender.tab && !fromExt) {
      // followApply({ newTab: true }): open the employer's application next to the job board tab.
      if (!/^https?:\/\//i.test(String(msg.url || ''))) return { ok: false };
      msg.url = self.JC.cleanApplyUrl(msg.url);
      const t = await chrome.tabs.create({ url: msg.url, openerTabId: sender.tab.id, index: sender.tab.index + 1 });
      linkSettledTabs.add(t.id);
      if (msg.queue) {
        await queuesReady;
        const q = queues.get(sender.tab.id);
        if (q && q.active) {
          q.current = { key: msg.job && msg.job.key, title: msg.job && msg.job.title, tabId: t.id };
          await qSave();
        }
      }
      if (msg.job && msg.job.key) await setApplying(t.id, Object.assign({}, msg.job, { openerTabId: sender.tab.id, applyUrl: msg.url }));
      if (msg.autofill) scheduleAutofill(t.id, sender.tab.id);
      return { ok: true, tabId: t.id };
    }
    if (msg.type === 'jc:form-changed' && sender.tab && !fromExt) {
      // New questions appeared in place (single-page ATS steps): autofill if this is an application tab.
      const applying = await getApplying(sender.tab.id);
      if (applying) scheduleAutofill(sender.tab.id, applying.openerTabId || null, 'form changed');
      return { ok: true, applying: !!applying };
    }
    if (msg.type === 'jc:learn-label' && sender.tab && !fromExt) {
      // Label learned from another autofill: label text and profile key only, never the value.
      const label = String(msg.label || '').slice(0, 120);
      const key = String(msg.key || '');
      const allowed = ['firstName', 'lastName', 'preferredName', 'email', 'phone', 'address1', 'address2', 'city', 'state', 'postalCode', 'country', 'linkedin', 'github', 'portfolio', 'website', 'twitter', 'currentTitle', 'currentCompany', 'school', 'degree', 'fieldOfStudy'];
      if (!label || !allowed.includes(key)) return { ok: false };
      learnQueue = learnQueue.then(async () => {
        const { learnedLabels } = await chrome.storage.local.get('learnedLabels');
        const all = learnedLabels || {};
        const prev = all[label];
        all[label] = { key, display: String(msg.display || label).slice(0, 120), host: String(msg.host || '').slice(0, 120), count: prev && prev.key === key ? (prev.count || 1) + 1 : 1, at: new Date().toISOString(), replaces: msg.replaces || undefined };
        await chrome.storage.local.set({ learnedLabels: all });
      });
      await learnQueue;
      debugAdd(sender.tab.id, { type: 'extension-step', detail: { step: 'learned a field label from another autofill', label: String(msg.display || label).slice(0, 120), key, host: msg.host } });
      return { ok: true };
    }
    if (msg.type === 'jc:debug' && sender.tab && !fromExt) {
      debugAdd(sender.tab.id, Object.assign({}, msg.event));
      return { ok: true };
    }
    if (msg.type === 'jc:debug-get' && fromExt) {
      const { debugLog } = await chrome.storage.session.get('debugLog').catch(() => ({}));
      return { ok: true, log: debugLog || [], version: self.JC.VERSION, userAgent: navigator.userAgent };
    }
    if (msg.type === 'jc:debug-clear' && fromExt) {
      await chrome.storage.session.remove('debugLog').catch(() => {});
      return { ok: true };
    }
    if (msg.type === 'jc:rec-event' && sender.tab && !fromExt) {
      await recAdd(sender.tab.id, Object.assign({}, msg.event, { frameId: sender.frameId }));
      return { ok: true };
    }
    if (msg.type === 'jc:rec-status' && sender.tab && !fromExt) {
      return { on: !!(await recGet(sender.tab.id)) };
    }
    if (msg.type && msg.type.startsWith('jc:queue-')) await queuesReady;
    if (msg.type === 'jc:queue-start' && fromExt) {
      queues.set(msg.tabId, { active: true, done: [], applied: 0, skipped: 0, failed: 0, current: null, startedAt: Date.now() });
      await qSave();
      queueAdvance(msg.tabId, 'start');
      return { ok: true };
    }
    if (msg.type === 'jc:queue-skip' && fromExt) {
      const q = queues.get(msg.tabId);
      if (q && q.current) await chrome.tabs.remove(q.current.tabId).catch(() => {}); // onRemoved moves on
      return { ok: true };
    }
    if (msg.type === 'jc:queue-stop' && fromExt) {
      const q = queues.get(msg.tabId);
      if (q) {
        q.active = false;
        q.finishedReason = 'stopped';
        await qSave();
      }
      await chrome.action.setBadgeText({ tabId: msg.tabId, text: '' }).catch(() => {});
      return { ok: true };
    }
    if (msg.type === 'jc:queue-state' && fromExt) {
      const q = queues.get(msg.tabId);
      return q ? { active: q.active, applied: q.applied, skipped: q.skipped, failed: q.failed, current: q.current, lastError: q.lastError, finishedReason: q.finishedReason } : { active: false };
    }
    if (msg.type === 'jc:rec-start' && fromExt) return recStart(msg.tabId);
    if (msg.type === 'jc:rec-stop' && fromExt) return recStop(msg.tabId);
    if (msg.type === 'jc:rec-query' && fromExt) {
      const r = await recGet(msg.tabId);
      return { on: !!r, events: r ? r.events.length : 0 };
    }
    if (msg.type === 'jc:remember' && sender.tab && !fromExt) {
      // Answers to new questions captured on Submit/Next. Merged one at a time here so
      // several frames can't overwrite each other's writes.
      return (rememberQueue = rememberQueue.then(() => rememberAnswers(msg.items, msg.ctx)));
    }
    if (msg.type === 'jc:bridge' && sender.tab && !fromExt) {
      return runCommand(sender.tab.id, msg.cmd, msg.payload, 'bridge');
    }
    if (msg.type === 'jc:popup' && fromExt) {
      return runCommand(msg.tabId, msg.cmd, msg.payload, 'popup');
    }
    if (msg.type === 'jc:simplify-autofill' && fromExt) return simplifyThenFill(msg.tabId);
    if (msg.type === 'jc:job-context' && fromExt) return { ok: true, job: await jobFor(msg.tabId) };
    if (msg.type === 'jc:ai-answer-open' && fromExt) return startAnswer(msg.tabId, { manual: true, choice: msg.choice || 'selected' });
    return { ok: false, error: 'unknown message' };
  })()
    .then(sendResponse)
    .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
  return true;
});

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  const { settings } = await chrome.storage.local.get('settings');
  if (!settings) await chrome.storage.local.set({ settings: self.JC.DEFAULT_SETTINGS });
  if (reason === 'install') chrome.runtime.openOptionsPage();
});

// ---------------------------------------------------------------- side panel
// The toolbar icon opens Job Copilot in Chrome's side panel (setting openSidePanel), so it stays
// open next to the page and shows each question with its answer as forms are filled.
async function applyPanelSetting() {
  if (!chrome.sidePanel) return;
  const { settings } = await chrome.storage.local.get('settings');
  const panel = !settings || settings.openSidePanel !== false;
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: panel }).catch(() => {});
  await chrome.action.setPopup({ popup: panel ? '' : 'popup/popup.html' }).catch(() => {});
}
applyPanelSetting();
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'local' && ch.settings) applyPanelSetting();
});

// ------------------------------------------------------------ application drafts
// A tailored resume + cover letter per job (src/shared/draft.js), reviewed on draft/draft.html.
// Approved drafts fill the form (work history bullets, summary, skills, cover letter text) and
// their PDFs are the resume / cover letter that get attached, so both say the same thing.
async function draftKeyFor(tabId) {
  const a = await getApplying(tabId);
  if (a && a.key) return a.key;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || !tab.url) return '';
  const extracted = await runCommand(tabId, 'extractJob', {}, 'popup').catch(() => null);
  const job = extracted && extracted.job;
  // Match the job key passed by followApply, including job-identifying query parameters.
  return (job && (job.url || (job.jobId && new URL(tab.url).hostname + ':' + job.jobId))) || tab.url.split('#')[0];
}
async function getDrafts() {
  return (await chrome.storage.local.get('drafts')).drafts || {};
}
let draftWrites = Promise.resolve();
function saveDraft(d) {
  const write = draftWrites.then(async () => {
    const all = await getDrafts();
    all[d.key] = d;
    const keys = Object.keys(all).sort((a, b) => String(all[a].createdAt).localeCompare(String(all[b].createdAt)));
    while (keys.length > 40) delete all[keys.shift()];
    await chrome.storage.local.set({ drafts: all });
    return d;
  });
  draftWrites = write.catch(() => {});
  return write;
}
async function createDraft({ tabId, general, documents, templateOnly }) {
  const { profile, resumeText } = await chrome.storage.local.get(['profile', 'resumeText']);
  if (!profile) return { ok: false, error: 'No profile yet: add it in options first.' };
  let job = null;
  let key = 'general';
  if (!general && tabId) {
    job = await jobFor(tabId);
    key = await draftKeyFor(tabId);
    if (!job.title && !(job.description || '').trim()) return { ok: false, error: "Couldn't read this job. Open the job posting (or the application opened from it) and try again." };
  }
  const t0 = Date.now();
  documents = self.JC.draft.documentsOf(documents);
  if (!documents.resume && !documents.coverLetter) return { ok: false, error: 'Select a resume or cover letter.' };
  const cfg = await llmConfig();
  const draftJob = job && Object.assign({ key }, job);
  let res = templateOnly ? { ok: true, draft: self.JC.draft.fromProfile(profile, draftJob, resumeText, documents) } : await runAI('tailor', { profile: self.JC.normalizeProfile(profile), resumeText, job: draftJob, documents }).catch((e) => ({ ok: false, error: String(e.message || e) }));
  let provider = templateOnly ? 'rules' : cfg.provider;
  if ((!res || !res.ok) && ['nano', 'gemma', 'zai'].includes(cfg.provider)) {
    const fallback = self.JC.draft.fromProfile(profile, draftJob, resumeText, documents);
    const model = cfg.provider === 'gemma' ? 'Gemma' : cfg.provider === 'zai' ? 'Z.ai' : 'Chrome AI';
    fallback.warnings.unshift(`${model} could not write the draft (${(res && res.error) || 'no reply'}). Used local profile text and templates instead.`);
    res = { ok: true, draft: fallback };
    provider = 'rules';
  }
  if (!res || !res.ok) return { ok: false, error: (res && res.error) || 'no reply from the model' };
  const d = Object.assign(res.draft, { key, ms: Date.now() - t0, model: provider });
  if (job && (job.description || '').length < 200) d.warnings.unshift("This page shows little or none of the job description, so the draft is tailored mostly to the title. Open the job posting and write it again for a better fit.");
  if (tabId) debugAdd(tabId, { type: 'extension-step', detail: { step: 'tailored draft written', key, ms: d.ms, bullets: d.experience.reduce((n, e) => n + e.bullets.length, 0), warnings: d.warnings } });
  return { ok: true, draft: await saveDraft(d) };
}
function fileName(name, what, company) {
  const clean = (s) => String(s || '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return [clean(name) || 'Resume', what, clean(company)].filter(Boolean).join('-') + '.pdf';
}
async function approveDraft(d) {
  const { profile } = await chrome.storage.local.get('profile');
  const p = self.JC.normalizeProfile(profile);
  const doc = self.JC.draft.resumeDoc(p, d);
  const documents = self.JC.draft.documentsForDraft(d);
  const files = {};
  const sources = {};
  if (documents.resume) {
    const resume = self.JC.pdf.resume(doc);
    sources.resume = self.JC.latex.resume(doc);
    files.resume = { name: fileName(doc.name, 'Resume', d.job && d.job.company), type: 'application/pdf', size: resume.length, dataBase64: self.JC.pdf.toBase64(resume) };
  }
  if (documents.coverLetter && String(d.coverLetter || '').trim()) {
    const spec = { name: doc.name, contact: doc.contact.slice(0, 3), date: new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }), body: d.coverLetter };
    const letter = self.JC.pdf.letter(spec);
    sources.coverLetter = self.JC.latex.letter(spec);
    files.coverLetter = { name: fileName(doc.name, 'Cover-Letter', d.job && d.job.company), type: 'application/pdf', size: letter.length, dataBase64: self.JC.pdf.toBase64(letter) };
  }
  if (!Object.keys(files).length || (documents.coverLetter && !files.coverLetter)) throw new Error('Write the selected documents before approving.');
  return saveDraft(Object.assign({}, d, { documents, status: 'approved', approvedAt: new Date().toISOString(), files, sources }));
}
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const fromExt = sender.id === chrome.runtime.id && String(sender.url || '').startsWith(chrome.runtime.getURL(''));
  if (!fromExt || !msg || !/^jc:(draft-|llm-test)/.test(msg.type || '')) return;
  (async () => {
    if (msg.type === 'jc:llm-test') {
      if (typeof msg.choice === 'string' && msg.choice.startsWith('zai:')) {
        const { settings } = await chrome.storage.local.get('settings');
        return runAI('ping', { testReply: undefined }, await answerConfig(msg.choice, settings), true);
      }
      return runAI('ping', { testReply: undefined });
    }
    if (msg.type === 'jc:draft-for-tab') {
      const key = msg.general ? 'general' : await draftKeyFor(msg.tabId);
      const job = msg.general ? null : await jobFor(msg.tabId).catch(() => null);
      const scan = msg.general ? null : await runCommand(msg.tabId, 'scanForm', {}, 'popup').catch(() => null);
      const coverLetterRequired = !!(scan && scan.fields && scan.fields.some((f) => f.required && /^(coverLetter|coverLetterText)$/.test(f.profileKey || '') && !f.hasValue));
      return { ok: true, key, job, draft: (await getDrafts())[key] || null, coverLetterRequired, application: !!(scan && scan.application), model: await llmConfig() };
    }
    if (msg.type === 'jc:draft-create') return createDraft(msg);
    if (msg.type === 'jc:draft-save') return { ok: true, draft: await saveDraft(msg.draft) };
    if (msg.type === 'jc:draft-approve') {
      const draft = await approveDraft(msg.draft);
      let fill = null;
      if (msg.fill && msg.tabId && await draftKeyFor(msg.tabId) === draft.key) {
        fill = await runCommand(msg.tabId, 'autofill', {}, 'popup').catch((e) => ({ ok: false, error: String(e.message || e) }));
      }
      return { ok: true, draft, fill };
    }
    if (msg.type === 'jc:draft-delete') {
      const write = draftWrites.then(async () => {
        const all = await getDrafts();
        delete all[msg.key];
        await chrome.storage.local.set({ drafts: all });
      });
      draftWrites = write.catch(() => {});
      await write;
      return { ok: true };
    }
    return { ok: false, error: 'unknown draft message' };
  })()
    .then(sendResponse)
    .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
  return true;
});
