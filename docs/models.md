# AI models in Job Copilot

Job Copilot uses a language model for four jobs:

| Task | What it does | When |
|---|---|---|
| **Field check** | Says which profile field fits each filled box ("Middle Name" is not your full name) | After every autofill |
| **Answer check** | Says ok / wrong / unsure for each answer that wasn't copied straight from your profile | After every autofill |
| **Answers** | Drafts answers to questions left open, from your profile and resume only | After every autofill |
| **Tailoring** | Writes a tailored resume (summary, bullets per job, skills), a cover letter, or both | When you click **Prepare resume or cover letter** |

Pick the model in **Options → AI model**. **Test the model** sends a one-line prompt and shows the reply.

## Which model to pick

| Model | Cost | Privacy | Quality | Setup |
|---|---|---|---|---|
| **Chrome's on-device AI (Gemini Nano)** (default) | free | never leaves your computer | fine for checks and short answers, weak for tailoring | none (Chrome downloads it once) |
| **No language model** | free | stays on your computer | deterministic field filling, keyword-ranked resume and editable cover-letter template | none |
| **Z.ai GLM Flash** | free text models | sent to Z.ai | questions, checks and documents; one request at a time | Standard API key |
| **Hosted Google Gemma 4** | free-only models | sent to Google | candidate for checks, questions and documents; local quota tracking | Google AI Studio API key from a free-tier project |
| **Ollama / LM Studio** on your computer | free | never leaves your computer | good with a 7-8B instruct model | install + one setting (below) |
| **Google Gemini API, Groq, OpenRouter** | free tiers available | sent to that service | good to excellent | API key |
| **OpenAI and other paid APIs** | per use | sent to that service | good to excellent | API key |
| **Claude** (Anthropic API) | per use | sent to Anthropic | excellent, especially for tailoring | API key |

Never sent to any model: diversity answers (gender, race, veteran, disability, orientation), signatures, passwords.
Sent: your profile (name, contact, links, work history and details, schools, skills, languages, saved answers), the
resume lines relevant to the questions, and the job description.

## Application answer quality

Hosted AI answer requests include the employer's job posting, the applicant's saved project and work-history details, and resume text. Chrome Nano uses condensed context. Narrative answers are guided toward concrete documented accomplishments and employer-specific reasons, while missing personal facts remain for manual input. Obvious model commentary and job-board/employer mix-ups are left unanswered for retry. Unedited generated answers are excluded from new saved-answer memory. Applicant-edited answers can be remembered on the next application step.

## Low-resource computers

Choose **No language model** when running a local model would slow the computer down. Autofill, resume attachments, saved answers, form navigation and evidence-based questions continue to work. The document editor can rank existing resume bullets and skills against the job and create a factual cover-letter template. Unknown questions are left for the user. If Chrome's selected on-device model cannot generate a draft, the editor uses these local templates and explains the fallback.

For flexible answers and polished documents without local inference, choose **OpenAI-compatible server → Google Gemini Flash-Lite API**, enter your Google AI Studio API key and test the model. [Gemini 3.5 Flash-Lite](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite) is designed for fast, low-cost document processing and supports structured outputs. A hosted service receives the task's applicant and job data.

## Z.ai free text models

