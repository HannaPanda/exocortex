import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { budgetOf, parseSize, readServiceLimits } from './compose-budget.mjs';

const composeFile = readFileSync(fileURLToPath(new URL('../compose.yml', import.meta.url)), 'utf8');

describe('the lab compose file', () => {
  it('limits every service, and none of them may swap', () => {
    const budget = budgetOf(composeFile);
    expect(budget.services.length).toBeGreaterThan(8);
    expect(budget.missing).toEqual([]);
    expect(budget.swapping).toEqual([]);
  });

  it('fits the default budget of 3 GiB, the shared host’s share for the lab', () => {
    expect(budgetOf(composeFile).peak).toBeLessThanOrEqual(3 * 1024);
  });

  it('names no production container, volume or network', () => {
    const names = [...composeFile.matchAll(/container_name:\s*(\S+)/g)].map((match) => match[1]);
    expect(names.length).toBeGreaterThan(8);
    for (const name of names) expect(name).toMatch(/^exocortex-lab-/);
    expect(composeFile).not.toMatch(/^volumes:/m);
    expect(composeFile).not.toMatch(/external:\s*true/);
  });

  it('keeps the lab network internal and without a host address', () => {
    expect(composeFile).toMatch(/lab:\n\s+internal: true/);
    expect(composeFile).toContain("com.docker.network.bridge.inhibit_ipv4: 'true'");
  });

  it('never mounts the repository root, where the .env lives', () => {
    expect(composeFile).not.toMatch(/source:\s*\.\.\s*,/);
    expect(composeFile).not.toMatch(/source:\s*\.\.\/\.env/);
  });
});

describe('the suite and ZAP', () => {
  it('count once, as the larger of the two: lab.sh never runs them together', () => {
    const service = (name: string, size: string) =>
      `  ${name}:\n    image: x\n    mem_limit: ${size}\n    memswap_limit: ${size}\n`;
    const source = `services:\n${service('api', '512m')}${service('runner', '768m')}${service('zap', '640m')}`;
    expect(budgetOf(source).steady).toBe(512 + 768);
  });

  it('are both in the lab compose file, so the rule above is about something', () => {
    const names = readServiceLimits(composeFile).map((service) => service.name);
    expect(names).toContain('runner');
    expect(names).toContain('zap');
  });
});

describe('parseSize', () => {
  it('reads the units compose accepts', () => {
    expect(parseSize('448m')).toBe(448);
    expect(parseSize('3G')).toBe(3072);
    expect(parseSize('1024k')).toBe(1);
  });

  it('refuses what is not a size', () => {
    expect(() => parseSize('lots')).toThrow();
  });
});

describe('readServiceLimits', () => {
  it('finds a service that has no limit', () => {
    const source =
      'services:\n  a:\n    image: x\n    mem_limit: 64m\n    memswap_limit: 64m\n  b:\n    image: y\n';
    expect(budgetOf(source).missing).toEqual(['b']);
    expect(readServiceLimits(source)[0]).toEqual({ name: 'a', memLimit: 64, swapLimit: 64 });
  });
});
