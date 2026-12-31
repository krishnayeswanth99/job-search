/* Job Copilot options page: profile editor, saved answers, files, saved jobs, bridge settings. */
const $ = (id) => document.getElementById(id);
const JC = globalThis.JC;
let profile = JC.emptyProfile();
let saveTimer = null;
let profileWrites = Promise.resolve();

function el(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'value') n.value = v;
    else if (v !== undefined && v !== null) n.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined) n.append(k.nodeType ? k : document.createTextNode(String(k)));
  return n;
}

function flash(msg) {
  $('save-state').textContent = msg;
  clearTimeout(flash.t);
  flash.t = setTimeout(() => ($('save-state').textContent = ''), 1800);
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    await persistProfile();
    flash('Saved');
  }, 300);
}

// ---------------------------------------------------------------- profile
function renderProfile() {
  const form = $('profile-form');
  form.replaceChildren();
  for (const s of JC.PROFILE_SECTIONS) {
    form.append(el('h3', {}, s.title));
    if (s.hint) form.append(el('p', { class: 'muted' }, s.hint));
    const grid = el('div', { class: 'grid' });
    for (const [key, label, type] of s.fields) {
      const input = el('input', { type: type || 'text', value: (profile[s.id] && profile[s.id][key]) || '', 'data-section': s.id, 'data-key': key });
      input.addEventListener('input', () => {
        profile[s.id][key] = input.value;
        scheduleSave();
      });
      grid.append(el('label', {}, label, input));
    }
    form.append(grid);
  }
  $('howDidYouHear').value = profile.howDidYouHear || '';
  $('summary').value = profile.summary || '';
  renderAnswers();
  renderHistory();
}

// ------------------------------------------- work experience & education lists
const EXP_FIELDS = [
  ['title', 'Job title'],
  ['company', 'Company'],
  ['location', 'Location'],
  ['start', 'Start (YYYY-MM)'],
  ['end', 'End (YYYY-MM, empty if current)'],
  ['current', 'I currently work here', 'checkbox'],
  ['description', 'Resume bullets (one per line)', 'textarea'],
  ['details', 'More detail & projects, for tailoring (what you built, tools, scale, results; as much as you like, only real facts)', 'textarea'],
];
const EDU_FIELDS = [
  ['school', 'School'],
  ['degree', 'Degree'],
  ['fieldOfStudy', 'Field of study'],
  ['start', 'Start (YYYY-MM)'],
  ['end', 'End (YYYY-MM)'],
  ['gpa', 'GPA'],
];
function renderList(boxId, list, fields, empty) {
  const box = $(boxId);
  box.replaceChildren();
  if (!list.length) box.append(el('p', { class: 'muted' }, empty));
  list.forEach((item, i) => {
    const grid = el('div', { class: 'grid history-entry' });
    for (const [key, label, type] of fields) {
      let input;
      if (type === 'checkbox') {
        input = el('input', { type: 'checkbox' });
        input.checked = !!item[key];
        input.addEventListener('change', () => {
          item[key] = input.checked;
          if (input.checked && key === 'current') item.end = '';
          scheduleSave();
        });
      } else {
        input = el(type === 'textarea' ? 'textarea' : 'input', type === 'textarea' ? { rows: key === 'details' ? 5 : 3 } : { value: item[key] || '' });
        if (type === 'textarea') input.value = item[key] || '';
        input.addEventListener('input', () => {
          item[key] = input.value;
          scheduleSave();
        });
      }
      grid.append(el('label', type === 'textarea' ? { class: 'wide' } : {}, label, input));
    }
    const up = el('button', { class: 'small', type: 'button', onclick: () => { if (i > 0) { [list[i - 1], list[i]] = [list[i], list[i - 1]]; scheduleSave(); renderHistory(); } } }, 'Move up');
    const del = el('button', { class: 'small', type: 'button', onclick: () => { list.splice(i, 1); scheduleSave(); renderHistory(); } }, 'Remove');
    box.append(grid, el('div', { class: 'buttons' }, up, del));
  });
}
function renderHistory() {
  renderList('experience-list', profile.experience, EXP_FIELDS, 'No jobs yet: upload your resume above, or add them here.');
  renderList('education-list', profile.educationHistory, EDU_FIELDS, 'No schools yet: upload your resume above, or add them here.');
}
$('add-experience').addEventListener('click', () => {
  profile.experience.push({ title: '', company: '', location: '', start: '', end: '', current: false, description: '', details: '' });
  scheduleSave();
  renderHistory();
});
$('add-education').addEventListener('click', () => {
  profile.educationHistory.push({ school: '', degree: '', fieldOfStudy: '', start: '', end: '', gpa: '' });
  scheduleSave();
  renderHistory();
});

