import { describe, expect, it } from 'vitest';

import {
  escapeTelegramHtml,
  italicTelegramHtml,
  markdownToTelegramHtml as convert,
  splitTelegramHtml,
  telegramHtmlToPlainText,
} from './telegram-html';

/**
 * Whether `html` is something Telegram's parser takes: only its tags, each
 * closed in the order it was opened, and no `<` or `&` that is not markup.
 */
function wellFormed(html: string): boolean {
  const allowed = new Set(['b', 'i', 's', 'u', 'code', 'pre', 'a', 'blockquote']);
  const stack: string[] = [];
  const pattern = /<(\/?)([a-z]+)(?:\s[^>]*)?>|&(?:amp|lt|gt|quot);|[<>&]/g;
  for (const match of html.matchAll(pattern)) {
    if (match[2] === undefined) {
      if (match[0].length === 1) return false;
      continue;
    }
    if (!allowed.has(match[2])) return false;
    if (match[1] === '/') {
      if (stack.pop() !== match[2]) return false;
    } else {
      stack.push(match[2]);
    }
  }
  return stack.length === 0;
}

const APP_URL = 'https://exo.example';
const markdownToTelegramHtml = (markdown: string): string => convert(markdown, APP_URL);

describe('markdownToTelegramHtml', () => {
  it('turns the usual emphasis into Telegram tags', () => {
    expect(markdownToTelegramHtml('**fett** und *kursiv* und _auch_ und ~~weg~~')).toBe(
      '<b>fett</b> und <i>kursiv</i> und <i>auch</i> und <s>weg</s>',
    );
  });

  it('nests emphasis inside emphasis', () => {
    expect(markdownToTelegramHtml('**fett mit *kursiv* darin**')).toBe(
      '<b>fett mit <i>kursiv</i> darin</b>',
    );
    expect(markdownToTelegramHtml('*kursiv mit **fett** darin*')).toBe(
      '<i>kursiv mit <b>fett</b> darin</i>',
    );
  });

  it('escapes the three characters HTML reads', () => {
    expect(markdownToTelegramHtml('a < b && c > d')).toBe('a &lt; b &amp;&amp; c &gt; d');
    expect(markdownToTelegramHtml('<script>alert(1)</script>')).toBe(
      '&lt;script&gt;alert(1)&lt;/script&gt;',
    );
    expect(markdownToTelegramHtml('**<b>**')).toBe('<b>&lt;b&gt;</b>');
  });

  it('keeps inline code literal and escaped', () => {
    expect(markdownToTelegramHtml('Nimm `a **b** <c>` dafür')).toBe(
      'Nimm <code>a **b** &lt;c&gt;</code> dafür',
    );
    expect(markdownToTelegramHtml('``code mit ` darin``')).toBe('<code>code mit ` darin</code>');
  });

  it('writes code blocks with their language', () => {
    expect(markdownToTelegramHtml('```ts\nconst a = 1 < 2;\n```')).toBe(
      '<pre><code class="language-ts">const a = 1 &lt; 2;</code></pre>',
    );
    expect(markdownToTelegramHtml('```\nplain & simple\n```')).toBe(
      '<pre>plain &amp; simple</pre>',
    );
  });

  it('runs an unclosed code fence to the end instead of breaking', () => {
    const html = markdownToTelegramHtml('Vorher\n```bash\necho **nicht fett**');
    expect(html).toBe('Vorher\n<pre><code class="language-bash">echo **nicht fett**</code></pre>');
    expect(wellFormed(html)).toBe(true);
  });

  it('makes headings bold lines and list markers characters', () => {
    expect(
      markdownToTelegramHtml('## Plan\n\n- eins\n  - zwei\n* drei\n1. erstens\n2) zweitens'),
    ).toBe('<b>Plan</b>\n\n• eins\n  • zwei\n• drei\n1. erstens\n2. zweitens');
    expect(markdownToTelegramHtml('- [ ] offen\n- [x] erledigt')).toBe('• ☐ offen\n• ☑ erledigt');
  });

  it('links only what Telegram opens and what is safe to open', () => {
    expect(markdownToTelegramHtml('[Seite](https://example.org/a?b=1&c=2)')).toBe(
      '<a href="https://example.org/a?b=1&amp;c=2">Seite</a>',
    );
    expect(markdownToTelegramHtml('[klick](javascript:alert(1))')).toBe(
      'klick (javascript:alert(1))',
    );
    expect(markdownToTelegramHtml('[a "b"](https://x.org/"onmouseover=")')).not.toContain('<a ');
    expect(markdownToTelegramHtml('[**fett** im Link](https://x.org)')).toBe(
      '<a href="https://x.org"><b>fett</b> im Link</a>',
    );
  });

  it('links a page of the application at the deployment’s address', () => {
    expect(markdownToTelegramHtml('- siehe [Plan](/arbeitsbereich/ws1/seite/doc1#b2)')).toBe(
      '• siehe <a href="https://exo.example/arbeitsbereich/ws1/seite/doc1#b2">Plan</a>',
    );
    expect(convert('[Plan](/geteilt/doc1)', 'https://exo.example/')).toBe(
      '<a href="https://exo.example/geteilt/doc1">Plan</a>',
    );
  });

  it('never takes another host for a page of the application', () => {
    for (const target of ['//evil.example/x', '/\\\\evil.example/x', 'seite/doc1']) {
      expect(markdownToTelegramHtml(`[Plan](${target})`), target).not.toContain('<a ');
    }
    expect(markdownToTelegramHtml('`[Plan](/geteilt/doc1)`')).toBe(
      '<code>[Plan](/geteilt/doc1)</code>',
    );
  });

  it('never puts a link inside a link', () => {
    const html = markdownToTelegramHtml('[außen [innen](https://b.org)](https://a.org)');
    expect(html.match(/<a /g)?.length).toBe(1);
    expect(wellFormed(html)).toBe(true);
  });

  it('leaves a delimiter without a partner as the character it is', () => {
    expect(markdownToTelegramHtml('2 * 3 = 6 und **offen')).toBe('2 * 3 = 6 und **offen');
    expect(markdownToTelegramHtml('snake_case_name bleibt')).toBe('snake_case_name bleibt');
    expect(markdownToTelegramHtml('[nur Klammer')).toBe('[nur Klammer');
    expect(markdownToTelegramHtml('`offen')).toBe('`offen');
    expect(markdownToTelegramHtml('**foo*')).toBe('**foo*');
  });

  it('reads a backslash as an escape', () => {
    expect(markdownToTelegramHtml('\\*kein kursiv\\*')).toBe('*kein kursiv*');
  });

  it('turns block quotes and rules into something Telegram shows', () => {
    expect(markdownToTelegramHtml('> zitiert *hier*\n> zweite\n\n---')).toBe(
      '<blockquote>zitiert <i>hier</i>\nzweite</blockquote>\n\n———',
    );
  });

  it('drops the rule line of a table and keeps its rows readable', () => {
    expect(markdownToTelegramHtml('| a | b |\n|---|---|\n| **1** | 2 |')).toBe(
      '| a | b |\n| <b>1</b> | 2 |',
    );
  });

  it('is well formed for messy input', () => {
    const samples = [
      '***fett und kursiv***',
      '**a _b** c_',
      '__unterstrichen__ und _kursiv_ und __offen',
      '~~**a**~~ ~~b',
      '[](https://x.org) [x]() ![bild](https://x.org/b.png)',
      '<<>>&&;; &amp; &lt;',
      '* * *\n- \n1.\n#\n# \n>',
      '`a` `` ` `` ```inline```',
      '**[link](https://x.org/**)** und *[a](https://y.org)*',
    ];
    for (const sample of samples) {
      const html = markdownToTelegramHtml(sample);
      expect(wellFormed(html), `${sample} -> ${html}`).toBe(true);
    }
  });
});

