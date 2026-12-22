import { describe, expect, it } from 'vitest';

import {
  type DiagramColors,
  DiagramError,
  isDiagramLanguage,
  MAX_DIAGRAM_SOURCE_LENGTH,
  renderDiagram,
} from './diagram';

const COLORS: DiagramColors = {
  background: '#101112',
  node: '#202122',
  group: '#303132',
  border: '#404142',
  text: '#f0f1f2',
  line: '#a0a1a2',
  alert: '#c0c1c2',
  series: ['#b0b1b2', '#d0d1d2'],
  onSeries: '#000102',
};

async function failure(source: string): Promise<DiagramError> {
  const error: unknown = await renderDiagram(source, COLORS).catch((reason: unknown) => reason);
  expect(error).toBeInstanceOf(DiagramError);
  return error as DiagramError;
}

describe('isDiagramLanguage', () => {
  it('knows the fence name however it is written', () => {
    expect(isDiagramLanguage(' Mermaid ')).toBe(true);
    expect(isDiagramLanguage('markdown')).toBe(false);
    expect(isDiagramLanguage(null)).toBe(false);
  });
});

describe('renderDiagram', () => {
  it('draws a flowchart in our colours, sized and titled', async () => {
    const drawing = await renderDiagram(
      'flowchart LR\n  accTitle: Ablauf\n  A[Antrag] --> B[Fertig]',
      COLORS,
    );
    expect(drawing.title).toBe('Ablauf');
    expect(drawing.svg).toContain('Antrag');
    expect(drawing.svg).toContain(COLORS.node);
    expect(drawing.svg.slice(0, drawing.svg.indexOf('>'))).toContain(
      `width="${String(drawing.width)}" height="${String(drawing.height)}" style="background:#101112"`,
    );
    expect(drawing.svg).not.toContain('max-width');
  });

  it.each([
    'sequenceDiagram\n  Anna->>Server: Anmelden',
    'pie\n  "a" : 3\n  "b" : 4',
    'mindmap\n  root((Haus))\n    Bad',
    'timeline\n  2024 : Start',
    'gantt\n  dateFormat YYYY-MM-DD\n  Test :crit, 2026-01-01, 4d',
    'stateDiagram-v2\n  [*] --> Offen',
  ])('draws %s without a DOM', async (source) => {
    expect((await renderDiagram(source, COLORS)).svg).toMatch(/^<svg [^>]*xmlns=/u);
  });

  it('names the line a source fails at', async () => {
    expect(await failure('flowchart LR\n  A -->')).toMatchObject({ reason: 'invalid', line: 2 });
    expect(await failure('das ist kein Diagramm')).toMatchObject({ reason: 'invalid' });
  });

  it('refuses a source too long to lay out', async () => {
    const source = `flowchart LR\n${'%'.repeat(MAX_DIAGRAM_SOURCE_LENGTH)}`;
    expect(await failure(source)).toMatchObject({ reason: 'too_long' });
  });

  it('writes no markup of the author and no script into the drawing', async () => {
    const { svg } = await renderDiagram(
      [
        '%%{init: {"securityLevel":"loose","htmlLabels":true,"themeCSS":"*{background:url(https://x.test/a)}"}}%%',
        'flowchart LR',
        '  A["<img src=x onerror=alert(1)><script>alert(1)</script>"] --> B',
        '  click A "javascript:alert(1)"',
      ].join('\n'),
      COLORS,
    );
    expect(svg).not.toMatch(/<(?:script|img|foreignObject|style)\b/iu);
    expect(svg).not.toContain('javascript:');
    expect(svg).not.toContain('x.test');
  });
});
