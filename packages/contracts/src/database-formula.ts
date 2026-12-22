/**
 * The formula language of a FORMULA database property (issue #76).
 *
 * Deliberately not JavaScript. A formula is stored as source text on the
 * property and has to be evaluated by the *query engine*, because a computed
 * column that filters and sorts has to exist inside the SQL that reads the
 * rows -- evaluating it in TypeScript afterwards would mean a column you can
 * see but not sort by. So the language is small enough to compile to a SQL
 * scalar expression, and total enough that compiling it cannot fail at
 * runtime: no loops, no assignment, no property access, a fixed function
 * table, and division guarded with `NULLIF`.
 *
 * This file is the front half: tokens, parse tree and type check. It is pure
 * and dependency-free on purpose, so `apps/web` can tell a person their
 * formula is wrong while they type it, and `packages/database` can compile the
 * very same tree the API validated. The SQL back half lives in
 * `packages/database/src/database-derived.ts`.
 */

export type FormulaValueType = 'number' | 'text' | 'boolean' | 'date';

export const FORMULA_BINARY_OPERATORS = [
  '+',
  '-',
  '*',
  '/',
  '%',
  '==',
  '!=',
  '<',
  '<=',
  '>',
  '>=',
  'and',
  'or',
] as const;
export type FormulaBinaryOperator = (typeof FORMULA_BINARY_OPERATORS)[number];

export type FormulaNode =
  | { kind: 'number'; value: number }
  | { kind: 'text'; value: string }
  | { kind: 'boolean'; value: boolean }
  /** `prop("...")`: a property of this database, by name or by id. */
  | { kind: 'property'; ref: string }
  | { kind: 'negate'; operand: FormulaNode }
  | { kind: 'binary'; operator: FormulaBinaryOperator; left: FormulaNode; right: FormulaNode }
  | { kind: 'call'; name: string; args: FormulaNode[] };

/**
 * Why a derived column does not compile, as a code (issue #98).
 *
 * The first group comes out of this file (parse and type check), the second
 * out of `packages/database` (the schema around a formula, and rollups). A
 * code is what travels: the browser renders it from `database.formulaErrors`
 * in the reader's language, an agent reads it from the error's `details`, and
 * the English `message` built from the same arguments is for the log.
 */
export const FORMULA_ERROR_CODES = [
  'empty',
  'unterminated_string',
  'invalid_number',
  'unexpected_character',
  'unexpected_token',
  'unexpected_end',
  'expected_token',
  'too_deep',
  'not_a_function',
  'unknown_function',
  'prop_argument',
  'type_mismatch',
  'operator_not_applicable',
  'arity',
  'argument_type',
  'branch_types',
  'unknown_property',
  'negate_number',
  'property_unusable',
  'cycle',
  'derived_too_deep',
  'formula_column_empty',
  'unknown_operator',
  'rollup_needs_target',
  'rollup_target_derived',
  'rollup_needs_number',
  'rollup_needs_date',
  'rollup_incomplete',
  'rollup_no_relation',
] as const;
export type FormulaErrorCode = (typeof FORMULA_ERROR_CODES)[number];

/**
 * The arguments of a code. Values named in `FORMULA_ERROR_TYPE_ARGS` are a
 * `FormulaValueType` and are translated before they reach a sentence;
 * `propertyType` is a `DatabasePropertyType`.
 */
export type FormulaErrorArgs = Readonly<Record<string, string | number>>;

/** Argument names whose value is a `FormulaValueType`. */
export const FORMULA_ERROR_TYPE_ARGS: ReadonlySet<string> = new Set([
  'left',
  'right',
  'type',
  'actual',
  'expected',
]);

export interface FormulaErrorDetail {
  code: FormulaErrorCode;
  args: FormulaErrorArgs;
}

