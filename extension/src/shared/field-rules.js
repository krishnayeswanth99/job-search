/*
 * Job Copilot: field classification rules (pure logic, no DOM).
 *
 *   classifyField({ label, name, id, placeholder, autocomplete, automationId, type, tag })
 *     -> { key, confidence } | null
 *   valueForKey(profile, key) -> string
 *   chooseOption(options, desired) -> index | -1
 *   matchSavedAnswer(label, answers) -> answer | null
 *
 * Unit-tested in tests/unit/field-rules.test.mjs.
 */
(function (root) {
  const JC = (root.JC = root.JC || {});

  /** Labels longer than this are treated as free-form questions: only rules flagged `q` apply. */
  const LONG_LABEL = 70;

  // Order matters: more specific rules first.
  const RULES = [
    // The date you sign or submit the form on (Workday Self Identify "Date", "Date signed"): today.
    // Must come before consent, which also matches "signature".
    { key: 'todayDate', re: /\b(date (signed|of signature|completed)|signed on|signature date|today'?s date|current date|date signed on)\b/ },
    // Typed sign-offs / e-signatures attest the form is true: the user's call, like consent boxes.
    { key: 'consent', re: /\b(sign[- ]?off|e-?signature|electronic signature|digital signature|signature)\b/, q: true },
    { key: 'consent', re: /\b(i (hereby )?(agree|acknowledge|consent|certify|confirm|attest|understand)|terms (of|and) (use|service|conditions)|privacy (policy|notice)|gdpr|data processing)\b/, q: true },
    { key: 'resume', re: /\b(resume|résumé|cv|curriculum vitae)\b/, fileOnly: true, q: true },
    // "How do you want to give us your resume?" choices (Taleo "Resume Upload Selection", "Select the
    // resume file to upload", "Apply with: LinkedIn / Upload / Manually"): pick uploading a file.
    { key: 'resumeSource', re: /\b((resume|cv) (upload )?(selection|source|options?|method)|resume upload|select the (resume |cv )?file to upload|how (would|do) you (like|want) to (apply|submit|provide|share|add) (your )?(resume|cv|application|profile)|upload (method|source|from)|import (your )?(resume|profile) from)\b/, choiceOnly: true, q: true },
    { key: 'coverLetter', re: /\bcover ?letter\b/, fileOnly: true, q: true },
    // A cover letter typed into a box (not uploaded): the approved draft's letter.
    { key: 'coverLetterText', re: /\b(cover ?letter|letter of (motivation|interest)|motivation(al)? letter)\b/, textOnly: true, q: true },
    { key: 'email', re: /\be-?mail\b/ },
    // "How do you pronounce your name?" is a free-text question, not the name itself.
    { key: 'skip', re: /\bpronounc/, q: true },
    // Name parts that aren't first/last. Workday ids ("legalName--middleName") also contain
    // "legal name", which would otherwise read as the full name.
    { key: 'middleName', re: /\b(middle (name|initial)s?|second name)\b/ },
    { key: 'skip', re: /\b(name )?(prefix|suffix|salutation|honorific)\b|^(mr ?\/ ?ms)$|\blegal name title\b|\blocal (given|family|first|last)? ?name\b|\bname in local script\b/ },
    { key: 'preferredName', re: /\b(preferred (first )?name|nick ?name|name you go by)\b/ },
    { key: 'pronouns', re: /\bpronouns?\b/, q: true },
    { key: 'firstName', re: /\b(first|given|fore) ?name\b|\bfname\b/ },
    { key: 'lastName', re: /\b(last|family|sur) ?name\b|\blname\b/ },
    { key: 'phoneCountryCode', re: /\b((phone )?country (phone )?code|dial(ing)? code|calling code)\b/ },
    // Phone type next to the number (iCIMS "Type", Workday "Phone Device Type"): Mobile.
    { key: 'phoneType', re: /\b(phone (device )?type|device type|phone number type|type of phone)\b|\bphone\b.*\btype\b/ },
    { key: 'skip', re: /\b(extension|ext)\b/ },
    // Former-employee ID questions: only for people who worked there; left empty, never flagged.
    { key: 'formerEmployeeId', re: /\b(previous|former|prior|past) [a-z0-9 ]{0,30}(employee|worker|associate) (id|number|#)\b|\bemployee (id|number) \(if applicable\)/, q: true },
    { key: 'phone', re: /\b(phone|mobile|cell|telephone|tel)\b/ },
    { key: 'linkedin', re: /\blinked ?in\b/, q: true },
    { key: 'github', re: /\bgit ?hub\b/, q: true },
    { key: 'twitter', re: /\b(twitter|x\.com)\b/ },
    { key: 'portfolio', re: /\b(portfolio|dribbble|behance)\b/, q: true },
    { key: 'website', re: /\b(website|personal (site|url|page)|blog|url)\b/ },
    { key: 'address2', re: /\b(address (line )?2|apt|apartment|suite|unit)\b/ },
    { key: 'address1', re: /\b(street|address (line )?1|mailing address|home address|^address)\b|^address$/ },
    { key: 'postalCode', re: /\b(zip|postal|post ?code|pin ?code)\b/ },
    { key: 'city', re: /\b(city|town)\b/ },
    // "Country/Region of Residence" is the country, not a state: country first.
    { key: 'country', re: /\bcountry\b/ },
    { key: 'state', re: /\b(state|province|county)\b/ },
    { key: 'location', re: /\b(location|where are you (based|located)|current(ly)? (located|based))\b/ },
    { key: 'requiresSponsorship', re: /\b(sponsor(ship)?|visa|h-?1b|work permit status)\b/, q: true },
    { key: 'authorizedToWork', re: /\b((legally )?(authori[sz]ed|eligible|permitted) to work|work authori[sz]ation|right to work|lawfully)\b/, q: true },
    { key: 'over18', re: /\b((18|eighteen) (years|yrs)|at least 18|over 18|legal (working )?age)\b/, q: true },
    { key: 'willingToRelocate', re: /\brelocat/, q: true },
    { key: 'securityClearance', re: /\bclearance\b/, q: true },
    { key: 'yearsExperience', re: /\b(years? of (relevant |professional |total |work )?experience|how many years)\b/, q: true },
    // Current/previous pay is never filled from desired pay (and some places ban asking).
    { key: 'currentPay', re: /\b((current|present|previous|last|existing|most recent) (base |annual |hourly )?(salary|compensation|ctc|pay|rate|wage)|salary history)\b/, q: true },
    // Any pay question. classifyField() then decides the period (see payPeriod) and maps it to
    // desiredSalary (annual), desiredHourlyRate, or desiredPay (period unclear / monthly / daily).
    { key: 'pay', re: /\b(salary|salaries|compensation|remuneration|wages?|ctc|lpa|(desired|expected|target|minimum) pay|pay (expectations?|range|rate)|(hourly|day|daily|bill|billing) rate|rate per (hour|day))\b/, q: true },
    { key: 'noticePeriod', re: /\bnotice period\b/, q: true },
    { key: 'earliestStartDate', re: /\b(start date|when can you start|available to start|earliest (start|availability)|date available)\b/, q: true },
    { key: 'timeZone', re: /\btime ?zone\b/ },
    { key: 'howDidYouHear', re: /^(source|candidate source|job source|recruiting source|referral source)$/ },
    { key: 'howDidYouHear', re: /\b(how did you (first )?(hear|find|learn|come across|discover)|where did you (hear|find|learn)|(referral|application|candidate) source|source of (application|referral)|how you heard)\b/, q: true },
    { key: 'school', re: /\b(school|university|college|institution)\b/ },
    { key: 'degree', re: /\bdegree\b/ },
    { key: 'fieldOfStudy', re: /\b(field of study|major|discipline|area of study|specialization)\b/ },
    { key: 'graduationYear', re: /\b(graduation|grad (year|date)|year of (graduation|completion))\b/ },
    { key: 'gpa', re: /\b(gpa|grade point)\b/ },
    { key: 'currentCompany', re: /\b(current|most recent|present|latest) (company|employer|organi[sz]ation)\b|^(company|employer)( name)?$/ },
    { key: 'currentTitle', re: /\b(current|most recent|present|latest) (job )?(title|role|position|designation)\b|^(job )?title$/ },
    { key: 'citizenship', re: /\bcitizenship\b/ },
    { key: 'remotePreference', re: /\b(work arrangement|remote preference|work (location|setting) preference)\b/ },
    { key: 'fullName', re: /\b(full|legal|your|candidate|applicant) name\b|^name$/ },
  ];

  const AUTOCOMPLETE = {
    'given-name': 'firstName',
    'family-name': 'lastName',
    name: 'fullName',
    nickname: 'preferredName',
    email: 'email',
    tel: 'phone',
    'tel-national': 'phone',
    'tel-country-code': 'phoneCountryCode',
    'street-address': 'address1',
    'address-line1': 'address1',
    'address-line2': 'address2',
    'address-level2': 'city',
    'address-level1': 'state',
    'postal-code': 'postalCode',
    country: 'country',
    'country-name': 'country',
    organization: 'currentCompany',
    'organization-title': 'currentTitle',
    url: 'website',
  };

  // Pay period signals, checked in this order against label + placeholder + attributes + options.
  const PERIODS = [
    ['hourly', /\b(hourly|per hour|an hour|hour rate|rate per hour|bill(ing)? rate|pay rate|wages?)\b|\/\s*h(ou)?r\b|\bp\/?h\b/],
    ['daily', /\b(daily|per day|a day|day rate)\b|\/\s*day\b/],
    ['monthly', /\b(monthly|per month|a month|pcm)\b|\/\s*mo(nth)?\b/],
    ['annual', /\b(annual(ly|ised|ized)?|per (year|annum)|a year|yearly|p\.a\.?|base salary|ctc|lpa|salary|salaries)\b|\/\s*(yr|year)\b/],
  ];

  function payPeriod(text) {
    for (const [period, re] of PERIODS) if (re.test(text)) return period;
    return 'unknown';
  }

  /**
   * The browser's time zone as one value with alternatives ("America/New_York | Eastern | GMT-05:00 | …"):
   * chooseOption tries the first; autofill tries each in turn (time-zone lists vary a lot by site).
   */
  function timeZoneGuess() {
    let iana = '';
    try {
      iana = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch (_) {
      return '';
    }
    return iana;
  }
  function timeZoneCandidates(iana, offsetMin) {
    if (!iana) return [];
    const out = [iana, iana.split('/').pop().replace(/_/g, ' ')];
    const US = { 'America/New_York': 'Eastern', 'America/Detroit': 'Eastern', 'America/Chicago': 'Central', 'America/Denver': 'Mountain', 'America/Phoenix': 'Arizona', 'America/Los_Angeles': 'Pacific', 'America/Anchorage': 'Alaska', 'Pacific/Honolulu': 'Hawaii' };
    if (US[iana]) out.push(US[iana] + ' Time', US[iana]);
    if (iana === 'Asia/Kolkata' || iana === 'Asia/Calcutta') out.push('India Standard Time', 'IST', 'Chennai', 'Mumbai', 'New Delhi');
    if (iana === 'Europe/London') out.push('London', 'GMT', 'Greenwich Mean Time');
    if (typeof offsetMin === 'number') {
      const sign = offsetMin <= 0 ? '+' : '-';
      const abs = Math.abs(offsetMin);
      const hh = String(Math.floor(abs / 60)).padStart(2, '0');
      const mm = String(abs % 60).padStart(2, '0');
      out.push(`GMT${sign}${hh}:${mm}`, `UTC${sign}${hh}:${mm}`, `GMT${sign}${Number(hh)}`, `UTC${sign}${Number(hh)}`);
    }
    return out;
  }

  /** Profile key -> [section, field]. Keys not listed here are computed in valueForKey. */
  const KEY_PATH = {};
  for (const s of JC.PROFILE_SECTIONS || []) for (const [f] of s.fields) KEY_PATH[f] = [s.id, f];

  /** "legalNameSection_firstName" -> "legal name section first name" */
  function humanize(s) {
    return String(s || '')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/[_\-.[\]]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function norm(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/[*✱:?()"]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** 'Month' | 'Day' | 'Year' when the field is one box of a split date, else null. */
  function datePart(label, attrs) {
    const m = /^(mm|month|dd|day|yyyy|yy|year)$/.exec(label) || attrs.map((a) => /\bdate ?section ?(month|day|year)\b/.exec(a)).find(Boolean);
    if (!m) return null;
    const w = m[1];
    return /^m/.test(w) ? 'Month' : /^d/.test(w) ? 'Day' : 'Year';
  }

  const CHOICE_TYPES = ['radio', 'select', 'select-one', 'listbox', 'checkbox'];
  const UPLOAD_OPT = /\b(upload|attach|browse|(my |from (my )?)(computer|device|desktop|files?)|local (file|drive))\b/;
  const OTHER_SOURCE = /\b(linked ?in|indeed|dropbox|google drive|one ?drive|box\.com|icloud|seek|manual(ly)?|no thanks|skip|later|don'?t|do not|without|paste|type|copy)\b/;

  /** Keep identity questions distinct from location and ordinary profile fields. */
  function identityKey(label) {
    const q = norm(label);
    const predicate = /^(?:are|do|did|does|would|can|have|were|is) (?:you|your)\b/.test(q);
    const categorical = /\b(which|what|following|select|choose)\b/.test(q);
    const orientation = /\b(sexual orientations?|sexuality|sexual preference|sexually identify)\b/.test(q);
    const race = /\b(races?|racial|ethnicit(y|ies)|ethnic|ancestry|heritage)\b/.test(q);
    const hispanic = /\b(hispanic|latin[oax]|latine)\b/.test(q);
    const gender = /\b(gender|sex)\b/.test(q);
    if (orientation && (race || gender || /\btransgender\b/.test(q))) return 'identityQuestion';
    if (orientation) return predicate && !categorical ? 'identityQuestion' : 'sexualOrientation';
    if (/\b(lgbtq?\+?|lgbtiq?\+?)\b/.test(q)) return 'identityQuestion';
    if (predicate && hispanic && !/\b(not hispanic|non[- ]hispanic)\b/.test(q)) return 'hispanicLatino';
    if (race) return predicate && !categorical ? 'identityQuestion' : 'race';
    if (hispanic) return 'hispanicLatino';
    if (predicate && /\b(gay|lesbian|bisexual|heterosexual|homosexual|asexual|pansexual|straight)\b/.test(q)) return 'identityQuestion';
    if (predicate && /\b(men|women|male|female|non[- ]?binary)\b/.test(q) && !gender) return 'identityQuestion';
    if (/\b(gender identity.*(matches|differs|same as)|gender.*sex assigned at birth|cisgender)\b/.test(q)) return 'identityQuestion';
    if (/\b((sex|gender) (?:were you |was )?assigned at birth|birth sex|biological sex|sex at birth)\b/.test(q)) return 'sexAtBirth';
    if (/\b(legal (sex|gender)|(sex|gender) (on|(?:as )?listed on) (your )?(passport|id|legal documents))\b/.test(q)) return 'legalSex';
    if (/\b(transgender|trans experience)\b/.test(q)) return 'transgender';
    if (gender) return 'gender';
    if (/\bveteran\b|\b(military|armed forces) (status|service)\b/.test(q)) return 'veteran';
    if (/\bdisabilit/.test(q)) return 'disability';
    if (/\bpronouns?\b/.test(q)) return 'pronouns';
    if (/\b(national origin|(country|region|place) of (origin|birth)|birth region|where were you born|where are you originally from)\b/.test(q)) return 'originRegion';
    return null;
  }

  const IDENTITY_KEYS = new Set(['gender', 'sexAtBirth', 'legalSex', 'identityQuestion', 'transgender', 'race', 'hispanicLatino', 'veteran', 'disability', 'sexualOrientation', 'pronouns', 'originRegion']);
  function isIdentityField(key, label) {
    return IDENTITY_KEYS.has(key) || !!identityKey(label);
  }

  function regionFieldKey(text, optionsText, type) {
    const q = norm(text);
    if (!CHOICE_TYPES.includes(type) && q.length > LONG_LABEL) return null;
    const region = /\bregion\b/.test(q);
    if (!region && !/\b(country|location|residence|based|located)\b/.test(q)) return null;
    const geographicOptions = CHOICE_TYPES.includes(type) && optionsText.split('|').some(isGeographicCategory);
    if (!region && !(geographicOptions && /\b(country|location|residence|based|located)\b/.test(q))) return null;
    if (CHOICE_TYPES.includes(type) && /\b(african american|caucasian|hispanic|ethnicity)\b/.test(norm(optionsText))) return 'race';
    const geographicLabels = optionsText.split('|').map(norm).filter((s) => canonicalRegion(s));
    if (geographicLabels.length && geographicLabels.every((s) => /\b(asian|african|european|american|middle eastern)$/.test(s)) && !/\b(residence|located|based|live|current)\b/.test(q)) return 'race';
    if (/\b(origin|birth|ancestry|heritage|nationality|citizenship)\b/.test(q)) return 'originRegion';
    if (/\b(preferred|preference|desired|interested|apply|applying|relocat\w*|job|role|office)\b/.test(q)) return 'preferredRegion';
    if (/\b(previous|former|worked|experience|operate|market|coverage|authorized|authorised)\b/.test(q)) return 'regionQuestion';
    if (/\b(country|state|province|county)\b/.test(q) && !geographicOptions) return null;
    return 'region';
  }

  /** Index of the "upload a file from my computer" option, or -1. */
  function chooseResumeSource(options) {
    const opts = (options || []).map((o, i) => ({ i, t: norm(o.text || o.value || '') }));
    const ok = opts.filter((o) => o.t && !OTHER_SOURCE.test(o.t));
    const m = ok.find((o) => UPLOAD_OPT.test(o.t)) || ok.find((o) => /\b(resume|cv)\b/.test(o.t));
    return m ? m.i : -1;
  }

  // ------------------------------------------------ experience questions answered from the resume
  // "Have you built and supported production software using Python or Java?" -> Yes when the
  // resume or skills name Python or Java. Never answers No: without evidence it's left for you.
  const EXPERIENCE_Q = /\b(have you|do you have|are you (familiar|experienced|proficient|comfortable)|(experience|expertise|proficien\w*) (with|in|using|of)|worked (with|on|in)|hands[- ]on|familiar with|proficient (in|with)|knowledge of|built|developed|used)\b/i;
  const NOT_TECH = new Set('have do does did are is can could will would you your we our us please if yes no i the a an and or of in on with using for to at as by any years year experience production software systems system application applications building built supported support team teams company role this that these those currently previous professional work working environment environments services service tools tool such like etc'.split(' '));

  /** Technologies or skills a question asks about: capitalised terms (Python, AWS, C++) and known skills. */
  function experienceTerms(label, skills) {
    const text = String(label || '');
    const out = new Set();
    const known = String(skills || '')
      .split(/[,;\n|•]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 1 && s.length <= 40);
    for (const s of known) {
      const re = new RegExp('(^|[^a-z0-9+#])' + s.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^a-z0-9+#])', 'i');
      if (re.test(text)) out.add(s);
    }
    const toks = text.match(/[A-Za-z][A-Za-z0-9+#.\-]*[A-Za-z0-9+#]|\b[A-Z]\b[+#]*/g) || [];
    toks.forEach((t, i) => {
      if (i === 0 || NOT_TECH.has(t.toLowerCase())) return;
      if (/[A-Z]/.test(t) || /[+#]/.test(t) || /\.js$/i.test(t)) out.add(t.replace(/\.$/, ''));
    });
    return [...out];
  }

  /**
   * 'Yes' when a yes/no experience question names technologies the resume (or skills) shows,
   * else null. "X or Y" needs one of them, "X and Y" needs all.
   */
  function evidenceAnswer(label, resumeText, skills) {
    const q = String(label || '');
    if (!EXPERIENCE_Q.test(q) || q.length > 300) return null;
    // Employment / relationship questions name a company, not a skill.
    if (/\b((worked|been employed|employed) (for|at|by)|relatives?|family|friends?|referr|previously (applied|interviewed)|current(ly)? employ|former employee|this company|our company)\b/i.test(q)) return null;
    const terms = experienceTerms(q, skills);
    if (!terms.length) return null;
    const hay = ' ' + String(resumeText || '') + ' ' + String(skills || '') + ' ';
    const has = (t) => new RegExp('(^|[^A-Za-z0-9+#])' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^A-Za-z0-9+#])', 'i').test(hay);
    const needAll = /\band\b/i.test(q) && !/\bor\b/i.test(q) && terms.length > 1;
    const found = terms.filter(has);
    return (needAll ? found.length === terms.length : found.length > 0) ? 'Yes' : null;
  }

  // ------------------------------------------- "Have you ever worked at <Company>?" from the resume
  const LEGAL = /\b(inc|incorporated|corp|corporation|co|company|ltd|limited|llc|llp|plc|gmbh|ag|sa|bv|pvt|private|group|holdings|technologies|technology)\b\.?/gi;
  const companyKey = (s) => String(s || '').replace(/&/g, ' and ').replace(LEGAL, ' ').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

  /** The company a "have you worked at X" question names, or '' (also '' for "this company" / "us"). */
  function formerEmployerOf(label) {
    const q = String(label || '').replace(/\s+/g, ' ');
    const m =
      q.match(/\b(?:ever|previously|formerly|currently|before|in the past)?\s*(?:worked|been employed|employed|interned|been an? (?:employee|intern|contractor|worker)|been (?:a )?(?:regular|contingent)[^?]{0,40}?)\s+(?:at|for|by)\s+(.+?)(?=\s+(?:as|in any|in a|either|or any|including|\(|,|before|previously|at any)\b|[?(,.]|$)/i) ||
      q.match(/\b(?:current|former|previous|past)\s+(?:employee|intern|contractor|worker)s?\s+(?:of|at)\s+(.+?)(?=\s+(?:as|or|\(|,)\b|[?(,.]|$)/i);
    if (!m) return '';
    const name = m[1].trim().replace(/^the\s+/i, '');
    if (!name || /^(this|our|the) (company|organi[sz]ation|firm|employer)$|^(us|we|here|any of|one of)\b/i.test(name) || name.length > 60) return '';
    return name;
  }

  /**
   * "Have you ever worked at Applied Materials (as an employee, contractor, intern…)?" -> 'Yes' if
   * the resume names that company, 'No' if it doesn't. Needs a real resume (not just a few lines).
   */
  function formerEmployerAnswer(label, resumeText) {
    const name = formerEmployerOf(label);
    const text = String(resumeText || '');
    if (!name || text.length < 400) return null;
    const k = companyKey(name);
    if (!k || k.length < 3) return null;
    return (' ' + companyKey(text) + ' ').includes(' ' + k + ' ') ? 'Yes' : 'No';
  }

  // ------------------------------------------------------------ country phone codes
  // One code, several countries (+1 US/Canada/Caribbean, +7 Russia/Kazakhstan, +44 UK/Jersey…): pick
  // the option with the right code AND the right country; without a country, the main one.
  const MAIN_FOR_CODE = { 1: 'united states', 7: 'russia', 44: 'united kingdom', 61: 'australia', 47: 'norway', 39: 'italy', 358: 'finland', 262: 'reunion', 590: 'guadeloupe', 599: 'curacao', 212: 'morocco', 64: 'new zealand', 34: 'spain', 33: 'france', 41: 'switzerland', 46: 'sweden', 45: 'denmark' };
  const COUNTRY_CODE = { 'united states': 1, usa: 1, us: 1, canada: 1, india: 91, 'united kingdom': 44, uk: 44, australia: 61, germany: 49, france: 33, singapore: 65, 'united arab emirates': 971, ireland: 353, netherlands: 31, china: 86, japan: 81, mexico: 52, brazil: 55 };
  const codeOf = (s) => {
    const m = String(s || '').match(/\+\s?(\d{1,4})\b|\(\s*(\d{1,4})\s*\)/);
    return m ? Number(m[1] || m[2]) : null;
  };

  /** The applicant's dialing code as a number: profile code, else the phone's +NN, else the country's. */
  function dialCode(profile) {
    const p = (profile && profile.personal) || {};
    return codeOf(p.phoneCountryCode && /^\d+$/.test(String(p.phoneCountryCode).trim()) ? '+' + p.phoneCountryCode : p.phoneCountryCode) || codeOf(String(p.phone || '').match(/^\s*\+\s?\d{1,4}/) || '') || COUNTRY_CODE[norm(p.country)] || null;
  }

  function choosePhoneCode(options, code, country) {
    const want = typeof code === 'number' ? code : codeOf(code);
    const opts = (options || []).map((o, i) => ({ i, t: norm(o.text || ''), c: codeOf(o.text) || codeOf(o.value) }));
    const same = want ? opts.filter((o) => o.c === want) : [];
    const names = country ? aliases(norm(country)) : [];
    const byCountry = (list) => list.find((o) => names.some((n) => n.length > 1 && new RegExp('\\b' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b').test(o.t)));
    const hit = byCountry(same) || (same.length === 1 ? same[0] : null) || same.find((o) => MAIN_FOR_CODE[want] && o.t.includes(MAIN_FOR_CODE[want])) || same[0] || (!want && byCountry(opts));
    return hit ? hit.i : -1;
  }

  // ---------------------------------------------- "Do you have 3+ years of X experience?" from history
  const WORD_NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  const ymIdx = (ym, now) => {
    const m = /^(\d{4})-(\d{2})/.exec(ym || '');
    return m ? Number(m[1]) * 12 + Number(m[2]) - 1 : null;
  };

  /** Months covered by intervals [start, end) with overlaps counted once. */
  function mergedMonths(iv) {
    const s = iv.filter((x) => x[0] !== null && x[1] !== null && x[1] > x[0]).sort((a, b) => a[0] - b[0]);
    let total = 0;
    let cur = null;
    for (const [a, b] of s) {
      if (!cur) cur = [a, b];
      else if (a <= cur[1]) cur[1] = Math.max(cur[1], b);
      else {
        total += cur[1] - cur[0];
        cur = [a, b];
      }
    }
    if (cur) total += cur[1] - cur[0];
    return total;
  }

  /** Each job's [start, end) in months, plus its text (title, bullets, details). */
  function jobSpans(profile, now) {
    const d = now && typeof now.getFullYear === 'function' ? now : new Date();
    const nowIdx = d.getFullYear() * 12 + d.getMonth() + 1;
    return ((profile && profile.experience) || []).map((e) => ({
      span: [ymIdx(e.start), e.current || !e.end ? nowIdx : ymIdx(e.end) === null ? null : ymIdx(e.end) + 1],
      text: [e.title, e.description, e.details].join(' ').toLowerCase(),
      title: String(e.title || '').toLowerCase(),
    }));
  }

  /**
   * "Do you have 2+ years of data scientist experience?" -> 'Yes' when the jobs whose title,
   * bullets or details mention it add up to N years; 'No' when all your work history together is
   * under N years; otherwise null (left for the AI or you). Internships count like other jobs.
   */
  // Same thing, different words: "ML" counts as "machine learning".
  const SYNONYMS = [
    ['machine learning', 'ml', 'machine-learning'],
    ['artificial intelligence', 'ai'],
    ['natural language processing', 'nlp'],
    ['deep learning', 'neural network', 'dl'],
    ['computer vision', 'cv', 'image recognition'],
    ['data scientist', 'data science'],
    ['statistical modeling', 'statistical modelling', 'statistics', 'statistical', 'econometrics'],
    ['data analysis', 'data analytics', 'analytics', 'data analyst'],
    ['software engineering', 'software engineer', 'software development', 'software developer'],
  ];

  function yearsAnswer(label, profile, now) {
    const d = yearsDetail(label, profile, now);
    return d ? d.answer : null;
  }

  /** The numbers behind yearsAnswer: { n, terms, years, total, answer } or null if not a years question. */
  function yearsDetail(label, profile, now) {
    const q = String(label || '').toLowerCase();
    const m = q.match(/(\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten)\s*\+?\s*(?:or more |plus |\(\d+\)\s*)?years?/) || q.match(/(?:at least|minimum of|more than|over)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+years?/);
    if (!m || !/\b(do|have|are|did|would)\b/.test(q)) return null;
    const n = WORD_NUM[m[1]] || Number(m[1]);
    if (!n || n > 40) return null;
    const jobs = jobSpans(profile, now);
    const totalYears = jobs.length ? mergedMonths(jobs.map((j) => j.span)) / 12 : Number((profile && profile.work && profile.work.yearsExperience) || NaN);
    if (!(totalYears >= 0)) return null;
    // What the years are of: "years of <topic> experience" / "years of experience (in|with) <topic>".
    const after = q.slice(q.indexOf(m[0]) + m[0].length);
    let topic = (after.match(/^\s*(?:of\s+)?(?:professional\s+|relevant\s+|hands-on\s+|industry\s+)?(.*?)\s*(?:work\s+)?experience\b/) || [])[1] || '';
    if (!topic || /^(work|professional|relevant|total|industry)?$/.test(topic.trim())) topic = (after.match(/experience\s+(?:in|with|as|using|doing)\s+(?:an?\s+|the\s+)?([^?.,;]+)/) || [])[1] || '';
    const terms = topic
      .split(/\/|,|\bor\b|\band\b|\(|\)/)
      .map((t) => t.replace(/[^a-z0-9+#. -]/g, ' ').replace(/\s+/g, ' ').trim().split(' ').slice(0, 3).join(' '))
      .filter((t) => t.length >= 2 && !/^(the|a|an|in|of|with|tools?|techniques?|role|roles|position)$/.test(t));
    if (!terms.length) return { n, terms, years: totalYears, total: totalYears, answer: totalYears >= n ? 'Yes' : jobs.length ? 'No' : null };
    const stem = (w) => w.replace(/(ists?|ists|ing|ics|ic|al|s)$/, '');
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const alts = (t) => {
      const out = [t];
      for (const g of SYNONYMS) if (g.some((x) => t === x || t.startsWith(x + ' ') || t.includes(x))) out.push(...g);
      return [...new Set(out)];
    };
    const mentions = (text, t) =>
      alts(t).some((a) => {
        if (a.length <= 3) return new RegExp('(^|[^a-z])' + esc(a) + '($|[^a-z])').test(text); // "ml", "ai", "nlp": whole words
        if (text.includes(a)) return true;
        const words = a.split(' ').map(stem).filter((w) => w.length >= 3);
        return words.length > 1 && words.every((w) => text.includes(w));
      });
    const relevant = jobs.filter((j) => terms.some((t) => mentions(j.text, t)));
    const years = mergedMonths(relevant.map((j) => j.span)) / 12;
    return { n, terms, years, total: totalYears, answer: years >= n ? 'Yes' : totalYears < n ? 'No' : null };
  }

  /**
   * Ways a degree is offered in dropdowns: "M.S." -> ["M.S.", "Master of Science", "Master's Degree",
   * "Masters", "Master"…]. The degree as written comes first.
   */
  function degreeCandidates(degree) {
    const d = String(degree || '').trim();
    const n = d.toLowerCase().replace(/[.\s']/g, '');
    const out = [d];
    const add = (...xs) => xs.forEach((x) => out.includes(x) || out.push(x));
    if (/^(phd|dphil|doctor|doctorate|doctoral)/.test(n) || /doctor/.test(n)) add('Doctorate', "Doctorate Degree", 'Doctoral Degree', 'PhD', 'Ph.D.', 'Doctor of Philosophy');
    else if (/^(mba|masterofbusiness)/.test(n)) add('MBA', 'Master of Business Administration', "Master's Degree", 'Masters', 'Master');
    else if (/^(ms|msc|ma|meng|mtech|me|mca|mphil|mfa|mps|master)/.test(n)) {
      if (/^(ms|msc|masterofscience)/.test(n)) add('Master of Science', 'MS', 'M.S.');
      if (/^(ma|masterofarts)/.test(n)) add('Master of Arts', 'MA', 'M.A.');
      if (/^(meng|me|mtech)/.test(n)) add('Master of Engineering', 'Master of Technology', 'M.Tech');
      add("Master's Degree", 'Masters Degree', 'Masters', 'Master', 'Graduate Degree', 'Postgraduate');
    } else if (/^(bs|bsc|ba|beng|btech|be|bca|bba|bcom|bachelor|ab|bfa|bachelors)/.test(n)) {
      if (/^(bs|bsc|bachelorofscience)/.test(n)) add('Bachelor of Science', 'BS', 'B.S.');
      if (/^(ba|ab|bachelorofarts)/.test(n)) add('Bachelor of Arts', 'BA', 'B.A.');
      if (/^(beng|btech|be|bachelorofengineering|bacheloroftechnology)/.test(n)) add('Bachelor of Engineering', 'Bachelor of Technology', 'B.Tech', 'B.E.');
      add("Bachelor's Degree", 'Bachelors Degree', 'Bachelors', 'Bachelor', 'Undergraduate Degree');
    } else if (/^(as|aa|associate)/.test(n)) add("Associate's Degree", 'Associate Degree', 'Associates');
    else if (/(highschool|ged|secondary|diploma)/.test(n)) add('High School Diploma', 'High School', 'GED', 'Diploma');
    return out.filter(Boolean);
  }

  /** "English (native), Hindi (fluent), Telugu" -> [{ language, native, level }] */
  function parseLanguages(text) {
    return String(text || '')
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 6)
      .map((s) => {
        const m = s.match(/^(.+?)\s*(?:\(([^)]*)\)|[-–:]\s*(.+))?$/);
        const language = (m ? m[1] : s).trim();
        const lvl = ((m && (m[2] || m[3])) || '').trim().toLowerCase();
        const native = /native|mother|first language/.test(lvl);
        const level = native ? 'native' : /fluent|full|bilingual|professional/.test(lvl) ? 'fluent' : /advanced|proficient/.test(lvl) ? 'advanced' : /intermediate|conversational|working/.test(lvl) ? 'intermediate' : /basic|beginner|elementary|limited/.test(lvl) ? 'beginner' : '';
        return { language, native, level };
      });
  }

  /** How proficiency levels are offered: "5 - Fluent", "Native", "Advanced"… best first. */
  function levelCandidates(level) {
    switch (level) {
      case 'native':
        return ['Native', 'Native or Bilingual', 'Fluent', 'Expert', 'Advanced'];
      case 'fluent':
        return ['Fluent', 'Full Professional', 'Native or Bilingual', 'Expert', 'Advanced'];
      case 'advanced':
        return ['Advanced', 'Professional Working', 'Proficient', 'Fluent'];
      case 'intermediate':
        return ['Intermediate', 'Conversational', 'Limited Working', 'Working'];
      case 'beginner':
        return ['Beginner', 'Elementary', 'Basic', 'Classroom Study'];
      default:
        return [];
    }
  }

  function classifyField(f) {
    const type = (f.type || '').toLowerCase();
    if (['hidden', 'submit', 'button', 'reset', 'image', 'password', 'search'].includes(type)) return null;
    // A choice whose options include uploading a resume and another way (LinkedIn, manually…).
    const ot = norm(f.optionsText);
    if (CHOICE_TYPES.includes(type) && ot && /\b(upload|attach)\b/.test(ot) && /\b(resume|cv|computer|device|file)\b/.test(ot) && OTHER_SOURCE.test(ot))
      return { key: 'resumeSource', confidence: 0.8, via: 'options' };

    const ac = String(f.autocomplete || '').toLowerCase().split(/\s+/).pop();
    const label = norm(f.label);
    if (ac && AUTOCOMPLETE[ac] && type !== 'file' && !identityKey(label) && !regionFieldKey(label, String(f.optionsText || ''), type)) return { key: AUTOCOMPLETE[ac], confidence: 0.95, via: 'autocomplete' };
    const attrs = [f.name, f.id, f.automationId, f.placeholder, f.ariaLabel].map(humanize).filter(Boolean);

    // One box of a split date (Workday's Month / Day / Year spin boxes). Only today's date (a
    // signature date) and a graduation year are filled; anything else (birth date, start date) is
    // left to the user. The box's id often names the whole section ("selfIdentifiedDisabilityData
    // --dateSignedOn-dateSectionMonth"), which must not make it look like the section's question.
    const part = datePart(label, attrs);
    if (part) {
      const all = [label, ...attrs].join(' | ');
      if (RULES[0].re.test(all)) return { key: 'today' + part, confidence: 0.85, via: 'date part' };
      if (part === 'Year' && /\bgraduat/.test(all)) return { key: 'graduationYear', confidence: 0.7, via: 'date part' };
      return null;
    }
    const payText = [label, norm(f.placeholder), ...attrs, norm(f.optionsText)].join(' | ');
    const isLong = label.length > LONG_LABEL;
    const isFile = type === 'file';

    // Try the visible label first (highest signal), then attribute-derived text.
    const candidates = [];
    if (label) candidates.push({ text: label, weight: 0.9, long: isLong });
    for (const a of attrs) candidates.push({ text: a, weight: 0.7, long: a.length > LONG_LABEL });

    for (const c of candidates) {
      const via = c.text === label ? 'label' : 'attribute';
      // Consent always wins. Identity labels take priority over geographic words in the same question.
      if (!isFile && RULES[0].re.test(c.text)) return { key: 'todayDate', confidence: c.weight, via };
      if (!isFile && (RULES[1].re.test(c.text) || RULES[2].re.test(c.text))) return { key: 'consent', confidence: c.weight, via };
      if (!isFile && !/\bpronounc/.test(c.text)) {
        let identity = identityKey(c.text);
        const optionKind = CHOICE_TYPES.includes(type) ? identityOptionKind(String(f.optionsText || '').split('|')) : null;
        if (optionKind && ((identity === 'hispanicLatino' && optionKind === 'race' && /\b(race|ethnicit)\b/.test(c.text)) || identity === 'identityQuestion' || (!identity && /\b(identify|identity|describ\w*|background|category|demographic|select one|choose one)\b/.test(c.text)))) identity = optionKind;
        if (identity === 'race' && !optionKind && /\b(hispanic|latin[oax]|latine)\b/.test(c.text) && ot.split('|').some((option) => /^(yes|no)\b/.test(option.trim()))) identity = 'hispanicLatino';
        if (identity === 'gender' && optionKind !== 'gender' && /^(have|do|did|are|were|would|can)\b/.test(c.text) && ot.split('|').some((option) => /^(yes|no)$/.test(option.trim()))) identity = 'identityQuestion';
        if (identity) return { key: identity, confidence: c.weight, via };
        const region = regionFieldKey(c.text, String(f.optionsText || ''), type);
        if (region) return { key: region, confidence: c.weight, via };
      }
      for (const r of RULES) {
        if (c.long && !r.q) continue;
        if (r.fileOnly && !isFile) continue;
        if (r.choiceOnly && !CHOICE_TYPES.includes(type)) continue;
        if (r.textOnly && !['textarea', 'text', ''].includes(type)) continue;
        if (isFile && !r.fileOnly) continue;
        if (r.re.test(c.text)) {
          if (r.key === 'skip') return null;
          if (r.key === 'pay') {
            const period = payPeriod(payText);
            const key = period === 'annual' ? 'desiredSalary' : period === 'hourly' ? 'desiredHourlyRate' : 'desiredPay';
            return { key, period, confidence: c.weight, via };
          }
          return { key: r.key, confidence: c.weight, via };
        }
      }
    }
    return null;
  }

  function get(profile, key) {
    const path = KEY_PATH[key];
    if (!path || !profile) return '';
    const sec = profile[path[0]] || {};
    const v = sec[path[1]];
    return v === undefined || v === null ? '' : String(v);
  }

  function valueForKey(profile, key, now) {
    if (!profile) return '';
    const p = profile.personal || {};
    const d = now && typeof now.getFullYear === 'function' ? now : new Date();
    const pad = (n) => String(n).padStart(2, '0');
    switch (key) {
      case 'todayDate': // US order; autofill uses YYYY-MM-DD for <input type=date>
        return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}`;
      case 'todayMonth':
        return pad(d.getMonth() + 1);
      case 'todayDay':
        return pad(d.getDate());
      case 'todayYear':
        return String(d.getFullYear());
      case 'fullName':
        return [p.firstName, p.lastName].filter(Boolean).join(' ');
      case 'location':
        return [p.city, p.state, p.country].filter(Boolean).join(', ');
      case 'region':
        return p.country || p.state || '';
      case 'howDidYouHear':
        return profile.howDidYouHear || '';
      case 'consent':
      case 'resume':
      case 'coverLetter':
      case 'desiredPay': // period unclear, monthly or daily: never guess or convert
      case 'currentPay':
      case 'formerEmployeeId':
        return '';
      case 'phoneType':
        return 'Mobile';
      case 'phoneCountryCode': {
        const c = dialCode(profile);
        return c ? '+' + c : '';
      }
      case 'coverLetterText': // from an approved tailored draft
        return profile.coverLetterText || '';
      case 'resumeSource': // which option: chooseResumeSource()
        return 'Upload';
      case 'timeZone':
        return timeZoneGuess();
      case 'howDidYouHearDetail':
        return profile.howDidYouHear || '';
      default: {
        const v = get(profile, key);
        // Diversity questions left empty in the profile: decline, never guess.
        if (!v && EEO_DEFAULT_DECLINE.has(key)) return JC.DECLINE || 'Decline to self-identify';
        return v;
      }
    }
  }
  const EEO_DEFAULT_DECLINE = new Set(['gender', 'race', 'hispanicLatino', 'veteran', 'disability', 'sexualOrientation', 'transgender', 'sexAtBirth', 'legalSex', 'identityQuestion', 'originRegion']);

  const YES = /^(yes|y|true|i am|i do|i have|i will|i can|i identify)\b(?!\s+not)/;
  const NO = /^(no|n|false|i am not|i'm not|i do not|i don't|i will not|i won't|not)\b/;
  const DECLINE_RE = /(decline|prefer not|not to (say|disclose|answer|self|respond|provide)|don'?t wish|do not wish|choose not|not wish|rather not|do not want|don'?t want|not specified|not disclosed|no answer|no response|skip this question|withhold)/;
  const PLACEHOLDER = /^(select|choose|please select|--|—|-|pick)/;

  const COUNTRY_ALIASES = [
    ['united states', 'united states of america', 'usa', 'us', 'u.s.', 'u.s.a.', 'america'],
    ['united kingdom', 'uk', 'great britain', 'britain', 'england'],
    ['india', 'bharat'],
    ['united arab emirates', 'uae'],
    ['south korea', 'korea, republic of', 'republic of korea', 'korea'],
  ];

  function aliases(v) {
    const n = norm(v);
    const group = COUNTRY_ALIASES.find((g) => g.includes(n));
    return group ? group : [n];
  }

  const semanticText = (s) => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

  // ISO country codes grouped by the UN M49 geographic classification. Common recruiter
  // categories (APAC, EMEA, LATAM) are included only where the location is clearly covered.
  // https://unstats.un.org/unsd/methodology/m49/overview/
  const GEO_GROUPS = [
    ['AF BD BT IN MV NP PK LK', 'south asia', 'asia', 'apac'],
    ['IR', 'south asia', 'middle east', 'asia', 'mena', 'emea'],
    ['BN KH ID LA MY MM PH SG TH TL VN', 'southeast asia', 'asia', 'apac'],
    ['CN HK MO JP KP KR MN TW', 'east asia', 'asia', 'apac'],
    ['KZ KG TJ TM UZ', 'central asia', 'asia'],
    ['AM AZ CY GE', 'west asia', 'asia', 'emea'],
    ['BH IQ IL JO KW LB OM PS QA SA SY TR AE YE', 'west asia', 'middle east', 'asia', 'mena', 'emea'],
    ['US CA BM GL PM', 'north america', 'americas'],
    ['BZ CR SV GT HN MX NI PA', 'central america', 'latin america', 'north america', 'americas'],
    ['AI AG AW BS BB BQ VG KY CU CW DM DO GD GP HT JM MQ MS PR BL KN LC MF SX VC TT TC VI', 'caribbean', 'latin america', 'north america', 'americas'],
    ['AR BO BR BV CL CO EC FK GF GY PY PE SR UY VE GS', 'south america', 'latin america', 'americas'],
    ['AX DK EE FI FO GG IS IE IM JE LV LT NO SJ SE GB', 'northern europe', 'europe', 'emea'],
    ['AT BE FR DE LI LU MC NL CH', 'western europe', 'europe', 'emea'],
    ['AL AD BA HR GI GR IT MT ME MK PT SM RS SI ES VA', 'southern europe', 'europe', 'emea'],
    ['BY BG CZ HU PL MD RO RU SK UA', 'eastern europe', 'europe', 'emea'],
    ['DZ EG LY MA SD TN EH', 'north africa', 'africa', 'mena', 'emea'],
    ['BJ BF CV CI GM GH GN GW LR ML MR NE NG SH SN SL TG', 'west africa', 'sub-saharan africa', 'africa', 'emea'],
    ['AO CM CF TD CG CD GQ GA ST', 'central africa', 'sub-saharan africa', 'africa', 'emea'],
    ['BI KM DJ ER ET TF IO KE MG MW MU YT MZ RE RW SC SO SS TZ UG ZM ZW', 'east africa', 'sub-saharan africa', 'africa', 'emea'],
    ['BW SZ LS NA ZA', 'southern africa', 'sub-saharan africa', 'africa', 'emea'],
    ['AU NZ NF CX CC HM', 'australia and new zealand', 'oceania', 'apac'],
    ['FJ NC PG SB VU', 'melanesia', 'pacific islands', 'oceania', 'apac'],
    ['GU KI MH FM NR MP PW UM', 'micronesia', 'pacific islands', 'oceania', 'apac'],
    ['AS CK PF NU PN WS TK TO TV WF', 'polynesia', 'pacific islands', 'oceania', 'apac'],
    ['AQ', 'antarctica'],
  ];
  const COUNTRY_REGIONS = new Map();
  for (const [codes, ...regions] of GEO_GROUPS) for (const code of codes.split(' ')) COUNTRY_REGIONS.set(code, regions);
  const REGION_ALIASES = {
    'south asia': ['Southern Asia', 'South Asia', 'South Asian'],
    'southeast asia': ['Southeast Asia', 'South East Asia', 'South-Eastern Asia', 'South East Asian', 'Southeast Asian', 'SEA'],
    'east asia': ['East Asia', 'Eastern Asia', 'East Asian'],
    'central asia': ['Central Asia', 'Central Asian'],
    'west asia': ['Western Asia', 'West Asia', 'West Asian'],
    asia: ['Asia', 'Asian'],
    apac: ['Asia Pacific', 'Asia-Pacific', 'APAC', 'Asia Pacific (APAC)', 'APAC (Asia Pacific)', 'Asia and Pacific'],
    'middle east': ['Middle East', 'Middle Eastern'],
    mena: ['MENA', 'Middle East and North Africa', 'Middle East & North Africa'],
    emea: ['EMEA', 'Europe Middle East and Africa', 'Europe, Middle East & Africa', 'Europe, Middle East and Africa'],
    'north america': ['North America', 'Northern America', 'North American', 'NAM'],
    'central america': ['Central America', 'Central American'],
    'south america': ['South America', 'South American'],
    'latin america': ['Latin America', 'LATAM', 'Latin America and the Caribbean', 'Latin America & Caribbean', 'LAC'],
    americas: ['Americas', 'North and South America', 'North & South America'],
    caribbean: ['Caribbean', 'The Caribbean'],
    europe: ['Europe', 'European'],
    'northern europe': ['Northern Europe', 'North Europe'],
    'southern europe': ['Southern Europe', 'South Europe'],
    'eastern europe': ['Eastern Europe', 'East Europe'],
    'western europe': ['Western Europe', 'West Europe'],
    africa: ['Africa', 'African'],
    'sub-saharan africa': ['Sub-Saharan Africa', 'Sub Saharan Africa', 'SSA'],
    'north africa': ['Northern Africa', 'North Africa'],
    'east africa': ['Eastern Africa', 'East Africa'],
    'west africa': ['Western Africa', 'West Africa'],
    'central africa': ['Central Africa', 'Middle Africa'],
    'southern africa': ['Southern Africa'],
    oceania: ['Oceania', 'Oceania and Pacific'],
    'pacific islands': ['Pacific Islands'],
    antarctica: ['Antarctica'],
    'australia and new zealand': ['Australia and New Zealand', 'Australia & New Zealand', 'ANZ', 'Australasia'],
    melanesia: ['Melanesia'], micronesia: ['Micronesia'], polynesia: ['Polynesia'],
  };
  const REGION_NAMES = new Map();
  for (const [key, names] of Object.entries(REGION_ALIASES)) {
    for (const name of [key, ...names]) REGION_NAMES.set(semanticText(name), key);
  }
  function canonicalRegion(value) {
    const text = semanticText(value);
    const exact = REGION_NAMES.get(text);
    if (exact) return exact;
    // Qualifiers such as "APAC (South Asia)" select a known subregion, but never silently
    // match exclusions or unrelated categories that happen to contain a region name.
    const chunks = String(value || '').split(/\s*[()–—]\s*|\s+-\s+/).map(semanticText).filter(Boolean);
    const keys = chunks.map((chunk) => REGION_NAMES.get(chunk));
    if (keys.length === 2 && keys.every(Boolean)) {
      if (regionParents(keys[0]).includes(keys[1])) return keys[0];
      if (regionParents(keys[1]).includes(keys[0])) return keys[1];
    }
    return null;
  }
  function regionParents(region) {
    const paths = [...COUNTRY_REGIONS.values()].filter((path) => path.includes(region));
    if (!paths.length) return [];
    return paths[0].slice(paths[0].indexOf(region) + 1).filter((parent) => paths.every((path) => path.includes(parent)));
  }
  // ISO 3166-1 alpha-3 to alpha-2 codes (UN M49 table, plus Taiwan's ISO code).
  const ISO3_COUNTRIES = {
    AND: 'AD', ARE: 'AE', AFG: 'AF', ATG: 'AG', AIA: 'AI', ALB: 'AL', ARM: 'AM', AGO: 'AO', ATA: 'AQ',
    ARG: 'AR', ASM: 'AS', AUT: 'AT', AUS: 'AU', ABW: 'AW', ALA: 'AX', AZE: 'AZ', BIH: 'BA', BRB: 'BB',
    BGD: 'BD', BEL: 'BE', BFA: 'BF', BGR: 'BG', BHR: 'BH', BDI: 'BI', BEN: 'BJ', BLM: 'BL', BMU: 'BM',
    BRN: 'BN', BOL: 'BO', BES: 'BQ', BRA: 'BR', BHS: 'BS', BTN: 'BT', BVT: 'BV', BWA: 'BW', BLR: 'BY',
    BLZ: 'BZ', CAN: 'CA', CCK: 'CC', COD: 'CD', CAF: 'CF', COG: 'CG', CHE: 'CH', CIV: 'CI', COK: 'CK',
    CHL: 'CL', CMR: 'CM', CHN: 'CN', COL: 'CO', CRI: 'CR', CUB: 'CU', CPV: 'CV', CUW: 'CW', CXR: 'CX',
    CYP: 'CY', CZE: 'CZ', DEU: 'DE', DJI: 'DJ', DNK: 'DK', DMA: 'DM', DOM: 'DO', DZA: 'DZ', ECU: 'EC',
    EST: 'EE', EGY: 'EG', ESH: 'EH', ERI: 'ER', ESP: 'ES', ETH: 'ET', FIN: 'FI', FJI: 'FJ', FLK: 'FK',
    FSM: 'FM', FRO: 'FO', FRA: 'FR', GAB: 'GA', GBR: 'GB', GRD: 'GD', GEO: 'GE', GUF: 'GF', GGY: 'GG',
    GHA: 'GH', GIB: 'GI', GRL: 'GL', GMB: 'GM', GIN: 'GN', GLP: 'GP', GNQ: 'GQ', GRC: 'GR', SGS: 'GS',
    GTM: 'GT', GUM: 'GU', GNB: 'GW', GUY: 'GY', HKG: 'HK', HMD: 'HM', HND: 'HN', HRV: 'HR', HTI: 'HT',
    HUN: 'HU', IDN: 'ID', IRL: 'IE', ISR: 'IL', IMN: 'IM', IND: 'IN', IOT: 'IO', IRQ: 'IQ', IRN: 'IR',
    ISL: 'IS', ITA: 'IT', JEY: 'JE', JAM: 'JM', JOR: 'JO', JPN: 'JP', KEN: 'KE', KGZ: 'KG', KHM: 'KH',
    KIR: 'KI', COM: 'KM', KNA: 'KN', PRK: 'KP', KOR: 'KR', KWT: 'KW', CYM: 'KY', KAZ: 'KZ', LAO: 'LA',
    LBN: 'LB', LCA: 'LC', LIE: 'LI', LKA: 'LK', LBR: 'LR', LSO: 'LS', LTU: 'LT', LUX: 'LU', LVA: 'LV',
    LBY: 'LY', MAR: 'MA', MCO: 'MC', MDA: 'MD', MNE: 'ME', MAF: 'MF', MDG: 'MG', MHL: 'MH', MKD: 'MK',
    MLI: 'ML', MMR: 'MM', MNG: 'MN', MAC: 'MO', MNP: 'MP', MTQ: 'MQ', MRT: 'MR', MSR: 'MS', MLT: 'MT',
    MUS: 'MU', MDV: 'MV', MWI: 'MW', MEX: 'MX', MYS: 'MY', MOZ: 'MZ', NAM: 'NA', NCL: 'NC', NER: 'NE',
    NFK: 'NF', NGA: 'NG', NIC: 'NI', NLD: 'NL', NOR: 'NO', NPL: 'NP', NRU: 'NR', NIU: 'NU', NZL: 'NZ',
    OMN: 'OM', PAN: 'PA', PER: 'PE', PYF: 'PF', PNG: 'PG', PHL: 'PH', PAK: 'PK', POL: 'PL', SPM: 'PM',
    PCN: 'PN', PRI: 'PR', PSE: 'PS', PRT: 'PT', PLW: 'PW', PRY: 'PY', QAT: 'QA', REU: 'RE', ROU: 'RO',
    SRB: 'RS', RUS: 'RU', RWA: 'RW', SAU: 'SA', SLB: 'SB', SYC: 'SC', SDN: 'SD', SWE: 'SE', SGP: 'SG',
    SHN: 'SH', SVN: 'SI', SJM: 'SJ', SVK: 'SK', SLE: 'SL', SMR: 'SM', SEN: 'SN', SOM: 'SO', SUR: 'SR',
    SSD: 'SS', STP: 'ST', SLV: 'SV', SXM: 'SX', SYR: 'SY', SWZ: 'SZ', TCA: 'TC', TCD: 'TD', ATF: 'TF',
    TGO: 'TG', THA: 'TH', TJK: 'TJ', TKL: 'TK', TLS: 'TL', TKM: 'TM', TUN: 'TN', TON: 'TO', TUR: 'TR',
    TTO: 'TT', TUV: 'TV', TWN: 'TW', TZA: 'TZ', UKR: 'UA', UGA: 'UG', UMI: 'UM', USA: 'US', URY: 'UY',
    UZB: 'UZ', VAT: 'VA', VCT: 'VC', VEN: 'VE', VGB: 'VG', VIR: 'VI', VNM: 'VN', VUT: 'VU', WLF: 'WF',
    WSM: 'WS', YEM: 'YE', MYT: 'YT', ZAF: 'ZA', ZMB: 'ZM', ZWE: 'ZW',
  };
  const COUNTRY_NAME_ALIASES = {
    'u s': 'US', 'u s a': 'US', 'united states of america': 'US', america: 'US',
    uk: 'GB', 'u k': 'GB', 'great britain': 'GB', britain: 'GB', england: 'GB', scotland: 'GB', wales: 'GB',
    bharat: 'IN', uae: 'AE', 'united arab emirates': 'AE', 'republic of korea': 'KR', 'korea republic of': 'KR',
    'viet nam': 'VN', 'russian federation': 'RU', 'czech republic': 'CZ', 'islamic republic of iran': 'IR',
    'united republic of tanzania': 'TZ', 'the philippines': 'PH', 'sri lanka': 'LK', 'hong kong sar': 'HK',
    'taiwan province of china': 'TW', 'people s republic of china': 'CN', 'republic of china': 'TW',
  };
  let countryNames;
  function countryCode(value) {
    const text = semanticText(value);
    if (!text) return null;
    const code = text.toUpperCase();
    if (COUNTRY_REGIONS.has(code)) return code;
    if (Object.hasOwn(ISO3_COUNTRIES, code)) return ISO3_COUNTRIES[code];
    if (Object.hasOwn(COUNTRY_NAME_ALIASES, text)) return COUNTRY_NAME_ALIASES[text];
    if (!countryNames) {
      countryNames = new Map();
      const locales = [...new Set(['en', ...((root.navigator && root.navigator.languages) || [])])];
      for (const locale of locales) {
        const names = new Intl.DisplayNames(locale, { type: 'region', fallback: 'none' });
        for (const code of COUNTRY_REGIONS.keys()) {
          const name = names.of(code);
          if (name && !countryNames.has(semanticText(name))) countryNames.set(semanticText(name), code);
        }
      }
    }
    if (countryNames.has(text)) return countryNames.get(text);
    const phone = String(value || '').match(/^(.*?)\s*\(?\+\d{1,4}\)?\s*$/);
    if (phone && phone[1].trim()) return countryCode(phone[1]);
    const coded = String(value || '').match(/^(.*?)\s*\(([A-Za-z]{2,3})\)\s*$/);
    if (coded) {
      const base = countryCode(coded[1]);
      if (base && base === countryCode(coded[2])) return base;
    }
    return null;
  }
  function regionPath(value) {
    const code = countryCode(value);
    if (code) return COUNTRY_REGIONS.get(code) || [];
    const region = canonicalRegion(value);
    return region ? [region, ...regionParents(region)] : [];
  }
  function regionSearchTerms(value) {
    const path = regionPath(value);
    return [...new Set([String(value || ''), ...path, ...path.flatMap((region) => REGION_ALIASES[region] || [])])].filter(Boolean);
  }
  const REGION_ADJECTIVE = /\b(asian|african|european|american|middle eastern)$/;

  function countriesInRegion(region) {
    return [...COUNTRY_REGIONS].filter(([, path]) => path.includes(region)).map(([code]) => code);
  }

  /** The countries described by a country, region, or an explicitly combined geographic label. */
  function geographicSet(value) {
    const text = String(value || '').trim();
    const simple = (label) => {
      if (REGION_ADJECTIVE.test(semanticText(label))) return [];
      const region = canonicalRegion(label);
      if (region) return countriesInRegion(region);
      const code = countryCode(label);
      return code ? [code] : [];
    };
    const exact = simple(text);
    if (exact.length) return new Set(exact);
    // Parentheses qualify the preceding label ("APAC (South Asia)" is their intersection).
    const qualified = text.match(/^(.+?)\s*\(([^()]+)\)$/);
    if (qualified) {
      const parent = new Set(simple(qualified[1]));
      return new Set(simple(qualified[2]).filter((code) => parent.has(code)));
    }
    // A group can name several countries or regions. Every part must be recognized, so text
    // such as "Europe except UK" or an employer-specific territory is left for the applicant.
    const parts = text.split(/\s*(?:[/&+,]|\band\b)\s*/i);
    if (parts.length < 2) return new Set();
    const members = parts.map(simple);
    return members.every((group) => group.length) ? new Set(members.flat()) : new Set();
  }

  function isGeographicCategory(label) {
    return !!canonicalRegion(label) || geographicSet(label).size > 1;
  }

  function hasGeographicOptions(options) {
    const labels = (options || []).map((o) => String(o.text || '').trim()).filter((s) => s && !PLACEHOLDER.test(norm(s)) && !/^(other|none|not applicable|n\/?a)$/i.test(s));
    return labels.some(isGeographicCategory) || (labels.length > 0 && labels.every((label) => !!countryCode(label)));
  }

  /** Exact country first, then the most specific applicable geographic category. */
  function chooseRegionOption(opts, desired) {
    const code = countryCode(desired);
    const labelOf = (o) => o.raw || o.t || o.v;
    const broadList = opts.some((o) => canonicalRegion(labelOf(o)) && !countryCode(labelOf(o)));
    if (code) {
      const exact = opts.find((o) => !(broadList && canonicalRegion(labelOf(o))) && countryCode(labelOf(o)) === code);
      if (exact) return exact.i;
    }
    const desiredCountries = code ? new Set([code]) : geographicSet(desired);
    let best = null;
    let bestSize = Infinity;
    // Prefer the established hierarchy on ties, then compare fully understood group labels.
    for (const region of regionPath(desired)) {
      const match = opts.find((o) => !REGION_ADJECTIVE.test(semanticText(o.t)) && canonicalRegion(labelOf(o)) === region);
      if (match) {
        best = match;
        bestSize = countriesInRegion(region).length;
        break;
      }
    }
    const hierarchyMatch = !!best;
    if (desiredCountries.size) {
      for (const option of opts) {
        const label = labelOf(option);
        if (hierarchyMatch && canonicalRegion(label)) continue;
        const members = geographicSet(label);
        if (members.size && members.size < bestSize && [...desiredCountries].every((country) => members.has(country))) {
          best = option;
          bestSize = members.size;
        }
      }
    }
    if (best) return best.i;
    const exact = opts.find((o) => semanticText(o.t || o.v) === semanticText(desired));
    return exact ? exact.i : -1;
  }

  const GENDER_NAMES = new Map();
  for (const [identity, names] of Object.entries({
    male: ['male', 'man', 'men', 'm', 'male man', 'man male', 'male m', 'm male'],
    female: ['female', 'woman', 'women', 'f', 'female woman', 'woman female', 'female f', 'f female'],
    nonbinary: ['nonbinary', 'non binary', 'non binary gender', 'nonbinary gender'],
    transgenderMale: ['transgender male', 'trans man', 'transgender man', 'trans male'],
    transgenderFemale: ['transgender female', 'trans woman', 'transgender woman', 'trans female'],
    cisgenderMale: ['cisgender male', 'cis man', 'cisgender man', 'cis male'],
    cisgenderFemale: ['cisgender female', 'cis woman', 'cisgender woman', 'cis female'],
    genderqueer: ['genderqueer', 'gender queer'],
    agender: ['agender', 'a gender'],
    genderfluid: ['genderfluid', 'gender fluid'],
  })) for (const name of names) GENDER_NAMES.set(name, identity);
  function genderIdentity(value) {
    const text = semanticText(value).replace(/^(?:i identify as|i am|im) (?:an? )?|^an? /, '');
    return GENDER_NAMES.get(text) || null;
  }
  function genderCandidates(value) {
    const identity = genderIdentity(value);
    if (!identity) return [value];
    return [value, ...[...GENDER_NAMES].filter(([, id]) => id === identity).map(([name]) => name)];
  }
  function identityText(value) {
    return semanticText(value).replace(/^(?:i identify as|i am|im) (?:an? )?|^an? /, '');
  }

  // These are self-identification categories. Geographic country and region aliases must never
  // determine someone's race or sexual orientation. A narrower explicit identity may match a
  // wider category, but a wider identity must not select one of its narrower categories.
  const RACE_NAMES = {
    asian: ['asian', 'asian american', 'asian or asian american', 'asian or asian british', 'asian asian british', 'asian british asian', 'asian or british asian'],
    southAsian: ['south asian', 'asian indian', 'indian asian', 'south asian british', 'south asian asian indian'],
    eastAsian: ['east asian', 'chinese', 'japanese', 'korean'],
    southeastAsian: ['southeast asian', 'south east asian', 'southeastern asian', 'filipino', 'vietnamese'],
    centralAsian: ['central asian'],
    black: ['black', 'african american', 'black african american', 'black or african american', 'african american or black', 'black or black british', 'black black british caribbean or african', 'black or british black', 'black african caribbean or black british'],
    blackAfrican: ['black african', 'african black'],
    blackCaribbean: ['black caribbean', 'caribbean black'],
    white: ['white', 'caucasian', 'white caucasian', 'caucasian white', 'white or caucasian', 'caucasian or white'],
    whiteBritish: ['white british'],
    pacificIslander: ['pacific islander', 'native hawaiian or other pacific islander', 'native hawaiian or pacific islander', 'native hawaiian and other pacific islander', 'native hawaiian other pacific islander', 'nhpi'],
    nativeHawaiian: ['native hawaiian'],
    americanIndianAlaskaNative: ['american indian or alaska native', 'american indian alaska native', 'american indian or alaskan native', 'native american or alaska native', 'native american', 'aian'],
    americanIndian: ['american indian'],
    alaskaNative: ['alaska native', 'alaskan native'],
    indigenous: ['indigenous', 'indigenous peoples'],
    multiracial: ['two or more races', 'two or more ethnicities', 'multiple races', 'multiple ethnicities', 'mixed race', 'mixed or multiple ethnic groups', 'mixed multiple ethnic groups', 'multiracial', 'multi racial', 'biracial'],
    hispanic: ['hispanic or latino', 'hispanic latino', 'hispanic', 'latino', 'latina', 'latinx', 'hispanic or latino of any race', 'hispanic or latino any race'],
    mena: ['middle eastern or north african', 'middle eastern north african', 'middle eastern or north african mena', 'mena'],
  };
  const RACE_PARENT = { southAsian: 'asian', eastAsian: 'asian', southeastAsian: 'asian', centralAsian: 'asian', blackAfrican: 'black', blackCaribbean: 'black', whiteBritish: 'white', nativeHawaiian: 'pacificIslander', americanIndian: 'americanIndianAlaskaNative', alaskaNative: 'americanIndianAlaskaNative' };
  const ORIENTATION_NAMES = {
    straight: ['straight', 'heterosexual', 'heterosexual straight', 'straight heterosexual', 'heterosexual or straight', 'straight or heterosexual'],
    gay: ['gay', 'gay man'],
    lesbian: ['lesbian', 'gay woman'],
    gayLesbian: ['gay or lesbian', 'lesbian or gay', 'gay lesbian', 'lesbian gay', 'homosexual', 'gay or lesbian homosexual', 'homosexual gay or lesbian', 'gay lesbian same sex attracted', 'gay or lesbian same sex attracted'],
    bisexual: ['bisexual', 'bi', 'bisexual bi', 'bi bisexual'],
    pansexual: ['pansexual', 'pan'],
    biPan: ['bisexual or pansexual', 'pansexual or bisexual', 'bisexual pansexual', 'pansexual bisexual'],
    asexual: ['asexual', 'ace', 'asexual ace', 'ace asexual'],
    queer: ['queer'],
    questioning: ['questioning', 'questioning unsure', 'unsure questioning'],
    demisexual: ['demisexual'],
  };
  const ORIENTATION_PARENT = { gay: 'gayLesbian', lesbian: 'gayLesbian', bisexual: 'biPan', pansexual: 'biPan' };

  function identityAlias(table, value) {
    const text = identityText(value);
    return Object.keys(table).find((key) => table[key].includes(text)) || null;
  }

  function raceIdentity(value) {
    const label = String(value || '').replace(/\s*(?:\(|[-–—:]\s*)(?:(?:a person|persons?|individuals?|people) (?:having|with|of) origins?|includ(?:es|ing)\b)[^)]*\)?\s*$/i, '');
    const text = identityText(label);
    // Many US forms explicitly combine race with Hispanic/Latino ethnicity in their choices.
    // Only an explicitly provided ethnicity answer permits selecting a qualified category.
    const qualifier = text.match(/\s+(not|non)(?: of)? hispanic(?: or)? latino(?: origin)?$/);
    const base = qualifier ? text.slice(0, qualifier.index) : text;
    const id = identityAlias(RACE_NAMES, base);
    return { id, ethnicity: qualifier ? 'no' : null };
  }

  function hispanicIdentity(value) {
    const text = identityText(value);
    if (/^(?:no|n|false)(?: |$)|^(?:not|non)(?: of)? hispanic(?: or)? latino(?: origin)?$/.test(text)) return 'no';
    if (/^(?:yes|y|true)(?: |$)/.test(text) || identityAlias(RACE_NAMES, value) === 'hispanic') return 'yes';
    return null;
  }

  function raceComponents(value) {
    if (raceIdentity(value).id) return [];
    const parts = String(value || '').split(/\s*(?:[,;|+\n]|\band\b)\s*/i).filter(Boolean);
    const identities = parts.map((part) => raceIdentity(part).id);
    return parts.length > 1 && identities.every((id) => id && id !== 'hispanic') && new Set(identities).size === parts.length ? parts : [];
  }

  function chooseRaceOptions(options, desired, context) {
    const parts = raceComponents(desired);
    if (parts.length) {
      const indices = parts.map((part) => chooseOption(options, part, 'race', context));
      if (indices.every((index) => index >= 0) && new Set(indices).size === parts.length) return indices;
    }
    const index = chooseOption(options, desired, 'race', context);
    return index < 0 ? [] : [index];
  }

  function orientationIdentity(value) {
    return identityAlias(ORIENTATION_NAMES, value);
  }

  function identityOptionKind(options) {
    const counts = {
      gender: new Set(options.map(genderIdentity).filter(Boolean)).size,
      race: new Set(options.map((value) => raceIdentity(value).id).filter(Boolean)).size,
      sexualOrientation: new Set(options.map(orientationIdentity).filter(Boolean)).size,
    };
    const matches = Object.keys(counts).filter((key) => counts[key] >= 2);
    return matches.length === 1 ? matches[0] : null;
  }

  function identityCandidates(key, value) {
    if (key === 'gender') return genderCandidates(value);
    if (key === 'race') {
      const id = raceIdentity(value).id;
      return id ? [value, ...RACE_NAMES[id], ...(RACE_NAMES[RACE_PARENT[id]] || [])] : [value];
    }
    if (key === 'sexualOrientation') {
      const id = orientationIdentity(value);
      return id ? [value, ...ORIENTATION_NAMES[id], ...(ORIENTATION_NAMES[ORIENTATION_PARENT[id]] || [])] : [value];
    }
    return [value];
  }

  function chooseIdentityOption(opts, desired, key, context) {
    const d = semanticText(desired);
    const desiredRace = key === 'race' ? raceIdentity(desired) : null;
    const profileEthnicity = hispanicIdentity(context && context.hispanicLatino);
    if (desiredRace && ((desiredRace.ethnicity && profileEthnicity && desiredRace.ethnicity !== profileEthnicity) || (desiredRace.id === 'hispanic' && profileEthnicity === 'no'))) return -1;
    const exact = opts.find((o) => semanticText(o.t || o.v) === d);
    if (exact) return exact.i;
    if (key === 'gender' || key === 'sexAtBirth' || key === 'legalSex') {
      const identity = genderIdentity(desired);
      if (!identity) return -1;
      const same = opts.find((o) => genderIdentity(o.t || o.v) === identity);
      if (same) return same.i;
      // Explicit trans/cis identity can map to a corresponding broader gender category.
      if (key === 'gender' && /^(transgender|cisgender)(Male|Female)$/.test(identity)) {
        const broad = identity.endsWith('Female') ? 'female' : 'male';
        const match = opts.find((o) => genderIdentity(o.t || o.v) === broad);
        if (match) return match.i;
      }
    }
    if (key === 'race') {
      if (!desiredRace.id) {
        const multi = raceComponents(desired);
        const combined = multi.length && opts.find((o) => raceIdentity(o.raw || o.t || o.v).id === 'multiracial' && !raceIdentity(o.raw || o.t || o.v).ethnicity);
        return combined ? combined.i : -1;
      }
      const ethnicity = desiredRace.ethnicity || profileEthnicity;
      const candidates = opts.map((o) => ({ ...o, race: raceIdentity(o.raw || o.t || o.v) }))
        .filter((o) => !o.race.ethnicity || o.race.ethnicity === ethnicity);
      for (const id of [desiredRace.id, RACE_PARENT[desiredRace.id]].filter(Boolean)) {
        const same = candidates.find((o) => o.race.id === id && !o.race.ethnicity) || candidates.find((o) => o.race.id === id);
        if (same) return same.i;
      }
      // Combined race/ethnicity forms offer Hispanic/Latino plus non-Hispanic race categories.
      // The explicitly saved Yes is sufficient to choose the combined category.
      if (ethnicity === 'yes' && opts.some((o) => raceIdentity(o.raw || o.t || o.v).ethnicity === 'no')) {
        const combined = candidates.find((o) => o.race.id === 'hispanic');
        if (combined) return combined.i;
      }
    }
    if (key === 'sexualOrientation') {
      const orientation = orientationIdentity(desired);
      if (!orientation) return -1;
      for (const id of [orientation, ORIENTATION_PARENT[orientation]].filter(Boolean)) {
        const same = opts.find((o) => orientationIdentity(o.raw || o.t || o.v) === id);
        if (same) return same.i;
      }
    }
    return -1;
  }

  function words(s) {
    return norm(s).replace(/[^a-z0-9+ ]/g, ' ').split(' ').filter((w) => w.length > 1 && !STOP.has(w));
  }
  const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'and', 'or', 'you', 'your', 'are', 'is', 'do', 'for', 'in', 'on', 'at', 'with', 'this', 'that', 'be', 'we', 'our', 'please', 'any', 'have', 'what', 'which', 'if', 'it']);

  function overlap(a, b) {
    const A = new Set(words(a));
    const B = new Set(words(b));
    if (!A.size || !B.size) return 0;
    let n = 0;
    for (const w of A) if (B.has(w)) n++;
    return n / Math.max(A.size, B.size);
  }

  const MULT = { k: 1e3, m: 1e6, lakh: 1e5, lakhs: 1e5, lpa: 1e5, l: 1e5 };

  /** All amounts in a text: "$100k – $150,000" -> [100000, 150000]; "0-2 years" -> [0, 2]. */
  function amounts(text) {
    const t = String(text || '').toLowerCase().replace(/(\d),(?=\d{3}\b)/g, '$1');
    const out = [];
    const re = /(\d+(?:\.\d+)?)\s*(k|m|lakhs?|lpa|l)?(?![a-z0-9])/g;
    let m;
    while ((m = re.exec(t))) out.push(parseFloat(m[1]) * (m[2] ? MULT[m[2]] : 1));
    return out;
  }

  /** A single amount ("150000", "$150,000", "150k", "75/hr") -> number, else null (ranges, words). */
  function parseAmount(v) {
    const t = norm(v).replace(/^(usd|eur|gbp|inr|cad|aud|[$€£₹])\s*/, '').replace(/\s*(\/\s*[a-z]+|per [a-z]+|(an?|each) [a-z]+)$/, '');
    if (!/^[\d.,]+\s*(k|m|lakhs?|lpa|l)?$/.test(t)) return null;
    const a = amounts(t);
    return a.length === 1 ? a[0] : null;
  }

  /** Value for an <input type="number">: digits only, or null if it is not a single amount. */
  function toNumberValue(v) {
    const n = parseAmount(v);
    return n === null ? null : String(Math.round(n * 100) / 100);
  }

  /** Why a classified field was left empty, in words Claude can act on. */
  function emptyReason(key, period, profile) {
    const w = (profile && profile.work) || {};
    if (key === 'coverLetterText') return 'cover letter: click "Prepare resume or cover letter" in the side panel, review the draft, then Approve';
    if (key === 'currentPay') return 'asks for current/previous pay: leave blank if optional, otherwise ask the user';
    if (key === 'desiredPay') {
      if (period === 'unknown') return 'pay question does not say hourly or annual: ask the user';
      return `asks for ${period} pay; the profile stores annual/hourly only: ask the user (do not convert)`;
    }
    if (key === 'desiredSalary' && w.desiredHourlyRate) return 'asks for annual salary but the profile only has an hourly rate: ask the user (do not convert)';
    if (key === 'desiredHourlyRate' && w.desiredSalary) return 'asks for an hourly rate but the profile only has an annual salary: ask the user (do not convert)';
    return `profile has no value for ${key}`;
  }

  /** options: [{ text, value }]. Returns the best index or -1. */
  function chooseOption(options, desired, key, context) {
    if (desired === undefined || desired === null || String(desired).trim() === '') return -1;
    const opts = options.map((o, i) => ({ i, t: norm(o.text), v: norm(o.value), raw: o.text })).filter((o) => (o.t || o.v) && !PLACEHOLDER.test(o.t));
    if (!opts.length) return -1;
    const d = norm(desired);

    if (DECLINE_RE.test(d)) {
      const m = opts.find((o) => DECLINE_RE.test(o.t) && (!isIdentityField(key) || /^(?:i (?:would )?(?:like to )?)?(?:decline|prefer not|do not wish|don'?t wish|choose not|rather not|do not want|don'?t want|not specified|not disclosed|no answer|no response|skip this question|withhold)/.test(o.t)));
      return m ? m.i : -1;
    }
    if (['gender', 'sexAtBirth', 'legalSex', 'race', 'sexualOrientation'].includes(key)) return chooseIdentityOption(opts, desired, key, context);
    if (key === 'hispanicLatino') {
      const ethnicity = hispanicIdentity(desired);
      if (!ethnicity) return -1;
      const match = opts.find((o) => hispanicIdentity(o.raw || o.t || o.v) === ethnicity);
      return match ? match.i : -1;
    }
    if (/^(yes|y|true)$/.test(d)) {
      const m = opts.find((o) => YES.test(o.t)) || opts.find((o) => /^(yes|true|1)$/.test(o.v));
      return m ? m.i : -1;
    }
    if (/^(no|n|false)$/.test(d)) {
      const m = opts.find((o) => NO.test(o.t)) || opts.find((o) => /^(no|false|0)$/.test(o.v));
      return m ? m.i : -1;
    }

    if (['region', 'country', 'preferredRegion', 'originRegion', 'regionQuestion'].includes(key)) {
      return chooseRegionOption(opts, desired);
    }
    if (key === 'identityQuestion') return chooseIdentityOption(opts, desired, key, context);

    const targets = aliases(d);
    for (const t of targets) {
      const m = opts.find((o) => o.t === t || o.v === t);
      if (m) return m.i;
    }
    for (const t of targets) {
      // Our value at the start of an option ("India" -> "India (+91)"), or an option at the start of
      // our value only when it is most of it: "Jersey City" must not pick the country "Jersey".
      const m = opts.find((o) => o.t.startsWith(t + ' ') || o.t.startsWith(t + ',') || (t.startsWith(o.t + ' ') && o.t.length >= t.length * 0.7));
      if (m) return m.i;
    }
    for (const t of targets) {
      const re = new RegExp('\\b' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b');
      const m = opts.find((o) => re.test(o.t));
      if (m) return m.i;
    }
    // Numeric ranges, e.g. desired "6" vs "0-2 years" / "6-9 years" / "10+",
    // or "150000" vs "$100k - $150k" / "$150,000+" / "Under $50,000".
    const num = parseAmount(d);
    if (num !== null) {
      for (const o of opts) {
        const a = amounts(o.t);
        if (a.length >= 2 && num >= a[0] && num <= a[1]) return o.i;
        if (a.length === 1) {
          if (/(\+|or more|and (above|up|over)|or above|above|over|more than|at least|minimum)/.test(o.t) && num >= a[0]) return o.i;
          if (/(under|below|less than|up to|or less|maximum)/.test(o.t) && num <= a[0]) return o.i;
        }
      }
    }
    let best = -1;
    let score = 0;
    for (const o of opts) {
      const s = overlap(o.t, d);
      if (s > score) {
        score = s;
        best = o.i;
      }
    }
    return score > 0.5 ? best : -1; // half the words is not enough: "Jersey City" is not "Jersey"
  }

  /** Well-understood question variants can reuse earlier answers without guessing at fuzzy wording. */
  function savedIntent(label, key) {
    const q = semanticText(label);
    const identity = identityKey(label) || (IDENTITY_KEYS.has(key) ? key : null);
    if (identity) {
      return ['gender', 'race', 'sexualOrientation'].includes(identity) && !/^(are|do|does|did|would|can|have) you\b/.test(q) ? identity : '';
    }
    if (key === 'region' || regionFieldKey(label, '', '') === 'region' || /^(current country|country|country of residence|country region of residence|where are you (currently )?based)$/.test(q)) return 'residenceRegion';
    if (/^(preferred (geographic )?region|region preference|which region (do you|would you) prefer( to work in)?)$/.test(q)) return 'preferredRegion';
    if (/^(are you (willing|available|able) to|can you|do you have availability to) work (on )?weekends?$/.test(q)) return 'weekendAvailability';
    return '';
  }

  function consistentSavedAnswer(answers, intent) {
    const values = answers.map((a) => String(a.answer || '').trim()).filter(Boolean);
    if (!values.length) return null;
    if (values.every((v) => semanticText(v) === semanticText(values[0]))) return values[0];
    if (intent === 'residenceRegion' || intent === 'preferredRegion') {
      return values.find((candidate) => values.every((v) => {
        const code = countryCode(v);
        return code ? countryCode(candidate) === code : !!canonicalRegion(v) && regionPath(candidate).includes(canonicalRegion(v));
      })) || null;
    }
    if (intent === 'gender' || intent === 'sexualOrientation') {
      const identify = intent === 'gender' ? genderIdentity : orientationIdentity;
      const first = identify(values[0]);
      if (first && values.every((v) => identify(v) === first)) return values[0];
    }
    if (intent === 'race') {
      const first = raceIdentity(values[0]);
      if (first.id && values.every((v) => { const r = raceIdentity(v); return r.id === first.id && r.ethnicity === first.ethnicity; })) return values[0];
    }
    return null;
  }

  /** Reject clear signs of a template or job-board mix-up before putting it in a form. */
  function draftAnswerIssue(label, answer, company) {
    const value = String(answer || '').trim();
    if (/^(?:as an ai|as a language model|here(?:'s| is) (?:a|my|the) (?:draft|response|answer)|(?:i am|i'm|i will be) summariz(?:ing|e)|based on (?:the|my|your) (?:provided )?(?:profile|resume|résumé)|the applicant (?:has|is|would))/i.test(value)) return 'answer contains model commentary';
    const motivation = /\bwhy\b.*\b(?:work|join|role|company|interested|apply)\b|\bwhat (?:excites|interests|attracts) you\b/i.test(label || '');
    if (!motivation) return '';
    const employer = String(company || '').toLowerCase();
    const named = String(label || '').match(/\b(?:work (?:at|for)|join)\s+([^?!.;,]+)/i)?.[1] || '';
    const explicitEmployer = named && !/^(?:us|here|this|our|the)\b/i.test(named);
    for (const portal of JC.PORTALS || []) {
      const name = portal.name;
      if ((!explicitEmployer && employer.includes(name.toLowerCase())) || String(label).toLowerCase().includes(name.toLowerCase())) continue;
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const namedAsEmployer = new RegExp(`(?:\\b(?:excited|drawn|interested)\\b[^.!?]{0,45}\\b|\\b(?:join|work at|work for)\\s+)${escaped}\\b|\\b${escaped}[’']s\\s+(?:mission|product|company|platform|vision|team)`, 'i');
      if (namedAsEmployer.test(value)) return `answer treats ${name} as the employer`;
    }
    return '';
  }

  /** Rank contextual memory for the model, keeping demographic answers on the device. */
  function relevantSavedAnswers(answers, labels, ctx, limit = 8, includeManual = false) {
    const company = norm((ctx && ctx.company) || '').replace(/[^a-z0-9]/g, '');
    const questions = (labels || []).filter(Boolean);
    const scores = (answers || [])
      .filter((a) => a && !a.disabled && a.question && a.answer && !isIdentityField(a.profileKey, a.question))
      .filter((a) => a.scope !== 'company' || (company && norm(a.company).replace(/[^a-z0-9]/g, '') === company))
      .filter((a) => !draftAnswerIssue(a.question, a.answer, ctx?.company))
      .filter((a) => a.source !== 'remembered' || a.scope === 'company' || !isCompanySpecific(a.question, a.answer, ''))
      .map((a) => ({ answer: a, score: Math.max(0, ...questions.map((q) => {
        const intent = savedIntent(q);
        return semanticText(q) === semanticText(a.question) || (intent && intent === savedIntent(a.question)) ? 1 : overlap(q, a.question);
      })) }));
    return scores.filter((a) => a.score > 0.15 || (includeManual && a.answer.source !== 'remembered')).sort((a, b) => b.score - a.score).slice(0, limit).map((a) => a.answer);
  }

  /**
   * Saved/remembered answers: [{ question, answer, scope?: 'any'|'company', company?, source?, uses?, updatedAt? }].
   * `ctx.company` is the current employer key (see JC.memory.context); company-scoped answers
   * are only reused for that same employer.
   */
  function matchSavedAnswer(label, answers, ctx) {
    if (!label || !Array.isArray(answers)) return null;
    const l = norm(label);
    const company = norm((ctx && ctx.company) || '');
    const key = (ctx && ctx.profileKey) || (classifyField({ label }) || {}).key;
    const privateQuestion = isIdentityField(key, label);
    const intent = savedIntent(label, key);
    const candidates = answers.filter((a) => a && !a.disabled && a.question && a.answer && (a.scope !== 'company' || (company && norm(a.company) === company)))
      .filter((a) => privateQuestion ? a.source !== 'remembered' && !!identityKey(a.question) : !identityKey(a.question))
      .filter((a) => !draftAnswerIssue(label, a.answer, ctx?.company))
      .filter((a) => a.source !== 'remembered' || a.scope === 'company' || !isCompanySpecific(a.question, a.answer, ''));
    const ordered = candidates.slice().sort((a, b) => Number(a.source === 'remembered') - Number(b.source === 'remembered') || Number(b.scope === 'company') - Number(a.scope === 'company'));
    const exact = ordered.filter((a) => semanticText(a.question) === semanticText(l) || (!privateQuestion && words(l).join(' ') === words(a.question).join(' ')));
    if (exact.length) {
      const manual = exact.filter((a) => a.source !== 'remembered');
      const preferred = manual.length ? manual : exact;
      const scoped = preferred.filter((a) => a.scope === 'company');
      return consistentSavedAnswer(scoped.length ? scoped : preferred, intent);
    }
    if (intent) {
      const related = ordered.filter((a) => savedIntent(a.question) === intent);
      const match = consistentSavedAnswer(related, intent);
      if (match) return match;
      if (related.length) return null; // conflicting earlier answers need a fresh answer
    }
    if (privateQuestion) return null;
    let best = null;
    let score = 0;
    for (const a of ordered) {
      const q = norm(a.question);
      // Remembered answers need a near-identical question: "authorized to work in Singapore" must not
      // answer "authorized to work in the United States". Answers the user typed in are matched loosely.
      if (a.source === 'remembered') continue;
      // Choice and factual questions must not inherit a loosely similar yes/no or location answer.
      if (key || /^(yes|no|true|false)\b/i.test(String(a.answer).trim()) || savedIntent(a.question)) continue;
      if (q && (l === q || (q.length > 12 && l.includes(q)))) return a.answer;
      const s = overlap(l, q);
      if (s > score) {
        score = s;
        best = a.answer;
      }
    }
    return score >= 0.6 ? best : null;
  }

  // ------------------------------------------------------------ answer memory
  // Profile keys whose answers must never be remembered from a form (they live in the profile
  // already, are sensitive, or go stale).
  const NEVER_REMEMBER = new Set(['consent', 'resume', 'coverLetter', ...IDENTITY_KEYS, 'desiredPay', 'currentPay', 'desiredSalary', 'desiredHourlyRate']);

  /** Values that look like personal identifiers or secrets: never stored. */
  function looksSensitive(v) {
    const s = String(v || '');
    return (
      /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(s) || // email
      /\b\d{3}-\d{2}-\d{4}\b/.test(s) || // SSN
      /\b(?:\d[ -]?){13,19}\b/.test(s) || // card / long account numbers
      (s.replace(/\D/g, '').length >= 7 && s.replace(/[\d\s()+.-]/g, '').length === 0) // phone-like
    );
  }

  /** Should this question/answer only be reused for the same employer? */
  function isCompanySpecific(question, answer, company) {
    const q = norm(question);
    const c = norm(company);
    if (/\bwhy (do you want to|are you interested in|would you like to|this|us|here|join|work (at|for|with))\b|\b(join|joining|working at|work at|work for) (us|our|the team|this company)\b|\bwhat (excites|interests|attracts) you\b|\babout (us|our (company|mission|product))\b/.test(q)) return true;
    if (/\bregion\b/.test(q) && /\b(apply|applying|this role|this job|this office)\b/.test(q)) return true;
    if (c && c.length >= 3 && (q.includes(c) || norm(answer).includes(c))) return true;
    return false;
  }

  /**
   * Merge newly captured { question, answer, type } items into the answers list.
   * Returns { answers, added, updated }. Same normalized question (+ same company for scoped
   * answers) updates in place; manual answers the user wrote are never overwritten.
   */
  function mergeAnswers(answers, items, ctx) {
    const list = Array.isArray(answers) ? answers.slice() : [];
    const company = (ctx && ctx.company) || '';
    const now = (ctx && ctx.now) || new Date().toISOString();
    let added = 0;
    let updated = 0;
    for (const it of items || []) {
      const question = String(it.question || '').replace(/\s*[*✱]\s*$/, '').trim();
      const answer = String(it.answer == null ? '' : it.answer).trim();
      if (!question || !answer || question.length > 400 || answer.length > 4000 || looksSensitive(answer) || isIdentityField(it.profileKey, question) || NEVER_REMEMBER.has(it.profileKey)) continue;
      const scope = isCompanySpecific(question, answer, company) ? 'company' : 'any';
      if ((scope === 'company' && !company) || draftAnswerIssue(question, answer, company)) continue;
      const nq = norm(question);
      if (list.some((a) => a && a.source !== 'remembered' && norm(a.question) === nq)) continue; // the user's own answer wins
      const existing = list.find((a) => a && norm(a.question) === nq && (scope === 'any' ? a.scope !== 'company' : a.scope === 'company' && norm(a.company) === norm(company)));
      if (existing) {
        if (existing.source !== 'remembered') continue; // the user's own saved answer wins
        if (existing.answer !== answer) {
          existing.answer = answer;
          updated++;
        }
        existing.uses = (existing.uses || 1) + 1;
        existing.updatedAt = now;
        continue;
      }
      const entry = { question, answer, scope, source: 'remembered', uses: 1, updatedAt: now };
      if (scope === 'company') entry.company = company;
      if (ctx && ctx.host) entry.host = ctx.host;
      list.push(entry);
      added++;
    }
    return { answers: list, added, updated };
  }

  /**
   * Do a site's value and our profile value mean the same thing? Formatting differences (phone
   * punctuation and country code, URL scheme/www/trailing slash, case, spacing, punctuation) don't count.
   */
  function sameValue(key, site, ours) {
    const a = String(site == null ? '' : site).trim();
    const b = String(ours == null ? '' : ours).trim();
    if (!a || !b) return a === b;
    const loose = (s) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
    switch (key) {
      case 'phone': {
        const da = a.replace(/\D/g, '');
        const db = b.replace(/\D/g, '');
        return da.slice(-10) === db.slice(-10) && Math.min(da.length, db.length) >= 7;
      }
      case 'email':
        return a.toLowerCase() === b.toLowerCase();
      case 'linkedin':
      case 'github':
      case 'portfolio':
      case 'website':
      case 'twitter': {
        const u = (s) => s.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
        return u(a) === u(b);
      }
      case 'location':
        // "London, United Kingdom" vs "London": the site's value only needs our city in it.
        return loose(a).includes(loose(b).split(' ')[0]) || loose(b).includes(loose(a));
      case 'fullName': {
        const ta = loose(a).split(' ');
        const tb = loose(b).split(' ');
        return ta[0] === tb[0] && ta[ta.length - 1] === tb[tb.length - 1];
      }
      default:
        return loose(a) === loose(b);
    }
  }

  JC.rules = { yearsAnswer, yearsDetail, mergedMonths, parseLanguages, levelCandidates, degreeCandidates, formerEmployerOf, formerEmployerAnswer, choosePhoneCode, dialCode, evidenceAnswer, experienceTerms, chooseResumeSource, sameValue, timeZoneCandidates, classifyField, valueForKey, chooseOption, matchSavedAnswer, relevantSavedAnswers, mergeAnswers, isCompanySpecific, draftAnswerIssue, looksSensitive, NEVER_REMEMBER, humanize, norm, payPeriod, amounts, parseAmount, toNumberValue, emptyReason, LONG_LABEL, identityKey, isIdentityField, regionPath, canonicalRegion, regionSearchTerms, hasGeographicOptions, isGeographicCategory, genderCandidates, identityCandidates, identityOptionKind, chooseRaceOptions, countryCode };

  if (typeof module !== 'undefined' && module.exports) module.exports = JC;
})(typeof globalThis !== 'undefined' ? globalThis : self);
