#!/usr/bin/env node
/**
 * Refuses to start a lab whose containers' memory limits do not fit the
 * budget (issue #181): `EXOCORTEX_LAB_MEMORY_MAX`, default 3G, the same
 * variable `scripts/memory-scope.sh lab` reads.
 *
 *   node security-lab/scripts/compose-budget.mjs security-lab/compose.yml
 */
import { readFileSync } from 'node:fs';

import { budgetOf, parseSize } from '../src/compose-budget.mjs';

const file = process.argv[2];
if (file === undefined) {
  console.error('Usage: node security-lab/scripts/compose-budget.mjs <compose file>');
  process.exit(2);
}

const configured = process.env.EXOCORTEX_LAB_MEMORY_MAX ?? '3G';
const budget = configured === 'off' ? Number.POSITIVE_INFINITY : parseSize(configured);
const result = budgetOf(readFileSync(file, 'utf8'));

if (result.missing.length > 0) {
  console.error(`✗ Without a memory limit: ${result.missing.join(', ')}`);
  process.exit(1);
}
if (result.swapping.length > 0) {
  console.error(
    `✗ Allowed to swap (memswap_limit differs from mem_limit): ${result.swapping.join(', ')}`,
  );
  process.exit(1);
}
if (result.peak > budget) {
  console.error(
    `✗ The lab's containers may take ${result.peak} MiB together; the budget is ${configured} (EXOCORTEX_LAB_MEMORY_MAX).`,
  );
  process.exit(1);
}
console.log(
  `✓ Containers limited to ${result.steady} MiB while running (${result.preparation} MiB while preparing, ${result.staticChecks} MiB for a static check); budget ${configured}.`,
);
