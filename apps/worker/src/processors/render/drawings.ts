import {
  checkFigure,
  evaluateFormula,
  type Figure,
  type FigureCheck,
  type FigureElement,
  type FormulaValue,
  isFigureLanguage,
} from '@exocortex/contracts';
import { type DiagramColors, isDiagramLanguage, renderDiagram } from '@exocortex/editor';

import { escapeMarkdown } from './containers';

/**
 * The code blocks a page shows as a drawing, drawn for paper as well (issue
 * #424): a Mermaid diagram becomes a picture, an interactive figure its texts,
 * its settings and its drawing the way a reader finds it on opening the page.
 *
 * A source that cannot be drawn stays the code block it is, as on the page.
 */

/** Ink on white; the page's own colours are made for a dark ground. */
const PAPER = {
  background: '#ffffff',
  node: '#f4f4f5',
  group: '#fafafa',
  border: '#71717a',
  text: '#18181b',
  line: '#52525b',
  alert: '#fecaca',
  series: ['#bfdbfe', '#bbf7d0', '#fde68a', '#ddd6fe', '#fbcfe8', '#a5f3fc'],
  onSeries: '#18181b',
} as const satisfies DiagramColors;
const ACTIVE = '#d97706';

/** Drawings one document may carry; laying a large one out takes a moment. */
export const MAX_DRAWINGS = 50;

/** The width of the text in CSS pixels on A4, and how tall a drawing may get beside it. */
const TEXT_WIDTH = 605;
const MAX_RATIO = 1.3;

export interface DrawingAsset {
  name: string;
  bytes: Uint8Array;
}

export interface DrawnMarkdown {
  markdown: string;
  assets: DrawingAsset[];
  notes: string[];
}

export type Rasterize = (svg: string, width: number, height: number) => Promise<Uint8Array>;

interface Picture {
  svg: string;
  width: number;
  height: number;
  title: string;
}

const FENCE = /^(\s*(?:>\s?)*\s*)(`{3,}|~{3,})\s*([^\s`]*)/;

/** The share of the text's width a picture takes, for the note `IMAGE_FILTER` reads. */
export function widthPercent(width: number, height: number): number {
  const natural = (width / TEXT_WIDTH) * 100;
  const tallest = (MAX_RATIO * 100 * width) / Math.max(height, 1);
  return Math.max(1, Math.round(Math.min(100, natural, tallest)));
}

/** Replaces every drawn code block by what it shows. */
export async function drawCodeBlocks(
  markdown: string,
  rasterize: Rasterize,
): Promise<DrawnMarkdown> {
  const lines = markdown.split('\n');
  const result: string[] = [];
  const assets: DrawingAsset[] = [];
  const notes: string[] = [];

  const place = async (picture: Picture): Promise<string> => {
    const name = `drawing-${String(assets.length + 1)}.png`;
    assets.push({ name, bytes: await rasterize(picture.svg, picture.width, picture.height) });
    const share = widthPercent(picture.width, picture.height);
    return `![${escapeMarkdown(picture.title)}](assets/${name} "exocortex:${String(share)}:0")`;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const open = FENCE.exec(line);
    if (open === null) {
      result.push(line);
      continue;
    }
    const [, prefix = '', marker = '', language = ''] = open;
    const end = closingLine(lines, index, marker);
    const block = lines.slice(index, end + 1);
    index = end;
    const drawn = isDiagramLanguage(language) || isFigureLanguage(language);
    if (!drawn || assets.length >= MAX_DRAWINGS) {
      if (drawn) notes.push(`[render] a drawing was left as code: more than ${MAX_DRAWINGS}.`);
      result.push(...block);
      continue;
    }
    const source = block
      .slice(1, -1)
      .map((entry) => withoutPrefix(entry, prefix))
      .join('\n');
    try {
      const parts = isDiagramLanguage(language)
        ? [await place(await diagramPicture(source))]
        : await figureParts(source, place);
      // An empty line between the parts, inside whatever quote or list they stand in.
      result.push(...parts.flatMap((part) => [`${prefix}${part}`, prefix.trimEnd()]));
    } catch (error) {
      notes.push(`[render] a drawing was left as code: ${(error as Error).message}`);
      result.push(...block);
    }
  }
  return { markdown: result.join('\n'), assets, notes };
}

/** The line a fence ends on, or the last one when nobody closed it. */
function closingLine(lines: readonly string[], start: number, marker: string): number {
  for (let index = start + 1; index < lines.length; index += 1) {
    const fence = (lines[index] ?? '').replace(/^[\s>]*/, '').trimEnd();
    // Nothing but the marker's own character, at least as often as it opened.
    if (fence.length >= marker.length && fence === (marker[0] ?? '').repeat(fence.length)) {
      return index;
    }
  }
  return lines.length - 1;
}

function withoutPrefix(line: string, prefix: string): string {
  if (line.startsWith(prefix)) return line.slice(prefix.length);
  // A blank line in a quote or a list is written without the spaces at its end.
  return line.trim() === prefix.trim() ? '' : line;
}

