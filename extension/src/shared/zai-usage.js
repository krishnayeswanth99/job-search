/* Local usage and single-request concurrency accounting for Z.ai's free text models. */
(function (root) {
  const JC = (root.JC = root.JC || {});
  const STORAGE_KEY = 'zaiUsage';
  // Requests have a 120-second network timeout. A longer lease recovers from closed workers.
  const LEASE_MS = 135000;
  const dayOf = (now) => new Date(now).toISOString().slice(0, 10);

  function currentRecord(previous, now) {
    const day = dayOf(now);
    const old = previous || {};
    const sameDay = old.day === day;
    return {
      day,
      requests: sameDay ? old.requests || 0 : 0,
      failed: sameDay ? old.failed || 0 : 0,
      inputTokens: sameDay ? old.inputTokens || 0 : 0,
      outputTokens: sameDay ? old.outputTokens || 0 : 0,
      reported: sameDay ? old.reported || 0 : 0,
      blockedUntil: old.blockedUntil > now ? old.blockedUntil : 0,
      lastFailure: old.lastFailure || null,
    };
  }
  function snapshot(usage, model, now = Date.now()) {
    const data = usage || {};
    const record = currentRecord(data.models && data.models[model], now);
    const active = !!(data.active && data.active.until > now);
    const lastError = record.lastFailure ? JC.llm.zaiFailureText(record.lastFailure) : '';
    const wait = Math.ceil((record.blockedUntil - now) / 1000);
    const blocked = record.blockedUntil ? `Z.ai model paused${lastError ? ' · ' + lastError : ' after overload or rate limiting.'} ${record.lastFailure?.kind === 'account' ? 'Check account access; test again in' : 'Try again in'} ${wait}s.` : '';
    const canTryAlternate = !!record.blockedUntil && (!record.lastFailure || record.lastFailure.kind === 'temporary');
    return { ...record, active, blocked, lastError, canTryAlternate };
  }

  function createTracker(storage, clock = Date.now) {
    let queue = Promise.resolve();
    function update(action) {
      const work = queue.then(async () => {
        const stored = await storage.get(STORAGE_KEY);
        const data = stored[STORAGE_KEY] || {};
        data.models = data.models || {};
        const result = action(data, clock());
        await storage.set({ [STORAGE_KEY]: data });
        return result;
      });
      queue = work.catch(() => {});
      return work;
    }
    function reserve(model) {
      return update((data, now) => {
        if (!JC.llm.ZAI_MODELS.includes(model)) throw new Error('Unrecognized free Z.ai model.');
        const state = snapshot(data, model, now);
        if (state.blocked) throw new Error(state.blocked);
        if (state.active) throw new Error('A Z.ai request is already in progress. Wait before retrying.');
        const record = currentRecord(data.models[model], now);
        const id = (data.sequence || 0) + 1;
        data.sequence = id;
        record.requests++;
        data.models[model] = record;
        data.active = { model, id, until: now + LEASE_MS };
        return { model, id, day: record.day };
      });
    }
    function record(reservation, response, status, retryAfter) {
      return update((data, now) => {
        if (!reservation || !data.active || data.active.model !== reservation.model || data.active.id !== reservation.id) return;
        delete data.active;
        const current = currentRecord(data.models[reservation.model], now);
        const metrics = response && response.usage;
        const failed = status < 200 || status >= 300 || !!(response && response.error);
        current.lastFailure = failed ? JC.llm.zaiFailure(response, status) : null;
        if (current.day === reservation.day) {
          if (failed) current.failed++;
          if (metrics && Number.isFinite(metrics.prompt_tokens) && metrics.prompt_tokens >= 0) {
            current.inputTokens += metrics.prompt_tokens;
            current.outputTokens += Number.isFinite(metrics.completion_tokens) ? Math.max(0, metrics.completion_tokens) : Math.max(0, (metrics.total_tokens || 0) - metrics.prompt_tokens);
            current.reported++;
          }
        }
        if (status === 429 || current.lastFailure?.kind === 'temporary') {
          const seconds = Number(retryAfter);
          const headerDate = Date.parse(retryAfter || '');
          const delay = Math.max(30000, Number.isFinite(seconds) ? seconds * 1000 : 0, Number.isFinite(headerDate) ? headerDate - now : 0);
          current.blockedUntil = now + delay;
        }
        data.models[reservation.model] = current;
      });
    }
    return { reserve, record };
  }

  JC.zaiUsage = { STORAGE_KEY, snapshot, createTracker };
})(typeof globalThis !== 'undefined' ? globalThis : self);
