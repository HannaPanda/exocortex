import { describe, expect, it, vi } from 'vitest';

import { svgToPng } from '@exocortex/storage';

import { drawCodeBlocks, widthPercent } from './drawings';

const raster = () => vi.fn((_svg: string) => Promise.resolve(new Uint8Array([1])));

const FIGURE = JSON.stringify({
  root: 'p',
  state: { zins: 3.5, an: true, schritt: 1 },
  elements: {
    p: { type: 'Panel', props: { title: 'Zins *fest*' }, children: ['s', 't', 'k', 'l', 'd'] },
    s: {
      type: 'Slider',
      props: { label: 'Zins', min: 0, max: 10, step: 0.1, value: { $bindState: '/zins' } },
    },
    t: { type: 'Toggle', props: { label: 'Aktiv', value: { $bindState: '/an' } } },
    k: { type: 'Text', props: { text: { $expr: 'concat("Zinsen: ", prop("zins") * 100, " €")' } } },
    l: { type: 'Player', props: { label: 'Weiter', steps: 4, value: { $bindState: '/schritt' } } },
    d: { type: 'Drawing', props: { width: 200, height: 40 }, children: ['c', 'x'] },
    c: {
      type: 'Circle',
      props: { x: { $expr: 'prop("zins") * 10' }, y: 20, r: 5, tone: 'active' },
    },
    x: { type: 'Label', props: { x: 90, y: 20, text: '<b>&' } },
  },
});

describe('drawCodeBlocks', () => {
  it('puts a picture where a diagram stood and leaves other code alone', async () => {
    const rasterize = raster();
    const { markdown, assets } = await drawCodeBlocks(
      [
        'Vorher',
        '',
        '```mermaid',
        'flowchart LR',
        '  accTitle: Ab_lauf',
        '  A --> B',
        '```',
        '',
        '````md',
        '```mermaid',
        'pie',
        '```',
        '````',
      ].join('\n'),
      rasterize,
    );
    expect(markdown).toMatch(/!\[Ab\\_lauf\]\(assets\/drawing-1\.png "exocortex:\d+:0"\)/);
    expect(markdown).toContain('````md\n```mermaid\npie\n```\n````');
    expect(markdown).not.toContain('flowchart');
    expect(assets.map((asset) => asset.name)).toEqual(['drawing-1.png']);
    expect(rasterize.mock.calls[0]?.[0]).toContain('background:#ffffff');
  });

  it('stays inside the quote or the list the block stood in', async () => {
    const { markdown } = await drawCodeBlocks(
      '> ```mermaid\n> pie\n>   "a" : 3\n> ```\n\n- Punkt\n\n  ```mermaid\n  pie\n\n    "a" : 3\n  ```\n  danach',
      raster(),
    );
    expect(markdown).toMatch(/^> !\[/m);
    expect(markdown).toMatch(/^ {2}!\[/m);
    expect(markdown).toContain('\n  danach');
  });

  it('keeps a source that is no diagram, and says so', async () => {
    const source = '```mermaid\nflowchart LR\n  A --> \n```';
    const { markdown, assets, notes } = await drawCodeBlocks(source, raster());
    expect(markdown).toBe(source);
    expect(assets).toEqual([]);
    expect(notes).toHaveLength(1);
  });

  it('writes a figure out the way it opens', async () => {
    const rasterize = raster();
    const { markdown } = await drawCodeBlocks(`\`\`\`figure\n${FIGURE}\n\`\`\``, rasterize);
    expect(markdown).toContain('**Zins \\*fest\\***');
    expect(markdown).toContain('Zins: 3,5');
    expect(markdown).toContain('☑ Aktiv');
    expect(markdown).toContain('Zinsen: 350 €');
    expect(markdown).toContain('Weiter: 2 / 4');
    expect(markdown).toContain('![Zins \\*fest\\*](assets/drawing-1.png "exocortex:33:0")');
    const svg = rasterize.mock.calls[0]?.[0] ?? '';
    expect(svg).toContain('<circle cx="35"');
    expect(svg).toContain('&lt;b&gt;&amp;');
  });

  it('gives real pixels', async () => {
    const { assets } = await drawCodeBlocks('```mermaid\npie\n  "a" : 3\n```', svgToPng);
    expect([...(assets[0]?.bytes.slice(1, 4) ?? [])]).toEqual([80, 78, 71]);
  });

  it('keeps a small drawing small and a tall one on its page', () => {
    expect(widthPercent(121, 50)).toBe(20);
    expect(widthPercent(5000, 100)).toBe(100);
    expect(widthPercent(300, 3000)).toBe(13);
  });
});
