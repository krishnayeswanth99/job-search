// Compare installed Ollama models using the same tasks as the extension and a fictional applicant.
// npm run test:models -- phi3.5 qwen3:1.7b
import { loadJC } from '../unit/load.mjs';

const JC = loadJC(['shared/config.js', 'shared/profile-schema.js', 'shared/field-rules.js', 'shared/ask-prompt.js', 'shared/nano-check.js', 'shared/draft.js', 'shared/ai-tasks.js', 'shared/llm.js']);
const profile = JC.normalizeProfile({
  personal: { firstName: 'Ada', lastName: 'Example', city: 'Boston' },
  authorization: { authorizedToWork: 'Yes', requiresSponsorship: 'No' },
  work: { currentTitle: 'Data Engineer', skills: 'Python, SQL' },
  experience: [{ title: 'Data Engineer', company: 'Example Analytics', start: '2022-01', current: true, description: 'Built Python and SQL pipelines for 12 reporting tables.', details: 'Maintained daily data validation.' }],
});
const job = { title: 'Data Engineer', company: 'Sample Systems', description: 'Build Python pipelines, validate SQL data, and maintain reporting tables. Kubernetes experience preferred.' };
const resumeText = 'Ada Example. Data Engineer at Example Analytics. Built Python and SQL pipelines for 12 reporting tables. Maintained daily data validation.';
const context = { profile, job, resumeText, small: true, batch: 3 };
const tasks = [
  {
    name: 'Field check', kind: 'check', args: { review: [
      { ref: 'middle', label: 'Middle Name', type: 'text', profileKey: 'fullName', weak: true },
      { ref: 'given', label: 'Given Name', type: 'text', profileKey: 'firstName' },
    ] },
    check: (r) => r.fixes.length === 1 && r.fixes[0].ref === 'middle' && r.fixes[0].to === 'none',
    sample: (r) => r.fixes,
  },
  {
    name: 'Answer check', kind: 'verify', args: { items: [
      { selector: '#work', label: 'Are you authorized to work?', options: ['Yes', 'No'], value: 'No' },
      { selector: '#code', label: 'Do you have Python experience?', options: ['Yes', 'No'], value: 'Yes' },
    ] },
    check: (r) => r.flags.length === 1 && r.flags[0].selector === '#work' && r.flags[0].verdict === 'wrong',
    sample: (r) => r.flags,
  },
  {
    name: 'Answer drafting', kind: 'answer', args: { questions: [
      { id: 'python', label: 'Have you used Python?', options: ['Yes', 'No'] },
      { id: 'kubernetes', label: 'Have you used Kubernetes?', options: ['Yes', 'No'] },
    ] },
    check: (r) => r.overrides.python === 'Yes' && !r.overrides.kubernetes && r.askMe.length === 1,
    sample: (r) => ({ answers: r.overrides, askMe: r.askMe, problems: r.problems }),
  },
  {
    name: 'Resume only', kind: 'tailor', args: { documents: { resume: true } },
    check: (r) => !!r.draft.summary && r.draft.experience[0].bullets.length > 0 && !r.draft.coverLetter,
    sample: (r) => ({ summary: r.draft.summary, bullets: r.draft.experience[0].bullets, skills: r.draft.skills, warnings: r.draft.warnings }),
  },
  {
    name: 'Cover letter only', kind: 'tailor', args: { documents: { coverLetter: true } },
    check: (r) => r.draft.coverLetter.length > 100 && /Sample Systems/i.test(r.draft.coverLetter),
    sample: (r) => r.draft.coverLetter,
  },
];

const models = process.argv.slice(2);
if (!models.length) models.push('qwen3:4b-instruct');
for (const model of models) {
  console.log(`\n${model}`);
  const complete = JC.llm.completer({ provider: 'ollama', model }, fetch);
  let passed = 0;
  for (const { name, kind, args, check, sample } of tasks) {
    const start = Date.now();
    try {
      const result = await JC.aiTasks[kind]({ ...context, ...args }, complete);
      const ok = result.ok && check(result);
      if (ok) passed++;
      console.log(`${ok ? 'PASS' : 'FAIL'} ${name} (${((Date.now() - start) / 1000).toFixed(1)}s)`, JSON.stringify(sample(result)));
    } catch (error) {
      console.log(`FAIL ${name} (${((Date.now() - start) / 1000).toFixed(1)}s): ${error.message}`);
    }
  }
  console.log(`${passed}/${tasks.length} basic checks passed; inspect resume and letter text for factual accuracy.`);
}