/** English, for logs and for the developer message of an API error. */
const FORMULA_ERROR_MESSAGES: Record<FormulaErrorCode, string> = {
  empty: 'The formula is empty',
  unterminated_string: 'The string starting at position {at} is not closed',
  invalid_number: 'Not a valid number: {raw}',
  unexpected_character: 'Unexpected character "{char}" at position {at}',
  unexpected_token: 'Unexpected "{token}" at position {at}',
  unexpected_end: 'The formula ends too early',
  expected_token: 'Expected "{expected}", found "{found}"',
  too_deep: 'The formula is nested too deeply',
  not_a_function: '"{name}" is not a function; a column is written as prop("Name")',
  unknown_function: 'Unknown function "{name}"',
  prop_argument: 'prop() takes exactly one quoted column name (position {at})',
  type_mismatch: '"{operator}" compares {left} with {right}; the types have to match',
  operator_not_applicable: '"{operator}" does not apply to {type}',
  arity: '{name}() was called with {count} arguments',
  argument_type: '{name}(): argument {index} is {actual}, expected {expected}',
  branch_types: '{name}(): both branches must have the same type',
  unknown_property: 'Unknown column: {name}',
  negate_number: 'The minus sign expects a number, not {type}',
  property_unusable: 'Column "{name}" has type {propertyType} and cannot be used in a formula',
  cycle: 'Column "{name}" depends on itself',
  derived_too_deep: 'The computed columns are nested too deeply',
  formula_column_empty: 'Formula column "{name}" is empty',
  unknown_operator: 'Unknown operator {operator}',
  rollup_needs_target: 'Rollup "{aggregate}" needs a target column',
  rollup_target_derived:
    'A rollup cannot aggregate over a column of type {propertyType}; choose a plain column',
  rollup_needs_number: 'Rollup "{aggregate}" expects a number column',
  rollup_needs_date: 'Rollup "{aggregate}" expects a date column',
  rollup_incomplete: 'Rollup column "{name}" is incomplete',
  rollup_no_relation: 'Rollup column "{name}" does not point at a relation',
};

/** The English sentence for a code, with its arguments filled in. */
export function formulaErrorMessage(code: FormulaErrorCode, args: FormulaErrorArgs = {}): string {
  return FORMULA_ERROR_MESSAGES[code].replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = args[name];
    return value === undefined ? whole : String(value);
  });
}

const KNOWN_FORMULA_ERROR_CODES: ReadonlySet<string> = new Set(FORMULA_ERROR_CODES);

/** Reads a `FormulaErrorDetail` back out of an untyped value, e.g. an API error's `details`. */
export function readFormulaErrorDetail(value: unknown): FormulaErrorDetail | null {
  if (typeof value !== 'object' || value === null) return null;
  const { code, args } = value as { code?: unknown; args?: unknown };
  if (typeof code !== 'string' || !KNOWN_FORMULA_ERROR_CODES.has(code)) return null;
  const safeArgs: Record<string, string | number> = {};
  if (typeof args === 'object' && args !== null) {
    for (const [key, entry] of Object.entries(args)) {
      if (typeof entry === 'string' || typeof entry === 'number') safeArgs[key] = entry;
    }
  }
  return { code: code as FormulaErrorCode, args: safeArgs };
}

/** A formula that cannot be parsed or does not type-check. Carries a code and its arguments. */
export class FormulaError extends Error {
  readonly code: FormulaErrorCode;
  readonly args: FormulaErrorArgs;

  constructor(code: FormulaErrorCode, args: FormulaErrorArgs = {}) {
    super(formulaErrorMessage(code, args));
    this.name = 'FormulaError';
    this.code = code;
    this.args = args;
  }

  get detail(): FormulaErrorDetail {
    return { code: this.code, args: this.args };
  }
}

// ---------------------------------------------------------------------------
// Function table
// ---------------------------------------------------------------------------

interface FormulaFunctionSpec {
  /** Parameter types in order. `'any'` is decided by the checker. */
  params: readonly (FormulaValueType | 'any')[];
  /** Further parameters of this type, repeated any number of times. */
  rest?: FormulaValueType;
  /** How many trailing entries of `params` may be left out. */
  optional?: number;
  /** A fixed type, or `'branches'` for a function returning its own arguments. */
  returns: FormulaValueType | 'branches';
  /** `if`: the two branches must agree, and their common type is the result. */
  branchesFrom?: readonly [number, number];
  /**
   * The German reference for the formula editor's help list, which reads
   * `database.config.formula.functions.<name>` from the catalogue instead.
   */
  hint: string;
}

