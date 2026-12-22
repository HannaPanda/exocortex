import { type DiagramColors } from '@exocortex/editor';

/**
 * The tokens a diagram is drawn in. An image cannot read the page's variables,
 * so the computed colours are handed to the drawing as plain numbers.
 */
const SERIES = [
  '--syntax-function',
  '--syntax-string',
  '--syntax-variable',
  '--syntax-keyword',
  '--syntax-constant',
  '--syntax-inserted',
] as const;

let cached: DiagramColors | null = null;

/** A token as `#rrggbb`, whatever colour space it is written in: one painted pixel says it. */
function hexReader(): (token: string) => string {
  const style = window.getComputedStyle(document.documentElement);
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  return (token) => {
    if (context === null) return 'currentColor';
    context.fillStyle = style.getPropertyValue(token).trim();
    context.fillRect(0, 0, 1, 1);
    const [red = 0, green = 0, blue = 0] = context.getImageData(0, 0, 1, 1).data;
    return `#${[red, green, blue].map((part) => part.toString(16).padStart(2, '0')).join('')}`;
  };
}

export function diagramColors(): DiagramColors {
  if (cached !== null) return cached;
  const hex = hexReader();
  cached = {
    background: hex('--sunken'),
    node: hex('--card'),
    group: hex('--surface'),
    border: hex('--border-strong'),
    text: hex('--foreground'),
    line: hex('--muted-foreground'),
    alert: hex('--syntax-deleted'),
    series: SERIES.map(hex),
    onSeries: hex('--sunken'),
  };
  return cached;
}
