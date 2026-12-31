/* Job Copilot draft page: review and edit a tailored resume + cover letter, then approve it. */
const $ = (id) => document.getElementById(id);
const JC = globalThis.JC;
const params = new URLSearchParams(location.search);
const tabId = Number(params.get('tab')) || null;
const general = params.has('general') || !tabId;
let draft = null;
let saveTimer = null;
let draftKey = '';
let generating = false;
let application = false;
let previewKind = null;
let previewTimer = null;
let previewRevision = 0;
let previewLoading = null;

function el(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'value') n.value = v;
    else if (v !== undefined && v !== null) n.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined) n.append(c.nodeType ? c : document.createTextNode(String(c)));
  return n;
}
const status = (t, err) => {
  $('status').textContent = t || '';
  $('status').className = 'status' + (err ? ' err' : '');
};
const send = (msg) => chrome.runtime.sendMessage(msg);

function modelName(cfg) {
  if (!cfg || cfg.provider === 'nano') return "Chrome's on-device AI (Gemini Nano). A bigger model writes better drafts: see AI model in options.";
  if (cfg.provider === 'claude') return `Claude (${cfg.model || 'claude-haiku-5-5'})`;
  if (cfg.provider === 'rules') return 'Local profile and document templates';
  if (cfg.provider === 'gemma') return `${cfg.model} (free hosted Gemma, quota tracked)`;
  if (cfg.provider === 'zai') return `${cfg.model} (free hosted Z.ai, usage tracked)`;
  if (cfg.provider === 'ollama') return `${cfg.model || 'Ollama'} (local)`;
  return `${cfg.model || 'model'} at ${cfg.baseUrl || '?'}`;
}

function render() {
  $('draft').hidden = !draft;
  $('btn-clear').hidden = !draft || general;
  if (!draft) {
    clearPreview();
    return;
  }
  const documents = JC.draft.documentsForDraft(draft);
  for (const id of ['summary-card', 'experience-card', 'skills-card', 'btn-resume', 'btn-resume-tex', 'preview-resume']) $(id).hidden = !documents.resume;
  for (const id of ['letter-card', 'btn-letter', 'btn-letter-tex', 'preview-letter']) $(id).hidden = !documents.coverLetter;
  $('btn-main').hidden = !general || !documents.resume;
  $('summary').value = draft.summary || '';
  $('skills').value = (draft.skills || []).join(', ');
  $('letter').value = draft.coverLetter || '';
  $('warn-box').hidden = !(draft.warnings && draft.warnings.length);
  $('warnings').replaceChildren(...(draft.warnings || []).map((w) => el('li', {}, w)));
  $('experience').replaceChildren(
    ...(draft.experience || []).map((e, k) => {
      const ta = el('textarea', { rows: Math.max(3, e.bullets.length + 1) });
      ta.value = e.bullets.join('\n');
      ta.addEventListener('input', () => {
        draft.experience[k].bullets = ta.value.split('\n').map((s) => s.trim()).filter(Boolean);
        changed();
      });
      const when = [e.start, e.current ? 'present' : e.end].filter(Boolean).join(' – ');
      return el('div', { class: 'job' }, el('div', { class: 'job-head' }, `${e.title || '?'} — ${e.company || '?'}`, el('span', { class: 'muted' }, when ? `  ${when}` : '')), ta);
    })
  );
  $('approved').textContent = draft.status === 'approved' ? `Approved ${new Date(draft.approvedAt).toLocaleString()}: autofill uses the selected documents.` : '';
  $('btn-approve').textContent = draft.status === 'approved' ? 'Approved ✓ (approve again after edits)' : application ? 'Approve & autofill application' : 'Approve & use documents';
  if (previewKind && !documents[previewKind]) clearPreview();
  else if (previewKind) schedulePreview();
  else if (documents.resume) { previewKind = 'resume'; schedulePreview(); }
}

