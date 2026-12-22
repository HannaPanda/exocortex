import { z } from 'zod';

import {
  analyzeFormula,
  FormulaError,
  type FormulaNode,
  type FormulaValueType,
  parseFormula,
} from './database-formula';
import { FORMULA_DATE_FUNCTIONS } from './formula-evaluate';

/**
 * An interactive figure: a definition, not a program (issue #424, ADR-149).
 *
 * The text is a code block in the language `figure`, holding one JSON object:
 * a tree of elements from the closed catalogue below, a flat state, and
 * formulas in the language of ADR-041. `checkFigure` is the whole boundary. The
 * API asks it when an agent writes one and the browser asks it before drawing,
 * because the renderer behind it trusts what it is given: it never ends on an
 * element that contains itself.
 */

/** The code block language whose text is a figure. */
export const FIGURE_LANGUAGE = 'figure';

export function isFigureLanguage(language: unknown): boolean {
  return typeof language === 'string' && language.trim().toLowerCase() === FIGURE_LANGUAGE;
}

export const FIGURE_LIMITS = {
  source: 40_000,
  elements: 200,
  depth: 12,
  state: 40,
  text: 1000,
  formula: 500,
  /** Coordinates and sizes; nothing a screen shows is further out. */
  number: 1_000_000,
  playerSteps: 1000,
} as const;

export type FigureStateValue = number | boolean | string;
export type FigureTone = 'active' | 'idle';

/** A property's value: written out, computed from the state, or bound to it. */
export type FigureProp = number | string | boolean | { $expr: string } | { $bindState: string };

export interface FigureElement {
  type: FigureElementType;
  props: Record<string, FigureProp>;
  children: string[];
}

export interface Figure {
  root: string;
  state: Record<string, FigureStateValue>;
  elements: Record<string, FigureElement>;
}

interface PropSpec {
  type: 'number' | 'text' | 'tone';
  /** May hold a formula; a control's own limits may not. */
  computed: boolean;
  optional?: true;
}

interface ElementSpec {
  props: Readonly<Record<string, PropSpec>>;
  /** The type of state its `value` is bound to, for something a reader moves. */
  binds?: 'number' | 'boolean';
  children: 'none' | 'blocks' | 'shapes';
  /** A shape stands in a `Drawing`, everything else beside the text. */
  shape: boolean;
}

const literalNumber: PropSpec = { type: 'number', computed: false };
const literalText: PropSpec = { type: 'text', computed: false };
const number: PropSpec = { type: 'number', computed: true };
const text: PropSpec = { type: 'text', computed: true };
const tone: PropSpec = { type: 'tone', computed: true, optional: true };

const control = { children: 'none', shape: false } as const;
const shape = { children: 'none', shape: true } as const;

/** Every element there is. What is not in here cannot be made. */
export const FIGURE_CATALOG = {
  Panel: { props: { title: literalText }, children: 'blocks', shape: false },
  Text: { props: { text }, children: 'none', shape: false },
  Slider: {
    ...control,
    props: { label: literalText, min: literalNumber, max: literalNumber, step: literalNumber },
    binds: 'number',
  },
  Toggle: { ...control, props: { label: literalText }, binds: 'boolean' },
  Player: { ...control, props: { label: literalText, steps: literalNumber }, binds: 'number' },
  Drawing: {
    props: { width: literalNumber, height: literalNumber },
    children: 'shapes',
    shape: false,
  },
  Line: {
    ...shape,
    props: { x1: number, y1: number, x2: number, y2: number, width: number, tone },
  },
  Circle: { ...shape, props: { x: number, y: number, r: number, tone } },
  Rect: { ...shape, props: { x: number, y: number, width: number, height: number, tone } },
  Label: { ...shape, props: { x: number, y: number, text, tone } },
} as const satisfies Record<string, ElementSpec>;

export type FigureElementType = keyof typeof FIGURE_CATALOG;

/** What is wrong and where, in English: an agent reads it and writes again. */
export interface FigureProblem {
  /** `elements.slider.props.min`, or empty for the text as a whole. */
  path: string;
  message: string;
}

