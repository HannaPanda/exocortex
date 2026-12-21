/**
 * How large the two starting tool lists are, and how often a run had to reach
 * past them (issue #401).
 *
 * Two surfaces start with a tool list: ChatGPT's connector reads
 * `/api/mcp/compact` once, and the built-in AI is offered `core`, `pages` and
 * whatever its router chose on every turn. Both grew without anybody deciding
 * it, so this is the one measurement the stages of #401 are judged by, before
 * and after each:
 *
 *   node scripts/tool-offer-report.mjs                 # sizes only, from the build
 *   node scripts/tool-offer-report.mjs --usage         # plus 30 days of use
 *   node scripts/tool-offer-report.mjs --usage --days 7 --json > /tmp/after.json
 *   node scripts/tool-offer-report.mjs --usage --journal   # plus the API journal
 *   node scripts/tool-offer-report.mjs --cases     # plus the typical runs (issue #429)
 *
 * The sizes are read from `packages/mcp-tools/dist`, so build that package
 * first (`pnpm --filter @exocortex/mcp-tools build`). The compact list is
 * produced by the same handler the API serves it with, meta-tools included,
 * and weighed as the JSON of the `tools/list` result.
 *
 * `--usage` reads two tables, both read-only:
 *
 * - `tool_usage_day` (issue #402, ADR-125): every call on all three surfaces,
 *   the built-in AI (`ai`), MCP over HTTP (`mcp-http`, ChatGPT among them)
 *   and MCP over stdio (`mcp-stdio`), with the dispatcher a call came through
 *   (`via`) and the catalogue tools nobody called in the window.
 * - `ai_run_event` rows of kind `tool_call` for the one figure the count does
 *   not hold: which domains `exo_toolbox` had to open because the first offer
 *   lacked them (`openedDomain`). That count is the number a stage of #401
 *   must not raise.
 *
 * `--cases` adds what the built-in AI's typical runs are sent per turn (issue
 * #429): a chat, a database view and the Telegram meal entry in a workspace
 * with a large external server, built with the worker's own offer from
 * `apps/worker/dist` (`pnpm --filter @exocortex/worker build` first). The
 * same cases hold the ceilings in `apps/worker/src/offer-measurement.test.ts`.
 *
 * `--journal` adds the API journal's "MCP request" lines with an OAuth
 * credential, which is ChatGPT, as far back as journald keeps them: the only
 * record of the HTTP calls from before the count began on 2026-12-14.
 */
import { execFileSync } from 'node:child_process';

import { createPrismaClient } from '../packages/database/dist/index.js';
import {
  ALWAYS_OFFERED_DOMAINS,
  COMPACT_ENDPOINT_EXECUTABLE,
  compactEndpointListed,
  createMcpRequestHandler,
  OPENABLE_DOMAINS,
  TOOL_DISPATCHER_NAMES,
  TOOL_SEARCH_NAME,
  toolSchemaChars,
  toolsFor,
} from '../packages/mcp-tools/dist/index.js';

function parseArgs(argv) {
  const args = {
    usage: false,
    journal: false,
    cases: false,
    days: 30,
    json: false,
    top: 10,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--usage') args.usage = true;
    else if (flag === '--journal') args.journal = true;
    else if (flag === '--cases') args.cases = true;
    else if (flag === '--days') args.days = Number(argv[(index += 1)] ?? '30');
    else if (flag === '--json') args.json = true;
    else if (flag === '--top') args.top = Number(argv[(index += 1)] ?? '10');
    else if (flag === '--help' || flag === '-h') args.help = true;
    else throw new Error(`Unknown argument: ${flag}`);
  }
  return args;
}

const NO_CLIENT = {
  async request() {
    throw new Error('the report never calls a tool');
  },
  async upload() {
    throw new Error('the report never calls a tool');
  },
};

/** The `tools/list` result a connection to this surface is served. */
async function listing(tools, discovery) {
  const handle = createMcpRequestHandler({
    client: NO_CLIENT,
    tools,
    ...(discovery === undefined ? {} : { discovery }),
  });
  const response = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  return response.result.tools;
}