$('howDidYouHear').addEventListener('input', (e) => {
  profile.howDidYouHear = e.target.value;
  scheduleSave();
});
$('summary').addEventListener('input', (e) => {
  profile.summary = e.target.value;
  scheduleSave();
});

function renderAnswers() {
  const list = $('answers-list');
  list.replaceChildren();
  profile.answers.forEach((a, i) => {
    const q = el('input', { placeholder: 'Question (e.g. Why do you want to work here?)', value: a.question || '' });
    const ans = el('textarea', { rows: 2, placeholder: 'Answer' });
    ans.value = a.answer || '';
    q.addEventListener('input', () => {
      a.question = q.value;
      scheduleSave();
    });
    ans.addEventListener('input', () => {
      a.answer = ans.value;
      scheduleSave();
    });
    const del = el('button', { class: 'small', onclick: () => {
      profile.answers.splice(i, 1);
      renderAnswers();
      scheduleSave();
    } }, 'Remove');
    const row = el('div', { class: 'answer' }, q, ans, del);
    const reuse = el('input', { type: 'checkbox' });
    reuse.checked = !a.disabled;
    reuse.addEventListener('change', () => {
      a.disabled = !reuse.checked;
      scheduleSave();
    });
    const reuseLabel = el('label', { class: 'small' }, reuse, ' Reuse this answer');
    if (a.source === 'remembered') {
      const scope = el('select', { class: 'small' }, el('option', { value: 'any' }, 'Use for every company'), el('option', { value: 'company' }, `Only for ${a.company || a.host || 'this company'}`));
      scope.value = a.scope === 'company' ? 'company' : 'any';
      scope.addEventListener('change', () => {
        a.scope = scope.value;
        if (a.scope === 'company' && !a.company) a.company = a.host || '';
        scheduleSave();
      });
      const meta = el('div', { class: 'answer-meta muted small' }, `Remembered${a.company ? ' at ' + a.company : a.host ? ' at ' + a.host : ''}${a.updatedAt ? ' · ' + a.updatedAt.slice(0, 10) : ''}${a.uses > 1 ? ` · used ${a.uses}×` : ''} · `, scope);
      list.append(el('div', { class: 'answer-wrap' }, row, meta, reuseLabel));
    } else list.append(el('div', { class: 'answer-wrap' }, row, reuseLabel));
  });
}

$('add-answer').addEventListener('click', () => {
  profile.answers.push({ question: '', answer: '' });
  renderAnswers();
});

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$('export-profile').addEventListener('click', () => download('profile.json', JSON.stringify(profile, null, 2), 'application/json'));

$('import-file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    profile = JC.normalizeProfile(JSON.parse(await f.text()));
    await persistProfile();
    renderProfile();
    flash('Profile imported');
  } catch (err) {
    alert('Could not read that file: ' + err.message);
  }
  e.target.value = '';
});

// ------------------------------------------------------------------ files
function readFileB64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

function bindFile(kind, inputId, nameId, clearId) {
  $(inputId).addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    if (f.size > 10 * 1024 * 1024) return alert('Please use a file under 10 MB.');
    const data = { name: f.name, type: f.type || 'application/pdf', size: f.size, dataBase64: await readFileB64(f), updatedAt: new Date().toISOString() };
    if (kind === 'resume') {
      await profileWrites;
      document.dispatchEvent(new Event('jc:resume-cleared'));
      await chrome.storage.local.remove('resumeText');
    }
    await chrome.storage.local.set({ [kind]: data });
    $(nameId).textContent = `${f.name} (${Math.round(f.size / 1024)} KB)`;
    flash('File saved');
    if (kind === 'resume') {
      // resume-import.js reads it and shows the review panel.
      document.dispatchEvent(new CustomEvent('jc:resume-saved', { detail: { name: f.name, type: f.type, buffer: await f.arrayBuffer() } }));
    }
    e.target.value = '';
  });
  $(clearId).addEventListener('click', async () => {
    if (kind === 'resume') {
      await profileWrites;
      document.dispatchEvent(new Event('jc:resume-cleared'));
    }
    await chrome.storage.local.remove(kind === 'resume' ? ['resume', 'resumeText'] : kind);
    $(nameId).textContent = 'none';
  });
}
bindFile('resume', 'resume-file', 'resume-name', 'resume-clear');
bindFile('coverLetter', 'cover-file', 'cover-name', 'cover-clear');

