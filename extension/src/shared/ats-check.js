/* Local checks against text and positions extracted from the actual resume PDF. */
(function (root) {
  const JC = (root.JC = root.JC || {});
  const compact = (value) => String(value || '').normalize('NFKC').toLowerCase()
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/[\s•]/g, '');
  const words = (value) => String(value || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  function mentions(text, skill) {
    const escaped = words(skill).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return !!escaped && new RegExp(`(?:^|[^a-z0-9+#])${escaped}(?=$|[^a-z0-9+#])`, 'i').test(words(text));
  }

  function check({ doc, pages, job, profile }) {
    const text = pages.map((page) => page.items.map((item) => item.str + (item.hasEOL ? '\n' : ' ')).join('').trim()).join('\n\n');
    const extracted = compact(text);
    const expected = [doc.name, ...doc.contact, doc.summary,
      ...doc.experience.flatMap((e) => [e.heading, e.meta, ...e.bullets]),
      ...doc.education.flatMap((e) => [e.heading, e.meta]), ...doc.skills, doc.languages,
      doc.summary && 'Summary', doc.experience.length && 'Experience', doc.education.length && 'Education',
      doc.skills.length && 'Skills', doc.languages && 'Languages'].filter(Boolean);
    const missing = expected.filter((item) => !extracted.includes(compact(item)));
    const overflow = pages.flatMap((page, i) => page.items.filter((item) => {
      if (!item.str.trim()) return false;
      const x = item.transform[4];
      const y = item.transform[5];
      return x < page.bounds[0] + 51 || x + item.width > page.bounds[2] - 51 || y < page.bounds[1] + 51 || y > page.bounds[3] - 51;
    }).map((item) => ({ page: i + 1, text: item.str })));
    const jobText = [job && job.title, job && job.description].filter(Boolean).join(' ');
    const known = [...String(profile?.work?.skills || '').split(/[,;]+/), ...doc.skills].map((skill) => skill.trim()).filter(Boolean);
    const relevant = [...new Map(known.filter((skill) => mentions(jobText, skill)).map((skill) => [words(skill), skill])).values()];
    const covered = relevant.filter((skill) => mentions(text, skill));
    return { text, expected: expected.length, missing, overflow, relevant, covered };
  }

  JC.ats = { check };
})(typeof globalThis !== 'undefined' ? globalThis : self);
