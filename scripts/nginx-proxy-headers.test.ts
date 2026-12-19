import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Every proxied location says who the caller is, and only nginx says it
 * (issue #421).
 *
 * The API trusts the forwarded address of a request that comes from loopback
 * (`trustProxy: 'loopback'`), and its per-address limits count that address.
 * So every location that proxies to it has to set `X-Forwarded-For` (and
 * `X-Real-IP`) to `$remote_addr`; one that sets neither passes on whatever the
 * caller sent. The trap is nginx's inheritance: a location gets the
 * `proxy_set_header` lines of the level above only when it sets none of its
 * own, so a server-level line does not reach a location that sets `Host`.
 *
 * This reads the deployment's configuration and the security lab's gateway
 * the way nginx does and names every location that would pass the caller's
 * header on. It holds the production file itself, so the lab, which routes
 * the same paths with a structure of its own, is not what this rests on.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const CONFIGURATIONS = ['deploy/nginx/exocortex.app.conf', 'security-lab/gateway/nginx.conf'];

/** The headers a proxied request must carry, and the value two of them must have. */
const REQUIRED: Readonly<Record<string, string | null>> = {
  host: null,
  'x-real-ip': '$remote_addr',
  'x-forwarded-for': '$remote_addr',
};

interface Directive {
  name: string;
  args: string[];
  block: Directive[] | null;
  line: number;
}

/** Splits a configuration into words, `{`, `}` and `;`, dropping comments. */
function tokenize(source: string): { text: string; line: number }[] {
  const tokens: { text: string; line: number }[] = [];
  let line = 1;
  let index = 0;
  while (index < source.length) {
    const char = source[index] ?? '';
    if (char === '\n') {
      line += 1;
      index += 1;
    } else if (/\s/u.test(char)) {
      index += 1;
    } else if (char === '#') {
      while (index < source.length && source[index] !== '\n') index += 1;
    } else if (char === '{' || char === '}' || char === ';') {
      tokens.push({ text: char, line });
      index += 1;
    } else if (char === '"' || char === "'") {
      let end = index + 1;
      while (end < source.length && source[end] !== char) end += source[end] === '\\' ? 2 : 1;
      tokens.push({ text: source.slice(index + 1, end), line });
      index = end + 1;
    } else {
      let end = index;
      while (end < source.length && !/[\s{};#]/u.test(source[end] ?? '')) end += 1;
      tokens.push({ text: source.slice(index, end), line });
      index = end;
    }
  }
  return tokens;
}

function parse(source: string): Directive[] {
  const tokens = tokenize(source);
  let position = 0;
  function block(): Directive[] {
    const directives: Directive[] = [];
    while (position < tokens.length) {
      const first = tokens[position];
      if (first === undefined || first.text === '}') {
        position += 1;
        return directives;
      }
      const words: string[] = [];
      while (position < tokens.length) {
        const token = tokens[position];
        if (token === undefined || token.text === ';' || token.text === '{') break;
        words.push(token.text);
        position += 1;
      }
      const terminator = tokens[position];
      position += 1;
      const [name = '', ...args] = words;
      directives.push({
        name,
        args,
        line: first.line,
        block: terminator?.text === '{' ? block() : null,
      });
    }
    return directives;
  }
  return block();
}

/** The `proxy_set_header` lines a level sets itself, by lower-case header name. */
function ownHeaders(directives: readonly Directive[]): Map<string, string> | null {
  const headers = new Map<string, string>();
  for (const directive of directives) {
    if (directive.name !== 'proxy_set_header') continue;
    headers.set((directive.args[0] ?? '').toLowerCase(), directive.args.slice(1).join(' '));
  }
  return headers.size === 0 ? null : headers;
}

interface ProxiedLocation {
  where: string;
  headers: Map<string, string>;
}

/** Every location that proxies, with the headers nginx actually sends for it. */
function proxiedLocations(
  directives: readonly Directive[],
  inherited: Map<string, string>,
  context: string,
): ProxiedLocation[] {
  const here = ownHeaders(directives) ?? inherited;
  const found: ProxiedLocation[] = [];
  for (const directive of directives) {
    if (directive.block === null) continue;
    const where =
      directive.name === 'location'
        ? `${context} location ${directive.args.join(' ')} (line ${String(directive.line)})`
        : context;
    if (
      directive.name === 'location' &&
      directive.block.some((inner) => inner.name === 'proxy_pass')
    ) {
      found.push({ where, headers: ownHeaders(directive.block) ?? here });
    }
    found.push(...proxiedLocations(directive.block, here, where));
  }
  return found;
}

/** What is wrong with each proxied location of a configuration. */
function problems(source: string): string[] {
  const found: string[] = [];
  const directives = parse(source);
  const everywhere = (list: readonly Directive[]): Directive[] =>
    list.flatMap((directive) => [directive, ...everywhere(directive.block ?? [])]);
  if (
    everywhere(directives).some((directive) =>
      directive.args.some((arg) => arg.includes('$proxy_add_x_forwarded_for')),
    )
  ) {
    found.push('$proxy_add_x_forwarded_for appends to the address the caller sent');
  }
  for (const location of proxiedLocations(directives, new Map(), 'server')) {
    for (const [header, value] of Object.entries(REQUIRED)) {
      const sent = location.headers.get(header);
      if (sent === undefined) {
        found.push(`${location.where}: does not set ${header}`);
      } else if (value !== null && sent !== value) {
        found.push(`${location.where}: sets ${header} to ${sent}, not ${value}`);
      }
    }
  }
  return found;
}

describe('the forwarded address in every proxied location', () => {
  for (const file of CONFIGURATIONS) {
    it(`is set by nginx itself in ${file}`, () => {
      const source = readFileSync(join(root, file), 'utf8');
      expect(proxiedLocations(parse(source), new Map(), 'server').length).toBeGreaterThan(3);
      expect(problems(source)).toEqual([]);
    });
  }
});

describe('the reading of nginx inheritance this rests on', () => {
  it('lets a location without headers of its own inherit the server level', () => {
    const source = `server {
      proxy_set_header Host $host;
      proxy_set_header X-Real-IP $remote_addr;
      proxy_set_header X-Forwarded-For $remote_addr;
      location /health/ { proxy_pass http://api; }
    }`;
    expect(problems(source)).toEqual([]);
  });

  it('names a location whose own header lines shut the server level out', () => {
    const source = `server {
      proxy_set_header Host $host;
      proxy_set_header X-Real-IP $remote_addr;
      proxy_set_header X-Forwarded-For $remote_addr;
      location /health/ { proxy_pass http://api; proxy_set_header Host $host; }
    }`;
    expect(problems(source)).toEqual([
      'server location /health/ (line 5): does not set x-real-ip',
      'server location /health/ (line 5): does not set x-forwarded-for',
    ]);
  });

  it('names an appended address and a location that sets nothing at all', () => {
    const source = `server {
      location /api/ { proxy_pass http://api; proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; }
      location /docs { proxy_pass http://api; }
      location / { return 404; }
    }`;
    expect(problems(source)).toEqual([
      '$proxy_add_x_forwarded_for appends to the address the caller sent',
      'server location /api/ (line 2): sets x-forwarded-for to $proxy_add_x_forwarded_for, not $remote_addr',
      'server location /docs (line 5): does not set host',
      'server location /docs (line 5): does not set x-real-ip',
      'server location /docs (line 5): does not set x-forwarded-for',
    ]);
  });
});