function profileResume(currentProfile = profile) {
  const doc = JC.draft.resumeDoc(currentProfile);
  if (!doc.name && !doc.summary && !doc.experience.length && !doc.education.length && !doc.skills.length) throw new Error('Upload a resume or complete your profile first.');
  const name = `${(doc.name || 'Resume').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'Resume'}-Resume.pdf`;
  const bytes = JC.pdf.resume(doc);
  return { doc, name, bytes };
}
function profileResumeData(currentProfile) {
  const { doc, name, bytes } = profileResume(currentProfile);
  return { resume: { name, type: 'application/pdf', size: bytes.length, dataBase64: JC.pdf.toBase64(bytes), updatedAt: new Date().toISOString(), generatedFromProfile: true }, resumeText: JC.draft.resumeDocText(doc).slice(0, 40000) };
}
function persistProfile() {
  const snapshot = structuredClone(profile);
  const write = profileWrites.then(async () => {
    const { resume } = await chrome.storage.local.get('resume');
    let generated = {};
    if (resume?.generatedFromProfile) {
      try { generated = profileResumeData(snapshot); } catch (_) { /* Keep the last usable PDF if the profile is empty. */ }
    }
    await chrome.storage.local.set({ profile: snapshot, ...generated });
    if (generated.resume) $('resume-name').textContent = `${generated.resume.name} (${Math.round(generated.resume.size / 1024)} KB)`;
  });
  profileWrites = write.catch(() => {});
  return write;
}
$('download-profile-resume').addEventListener('click', async () => {
  try {
    await ready;
    const { name, bytes } = profileResume();
    download(name, bytes, 'application/pdf');
    flash('PDF downloaded');
  } catch (error) { flash(error.message); }
});
$('use-profile-resume').addEventListener('click', async () => {
  try {
    await ready;
    await profileWrites;
    const generated = profileResumeData(profile);
    document.dispatchEvent(new Event('jc:resume-cleared'));
    await chrome.storage.local.set({ profile, ...generated });
    $('resume-name').textContent = `${generated.resume.name} (${Math.round(generated.resume.size / 1024)} KB)`;
    flash('Profile PDF saved for autofill');
  } catch (error) { flash(error.message); }
});


// ------------------------------------------------------------ saved jobs
async function renderJobs() {
  const { savedJobs } = await chrome.storage.local.get('savedJobs');
  const jobs = savedJobs || [];
  const list = $('jobs-list');
  list.replaceChildren();
  if (!jobs.length) return list.append(el('p', { class: 'muted' }, 'No saved jobs. Use "Find jobs on this tab" in the popup to save some.'));
  for (const j of jobs.slice().reverse()) {
    list.append(el('div', { class: 'job' }, el('div', { class: 'meta' }, el('a', { class: 'title', href: j.url, target: '_blank', rel: 'noopener' }, j.title), el('span', { class: 'sub' }, [j.company, j.location, j.source, j.savedAt && j.savedAt.slice(0, 10)].filter(Boolean).join(' · ')))));
  }
}

function csv(rows) {
  const cols = ['title', 'company', 'location', 'salary', 'url', 'source', 'easyApply', 'postedAt', 'savedAt', 'status'];
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n');
}

$('export-jobs-json').addEventListener('click', async () => {
  const { savedJobs } = await chrome.storage.local.get('savedJobs');
  download('saved-jobs.json', JSON.stringify(savedJobs || [], null, 2), 'application/json');
});
$('export-jobs-csv').addEventListener('click', async () => {
  const { savedJobs } = await chrome.storage.local.get('savedJobs');
  download('saved-jobs.csv', csv(savedJobs || []), 'text/csv');
});
$('clear-jobs').addEventListener('click', async () => {
  if (!confirm('Remove all saved jobs?')) return;
  await chrome.storage.local.set({ savedJobs: [] });
  renderJobs();
});