function selection() {
  return { resume: $('make-resume').checked, coverLetter: $('make-letter').checked };
}
function updateSelection() {
  const documents = selection();
  $('btn-generate').disabled = $('btn-template').disabled = generating || (!documents.resume && !documents.coverLetter);
}
for (const id of ['make-resume', 'make-letter']) $(id).addEventListener('change', updateSelection);

function changed() {
  if (draft.status === 'approved') {
    draft.status = 'draft'; // edits need a new approval (the PDFs are made then)
    $('approved').textContent = 'Edited: approve again to use these changes.';
    $('btn-approve').textContent = application ? 'Approve & autofill application' : 'Approve & use documents';
  }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => send({ type: 'jc:draft-save', draft }), 400);
  if (previewKind) schedulePreview();
}
$('summary').addEventListener('input', () => {
  draft.summary = $('summary').value;
  changed();
});
$('skills').addEventListener('input', () => {
  draft.skills = $('skills').value.split(',').map((s) => s.trim()).filter(Boolean);
  changed();
});
$('letter').addEventListener('input', () => {
  draft.coverLetter = $('letter').value;
  changed();
});

async function generate(templateOnly = false) {
  const documents = selection();
  generating = true;
  clearTimeout(saveTimer);
  $('make-resume').disabled = $('make-letter').disabled = true;
  $('draft').hidden = true;
  $('btn-clear').disabled = true;
  updateSelection();
  status(templateOnly ? 'Preparing documents from your profile…' : 'Writing the selected documents… local models can take a few minutes.');
  try {
    const r = await send({ type: 'jc:draft-create', tabId, general, documents, templateOnly });
    if (!r || !r.ok) return status((r && r.error) || 'Something went wrong.', true);
    draft = r.draft;
    status(`${draft.model === 'rules' ? 'Local template prepared' : 'Draft written'} in ${Math.round((draft.ms || 0) / 1000)} s. Review and approve it.`);
  } catch (e) {
    status(e.message || String(e), true);
  } finally {
    generating = false;
    $('make-resume').disabled = $('make-letter').disabled = false;
    $('btn-clear').disabled = false;
    updateSelection();
    render();
  }
}
$('btn-generate').addEventListener('click', () => generate());
$('btn-template').addEventListener('click', () => generate(true));

$('btn-clear').addEventListener('click', async () => {
  clearTimeout(saveTimer);
  const r = await send({ type: 'jc:draft-delete', key: draftKey });
  if (!r || !r.ok) return status((r && r.error) || 'Could not clear the draft.', true);
  draft = null;
  render();
  status('Draft cleared. Autofill will use your existing documents on empty upload fields.');
});

$('btn-approve').addEventListener('click', async () => {
  clearTimeout(saveTimer);
  $('btn-approve').disabled = true;
  try {
    const r = await send({ type: 'jc:draft-approve', draft, tabId, fill: application });
    if (!r || !r.ok) return status((r && r.error) || 'Could not approve.', true);
    draft = r.draft;
    render();
    status(r.fill && r.fill.ok ? 'Approved and autofilled. Review the application before submitting.' : general ? 'Approved. Download the selected documents.' : 'Approved. Open the application and click Autofill to use the selected documents.');
  } catch (e) {
    status(e.message || String(e), true);
  } finally {
    $('btn-approve').disabled = false;
  }
});

/** Render from the current draft, or use the exact stored approved PDF that autofill attaches. */
async function documentPayload(kind) {
  const current = draft;
  if (!current || !JC.draft.documentsForDraft(current)[kind]) throw new Error('Prepare this document first.');
  const { profile } = await chrome.storage.local.get('profile');
  const doc = JC.draft.resumeDoc(profile, current);
  const spec = { name: doc.name, contact: doc.contact.slice(0, 3), body: current.coverLetter };
  const file = current.status === 'approved' && current.files && current.files[kind];
  const source = current.status === 'approved' && current.sources && current.sources[kind];
  const suffix = kind === 'resume' ? 'Resume' : 'Cover-Letter';
  const name = (file && file.name) || `${(doc.name || 'resume').replace(/\s+/g, '-')}-${suffix}.pdf`;
  const bytes = file && file.dataBase64 ? Uint8Array.from(atob(file.dataBase64), (ch) => ch.charCodeAt(0)) : kind === 'resume' ? JC.pdf.resume(doc) : JC.pdf.letter(spec);
  const latex = source || (kind === 'resume' ? JC.latex.resume(doc) : JC.latex.letter(spec));
  return { name, bytes, latex, doc, profile, job: current.job };
}