function weigh(entries, top) {
  const sized = entries
    .map((entry) => ({ name: entry.name, bytes: Buffer.byteLength(JSON.stringify(entry)) }))
    .sort((a, b) => b.bytes - a.bytes);
  return {
    tools: entries.length,
    bytes: Buffer.byteLength(JSON.stringify({ tools: entries })),
    largest: sized.slice(0, top),
  };
}

async function sizes(top) {
  const compact = await listing(compactEndpointListed(), {
    catalogue: toolsFor('mcp'),
    executable: COMPACT_ENDPOINT_EXECUTABLE,
  });
  const full = await listing(toolsFor('mcp'));
  const perDomain = OPENABLE_DOMAINS.map((domain) => {
    const tools = toolsFor('ai', { domains: [domain] });
    return { domain, tools: tools.length, schemaChars: toolSchemaChars(tools) };
  }).filter((entry) => entry.tools > 0);
  const always = toolsFor('ai', { domains: ALWAYS_OFFERED_DOMAINS });
  return {
    compact: { ...weigh(compact, top), executableHidden: COMPACT_ENDPOINT_EXECUTABLE.length },
    full: weigh(full, 0),
    ai: {
      alwaysOffered: {
        domains: ALWAYS_OFFERED_DOMAINS,
        tools: always.length,
        schemaChars: toolSchemaChars(always),
      },
      perDomain: perDomain.sort((a, b) => b.schemaChars - a.schemaChars),
    },
  };
}

const SURFACES = { AI: 'ai', MCP_HTTP: 'mcp-http', MCP_STDIO: 'mcp-stdio' };

/** Every call of the window from the count (issue #402), by tool, surface and dispatcher. */
async function countedUsage(prisma, days, top) {
  const since = new Date(Date.now() - days * 86_400_000);
  const day = since.toISOString().slice(0, 10);
  const rows = await prisma.$queryRaw`
    SELECT tool, surface::text AS surface, outcome::text AS outcome, via,
           SUM(calls)::int AS calls, MIN(day) AS first
    FROM tool_usage_day
    WHERE day >= ${day}::date
    GROUP BY tool, surface, outcome, via`;
  const bySurface = { ai: 0, 'mcp-http': 0, 'mcp-stdio': 0 };
  const outcomes = { OK: 0, ERROR: 0, REFUSED: 0 };
  const perTool = new Map();
  const dispatched = new Map();
  let first = null;
  for (const row of rows) {
    const surface = SURFACES[row.surface];
    bySurface[surface] += row.calls;
    outcomes[row.outcome] += row.calls;
    const entry = perTool.get(row.tool) ?? { ai: 0, 'mcp-http': 0, 'mcp-stdio': 0, total: 0 };
    entry[surface] += row.calls;
    entry.total += row.calls;
    perTool.set(row.tool, entry);
    if (row.via !== '') dispatched.set(row.tool, (dispatched.get(row.tool) ?? 0) + row.calls);
    if (first === null || row.first < first) first = row.first;
  }
  const catalogue = new Set([...toolsFor('mcp'), ...toolsFor('ai')].map((tool) => tool.name));
  const unused = [...catalogue].filter((name) => !perTool.has(name)).sort();
  const ranked = [...perTool].sort((a, b) => b[1].total - a[1].total);
  return {
    days,
    since: first === null ? null : first.toISOString().slice(0, 10),
    calls: bySurface.ai + bySurface['mcp-http'] + bySurface['mcp-stdio'],
    bySurface,
    outcomes: { ok: outcomes.OK, error: outcomes.ERROR, refused: outcomes.REFUSED },
    distinctTools: perTool.size,
    catalogueTools: catalogue.size,
    unusedTools: unused,
    mostCalled: Object.fromEntries(ranked.slice(0, Math.max(top, 30))),
    dispatcherCalls: [...TOOL_DISPATCHER_NAMES, TOOL_SEARCH_NAME].reduce(
      (sum, name) => sum + (perTool.get(name)?.total ?? 0),
      0,
    ),
    dispatchedTo: Object.fromEntries([...dispatched].sort((a, b) => b[1] - a[1]).slice(0, top)),
  };
}

