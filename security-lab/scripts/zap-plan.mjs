#!/usr/bin/env node
/**
 * Writes the ZAP plan for `lab.sh zap` (issue #181, stage 3a).
 *
 *   node security-lab/scripts/zap-plan.mjs <plan path> <baseline|active> [report dir] < prepared.json
 *
 * Reads what `zap-prepare.mjs` printed on stdin and writes the plan and the
 * API's OpenAPI document beside it. The session cookie is not written: ZAP
 * reads it from its environment (src/zap.mjs).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { buildPlan } from '../src/zap.mjs';

const [planPath, mode, reportDir] = process.argv.slice(2);
if (planPath === undefined || mode === undefined) {
  console.error('Usage: node security-lab/scripts/zap-plan.mjs <plan path> <baseline|active>');
  process.exit(2);
}
const prepared = JSON.parse(readFileSync(0, 'utf8'));
const plan = buildPlan({ mode, seeds: prepared.seeds, outDir: '/out' });
writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`);
writeFileSync(`${dirname(planPath)}/openapi.json`, JSON.stringify(prepared.openapi));
console.log(`✓ ZAP plan (${mode}): ${plan.jobs.map((job) => job.type).join(', ')}`);
console.log(
  `  OpenAPI: ${Object.keys(prepared.openapi.paths ?? {}).length} paths, ` +
    `${prepared.repairedPathParameters} undeclared path parameters declared for the importer`,
);
// For the report: what the scan started from, without the session.
if (reportDir !== undefined) {
  writeFileSync(
    `${reportDir}/prepare.json`,
    `${JSON.stringify(
      {
        seeds: prepared.seeds.length,
        openapiPaths: Object.keys(prepared.openapi.paths ?? {}).length,
        repairedPathParameters: prepared.repairedPathParameters,
      },
      null,
      2,
    )}\n`,
  );
}