export const FORMULA_FUNCTIONS: Record<string, FormulaFunctionSpec> = {
  if: {
    params: ['boolean', 'any', 'any'],
    returns: 'branches',
    branchesFrom: [1, 2],
    hint: 'if(Bedingung; dann; sonst)',
  },
  not: { params: ['boolean'], returns: 'boolean', hint: 'not(Bedingung)' },
  and: { params: ['boolean', 'boolean'], returns: 'boolean', hint: 'and(a; b)' },
  or: { params: ['boolean', 'boolean'], returns: 'boolean', hint: 'or(a; b)' },
  empty: { params: ['any'], returns: 'boolean', hint: 'empty(Wert): ist die Zelle leer?' },
  format: { params: ['any'], returns: 'text', hint: 'format(Wert): als Text' },
  concat: { params: ['text'], rest: 'text', returns: 'text', hint: 'concat(a; b; …)' },
  length: { params: ['text'], returns: 'number', hint: 'length(Text)' },
  upper: { params: ['text'], returns: 'text', hint: 'upper(Text)' },
  lower: { params: ['text'], returns: 'text', hint: 'lower(Text)' },
  contains: { params: ['text', 'text'], returns: 'boolean', hint: 'contains(Text; Teil)' },
  abs: { params: ['number'], returns: 'number', hint: 'abs(Zahl)' },
  floor: { params: ['number'], returns: 'number', hint: 'floor(Zahl)' },
  ceil: { params: ['number'], returns: 'number', hint: 'ceil(Zahl)' },
  round: {
    params: ['number', 'number'],
    optional: 1,
    returns: 'number',
    hint: 'round(Zahl; Nachkommastellen)',
  },
  pow: { params: ['number', 'number'], returns: 'number', hint: 'pow(Basis; Exponent)' },
  min: { params: ['number'], rest: 'number', returns: 'number', hint: 'min(a; b; …)' },
  max: { params: ['number'], rest: 'number', returns: 'number', hint: 'max(a; b; …)' },
  now: { params: [], returns: 'date', hint: 'now(): jetzt' },
  dateAdd: { params: ['date', 'number'], returns: 'date', hint: 'dateAdd(Datum; Tage)' },
  dateDiffDays: {
    params: ['date', 'date'],
    returns: 'number',
    hint: 'dateDiffDays(von; bis): Tage dazwischen',
  },
  year: { params: ['date'], returns: 'number', hint: 'year(Datum)' },
  month: { params: ['date'], returns: 'number', hint: 'month(Datum)' },
  day: { params: ['date'], returns: 'number', hint: 'day(Datum)' },
};

/** Asked by own name, or `toString` would be a function of the language too. */
function formulaFunction(name: string): FormulaFunctionSpec | undefined {
  return Object.hasOwn(FORMULA_FUNCTIONS, name) ? FORMULA_FUNCTIONS[name] : undefined;
}

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

type TokenType = 'number' | 'string' | 'identifier' | 'operator' | 'punct';

export interface FormulaToken {
  type: TokenType;
  value: string;
  /** Character offset of the first character, so the editor can point at the mistake. */
  at: number;
  /** Character offset just past the last character. */
  end: number;
}

type Token = FormulaToken;

const TWO_CHAR_OPERATORS = new Set(['==', '!=', '<=', '>=']);
const ONE_CHAR_OPERATORS = new Set(['+', '-', '*', '/', '%', '<', '>']);
const PUNCTUATION = new Set(['(', ')', ',', ';']);

function isDigit(char: string): boolean {
  return char >= '0' && char <= '9';
}

function isIdentifierStart(char: string): boolean {
  return /[A-Za-z_]/.test(char);
}

function readString(source: string, start: number): Token {
  const quote = source[start];
  let index = start + 1;
  let value = '';
  while (index < source.length && source[index] !== quote) {
    if (source[index] === '\\' && index + 1 < source.length) {
      value += source[index + 1];
      index += 2;
      continue;
    }
    value += source[index];
    index += 1;
  }
  if (index >= source.length) {
    throw new FormulaError('unterminated_string', { at: start });
  }
  return { type: 'string', value, at: start, end: index + 1 };
}