/** What `exo_toolbox` had to open for the built-in AI (`openedDomain`, issue #401). */
async function toolboxUsage(prisma, days) {
  const since = new Date(Date.now() - days * 86_400_000);
  const rows = await prisma.$queryRaw`
    SELECT data->>'toolName' AS tool, data->>'openedDomain' AS opened, "runId" AS run
    FROM ai_run_event
    WHERE kind = 'tool_call' AND at >= ${since}`;
  const opened = new Map();
  const runs = new Set();
  const runsWithToolbox = new Set();
  let toolboxCalls = 0;
  for (const row of rows) {
    runs.add(row.run);
    if (row.tool !== 'exo_toolbox') continue;
    toolboxCalls += 1;
    runsWithToolbox.add(row.run);
    const key = row.opened ?? '(listing only)';
    opened.set(key, (opened.get(key) ?? 0) + 1);
  }
  return {
    days,
    runsWithToolCalls: runs.size,
    toolboxCalls,
    runsWithToolbox: runsWithToolbox.size,
    toolboxOpened: Object.fromEntries([...opened].sort((a, b) => b[1] - a[1])),
  };
}

function connectorUsage(days, top) {
  let output = '';
  try {
    output = execFileSync(
      'journalctl',
      ['-u', 'exocortex-api', '--since', `-${String(days)} days`, '--no-pager', '-o', 'cat'],
      { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 },
    );
  } catch {
    return { available: false };
  }
  const direct = new Map();
  const dispatched = new Map();
  let first = null;
  let calls = 0;
  for (const line of output.split('\n')) {
    if (!line.includes('"MCP request"') || !line.includes('"credential":"oauth"')) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry.method !== 'tools/call' || typeof entry.tool !== 'string') continue;
    first ??= entry.time;
    calls += 1;
    direct.set(entry.tool, (direct.get(entry.tool) ?? 0) + 1);
    if (TOOL_DISPATCHER_NAMES.includes(entry.tool) && typeof entry.targetTool === 'string') {
      dispatched.set(entry.targetTool, (dispatched.get(entry.targetTool) ?? 0) + 1);
    }
  }
  const ranked = (map) => Object.fromEntries([...map].sort((a, b) => b[1] - a[1]).slice(0, top));
  return {
    available: true,
    since: first,
    calls,
    distinctTools: direct.size,
    dispatcherCalls: TOOL_DISPATCHER_NAMES.reduce((sum, name) => sum + (direct.get(name) ?? 0), 0),
    mostCalled: ranked(direct),
    dispatchedTo: ranked(dispatched),
  };
}