Under **Options → AI model**, select **Z.ai GLM Flash (free hosted API with usage tracking)** or open **Z.ai free model and fallback** to configure a backup while keeping your current provider. Create a Standard API key at [Z.ai API keys](https://z.ai/manage-apikey/apikey-list). The available text models are `glm-4.7-flash` and `glm-4.5-flash`, both listed as free in [Z.ai pricing](https://docs.z.ai/guides/overview/pricing#other-pricing). Use an account without a paid balance if pricing changes; the extension cannot verify the account's billing status from its key.

Requests run through the fixed general Z.ai endpoint, one at a time. Z.ai publishes [account-specific concurrency limits](https://docs.z.ai/guides/overview/concept-param#concurrency-limits), so the extension records local request and reported token usage, pauses after overload or rate limiting, and does not impose an arbitrary daily cap. In **Questions & AI answers**, choose either configured free Flash model for a one-off retry. The optional automatic fallback checkbox sends technically failed open questions to the configured Z.ai model after available Nano has been tried. If a free Z.ai model is temporarily overloaded, automatic tasks may try the other free Flash model once. Account access and billing errors are shown with the Z.ai error code and do not trigger model switching. Personal questions returned as ASK_ME remain for review.

## Gemma 4 free-tier quota tracking

Under **Options → AI model**, select **Google Gemma 4 (free hosted API with quota tracking)**, then choose `gemma-4-26b-a4b-it` or `gemma-4-31b-it`. Both are hosted by Google, and [Google currently lists their API inference as free](https://aistudio.google.com/docs/pricing#gemma-4). Use an API key issued by a Google AI Studio project with billing disabled to ensure there is no paid usage if Google's pricing changes. The extension cannot verify a project's billing status from an API key.

The default local caps are 14,400 requests daily, 30 requests per minute and 16,000 input tokens per minute **per model** (reported free quotas). Set lower caps to match your [actual project limits](https://aistudio.google.com/rate-limit). Setting any cap to zero pauses requests. The options page shows each model's usage today and in the last minute, and the side panel shows the active model's daily usage. The counter includes retries, failed requests and model tests and survives browser restarts. Daily counts reset at midnight Pacific. Input tokens are estimated before a request and corrected using Google's usage metadata when available; output tokens are reported separately. Calls from other browsers or apps sharing a project also count against Google's quota but are outside the extension's local counters.

Gemma requests are reserved against the caps before being sent. If a local cap is exceeded, the request is blocked; if Google returns a rate-limit error, the model pauses for the reported interval or daily reset. No paid model or endpoint is selected automatically. Basic autofill continues, and document generation falls back to local profile-based templates when Gemma cannot respond. Existing Google-hosted Gemma model configurations also use the tracked path.

## Optional local model candidates

Ollama runs on macOS, Windows and Linux, using a CPU or a supported GPU. Actual RAM use is higher than the model download size because the runtime, prompt context and browser also need memory. Test the model on your machine before using it for real applications.

| Model | Download size | Suggested use |
|---|---:|---|
| [Qwen3 1.7B](https://ollama.com/library/qwen3:1.7b) | 1.4 GB | Low-memory candidate for all tasks; review generated documents carefully. |
| [Qwen3 4B Instruct](https://ollama.com/library/qwen3:4b-instruct) | 2.5 GB | Candidate for a single local model with more capacity for drafting. |
| [Qwen3.5 2B](https://ollama.com/library/qwen3.5:2b) | ~2.7 GB | Newer compact candidate to compare. |
| [Qwen2.5 1.5B Instruct](https://ollama.com/library/qwen2.5:1.5b-instruct) | 986 MB | Lowest-memory preset for simple checks and short answers. |
| Phi-3.5 mini | 2.2 GB | Existing local alternative. |

Start with Qwen3 1.7B or Qwen2.5 1.5B on a memory-constrained machine. On 8 GB systems, Qwen3 4B Instruct is worth trying if enough memory remains while Chrome runs. Chrome's Gemini Nano may be unavailable on these machines; `chrome://on-device-internals` shows its availability. A larger model or a cloud provider is available when quality matters more than keeping inference local.

Run a repeatable comparison using a fictional applicant and the extension's actual prompts and parsers:

```bash
npm run test:models -- qwen3:1.7b phi3.5 qwen3:4b-instruct
```

Pull the models first. The command reports basic correctness checks, latency and the generated text for review. It covers field checking, answer checking, short answers, resume generation and cover-letter generation.

## Chrome's on-device AI (Gemini Nano)

Needs a recent Chrome on a computer that supports it (enough memory or a GPU). The first time, click **Answer with
on-device AI** in the Job Copilot popup: Chrome downloads the model once (a few GB). Until then the debug log says
"on-device model not downloaded yet".

## Ollama (free, on your computer)

1. Install from ollama.com, then pull a model that follows instructions and writes JSON well:
   ```bash
   ollama pull qwen3:1.7b
   ```
   To try the 4B version, run `ollama pull qwen3:4b-instruct`.
2. Let the extension talk to it. Ollama only accepts requests from websites and extensions you allow:
   ```bash
   OLLAMA_ORIGINS="chrome-extension://*" ollama serve
   ```
   On macOS with the Ollama app, run this once and restart Ollama:
   ```bash
   launchctl setenv OLLAMA_ORIGINS "chrome-extension://*"
   ```
3. In **Options → AI model**, choose **Ollama (local CPU or GPU)**. Pick the downloaded model from the presets, then click **Test the model**. The native local provider uses a bounded 8K context, short question batches and disabled thinking for more predictable latency. Existing OpenAI-compatible Ollama configurations remain supported.

4. Autofill uses the chosen model for open questions and checks. Use **Prepare resume or cover letter** for optional documents. A required, unanswered cover-letter control on the current form preselects cover-letter generation. Approve the selected drafts before autofill attaches their PDFs. You can use your existing resume for a cover-letter-only application.

## LM Studio (free, on your computer)

1. Download a model (for example Qwen2.5 7B Instruct) in LM Studio.
2. **Developer** tab → **Start Server**, and turn on **CORS** in the server settings.
3. In **Options → AI model**: *OpenAI-compatible server*, Preset = *LM Studio*, and the model's identifier as LM Studio
   shows it.

## OpenRouter, Groq, OpenAI, Together…

Any service with an OpenAI-style `/v1/chat/completions` endpoint works: choose *OpenAI-compatible server*, pick a
preset or type the address (it ends in `/v1`), the model name, and your API key. Your data is sent to that service.

## Claude

Choose *Claude*. It uses the API key and model from the **Claude API** section of options (the same key as "Read my
resume with Claude"). Haiku is fast and cheap; Sonnet and Opus write better tailored drafts.

## What Job Copilot sends (for server authors)

**Free Gemma:** `POST https://generativelanguage.googleapis.com/v1beta/models/{approved-model}:generateContent` with the API key in `x-goog-api-key`, a task-specific JSON schema and minimal thinking. Each HTTP attempt is recorded before sending. The response's `usageMetadata` updates input and output token totals, and `candidates[0].content.parts` supplies the text. See [Google's Gemma API guide](https://gemma.ai/deployment/gemini-api/).

**Native Ollama:** `POST http://localhost:11434/api/chat` with `stream: false`, `think: false`, `options.num_ctx: 8192`, and the task schema in `format`. The reply is read from `message.content`. See [Ollama's chat API](https://docs.ollama.com/api/chat).

**OpenAI-compatible:** `POST {address}/chat/completions` with

```json
{
  "model": "<model name>",
  "temperature": 0.2,
  "messages": [{ "role": "system", "content": "…" }, { "role": "user", "content": "<task prompt>" }],
  "response_format": { "type": "json_schema", "json_schema": { "name": "reply", "schema": { "…": "…" }, "strict": false } }
}
```

and an `Authorization: Bearer <key>` header when a key is set. If the server answers with an error, the same request
is retried with `"response_format": { "type": "json_object" }`, then without `response_format` (the prompt already asks
for JSON). The reply text is read from `choices[0].message.content`; it must contain one JSON object.

**Claude:** `POST https://api.anthropic.com/v1/messages` with `output_config.format` set to the task's JSON schema
(retried without it on an error), read from the `text` content blocks.

## Adding another kind of model (for developers)

The tasks live in `extension/src/shared/ai-tasks.js`. Each one builds its prompt and calls

```js
complete(prompt, schema) // -> Promise<string>: the model's reply, containing one JSON object
```

`schema` is a JSON Schema for the reply, or `null` for free text. So a new model only has to provide `complete`:

- **An HTTP API** with a different format: add a provider to `PROVIDERS` in `extension/src/shared/llm.js`, build its
  request in `buildRequest(cfg, prompt, schema, attempt)` and read its reply in `readResponse(cfg, json)`, then add a
  case to `tests/unit/llm.test.mjs`. The options page lists providers from `PROVIDERS` automatically.
- **A model that runs inside Chrome** (another Prompt-API model, WebLLM / WebGPU…): copy `extension/offscreen/nano.js`,
  replace `nanoComplete` with your engine, and route your provider id to it in `runAI` in
  `extension/src/background.js`.

Keep the guardrails: the tasks already limit choices to real options and drop tailored bullets whose numbers aren't in
your data; a provider should never post-process replies in a way that adds facts.