// --------------------------------------------------------------- settings
function saveSettingsPatch(patch) {
  return chrome.runtime.sendMessage({ type: 'jc:settings-patch', patch }).then((result) => {
    if (!result || !result.ok) throw new Error((result && result.error) || 'Could not save settings.');
    return result;
  });
}
async function renderSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  const s = Object.assign({}, JC.DEFAULT_SETTINGS, settings || {});
  for (const k of ['bridgeEnabled', 'bridgeAutofill', 'showBadge', 'rememberAnswers', 'answerAppliedPrompt', 'autoContinue', 'autoFillOpened', 'companionMode', 'simplifyConfirmed', 'autoSimplify', 'profileWins', 'learnFromOtherAutofill', 'aiCheck', 'autoNext', 'openSidePanel', 'aiAnswer']) {
    $(k).checked = !!s[k];
    $(k).onchange = async () => {
      const patch = { [k]: $(k).checked };
      if ((k === 'simplifyConfirmed' || k === 'autoSimplify') && $(k).checked) { patch.companionMode = true; $('companionMode').checked = true; }
      if (k === 'autoSimplify' && $(k).checked) { patch.autoFillOpened = true; $('autoFillOpened').checked = true; }
      await saveSettingsPatch(patch);
      flash('Saved');
    };
  }
  // Real clicks need Chrome's optional "debugger" permission, requested when the box is ticked.
  $('realClicks').checked = !!s.realClicks;
  $('realClicks').onchange = async () => {
    const realClicks = $('realClicks').checked;
    await saveSettingsPatch({ realClicks });
    flash(realClicks ? 'Real clicks on' : 'Real clicks off');
  };
  renderLearned();
  $('trustedDomains').value = (s.trustedDomains || []).join('\n');
  $('trustedDomains').oninput = () => {
    clearTimeout(renderSettings.t);
    renderSettings.t = setTimeout(async () => {
      const trustedDomains = $('trustedDomains').value.split(/[\s,]+/).map((d) => d.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')).filter(Boolean);
      await saveSettingsPatch({ trustedDomains });
      flash('Saved');
    }, 400);
  };
  $('default-domains').textContent = JC.DEFAULT_TRUSTED_DOMAINS.join(', ');
}

// Used by resume-import.js to read the profile and save reviewed suggestions.
let readyResolve;
const ready = new Promise((r) => (readyResolve = r));
window.JCOptions = {
  getProfile: () => profile,
  async applyUpdates(updates, lists = {}) {
    await ready;
    for (const [path, value] of Object.entries(updates)) {
      const [sec, key] = path.split('.');
      if (key === undefined) profile[sec] = value;
      else {
        profile[sec] = profile[sec] || {};
        profile[sec][key] = value;
      }
    }
    for (const k of ['experience', 'educationHistory']) if (Array.isArray(lists[k])) profile[k] = JC.mergeResumeHistory(profile[k], lists[k], k);
    await persistProfile();
    renderProfile();
    flash('Profile updated from resume');
  },
};

(async function init() {
  const data = await chrome.storage.local.get(['profile', 'resume', 'coverLetter']);
  profile = JC.normalizeProfile(data.profile);
  renderProfile();
  if (data.resume) $('resume-name').textContent = `${data.resume.name} (${Math.round((data.resume.size || 0) / 1024)} KB)`;
  if (data.coverLetter) $('cover-name').textContent = `${data.coverLetter.name} (${Math.round((data.coverLetter.size || 0) / 1024)} KB)`;
  renderJobs();
  renderSettings();
  readyResolve();
})();

// Labels learned from other autofills ("Contact No." -> phone), removable one by one.
async function renderLearned() {
  const { learnedLabels } = await chrome.storage.local.get('learnedLabels');
  const box = $('learned-list');
  const entries = Object.entries(learnedLabels || {});
  box.replaceChildren(entries.length ? el('div', {}, 'Learned labels:') : el('div', {}, 'No labels learned yet.'));
  for (const [k, v] of entries) {
    const rm = el('button', { class: 'small', onclick: async () => {
      const cur = (await chrome.storage.local.get('learnedLabels')).learnedLabels || {};
      delete cur[k];
      await chrome.storage.local.set({ learnedLabels: cur });
      renderLearned();
    } }, 'Remove');
    box.append(el('div', { class: 'learned-row' }, `"${v.display || k}" → ${v.key}${v.host ? ` (seen on ${v.host})` : ''} `, rm));
  }
}