function german(value) {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/** The typical runs of issue #429, measured by the worker's own offer. */
async function typicalCases() {
  const { measureToolOfferCases } = await import('../apps/worker/dist/offer-measurement.js');
  return measureToolOfferCases();
}

function printCases(cases) {
  console.log('');
  console.log(
    'Typische Läufe der eingebauten KI, je Zug (Werkzeuge, Schemazeichen, Hinweis im Prompt)',
  );
  for (const entry of cases) {
    console.log(`  ${entry.label}`);
    entry.turns.forEach((turn, index) => {
      const parts = turn.byDomain.map((part) => `${part.domain} ${german(part.chars)}`).join(', ');
      console.log(
        `    Zug ${String(index + 1)}: ${String(turn.tools)} Werkzeuge, ` +
          `${german(turn.schemaChars)} Zeichen, Hinweis ${german(turn.noteChars)} (${parts})`,
      );
    });
  }
}

function print(report) {
  const { compact, full, ai } = report.sizes;
  console.log('Kompakter Endpunkt (/api/mcp/compact), tools/list');
  console.log(`  ${String(compact.tools)} Werkzeuge, ${german(compact.bytes)} Bytes`);
  console.log(
    `  über die Dispatcher erreichbar, nicht gelistet: ${String(compact.executableHidden)}`,
  );
  for (const entry of compact.largest)
    console.log(`    ${german(entry.bytes).padStart(6)}  ${entry.name}`);
  console.log(`Voller Endpunkt: ${String(full.tools)} Werkzeuge, ${german(full.bytes)} Bytes`);
  console.log('');
  console.log(
    `Eingebaute KI, immer angeboten (${ai.alwaysOffered.domains.join(' + ')}): ` +
      `${String(ai.alwaysOffered.tools)} Werkzeuge, ${german(ai.alwaysOffered.schemaChars)} Schemazeichen`,
  );
  for (const entry of ai.perDomain) {
    console.log(
      `  ${entry.domain.padEnd(18)} ${String(entry.tools).padStart(3)} Werkzeuge  ${german(entry.schemaChars).padStart(7)} Zeichen`,
    );
  }
  if (report.cases !== undefined) printCases(report.cases);
  if (report.counted !== undefined) {
    const usage = report.counted;
    console.log('');
    console.log(
      `Werkzeugaufrufe, letzte ${String(usage.days)} Tage (gezählt ab ${String(usage.since ?? '–')})`,
    );
    console.log(
      `  ${german(usage.calls)} Aufrufe: eingebaute KI ${german(usage.bySurface.ai)}, ` +
        `MCP über HTTP ${german(usage.bySurface['mcp-http'])}, ` +
        `MCP über stdio ${german(usage.bySurface['mcp-stdio'])}`,
    );
    console.log(
      `  ok ${german(usage.outcomes.ok)}, Fehler ${german(usage.outcomes.error)}, ` +
        `abgelehnt ${german(usage.outcomes.refused)}`,
    );
    console.log(
      `  ${String(usage.distinctTools)} verschiedene Werkzeuge, ` +
        `${String(usage.unusedTools.length)} von ${String(usage.catalogueTools)} im Katalog ohne Aufruf`,
    );
    console.log('  meistgenutzt (KI / HTTP / stdio):');
    for (const [tool, entry] of Object.entries(usage.mostCalled)) {
      console.log(
        `    ${String(entry.total).padStart(5)}  ${tool.padEnd(34)} ` +
          `${String(entry.ai)} / ${String(entry['mcp-http'])} / ${String(entry['mcp-stdio'])}`,
      );
    }
    if (Object.keys(usage.dispatchedTo).length > 0) {
      console.log(
        `  über Suche und Dispatcher: ${String(usage.dispatcherCalls)} Aufrufe; ausgeführt wurden:`,
      );
      for (const [tool, count] of Object.entries(usage.dispatchedTo)) {
        console.log(`    ${String(count).padStart(5)}  ${tool}`);
      }
    }
  }
  if (report.toolbox !== undefined) {
    const usage = report.toolbox;
    console.log('');
    console.log(
      `exo_toolbox: ${String(usage.toolboxCalls)} Aufrufe in ${String(usage.runsWithToolbox)} ` +
        `von ${String(usage.runsWithToolCalls)} Läufen mit Werkzeugen; geöffnet:`,
    );
    for (const [domain, count] of Object.entries(usage.toolboxOpened)) {
      console.log(`    ${String(count).padStart(4)}  ${domain}`);
    }
  }
  if (report.connector !== undefined) {
    const usage = report.connector;
    console.log('');
    if (!usage.available) {
      console.log('OAuth-Connector: kein Zugriff auf das Journal der API');
      return;
    }
    console.log(`API-Journal, OAuth-Connector (ChatGPT) seit ${String(usage.since)}`);
    console.log(
      `  ${String(usage.calls)} Aufrufe, ${String(usage.distinctTools)} verschiedene Werkzeuge, ` +
        `${String(usage.dispatcherCalls)} über Suche/Dispatcher`,
    );
    for (const [tool, count] of Object.entries(usage.mostCalled)) {
      console.log(`    ${String(count).padStart(4)}  ${tool}`);
    }
    if (Object.keys(usage.dispatchedTo).length > 0) {
      console.log('  über die Dispatcher aufgerufen:');
      for (const [tool, count] of Object.entries(usage.dispatchedTo)) {
        console.log(`    ${String(count).padStart(4)}  ${tool}`);
      }
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      'node scripts/tool-offer-report.mjs [--usage] [--journal] [--cases] [--days <n>] [--top <n>] [--json]',
    );
    return;
  }
  const report = { measuredAt: new Date().toISOString(), sizes: await sizes(args.top) };
  if (args.cases) report.cases = await typicalCases();
  if (args.usage) {
    const prisma = createPrismaClient();
    try {
      report.counted = await countedUsage(prisma, args.days, args.top);
      report.toolbox = await toolboxUsage(prisma, args.days);
    } finally {
      await prisma.$disconnect();
    }
  }
  if (args.journal) report.connector = connectorUsage(args.days, Math.max(args.top, 30));
  if (args.json) console.log(JSON.stringify(report, null, 2));
  else print(report);
}

await main();
