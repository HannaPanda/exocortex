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
 *
 * The sizes are read from `packages/mcp-tools/dist`, so build that package
 * first (`pnpm --filter @exocortex/mcp-tools build`). The compact list is
 * produced by the same handler the API serves it with, meta-tools included,
 * and weighed as the JSON of the `tools/list` result.
 *
 * `--usage` reads two sources, both read-only:
 *
 * - `ai_run_event` rows of kind `tool_call` for the built-in AI: which tools
 *   it called, and which domains `exo_toolbox` had to open because the first
 *   offer lacked them (`openedDomain`). That count is the number a stage of
 *   #401 must not raise.
 * - the API's journal lines "MCP request" with an OAuth credential, which is
 *   ChatGPT: which tools it called directly and which through the
 *   dispatchers (`targetTool`). The journal reaches back as far as journald
 *   keeps it; the first line's time is printed.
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
  toolSchemaChars,
  toolsFor,
} from '../packages/mcp-tools/dist/index.js';

function parseArgs(argv) {
  const args = { usage: false, days: 30, json: false, top: 10, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--usage') args.usage = true;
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

async function builtInUsage(days) {
  const prisma = createPrismaClient();
  try {
    const since = new Date(Date.now() - days * 86_400_000);
    const rows = await prisma.$queryRaw`
      SELECT data->>'toolName' AS tool, data->>'openedDomain' AS opened, "runId" AS run
      FROM ai_run_event
      WHERE kind = 'tool_call' AND at >= ${since}`;
    const calls = new Map();
    const opened = new Map();
    const runs = new Set();
    const runsWithToolbox = new Set();
    for (const row of rows) {
      runs.add(row.run);
      calls.set(row.tool, (calls.get(row.tool) ?? 0) + 1);
      if (row.tool === 'exo_toolbox') {
        runsWithToolbox.add(row.run);
        const key = row.opened ?? '(listing only)';
        opened.set(key, (opened.get(key) ?? 0) + 1);
      }
    }
    return {
      days,
      runsWithToolCalls: runs.size,
      toolCalls: rows.length,
      distinctTools: calls.size,
      toolboxCalls: calls.get('exo_toolbox') ?? 0,
      runsWithToolbox: runsWithToolbox.size,
      toolboxOpened: Object.fromEntries([...opened].sort((a, b) => b[1] - a[1])),
    };
  } finally {
    await prisma.$disconnect();
  }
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
  if (report.builtIn !== undefined) {
    const usage = report.builtIn;
    console.log('');
    console.log(`Eingebaute KI, letzte ${String(usage.days)} Tage`);
    console.log(
      `  ${String(usage.toolCalls)} Aufrufe, ${String(usage.distinctTools)} verschiedene Werkzeuge, ` +
        `${String(usage.runsWithToolCalls)} Läufe mit Werkzeugen`,
    );
    console.log(
      `  exo_toolbox: ${String(usage.toolboxCalls)} Aufrufe in ${String(usage.runsWithToolbox)} Läufen; geöffnet:`,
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
    console.log(`OAuth-Connector (ChatGPT) seit ${String(usage.since)}`);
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
    console.log('node scripts/tool-offer-report.mjs [--usage] [--days <n>] [--top <n>] [--json]');
    return;
  }
  const report = { measuredAt: new Date().toISOString(), sizes: await sizes(args.top) };
  if (args.usage) {
    report.builtIn = await builtInUsage(args.days);
    report.connector = connectorUsage(args.days, Math.max(args.top, 30));
  }
  if (args.json) console.log(JSON.stringify(report, null, 2));
  else print(report);
}

await main();