// ------------------------------------------------------------ AI model
async function renderModel() {
  const { settings } = await chrome.storage.local.get('settings');
  const llm = JC.llm.normalizeConfig(Object.assign({ provider: 'nano' }, (settings && settings.llm) || {}));
  $('llm-provider').replaceChildren(...JC.llm.PROVIDERS.map((p) => el('option', { value: p.id }, p.name)));
  $('llm-provider').value = llm.provider;
  $('llm-baseUrl').value = llm.baseUrl || '';
  $('llm-model').value = llm.model || '';
  $('llm-apiKey').value = llm.apiKey || '';
  const gemma = llm.provider === 'gemma' ? llm : (settings && settings.gemmaRetry);
  if (gemma) {
    $('gemma-model').value = JC.llm.GEMMA_MODELS.includes(gemma.model) ? gemma.model : '';
    $('gemma-apiKey').value = gemma.apiKey || '';
  }
  const limits = JC.gemmaUsage.limitsOf(gemma && gemma.limits);
  for (const [key, value] of Object.entries(limits)) $(`gemma-${key}`).value = value;
  const zai = llm.provider === 'zai' ? llm : (settings && settings.zaiRetry);
  if (zai) {
    $('zai-model').value = JC.llm.ZAI_MODELS.includes(zai.model) ? zai.model : JC.llm.ZAI_MODELS[0];
    $('zai-apiKey').value = zai.apiKey || '';
    $('zai-auto-fallback').checked = zai.autoFallback === true;
  }
  renderModelFields(llm.provider);
  renderZaiUsage();
}
function renderModelFields(provider) {
  const native = provider === 'ollama';
  $('llm-preset').replaceChildren(el('option', { value: '' }, 'Choose one, or fill in below'));
  for (const [id, p] of Object.entries(JC.llm.PRESETS)) {
    if ((p.provider || 'openai') === provider) $('llm-preset').append(el('option', { value: id }, p.label));
  }
  $('llm-openai').hidden = !native && provider !== 'openai';
  $('llm-address-label').hidden = native;
  $('llm-key-label').hidden = native;
  $('llm-ollama-note').hidden = !native;
  $('llm-claude-note').hidden = provider !== 'claude';
  $('llm-gemma').hidden = provider !== 'gemma';
  if (provider === 'gemma') renderGemmaUsage();
  if (provider === 'zai') $('llm-zai').open = true;
}
function gemmaLimits() {
  return JC.gemmaUsage.limitsOf(Object.fromEntries(Object.keys(JC.gemmaUsage.LIMITS).map((key) => [key, $(`gemma-${key}`).value])));
}

async function renderGemmaUsage() {
  if ($('llm-provider').value !== 'gemma') return;
  const stored = await chrome.storage.local.get(JC.gemmaUsage.STORAGE_KEY);
  const caps = gemmaLimits();
  const usage = stored[JC.gemmaUsage.STORAGE_KEY];
  $('gemma-usage').replaceChildren(...JC.llm.GEMMA_MODELS.map((model) => {
    const state = JC.gemmaUsage.snapshot(usage, model, caps);
    const progress = el('progress', { max: Math.max(1, caps.rpd), value: Math.min(state.requests, Math.max(1, caps.rpd)), 'aria-label': `${model} daily requests` });
    return el('div', { class: 'gemma-usage-row' },
      el('strong', {}, model),
      el('p', { class: 'small' }, `${state.requests.toLocaleString()} / ${caps.rpd.toLocaleString()} requests today`),
      progress,
      el('p', { class: 'muted small' }, `Last minute: ${state.rpm} / ${caps.rpm} requests · ${state.tpm.toLocaleString()} / ${caps.tpm.toLocaleString()} input tokens`),
      el('p', { class: 'muted small' }, `Today: ${state.inputTokens.toLocaleString()} input tokens${state.estimated ? ` (${state.estimated} request estimates included)` : ''} · ${state.outputTokens.toLocaleString()} reported output tokens`),
      state.blocked ? el('p', { class: 'warn-text small' }, state.blocked) : null);
  }));
}

function zaiSettings() {
  return { provider: 'zai', model: $('zai-model').value, apiKey: $('zai-apiKey').value.trim(), autoFallback: $('zai-auto-fallback').checked };
}

async function renderZaiUsage() {
  const stored = await chrome.storage.local.get(JC.zaiUsage.STORAGE_KEY);
  const usage = stored[JC.zaiUsage.STORAGE_KEY];
  $('zai-usage').replaceChildren(...JC.llm.ZAI_MODELS.map((model) => {
    const state = JC.zaiUsage.snapshot(usage, model);
    return el('div', { class: 'gemma-usage-row' },
      el('strong', {}, model),
      el('p', { class: 'small' }, `${state.requests.toLocaleString()} requests today (UTC) · ${state.failed} HTTP/network failures`),
      el('p', { class: 'muted small' }, `${state.inputTokens.toLocaleString()} reported input tokens · ${state.outputTokens.toLocaleString()} reported output tokens${state.reported < state.requests ? ` · ${state.requests - state.reported} without token counts` : ''}`),
      state.blocked ? el('p', { class: 'warn-text small' }, state.blocked) : state.lastError ? el('p', { class: 'muted small' }, `Last failure: ${state.lastError}`) : null);
  }));
}