export type FigureCheck =
  | { ok: true; figure: Figure; formulas: ReadonlyMap<string, FormulaNode> }
  | { ok: false; problem: FigureProblem };

class Refusal extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(message);
  }
}

const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/u;
const STATE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/u;

/** A name that reaches into an object's prototype is no name. */
function isName(value: string, form: RegExp): boolean {
  return form.test(value) && !(value in {});
}

type Entries = Record<string, unknown>;

function objectAt(value: unknown, path: string): Entries {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Refusal(path, 'has to be an object');
  }
  return value as Entries;
}

function onlyKeys(value: Entries, allowed: readonly string[], path: string): void {
  const foreign = Object.keys(value).find((key) => !allowed.includes(key));
  if (foreign !== undefined) {
    throw new Refusal(
      path,
      `"${foreign.slice(0, 60)}" is not known here; allowed: ${allowed.join(', ')}`,
    );
  }
}

function checkNumber(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Refusal(path, 'has to be a number');
  }
  if (Math.abs(value) > FIGURE_LIMITS.number) throw new Refusal(path, 'is too large a number');
  return value;
}

function checkText(value: unknown, path: string): string {
  if (typeof value !== 'string') throw new Refusal(path, 'has to be a text');
  if (value.length > FIGURE_LIMITS.text) {
    throw new Refusal(path, `is longer than ${String(FIGURE_LIMITS.text)} characters`);
  }
  return value;
}

function checkState(value: unknown): Record<string, FigureStateValue> {
  const state: Record<string, FigureStateValue> = {};
  const entries = Object.entries(value === undefined ? {} : objectAt(value, 'state'));
  if (entries.length > FIGURE_LIMITS.state) {
    throw new Refusal('state', `holds more than ${String(FIGURE_LIMITS.state)} names`);
  }
  for (const [name, initial] of entries) {
    const path = `state.${name.slice(0, 60)}`;
    if (!isName(name, STATE_NAME)) {
      throw new Refusal(path, 'is no name: letters, digits and _, starting with a letter');
    }
    if (typeof initial === 'boolean') state[name] = initial;
    else if (typeof initial === 'number') state[name] = checkNumber(initial, path);
    else if (typeof initial === 'string') state[name] = checkText(initial, path);
    else throw new Refusal(path, 'has to be a number, a text, true or false');
  }
  return state;
}

/**
 * `concat` takes texts only, which a database column's formula has to say with
 * `format`. Here every value may be joined, as every model writes it.
 */
function joinable(node: FormulaNode): FormulaNode {
  switch (node.kind) {
    case 'negate':
      return { ...node, operand: joinable(node.operand) };
    case 'binary':
      return { ...node, left: joinable(node.left), right: joinable(node.right) };
    case 'call': {
      const args = node.args.map(joinable);
      if (node.name !== 'concat') return { ...node, args };
      return { ...node, args: args.map((arg) => ({ kind: 'call', name: 'format', args: [arg] })) };
    }
    default:
      return node;
  }
}

function usesDates(node: FormulaNode): boolean {
  switch (node.kind) {
    case 'negate':
      return usesDates(node.operand);
    case 'binary':
      return usesDates(node.left) || usesDates(node.right);
    case 'call':
      return FORMULA_DATE_FUNCTIONS.has(node.name) || node.args.some(usesDates);
    default:
      return false;
  }
}

function stateType(value: FigureStateValue): FormulaValueType {
  return typeof value === 'string' ? 'text' : (typeof value as 'number' | 'boolean');
}

class FigureChecker {
  readonly formulas = new Map<string, FormulaNode>();

  constructor(private readonly state: Record<string, FigureStateValue>) {}

