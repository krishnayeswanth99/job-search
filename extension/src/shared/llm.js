/*
 * Job Copilot: which model runs the AI tasks.
 *
 *   settings.llm = { provider: 'nano' | 'rules' | 'ollama' | 'gemma' | 'zai' | 'claude' | 'openai', baseUrl, model, apiKey }
 *
 * - nano:   Chrome's built-in Gemini Nano (Prompt API), run by offscreen/nano.js. Free, on-device.
 * - rules:  local profile-based autofill and document templates without a language model.
 * - ollama: Ollama's native local API with constrained output and a bounded context.
 * - gemma:  Google's free-only hosted Gemma 4 models, with a request quota tracker.
 * - zai:    Z.ai's free GLM Flash text models, serialized with local usage and overload tracking.
 * - claude: the Anthropic API with your key (the same key as "Read my resume with Claude").
 * - openai: any server that speaks the OpenAI chat-completions format: Ollama or LM Studio on your
 *           own computer, or OpenRouter, Groq, Together, OpenAI… (see docs/models.md).
 *
 * buildRequest / readResponse are pure (unit-tested); completer() does the fetch.
 */
(function (root) {
  const JC = (root.JC = root.JC || {});
  const GEMMA_MODELS = ['gemma-4-26b-a4b-it', 'gemma-4-31b-it'];
  const GOOGLE_API = 'https://generativelanguage.googleapis.com';
  // https://docs.z.ai/guides/overview/pricing#other-pricing (free text models).
  const ZAI_MODELS = ['glm-4.7-flash', 'glm-4.5-flash'];
  const ZAI_API = 'https://api.z.ai/api/paas/v4';

  const PROVIDERS = [
    { id: 'nano', name: "Chrome's on-device AI (Gemini Nano): free, private, no setup" },
    { id: 'rules', name: 'No language model (fast local autofill and document templates)' },
    { id: 'gemma', name: 'Google Gemma 4 (free hosted API with quota tracking)' },
    { id: 'zai', name: 'Z.ai GLM Flash (free hosted API with usage tracking)' },
    { id: 'ollama', name: 'Ollama (local CPU or GPU, optional)' },
    { id: 'openai', name: 'Hosted API or OpenAI-compatible server (Gemini, OpenAI, OpenRouter, LM Studio…)' },
    { id: 'claude', name: 'Claude (Anthropic API key)' },
  ];

  // Ready-made settings for common servers (the model is a suggestion; use any you have).
  const PRESETS = {
    'ollama-qwen3': { provider: 'ollama', label: 'Qwen3 4B Instruct (2.5 GB download)', model: 'qwen3:4b-instruct' },
    'ollama-qwen3-tiny': { provider: 'ollama', label: 'Qwen3 1.7B (1.4 GB download)', model: 'qwen3:1.7b' },
    'ollama-qwen35': { provider: 'ollama', label: 'Qwen3.5 2B (newer, ~2.7 GB download)', model: 'qwen3.5:2b' },
    'ollama-qwen25-tiny': { provider: 'ollama', label: 'Qwen2.5 1.5B Instruct (986 MB download)', model: 'qwen2.5:1.5b-instruct' },
    'ollama-phi-native': { provider: 'ollama', label: 'Phi-3.5 mini (2.2 GB download)', model: 'phi3.5' },
    'ollama-phi': { label: 'Ollama: Phi-3.5 mini (8 GB laptops, ~2.3 GB)', baseUrl: 'http://localhost:11434/v1', model: 'phi3.5' },
    'ollama-small': { label: 'Ollama, small model (8 GB laptops)', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:3b-instruct' },
    ollama: { label: 'Ollama (16 GB or more)', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b-instruct' },
    lmstudio: { label: 'LM Studio (this computer)', baseUrl: 'http://localhost:1234/v1', model: 'qwen2.5-7b-instruct' },
    gemini: { label: 'Google Gemini Flash-Lite API (hosted, key from aistudio.google.com)', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.5-flash-lite' },
    openrouter: { label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'meta-llama/llama-3.1-8b-instruct' },
    groq: { label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.1-8b-instant' },
    openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  };

  const SYSTEM =
    'You help a job applicant fill in applications. Use only the facts you are given about the applicant; never invent experience, employers, dates, numbers or credentials. Follow the requested JSON format exactly.';

  /** Existing Google-hosted Gemma settings must also go through the quota-tracked provider. */
  function normalizeConfig(cfg) {
    if (!cfg || cfg.provider !== 'openai') return cfg;
    try {
      const url = new URL(cfg.baseUrl);
      const model = String(cfg.model || '').replace(/^models\//, '');
      if (url.origin === GOOGLE_API && /^gemma-/i.test(model)) {
        return { provider: 'gemma', apiKey: cfg.apiKey, model, limits: cfg.limits };
      }
      if (url.origin === 'https://api.z.ai' && /^\/api\/paas\/v4\/?$/.test(url.pathname) && ZAI_MODELS.includes(model.toLowerCase())) {
        return { provider: 'zai', apiKey: cfg.apiKey, model: model.toLowerCase(), autoFallback: cfg.autoFallback === true };
      }
    } catch (_) {}
    return cfg;
  }

  /** Retain the last explicitly configured Gemma account for one-off, quota-tracked retries. */
  function gemmaConfig(settings) {
    const selected = normalizeConfig(settings && settings.llm);
    const config = selected && selected.provider === 'gemma' ? selected : normalizeConfig(settings && settings.gemmaRetry);
    return config && config.provider === 'gemma' && !problem(config) ? config : null;
  }

  /** The selected or explicitly saved free Z.ai configuration. */
  function zaiConfig(settings) {
    const selected = normalizeConfig(settings && settings.llm);
    const config = selected && selected.provider === 'zai' ? selected : normalizeConfig(settings && settings.zaiRetry);
    return config && config.provider === 'zai' && !problem(config) ? config : null;
  }

  /** -> { url, init } for one request. `attempt` 0 asks for strict JSON-schema output, 1 plain JSON, 2 free text. */
  function buildRequest(cfg, prompt, schema, attempt) {
    cfg = normalizeConfig(cfg);
    attempt = attempt || 0;
    const p = String(prompt || '');
    if (cfg.provider === 'gemma') {
      const why = problem(cfg);
      if (why) throw new Error(why);
      const generationConfig = { temperature: 0.2, maxOutputTokens: 2000, thinkingConfig: { thinkingLevel: 'minimal' } };
      if (schema && attempt < 2) generationConfig.responseMimeType = 'application/json';
      if (schema && attempt === 0) generationConfig.responseJsonSchema = schema;
      const body = {
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [{ role: 'user', parts: [{ text: attempt && schema ? p + '\n\nReply with only the JSON object.' : p }] }],
        generationConfig,
      };
      return {
        url: `${GOOGLE_API}/v1beta/models/${cfg.model}:generateContent`,
        init: {
          method: 'POST', redirect: 'error',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': cfg.apiKey },
          body: JSON.stringify(body),
        },
      };
    }
    if (cfg.provider === 'zai') {
      const why = problem(cfg);
      if (why) throw new Error(why);
      // The free GLM Flash endpoint documents text output. Give it the schema in the prompt
      // and validate the reply through our existing parsers, without unsupported format requests.
      const body = {
        model: cfg.model,
        temperature: 0.2,
        max_tokens: 8192,
        stream: false,
        messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: schema ? p + '\n\nReturn only a JSON object matching this schema: ' + JSON.stringify(schema) : p }],
      };
      return { url: ZAI_API + '/chat/completions', init: { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + cfg.apiKey }, body: JSON.stringify(body) } };
    }
    if (cfg.provider === 'ollama') {
      const body = {
        model: cfg.model,
        messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: p }],
        stream: false,
        think: false,
        options: { temperature: 0.2, num_ctx: 8192, num_predict: 2000 },
      };
      if (schema && attempt === 0) body.format = schema;
      else if (schema && attempt === 1) body.format = 'json';
      return { url: 'http://localhost:11434/api/chat', init: { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } };
    }
    if (cfg.provider === 'claude') {
      const body = { model: cfg.model || 'claude-haiku-5-5', max_tokens: 4000, system: SYSTEM, messages: [{ role: 'user', content: attempt && schema ? p + '\n\nReply with only the JSON object.' : p }] };
      body.output_config = attempt === 0 && schema ? { effort: 'low', format: { type: 'json_schema', schema } } : { effort: 'low' };
      return {
        url: 'https://api.anthropic.com/v1/messages',
        init: {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': cfg.apiKey || '', 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
          body: JSON.stringify(body),
        },
      };
    }
    if (cfg.provider === 'openai') {
      const base = String(cfg.baseUrl || '').replace(/\/+$/, '');
      const body = { model: cfg.model, temperature: 0.2, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: attempt && schema ? p + '\n\nReply with only the JSON object.' : p }] };
      if (schema && attempt === 0) body.response_format = { type: 'json_schema', json_schema: { name: 'reply', schema, strict: false } };
      else if (schema && attempt === 1) body.response_format = { type: 'json_object' };
      const headers = { 'content-type': 'application/json' };
      if (cfg.apiKey) headers.authorization = 'Bearer ' + cfg.apiKey;
      return { url: base + '/chat/completions', init: { method: 'POST', headers, body: JSON.stringify(body) } };
    }
    throw new Error(`${cfg.provider} runs inside Chrome, not over HTTP`);
  }

  /** Z.ai uses HTTP 429 for several different failures, including account access errors. */
  function zaiFailure(response, status) {
    const error = response && response.error;
    const code = String((error && error.code) || '');
    const reasons = {
      1113: 'Account has insufficient balance or no applicable package. Check free API access.',
      1302: 'Request rate limit reached.',
      1305: 'Service temporarily overloaded.',
      1308: 'Account usage limit reached.',
      1309: 'Subscription has expired.',
      1310: 'Weekly or monthly usage limit reached.',
      1311: 'Account does not have access to this model.',
      1313: 'Account request frequency restricted.',
      1314: 'Enterprise package expired.',
      1315: 'API key is restricted to a coding package. Check Standard API key access.',
    };
    const account = [401, 403].includes(status) || (status === 429 && code && !['1302', '1305'].includes(code));
    const temporary = !account && [429, 500, 502, 503, 504].includes(status);
    const reason = reasons[code] || (/^131[6-9]$|^132[01]$/.test(code) ? 'Account usage or spend limit reached.' : '') || (typeof error?.message === 'string' ? error.message.slice(0, 180) : status === 0 ? 'Network request failed.' : 'API request failed.');
    return { status, code: /^\d+$/.test(code) ? code : '', reason, kind: account ? 'account' : temporary ? 'temporary' : 'other' };
  }

  function zaiFailureText(failure) {
    return `${failure.status ? 'HTTP ' + failure.status : 'Network error'}${failure.code ? ' (Z.ai ' + failure.code + ')' : ''}: ${failure.reason}`;
  }

  /** The reply text from a provider's JSON response. */
  function readResponse(cfg, json) {
    cfg = normalizeConfig(cfg);
    if (!json || typeof json !== 'object') throw new Error('empty reply');
    if (json.error) throw new Error(typeof json.error === 'string' ? json.error : json.error.message || JSON.stringify(json.error).slice(0, 200));
    if (cfg.provider === 'gemma') {
      const candidate = json.candidates && json.candidates[0];
      if (candidate && candidate.finishReason === 'MAX_TOKENS') throw new Error('Gemma reached its output limit; try generating one document at a time.');
      const parts = candidate && candidate.content && candidate.content.parts;
      const answer = (parts || []).filter((part) => !part.thought && typeof part.text === 'string').map((part) => part.text).join('');
      if (!answer.trim()) throw new Error('Gemma returned no answer.');
      return answer;
    }
    if (cfg.provider === 'ollama') {
      if (json.done_reason === 'length') throw new Error('the local model reached its output limit; try generating one document at a time');
      return (json.message && json.message.content) || '';
    }
    if (cfg.provider === 'claude') {
      if (json.stop_reason === 'refusal') throw new Error('the model declined');
      return (json.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    }
    const c = json.choices && json.choices[0];
    const content = (c && c.message && (c.message.content || '')) || '';
    if (cfg.provider === 'zai') {
      if (c && c.finish_reason === 'length') throw new Error('Z.ai reached its output limit. Try a smaller batch.');
      if (typeof content !== 'string' || !content.trim()) throw new Error('Z.ai returned no usable answer.');
    }
    return content;
  }

  /** What's missing before a provider can run, or ''. */
  function problem(cfg) {
    cfg = normalizeConfig(cfg);
    if (!cfg || cfg.provider === 'nano' || cfg.provider === 'rules') return '';
    if (cfg.provider === 'gemma') {
      if (!GEMMA_MODELS.includes(cfg.model)) return 'Select one of the approved free Gemma 4 models (26B or 31B).';
      return cfg.apiKey ? '' : 'Add an API key from your Google AI Studio free-tier project.';
    }
    if (cfg.provider === 'zai') {
      if (!ZAI_MODELS.includes(cfg.model)) return 'Select an approved free GLM Flash text model.';
      return cfg.apiKey ? '' : 'Add your Z.ai Standard API key in Settings.';
    }
    if (cfg.provider === 'ollama') return !cfg.model ? 'Choose or enter an installed Ollama model in options.' : /(?:[-:]cloud)(?:$|[:/])/i.test(cfg.model) ? 'Choose a downloaded local model for Ollama.' : '';
    if (cfg.provider === 'claude') return cfg.apiKey ? '' : 'Add your Anthropic API key in options (Claude API).';
    if (cfg.provider === 'openai') return !cfg.baseUrl ? 'Set the server address in options (AI model).' : !cfg.model ? 'Set the model name in options (AI model).' : '';
    return `unknown provider "${cfg.provider}"`;
  }

  /**
   * async (prompt, schema) => text for an HTTP provider. Servers that don't support JSON-schema
   * output get plain-JSON mode, then free text (the parsers find the JSON in the reply).
   */
  function completer(cfg, fetchImpl, usageTracker) {
    cfg = normalizeConfig(cfg);
    const f = fetchImpl || fetch;
    return async function complete(prompt, schema) {
      const why = problem(cfg);
      if (why) throw new Error(why);
      const gemma = cfg.provider === 'gemma';
      const zai = cfg.provider === 'zai';
      if ((gemma || zai) && !usageTracker) throw new Error(`${gemma ? 'Gemma' : 'Z.ai'} usage tracking is required before making a request.`);
      let last = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        const { url, init } = buildRequest(cfg, prompt, schema, attempt);
        const reservation = gemma || zai ? await usageTracker.reserve(cfg.model, init.body, cfg.limits) : null;
        let res;
        try {
          res = await f(url, Object.assign({ signal: AbortSignal.timeout ? AbortSignal.timeout(cfg.provider === 'ollama' ? 240000 : 120000) : undefined }, init));
        } catch (e) {
          if (zai && reservation) await usageTracker.record(reservation, null, 0);
          throw new Error(`could not reach ${new URL(url).host}: ${e.message || e}${/localhost|127\.0\.0\.1/.test(url) ? ' (is the server running, and does it allow this extension? see docs/models.md)' : ''}`);
        }
        let json = null;
        try {
          json = await res.json();
        } catch (_) {}
        if (reservation) await usageTracker.record(reservation, json, res.status, res.headers && res.headers.get('retry-after'));
        if (res.ok) return readResponse(cfg, json);
        last = new Error(zai ? zaiFailureText(zaiFailure(json, res.status)) : `${res.status} from ${new URL(url).host}: ${(json && json.error && (json.error.message || json.error)) || res.statusText}`.slice(0, 300));
        if (res.status === 403 && /:11434/.test(url))
          last = new Error('Ollama refused the extension (403). Allow it: run  launchctl setenv OLLAMA_ORIGINS "chrome-extension://*"  then quit and reopen Ollama (see docs/models.md)');
        if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 429) break; // not a format problem
        if (zai || (gemma && res.status !== 400 && res.status !== 422)) break;
        if (!schema) break;
      }
      throw last;
    };
  }

  JC.llm = { PROVIDERS, PRESETS, GEMMA_MODELS, GOOGLE_API, ZAI_MODELS, ZAI_API, normalizeConfig, gemmaConfig, zaiConfig, buildRequest, readResponse, completer, problem, zaiFailure, zaiFailureText };
  if (typeof module !== 'undefined' && module.exports) module.exports = JC.llm;
})(typeof globalThis !== 'undefined' ? globalThis : self);
