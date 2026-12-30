/*
 * Job Copilot: runs the Prompt API and configured Ollama, Gemma or Z.ai inference for the service worker.
 * The tasks (field check, answer check, answers, tailoring) live in src/shared/ai-tasks.js.
 * The service worker persists hosted free-model usage before each request and after each response.
 */
const LANG = { expectedInputs: [{ type: 'text', languages: ['en'] }], expectedOutputs: [{ type: 'text', languages: ['en'] }] };
let session = null;

async function getSession() {
  if (typeof LanguageModel === 'undefined') throw new Error("on-device AI isn't available in this Chrome (it needs Gemini Nano). Pick another model under AI model in options");
  const avail = await LanguageModel.availability(LANG).catch(() => 'unavailable');
  if (avail === 'unavailable') throw new Error("on-device AI isn't available on this computer. Pick another model under AI model in options");
  if (avail !== 'available') throw new Error('on-device model not downloaded yet (use "Answer with on-device AI" in the popup once to download it)');
  if (session) return session;
  try {
    session = await LanguageModel.create(LANG);
  } catch (_) {
    session = await LanguageModel.create();
  }
  return session;
}

/** (prompt, schema) => text, each prompt in a fresh context; without the schema if Nano rejects it. */
async function nanoComplete(prompt, schema) {
  const s = await getSession();
  const c = s.clone ? await s.clone() : s;
  try {
    try {
      return await c.prompt(prompt, schema ? { responseConstraint: schema } : undefined);
    } catch (e) {
      if (!schema) throw e;
      return await c.prompt(prompt + '\n\nReply with only the JSON object.');
    }
  } finally {
    if (c !== s && c.destroy) c.destroy();
  }
}

let taskQueue = Promise.resolve();
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || msg.target !== 'offscreen' || !['jc:ai', 'jc:nano-availability'].includes(msg.type)) return;
  if (sender.id !== chrome.runtime.id || (sender.tab && !String(sender.url || '').startsWith(chrome.runtime.getURL('')))) return;
  if (msg.type === 'jc:nano-availability') {
    if (typeof LanguageModel === 'undefined') { reply({ availability: 'unavailable' }); return; }
    LanguageModel.availability(LANG).then((availability) => reply({ availability })).catch(() => reply({ availability: 'unavailable' }));
    return true;
  }
  const task = JC.aiTasks[msg.kind];
  if (!task) return reply({ ok: false, error: 'unknown task ' + msg.kind });
  const config = msg.config;
  const guardedTracker = {
    async reserve(model, body) {
      // Offscreen documents only have the runtime extension API. The service worker owns storage.
      const r = await chrome.runtime.sendMessage({ type: 'jc:gemma-reserve', model, apiKey: config.apiKey, oneOffGemma: msg.oneOffGemma === true, tokens: JC.gemmaUsage.estimateInput(body) });
      if (!r || !r.ok) throw new Error((r && r.error) || 'Could not reserve Gemma usage.');
      return r.reservation;
    },
    async record(reservation, response, status, retryAfter) {
      const r = await chrome.runtime.sendMessage({ type: 'jc:gemma-record', reservation, response: response && { usageMetadata: response.usageMetadata, error: response.error }, status, retryAfter });
      if (!r || !r.ok) throw new Error((r && r.error) || 'Could not record Gemma usage.');
    },
  };
  const zaiTracker = {
    async reserve(model) {
      const r = await chrome.runtime.sendMessage({ type: 'jc:zai-reserve', model, apiKey: config.apiKey, oneOffZai: msg.oneOffZai === true });
      if (!r || !r.ok) throw new Error((r && r.error) || 'Could not reserve Z.ai usage.');
      return r.reservation;
    },
    async record(reservation, response, status, retryAfter) {
      const r = await chrome.runtime.sendMessage({ type: 'jc:zai-record', reservation, response: response && { usage: response.usage, error: response.error }, status, retryAfter });
      if (!r || !r.ok) throw new Error((r && r.error) || 'Could not record Z.ai usage.');
    },
  };
  const complete = config && ['ollama', 'gemma', 'zai'].includes(config.provider) ? JC.llm.completer(config, fetch, config.provider === 'zai' ? zaiTracker : guardedTracker) : nanoComplete;
  // Inference can outlast the worker's idle lifetime; keep its message channel active.
  const heartbeat = setInterval(() => chrome.runtime.sendMessage({ type: 'jc:ai-heartbeat' }).catch(() => {}), 15000);
  const hostedAnswer = msg.kind === 'answer' && ['gemma', 'zai'].includes(config?.provider);
  const running = taskQueue.then(() => task(Object.assign({ small: !hostedAnswer, batch: 3 }, msg.args), complete));
  taskQueue = running.catch(() => {});
  running
    .then(reply)
    .catch((e) => {
      if (session) {
        try {
          session.destroy();
        } catch (_) {}
        session = null;
      }
      reply({ ok: false, error: String((e && e.message) || e) });
    })
    .finally(() => clearInterval(heartbeat));
  return true;
});
