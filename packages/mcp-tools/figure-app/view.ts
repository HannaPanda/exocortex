import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps';

import {
  type CheckedFigure,
  checkFigure,
  figureChildren,
  type FigureElement,
  figureValues,
  type FormulaValue,
} from '@exocortex/contracts';

/**
 * An interactive figure in somebody else's chat (issue #424, ADR-154).
 *
 * This file is bundled into the one HTML document `ui://exocortex/figure`
 * serves. An MCP host draws it in a sandboxed frame and hands it the arguments
 * of `exo_figure_check`; the definition in them is checked here once more and
 * drawn. It calls no tool, loads nothing and sends nothing back but its height.
 * Every text arrives through `textContent`, never as markup.
 */
const SVG = 'http://www.w3.org/2000/svg';

const root = document.querySelector('main') ?? document.body;
let locale = 'de';
let shown: string | null = null;

class FigureView {
  /** What has to be written again whenever the reader moves something. */
  private readonly updates: (() => void)[] = [];
  private readonly state: Record<string, FormulaValue>;
  private readonly format: Intl.NumberFormat;

  constructor(private readonly checked: CheckedFigure) {
    this.state = { ...checked.figure.state };
    this.format = new Intl.NumberFormat(locale, { maximumFractionDigits: 6 });
  }

  draw(): Element {
    const element = this.checked.figure.elements[this.checked.figure.root];
    const drawn = element === undefined ? null : this.element(element);
    this.refresh();
    return drawn ?? document.createElement('div');
  }

  private refresh(): void {
    for (const update of this.updates) update();
  }

  private values(element: FigureElement) {
    return figureValues(this.checked, element, this.state, (value) => this.format.format(value));
  }

  private text(value: FormulaValue): string {
    if (typeof value === 'number') return this.format.format(value);
    return typeof value === 'string' ? value : '';
  }

  /** Writes into the state name a control is bound to. */
  private set(element: FigureElement, value: number | boolean): void {
    const bound = element.props.value;
    if (typeof bound !== 'object' || !('$bindState' in bound)) return;
    this.state[bound.$bindState.slice(1)] = value;
    this.refresh();
  }

  private live(node: Element, text: () => string): void {
    this.updates.push(() => {
      node.textContent = text();
    });
  }

  private element(element: FigureElement): Element | null {
    switch (element.type) {
      case 'Panel':
        return this.panel(element);
      case 'Text': {
        const node = document.createElement('p');
        this.live(node, () => this.text(this.values(element).value('text')));
        return node;
      }
      case 'Slider':
        return this.slider(element);
      case 'Toggle':
        return this.toggle(element);
      case 'Player':
        return this.player(element);
      case 'Drawing':
        return this.drawing(element);
      default:
        return null;
    }
  }

  private panel(element: FigureElement): Element {
    const title = this.text(this.values(element).value('title'));
    const node = document.createElement('section');
    node.setAttribute('aria-label', title);
    const heading = document.createElement('h2');
    heading.textContent = title;
    const children = figureChildren(this.checked.figure, element).map((child) =>
      this.element(child),
    );
    node.append(heading, ...children.filter((child) => child !== null));
    return node;
  }

  private slider(element: FigureElement): Element {
    const { num, value } = this.values(element);
    const node = document.createElement('label');
    node.className = 'slider';
    const label = document.createElement('span');
    label.textContent = this.text(value('label'));
    const output = document.createElement('output');
    this.live(output, () => this.text(this.values(element).value('value')));
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(num('min'));
    input.max = String(num('max'));
    input.step = String(num('step'));
    input.value = String(num('value'));
    input.setAttribute('aria-label', label.textContent);
    input.addEventListener('input', () => this.set(element, Number(input.value)));
    // Two controls may hold the same name; the one not moved follows.
    this.updates.push(() => {
      const next = String(this.values(element).num('value'));
      if (input.value !== next) input.value = next;
      input.setAttribute('aria-valuetext', output.textContent);
    });
    node.append(label, output, input);
    return node;
  }

