import { describe, expect, it } from 'vitest';

import { buildMarkdownRegistry } from '@exocortex/editor';

import { flattenContainers, PDF_CONTAINERS } from './containers';

/** Blank lines are only there to separate blocks; one is as good as three. */
const flat = (markdown: string): string =>
  flattenContainers(markdown)
    .replace(/\n{2,}/g, '\n\n')
    .trim();

describe('flattenContainers', () => {
  it('knows every container the editor writes (issue #416)', () => {
    expect(Object.keys(PDF_CONTAINERS).sort()).toEqual(
      Object.keys(buildMarkdownRegistry().containers).sort(),
    );
  });

  it.each([
    [
      ':::toggle Mehr *erfahren*\nInhalt\n\n- Punkt\n:::',
      '**Mehr *erfahren***\n\nInhalt\n\n- Punkt',
    ],
    [':::toggle **Fett** und mehr ^abcdefghijkl\nInhalt\n:::', '**Fett und mehr**\n\nInhalt'],
    [':::toggle\nInhalt\n:::', 'Inhalt'],
    ['::::columns\n:::column\nLinks\n:::\n:::column\nRechts\n:::\n::::', 'Links\n\nRechts'],
    [':::toc\n:::', ''],
    [':::breadcrumb\n:::', ''],
    [':::page Andere *Seite*\n:::', '*Seite:* Andere \\*Seite\\*'],
    [':::transclusion Quelle^abcdefghijkl\n:::', '*Eingebunden aus:* Quelle'],
    [':::database-embed Aufgaben ^abcdefghijkl\n:::', '*Datenbank:* Aufgaben'],
    [':::saved-query Offenes\n:::', '*Gespeicherte Suche:* Offenes'],
    [':::file /api/attachments/a/download Das Handbuch.pdf\n:::', '*Datei:* Das Handbuch.pdf'],
    [':::pdf /api/attachments/a/download Vertrag_1.pdf\n:::', '*PDF:* Vertrag\\_1.pdf'],
    [':::video /api/attachments/a/download\n:::', '*Video*'],
    [':::audio /api/attachments/a/download Notiz.mp3\n:::', '*Audio:* Notiz.mp3'],
    [':::embed https://example.org/a_b\n:::', '*Eingebettet:* <https://example.org/a_b>'],
    [
      ':::bookmark https://example.org Ein Titel\n:::',
      '*Lesezeichen:* Ein Titel, <https://example.org>',
    ],
    [':::bookmark javascript:alert(1)\n:::', '*Lesezeichen:* javascript:alert(1)'],
    [':::spaeter Worte\nText\n:::', 'Worte\n\nText'],
  ])('%j', (markdown, expected) => {
    expect(flat(`Vorher\n\n${markdown}\n\nNachher`)).toBe(
      ['Vorher', expected, 'Nachher'].filter((part) => part.length > 0).join('\n\n'),
    );
  });

  it('keeps nested blocks, and a block in a list or a quote where it stood', () => {
    expect(flat(':::toggle Außen\n:::toggle Innen\nText\n:::\nDanach\n:::')).toBe(
      '**Außen**\n\n**Innen**\n\nText\n\nDanach',
    );
    expect(flattenContainers('- Punkt\n  :::page Ziel\n  :::')).toBe(
      '- Punkt\n\n  *Seite:* Ziel\n\n',
    );
    expect(flattenContainers('> :::page Ziel\n> :::')).toBe('>\n> *Seite:* Ziel\n>\n>');
  });

  it.each([
    ['> [!info] ℹ️ Wichtig ^abcdefghijkl\n> Text', '> **Wichtig**\n>\n> Text'],
    ['> [!note] 💡\n> Text', '>\n>\n> Text'],
    ['> [!note] A *b* $c$\n> Text', '> **A \\*b\\* \\$c\\$**\n>\n> Text'],
    ['> [!a] 💡 A\n> > [!b] 🚨 B\n> > Text', '> **A**\n>\n> > **B**\n> >\n> > Text'],
    ['- Eins\n\n  > [!pink] 🌸 T\n  > Text', '- Eins\n\n  > **T**\n  >\n  > Text'],
    ['- > [!pink] 🌸 T\n  > Text', '- > **T**\n  >\n  > Text'],
    ['| > [!info] Titel > Text | B |', '| Titel > Text | B |'],
    ['| > [!info] ℹ️ Titel > Text | B |', '|  Titel > Text | B |'],
    ['```\n> [!info] Code\n```', '```\n> [!info] Code\n```'],
    ['> Zitat [!info] mittendrin', '> Zitat [!info] mittendrin'],
  ])('prints the heading of a callout, not its mark: %j', (markdown, expected) => {
    expect(flattenContainers(markdown)).toBe(expected);
  });

  it('stays fast on a line somebody filled with quote marks', () => {
    const started = Date.now();
    flattenContainers(`${'> '.repeat(50_000)}x [!info] A`);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('replaces a block inside a table cell', () => {
    expect(flattenContainers('| A | :::page Mein Ziel ::: | :::toggle Titel Text ::: |')).toBe(
      '| A | *Seite:* Mein Ziel | **Titel Text** |',
    );
  });

  it('leaves fenced code, colons in prose and a lone close alone', () => {
    const markdown = '```md\n:::toggle Beispiel\n:::\n```\n\nSo::: geht es\n\n:::\n';
    expect(flattenContainers(markdown)).toBe(markdown);
    const inList = '- Punkt\n\n  ````\n  ```\n  :::toc\n  ````\n';
    expect(flattenContainers(inList)).toBe(inList);
  });

  it('stays fast on a row somebody filled with blanks or colons', () => {
    const rows = [
      `| :::a${' '.repeat(50_000)}x |`,
      `| ${':'.repeat(50_000)} |`,
      `| ${':::a b '.repeat(10_000)} |`,
      `:::toggle a${' '.repeat(50_000)}b`,
    ];
    const started = performance.now();
    for (const row of rows) flattenContainers(row);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe('a block whose name every object knows', () => {
  it('is an unknown block, and its words are escaped like any other', () => {
    const text = flattenContainers(':::constructor *eins*\n:::');
    expect(text).toContain('\\*eins\\*');
    expect(text).not.toContain(':::');
  });
});
