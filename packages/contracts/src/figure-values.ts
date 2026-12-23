import { type Figure, type FigureCheck, type FigureElement } from './figure';
import { evaluateFormula, type FormulaValue } from './formula-evaluate';

export type CheckedFigure = Extract<FigureCheck, { ok: true }>;

export interface FigureValues {
  value: (name: string) => FormulaValue;
  /** A finite number, zero where there is none. */
  num: (name: string) => number;
  /** A size is never negative, whatever a formula came to. */
  size: (name: string) => number;
}

/**
 * Reads an element's properties at one state of the figure, for whoever draws
 * it without `json-render`: the PDF at the state it starts with, the view of an
 * MCP client at the one its reader set (ADR-149, ADR-154).
 */
export function figureValues(
  { formulas }: CheckedFigure,
  element: FigureElement,
  state: Readonly<Record<string, FormulaValue>>,
  formatNumber: (value: number) => string,
): FigureValues {
  const read = (name: string): FormulaValue =>
    Object.hasOwn(state, name) ? (state[name] ?? null) : null;
  const value = (name: string): FormulaValue => {
    const prop = element.props[name];
    if (prop === undefined) return null;
    if (typeof prop !== 'object') return prop;
    if ('$bindState' in prop) return read(prop.$bindState.slice(1));
    const node = formulas.get(prop.$expr);
    return node === undefined ? null : evaluateFormula(node, { read, formatNumber });
  };
  const num = (name: string): number => {
    const entry = value(name);
    return typeof entry === 'number' && Number.isFinite(entry) ? entry : 0;
  };
  return { value, num, size: (name) => Math.max(0, num(name)) };
}

export function figureChildren(figure: Figure, element: FigureElement): FigureElement[] {
  return element.children.flatMap((id) => {
    const child = figure.elements[id];
    return child === undefined ? [] : [child];
  });
}
