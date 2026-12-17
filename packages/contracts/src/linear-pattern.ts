import { RE2JS } from 're2js';

/**
 * Patterns a person writes, run on a server without a way to hang it.
 *
 * A pattern somebody else typed is never handed to the platform's `RegExp`,
 * whose backtracking makes the time a match takes depend on the pattern as
 * much as on the text. It is compiled by RE2 (re2js, MIT, pure JavaScript, so
 * the browser refuses the same pattern the server does): matching takes time
 * linear in the text, and what RE2 cannot do that way (backreferences,
 * lookaround) does not compile at all.
 *
 * Linear is not yet small. The automaton steps through up to one state per
 * instruction for every character, so the work is bounded twice: a pattern
 * over `LINEAR_PATTERN_MAX_SIZE` instructions is refused when it is saved,
 * and a count reads no more characters than `LINEAR_PATTERN_WORK_BUDGET`
 * divided by the pattern's size. Both are deterministic, so the same answer
 * gets the same count however busy the host is, which a time limit could not
 * promise. This module is the one place a pattern from input is compiled; the
 * Semgrep rule `exo-regexp-not-linear` reports any other.
 */

/** The longest pattern source accepted. */
export const LINEAR_PATTERN_MAX_CHARS = 200;
/** The largest compiled program accepted, in RE2 instructions. */
export const LINEAR_PATTERN_MAX_SIZE = 100;
/** Characters times instructions one count may cost. */
export const LINEAR_PATTERN_WORK_BUDGET = 1_000_000;

/** The flags a pattern may carry: case, lines, dot matches newline. */
export const LINEAR_PATTERN_FLAGS = /^[ims]*$/;

export type LinearPatternProblem = 'too_long' | 'invalid_flags' | 'unsupported' | 'too_complex';

export interface LinearPattern {
  /** RE2 instructions of the compiled program; what one character can cost. */
  readonly size: number;
  /**
   * Non-empty matches in the first characters of `text`: at most `maxChars`,
   * and no more than the work budget allows for a program of this size.
   */
  count(text: string, maxChars: number): number;
}

export type LinearPatternResult =
  { ok: true; pattern: LinearPattern } | { ok: false; problem: LinearPatternProblem };

function flagBits(flags: string): number {
  let bits = 0;
  if (flags.includes('i')) bits |= RE2JS.CASE_INSENSITIVE;
  if (flags.includes('m')) bits |= RE2JS.MULTILINE;
  if (flags.includes('s')) bits |= RE2JS.DOTALL;
  return bits;
}

/**
 * The compiled program's instruction count. re2js types its program as `any`;
 * this reads the one number it is needed for through a checked shape, and an
 * unknown shape counts as too large rather than as free.
 */
function programSize(compiled: RE2JS): number {
  const program: unknown = compiled.re2().prog;
  if (typeof program !== 'object' || program === null || !('numInst' in program)) {
    return Number.POSITIVE_INFINITY;
  }
  const { numInst } = program as { numInst: unknown };
  if (typeof numInst !== 'function') return Number.POSITIVE_INFINITY;
  const size: unknown = (numInst as (this: unknown) => unknown).call(program);
  return typeof size === 'number' && Number.isFinite(size) ? size : Number.POSITIVE_INFINITY;
}

/** Compiles `pattern` (JavaScript syntax, translated) for counting, or says why not. */
export function compileLinearPattern(pattern: string, flags = ''): LinearPatternResult {
  if (pattern.length === 0 || pattern.length > LINEAR_PATTERN_MAX_CHARS) {
    return { ok: false, problem: 'too_long' };
  }
  if (!LINEAR_PATTERN_FLAGS.test(flags)) return { ok: false, problem: 'invalid_flags' };
  let compiled: RE2JS;
  try {
    compiled = RE2JS.compile(RE2JS.translateRegExp(pattern), flagBits(flags));
  } catch {
    return { ok: false, problem: 'unsupported' };
  }
  const size = programSize(compiled);
  if (size > LINEAR_PATTERN_MAX_SIZE) return { ok: false, problem: 'too_complex' };
  return {
    ok: true,
    pattern: {
      size,
      count(text: string, maxChars: number): number {
        const chars = Math.min(
          maxChars,
          Math.floor(LINEAR_PATTERN_WORK_BUDGET / Math.max(1, size)),
        );
        const matcher = compiled.matcher(text.slice(0, Math.max(0, chars)));
        let count = 0;
        while (matcher.find()) {
          // An empty match would count every position; it says nothing.
          if (matcher.end() > matcher.start()) count += 1;
        }
        return count;
      },
    },
  };
}

/** Why `pattern` would be refused, or null when it compiles within the bounds. */
export function linearPatternProblem(pattern: string, flags = ''): LinearPatternProblem | null {
  const result = compileLinearPattern(pattern, flags);
  return result.ok ? null : result.problem;
}

/**
 * The first of several patterns that would be refused, and why, or null. A
 * caller refuses it when it is saved; the eval API answers
 * `eval_pattern_unsupported`, the browser says it before sending.
 */
export function firstPatternProblem(
  patterns: readonly { id: string; pattern: string; flags: string }[],
): { id: string; problem: LinearPatternProblem } | null {
  for (const { id, pattern, flags } of patterns) {
    const problem = linearPatternProblem(pattern, flags);
    if (problem !== null) return { id, problem };
  }
  return null;
}
