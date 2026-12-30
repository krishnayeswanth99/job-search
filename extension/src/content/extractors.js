/*
 * Job Copilot: per-portal job extractors.
 *
 * Each extractor implements (all optional, generic fallbacks fill the gaps):
 *   pageType()        -> 'listings' | 'job' | 'application' | 'unknown'
 *   listings()        -> [job]   jobs visible in a search/results page
 *   job()             -> job     the job currently open (detail page or side panel)
 *
 * Job shape: { title, company, location, url, jobId, postedAt, salary,
 *              employmentType, remote, easyApply, source }
 *
 * Portal markup changes often. Every selector list is ordered newest-first with
 * older fallbacks, and JSON-LD / generic link scanning back everything up.
 * To add a portal: add it to JC.PORTALS (shared/config.js), add an extractor
 * here, and add a playbook in skills/job-search/portals/.
 */
(function (root) {
  const JC = (root.JC = root.JC || {});
  const { pick, pickAttr, absUrl, blockText, uniqBy, text, clean, findButton } = JC.dom;

  const MAX_DESC = 15000;
  const MAX_JOBS = 100;

  const job = (o) =>
    Object.assign(
      { title: '', company: '', location: '', url: '', jobId: '', postedAt: '', salary: '', employmentType: '', remote: false, easyApply: false },
      o,
      { title: clean(o.title), company: clean(o.company), location: clean(o.location) }
    );

  function cardsToJobs(cards, fn) {
    const out = [];
    for (const c of cards) {
      try {
        const j = fn(c);
        if (j && j.title) out.push(job(j));
      } catch (_) {
        /* skip malformed card */
      }
      if (out.length >= MAX_JOBS) break;
    }
    return uniqBy(out, (j) => j.url || j.jobId || j.title + j.company);
  }

  const qsa = (sel, scope) => {
    try {
      return [...(scope || document).querySelectorAll(sel)];
    } catch (_) {
      return [];
    }
  };

  // ---------------------------------------------------------------- LinkedIn
  const linkedin = {
    pageType() {
      const p = location.pathname;
      if (/\/jobs\/view\/\d+/.test(p)) return 'job';
      if (/\/jobs\/(search|collections)|\/jobs\/?$/.test(p)) return 'listings';
      return 'unknown';
    },
    listings() {
      // LinkedIn's newer search page (/jobs/search-results/): clickable cards with generated class
      // names and no links; the job id is in componentkey="job-card-component-ref-<id>".
      const fresh = qsa('[componentkey^="job-card-component-ref-"]').filter((c) => !(c.parentElement && c.parentElement.closest('[componentkey^="job-card-component-ref-"]')));
      const freshJobs = cardsToJobs(fresh, (c) => {
        const id = (c.getAttribute('componentkey').match(/(\d{6,})/) || [])[1] || '';
        const ps = [];
        for (const p of c.querySelectorAll('p')) {
          const t = text(p).replace(/\s*\(verified job\)\s*/i, '').trim();
          if (t && !ps.includes(t)) ps.push(t);
        }
        return {
          jobId: id,
          title: ps[0] || '',
          company: ps[1] || '',
          location: ps[2] || '',
          salary: ps.find((t) => /\$|€|£|₹|\/yr|\/hr|per (year|hour)/i.test(t)) || '',
          easyApply: /easy apply/i.test(text(c)),
          url: id ? `https://www.linkedin.com/jobs/view/${id}/` : '',
          selector: c.getAttribute('componentkey') ? `[componentkey="${c.getAttribute('componentkey')}"]` : undefined,
        };
      });
      const cards = qsa('li[data-occludable-job-id], div.job-card-container, li.jobs-search-results__list-item, ul.jobs-search__results-list > li, div.base-card, [data-job-id]');
      return freshJobs.concat(cardsToJobs(cards, (c) => {
        const id =
          c.getAttribute('data-occludable-job-id') ||
          c.getAttribute('data-job-id') ||
          pickAttr(c, ['[data-job-id]'], 'data-job-id') ||
          ((pickAttr(c, ['a[href*="/jobs/view/"]'], 'href').match(/\/jobs\/view\/(?:[^/]*-)?(\d+)/) || [])[1]) ||
          ((c.getAttribute('data-entity-urn') || '').match(/(\d+)$/) || [])[1] ||
          '';
        const title = pick(c, ['.job-card-list__title--link strong', '.job-card-list__title', 'a.job-card-container__link span[aria-hidden="true"]', '.job-card-container__link', '.base-search-card__title', 'a[href*="/jobs/view/"]']);
        return {
          jobId: id,
          title,
          company: pick(c, ['.artdeco-entity-lockup__subtitle', '.job-card-container__primary-description', '.job-card-container__company-name', '.base-search-card__subtitle', 'h4']),
          location: pick(c, ['.job-card-container__metadata-wrapper li', '.job-card-container__metadata-item', '.artdeco-entity-lockup__caption', '.job-search-card__location']),
          salary: pick(c, ['.job-card-container__metadata-wrapper li:nth-child(2)', '.job-search-card__salary-info']),
          postedAt: pickAttr(c, ['time'], 'datetime') || pick(c, ['time']),
          easyApply: /easy apply/i.test(text(c)),
          url: id ? `https://www.linkedin.com/jobs/view/${id}/` : absUrl(pickAttr(c, ['a[href*="/jobs/view/"]'], 'href')),
        };
      }));
    },
    job() {
      const id = (location.href.match(/currentJobId=(\d+)/) || location.pathname.match(/\/jobs\/view\/(?:[^/]*-)?(\d+)/) || [])[1] || '';
      let title = pick(document, ['.job-details-jobs-unified-top-card__job-title', '.jobs-unified-top-card__job-title', '.t-24.job-details-jobs-unified-top-card__job-title', 'h1.top-card-layout__title', '.jobs-details h1', 'main h1']);
      // Newer layout (generated class names): "Title | Company | LinkedIn" in the tab title, and the
      // description under an "About the job" heading.
      const tparts = document.title.split(' | ').map((s) => s.trim());
      if (!title && tparts.length >= 3 && /linkedin/i.test(tparts[tparts.length - 1])) title = tparts[0].replace(/^\(\d+\)\s*/, '');
      if (!title) return null;
      let descEl = document.querySelector('#job-details, .jobs-description__content, .jobs-box__html-content, .show-more-less-html__markup, .description__text');
      if (!descEl) {
        const head = [...document.querySelectorAll('h1, h2, h3, h4, span, p, div')].find((e) => e.children.length <= 1 && /^about the job$/i.test(text(e)));
        for (let a = head && head.parentElement, up = 0; a && up < 5; a = a.parentElement, up++) {
          if (text(a).length > 300) {
            descEl = a;
            break;
          }
        }
      }
      return job({
        jobId: id,
        title,
        company: pick(document, ['.job-details-jobs-unified-top-card__company-name', '.jobs-unified-top-card__company-name', '.topcard__org-name-link', '.top-card-layout__second-subline a']) || (tparts.length >= 3 ? tparts[1] : ''),
        location: pick(document, ['.job-details-jobs-unified-top-card__primary-description-container .tvm__text', '.job-details-jobs-unified-top-card__bullet', '.jobs-unified-top-card__bullet', '.topcard__flavor--bullet']),
        easyApply: !!findButton(/^easy apply/i),
        url: id ? `https://www.linkedin.com/jobs/view/${id}/` : location.href,
        description: blockText(descEl, MAX_DESC),
      });
    },
  };

  // ------------------------------------------------------------------ Indeed
  const indeed = {
    pageType() {
      if (/\/viewjob|\/rc\/clk|vjk=/.test(location.href) && document.querySelector('#jobDescriptionText')) return 'job';
      if (/\/jobs|\/q-|\/m\/jobs/.test(location.pathname)) return 'listings';
      if (/smartapply\.indeed\.com|\/apply/.test(location.href)) return 'application';
      return document.querySelector('#jobDescriptionText') ? 'job' : 'unknown';
    },
    listings() {
      const cards = qsa('div.job_seen_beacon, li div.cardOutline, td.resultContent, a.tapItem');
      return cardsToJobs(cards, (c) => {
        const holder = c.closest('[data-jk]') || c.querySelector('[data-jk]') || c;
        const jk = holder.getAttribute('data-jk') || (pickAttr(c, ['a[href*="jk="]'], 'href').match(/jk=([a-z0-9]+)/i) || [])[1] || '';
        return {
          jobId: jk,
          title: pickAttr(c, ['h2.jobTitle span[title]'], 'title') || pick(c, ['h2.jobTitle a span', 'h2.jobTitle', '.jobTitle']),
          company: pick(c, ['[data-testid="company-name"]', '.companyName', '.company_location [data-testid="company-name"]']),
          location: pick(c, ['[data-testid="text-location"]', '.companyLocation']),
          salary: pick(c, ['.salary-snippet-container', '[data-testid="attribute_snippet_testid"].salary-snippet-container', '.metadata.salary-snippet-container', '.estimated-salary']),
          postedAt: pick(c, ['[data-testid="myJobsStateDate"]', '.date']),
          easyApply: /easily apply|indeed apply/i.test(text(c)),
          url: jk ? `${location.origin}/viewjob?jk=${jk}` : absUrl(pickAttr(c, ['h2 a', 'a'], 'href')),
        };
      });
    },
    job() {
      const descEl = document.querySelector('#jobDescriptionText');
      const title = pick(document, ['[data-testid="jobsearch-JobInfoHeader-title"]', 'h1.jobsearch-JobInfoHeader-title', '.jobsearch-JobInfoHeader-title-container h1', 'h2.jobsearch-JobInfoHeader-title']);
      if (!title && !descEl) return null;
      const jk = (location.href.match(/(?:jk|vjk)=([a-z0-9]+)/i) || [])[1] || '';
      return job({
        jobId: jk,
        title: title.replace(/\s*-\s*job post$/i, ''),
        company: pick(document, ['[data-testid="inlineHeader-companyName"]', '[data-company-name="true"]', '.jobsearch-InlineCompanyRating div']),
        location: pick(document, ['[data-testid="inlineHeader-companyLocation"]', '[data-testid="job-location"]', '.jobsearch-JobInfoHeader-subtitle > div:last-child']),
        salary: pick(document, ['#salaryInfoAndJobType', '[data-testid="jobsearch-OtherJobDetailsContainer"]']),
        easyApply: !!document.querySelector('#indeedApplyButton, .indeed-apply-button'),
        url: jk ? `${location.origin}/viewjob?jk=${jk}` : location.href,
        description: blockText(descEl, MAX_DESC),
      });
    },
  };

  // --------------------------------------------------------------- Glassdoor
  const glassdoor = {
    pageType() {
      if (/\/job-listing\//.test(location.pathname)) return 'job';
      if (/\/Job\/|\/Jobs\//.test(location.pathname)) return 'listings';
      return 'unknown';
    },
    listings() {
      return cardsToJobs(qsa('[data-test="jobListing"], li[data-jobid]'), (c) => {
        const id = c.getAttribute('data-jobid') || pickAttr(c, ['[data-jobid]'], 'data-jobid');
        return {
          jobId: id,
          title: pick(c, ['[data-test="job-title"]', 'a[data-test="job-link"]']),
          company: pick(c, ['[class*="EmployerProfile_compactEmployerName"]', '[data-test="emp-name"]', '.employer-name']),
          location: pick(c, ['[data-test="emp-location"]', '.location']),
          salary: pick(c, ['[data-test="detailSalary"]']),
          easyApply: /easy apply/i.test(text(c)),
          url: absUrl(pickAttr(c, ['a[data-test="job-title"]', 'a[data-test="job-link"]', 'a'], 'href')),
        };
      });
    },
    job() {
      const descEl = document.querySelector('[class*="JobDetails_jobDescription"], .jobDescriptionContent, #JobDescriptionContainer');
      const title = pick(document, ['[data-test="job-title"]', '[id^="jd-job-title"]', 'h1']);
      if (!title) return null;
      return job({
        title,
        company: pick(document, ['[data-test="employer-name"]', '[class*="EmployerProfile_employerName"]']),
        location: pick(document, ['[data-test="location"]']),
        salary: pick(document, ['[data-test="detailSalary"]']),
        url: location.href,
        description: blockText(descEl, MAX_DESC),
      });
    },
  };

  // --------------------------------------------------------------- Wellfound
  const wellfound = {
    pageType() {
      if (/\/jobs\/\d+/.test(location.pathname)) return 'job';
      if (/\/jobs|\/role\/|\/location\//.test(location.pathname)) return 'listings';
      return 'unknown';
    },
    listings() {
      const links = qsa('a[href*="/jobs/"]').filter((a) => /\/jobs\/\d+/.test(a.getAttribute('href')));
      return cardsToJobs(links, (a) => {
        const card = a.closest('[class*="styles_component"], [data-test="StartupResult"], div[class*="mb-6"]') || a.parentElement;
        return {
          jobId: (a.getAttribute('href').match(/\/jobs\/(\d+)/) || [])[1],
          title: text(a),
          company: pick(card, ['h2', '[class*="startupName"]', 'a[href*="/company/"] h2']),
          location: pick(a.parentElement || card, ['[class*="location"]', 'span']),
          salary: pick(a.parentElement || card, ['[class*="compensation"]']),
          url: absUrl(a.getAttribute('href')),
        };
      });
    },
  };

  // -------------------------------------------------------------- Greenhouse
  const greenhouse = {
    pageType() {
      const hasForm = document.querySelector('#application-form, #application_form, form#application, form[action*="applications"]');
      if (/\/jobs\/\d+/.test(location.pathname) || /gh_jid=|token=/.test(location.search)) return hasForm && !document.querySelector('.job__description, #content .content-intro, .job-post') ? 'application' : 'job';
      if (hasForm) return 'application';
      return 'listings';
    },
    listings() {
      const rows = qsa('tr.job-post, div.opening, section.level-0 .opening, [data-mapped="true"] .opening, .job-posts tr');
      const fromRows = cardsToJobs(rows, (r) => {
        const a = r.querySelector('a[href]');
        return {
          title: pick(r, ['p.body--medium', 'a']) || text(a),
          location: pick(r, ['p.body__secondary', '.location', 'span.location']),
          url: absUrl(a && a.getAttribute('href')),
          jobId: ((a && a.getAttribute('href')) || '').match(/jobs\/(\d+)/)?.[1] || '',
          company: greenhouse.company(),
        };
      });
      if (fromRows.length) return fromRows;
      return cardsToJobs(qsa('a[href*="/jobs/"]').filter((a) => /\/jobs\/\d+/.test(a.href)), (a) => ({
        title: text(a.querySelector('p') || a),
        url: a.href,
        jobId: a.href.match(/jobs\/(\d+)/)[1],
        company: greenhouse.company(),
      }));
    },
    company() {
      return pick(document, ['.company-name', 'header .logo img[alt]']) || pickAttr(document, ['.logo img', 'header img'], 'alt').replace(/\s*logo$/i, '') || (location.pathname.split('/')[1] || '').replace(/-/g, ' ');
    },
    job() {
      const title = pick(document, ['.job__title h1', 'h1.app-title', '.app-title', 'h1.section-header', 'h1']);
      if (!title) return null;
      const descEl = document.querySelector('.job__description, #content, .job-post-container .content, #job-description');
      return job({
        title,
        company: pick(document, ['.company-name', '.job__header .company']) || greenhouse.company(),
        location: pick(document, ['.job__location', '.location', 'div.location']),
        url: location.href,
        jobId: (location.pathname.match(/jobs\/(\d+)/) || location.search.match(/gh_jid=(\d+)/) || [])[1] || '',
        description: blockText(descEl, MAX_DESC),
      });
    },
  };

  // ------------------------------------------------------------------- Lever
  const lever = {
    pageType() {
      if (/\/apply\/?$/.test(location.pathname)) return 'application';
      if (/^\/[^/]+\/[0-9a-f-]{36}/.test(location.pathname)) return 'job';
      return 'listings';
    },
    listings() {
      return cardsToJobs(qsa('.posting'), (p) => {
        const a = p.querySelector('a.posting-title, a[href*="lever.co"]');
        return {
          title: pick(p, ['[data-qa="posting-name"]', 'h5', '.posting-title']),
          location: pick(p, ['.sort-by-location', '.location', '.posting-categories .location']),
          employmentType: pick(p, ['.sort-by-commitment', '.commitment']),
          remote: /remote/i.test(pick(p, ['.workplaceTypes', '.sort-by-location'])),
          url: absUrl(a && a.getAttribute('href')),
          jobId: p.getAttribute('data-qa-posting-id') || ((a && a.getAttribute('href')) || '').split('/').pop(),
          company: lever.company(),
        };
      });
    },
    company() {
      return pickAttr(document, ['.main-header-logo img'], 'alt').replace(/\s*logo$/i, '') || (location.pathname.split('/')[1] || '').replace(/-/g, ' ');
    },
    job() {
      const title = pick(document, ['.posting-headline h2', '.posting-header h2', 'h2']);
      if (!title) return null;
      return job({
        title,
        company: lever.company(),
        location: pick(document, ['.posting-categories .location', '.posting-category.location', '.sort-by-location']),
        employmentType: pick(document, ['.posting-categories .commitment']),
        url: location.href.replace(/\/apply\/?$/, ''),
        jobId: (location.pathname.match(/([0-9a-f-]{36})/) || [])[1] || '',
        description: blockText(document.querySelector('[data-qa="job-description"], .section-wrapper.page-full-width, .content'), MAX_DESC),
      });
    },
  };

  // ------------------------------------------------------------------- Ashby
  const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  const ashby = {
    pageType() {
      if (/\/application\/?$/.test(location.pathname)) return 'application';
      if (UUID.test(location.pathname)) return 'job';
      return 'listings';
    },
    listings() {
      const org = location.pathname.split('/')[1];
      const links = qsa(`a[href*="/${org}/"]`).filter((a) => UUID.test(a.getAttribute('href')));
      return cardsToJobs(links, (a) => {
        const title = pick(a, ['h3', 'h2']) || clean((a.innerText || '').split('\n')[0]);
        // Card text is "Title / Department • City • Full time • $230K – $385K • Offers Equity".
        const parts = (a.innerText || '').split(/\n|•/).map(clean).filter((p) => p && p !== title);
        const salary = parts.find((p) => /[$€£₹]\s?\d/.test(p)) || '';
        const employmentType = parts.find((p) => /^(full|part)[ -]?time$|^contract|^intern/i.test(p)) || '';
        const rest = parts.filter((p) => p !== salary && p !== employmentType && !/equity/i.test(p));
        return {
          title,
          location: rest.length > 1 ? rest.slice(1).join(' • ') : rest.join(' • '),
          salary,
          employmentType,
          url: a.href,
          jobId: (a.getAttribute('href').match(UUID) || [])[0],
          company: (org || '').replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
          remote: /remote/i.test(a.innerText),
        };
      });
    },
    job() {
      const title = pick(document, ['h1[class*="title"]', 'h1']);
      if (!title) return null;
      return job({
        title,
        company: (location.pathname.split('/')[1] || '').replace(/-/g, ' '),
        location: pick(document, ['[class*="section"] [class*="location"]']),
        url: location.href.replace(/\/application\/?$/, ''),
        jobId: (location.pathname.match(UUID) || [])[0] || '',
        description: blockText(document.querySelector('[class*="descriptionText"], [class*="_description"], main'), MAX_DESC),
      });
    },
  };

  // ----------------------------------------------------------------- Workday
  const workday = {
    pageType() {
      if (/\/apply(\/|$)|\/autofillWithResume|\/applyManually/.test(location.pathname) || document.querySelector('[data-automation-id="applyFlowPage"], [data-automation-id="progressBar"]')) return 'application';
      if (/\/job\//.test(location.pathname) || document.querySelector('[data-automation-id="jobPostingDescription"]')) return 'job';
      return 'listings';
    },
    listings() {
      return cardsToJobs(qsa('section[data-automation-id="jobResults"] li, li.css-1q2dra3, [data-automation-id="jobResults"] li'), (li) => {
        const a = li.querySelector('a[data-automation-id="jobTitle"], a[href*="/job/"]');
        return {
          title: text(a),
          location: pick(li, ['[data-automation-id="locations"] dd', '[data-automation-id="locations"]']),
          postedAt: pick(li, ['[data-automation-id="postedOn"] dd', '[data-automation-id="postedOn"]']),
          jobId: pick(li, ['[data-automation-id="subtitle"] li', 'ul[data-automation-id="subtitle"]']),
          url: absUrl(a && a.getAttribute('href')),
          company: workday.company(),
        };
      });
    },
    company() {
      return pickAttr(document, ['[data-automation-id="logoImage"], img[alt*="logo" i]'], 'alt').replace(/\s*logo$/i, '') || location.hostname.split('.')[0];
    },
    job() {
      const title = pick(document, ['[data-automation-id="jobPostingHeader"]', 'h2[data-automation-id="jobPostingHeader"]', 'h1']);
      if (!title) return null;
      return job({
        title,
        company: workday.company(),
        location: pick(document, ['[data-automation-id="locations"] dd', '[data-automation-id="locations"]']),
        postedAt: pick(document, ['[data-automation-id="postedOn"] dd']),
        employmentType: pick(document, ['[data-automation-id="time"] dd']),
        jobId: pick(document, ['[data-automation-id="requisitionId"] dd']),
        url: location.href.replace(/\/apply.*$/, ''),
        description: blockText(document.querySelector('[data-automation-id="jobPostingDescription"]'), MAX_DESC),
      });
    },
  };

  // ----------------------------------------------------------------- Generic
  const JOB_HREF = /\/(jobs?|careers?|positions?|openings?|vacanc(y|ies)|opportunit(y|ies)|requisitions?|postings?)\/[^?#]*[\w-]{3,}/i;
  const NOT_JOB = /^(jobs?|careers?|all jobs|view all|see all|search|apply|sign in|log in|home|about|benefits|teams?|locations?|students?|internships?|life at|our culture|faq|back|next|previous|more|\d+)$/i;

  // ------------------------------------------------- card feeds without links
  // App-style feeds (Jobright, some Wellfound/ZipRecruiter views) render each job as a
  // clickable <div> with no <a href>. Find repeated "job card" elements and read them.
  const CARD_SEL = [
    '[data-job-id]', '[data-jobid]', '[data-job]',
    '[class*="job-card" i]', '[class*="jobcard" i]', '[class*="job_card" i]', '[class*="job-item" i]', '[class*="jobitem" i]',
    '[class*="job-list-item" i]', '[class*="joblistitem" i]', '[class*="position-card" i]', '[class*="opening-card" i]',
  ].join(', ');
  const HEX_ID = /\b([0-9a-f]{24})\b/i;

  let cardN = 0;
  function cardRef(el) {
    if (!el.getAttribute('data-jc-ref')) el.setAttribute('data-jc-ref', `jc-card-${++cardN}`);
    return `[data-jc-ref="${el.getAttribute('data-jc-ref')}"]`;
  }

  function cardListings() {
    let cards = qsa(CARD_SEL).filter((c) => {
      const t = clean(c.innerText);
      return t.length >= 15 && t.length <= 2000;
    });
    // Keep the outermost card of nested matches.
    cards = cards.filter((c) => !cards.some((o) => o !== c && o.contains(c)));
    if (cards.length < 2) return [];
    const host = location.hostname;
    return cardsToJobs(cards, (c) => {
      const titleEl = c.querySelector('[class*="title" i], h2, h3, h4, strong');
      const lines = (c.innerText || '').split('\n').map(clean).filter(Boolean);
      const title = (titleEl && clean(titleEl.innerText).split('\n')[0]) || lines[0];
      const a = c.querySelector('a[href]');
      const idAttr = c.getAttribute('data-job-id') || c.getAttribute('data-jobid') || c.getAttribute('data-id') || c.id || '';
      const hex = (idAttr.match(HEX_ID) || (a ? a.getAttribute('href').match(HEX_ID) : null) || [])[1] || '';
      let url = a && !/^javascript:/i.test(a.getAttribute('href')) ? absUrl(a.getAttribute('href')) : '';
      if (!url && hex && /(^|\.)jobright\.ai$/.test(host)) url = `https://jobright.ai/jobs/info/${hex}`;
      const salaryLine = lines.find((l) => /[$€£₹]\s?\d|\d+k\s*[-–\/]/i.test(l)) || '';
      return {
        title,
        company: pick(c, ['[class*="company" i]', '[class*="employer" i]', '[class*="org" i]']) || (lines[1] && lines[1] !== title ? lines[1] : ''),
        location: pick(c, ['[class*="location" i]', '[class*="address" i]']),
        salary: pick(c, ['[class*="salary" i]', '[class*="compensation" i]']) || salaryLine,
        postedAt: pick(c, ['[class*="time" i]', '[class*="date" i]', 'time']),
        jobId: hex || idAttr,
        url,
        selector: cardRef(c), // click this to open the job when there is no link
        remote: /\bremote\b/i.test(c.innerText),
      };
    });
  }

  // ---------------------------------------------------------------- Jobright
  const jobright = {
    pageType() {
      if (/\/jobs\/info\//.test(location.pathname)) return 'job';
      if (/\/jobs\/(recommend|liked|applied|external|search)|\/jobs\/?$/.test(location.pathname)) return 'listings';
      return 'unknown';
    },
    listings() {
      // Feed cards: the card's outer element id is the Jobright job id (div#6afcbc072ac165125e4cbf9e).
      const byId = qsa('div[id]').filter((d) => /^[0-9a-f]{24}$/i.test(d.id) && clean(d.innerText).length >= 10);
      if (byId.length) {
        return cardsToJobs(byId, (c) => {
          const lines = (c.innerText || '').split('\n').map(clean).filter(Boolean);
          const title = pick(c, ['[class*="job-title" i]', '[class*="jobTitle" i]', 'h2', 'h3']) || lines[0];
          return {
            title,
            company: pick(c, ['[class*="company-name" i]', '[class*="companyName" i]', '[class*="company" i]']),
            location: pick(c, ['[class*="location" i]']),
            salary: pick(c, ['[class*="salary" i]']) || lines.find((l) => /[$€£₹]\s?\d/.test(l)) || '',
            postedAt: pick(c, ['[class*="publish" i]', '[class*="time" i]']),
            jobId: c.id,
            url: `https://jobright.ai/jobs/info/${c.id}`,
            selector: `[id="${c.id}"]`, // Jobright reuses card elements while scrolling: select by job id
          };
        });
      }
      const links = qsa('a[href*="/jobs/info/"]');
      const fromLinks = cardsToJobs(links, (a) => {
        const card = a.closest(CARD_SEL) || a;
        return { title: pick(card, ['[class*="title" i]', 'h2', 'h3']) || clean(a.innerText).split('\n')[0], company: pick(card, ['[class*="company" i]']), location: pick(card, ['[class*="location" i]']), salary: pick(card, ['[class*="salary" i]']), url: a.href, jobId: (a.getAttribute('href').match(HEX_ID) || [])[1] || '' };
      });
      return fromLinks.length >= 2 ? fromLinks : cardListings();
    },
  };

  const generic = {
    pageType() {
      if (JC.jsonld.jobPostings(document).length === 1) return 'job';
      if (generic.listings().length >= 3) return 'listings';
      return 'unknown';
    },
    listings() {
      const ld = JC.jsonld.jobPostings(document);
      if (ld.length > 1) return ld.slice(0, MAX_JOBS).map((j) => job(Object.assign(j, { description: undefined })));
      const links = qsa('a[href]').filter((a) => {
        const t = clean(a.innerText);
        return JOB_HREF.test(a.href) && t.length >= 4 && t.length <= 140 && !NOT_JOB.test(t) && a.href !== location.href;
      });
      const fromLinks = cardsToJobs(links, (a) => {
        const lines = (a.innerText || '').split('\n').map(clean).filter(Boolean);
        return { title: lines[0], location: lines.slice(1, 3).join(' • '), url: a.href };
      });
      if (fromLinks.length >= 3) return fromLinks;
      const cards = cardListings();
      return cards.length > fromLinks.length ? cards : fromLinks;
    },
    job() {
      const ld = JC.jsonld.jobPostings(document, MAX_DESC);
      if (ld.length === 1) return job(Object.assign(ld[0], { url: ld[0].url || location.href, companySource: 'structured', descriptionSource: 'structured' }));
      const heading = document.querySelector('main h1, article h1, h1');
      const title = heading && text(heading);
      if (!title) return null;
      const portal = JC.portalForHost(location.hostname);
      const companySelectors = ['[itemprop="hiringOrganization"] [itemprop="name"]', '[data-testid="company-name"]', '[data-testid*="companyName" i]', '[data-testid*="employer-name" i]', '[class*="company-name" i]', '[class*="companyName" i]', '[class*="employer-name" i]'];
      const header = heading.closest('header, [class*="job-header" i], [class*="jobHeader" i]') || heading.parentElement;
      let company = pick(header, companySelectors) || pick(header?.parentElement, companySelectors);
      let jobLocation = '';
      // Many job boards display "Employer · City, State" immediately below the role title.
      const subtitle = text(heading.nextElementSibling);
      const parts = subtitle.split(/\s+[·•]\s+/);
      if (!company && parts.length === 2 && parts[0].length <= 100 && parts[1].length <= 100) {
        [company, jobLocation] = parts;
      }
      if (!company && portal) {
        // Some boards identify the employer in the tab title: "Role - Employer | Board".
        const tabParts = document.title.split('|').map(clean);
        if (tabParts.at(-1)?.toLowerCase() === portal.name.toLowerCase()) {
          const first = tabParts[0] || '';
          const candidate = tabParts.length === 3 && first.toLowerCase() === title.toLowerCase() ? tabParts[1] :
            first.toLowerCase().startsWith(title.toLowerCase() + ' - ') ? first.slice(title.length + 3) :
            first.toLowerCase().startsWith(title.toLowerCase() + ' at ') ? first.slice(title.length + 4) : '';
          if (candidate && candidate.length <= 100 && candidate.toLowerCase() !== portal.name.toLowerCase()) company = candidate;
        }
      }
      const companySource = company ? 'posting' : portal ? '' : 'site';
      if (!company && !portal) company = (document.querySelector('meta[property="og:site_name"]') || {}).content || '';
      const description = document.querySelector('[data-testid*="job-description" i], [class*="job-description" i], [id*="job-description" i], [class*="jobDescription" i], [id*="description" i], [class*="description" i]');
      const main = description || document.querySelector('article, main') || (!portal ? document.body : null);
      return job({ title, url: location.href, company, companySource, location: jobLocation, description: blockText(main, MAX_DESC), descriptionSource: description ? 'posting' : 'page' });
    },
  };

  JC.extractors = { linkedin, indeed, glassdoor, wellfound, greenhouse, lever, ashby, workday, jobright, generic };

  /** Merge a portal-specific job with JSON-LD (portal values win, JSON-LD fills blanks). */
  function enrich(j) {
    const ld = JC.jsonld.jobPostings(document, MAX_DESC);
    if (!ld.length) return j;
    const matches = j && ld.filter((posting) => posting.title.toLowerCase() === j.title.toLowerCase() && (!j.company || !posting.company || posting.company.toLowerCase() === j.company.toLowerCase()));
    const base = ld.length === 1 ? ld[0] : matches?.length === 1 ? matches[0] : null;
    if (!base) return j;
    if (!j) return job(Object.assign(base, { url: base.url || location.href, companySource: 'structured', descriptionSource: 'structured' }));
    // Structured data from the employer is the most reliable source for these.
    for (const k of ['company', 'salary', 'postedAt', 'employmentType', 'validThrough']) if (base[k]) j[k] = base[k];
    if (base.company) j.companySource = 'structured';
    if (base.description && (!j.description || j.descriptionSource === 'page')) {
      j.description = base.description;
      j.descriptionSource = 'structured';
    }
    for (const k of Object.keys(base)) if (!j[k] && base[k]) j[k] = base[k];
    return j;
  }

  function applyLink() {
    return JC.nav ? JC.nav.applyInfo() : null;
  }

  const seen = { key: '', map: new Map() };
  function pageKey() {
    try {
      const u = new URL(location.href);
      for (const p of ['currentJobId', 'vjk', 'jobId', 'selectedJobId', 'jk']) u.searchParams.delete(p);
      return u.origin + u.pathname + '?' + u.searchParams.toString();
    } catch (_) {
      return location.href;
    }
  }

  /** The element that scrolls the job list: the scrollable box holding the most job links, else the page. */
  function scrollBox() {
    const jobLinks = new Set([...seen.map.values()].map((j) => j.url).filter(Boolean));
    let best = document.scrollingElement || document.documentElement;
    let bestScore = 0;
    for (const el of document.querySelectorAll('div, ul, section, main, aside')) {
      if (el.scrollHeight - el.clientHeight < 80 || el.clientHeight < 150) continue;
      const oy = getComputedStyle(el).overflowY;
      if (oy !== 'auto' && oy !== 'scroll') continue;
      const links =
        [...el.querySelectorAll('a[href]')].filter((a) => jobLinks.has(a.href)).length ||
        el.querySelectorAll('[data-jc-ref^="jc-card-"], [data-job-id], [data-occludable-job-id], [data-jk]').length ||
        [...el.querySelectorAll('div[id]')].filter((d) => /^[0-9a-f]{24}$/i.test(d.id)).length || // Jobright cards
        el.querySelectorAll('li').length / 10;
      if (links > bestScore) {
        bestScore = links;
        best = el;
      }
    }
    return best;
  }

  JC.extract = {
    portal() {
      return JC.portalForHost(location.hostname);
    },
    extractor() {
      const p = this.portal();
      return (p && JC.extractors[p.id]) || generic;
    },
    pageType() {
      const ex = this.extractor();
      try {
        return (ex.pageType || generic.pageType)();
      } catch (_) {
        return 'unknown';
      }
    },
    /** Jobs visible right now (no memory). */
    visibleListings() {
      const ex = this.extractor();
      let jobs = [];
      try {
        jobs = ex.listings ? ex.listings() : [];
      } catch (_) {
        jobs = [];
      }
      if (!jobs.length && ex !== generic) jobs = generic.listings();
      const src = (this.portal() || { id: 'generic' }).id;
      return jobs.map((j) => Object.assign(j, { source: src }));
    },
    /**
     * Every job seen on this results page so far, in order. Infinite-scroll feeds
     * (Jobright, LinkedIn, Indeed, Wellfound) load more as you scroll and often
     * remove cards that scrolled away, so we remember what we've seen until the
     * search itself changes (clicking a card that only changes ?currentJobId= keeps it).
     */
    listings() {
      const key = pageKey();
      if (key !== seen.key) {
        seen.key = key;
        seen.map = new Map();
      }
      for (const j of this.visibleListings()) {
        const k = j.url || j.jobId || j.title + '|' + j.company;
        if (!k) continue;
        const prev = seen.map.get(k);
        seen.map.set(k, prev ? Object.assign(prev, Object.fromEntries(Object.entries(j).filter(([, v]) => v))) : j);
      }
      const all = [...seen.map.values()].slice(0, 500);
      return JC.applyLinks ? all.map((j) => JC.applyLinks.merge(j)) : all;
    },
    /** Scroll the results list (and click "Show more") to load more jobs, collecting as it goes. */
    async loadMore(opts) {
      const rounds = Math.min((opts && opts.rounds) || 6, 20);
      const before = this.listings().length;
      let stale = 0;
      for (let i = 0; i < rounds && stale < 3; i++) {
        const n = this.listings().length;
        const more = findButton(/^(show|load|see|view) more( jobs| results| positions)?$|^more jobs$|^next$/i);
        if (more && i % 2 === 1) more.click();
        else {
          // Jump to the bottom: infinite feeds load the next batch when the end of the list is reached.
          const box = scrollBox();
          if (box === document.scrollingElement || box === document.documentElement) window.scrollTo(0, document.documentElement.scrollHeight);
          else box.scrollTop = box.scrollHeight;
        }
        await new Promise((r) => setTimeout(r, 900));
        stale = this.listings().length > n ? 0 : stale + 1;
      }
      const jobs = this.listings();
      return { jobs, added: jobs.length - before };
    },
    job() {
      const ex = this.extractor();
      let j = null;
      try {
        j = ex.job ? ex.job() : null;
      } catch (_) {
        j = null;
      }
      j = enrich(j) || (ex !== generic ? generic.job() : null);
      if (j) {
        j.source = (this.portal() || { id: 'generic' }).id;
        j.apply = applyLink();
        if (!j.description) j.description = '';
      }
      return j;
    },
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