async function download(kind, format = 'pdf') {
  try {
    const payload = await documentPayload(kind);
    const isTex = format === 'tex';
    const url = URL.createObjectURL(new Blob([isTex ? payload.latex : payload.bytes], { type: isTex ? 'application/x-tex;charset=utf-8' : 'application/pdf' }));
    const a = el('a', { href: url, download: isTex ? payload.name.replace(/\.pdf$/i, '.tex') : payload.name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  } catch (e) {
    status(e.message || String(e), true);
  }
}
$('btn-resume').addEventListener('click', () => download('resume'));
$('btn-letter').addEventListener('click', () => download('coverLetter'));
$('btn-resume-tex').addEventListener('click', () => download('resume', 'tex'));
$('btn-letter-tex').addEventListener('click', () => download('coverLetter', 'tex'));

// PDF.js is already bundled for resume importing. Load it only when a preview is requested.
function clearPreview() {
  previewKind = null;
  previewRevision++;
  clearTimeout(previewTimer);
  if (previewLoading) previewLoading.destroy().catch(() => {});
  previewLoading = null;
  $('preview-pages').hidden = true;
  $('preview-pages').replaceChildren();
  $('preview-status').textContent = '';
  $('preview-refresh').hidden = true;
  $('ats-check').hidden = true;
  $('ats-text').textContent = '';
  for (const id of ['preview-resume', 'preview-letter']) $(id).setAttribute('aria-pressed', 'false');
}

function schedulePreview() {
  clearTimeout(previewTimer);
  previewRevision++;
  $('preview-status').textContent = 'Updating preview…';
  $('ats-check').hidden = true;
  previewTimer = setTimeout(() => preview(previewKind), 400);
}

async function preview(kind) {
  if (!kind || !draft) return;
  clearTimeout(previewTimer);
  const revision = ++previewRevision;
  previewKind = kind;
  $('preview-resume').setAttribute('aria-pressed', String(kind === 'resume'));
  $('preview-letter').setAttribute('aria-pressed', String(kind === 'coverLetter'));
  $('preview-refresh').hidden = false;
  $('preview-status').textContent = 'Rendering PDF locally…';
  $('ats-check').hidden = true;
  let loading;
  try {
    if (previewLoading) await previewLoading.destroy().catch(() => {});
    const [pdfjs, payload] = await Promise.all([import('../vendor/pdfjs/pdf.min.mjs'), documentPayload(kind)]);
    if (revision !== previewRevision) return;
    pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('vendor/pdfjs/pdf.worker.min.mjs');
    loading = pdfjs.getDocument({ data: payload.bytes, isEvalSupported: false, useSystemFonts: true, useWasm: false });
    previewLoading = loading;
    const pdf = await loading.promise;
    const pages = document.createDocumentFragment();
    const extractedPages = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      if (revision !== previewRevision) return;
      const page = await pdf.getPage(n);
      if (kind === 'resume') {
        const content = await page.getTextContent();
        extractedPages.push({ bounds: page.view, items: content.items.filter((item) => typeof item.str === 'string') });
      }
      const viewport = page.getViewport({ scale: 1.2 });
      const canvas = el('canvas', { 'aria-label': `Page ${n} of ${pdf.numPages}` });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      pages.append(canvas);
      page.cleanup();
    }
    if (revision !== previewRevision) return;
    $('preview-pages').replaceChildren(pages);
    $('preview-pages').hidden = false;
    if (kind === 'resume') renderAts(JC.ats.check({ ...payload, pages: extractedPages }));
    $('preview-status').textContent = `${kind === 'resume' ? 'Resume' : 'Cover letter'} · ${pdf.numPages} page${pdf.numPages === 1 ? '' : 's'}`;
  } catch (e) {
    if (revision === previewRevision) {
      $('preview-pages').hidden = true;
      $('preview-status').textContent = `Could not preview this document: ${e.message || e}`;
    }
  } finally {
    if (loading) {
      if (previewLoading === loading) previewLoading = null;
      await loading.destroy().catch(() => {});
    }
  }
}
function renderAts(result) {
  const missing = result.missing.length;
  const overflow = result.overflow.length;
  $('ats-summary').textContent = `${result.expected - missing} of ${result.expected} resume items recovered from the PDF. ${overflow ? `${overflow} text run(s) outside the intended margins.` : 'Text fits within the page margins.'}`;
  const findings = [];
  if (missing) findings.push(`Check missing or altered text: ${result.missing.slice(0, 5).join(' | ')}${missing > 5 ? ` (and ${missing - 5} more)` : ''}`);
  if (overflow) findings.push(`Check page ${result.overflow[0].page}: ${result.overflow[0].text}`);
  if (result.relevant.length) {
    findings.push(`${result.covered.length} of ${result.relevant.length} job-relevant skills from your profile appear in the PDF.`);
    const absent = result.relevant.filter((skill) => !result.covered.includes(skill));
    if (absent.length) findings.push(`Consider adding these existing skills if appropriate: ${absent.join(', ')}`);
  } else findings.push('No matching profile skills identified in the available job description.');
  findings.push('Local text and layout check. Employer ATS ranking varies.');
  $('ats-findings').replaceChildren(...findings.map((finding) => el('li', {}, finding)));
  $('ats-text').textContent = result.text;
  $('ats-check').hidden = false;
}
$('preview-resume').addEventListener('click', () => preview('resume'));
$('preview-letter').addEventListener('click', () => preview('coverLetter'));
$('preview-refresh').addEventListener('click', () => preview(previewKind));
$('btn-main').addEventListener('click', async () => {
  if (draft.status !== 'approved') return status('Approve it first.', true);
  const { profile } = await chrome.storage.local.get('profile');
  const doc = JC.draft.resumeDoc(profile, draft);
  await chrome.storage.local.set({ resume: Object.assign({}, draft.files.resume, { name: draft.files.resume.name.replace(/-Resume-?.*\.pdf$/, '-Resume.pdf') }), resumeText: JC.draft.resumeDocText(doc).slice(0, 40000) });
  status('Saved as your main resume: it is attached to applications that have no tailored draft.');
});

(async function init() {
  const r = await send({ type: 'jc:draft-for-tab', tabId, general });
  draftKey = r && r.key;
  application = !!(r && r.application && !general);
  $('model').textContent = 'Model: ' + modelName(r && r.model);
  $('btn-template').hidden = !!(r && r.model && r.model.provider === 'rules');
  $('btn-main').hidden = !general;
  if (general) {
    $('title').textContent = 'Application documents from your profile';
    $('subtitle').textContent = 'Prepare a general resume or cover letter from your saved experience.';
  } else if (r && r.job) {
    $('subtitle').textContent = [r.job.title, r.job.company].filter(Boolean).join(' at ') || 'This job';
  }
  draft = r && r.draft;
  const documents = draft ? JC.draft.documentsForDraft(draft) : { resume: true, coverLetter: !!(r && r.coverLetterRequired) };
  $('make-resume').checked = documents.resume;
  $('make-letter').checked = documents.coverLetter;
  $('letter-required').hidden = !(r && r.coverLetterRequired);
  updateSelection();
  render();
})();
