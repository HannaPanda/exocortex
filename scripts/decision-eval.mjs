/**
 * Measures the decision engine's two shadow questions (issue #108, ADR-127)
 * on the versioned, synthetic eval set in `evals/decisions/v1.json`:
 *
 * - search relevance: one call per query, one yes/no per hit, compared with
 *   the hand labels (relevant, irrelevant, either);
 * - the memory capture gate: one call per session transcript, compared with
 *   whether the session is worth distilling.
 *
 *   node scripts/decision-eval.mjs                 # report from the cache, ask what is missing
 *   node scripts/decision-eval.mjs --no-cache      # ask everything again
 *   node scripts/decision-eval.mjs --json /tmp/r.json
 *
 * It imports the questions and the verdict functions from the build of
 * `@exocortex/ai` (`pnpm --filter @exocortex/ai build` first), so what is
 * measured is what the worker asks. What it sends to OpenRouter is the eval
 * set and nothing else, never workspace content. Every answer is cached in
 * `evals/decisions/results/jev-answers.json` by the hash of everything that
 * shaped it, latency and price included, so a rerun or a threshold sweep
 * costs nothing and the committed file is the raw evidence.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  decisionConfidence,
  hitMatchesLiterally,
  JEV_DECISION_MODEL,
  judgeMemorySession,
  judgeSearchHits,
  MAX_DISTILL_TRANSCRIPT_CHARS,
  MEMORY_GATE_THRESHOLD,
  OpenRouterDecisionProvider,
  SEARCH_DROP_THRESHOLD,
  SEARCH_RELEVANT_THRESHOLD,
  searchShadowVerdicts,
  transcriptTail,
} from '../packages/ai/dist/index.js';
import { createLogger } from '../packages/logger/dist/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EVAL_SET = join(ROOT, 'evals/decisions/v1.json');
const CACHE = join(ROOT, 'evals/decisions/results/jev-answers.json');
/** The whole evaluation may spend at most this, in micro-USD (one euro is more). */
const BUDGET_MICRO_USD = 1_000_000;

function parseArgs(argv) {
  const args = { cache: true, json: null };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--no-cache') args.cache = false;
    else if (flag === '--json') args.json = argv[(index += 1)];
    else if (flag === '--help') args.help = true;
    else throw new Error(`Unknown flag ${flag}`);
  }
  return args;
}

function apiKey() {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
  const line = readFileSync(join(ROOT, '.env'), 'utf8').match(/^OPENROUTER_API_KEY=(.*)$/m);
  if (!line) throw new Error('OPENROUTER_API_KEY is neither in the environment nor in .env');
  return line[1].trim().replace(/^"|"$/g, '');
}

/** A decision provider that answers from the cache and asks only what it lacks. */
function cachedProvider({ useCache }) {
  const cache = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, 'utf8')) : {};
  let live = null;
  let spent = 0;
  let asked = 0;
  return {
    id: 'cached',
    cache,
    stats: () => ({ asked, spent }),
    async decide(request) {
      const key = createHash('sha256')
        .update(JSON.stringify([request.model, request.state, request.questions]))
        .digest('hex')
        .slice(0, 24);
      if (useCache && cache[key]) return cache[key];
      if (spent >= BUDGET_MICRO_USD) throw new Error('The evaluation budget is spent');
      live ??= new OpenRouterDecisionProvider({
        apiKey: apiKey(),
        baseUrl: process.env.OPENROUTER_BASE_URL ?? 'https://openrouter.ai/api/v1',
        logger: createLogger({ name: 'decision-eval', level: 'warn' }),
        appUrl: 'https://exocortex.app',
      });
      const result = await live.decide(request);
      asked += 1;
      spent += result.costMicroUsd ?? 0;
      cache[key] = result;
      return result;
    },
    save() {
      mkdirSync(dirname(CACHE), { recursive: true });
      const sorted = Object.fromEntries(
        Object.entries(cache).sort(([a], [b]) => a.localeCompare(b)),
      );
      writeFileSync(CACHE, `${JSON.stringify(sorted, null, 2)}\n`);
    },
  };
}

function percentile(values, share) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
}

function pct(part, whole) {
  return whole === 0 ? null : Math.round((1000 * part) / whole) / 10;
}