let modelWrites = Promise.resolve();
function saveModel() {
  const provider = $('llm-provider').value;
  let llm = { provider };
  if (provider === 'openai') llm = { provider, baseUrl: $('llm-baseUrl').value.trim(), model: $('llm-model').value.trim(), apiKey: $('llm-apiKey').value.trim() };
  if (provider === 'ollama') llm.model = $('llm-model').value.trim();
  if (provider === 'gemma') llm = { provider, model: $('gemma-model').value, apiKey: $('gemma-apiKey').value.trim(), limits: gemmaLimits() };
  if (provider === 'zai') llm = zaiSettings();
  const write = modelWrites.then(async () => {
    await saveSettingsPatch(provider === 'zai' ? { llm, zaiRetry: llm } : { llm });
    flash('Saved');
  });
  modelWrites = write.catch(() => {});
  return write;
}
$('llm-provider').addEventListener('change', () => {
  const provider = $('llm-provider').value;
  $('llm-baseUrl').value = '';
  $('llm-apiKey').value = '';
  $('llm-model').value = provider === 'ollama' ? JC.llm.PRESETS['ollama-qwen3'].model : '';
  renderModelFields(provider);
  saveModel();
});
for (const id of ['llm-baseUrl', 'llm-model', 'llm-apiKey']) $(id).addEventListener('change', saveModel);
for (const id of ['gemma-model', 'gemma-apiKey', 'gemma-rpd', 'gemma-rpm', 'gemma-tpm']) $(id).addEventListener('change', () => {
  const limits = gemmaLimits();
  for (const [key, value] of Object.entries(limits)) $(`gemma-${key}`).value = value;
  saveModel();
  renderGemmaUsage();
});
function saveZai() {
  const config = zaiSettings();
  const selected = $('llm-provider').value === 'zai';
  const write = modelWrites.then(async () => {
    await saveSettingsPatch(selected ? { llm: config, zaiRetry: config } : { zaiRetry: config });
    flash('Saved');
  });
  modelWrites = write.catch(() => {});
  return write;
}
for (const id of ['zai-model', 'zai-apiKey', 'zai-auto-fallback']) $(id).addEventListener('change', saveZai);
$('zai-test').addEventListener('click', async () => {
  $('zai-test').disabled = true;
  $('zai-test-status').textContent = 'Asking Z.ai…';
  try {
    await saveZai();
    const r = await chrome.runtime.sendMessage({ type: 'jc:llm-test', choice: 'zai:' + $('zai-model').value });
    $('zai-test-status').textContent = r && r.ok ? `Works (${r.ms} ms): "${String(r.reply).slice(0, 80)}"` : `Didn't work: ${(r && r.error) || 'no reply'}`;
  } catch (error) {
    $('zai-test-status').textContent = error.message || String(error);
  } finally {
    $('zai-test').disabled = false;
    renderZaiUsage();
  }
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[JC.gemmaUsage.STORAGE_KEY]) renderGemmaUsage();
  if (area === 'local' && changes[JC.zaiUsage.STORAGE_KEY]) renderZaiUsage();
});
setInterval(() => { renderGemmaUsage(); if ($('llm-zai').open) renderZaiUsage(); }, 5000);
$('llm-preset').addEventListener('change', () => {
  const p = JC.llm.PRESETS[$('llm-preset').value];
  if (!p) return;
  if ($('llm-baseUrl').value !== (p.baseUrl || '')) $('llm-apiKey').value = '';
  $('llm-baseUrl').value = p.baseUrl || '';
  $('llm-model').value = p.model;
  saveModel();
});
$('llm-test').addEventListener('click', async () => {
  $('llm-status').textContent = 'Asking the model…';
  $('llm-test').disabled = true;
  try {
    await saveModel();
    const r = await chrome.runtime.sendMessage({ type: 'jc:llm-test' });
    $('llm-status').textContent = r && r.ok ? `Works (${r.ms} ms): "${String(r.reply).slice(0, 80)}"` : `Didn't work: ${(r && r.error) || 'no reply'}`;
  } catch (error) {
    $('llm-status').textContent = error.message || String(error);
  } finally {
    $('llm-test').disabled = false;
    renderGemmaUsage();
  }
});
$('build-resume').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('draft/draft.html?general=1') }));
renderModel();
