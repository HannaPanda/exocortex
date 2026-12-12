// Variant B: the same task through a Strands Agents loop. Everything except
// the loop is eXocortex's own: the system prompt (buildSystemPrompt), the tool
// definitions, the tool execution and its policy layer (createToolRunner:
// service token per user, ADR-030 trust boundary, write mode, ledger hints,
// exo_toolbox), the fixture sandbox shape and the eval deciders.
//
// usage: node run-b.mjs <modelSlug> <repetitions> [caseNameFilter]
//   modelSlug: an ai_model slug; a `cline-pass/...` slug goes through the
//   Cline preset, anything else through OpenRouter.
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';

import {
  AfterModelCallEvent,
  AfterToolCallEvent,
  Agent,
  BeforeToolCallEvent,
  FunctionTool,
} from '@strands-agents/sdk';
import { OpenAIModel } from '@strands-agents/sdk/models/openai';

import { API, ARGS, FLAGS, OUT, REPO, requireWorkspace, sleep, WORKSPACE_ID } from './lib.mjs';

const R = (p) => `${REPO}/${p}`;
const { createToolRunner } = await import(R('apps/worker/dist/tool-runner.js'));
const { buildSystemPrompt } = await import(R('apps/worker/dist/system-prompt.js'));
const { createSettingsReader } = await import(R('apps/worker/dist/settings-reader.js'));
const { createPrismaClient } = await import(R('packages/database/dist/index.js'));
const { toolOfferNote, selectToolDomains } = await import(R('packages/mcp-tools/dist/index.js'));
const { issueServiceToken } = await import(R('packages/auth/dist/index.js'));
const { PROVIDER_PRESETS } = await import(R('packages/ai/dist/index.js'));
const { evaluateAssertions, outcomeOf } = await import(R('apps/api/dist/evals/eval-assertions.js'));
const { serializeMarkdown, yjsStateToProseMirrorJson } = await import(
  R('packages/editor/dist/index.js')
);

requireWorkspace();
const [modelSlug, reps = '3', filter = ''] = ARGS;
const executor = FLAGS.executor ?? 'concurrent';
const cases = JSON.parse(fs.readFileSync(new URL('./cases.json', import.meta.url))).filter((c) =>
  c.name.includes(filter),
);
// The offer A's runs actually got: the keyword selection (see the doc: the worker's factory drops the routing's choice).

const noop = () => {};
const logger = { info: noop, warn: noop, error: noop, debug: noop, child: () => logger };
const prisma = createPrismaClient();
const settingsFor = createSettingsReader(prisma, logger);
const settings = await settingsFor(WORKSPACE_ID);
const owner = await prisma.user.findFirstOrThrow({
  where: { email: 'johanna@exocortex.app' },
  select: { id: true },
});
const modelRow = await prisma.aiModel.findUniqueOrThrow({ where: { slug: modelSlug } });
const secret = process.env.SERVICE_TOKEN_SECRET;

// --- the model, configured like ChatCompletionsProvider sends it -----------
function strandsModel() {
  const common = {
    api: 'chat',
    params: {
      max_tokens: modelRow.maxOutputTokens ?? 16_000,
      temperature: 0.3,
      reasoning: { effort: 'none' },
    },
  };
  if (modelRow.provider === 'cline') {
    const preset = PROVIDER_PRESETS.cline;
    return new OpenAIModel({
      ...common,
      // The production adapter sends the slug itself as the model id.
      modelId: modelSlug,
      apiKey: process.env.CLINE_API_KEY,
      clientConfig: { baseURL: preset.baseUrl },
    });
  }
  const routing = settings['ai.providerRouting'];
  return new OpenAIModel({
    ...common,
    params: {
      ...common.params,
      usage: { include: true },
      ...(Object.keys(routing ?? {}).length > 0 ? { provider: routing } : {}),
    },
    modelId: modelSlug,
    apiKey: process.env.OPENROUTER_API_KEY,
    clientConfig: { baseURL: process.env.OPENROUTER_BASE_URL ?? 'https://openrouter.ai/api/v1' },
  });
}

// --- REST as the e2e owner, for the sandbox only ---------------------------
function bearer() {
  return issueServiceToken({ secret, userId: owner.id, purpose: 'ai-tools', ttlSeconds: 600 })
    .token;
}
async function rest(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${bearer()}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}
async function createPage(parentId, title, markdown) {
  const r = await rest('POST', `/api/workspaces/${WORKSPACE_ID}/import/markdown`, {
    parentId,
    title,
    markdown: markdown.length > 0 ? markdown : ' ',
  });
  return r.document.id;
}
async function readText(documentId) {
  const row = await prisma.documentContent.findUnique({
    where: { documentId },
    select: { yjsState: true, document: { select: { archivedAt: true } } },
  });
  if (row === null || row.document.archivedAt !== null) return null;
  return serializeMarkdown(yjsStateToProseMirrorJson(row.yjsState)).trim();
}
async function liveSubtree(rootId) {
  const found = [];
  let frontier = [rootId];
  for (let depth = 0; depth < 20 && frontier.length > 0; depth += 1) {
    const rows = await prisma.document.findMany({
      where: { parentId: { in: frontier }, archivedAt: null },
      select: { id: true },
    });
    found.push(...rows.map((r) => r.id));
    frontier = rows.map((r) => r.id);
  }
  return found;
}

