import { describe, expect, it } from 'vitest';

import { type GuardedFetch, RefusedAddressError } from './guarded-fetch';
import { cleanTitle, decodeHtml, extractHtmlTitle, readLinkTitle } from './link-title';

function html(body: string, headers: Record<string, string> = {}, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', ...headers },
  });
}

/** A fetch that answers from a table and records what it was asked. */
function fakeFetch(answers: Record<string, () => Response | Promise<Response>>): {
  fetch: GuardedFetch;
  asked: string[];
} {
  const asked: string[] = [];
  return {
    asked,
    fetch: (input) => {
      const url = input.toString();
      asked.push(url);
      const answer = answers[url];
      if (answer === undefined) return Promise.reject(new Error(`unexpected ${url}`));
      return Promise.resolve(answer());
    },
  };
}

describe('extractHtmlTitle', () => {
  it('reads the title of the head', () => {
    expect(extractHtmlTitle('<html><head><title> Hallo &amp; Welt </title></head></html>')).toBe(
      'Hallo & Welt',
    );
  });

  it('falls back to og:title, then twitter:title', () => {
    expect(
      extractHtmlTitle('<head><meta property="og:title" content="Aus &quot;OG&quot;"></head>'),
    ).toBe('Aus "OG"');
    expect(extractHtmlTitle("<head><meta name='twitter:title' content='Vogel'></head>")).toBe(
      'Vogel',
    );
  });

  it('never takes a title from the body, such as an inline picture', () => {
    expect(extractHtmlTitle('<head></head><body><svg><title>Pfeil</title></svg></body>')).toBe(
      null,
    );
  });

  it('answers null for an empty title', () => {
    expect(extractHtmlTitle('<title>   </title>')).toBe(null);
  });
});

describe('cleanTitle', () => {
  it('folds lines, drops control and direction characters and decodes entities', () => {
    expect(cleanTitle('Eins\n\tzwei\u202e drei &#x263A; &#228;')).toBe('Eins zwei drei ☺ ä');
  });

  it('cuts a very long title with an ellipsis', () => {
    const title = cleanTitle('a'.repeat(400));
    expect(title?.length).toBe(300);
    expect(title?.endsWith('…')).toBe(true);
  });
});

describe('decodeHtml', () => {
  it('honours the charset of the header, then of a meta tag', () => {
    const latin1 = Buffer.from('<title>Grüße</title>', 'latin1');
    expect(decodeHtml(latin1, 'text/html; charset=iso-8859-1')).toContain('Grüße');
    const withMeta = Buffer.concat([Buffer.from('<meta charset="windows-1252">'), latin1]);
    expect(decodeHtml(withMeta, 'text/html')).toContain('Grüße');
  });
});

describe('readLinkTitle', () => {
  it('follows a redirect and reads the title', async () => {
    const { fetch, asked } = fakeFetch({
      'http://example.org/': () =>
        new Response(null, { status: 301, headers: { location: 'https://www.example.org/' } }),
      'https://www.example.org/': () => html('<head><title>Beispiel</title></head>'),
    });
    await expect(readLinkTitle('http://example.org', { fetch })).resolves.toEqual({
      url: 'http://example.org/',
      title: 'Beispiel',
      outcome: 'found',
    });
    expect(asked).toEqual(['http://example.org/', 'https://www.example.org/']);
  });

  it('refuses what is not http(s) without asking anybody', async () => {
    const { fetch, asked } = fakeFetch({});
    await expect(readLinkTitle('javascript:alert(1)', { fetch })).resolves.toMatchObject({
      outcome: 'refused',
      title: null,
    });
    await expect(readLinkTitle('kein link', { fetch })).resolves.toMatchObject({
      outcome: 'refused',
    });
    expect(asked).toEqual([]);
  });

  it('says refused when the guard refuses a hop, and names no address', async () => {
    const fetch: GuardedFetch = () =>
      Promise.reject(new RefusedAddressError('private_address', '10.0.0.1'));
    const result = await readLinkTitle('https://intern.example/', { fetch });
    expect(result).toEqual({ url: 'https://intern.example/', title: null, outcome: 'refused' });
  });

  it('says failed for an error status, a broken connection and too many redirects', async () => {
    const status = fakeFetch({ 'https://a.example/': () => html('nope', {}, 404) });
    await expect(readLinkTitle('https://a.example/', status)).resolves.toMatchObject({
      outcome: 'failed',
    });
    const broken: GuardedFetch = () => Promise.reject(new Error('ECONNRESET'));
    await expect(readLinkTitle('https://a.example/', { fetch: broken })).resolves.toMatchObject({
      outcome: 'failed',
    });
    const loop = fakeFetch({
      'https://a.example/': () => new Response(null, { status: 302, headers: { location: '/' } }),
    });
    await expect(
      readLinkTitle('https://a.example/', { ...loop, maxRedirects: 2 }),
    ).resolves.toMatchObject({ outcome: 'failed' });
    expect(loop.asked).toHaveLength(3);
  });

  it('says no_title for something that is not a web page', async () => {
    const { fetch } = fakeFetch({
      'https://a.example/x.pdf': () =>
        new Response('%PDF', { headers: { 'content-type': 'application/pdf' } }),
    });
    await expect(readLinkTitle('https://a.example/x.pdf', { fetch })).resolves.toMatchObject({
      outcome: 'no_title',
    });
  });

  it('stops reading at the end of the head', async () => {
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(
          new TextEncoder().encode(
            pulled === 1 ? '<head><title>Kurz</title></head><body>' : 'x'.repeat(1024),
          ),
        );
      },
    });
    const { fetch } = fakeFetch({
      'https://a.example/': () =>
        new Response(stream, { headers: { 'content-type': 'text/html' } }),
    });
    await expect(readLinkTitle('https://a.example/', { fetch })).resolves.toMatchObject({
      title: 'Kurz',
    });
    expect(pulled).toBeLessThan(3);
  });
});
