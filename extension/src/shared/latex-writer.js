/* Editable LaTeX source for the same reviewed documents used by the local PDF writer. */
(function (root) {
  const JC = (root.JC = root.JC || {});
  const esc = {
    '\\': '\\textbackslash{}', '{': '\\{', '}': '\\}', '$': '\\$', '&': '\\&', '#': '\\#', '%': '\\%', '_': '\\_',
    '^': '\\textasciicircum{}', '~': '\\textasciitilde{}', '•': '\\textbullet{}', '–': '\\textendash{}', '—': '\\textemdash{}',
  };
  const text = (value) => String(value || '').normalize('NFC').replace(/[\\{}$&#%_^~•–—]/g, (ch) => esc[ch]);
  const line = (value) => text(String(value || '').replace(/\s+/g, ' ').trim());
  const paragraphs = (value) => String(value || '').trim().split(/\r?\n\s*\r?\n/).filter(Boolean)
    .map((p) => p.split(/\r?\n/).map((s) => text(s.trim())).join('\\newline\n')).join('\n\n');
  const preamble = (size) => [
    `% Job Copilot — editable LaTeX source. Compile with pdfLaTeX or XeLaTeX.`,
    `\\documentclass[${size}pt,letterpaper]{article}`,
    '\\usepackage[margin=0.75in]{geometry}',
    '\\usepackage{iftex}',
    '\\ifPDFTeX',
    '  \\usepackage[T1]{fontenc}',
    '  \\usepackage[utf8]{inputenc}',
    '\\fi',
    '\\pagestyle{empty}',
    '\\setlength{\\parindent}{0pt}',
    '\\setlength{\\parskip}{4pt}',
    '\\begin{document}',
  ];
  const section = (title) => [`\\section*{${line(title)}}`, '\\vspace{-0.6em}\\hrule\\vspace{0.3em}'];
  const contact = (values) => (values || []).map(line).filter(Boolean).join(' \\enspace\\textbar\\enspace ');
  const entry = (row) => [
    `\\noindent\\textbf{${line(row.heading)}}${row.meta ? `\\hfill{\\small ${line(row.meta)}}` : ''}\\par`,
    ...((row.bullets || []).length ? [
      '\\begin{itemize}\\setlength{\\itemsep}{1pt}\\setlength{\\parsep}{0pt}\\setlength{\\topsep}{2pt}',
      ...row.bullets.map((b) => `  \\item ${line(b)}`),
      '\\end{itemize}',
    ] : []),
  ];

  function resume(doc) {
    const body = preamble(10);
    body.push('\\begin{center}', `{\\LARGE\\bfseries ${line(doc.name)}}\\par`);
    if (doc.contact && doc.contact.length) body.push(`{\\small ${contact(doc.contact)}}\\par`);
    body.push('\\end{center}');
    if (doc.summary) body.push(...section('Summary'), paragraphs(doc.summary));
    if (doc.experience && doc.experience.length) body.push(...section('Experience'), ...doc.experience.flatMap(entry));
    if (doc.education && doc.education.length) body.push(...section('Education'), ...doc.education.flatMap(entry));
    if (doc.skills && doc.skills.length) body.push(...section('Skills'), line(doc.skills.join(', ')));
    if (doc.languages) body.push(...section('Languages'), line(doc.languages));
    body.push('\\end{document}', '');
    return body.join('\n');
  }

  function letter({ name, contact: details, date, body }) {
    return [...preamble(11), `{\\Large\\bfseries ${line(name)}}\\par`,
      ...(details && details.length ? [`{\\small ${contact(details)}}\\par`] : []),
      '\\vspace{1em}', line(date || new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })),
      '\\vspace{0.7em}', paragraphs(body), '\\end{document}', ''].join('\n');
  }

  JC.latex = { resume, letter };
})(typeof globalThis !== 'undefined' ? globalThis : self);
