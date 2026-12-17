import { describe, expect, it } from 'vitest';

import {
  digestsOf,
  MIN_COMPARED_LENGTH,
  NON_SECRET_KEYS,
  parseEnvFile,
  telltaleValues,
  toJunit,
  valuesOccurring,
} from './host-checks.mjs';

describe('parseEnvFile', () => {
  it('reads values the way dotenv does', () => {
    const values = parseEnvFile(
      [
        '# comment',
        '',
        'A=plain',
        'B="quoted value"',
        "C='single'",
        'export D=exported',
        'E=a=b',
      ].join('\n'),
    );
    expect(Object.fromEntries(values)).toEqual({
      A: 'plain',
      B: 'quoted value',
      C: 'single',
      D: 'exported',
      E: 'a=b',
    });
  });
});

describe('digestsOf', () => {
  it('compares values, not keys: a secret under another name is still found', () => {
    const production = digestsOf(new Map([['BETTER_AUTH_SECRET', 'a-long-enough-secret']]));
    const lab = digestsOf(new Map([['SOMETHING_ELSE', 'a-long-enough-secret']]));
    expect([...lab].some((digest) => production.has(digest))).toBe(true);
  });

  it('leaves out values too short to be a secret', () => {
    expect(digestsOf(new Map([['PORT', '3211'.padEnd(MIN_COMPARED_LENGTH - 1, '0')]])).size).toBe(
      0,
    );
  });

  it('never holds a value in clear', () => {
    const digests = [...digestsOf(new Map([['K', 'value-that-must-not-appear']]))];
    expect(digests.join('')).not.toContain('value-that-must-not-appear');
    expect(digests[0]).toMatch(/^[0-9a-f]{64}$/);
  });

  it('exempts only public constants, never a secret-looking key', () => {
    for (const key of NON_SECRET_KEYS) expect(key).not.toMatch(/SECRET|PASSWORD|KEY|TOKEN|URL/);
  });
});

describe('valuesOccurring', () => {
  it('finds each value in any of the texts, and stops reading once all are found', () => {
    let read = 0;
    function* texts() {
      for (const text of ['alpha beta', 'gamma', 'never read']) {
        read += 1;
        yield text;
      }
    }
    expect(valuesOccurring(['beta', 'gamma'], texts())).toEqual(new Set(['beta', 'gamma']));
    expect(read).toBe(2);
    expect(valuesOccurring(['delta'], ['alpha'])).toEqual(new Set());
  });
});

describe('telltaleValues', () => {
  it('looks for secrets, not for constants or literals of the source', () => {
    const production = new Map([
      ['NODE_ENV', 'production'],
      ['APP_URL', 'https://example.test'],
      ['BETTER_AUTH_SECRET', 'a-secret-that-is-long-enough'],
      ['SHORT', 'abc'],
    ]);
    const source = ['const placeholder = "https://example.test";'];
    expect(telltaleValues(production, source)).toEqual(new Set(['a-secret-that-is-long-enough']));
  });
});

describe('toJunit', () => {
  it('writes one case per check and counts failures and skips', () => {
    const xml = toJunit('lab', [
      { name: 'a <b>', status: 'passed', message: 'ok' },
      { name: 'c', status: 'failed', message: 'x & y' },
      { name: 'd', status: 'skipped', message: 'none' },
    ]);
    expect(xml).toContain('tests="3" failures="1" skipped="1"');
    expect(xml).toContain('name="a &lt;b&gt;"');
    expect(xml).toContain('<failure message="x &amp; y"/>');
  });
});
