import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadJC } from './load.mjs';

const JC = loadJC();
const { mergeAnswers, matchSavedAnswer, isCompanySpecific, looksSensitive } = JC.rules;
const NOW = '2026-11-07T00:00:00Z';

test('remembers custom answers, scopes company-specific ones', () => {
  const r = mergeAnswers([], [
    { question: 'What is your favorite robot?*', answer: 'R2-D2' },
    { question: 'Why do you want to work at Acme?', answer: 'Robots.' },
    { question: 'What excites you about joining us?', answer: 'The mission.' },
  ], { company: 'acme', host: 'job-boards.greenhouse.io', now: NOW });
  assert.equal(r.added, 3);
  const [robot, why, excite] = r.answers;
  assert.equal(robot.question, 'What is your favorite robot?');
  assert.equal(robot.scope, 'any');
  assert.equal(robot.source, 'remembered');
  assert.equal(why.scope, 'company');
  assert.equal(why.company, 'acme');
  assert.equal(excite.scope, 'company');
});

test('never stores identifiers or overwrites the user\'s own answers', () => {
  const own = [{ question: 'What is your favorite robot?', answer: 'WALL-E' }];
  const r = mergeAnswers(own, [
    { question: 'What is your favorite robot?', answer: 'R2-D2' },
    { question: 'Emergency contact', answer: 'jane@example.com' },
    { question: 'Home phone', answer: '+1 (415) 555-0134' },
    { question: 'SSN', answer: '123-45-6789' },
  ], { company: 'acme', now: NOW });
  assert.equal(r.added, 0);
  assert.equal(r.answers[0].answer, 'WALL-E');
  // Also when the captured copy would be company-scoped.
  const own2 = [{ question: 'Why do you want to work at Acme?', answer: 'Mine.' }];
  assert.equal(mergeAnswers(own2, [{ question: 'Why do you want to work at Acme?', answer: 'Mine.' }], { company: 'acme' }).added, 0);
  assert.ok(looksSensitive('4111 1111 1111 1111'));
  assert.ok(!looksSensitive('5 years'));
});

test('updates a remembered answer and counts uses', () => {
  let { answers } = mergeAnswers([], [{ question: 'Preferred team?', answer: 'Infra' }], { company: 'a', now: NOW });
  ({ answers } = mergeAnswers(answers, [{ question: 'Preferred team?', answer: 'Platform' }], { company: 'b', now: NOW }));
  assert.equal(answers.length, 1);
  assert.equal(answers[0].answer, 'Platform');
  assert.equal(answers[0].uses, 2);
});

test('reuse: company scope respected, remembered answers need a near-identical question', () => {
  const { answers } = mergeAnswers([], [
    { question: 'Why do you want to work at Acme?', answer: 'Robots.' },
    { question: 'Are you legally authorized to work in Singapore?', answer: 'No' },
    { question: 'How many years of experience do you have with Python?', answer: '6' },
  ], { company: 'acme', now: NOW });
  assert.equal(matchSavedAnswer('Why do you want to work at Acme?', answers, { company: 'acme' }), 'Robots.');
  assert.equal(matchSavedAnswer('Why do you want to work at Acme?', answers, { company: 'globex' }), null);
  assert.equal(matchSavedAnswer('Are you legally authorized to work in Singapore? *', answers, { company: 'x' }), 'No');
  assert.equal(matchSavedAnswer('Are you legally authorized to work in the United States?', answers, { company: 'x' }), null);
  assert.equal(matchSavedAnswer('How many years of experience do you have with Java?', answers, {}), null);
  assert.equal(matchSavedAnswer('How many years of experience do you have with Python?', answers, {}), '6');
});

test('company-specific detection', () => {
  assert.ok(isCompanySpecific('Why are you interested in this role?', '', 'acme'));
  assert.ok(isCompanySpecific('Tell us about yourself', 'I have long admired Acme', 'acme'));
  assert.ok(!isCompanySpecific('What is your favorite robot?', 'R2-D2', 'acme'));
});

