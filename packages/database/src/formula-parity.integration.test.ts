import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadDotEnv } from '@exocortex/config';
import { evaluateFormula, type FormulaValue, parseFormula } from '@exocortex/contracts';

import { createPrismaClient, type PrismaClient } from './client';
import { buildDerivedSchema, compileDerived } from './database-derived';

/**
 * One formula language, computed twice: by PostgreSQL for a database column
 * and by the browser for an interactive figure (issue #424, ADR-149). The two
 * have to say the same, above all where there is no value.
 */
loadDotEnv();

let prisma: PrismaClient;

beforeAll(() => {
  prisma = createPrismaClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

const FORMULAS = [
  '2 + 3 * 4 - 1',
  '-7 % 4',
  '7 % -4',
  '1 / 0',
  '1 / 0 + 1',
  '1 / 0 > 1 or true',
  '1 / 0 > 1 and true',
  '1 / 0 > 1 and false',
  'not(1 / 0 > 1)',
  'if(1 / 0 > 1, 1, 2)',
  'empty(1 / 0)',
  'min(3, 1 / 0, 2)',
  'max(1 / 0, 1 / 0)',
  'round(1.005, 2)',
  'round(-2.5)',
  'round(2.5)',
  'round(1250, -2)',
  'floor(-1.5) + ceil(1.2) + abs(-3)',
  'concat("a", "b", "ß")',
  'length(upper("Haus"))',
  'contains("Haus", "au")',
  'pow(2, 10)',
  'pow(-2, 3)',
  'pow(-2, -3)',
  'pow(4, 0.5)',
  'pow(1.035, 30)',
  'pow(0, 0)',
  'pow(0, 3)',
  'pow(0, -1)',
  'pow(-8, 0.5)',
  'pow(10, 99)',
  'pow(10, 200)',
  'pow(0.1, 200)',
  'pow(2, 20000)',
  'pow(1 / 0, 2)',
  'pow(2, 1 / 0)',
  'pow(pow(pow(pow(pow(1.01, 2), 2), 2), 2), 2)',
  '1000 * pow(1 + 5 / 100, 12)',
];

async function inPostgres(expression: string): Promise<unknown> {
  const property = {
    id: 'prop_f',
    documentId: 'collection',
    name: 'F',
    type: 'FORMULA' as const,
    config: { expression },
  };
  const sql = compileDerived(property, buildDerivedSchema([property]));
  const [row] = await prisma.$queryRaw<{ value: unknown }[]>`SELECT ${sql} AS "value"`;
  return row?.value ?? null;
}

describe('a formula in PostgreSQL and in the browser', () => {
  it.each(FORMULAS)('%s', async (source) => {
    const here: FormulaValue = evaluateFormula(parseFormula(source), { read: () => null });
    const there = await inPostgres(source);
    if (typeof here !== 'number') {
      expect(there).toEqual(here);
      return;
    }
    expect(there).not.toBeNull();
    expect(Number(there) / (here === 0 ? 1 : here)).toBeCloseTo(here === 0 ? 0 : 1, 9);
  });
});
