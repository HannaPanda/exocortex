import { describe, expect, it } from 'vitest';

import { checkFigure, FIGURE_LIMITS, isFigureLanguage } from './figure';
import { evaluateFormula } from './formula-evaluate';

type Element = { type: string; props?: Record<string, unknown>; children?: unknown };

function figure(
  elements: Record<string, Element>,
  state: Record<string, unknown> = {},
  children: string[] = Object.keys(elements),
): string {
  return JSON.stringify({
    root: 'p',
    state,
    elements: { p: { type: 'Panel', props: { title: 'Probe' }, children }, ...elements },
  });
}

function problem(source: string): { path: string; message: string } {
  const checked = checkFigure(source);
  if (checked.ok) throw new Error('expected a refusal');
  return checked.problem;
}

const SLIDER = { label: 'Zins', min: 0, max: 10, step: 0.1, value: { $bindState: '/zins' } };

describe('checkFigure', () => {
  it('accepts a calculator the way a model writes it, and hands out its formulas', () => {
    const source = `concat("Zinsen: ", round(prop("zins") * 100, 2), " €")`;
    const checked = checkFigure(
      figure(
        {
          s: { type: 'Slider', props: SLIDER, children: [] },
          t: { type: 'Text', props: { text: { $expr: source } } },
          d: { type: 'Drawing', props: { width: 100, height: 20 }, children: ['c'] },
          c: {
            type: 'Circle',
            props: {
              x: { $expr: 'prop("zins") * 10' },
              y: 10,
              r: 4,
              tone: { $expr: 'if(prop("zins") > 5, "active", "idle")' },
            },
          },
        },
        { zins: 3 },
        ['s', 't', 'd'],
      ),
    );
    if (!checked.ok) throw new Error(checked.problem.message);
    const node = checked.formulas.get(source);
    if (node === undefined) throw new Error('no formula');
    expect(evaluateFormula(node, { read: () => 3.5 })).toBe('Zinsen: 350 €');
  });

  it('refuses what would never end, or stand twice', () => {
    expect(
      problem(figure({ a: { type: 'Panel', props: { title: 'A' }, children: ['a'] } })).message,
    ).toContain('twice');
    expect(
      problem(figure({ a: { type: 'Text', props: { text: 'x' } } }, {}, ['a', 'a'])).path,
    ).toBe('elements.p.children');
    expect(problem(figure({}, {}, ['weg'])).message).toContain('no element');
    expect(problem(figure({ a: { type: 'Text', props: { text: 'x' } } }, {}, [])).path).toBe(
      'elements.a',
    );
  });

  it.each(['iframe', 'constructor', '__proto__', 'panel'])('knows no element %s', (type) => {
    expect(problem(figure({ a: { type } })).path).toBe('elements.a.type');
  });

  it.each(['__proto__', 'constructor', 'toString', 'a b', '1a', ''])(
    'takes no state name %j',
    (name) => {
      expect(problem(`{"root":"p","state":{${JSON.stringify(name)}:1},"elements":{}}`).path).toBe(
        `state.${name}`,
      );
    },
  );

  it('refuses unknown properties and names the known ones', () => {
    expect(
      problem(figure({ a: { type: 'Text', props: { text: 'x', onClick: 'alert(1)' } } })).message,
    ).toContain('allowed: text');
    expect(problem(figure({ a: { type: 'Text', props: { text: { $state: '/x' } } } })).path).toBe(
      'elements.a.props.text',
    );
  });

  it('checks a formula and a binding against the state', () => {
    const text = (expr: string, state = {}) =>
      problem(figure({ a: { type: 'Text', props: { text: { $expr: expr } } } }, state)).message;
    expect(text('prop("fehlt")')).toContain('fehlt');
    expect(text('prop("a") +', { a: 1 })).toContain('ends too early');
    expect(text('prop("a") > 1', { a: 1 })).toContain('gives a boolean');
    expect(text('year(now())')).toContain('no dates');
    expect(problem(figure({ s: { type: 'Slider', props: SLIDER } })).path).toBe(
      'elements.s.props.value',
    );
    expect(
      problem(figure({ s: { type: 'Slider', props: SLIDER } }, { zins: true })).message,
    ).toContain('start as a number');
  });

  it('keeps shapes in a drawing and everything else out of it', () => {
    const circle = { type: 'Circle', props: { x: 1, y: 1, r: 1 } };
    expect(problem(figure({ c: circle })).message).toBe('Circle cannot stand in a Panel');
    expect(
      problem(
        figure(
          {
            d: { type: 'Drawing', props: { width: 1, height: 1 }, children: ['t'] },
            t: { type: 'Text', props: { text: 'x' } },
          },
          {},
          ['d'],
        ),
      ).message,
    ).toBe('Text cannot stand in a Drawing');
  });

  it('holds its limits', () => {
    const many = Object.fromEntries(
      Array.from({ length: FIGURE_LIMITS.elements + 1 }, (_, index) => [
        `t${String(index)}`,
        { type: 'Text', props: { text: 'x' } },
      ]),
    );
    expect(problem(figure(many)).path).toBe('elements');
    expect(problem('x'.repeat(FIGURE_LIMITS.source + 1)).message).toContain('longer');
    expect(problem('{').message).toContain('no valid JSON');
    expect(problem('[]').message).toBe('has to be an object');
    expect(
      problem(figure({ s: { type: 'Slider', props: { ...SLIDER, max: 0 } } }, { zins: 1 })).path,
    ).toBe('elements.s.props.max');
  });

  it('answers instead of throwing when a name is one every object has', () => {
    for (const name of ['toString', 'constructor', 'valueOf', '__proto__', 'hasOwnProperty']) {
      const text = (props: Record<string, unknown>) => figure({ t: { type: 'Text', props } });
      expect(problem(text({ text: { $expr: `${name}(1)` } })).path).toBe('elements.t.props.text');
      expect(problem(text({ text: { $expr: `prop("${name}")` } })).path).toBe(
        'elements.t.props.text',
      );
      expect(problem(text({ text: 'a', [name]: 1 })).path).toContain('elements.t.props');
      expect(problem(figure({ t: { type: name, props: {} } })).path).toBe('elements.t.type');
      expect(problem(figure({}, {}, [name])).path).toContain('elements.p.children');
      const slider = { ...SLIDER, value: { $bindState: `/${name}` } };
      expect(problem(figure({ s: { type: 'Slider', props: slider } })).path).toContain('value');
    }
  });

  it('knows its code block language', () => {
    expect(isFigureLanguage('Figure')).toBe(true);
    expect(isFigureLanguage('json')).toBe(false);
  });
});
