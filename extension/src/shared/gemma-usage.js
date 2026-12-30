/* Local usage accounting for the two free Google-hosted Gemma models. */
(function (root) {
  const JC = (root.JC = root.JC || {});
  // Reported free quotas. Users can lower these to match their project's AI Studio dashboard.
  const LIMITS = { rpm: 30, rpd: 14400, tpm: 16000 };
  const STORAGE_KEY = 'gemmaUsage';
  const pacific = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' });

  function dayOf(now) {
    const parts = Object.fromEntries(pacific.formatToParts(now).map((part) => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  }

  function limitsOf(input) {
    const result = {};
    for (const [key, maximum] of Object.entries(LIMITS)) {
      const supplied = input && input[key];
      const value = Number(supplied);
      result[key] = supplied === undefined || supplied === null ? maximum : Number.isInteger(value) ? Math.max(0, Math.min(value, maximum)) : 0;
    }
    return result;
  }

  // Estimate conservatively before sending, including the serialized schema and request framing.
  // Actual prompt tokens reported by Google replace the estimate after the response.
  function estimateInput(body) {
    return Math.ceil(new TextEncoder().encode(String(body || '')).length / 2) + 256;
  }

  function currentRecord(previous, now) {
    const day = dayOf(now);
    const old = previous || {};
    const sameDay = old.day === day;
    return {
      day,
      sequence: old.sequence || 0,
      requests: sameDay ? old.requests || 0 : 0,
      inputTokens: sameDay ? old.inputTokens || 0 : 0,
      outputTokens: sameDay ? old.outputTokens || 0 : 0,
      estimated: sameDay ? old.estimated || 0 : 0,
      recent: (old.recent || []).filter((request) => request.at > now - 60000).map((request) => ({ ...request })),
      blockedDay: sameDay ? old.blockedDay || '' : '',
      blockedUntil: old.blockedUntil > now ? old.blockedUntil : 0,
    };
  }

  function snapshot(usage, model, limits, now = Date.now()) {
    const record = currentRecord((usage || {})[model], now);
    const cap = limitsOf(limits);
    const rpm = record.recent.length;
    const tpm = record.recent.reduce((total, request) => total + request.inputTokens, 0);
    let blocked = '';
    if (record.blockedDay === record.day) blocked = 'Google daily quota reached. Try again after midnight Pacific.';
    else if (record.requests >= cap.rpd) blocked = 'Daily request cap reached. Try again after midnight Pacific.';
    else if (record.blockedUntil > now) blocked = 'Google rate limited this model. Try again in ' + Math.ceil((record.blockedUntil - now) / 1000) + 's.';
    else if (rpm >= cap.rpm) blocked = 'Request-per-minute cap reached. Wait before retrying.';
    else if (tpm >= cap.tpm) blocked = 'Input-token cap reached. Wait before retrying.';
    return { day: record.day, requests: record.requests, inputTokens: record.inputTokens, outputTokens: record.outputTokens, estimated: record.estimated, rpm, tpm, limits: cap, blocked };
  }

  /** Reserve before network access, count unsuccessful requests, and persist across browser restarts. */
  function createTracker(storage, clock = Date.now) {
    let queue = Promise.resolve();
    function update(action) {
      const work = queue.then(async () => {
        const stored = await storage.get(STORAGE_KEY);
        const usage = stored[STORAGE_KEY] || {};
        const result = action(usage, clock());
        await storage.set({ [STORAGE_KEY]: usage });
        return result;
      });
      queue = work.catch(() => {});
      return work;
    }

    function reserveTokens(model, tokens, limits) {
      return update((usage, now) => {
        if (!JC.llm.GEMMA_MODELS.includes(model)) throw new Error('Unrecognized free Gemma model.');
        if (!Number.isSafeInteger(tokens) || tokens <= 0) throw new Error('Gemma request token estimate is missing.');
        const state = snapshot(usage, model, limits, now);
        if (state.blocked) throw new Error(state.blocked);
        if (tokens > state.limits.tpm) throw new Error('This request is larger than the configured Gemma input-token cap. Reduce the prompt or generate one document at a time.');
        if (state.tpm + tokens > state.limits.tpm) throw new Error('Gemma input-token cap would be exceeded. Wait before retrying.');
        const record = currentRecord(usage[model], now);
        const id = ++record.sequence;
        record.requests++;
        record.inputTokens += tokens;
        record.estimated++;
        record.recent.push({ id, at: now, inputTokens: tokens });
        usage[model] = record;
        return { model, id, day: record.day, estimatedInput: tokens };
      });
    }

    function reserve(model, body, limits) {
      return reserveTokens(model, estimateInput(body), limits);
    }

    function record(reservation, response, status, retryAfter) {
      return update((usage, now) => {
        const current = currentRecord(usage[reservation.model], now);
        const metrics = response && response.usageMetadata;
        if (metrics && Number.isFinite(metrics.promptTokenCount) && metrics.promptTokenCount >= 0) {
          const recent = current.recent.find((request) => request.id === reservation.id);
          if (recent) recent.inputTokens = metrics.promptTokenCount;
          if (current.day === reservation.day) {
            current.inputTokens += metrics.promptTokenCount - reservation.estimatedInput;
            current.estimated = Math.max(0, current.estimated - 1);
            const total = metrics.totalTokenCount;
            current.outputTokens += Number.isFinite(total) ? Math.max(0, total - metrics.promptTokenCount) : Math.max(0, (metrics.candidatesTokenCount || 0) + (metrics.thoughtsTokenCount || 0));
          }
        }
        if (status === 429) {
          const details = JSON.stringify(response && response.error || {});
          if (/PerDay|per.day|daily/i.test(details)) current.blockedDay = current.day;
          else {
            const seconds = Number(retryAfter);
            const headerDate = Date.parse(retryAfter || '');
            const serverDelay = /"retryDelay"\s*:\s*"([\d.]+)s"/.exec(details);
            const delay = Math.max(60000, Number.isFinite(seconds) ? seconds * 1000 : 0, Number.isFinite(headerDate) ? headerDate - now : 0, serverDelay ? Number(serverDelay[1]) * 1000 : 0);
            current.blockedUntil = now + delay;
          }
        }
        usage[reservation.model] = current;
      });
    }
    return { reserve, reserveTokens, record };
  }

  JC.gemmaUsage = { LIMITS, STORAGE_KEY, limitsOf, estimateInput, dayOf, snapshot, createTracker };
})(typeof globalThis !== 'undefined' ? globalThis : self);