  private toggle(element: FigureElement): Element {
    const node = document.createElement('label');
    node.className = 'toggle';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.addEventListener('change', () => this.set(element, input.checked));
    this.updates.push(() => {
      input.checked = this.values(element).value('value') === true;
    });
    node.append(input, this.text(this.values(element).value('label')));
    return node;
  }

  private player(element: FigureElement): Element {
    const node = document.createElement('div');
    node.className = 'player';
    const steps = this.values(element).num('steps');
    const step = (): number => {
      const current = Math.trunc(this.values(element).num('value'));
      return ((current % steps) + steps) % steps;
    };
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = this.text(this.values(element).value('label'));
    button.addEventListener('click', () => this.set(element, (step() + 1) % steps));
    const status = document.createElement('output');
    this.live(status, () => `${String(step() + 1)} / ${String(steps)}`);
    node.append(button, status);
    return node;
  }

  private drawing(element: FigureElement): Element {
    const { size } = this.values(element);
    const node = document.createElementNS(SVG, 'svg');
    node.setAttribute('viewBox', `0 0 ${String(size('width'))} ${String(size('height'))}`);
    node.setAttribute('role', 'presentation');
    node.style.maxWidth = `${String(size('width'))}px`;
    node.append(
      ...figureChildren(this.checked.figure, element)
        .map((child) => this.shape(child))
        .filter((child) => child !== null),
    );
    return node;
  }

  private shape(element: FigureElement): Element | null {
    const form = SHAPES[element.type];
    if (form === undefined) return null;
    const node = document.createElementNS(SVG, form.tag);
    this.updates.push(() => {
      const values = this.values(element);
      for (const [attribute, name] of Object.entries(form.places)) {
        node.setAttribute(attribute, String(values.num(name)));
      }
      for (const [attribute, name] of Object.entries(form.sizes)) {
        node.setAttribute(attribute, String(values.size(name)));
      }
      node.setAttribute('class', values.value('tone') === 'active' ? 'shape active' : 'shape');
    });
    if (element.type === 'Label') {
      this.live(node, () => this.text(this.values(element).value('text')));
    }
    return node;
  }
}

interface ShapeForm {
  tag: 'line' | 'circle' | 'rect' | 'text';
  /** SVG attribute to the property it is read from. */
  places: Record<string, string>;
  sizes: Record<string, string>;
}

const SHAPES: Partial<Record<FigureElement['type'], ShapeForm>> = {
  Line: {
    tag: 'line',
    places: { x1: 'x1', y1: 'y1', x2: 'x2', y2: 'y2' },
    sizes: { 'stroke-width': 'width' },
  },
  Circle: { tag: 'circle', places: { cx: 'x', cy: 'y' }, sizes: { r: 'r' } },
  Rect: { tag: 'rect', places: { x: 'x', y: 'y' }, sizes: { width: 'width', height: 'height' } },
  Label: { tag: 'text', places: { x: 'x', y: 'y' }, sizes: {} },
};

function draw(definition: string): void {
  shown = definition;
  const checked = checkFigure(definition);
  if (checked.ok) {
    root.replaceChildren(new FigureView(checked).draw());
    return;
  }
  // The model reads the exact place in the tool's answer and writes again.
  const note = document.createElement('p');
  note.className = 'note';
  note.textContent = locale.startsWith('de')
    ? 'Diese Fassung der Figur hat noch einen Fehler.'
    : 'This version of the figure still has a mistake.';
  root.replaceChildren(note);
}

function follow(context: McpUiHostContext | undefined): void {
  if (context?.theme !== undefined) applyDocumentTheme(context.theme);
  if (context?.styles?.variables !== undefined) applyHostStyleVariables(context.styles.variables);
  if (context?.locale === undefined || context.locale === locale) return;
  try {
    new Intl.NumberFormat(context.locale);
  } catch {
    return;
  }
  locale = context.locale;
  document.documentElement.lang = locale;
  if (shown !== null) draw(shown);
}

const app = new App({ name: 'eXocortex', version: '1.0.0' });
app.addEventListener('toolinput', ({ arguments: input }) => {
  if (typeof input?.definition === 'string') draw(input.definition);
});
app.addEventListener('hostcontextchanged', (change) => follow(change));
await app.connect();
follow(app.getHostContext());
