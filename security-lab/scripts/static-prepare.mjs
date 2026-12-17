#!/usr/bin/env node
/**
 * Prepares what Trivy reads but cannot parse (issue #181, stage 2).
 *
 *   node security-lab/scripts/static-prepare.mjs <repository root> <state directory>
 *
 * Writes into the state directory (security-lab/.lab/static, deleted after
 * the run):
 *
 *   units/<unit>.json      every unit under deploy/systemd, as JSON for the
 *                          custom checks (src/systemd-units.mjs)
 *   fixtures/              the check fixtures of security-lab/trivy/tests,
 *                          their units converted the same way
 *   images/                empty; lab.sh saves one image archive at a time here
 */
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { unitAsJson } from '../src/systemd-units.mjs';

const [root, state] = process.argv.slice(2);
if (root === undefined || state === undefined) {
  console.error(
    'Usage: node security-lab/scripts/static-prepare.mjs <repository root> <state dir>',
  );
  process.exit(2);
}

const UNIT = /\.(service|socket|timer)$/;

function convertUnits(from, to) {
  mkdirSync(to, { recursive: true });
  let count = 0;
  for (const name of readdirSync(from).filter((entry) => UNIT.test(entry))) {
    const json = unitAsJson(name, readFileSync(join(from, name), 'utf8'));
    writeFileSync(join(to, `${name}.json`), `${JSON.stringify(json, null, 2)}\n`);
    count += 1;
  }
  return count;
}

const units = convertUnits(join(root, 'deploy/systemd'), join(state, 'units'));
const fixtures = join(state, 'fixtures');
convertUnits(join(root, 'security-lab/trivy/tests/units'), join(fixtures, 'units'));
copyFileSync(
  join(root, 'security-lab/trivy/tests/compose-fixture.yml'),
  join(fixtures, 'compose-fixture.yml'),
);
mkdirSync(join(state, 'images'), { recursive: true });
console.log(`${units} systemd units converted; check fixtures ready.`);
