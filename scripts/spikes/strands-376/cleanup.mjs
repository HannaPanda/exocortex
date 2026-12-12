import { api, requireWorkspace, signIn, WORKSPACE_ID } from './lib.mjs';
requireWorkspace();
const s = await signIn();
const runs = await api(s, 'GET', `/api/workspaces/${WORKSPACE_ID}/eval-runs`);
for (const r of runs.runs.filter((r) => (r.label ?? '').startsWith('S376 '))) {
  await api(s, 'DELETE', `/api/eval-runs/${r.id}`);
  console.log('deleted run', r.label);
}
const cases = await api(s, 'GET', `/api/workspaces/${WORKSPACE_ID}/eval-cases`);
for (const c of (cases.cases ?? cases.evalCases ?? []).filter((c) => c.name.startsWith('S376 '))) {
  await api(s, 'DELETE', `/api/eval-cases/${c.id}`);
  console.log('deleted case', c.name);
}