async function diagramPicture(source: string): Promise<Picture> {
  const { svg, width, height, title } = await renderDiagram(source, PAPER);
  return { svg, width, height, title: title ?? '' };
}

type Checked = Extract<FigureCheck, { ok: true }>;

const number = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 6 });

function shown(value: FormulaValue): string {
  if (typeof value === 'number') return number.format(value);
  return typeof value === 'string' ? value : '';
}

/** Reads an element's properties with the figure's state as it starts. */
function valuesOf({ figure, formulas }: Checked, element: FigureElement) {
  const read = (name: string): FormulaValue =>
    Object.hasOwn(figure.state, name) ? (figure.state[name] ?? null) : null;
  const value = (name: string): FormulaValue => {
    const prop = element.props[name];
    if (prop === undefined) return null;
    if (typeof prop !== 'object') return prop;
    if ('$bindState' in prop) return read(prop.$bindState.slice(1));
    const node = formulas.get(prop.$expr);
    return node === undefined
      ? null
      : evaluateFormula(node, { read, formatNumber: (entry) => number.format(entry) });
  };
  const num = (name: string): number => {
    const entry = value(name);
    return typeof entry === 'number' && Number.isFinite(entry) ? entry : 0;
  };
  return { value, num, size: (name: string) => Math.max(0, num(name)) };
}

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
}

/** One shape of a `Drawing`, as the browser's `interactive-figure.tsx` draws it. */
function shapeSvg(checked: Checked, element: FigureElement): string {
  const { value, num, size } = valuesOf(checked, element);
  const active = value('tone') === 'active';
  const stroke = active ? ACTIVE : PAPER.border;
  const surface = `fill="${active ? ACTIVE : PAPER.node}" stroke="${stroke}"`;
  switch (element.type) {
    case 'Line':
      return `<line x1="${num('x1')}" y1="${num('y1')}" x2="${num('x2')}" y2="${num('y2')}" stroke-width="${size('width')}" stroke-linecap="round" stroke="${stroke}"/>`;
    case 'Circle':
      return `<circle cx="${num('x')}" cy="${num('y')}" r="${size('r')}" ${surface}/>`;
    case 'Rect':
      return `<rect x="${num('x')}" y="${num('y')}" width="${size('width')}" height="${size('height')}" rx="3" ${surface}/>`;
    case 'Label':
      // `dominant-baseline` is not read by every renderer, a shift is.
      return `<text x="${num('x')}" y="${num('y')}" dy="0.35em" text-anchor="middle" font-family="sans-serif" font-size="12"${active ? ' font-weight="600"' : ''} fill="${PAPER.text}">${escapeXml(shown(value('text')))}</text>`;
    default:
      return '';
  }
}

function drawingPicture(checked: Checked, element: FigureElement, title: string): Picture | null {
  const { size } = valuesOf(checked, element);
  const width = size('width');
  const height = size('height');
  if (width === 0 || height === 0) return null;
  const shapes = childrenOf(checked.figure, element).map((child) => shapeSvg(checked, child));
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="${PAPER.background}"/>${shapes.join('')}</svg>`,
    width,
    height,
    title,
  };
}

function childrenOf(figure: Figure, element: FigureElement): FigureElement[] {
  return element.children.flatMap((id) => {
    const child = figure.elements[id];
    return child === undefined ? [] : [child];
  });
}

/** An interactive figure as paper can show it: one paragraph or picture per element. */
async function figureParts(
  source: string,
  place: (picture: Picture) => Promise<string>,
): Promise<string[]> {
  const checked = checkFigure(source);
  if (!checked.ok) throw new Error(`${checked.problem.path}: ${checked.problem.message}`);
  const parts: string[] = [];
  const line = (text: string): string => escapeMarkdown(text.replaceAll(/\s+/g, ' ').trim());
  const visit = async (element: FigureElement, title: string): Promise<void> => {
    const { value, num } = valuesOf(checked, element);
    const label = line(shown(value('label')));
    switch (element.type) {
      case 'Panel': {
        const own = shown(value('title'));
        if (own.trim() !== '') parts.push(`**${line(own)}**`);
        for (const child of childrenOf(checked.figure, element)) await visit(child, own);
        return;
      }
      case 'Text':
        parts.push(line(shown(value('text'))));
        return;
      case 'Slider':
        parts.push(`${label}: ${line(shown(value('value')))}`);
        return;
      case 'Toggle':
        parts.push(`${value('value') === true ? '☑' : '☐'} ${label}`);
        return;
      case 'Player': {
        const steps = num('steps');
        const step = Math.trunc(num('value'));
        parts.push(
          `${label}: ${String((((step % steps) + steps) % steps) + 1)} / ${String(steps)}`,
        );
        return;
      }
      case 'Drawing': {
        const picture = drawingPicture(checked, element, title);
        if (picture !== null) parts.push(await place(picture));
        return;
      }
      default:
    }
  };
  const root = checked.figure.elements[checked.figure.root];
  if (root !== undefined) await visit(root, '');
  return parts.filter((part) => part !== '');
}
