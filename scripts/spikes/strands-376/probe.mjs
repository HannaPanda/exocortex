// Capability probes for Strands 1.28.0 against the configured Cline preset:
// streaming events, cancellation mid-tool, provider error, unknown tool.
// usage: node probe.mjs
import { Agent, FunctionTool } from '@strands-agents/sdk';
import { OpenAIModel } from '@strands-agents/sdk/models/openai';

import { REPO } from './lib.mjs';

const { PROVIDER_PRESETS } = await import(`${REPO}/packages/ai/dist/index.js`);
const model = (modelId) =>
  new OpenAIModel({
    api: 'chat',
    modelId,
    apiKey: process.env.CLINE_API_KEY,
    clientConfig: { baseURL: PROVIDER_PRESETS.cline.baseUrl },
    params: { max_tokens: 2000, temperature: 0.3, reasoning: { effort: 'none' } },
  });
const M = 'cline-pass/deepseek-v4.1-flash';
const out = {};

// 1. Streaming: which event types arrive, and is usage there.
{
  const agent = new Agent({ model: model(M), printer: false, systemPrompt: 'Antworte knapp.' });
  const types = {};
  let usage = null;
  for await (const event of agent.stream('Sag Hallo in drei Wörtern.')) {
    const t = event.type ?? 'unknown';
    types[t] = (types[t] ?? 0) + 1;
    if (t === 'agentResultEvent') usage = event.result?.metrics?.accumulatedUsage ?? null;
  }
  out.streaming = { eventTypes: types, usage };
}

// 2. Cancellation while a slow tool runs: does the tool see the signal, what is the stop reason.
{
  let sawAbort = false;
  const slow = new FunctionTool({
    name: 'langsam',
    description:
      'Liefert nach einigen Sekunden die Uhrzeit. Muss vor jeder Antwort aufgerufen werden.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    callback: async (_input, ctx) =>
      new Promise((resolve) => {
        const timer = setTimeout(() => resolve('12:00'), 6000);
        ctx.agent?.cancelSignal?.addEventListener('abort', () => {
          sawAbort = true;
          clearTimeout(timer);
          resolve('abgebrochen');
        });
      }),
  });
  const agent = new Agent({ model: model(M), printer: false, tools: [slow] });
  const started = Date.now();
  setTimeout(() => agent.cancel(), 2500);
  let stopReason = null;
  let thrown = null;
  try {
    stopReason = (await agent.invoke('Wie spät ist es? Benutze das Werkzeug.')).stopReason;
  } catch (e) {
    thrown = e?.name ?? String(e);
  }
  out.cancel = { stopReason, thrown, toolSawAbort: sawAbort, ms: Date.now() - started };
}

// 3. Provider error: an unknown model id.
{
  const agent = new Agent({ model: model('cline-pass/no-such-model'), printer: false });
  const started = Date.now();
  try {
    await agent.invoke('Hallo');
    out.providerError = { thrown: null };
  } catch (e) {
    out.providerError = {
      thrown: e?.name,
      message: String(e?.message).slice(0, 160),
      ms: Date.now() - started,
    };
  }
}

console.log(JSON.stringify(out, null, 2));