test('previous answers transfer across equivalent questions without crossing intents', () => {
  const answers = [
    { question: 'What is your geographic region?', answer: 'South Asia', source: 'remembered' },
    { question: 'Are you willing to work on weekends?', answer: 'Yes', source: 'remembered' },
    { question: 'Gender', answer: 'Male' },
    { question: 'Preferred region', answer: 'Europe' },
  ];
  assert.equal(matchSavedAnswer('Region of residence', answers, { profileKey: 'region' }), 'South Asia');
  assert.equal(matchSavedAnswer('Can you work weekends?', answers, {}), 'Yes');
  assert.equal(matchSavedAnswer('What is your gender identity?', answers, {}), 'Male');
  assert.equal(matchSavedAnswer('Region preference', answers, { profileKey: 'preferredRegion' }), 'Europe');
  assert.equal(matchSavedAnswer('Sex assigned at birth', answers, {}), null);
  assert.equal(matchSavedAnswer('Region of origin', answers, {}), null);
  assert.equal(matchSavedAnswer('Gender identity', [{ question: 'Gender', answer: 'Male', source: 'remembered' }], {}), null);
  assert.equal(matchSavedAnswer('Region of residence', [...answers, { question: 'Current region', answer: 'East Asia' }], { profileKey: 'region' }), null);
  assert.equal(mergeAnswers([], [{ question: 'Region of origin', answer: 'South Asia' }, { question: 'Region', answer: 'South Asian', profileKey: 'race' }], {}).added, 0);
});

test('self-identification reuses explicit previous answers only for the same categorical intent', () => {
  const answers = [
    { question: 'What is your race or ethnicity?', answer: 'Black or African American' },
    { question: 'What is your sexual orientation?', answer: 'Heterosexual' },
  ];
  assert.equal(matchSavedAnswer('Race / Ethnicity', answers, { profileKey: 'race' }), 'Black or African American');
  assert.equal(matchSavedAnswer('Sexuality', answers, { profileKey: 'sexualOrientation' }), 'Heterosexual');
  assert.equal(matchSavedAnswer('Do you identify as LGBTQ+?', answers, { profileKey: 'identityQuestion' }), null);
  assert.equal(matchSavedAnswer('Are you Hispanic or Latino?', answers, { profileKey: 'hispanicLatino' }), null);
  assert.equal(matchSavedAnswer('Sexuality', [...answers, { question: 'Sexual preference', answer: 'Bisexual' }], { profileKey: 'sexualOrientation' }), null);
  assert.equal(matchSavedAnswer('Sexuality', [{ question: 'Sexual orientation', answer: 'Straight', source: 'remembered' }], { profileKey: 'sexualOrientation' }), null);
});


test('old model commentary and board-specific motivation drafts are ignored without deleting saved answers', () => {
  const answers = [
    { question: 'Tell us about your exceptional work', answer: 'I am summarizing recent projects from my experience.', source: 'remembered' },
    { question: 'Why do you want to work at Orchard?', answer: "I am excited by ZipRecruiter's mission.", source: 'remembered' },
  ];
  assert.equal(matchSavedAnswer(answers[0].question, answers, {}), null);
  assert.equal(matchSavedAnswer(answers[1].question, answers, { company: 'Orchard' }), null);
  assert.equal(JC.rules.relevantSavedAnswers(answers, answers.map((a) => a.question), { company: 'Orchard' }).length, 0);
  assert.equal(mergeAnswers([], [{ question: 'Why do you want to join us?', answer: 'Great product.' }], { company: '' }).added, 0);
  assert.equal(answers.length, 2);
});


test('disabled and conflicting saved answers are not reused, and old unscoped employer answers are ignored', () => {
  const question = 'What is your favorite robot?';
  const disabled = { question, answer: 'R2-D2', disabled: true };
  assert.equal(matchSavedAnswer(question, [disabled], {}), null);
  assert.equal(JC.rules.relevantSavedAnswers([disabled], [question], {}, 8, true).length, 0);
  const conflicting = [{ question, answer: 'R2-D2' }, { question, answer: 'WALL-E' }];
  assert.equal(matchSavedAnswer(question, conflicting, {}), null);
  const old = { question: 'Why do you want to join us?', answer: 'I admire the other company.', source: 'remembered' };
  assert.equal(matchSavedAnswer(old.question, [old], { company: 'orchard' }), null);
  assert.equal(JC.rules.relevantSavedAnswers([old], [old.question], { company: 'orchard' }).length, 0);
});