async function evaluateSearch(cases, decisions) {
  const hits = [];
  const calls = [];
  for (const item of cases) {
    const shown = item.hits.map((hit) => ({
      title: hit.title,
      excerpt: hit.excerpt,
      keywordMatch: hitMatchesLiterally(item.query, hit.title, hit.excerpt),
    }));
    const judgement = await judgeSearchHits({
      decisions,
      query: item.query,
      hits: shown,
      correlationId: `decision-eval-${item.id}`,
    });
    calls.push(judgement);
    const verdicts = searchShadowVerdicts(shown, judgement.probabilities);
    item.hits.forEach((hit, index) => {
      hits.push({
        case: item.id,
        kind: item.kind,
        rank: index + 1,
        title: hit.title,
        gold: hit.relevant,
        keywordMatch: shown[index].keywordMatch,
        probability: judgement.probabilities[index],
        ...verdicts[index],
      });
    });
  }
  return { hits, calls };
}

function searchMetrics(hits, threshold = SEARCH_RELEVANT_THRESHOLD, drop = SEARCH_DROP_THRESHOLD) {
  const labelled = hits.filter((hit) => hit.gold !== null);
  const correct = labelled.filter((hit) => hit.probability >= threshold === hit.gold).length;
  const relevant = labelled.filter((hit) => hit.gold === true);
  const irrelevant = labelled.filter((hit) => hit.gold === false);
  const dropped = (hit) => hit.probability < drop && !hit.keywordMatch;
  return {
    labelled: labelled.length,
    accuracy: pct(correct, labelled.length),
    // A relevant hit a productive rerank would have dropped: the failure that matters.
    harmfulDrops: relevant.filter(dropped).length,
    relevantHits: relevant.length,
    // An irrelevant hit it would have dropped: what a rerank would gain.
    usefulDrops: irrelevant.filter(dropped).length,
    irrelevantHits: irrelevant.length,
    // Literal matches the engine alone would have dropped; the protection keeps them.
    keywordJudgedBelowDrop: hits.filter((hit) => hit.keywordMatch && hit.probability < drop).length,
    keywordMatches: hits.filter((hit) => hit.keywordMatch).length,
  };
}

async function evaluateMemory(cases, decisions) {
  const sessions = [];
  for (const item of cases) {
    const judgement = await judgeMemorySession({
      decisions,
      transcript: transcriptTail(item.transcript, MAX_DISTILL_TRANSCRIPT_CHARS),
      correlationId: `decision-eval-${item.id}`,
    });
    sessions.push({ case: item.id, gold: item.worth, ...judgement });
  }
  return sessions;
}

function memoryMetrics(sessions, threshold = MEMORY_GATE_THRESHOLD) {
  const worth = sessions.filter((session) => session.gold);
  const notWorth = sessions.filter((session) => !session.gold);
  const skipped = (session) => session.probability < threshold;
  return {
    threshold,
    falseNegatives: worth.filter(skipped).length,
    worth: worth.length,
    savedCalls: notWorth.filter(skipped).length,
    notWorth: notWorth.length,
  };
}

function callStats(calls) {
  const latencies = calls.map((call) => call.latencyMs);
  const cost = calls.reduce((sum, call) => sum + (call.costMicroUsd ?? 0), 0);
  return {
    calls: calls.length,
    latencyP50: percentile(latencies, 0.5),
    latencyP95: percentile(latencies, 0.95),
    costMicroUsd: cost,
    costUnknown: calls.filter((call) => call.costMicroUsd === null).length,
    inputTokens: calls.reduce((sum, call) => sum + call.inputTokens, 0),
    models: [...new Set(calls.map((call) => call.model))],
  };
}

