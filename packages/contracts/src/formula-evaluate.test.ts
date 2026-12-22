import { describe, expect, it } from 'vitest';

import { parseFormula } from './database-formula';
import { evaluateFormula, type FormulaValue } from './formula-evaluate';

const VALUES: Record<string, FormulaValue> = { n: 7, t: 'Haus', yes: true, none: null };

function value(source: string): FormulaValue {
  return evaluateFormula(parseFormula(source), { read: (ref) => VALUES[ref] ?? null });
}

describe('evaluateFormula', () => {
  it.each<[string, FormulaValue]>([
    ['2 + 3 * 4 - 1', 13],
    ['-prop("n") % 4', -3],
    ['1 / 0', null],
    ['1 / 0 + 1', null],
    ['prop("n") >= 7 and not(prop("n") == 8)', true],
    ['prop("none") > 1 or true', true],
    ['prop("none") > 1 and true', null],
    ['prop("none") > 1 and false', false],
    ['if(prop("none") > 1, "a", "b")', 'b'],
    ['empty(prop("none"))', true],
    ['concat(prop("t"), format(prop("none")), "!")', 'Haus!'],
    ['length(upper(prop("t")))', 4],
    ['contains(prop("t"), "au")', true],
    ['min(3, prop("none"), 2)', 2],
    ['max(3, 5)', 5],
    ['round(1.005, 2)', 1.01],
    ['round(-2.5)', -3],
    ['round(1250, -2)', 1300],
    ['round(0.0000001, 2)', 0],
    ['format(0.1 + 0.2)', '0.3'],
    ['pow(2, 10)', 1024],
    ['pow(-2, 3)', -8],
    ['pow(4, 0.5)', 2],
    ['pow(0, 0)', 1],
    ['pow(0, -1)', null],
    ['pow(-8, 0.5)', null],
    ['pow(10, 200)', null],
    ['pow(prop("none"), 2)', null],
    ['floor(-1.5) + ceil(1.2) + abs(-3)', 3],
  ])('%s', (source, expected) => {
    expect(value(source)).toBe(expected);
  });

  it('writes a number the way the reader does', () => {
    expect(
      evaluateFormula(parseFormula('format(1.5)'), {
        read: () => null,
        formatNumber: (number) => String(number).replace('.', ','),
      }),
    ).toBe('1,5');
  });

  it('never answers infinity', () => {
    expect(value(`${'9'.repeat(300)} * ${'9'.repeat(300)}`)).toBeNull();
  });
});
