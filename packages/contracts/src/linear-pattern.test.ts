import { describe, expect, it } from 'vitest';

import {
  compileLinearPattern,
  LINEAR_PATTERN_MAX_SIZE,
  LINEAR_PATTERN_WORK_BUDGET,
  linearPatternProblem,
} from './linear-pattern';

function count(pattern: string, flags: string, text: string, maxChars = 200_000): number {
  const compiled = compileLinearPattern(pattern, flags);
  if (!compiled.ok) throw new Error(compiled.problem);
  return compiled.pattern.count(text, maxChars);
}

describe('compileLinearPattern', () => {
  it('counts non-empty matches with the JavaScript flags', () => {
    const text = 'Der Plan nennt ADR-063.\n1. Router\n2. Grenze\n3. Tests';
    expect(count('^\\d+\\.', 'm', text)).toBe(3);
    expect(count('^\\d+\\.', '', text)).toBe(0);
    expect(count('adr', 'i', text)).toBe(1);
    expect(count('x*', '', 'abc')).toBe(0);
    expect(count('plan.nennt', 's', 'Plan\nnennt')).toBe(0);
    expect(count('plan.nennt', 'is', 'Plan\nnennt')).toBe(1);
  });

  it('reads the JavaScript escapes it translates', () => {
    expect(count('[\\u4e00-\\u9fff]', '', '房 und 屋')).toBe(2);
    expect(count('\\b(und|ist)\\b', 'i', 'Und das ist es, kundig')).toBe(2);
    expect(count('(?<word>\\w+)', '', 'eins zwei')).toBe(2);
  });

  it('refuses what has no linear-time form', () => {
    expect(linearPatternProblem('(\\w+) \\1')).toBe('unsupported');
    expect(linearPatternProblem('a(?=b)')).toBe('unsupported');
    expect(linearPatternProblem('(?<!a)b')).toBe('unsupported');
    expect(linearPatternProblem('(')).toBe('unsupported');
  });

  it('refuses a pattern too long, too large or with other flags', () => {
    expect(linearPatternProblem('')).toBe('too_long');
    expect(linearPatternProblem('a'.repeat(201))).toBe('too_long');
    expect(linearPatternProblem('a{200}')).toBe('too_complex');
    expect(linearPatternProblem('a', 'g')).toBe('invalid_flags');
    expect(linearPatternProblem('\\b(und|ist|nicht|eine|wird|werden|mit|auf)\\b', 'i')).toBeNull();
  });

  it('reads no more of the text than the work budget allows', () => {
    const compiled = compileLinearPattern('a{90}', '');
    if (!compiled.ok) throw new Error(compiled.problem);
    expect(compiled.pattern.size).toBeLessThanOrEqual(LINEAR_PATTERN_MAX_SIZE);
    const readable = Math.floor(LINEAR_PATTERN_WORK_BUDGET / compiled.pattern.size);
    const text = `${'b'.repeat(readable)}${'a'.repeat(90)}`;
    expect(compiled.pattern.count(text, 200_000)).toBe(0);
    expect(compiled.pattern.count(text.slice(readable - 100), 200_000)).toBe(1);
  });
});