function readNumber(source: string, start: number): Token {
  let index = start;
  while (index < source.length && (isDigit(source[index] ?? '') || source[index] === '.')) {
    index += 1;
  }
  const raw = source.slice(start, index);
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) throw new FormulaError('invalid_number', { raw });
  return { type: 'number', value: raw, at: start, end: index };
}

function readIdentifier(source: string, start: number): Token {
  let index = start;
  while (index < source.length && /[A-Za-z0-9_]/.test(source[index] ?? '')) index += 1;
  return { type: 'identifier', value: source.slice(start, index), at: start, end: index };
}

export function tokenizeFormula(source: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < source.length) {
    const char = source[index] ?? '';
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    const at = index;
    if (char === '"' || char === "'") {
      const token = readString(source, index);
      tokens.push(token);
      index = token.end;
    } else if (isDigit(char)) {
      const token = readNumber(source, index);
      tokens.push(token);
      index = token.end;
    } else if (isIdentifierStart(char)) {
      const token = readIdentifier(source, index);
      tokens.push(token);
      index = token.end;
    } else if (TWO_CHAR_OPERATORS.has(source.slice(index, index + 2))) {
      tokens.push({ type: 'operator', value: source.slice(index, index + 2), at, end: at + 2 });
      index += 2;
    } else if (ONE_CHAR_OPERATORS.has(char)) {
      tokens.push({ type: 'operator', value: char, at, end: at + 1 });
      index += 1;
    } else if (PUNCTUATION.has(char)) {
      tokens.push({ type: 'punct', value: char, at, end: at + 1 });
      index += 1;
    } else {
      throw new FormulaError('unexpected_character', { char, at: index });
    }
  }
  return tokens;
}

// ---------------------------------------------------------------------------
// Parser: precedence climbing over the operator table above
// ---------------------------------------------------------------------------

/** Lowest binds loosest. Same shape as the table in docs/database-views.md. */
const PRECEDENCE: Record<string, number> = {
  or: 1,
  and: 2,
  '==': 3,
  '!=': 3,
  '<': 4,
  '<=': 4,
  '>': 4,
  '>=': 4,
  '+': 5,
  '-': 5,
  '*': 6,
  '/': 6,
  '%': 6,
};

/** Guard against a pathological nesting depth rather than blowing the stack. */
const MAX_FORMULA_DEPTH = 32;

class FormulaParser {
  private position = 0;

  constructor(private readonly tokens: readonly Token[]) {}

  parse(): FormulaNode {
    const node = this.parseExpression(0, 0);
    const leftover = this.tokens[this.position];
    if (leftover !== undefined) {
      throw new FormulaError('unexpected_token', { token: leftover.value, at: leftover.at });
    }
    return node;
  }

  private peek(): Token | undefined {
    return this.tokens[this.position];
  }

  private take(): Token {
    const token = this.tokens[this.position];
    if (token === undefined) throw new FormulaError('unexpected_end');
    this.position += 1;
    return token;
  }

  private expect(value: string): void {
    const token = this.take();
    if (token.value !== value) {
      throw new FormulaError('expected_token', { expected: value, found: token.value });
    }
  }

  private binaryOperatorAhead(): FormulaBinaryOperator | null {
    const token = this.peek();
    if (token === undefined) return null;
    const isOperator = token.type === 'operator';
    const isWordOperator =
      token.type === 'identifier' && (token.value === 'and' || token.value === 'or');
    if (!isOperator && !isWordOperator) return null;
    return PRECEDENCE[token.value] === undefined ? null : (token.value as FormulaBinaryOperator);
  }

  private parseExpression(minPrecedence: number, depth: number): FormulaNode {
    if (depth > MAX_FORMULA_DEPTH) throw new FormulaError('too_deep');
    let left = this.parseUnary(depth);
    for (;;) {
      const operator = this.binaryOperatorAhead();
      if (operator === null) break;
      const precedence = PRECEDENCE[operator] ?? 0;
      if (precedence < minPrecedence) break;
      this.position += 1;
      // Left-associative: the right side may only take strictly tighter operators.
      const right = this.parseExpression(precedence + 1, depth + 1);
      left = { kind: 'binary', operator, left, right };
    }
    return left;
  }