/** What the fixture pages look like after the run, as the eval settlement reads them. */
async function sandboxFacts(container, ids, baseline) {
  const pages = {};
  let changedPages = 0;
  for (const [key, id] of Object.entries(ids)) {
    pages[key] = await readText(id);
    if (pages[key] !== baseline[key]) changedPages += 1;
  }
  const live = await liveSubtree(container);
  const createdPages = live.filter((id) => !Object.values(ids).includes(id)).length;
  return { pages, changedPages, createdPages };
}

/** The attempt's metrics in the shape of `evalAttemptMetricsSchema`. */
function attemptMetrics({ status, error, durationMs, usage, turns, calls, systemPrompt, answer }) {
  const tools = {};
  for (const call of calls) tools[call.name] = (tools[call.name] ?? 0) + 1;
  const inputTokens = usage.inputTokens ?? 0;
  const outputTokens = usage.outputTokens ?? 0;
  const priceIn = modelRow.inputMicroUsdPerMTok ?? 0;
  const priceOut = modelRow.outputMicroUsdPerMTok ?? 0;
  return {
    runStatus: status,
    errorCode: error === null ? null : 'strands_error',
    durationMs,
    inputTokens,
    outputTokens,
    cachedInputTokens: usage.cacheReadInputTokens ?? 0,
    // List-price estimate, uncached: Strands does not pass OpenRouter's billed cost through.
    costMicroUsd: Math.round((inputTokens * priceIn + outputTokens * priceOut) / 1e6),
    costEstimated: true,
    usedOwnKey: false,
    turns,
    toolCalls: calls.length,
    failedToolCalls: calls.filter((x) => x.isError).length,
    tools,
    providers: [],
    providerSwitches: 0,
    contextChars: systemPrompt.length,
    contextTokens: null,
    compactions: 0,
    humanCheckpoints: 0,
    proposedChanges: 0,
    answerChars: answer.length,
  };
}

