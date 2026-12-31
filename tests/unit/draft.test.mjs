import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadJC } from './load.mjs';

const JC = loadJC(['shared/config.js', 'shared/profile-schema.js', 'shared/field-rules.js', 'shared/ask-prompt.js', 'shared/draft.js', 'shared/pdf-writer.js', 'shared/latex-writer.js', 'shared/ats-check.js']);
const profile = JC.normalizeProfile({
  personal: { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' },
  work: { skills: 'Python, SQL, PyTorch' },
  experience: [
    { title: 'Senior Data Scientist', company: 'Acme Robotics', start: '2022-03', current: true, description: '• Built forecasting models that cut stockouts 18%.', details: 'Owned the demand-forecasting platform in PyTorch, serving 40 warehouses.' },
    { title: 'Data Analyst', company: 'Beta Corp', start: '2019-07', end: '2022-02', description: '• Built Tableau dashboards.' },
  ],
});

test('tailor prompt carries the job, every job with its details, and the rules', () => {
  const { prompt, schema } = JC.draft.buildTailorPrompt({ profile, job: { title: 'ML Engineer', company: 'Acme', description: 'Requirements: PyTorch.' } });
  assert.match(prompt, /JOB 0: Senior Data Scientist at Acme Robotics/);
  assert.match(prompt, /40 warehouses/);
  assert.match(prompt, /Never invent/);
  assert.match(prompt, /Requirements: PyTorch/);
  assert.ok(schema.properties.experience && schema.properties.coverLetter);
});

test('draft keeps only supported facts; approved drafts fill the profile', () => {
  const reply = JSON.stringify({
    summary: 'Data scientist.',
    experience: [{ job: 0, bullets: ['Built PyTorch forecasting for 40 warehouses, cutting stockouts 18%', 'Grew revenue 300%'] }, { job: 7, bullets: ['made up job'] }],
    skills: ['PyTorch', 'Kubernetes'],
    coverLetter: 'Dear Acme Team,\n\nHello.\n\nAda Lovelace',
    notes: [],
  });
  const d = JC.draft.fromModel(reply, profile, { key: 'k', title: 'ML Engineer', company: 'Acme' }, '');
  assert.equal(JSON.stringify(d.experience[0].bullets), JSON.stringify(['Built PyTorch forecasting for 40 warehouses, cutting stockouts 18%', 'Built forecasting models that cut stockouts 18%.']));
  assert.equal(d.experience[1].bullets[0], 'Built Tableau dashboards.'); // not tailored: your own bullet
  assert.equal(d.experience[0].company, 'Acme Robotics');
  assert.equal(JSON.stringify(d.skills), JSON.stringify(['PyTorch', 'Python', 'SQL']));
  assert.ok(d.warnings.some((w) => /numbers/.test(w)));
  assert.equal(JC.draft.applyToProfile(profile, d).experience[0].description, profile.experience[0].description); // not approved yet
  const p2 = JC.draft.applyToProfile(profile, Object.assign({}, d, { status: 'approved' }));
  assert.match(p2.experience[0].description, /40 warehouses/);
  assert.equal(p2.coverLetterText.split('\n')[0], 'Dear Acme Team,');
});

test('PDF writer makes a valid PDF with the text in it', () => {
  const d = JC.draft.fromModel(JSON.stringify({ summary: 'S', experience: [], skills: [], notes: [] }), profile, null, '', { resume: true });
  const bytes = JC.pdf.resume(JC.draft.resumeDoc(profile, d));
  const s = String.fromCharCode(...bytes.slice(0, 2000));
  assert.ok(s.startsWith('%PDF-1.4'));
  assert.match(s, /\(Ada Lovelace\) Tj/);
  assert.match(String.fromCharCode(...bytes.slice(-200)), /%%EOF/);
});

test('document selection changes the prompt, schema, parsed draft and approved profile independently', () => {
  const resume = { resume: true, coverLetter: false };
  const letter = { resume: false, coverLetter: true };
  const r = JC.draft.buildTailorPrompt({ profile, documents: resume });
  assert.ok(r.schema.properties.summary);
  assert.equal(r.schema.properties.coverLetter, undefined);
  const l = JC.draft.buildTailorPrompt({ profile, documents: letter });
  assert.equal(l.schema.properties.experience, undefined);
  assert.ok(l.schema.properties.coverLetter);
  const rd = JC.draft.fromModel({ summary: 'New summary', experience: [], skills: ['Python'], coverLetter: 'Ignore me' }, profile, null, '', resume);
  assert.equal(rd.coverLetter, '');
  const ld = JC.draft.fromModel({ coverLetter: 'Dear team, hello.', summary: 'Ignore me', skills: ['SQL'], experience: [{ job: 0, bullets: ['Ignore me'] }] }, profile, null, '', letter);
  const applied = JC.draft.applyToProfile(profile, { ...ld, status: 'approved' });
  assert.equal(applied.coverLetterText, 'Dear team, hello.');
  assert.equal(applied.summary, profile.summary);
  assert.equal(applied.work.skills, profile.work.skills);
  assert.equal(applied.experience[0].description, profile.experience[0].description);
  assert.throws(() => JC.draft.buildTailorPrompt({ profile, documents: {} }), /Select/);
  assert.throws(() => JC.draft.fromModel({ coverLetter: '' }, profile, null, '', letter), /cover letter/);
});

test('local document templates use only profile experience and prioritize relevant skills', () => {
  const d = JC.draft.fromProfile(profile, { title: 'ML Engineer', company: 'New Company', description: 'PyTorch machine learning' }, '', { resume: true, coverLetter: true });
  assert.equal(d.skills[0], 'PyTorch');
  assert.equal(d.experience[0].bullets[0], 'Built forecasting models that cut stockouts 18%.');
  assert.match(d.coverLetter, /ML Engineer/);
  assert.match(d.coverLetter, /New Company/);
  assert.match(d.coverLetter, /Ada Lovelace/);
  assert.match(d.coverLetter, /18%/);
  assert.equal(d.status, 'draft');
  const letter = JC.draft.fromProfile(profile, null, '', { coverLetter: true });
  assert.equal(letter.documents.resume, false);
  assert.ok(letter.coverLetter);
});

test('unsupported numeric claims in generated summaries and letters are excluded', () => {
  const d = JC.draft.fromModel({ summary: 'Managed 999 warehouses', experience: [], skills: [] }, profile, null, '', { resume: true });
  assert.equal(d.summary, profile.summary);
  assert.ok(d.warnings.some((w) => /summary/.test(w)));
  assert.throws(() => JC.draft.fromModel({ coverLetter: 'Managed 999 warehouses' }, profile, null, '', { coverLetter: true }), /numbers missing/);
  assert.equal(JC.draft.documentsForDraft({ coverLetter: '' }).coverLetter, false);
});


test('editable LaTeX source contains the approved document text and safely escapes special characters', () => {
  const d = JC.draft.fromProfile(profile, { title: 'ML Engineer', company: 'Acme' }, '', { resume: true, coverLetter: true });
  d.summary = 'R&D, 18% growth, $5, skill_name, #1, {literal}, \\input{private}';
  d.coverLetter = 'Dear Acme Team,\n\nI work on R&D and cut stockouts 18%.\n\nAda Lovelace';
  const doc = JC.draft.resumeDoc(profile, d);
  const resume = JC.latex.resume(doc);
  const letter = JC.latex.letter({ name: doc.name, contact: doc.contact, date: 'December 30, 2026', body: d.coverLetter });
  assert.ok(resume.includes('\\documentclass[10pt,letterpaper]{article}'));
  assert.ok(resume.includes('R\\&D, 18\\% growth, \\$5, skill\\_name, \\#1, \\{literal\\}, \\textbackslash{}input\\{private\\}'));
  assert.ok(resume.includes('Senior Data Scientist'));
  assert.ok(resume.includes('\\item Built forecasting models that cut stockouts 18\\%.'));
  assert.ok(resume.includes('\\end{document}'));
  assert.ok(!resume.includes('\\input{private}'));
  assert.ok(letter.includes('December 30, 2026'));
  assert.ok(letter.includes('Dear Acme Team,\n\nI work on R\\&D and cut stockouts 18\\%.'));
  assert.ok(letter.includes('Ada Lovelace'));
  assert.ok(!letter.includes('Senior Data Scientist'));
});


test('the browser PDF writer preserves explicit line breaks within cover-letter paragraphs', () => {
  const bytes = JC.pdf.letter({ name: 'Ada', body: 'Dear Hiring Team,\n\nThank you.\nSincerely,\nAda' });
  const content = String.fromCharCode(...bytes);
  assert.ok(content.includes('(Thank you.) Tj'));
  assert.ok(content.includes('(Sincerely,) Tj'));
  assert.ok(content.includes('(Ada) Tj'));
});


test('resume reimport updates matching roles, adds new roles and preserves existing details', () => {
  const imported = [{ title: 'Senior Data Scientist', company: 'Acme Robotics', start: '2022-03', end: '2025-12', current: false, description: 'Updated forecasting project.' }, { title: 'ML Engineer', company: 'New Co', start: '2026-01', current: true, description: 'Built an inference service.' }];
  const merged = JC.mergeResumeHistory(profile.experience, imported, 'experience');
  assert.equal(merged.length, 3);
  assert.equal(merged[0].company, 'New Co');
  assert.equal(merged[1].description, 'Updated forecasting project.');
  assert.match(merged[1].details, /40 warehouses/);
  assert.equal(merged[1].current, false);
  assert.equal(JC.mergeResumeHistory(merged, imported, 'experience').length, 3);
  const doc = JC.draft.resumeDoc({ ...profile, experience: merged });
  assert.match(JC.draft.resumeDocText(doc), /Built an inference service/);
  assert.equal(Buffer.from(JC.pdf.resume(doc)).subarray(0, 8).toString(), '%PDF-1.4');
});


test('tailoring preserves omitted achievements, skills and roles even when a model returns a short draft', () => {
  const bullets = Array.from({ length: 12 }, (_, i) => `Maintained service ${i + 1}.`);
  const skills = ['Python', ...Array.from({ length: 20 }, (_, i) => `Skill ${i + 1}`)];
  const longProfile = JC.normalizeProfile({ ...profile, work: { skills: skills.join(', ') }, experience: [
    { ...profile.experience[0], description: bullets.join('\n') },
    profile.experience[1],
  ] });
  const job = { title: 'Engineer', description: 'Python services' };
  const shortReply = { summary: 'Engineer', experience: [{ job: 0, bulletOrder: [11, 11, -1, 100], bullets: [bullets[11].toLowerCase()] }], skills: ['Python'], notes: [] };
  for (const d of [JC.draft.fromModel(shortReply, longProfile, job, '', { resume: true }), JC.draft.fromProfile(longProfile, job, '', { resume: true })]) {
    assert.equal(d.experience.length, 2);
    assert.equal(d.experience[0].bullets.length, bullets.length);
    for (const bullet of bullets) assert.ok(d.experience[0].bullets.includes(bullet));
    assert.equal(d.skills.length, skills.length);
    assert.equal(d.experience[1].bullets[0], 'Built Tableau dashboards.');
  }
  assert.equal(JC.draft.fromModel(shortReply, longProfile, job, '', { resume: true }).experience[0].bullets[0], bullets[11]);
});


test('PDF wraps unbroken strings and keeps section headings with the first bullet', () => {
  const url = 'https://example.com/' + 'W'.repeat(160);
  const lines = JC.pdf.wrap(url, 10.5, true, 504);
  assert.ok(lines.length > 1);
  assert.equal(lines.join(''), url);
  assert.ok(lines.every((line) => line.length <= 65));
  const blocks = Array.from({ length: 47 }, () => ({ t: 'line', text: 'Previous content' }));
  blocks.push({ t: 'line', text: 'EXPERIENCE', gap: 10, keepNext: true }, { t: 'rule', keepNext: true }, { t: 'entry', left: 'New role', right: '2024', keepNext: true }, { t: 'bullet', text: 'First achievement' });
  const pdf = Buffer.from(JC.pdf.build(blocks)).toString('latin1');
  const streams = [...pdf.matchAll(/stream\n([\s\S]*?)\nendstream/g)].map((match) => match[1]);
  assert.equal(streams.length, 2);
  assert.doesNotMatch(streams[0], /EXPERIENCE/);
  assert.match(streams[1], /EXPERIENCE[\s\S]*New role[\s\S]*First achievement/);
});

test('ATS check reports missing source text, margin overflow and job-relevant skill gaps', () => {
  const doc = { name: 'Ada Lovelace', contact: ['ada@example.com'], summary: '', experience: [{ heading: 'Engineer', meta: '2024', bullets: ['Built JavaScript tools.', 'Maintained database.'] }], education: [], skills: ['JavaScript'], languages: '' };
  const items = ['Ada Lovelace', 'EXPERIENCE', 'Engineer', '2024', 'Built JavaScript tools.', 'SKILLS', 'JavaScript'].map((str) => ({ str, transform: [1, 0, 0, 1, 54, 700], width: 100 }));
  items[4].width = 570;
  const result = JC.ats.check({ doc, pages: [{ bounds: [0, 0, 612, 792], items }], job: { description: 'Java and JavaScript' }, profile: { work: { skills: 'Java, JavaScript' } } });
  assert.deepEqual(Array.from(result.missing), ['ada@example.com', 'Maintained database.']);
  assert.equal(result.overflow.length, 1);
  assert.deepEqual(Array.from(result.relevant), ['Java', 'JavaScript']);
  assert.deepEqual(Array.from(result.covered), ['JavaScript']);
});
