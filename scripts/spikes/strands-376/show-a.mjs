// Prints variant A's attempts and the tool domains each run was offered.
// usage: node show-a.mjs results/a-....json
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { db } from './lib.mjs';

const d = JSON.parse(fs.readFileSync(path.resolve(process.argv[2]), 'utf8'));
console.log(JSON.stringify(d.run?.counts), 'costMicroUsd', d.run?.costMicroUsd);
const domains = {};
for (const a of d.attempts) {
  const m = a.metrics ?? {};
  const routing = a.aiRunId
    ? execFileSync(
        'psql',
        [
          db(),
          '-At',
          '-c',
          `select data::text from ai_run_event where "runId"='${a.aiRunId}' and kind='tool_routing' order by sequence limit 1`,
        ],
        { encoding: 'utf8' },
      ).trim()
    : '';
  const seq = a.aiRunId
    ? execFileSync(
        'psql',
        [
          db(),
          '-At',
          '-c',
          `select string_agg(data->>'toolName', ',' order by sequence) from ai_run_event where "runId"='${a.aiRunId}' and kind='tool_call'`,
        ],
        { encoding: 'utf8' },
      ).trim()
    : '';
  let offered = null;
  try {
    const r = JSON.parse(routing);
    offered = r.domains ?? r.offered ?? r.chosen ?? null;
    if (process.env.SHOW_ROUTING) console.log(routing.slice(0, 400));
  } catch {
    // No routing event: the run had no tools.
  }
  domains[a.caseName] ??= offered;
  console.log(
    a.caseName.slice(5, 42).padEnd(38),
    a.repetition,
    a.outcome,
    m.runStatus,
    'turns',
    m.turns,
    'calls',
    m.toolCalls,
    'fail',
    m.failedToolCalls,
    'in',
    m.inputTokens,
    'cached',
    m.cachedInputTokens,
    'out',
    m.outputTokens,
    'ms',
    m.durationMs,
    'cost',
    m.costMicroUsd,
    '|',
    seq,
    '|',
    JSON.stringify(offered),
    a.assertions
      .filter((x) => x.passed === false)
      .map((x) => x.id)
      .join(','),
  );
}
fs.writeFileSync(
  path.resolve(path.dirname(process.argv[2]), 'a-domains.json'),
  JSON.stringify(domains, null, 2),
);
