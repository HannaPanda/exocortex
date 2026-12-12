// Variant A: the production loop, driven through the eval runner (ADR-074).
// usage: node run-a.mjs <modelSlug> <repetitions> [caseNameFilter]
import fs from 'node:fs';

import { api, ARGS, OUT, requireWorkspace, signIn, sleep, WORKSPACE_ID } from './lib.mjs';

requireWorkspace();
const [modelSlug, reps = '3', filter = ''] = ARGS;
const cases = JSON.parse(fs.readFileSync(new URL('./cases.json', import.meta.url))).filter((c) =>
  c.name.includes(filter),
);
const session = await signIn();

const caseIds = [];
const existing = await api(session, 'GET', `/api/workspaces/${WORKSPACE_ID}/eval-cases`);
for (const c of cases) {
  const found = (existing.cases ?? existing.evalCases ?? []).find((e) => e.name === c.name);
  if (found) {
    caseIds.push(found.id);
    continue;
  }
  const created = await api(session, 'POST', `/api/workspaces/${WORKSPACE_ID}/eval-cases`, c);
  caseIds.push(created.evalCase.id);
}
const started = await api(session, 'POST', `/api/workspaces/${WORKSPACE_ID}/eval-runs`, {
  caseIds,
  variants: [{ modelSlug, reasoningLevel: 'none' }],
  repetitions: Number(reps),
  label: `S376 A ${modelSlug}`,
});
const runId = started.run?.id ?? started.evalRun?.id ?? started.id;
console.log('eval run', runId, 'cases', caseIds.length);
let detail;
for (let i = 0; i < 240; i += 1) {
  await sleep(10_000);
  detail = await api(session, 'GET', `/api/eval-runs/${runId}`);
  const run = detail.run ?? detail.evalRun ?? detail;
  process.stdout.write(`\r${JSON.stringify(run.counts)}   `);
  if (run.finishedAt !== null && run.finishedAt !== undefined) break;
}
console.log();
const attempts = [];
for (const a of detail.attempts ?? []) {
  const full = await api(session, 'GET', `/api/eval-attempts/${a.id}`);
  attempts.push(full.attempt ?? full);
}
const file = `${OUT}a-${modelSlug.replace(/\W+/g, '_')}-${Date.now()}.json`;
fs.writeFileSync(
  file,
  JSON.stringify({ runId, caseIds, run: detail.run ?? detail.evalRun, attempts }, null, 2),
);
console.log('wrote', file);