describe('splitTelegramHtml', () => {
  it('keeps a short message whole', () => {
    expect(splitTelegramHtml('<b>kurz</b>', 100)).toEqual(['<b>kurz</b>']);
  });

  it('closes what is open at a cut and opens it again', () => {
    const html = `<b>${'wort '.repeat(30).trim()}</b>`;
    const parts = splitTelegramHtml(html, 50);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.startsWith('<b>')).toBe(true);
      expect(part.endsWith('</b>')).toBe(true);
      expect(wellFormed(part)).toBe(true);
      expect(telegramHtmlToPlainText(part).length).toBeLessThanOrEqual(50);
    }
    expect(parts.map((part) => telegramHtmlToPlainText(part)).join(' ')).toBe(
      'wort '.repeat(30).trim(),
    );
  });

  it('carries a code block with its attributes into the next part', () => {
    const code = Array.from({ length: 40 }, (_, line) => `zeile ${line} < x`).join('\n');
    const html = `Vorher\n<pre><code class="language-ts">${escapeTelegramHtml(code)}</code></pre>`;
    const parts = splitTelegramHtml(html, 120);
    expect(parts.length).toBeGreaterThan(2);
    for (const part of parts.slice(1)) {
      expect(part.startsWith('<pre><code class="language-ts">')).toBe(true);
      expect(wellFormed(part)).toBe(true);
    }
  });

  it('never cuts inside an entity or a surrogate pair', () => {
    const html = `${'&amp;'.repeat(30)}${'😀'.repeat(30)}`;
    for (const part of splitTelegramHtml(html, 7)) {
      expect(wellFormed(part)).toBe(true);
      expect(part).not.toMatch(/[\uD800-\uDBFF]$/);
      expect(part).not.toMatch(/^[\uDC00-\uDFFF]/);
    }
  });

  it('prefers a blank line, then a line break, as the place to cut', () => {
    const first = 'a'.repeat(30);
    const html = `${first}\n\n${'b'.repeat(10)} ${'c'.repeat(10)}`;
    expect(splitTelegramHtml(html, 40)[0]).toBe(first);
  });

  it('counts an entity as the one character Telegram counts', () => {
    expect(splitTelegramHtml('&lt;'.repeat(10), 10)).toEqual(['&lt;'.repeat(10)]);
  });
});

describe('telegramHtmlToPlainText', () => {
  it('reads the text back out, with link targets', () => {
    expect(
      telegramHtmlToPlainText('<b>a &amp; b</b> <a href="https://x.org/?a=1&amp;b=2">hier</a>'),
    ).toBe('a & b hier (https://x.org/?a=1&b=2)');
  });
});

describe('italicTelegramHtml', () => {
  it('wraps the bot’s own line in one italic tag and escapes what is inside', () => {
    expect(italicTelegramHtml('Neu <b>& alt</b>')).toBe('<i>Neu &lt;b&gt;&amp; alt&lt;/b&gt;</i>');
    expect(wellFormed(italicTelegramHtml('a < b & c'))).toBe(true);
  });
});