  element(value: unknown, path: string): FigureElement {
    const raw = objectAt(value, path);
    onlyKeys(raw, ['type', 'props', 'children'], path);
    const type = raw.type;
    if (typeof type !== 'string' || !Object.hasOwn(FIGURE_CATALOG, type)) {
      throw new Refusal(
        `${path}.type`,
        `has to be one of ${Object.keys(FIGURE_CATALOG).join(', ')}`,
      );
    }
    const spec: ElementSpec = FIGURE_CATALOG[type as FigureElementType];
    const props = this.props(raw.props, spec, `${path}.props`);
    const children = raw.children ?? [];
    if (!Array.isArray(children) || children.some((child) => typeof child !== 'string')) {
      throw new Refusal(`${path}.children`, 'has to be a list of element names');
    }
    if (spec.children === 'none' && children.length > 0) {
      throw new Refusal(`${path}.children`, `${type} holds no other element`);
    }
    return { type: type as FigureElementType, props, children: children as string[] };
  }

  private props(value: unknown, spec: ElementSpec, path: string): Record<string, FigureProp> {
    const raw = objectAt(value ?? {}, path);
    onlyKeys(raw, [...Object.keys(spec.props), ...(spec.binds ? ['value'] : [])], path);
    const props: Record<string, FigureProp> = {};
    for (const [name, prop] of Object.entries(spec.props)) {
      if (raw[name] !== undefined) props[name] = this.prop(raw[name], prop, `${path}.${name}`);
      else if (prop.optional !== true) throw new Refusal(`${path}.${name}`, 'is missing');
    }
    if (spec.binds !== undefined) props.value = this.binding(raw.value, spec.binds, path);
    this.limits(props, path);
    return props;
  }

  private prop(value: unknown, spec: PropSpec, path: string): FigureProp {
    if (typeof value === 'object' && value !== null) {
      if (!spec.computed) throw new Refusal(path, 'has to be written out, without a formula');
      const raw = objectAt(value, path);
      onlyKeys(raw, ['$expr'], path);
      return { $expr: this.formula(raw.$expr, spec, path) };
    }
    if (spec.type === 'number') return checkNumber(value, path);
    const checked = checkText(value, path);
    if (spec.type === 'tone' && checked !== 'active' && checked !== 'idle') {
      throw new Refusal(path, 'has to be "active" or "idle"');
    }
    return checked;
  }

  private formula(source: unknown, spec: PropSpec, path: string): string {
    if (typeof source !== 'string') throw new Refusal(path, '$expr has to be a formula as text');
    if (source.length > FIGURE_LIMITS.formula) {
      throw new Refusal(
        path,
        `the formula is longer than ${String(FIGURE_LIMITS.formula)} characters`,
      );
    }
    try {
      const node = joinable(parseFormula(source));
      if (usesDates(node)) throw new Refusal(path, 'a figure has no dates');
      const type = analyzeFormula(node, (ref) =>
        Object.hasOwn(this.state, ref) ? stateType(this.state[ref] ?? 0) : null,
      );
      const allowed: readonly FormulaValueType[] =
        spec.type === 'text' ? ['text', 'number'] : [spec.type === 'number' ? 'number' : 'text'];
      if (!allowed.includes(type)) {
        throw new Refusal(path, `the formula gives a ${type}, expected a ${allowed.join(' or ')}`);
      }
      this.formulas.set(source, node);
      return source;
    } catch (error) {
      if (error instanceof FormulaError) throw new Refusal(path, error.message);
      throw error;
    }
  }

  private binding(value: unknown, expected: 'number' | 'boolean', path: string): FigureProp {
    const at = `${path}.value`;
    const bound = objectAt(value, at).$bindState;
    const name = typeof bound === 'string' && bound.startsWith('/') ? bound.slice(1) : null;
    if (name === null || !Object.hasOwn(this.state, name)) {
      throw new Refusal(at, 'has to be {"$bindState": "/name"} with a name out of state');
    }
    onlyKeys(objectAt(value, at), ['$bindState'], at);
    if (typeof this.state[name] !== expected) {
      throw new Refusal(at, `state.${name} has to start as a ${expected}`);
    }
    return { $bindState: `/${name}` };
  }