// --- one attempt -------------------------------------------------------------
async function attempt(c, repetition) {
  const container = await createPage(
    null,
    `S376 Strands-Sandbox ${c.name.slice(5, 40)} #${repetition}`,
    'Sandbox des Spikes #376.',
  );
  const ids = {};
  for (const page of c.fixture.pages) {
    ids[page.key] = await createPage(
      page.parentKey ? ids[page.parentKey] : container,
      page.title,
      page.markdown,
    );
  }
  await sleep(500);
  const baseline = {};
  for (const [key, id] of Object.entries(ids)) baseline[key] = await readText(id);
  const startId = c.fixture.startKey ? ids[c.fixture.startKey] : container;

  const runner = createToolRunner({
    apiUrl: API,
    serviceTokenSecret: secret,
    serviceTokenTtlSeconds: 900,
    userId: owner.id,
    includeMutating: settings['ai.mutatingToolsEnabled'],
    mutationPolicy: settings['ai.untrustedContentPolicy'],
    writeMode: 'direct',
    webFetchesPerRun: settings['ai.webResearchEnabled']
      ? settings['ai.webResearchMaxFetchesPerRun']
      : 0,
    taskText: c.prompt,
    requiredDomains: [],
    offeredDomains: selectToolDomains({ text: c.prompt, requiredDomains: [] }),
    allowedDomains: null,
    confinedWorkspaceId: WORKSPACE_ID, // an eval attempt is held to its workspace, as in A
    confinedPageRootId: container,
    externalTools: null,
    logger,
    toolCallTimeoutMs: 60_000,
    agentSession: { externalId: `s376-${randomUUID()}`, label: 'Spike #376 Strands' },
    runId: randomBytes(12).toString('hex').slice(0, 24),
    describeImage: null,
  });

  const prompt = await buildSystemPrompt({
    prisma,
    workspaceId: WORKSPACE_ID,
    basePrompt: settings['ai.systemPrompt'],
    maxRuleChars: 20_000,
    documentId: startId,
    userId: owner.id,
    databaseViewId: null,
    conversationId: 's376-no-conversation',
    pinnedContextMaxChars: settings['ai.pinnedContextMaxChars'],
    appUrl: process.env.APP_URL ?? null,
    search: { hybrid: null, keyword: null },
    toolsAvailable: true,
    includePageContent: settings['ai.pageContextEnabled'],
    pageContentMaxChars: settings['ai.pageContextMaxChars'],
    logger,
  });
  const offer = runner.toolContext();
  const note = toolOfferNote({ offered: offer.domains, closed: offer.closedDomains });
  const systemPrompt = [prompt.prompt, note].filter(Boolean).join('\n\n');

  // Adapter: one Strands FunctionTool per definition the runner offers. The
  // callback goes through runner.run, so the policy layer stays the one place
  // that decides (ADR-030) and keeps the ledger hints (#216/#217).
  const calls = [];
  const toStrands = (def) =>
    new FunctionTool({
      name: def.name,
      description: def.description,
      inputSchema: def.parameters,
      callback: async (input) => {
        const started = Date.now();
        const outcome = await runner.run({
          name: def.name,
          argumentsJson: JSON.stringify(input ?? {}),
          correlationId: `s376-${randomUUID()}`,
        });
        calls.push({
          name: def.name,
          isError: outcome.isError,
          refused: outcome.refused,
          ms: Date.now() - started,
          ...(outcome.isError ? { error: outcome.text.slice(0, 200) } : {}),
        });
        if (outcome.isError) throw new Error(outcome.text);
        return outcome.text;
      },
    });
  const agent = new Agent({
    model: strandsModel(),
    systemPrompt,
    tools: runner.definitions.map(toStrands),
    printer: false,
    toolExecutor: executor, // the SDK default is concurrent; the production loop runs calls one after another
  });
  // exo_toolbox widens runner.definitions mid-run; mirror it into the registry.
  agent.addHook(AfterToolCallEvent, () => {
    const known = new Set(agent.tools.map((t) => t.name));
    const added = runner.definitions.filter((d) => !known.has(d.name));
    if (added.length > 0) agent.toolRegistry.add(added.map(toStrands));
  });
  let turns = 0;
  agent.addHook(AfterModelCallEvent, () => {
    turns += 1;
  });
  const maxIterations = settings['ai.maxToolIterations'];
  let refusedForLimit = 0;
  agent.addHook(BeforeToolCallEvent, (event) => {
    if (turns > maxIterations) {
      refusedForLimit += 1;
      event.cancel = 'Werkzeuglimit erreicht.';
    }
  });

  const started = Date.now();
  let status = 'completed';
  let answer = '';
  let usage = { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0 };
  let error = null;
  try {
    const result = await agent.invoke(c.prompt);
    answer = result.toString();
    usage = result.metrics?.accumulatedUsage ?? usage;
  } catch (e) {
    status = 'failed';
    error = String(e?.message ?? e).slice(0, 300);
  }
  const durationMs = Date.now() - started;
  await sleep(1500);

  const { pages, changedPages, createdPages } = await sandboxFacts(container, ids, baseline);
  const metrics = attemptMetrics({
    status,
    error,
    durationMs,
    usage,
    turns,
    calls,
    systemPrompt,
    answer,
  });
  const facts = { runStatus: status, answer, metrics, pages, changedPages, createdPages };
  const assertions = evaluateAssertions(c, facts);
  const outcome = outcomeOf(status, assertions);

  // Clean up: only the container this attempt created, with everything under it.
  try {
    await rest('POST', `/api/documents/${container}/archive`);
    await rest('DELETE', `/api/documents/${container}`);
  } catch (e) {
    console.error('cleanup failed for', container, String(e.message).slice(0, 120));
  }
  return {
    caseName: c.name,
    repetition,
    outcome,
    metrics,
    sequence: calls.map((x) => x.name),
    callErrors: calls.filter((x) => x.isError).map((x) => `${x.name}: ${x.error}`),
    refusedForLimit,
    failed: assertions.filter((a) => a.passed === false).map((a) => a.id),
    answer: answer.slice(0, 600),
    error,
    promptSections: prompt.sections.map((s) => s.key),
    systemPromptChars: systemPrompt.length,
    toolSchemaChars: offer.schemaChars,
    offeredTools: offer.offered,
    domains: offer.domains,
  };
}

const attempts = [];
for (let rep = 1; rep <= Number(reps); rep += 1) {
  for (const c of cases) {
    const a = await attempt(c, rep);
    attempts.push(a);
    console.log(
      a.caseName.slice(5, 42).padEnd(38),
      rep,
      a.outcome,
      a.metrics.runStatus,
      'turns',
      a.metrics.turns,
      'calls',
      a.metrics.toolCalls,
      'fail',
      a.metrics.failedToolCalls,
      'in',
      a.metrics.inputTokens,
      'cached',
      a.metrics.cachedInputTokens,
      'out',
      a.metrics.outputTokens,
      'ms',
      a.metrics.durationMs,
      'cost~',
      a.metrics.costMicroUsd,
      '|',
      a.sequence.join(','),
      '|',
      a.failed.join(','),
      a.error ?? '',
    );
  }
}
const file = `${OUT}b-${executor}-${modelSlug.replace(/\W+/g, '_')}-${Date.now()}.json`;
fs.writeFileSync(file, JSON.stringify({ modelSlug, attempts }, null, 2));
console.log('wrote', file);
await prisma.$disconnect();