function printReport(report) {
  const { search, memory } = report;
  console.log(`Eval set v${report.version}, model ${report.model}`);
  console.log(
    `  answered by ${[...new Set([...search.calls.models, ...memory.calls.models])].join(', ')}`,
  );
  console.log('\nSearch relevance');
  console.log(
    `  ${search.calls.calls} calls, p50 ${search.calls.latencyP50} ms, p95 ${search.calls.latencyP95} ms, ` +
      `${search.calls.inputTokens} input tokens, ${search.calls.costMicroUsd} micro-USD`,
  );
  const m = search.metrics;
  console.log(
    `  accuracy at ${SEARCH_RELEVANT_THRESHOLD}: ${m.accuracy} % of ${m.labelled} labelled hits`,
  );
  console.log(
    `  harmful drops at ${SEARCH_DROP_THRESHOLD}: ${m.harmfulDrops} of ${m.relevantHits} relevant hits`,
  );
  console.log(
    `  useful drops at ${SEARCH_DROP_THRESHOLD}: ${m.usefulDrops} of ${m.irrelevantHits} irrelevant hits`,
  );
  console.log(
    `  literal matches below the drop threshold: ${m.keywordJudgedBelowDrop} of ${m.keywordMatches} (kept by the protection)`,
  );
  for (const [kind, metrics] of Object.entries(search.byKind)) {
    console.log(
      `    ${kind.padEnd(16)} accuracy ${metrics.accuracy} %, harmful ${metrics.harmfulDrops}/${metrics.relevantHits}, useful ${metrics.usefulDrops}/${metrics.irrelevantHits}`,
    );
  }
  console.log('  drop threshold sweep (harmful / useful):');
  for (const row of search.sweep) {
    console.log(
      `    ${row.drop.toFixed(2)}  ${row.harmfulDrops}/${row.relevantHits}  ${row.usefulDrops}/${row.irrelevantHits}`,
    );
  }
  console.log('  misjudged labelled hits:');
  for (const hit of search.hits.filter(
    (h) => h.gold !== null && h.probability >= SEARCH_RELEVANT_THRESHOLD !== h.gold,
  )) {
    console.log(
      `    ${hit.case} #${hit.rank} gold=${hit.gold} p=${hit.probability.toFixed(2)} kw=${hit.keywordMatch}`,
    );
  }

  console.log('\nMemory capture gate');
  console.log(
    `  ${memory.calls.calls} calls, p50 ${memory.calls.latencyP50} ms, p95 ${memory.calls.latencyP95} ms, ` +
      `${memory.calls.inputTokens} input tokens, ${memory.calls.costMicroUsd} micro-USD`,
  );
  for (const row of memory.sweep) {
    console.log(
      `  threshold ${row.threshold.toFixed(2)}: false negatives ${row.falseNegatives}/${row.worth}, saved calls ${row.savedCalls}/${row.notWorth}`,
    );
  }
  for (const session of memory.sessions) {
    console.log(
      `    ${session.case.padEnd(20)} worth=${String(session.gold).padEnd(5)} p=${session.probability.toFixed(2)}`,
    );
  }
  console.log(`\nAsked now: ${report.asked} calls, ${report.spentMicroUsd} micro-USD`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('node scripts/decision-eval.mjs [--no-cache] [--json <file>]');
    return;
  }
  const evalSet = JSON.parse(readFileSync(EVAL_SET, 'utf8'));
  const decisions = cachedProvider({ useCache: args.cache });
  try {
    const search = await evaluateSearch(evalSet.search, decisions);
    const sessions = await evaluateMemory(evalSet.memory, decisions);
    const kinds = [...new Set(search.hits.map((hit) => hit.kind))];
    const report = {
      version: evalSet.version,
      model: JEV_DECISION_MODEL,
      search: {
        calls: callStats(search.calls),
        metrics: searchMetrics(search.hits),
        meanConfidence: decisionConfidence(search.hits.map((hit) => hit.probability)),
        byKind: Object.fromEntries(
          kinds.map((kind) => [
            kind,
            searchMetrics(search.hits.filter((hit) => hit.kind === kind)),
          ]),
        ),
        sweep: [0.05, 0.1, 0.2, 0.3, 0.5].map((drop) => ({
          drop,
          ...searchMetrics(search.hits, SEARCH_RELEVANT_THRESHOLD, drop),
        })),
        hits: search.hits,
      },
      memory: {
        calls: callStats(sessions),
        meanConfidence: decisionConfidence(sessions.map((session) => session.probability)),
        sweep: [0.05, 0.1, 0.2, 0.3, 0.5].map((threshold) => memoryMetrics(sessions, threshold)),
        sessions: sessions.map(({ case: id, gold, probability }) => ({
          case: id,
          gold,
          probability,
        })),
      },
      asked: decisions.stats().asked,
      spentMicroUsd: decisions.stats().spent,
    };
    printReport(report);
    if (args.json) writeFileSync(args.json, `${JSON.stringify(report, null, 2)}\n`);
  } finally {
    decisions.save();
  }
}

await main();