  private limits(props: Record<string, FigureProp>, path: string): void {
    const { min, max, step, steps } = props;
    if (typeof min === 'number' && typeof max === 'number' && typeof step === 'number') {
      if (min >= max) throw new Refusal(`${path}.max`, 'has to be larger than min');
      if (step <= 0) throw new Refusal(`${path}.step`, 'has to be larger than 0');
    }
    if (
      typeof steps === 'number' &&
      (!Number.isInteger(steps) || steps < 2 || steps > FIGURE_LIMITS.playerSteps)
    ) {
      throw new Refusal(
        `${path}.steps`,
        `has to be a whole number from 2 to ${String(FIGURE_LIMITS.playerSteps)}`,
      );
    }
    for (const side of ['width', 'height'] as const) {
      const size = props[side];
      if (typeof size === 'number' && size < 0) throw new Refusal(`${path}.${side}`, 'is negative');
    }
  }
}

/** Every element once, below the root, and each where it can stand. */
function checkTree(root: string, elements: Record<string, FigureElement>): void {
  const seen = new Set<string>();
  const visit = (id: string, parent: string | null, depth: number): void => {
    const path = parent === null ? 'root' : `elements.${parent}.children`;
    const element = Object.hasOwn(elements, id) ? elements[id] : undefined;
    if (element === undefined) throw new Refusal(path, `there is no element "${id.slice(0, 60)}"`);
    if (seen.has(id)) throw new Refusal(path, `"${id}" stands in the figure twice`);
    if (depth > FIGURE_LIMITS.depth) throw new Refusal(path, 'is nested too deeply');
    seen.add(id);
    const holds = FIGURE_CATALOG[element.type].children;
    for (const child of element.children) {
      visit(child, id, depth + 1);
      const childType = elements[child]?.type;
      if (childType === undefined) continue;
      if (FIGURE_CATALOG[childType].shape !== (holds === 'shapes')) {
        throw new Refusal(
          `elements.${id}.children`,
          `${childType} cannot stand in a ${element.type}`,
        );
      }
    }
  };
  visit(root, null, 1);
  if (elements[root]?.type !== 'Panel') throw new Refusal('root', 'has to be a Panel');
  const stray = Object.keys(elements).find((id) => !seen.has(id));
  if (stray !== undefined) throw new Refusal(`elements.${stray}`, 'belongs to no other element');
}

/** Reads a figure's text. The answer names one problem at a time, with its place. */
export function checkFigure(source: string): FigureCheck {
  try {
    if (source.length > FIGURE_LIMITS.source) {
      throw new Refusal('', `is longer than ${String(FIGURE_LIMITS.source)} characters`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(source);
    } catch (error) {
      throw new Refusal('', `is no valid JSON: ${(error as Error).message.slice(0, 200)}`);
    }
    const raw = objectAt(parsed, '');
    onlyKeys(raw, ['root', 'state', 'elements'], '');
    if (typeof raw.root !== 'string') throw new Refusal('root', 'has to name an element');
    const state = checkState(raw.state);
    const checker = new FigureChecker(state);
    const entries = Object.entries(objectAt(raw.elements, 'elements'));
    if (entries.length > FIGURE_LIMITS.elements) {
      throw new Refusal('elements', `holds more than ${String(FIGURE_LIMITS.elements)} elements`);
    }
    const elements: Record<string, FigureElement> = {};
    for (const [id, value] of entries) {
      const path = `elements.${id.slice(0, 60)}`;
      if (!isName(id, NAME)) throw new Refusal(path, 'is no name for an element');
      elements[id] = checker.element(value, path);
    }
    checkTree(raw.root, elements);
    return { ok: true, figure: { root: raw.root, state, elements }, formulas: checker.formulas };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { ok: false, problem: { path: error.path, message: error.message } };
  }
}

export const checkFigureRequestSchema = z.object({
  definition: z.string().min(1).max(FIGURE_LIMITS.source),
});
export type CheckFigureRequest = z.infer<typeof checkFigureRequestSchema>;

/** One problem at a time, with its place; none means the figure is drawn. */
export const checkFigureResponseSchema = z.object({
  ok: z.boolean(),
  problem: z.object({ path: z.string(), message: z.string() }).nullable(),
});
export type CheckFigureResponse = z.infer<typeof checkFigureResponseSchema>;