  private parseUnary(depth: number): FormulaNode {
    const token = this.peek();
    if (token?.type === 'operator' && token.value === '-') {
      this.position += 1;
      return { kind: 'negate', operand: this.parseUnary(depth + 1) };
    }
    return this.parsePrimary(depth);
  }

  private parsePrimary(depth: number): FormulaNode {
    if (depth > MAX_FORMULA_DEPTH) throw new FormulaError('too_deep');
    const token = this.take();
    if (token.type === 'number') return { kind: 'number', value: Number(token.value) };
    if (token.type === 'string') return { kind: 'text', value: token.value };
    if (token.value === '(') {
      const inner = this.parseExpression(0, depth + 1);
      this.expect(')');
      return inner;
    }
    if (token.type !== 'identifier') {
      throw new FormulaError('unexpected_token', { token: token.value, at: token.at });
    }
    if (token.value === 'true') return { kind: 'boolean', value: true };
    if (token.value === 'false') return { kind: 'boolean', value: false };
    return this.parseCall(token, depth);
  }

  private parseCall(name: Token, depth: number): FormulaNode {
    if (this.peek()?.value !== '(') {
      throw new FormulaError('not_a_function', { name: name.value });
    }
    this.expect('(');
    const args: FormulaNode[] = [];
    if (this.peek()?.value !== ')') {
      for (;;) {
        args.push(this.parseExpression(0, depth + 1));
        const next = this.peek();
        // Both separators are accepted: a German locale writes `;`, every
        // formula pasted from elsewhere writes `,`.
        if (next?.value === ',' || next?.value === ';') {
          this.position += 1;
          continue;
        }
        break;
      }
    }
    this.expect(')');

    if (name.value === 'prop') return toPropertyNode(args, name.at);
    if (formulaFunction(name.value) === undefined) {
      throw new FormulaError('unknown_function', { name: name.value });
    }
    return { kind: 'call', name: name.value, args };
  }
}

function toPropertyNode(args: readonly FormulaNode[], at: number): FormulaNode {
  const first = args[0];
  if (args.length !== 1 || first === undefined || first.kind !== 'text') {
    throw new FormulaError('prop_argument', { at });
  }
  return { kind: 'property', ref: first.value };
}

export function parseFormula(source: string): FormulaNode {
  const trimmed = source.trim();
  if (trimmed.length === 0) throw new FormulaError('empty');
  return new FormulaParser(tokenizeFormula(trimmed)).parse();
}

// ---------------------------------------------------------------------------
// Type check
// ---------------------------------------------------------------------------

/**
 * What a `prop("...")` reference resolves to. Returning `null` means "no such
 * column here", which is a formula error rather than a null value: a typo in a
 * column name has to be told to the person, not silently computed as empty.
 */
export type FormulaPropertyResolver = (ref: string) => FormulaValueType | null;

const COMPARABLE: Record<FormulaBinaryOperator, readonly FormulaValueType[] | 'same'> = {
  '+': ['number'],
  '-': ['number'],
  '*': ['number'],
  '/': ['number'],
  '%': ['number'],
  '<': ['number', 'date', 'text'],
  '<=': ['number', 'date', 'text'],
  '>': ['number', 'date', 'text'],
  '>=': ['number', 'date', 'text'],
  '==': 'same',
  '!=': 'same',
  and: ['boolean'],
  or: ['boolean'],
};

const ARITHMETIC = new Set<FormulaBinaryOperator>(['+', '-', '*', '/', '%']);
const LOGICAL = new Set<FormulaBinaryOperator>(['and', 'or']);

function checkBinary(
  operator: FormulaBinaryOperator,
  left: FormulaValueType,
  right: FormulaValueType,
): FormulaValueType {
  if (left !== right) {
    throw new FormulaError('type_mismatch', { operator, left, right });
  }
  const allowed = COMPARABLE[operator];
  if (allowed !== 'same' && !allowed.includes(left)) {
    throw new FormulaError('operator_not_applicable', { operator, type: left });
  }
  if (ARITHMETIC.has(operator)) return 'number';
  if (LOGICAL.has(operator)) return 'boolean';
  return 'boolean';
}

