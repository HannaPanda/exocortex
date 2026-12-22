import { type FormulaBinaryOperator, type FormulaNode } from './database-formula';

/**
 * Computes a formula in memory, for a figure (issue #424, ADR-149).
 *
 * A database column is still computed by the SQL its formula compiles to
 * (ADR-041); this is the same language for values that live in a reader's
 * browser. The rules are the SQL ones: nothing divided by zero is `null`, a
 * `null` spreads through an operator, `and` and `or` know three answers, and
 * `concat`, `min` and `max` pass over a `null`. Dates are left out, because a
 * figure has none.
 */
export type FormulaValue = number | string | boolean | null;

export interface FormulaScope {
  read: (ref: string) => FormulaValue;
  /** How a number becomes text, so a sentence follows the reader's language. */
  formatNumber?: (value: number) => string;
}

/** Functions of the language that need a date and so do not exist here. */
export const FORMULA_DATE_FUNCTIONS: ReadonlySet<string> = new Set([
  'now',
  'dateAdd',
  'dateDiffDays',
  'year',
  'month',
  'day',
]);

/** Text longer than this is cut: a figure has nowhere to show it. */
const MAX_TEXT = 2000;

/** What a computed number may be: `Infinity` and `NaN` are no value. */
function finite(value: number): number | null {
  return Number.isFinite(value) ? value : null;
}

/** Half away from zero, as PostgreSQL rounds a `numeric`. */
function round(value: number, places: number): number | null {
  const digits = Math.max(-15, Math.min(15, Math.trunc(places)));
  const written = String(Math.abs(value));
  // Shifting the decimal point as text keeps 1.005 from becoming 1.00499…; a
  // number already written with an exponent cannot take a second one.
  const shifted = written.includes('e')
    ? Math.abs(value) * 10 ** digits
    : Number(`${written}e${String(digits)}`);
  return finite(Math.sign(value) * (Math.round(shifted) / 10 ** digits));
}

function asText(value: FormulaValue, scope: FormulaScope): string {
  if (typeof value !== 'number') return value === null ? '' : String(value);
  // 0.1 + 0.2 reads as 0.3.
  const shown = Number(value.toPrecision(12));
  return scope.formatNumber?.(shown) ?? String(shown);
}

function logical(operator: 'and' | 'or', left: FormulaValue, right: FormulaValue): FormulaValue {
  const decisive = operator === 'or';
  if (left === decisive || right === decisive) return decisive;
  return left === null || right === null ? null : !decisive;
}

function arithmetic(
  operator: '+' | '-' | '*' | '/' | '%',
  left: number,
  right: number,
): number | null {
  switch (operator) {
    case '+':
      return finite(left + right);
    case '-':
      return finite(left - right);
    case '*':
      return finite(left * right);
    // Dividing by zero is `Infinity` or `NaN`, and neither is a value.
    case '/':
      return finite(left / right);
    case '%':
      return finite(left % right);
  }
}

type Comparable = number | string | boolean;

function binary(
  operator: FormulaBinaryOperator,
  left: FormulaValue,
  right: FormulaValue,
): FormulaValue {
  if (operator === 'and' || operator === 'or') return logical(operator, left, right);
  if (left === null || right === null) return null;
  switch (operator) {
    case '==':
      return left === right;
    case '!=':
      return left !== right;
    case '<':
      return left < right;
    case '<=':
      return left <= right;
    case '>':
      return left > right;
    case '>=':
      return left >= right;
    default:
      return arithmetic(operator, Number(left), Number(right));
  }
}

/** Applies to its first argument alone and answers `null` for `null`. */
const UNARY: Record<string, (value: Comparable) => FormulaValue> = {
  not: (value) => value !== true,
  length: (value) => String(value).length,
  upper: (value) => String(value).toUpperCase(),
  lower: (value) => String(value).toLowerCase(),
  abs: (value) => Math.abs(Number(value)),
  floor: (value) => Math.floor(Number(value)),
  ceil: (value) => Math.ceil(Number(value)),
};

function roundCall([value = null, places = 0]: readonly FormulaValue[]): FormulaValue {
  return value === null || places === null ? null : round(Number(value), Number(places));
}

/**
 * The bounds the SQL half applies as well (`powerExpression`): outside them the
 * answer is no value, because PostgreSQL would raise an error instead of one
 * and take the whole query with it.
 */
function power(base: number, exponent: number): number | null {
  if (Math.abs(base) > 1e100 || Math.abs(exponent) > 10_000) return null;
  if (exponent === 0) return 1;
  if (base === 0) return exponent > 0 ? 0 : null;
  if (Math.abs(base) < 1e-100) return null;
  if (base < 0 && !Number.isInteger(exponent)) return null;
  if (Math.abs(exponent * Math.log(Math.abs(base))) > 230) return null;
  return base ** exponent;
}

function powerCall([base = null, exponent = null]: readonly FormulaValue[]): FormulaValue {
  return base === null || exponent === null ? null : power(Number(base), Number(exponent));
}

function extreme(name: 'min' | 'max', args: readonly FormulaValue[]): FormulaValue {
  const numbers = args.filter((value) => typeof value === 'number');
  if (numbers.length === 0) return null;
  return name === 'min' ? Math.min(...numbers) : Math.max(...numbers);
}

function call(name: string, args: readonly FormulaValue[], scope: FormulaScope): FormulaValue {
  const [first = null, second = null] = args;
  switch (name) {
    case 'and':
    case 'or':
      return logical(name, first, second);
    case 'empty':
      return first === null;
    case 'format':
      return first === null ? null : asText(first, scope);
    case 'concat':
      return args
        .map((value) => asText(value, scope))
        .join('')
        .slice(0, MAX_TEXT);
    case 'contains':
      return first === null || second === null ? null : String(first).includes(String(second));
    case 'round':
      return roundCall(args);
    case 'pow':
      return powerCall(args);
    case 'min':
    case 'max':
      return extreme(name, args);
    default: {
      const apply = Object.hasOwn(UNARY, name) ? UNARY[name] : undefined;
      return apply === undefined || first === null ? null : apply(first);
    }
  }
}

/** The value of a formula that passed the type check. Never throws. */
export function evaluateFormula(node: FormulaNode, scope: FormulaScope): FormulaValue {
  switch (node.kind) {
    case 'number':
    case 'text':
    case 'boolean':
      return node.value;
    case 'property':
      return scope.read(node.ref);
    case 'negate': {
      const operand = evaluateFormula(node.operand, scope);
      return operand === null ? null : -Number(operand);
    }
    case 'binary':
      return binary(
        node.operator,
        evaluateFormula(node.left, scope),
        evaluateFormula(node.right, scope),
      );
    case 'call': {
      if (node.name !== 'if') {
        return call(
          node.name,
          node.args.map((argument) => evaluateFormula(argument, scope)),
          scope,
        );
      }
      const [condition, then, otherwise] = node.args;
      if (condition === undefined || then === undefined || otherwise === undefined) return null;
      return evaluateFormula(evaluateFormula(condition, scope) === true ? then : otherwise, scope);
    }
  }
}