function checkArity(name: string, spec: FormulaFunctionSpec, count: number): void {
  const required = spec.params.length - (spec.optional ?? 0);
  const maximum = spec.rest === undefined ? spec.params.length : Number.POSITIVE_INFINITY;
  if (count < required || count > maximum) {
    throw new FormulaError('arity', { name, count });
  }
}

function checkCall(name: string, args: readonly FormulaValueType[]): FormulaValueType {
  const spec = formulaFunction(name);
  if (spec === undefined) throw new FormulaError('unknown_function', { name });
  checkArity(name, spec, args.length);

  args.forEach((actual, index) => {
    const expected = spec.params[index] ?? spec.rest;
    if (expected === undefined || expected === 'any') return;
    if (actual !== expected) {
      throw new FormulaError('argument_type', { name, index: index + 1, actual, expected });
    }
  });

  if (spec.returns !== 'branches') return spec.returns;
  const [first, second] = spec.branchesFrom ?? [0, 0];
  const left = args[first];
  const right = args[second];
  if (left === undefined || right === undefined || left !== right) {
    throw new FormulaError('branch_types', { name });
  }
  return left;
}

/**
 * Types a parsed formula, which is also what proves it can be compiled to SQL.
 * Throws `FormulaError` with a code the property editor renders in the reader's language.
 */
export function analyzeFormula(
  node: FormulaNode,
  resolve: FormulaPropertyResolver,
): FormulaValueType {
  switch (node.kind) {
    case 'number':
      return 'number';
    case 'text':
      return 'text';
    case 'boolean':
      return 'boolean';
    case 'property': {
      const type = resolve(node.ref);
      if (type === null) throw new FormulaError('unknown_property', { name: node.ref });
      return type;
    }
    case 'negate': {
      const inner = analyzeFormula(node.operand, resolve);
      if (inner !== 'number') throw new FormulaError('negate_number', { type: inner });
      return 'number';
    }
    case 'binary':
      return checkBinary(
        node.operator,
        analyzeFormula(node.left, resolve),
        analyzeFormula(node.right, resolve),
      );
    case 'call':
      return checkCall(
        node.name,
        node.args.map((argument) => analyzeFormula(argument, resolve)),
      );
  }
}

/** Parse and type in one step, the way every caller outside the tests wants it. */
export function compileFormulaSource(
  source: string,
  resolve: FormulaPropertyResolver,
): { node: FormulaNode; type: FormulaValueType } {
  const node = parseFormula(source);
  return { node, type: analyzeFormula(node, resolve) };
}

/** Every `prop("...")` a formula reads, for cycle detection and dependency checks. */
export function formulaPropertyRefs(node: FormulaNode): string[] {
  switch (node.kind) {
    case 'property':
      return [node.ref];
    case 'negate':
      return formulaPropertyRefs(node.operand);
    case 'binary':
      return [...formulaPropertyRefs(node.left), ...formulaPropertyRefs(node.right)];
    case 'call':
      return node.args.flatMap(formulaPropertyRefs);
    default:
      return [];
  }
}

/**
 * Rewrites every `prop("from")` in a formula to `prop("to")`.
 *
 * Renaming a column would otherwise break every formula that names it, and
 * "you cannot rename this column because a formula mentions it" is a rule
 * nobody would accept. Driven by the tokenizer rather than a text replace, so
 * a column called `Summe` cannot rewrite the string `"Summe pro Monat"` that
 * happens to sit in a `concat`.
 */
export function renameFormulaProperty(source: string, from: string, to: string): string {
  const tokens = tokenizeFormula(source);
  const spans: { at: number; end: number }[] = [];
  tokens.forEach((token, index) => {
    if (token.type !== 'identifier' || token.value !== 'prop') return;
    const open = tokens[index + 1];
    const argument = tokens[index + 2];
    if (open?.value !== '(' || argument?.type !== 'string' || argument.value !== from) return;
    spans.push({ at: argument.at, end: argument.end });
  });

  let result = source;
  for (const span of spans.reverse()) {
    result = result.slice(0, span.at) + JSON.stringify(to) + result.slice(span.end);
  }
  return result;
}
