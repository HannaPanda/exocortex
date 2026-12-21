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
 *
 * It also holds every location in front of an upstream with `keepalive` to a
 * `Connection` header: without one nginx asks the application to close a
 * connection it means to use again, and a request on it can fail with a 400.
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

/**
 * Syntax this reader does not model, and so refuses rather than misreads
 * (fail closed): a variable in braces, whose `{` it would take for a block.
 */
class UnreadableConfiguration extends Error {}

/**
 * The only file a configuration may include: Certbot's TLS options, which hold
 * no `location` and no `proxy_set_header`. Anything else could hold either,
 * out of this reader's sight.
 */
const KNOWN_INCLUDES = new Set(['/etc/letsencrypt/options-ssl-nginx.conf']);

/** Where the word starting at `index` ends; refuses a variable in braces. */
function wordEnd(source: string, index: number, line: number): number {
  let end = index;
  while (end < source.length && !/[\s{};]/u.test(source[end] ?? '')) {
    if (source[end] === '$' && source[end + 1] === '{') {
      throw new UnreadableConfiguration(
        `line ${String(line)}: a variable in braces, which this check does not read`,
      );
    }
    end += 1;
  }
  return end;
}

/**
 * Splits a configuration into words, `{`, `}` and `;`, dropping comments. A
 * `#` opens a comment only where a word could start (at the start of a line,
 * after white space or after `{`, `}` or `;`), as in nginx; inside a word it
 * is part of the word.
 */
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
      const end = wordEnd(source, index, line);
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
  /** What `proxy_pass` names. */
  target: string;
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
    const pass = directive.block.find((inner) => inner.name === 'proxy_pass');
    if (directive.name === 'location' && pass !== undefined) {
      found.push({
        where,
        target: pass.args[0] ?? '',
        headers: ownHeaders(directive.block) ?? here,
      });
    }
    found.push(...proxiedLocations(directive.block, here, where));
  }
  return found;
}

/**
 * What this reader cannot vouch for: an `include` it cannot follow, and a
 * `proxy_pass` anywhere but directly in a `location` (in an `if` or a
 * `limit_except`, say), where the inheritance above would not describe it.
 */
function unreadable(directives: readonly Directive[], parent: string): string[] {
  const found: string[] = [];
  for (const directive of directives) {
    const at = `line ${String(directive.line)}`;
    if (directive.name === 'include' && !KNOWN_INCLUDES.has(directive.args.join(' '))) {
      found.push(`${at}: includes ${directive.args.join(' ')}, which this check does not read`);
    }
    if (directive.name === 'proxy_pass' && parent !== 'location') {
      found.push(`${at}: proxy_pass outside a location of its own (in ${parent})`);
    }
    if (directive.block !== null) found.push(...unreadable(directive.block, directive.name));
  }
  return found;
}

/** The `proxy_pass` addresses of the upstreams that keep connections open. */
function keptUpstreams(directives: readonly Directive[]): Set<string> {
  return new Set(
    directives
      .filter(
        (directive) =>
          directive.name === 'upstream' &&
          directive.block?.some((inner) => inner.name === 'keepalive') === true,
      )
      .map((directive) => `http://${directive.args[0] ?? ''}`),
  );
}

/** What is wrong with each proxied location of a configuration. */
function problems(source: string): string[] {
  let directives: Directive[];
  try {
    directives = parse(source);
  } catch (error) {
    if (error instanceof UnreadableConfiguration) return [error.message];
    throw error;
  }
  const found = unreadable(directives, 'the top level');
  const everywhere = (list: readonly Directive[]): Directive[] =>
    list.flatMap((directive) => [directive, ...everywhere(directive.block ?? [])]);
  if (
    everywhere(directives).some((directive) =>
      directive.args.some((arg) => arg.includes('$proxy_add_x_forwarded_for')),
    )
  ) {
    found.push('$proxy_add_x_forwarded_for appends to the address the caller sent');
  }
  const kept = keptUpstreams(directives);
  for (const location of proxiedLocations(directives, new Map(), 'server')) {
    const connection = location.headers.get('connection');
    if (kept.has(location.target) && connection !== '' && connection !== '$connection_upgrade') {
      found.push(
        `${location.where}: keeps connections to ${location.target} but sends Connection: ${connection ?? 'close'}`,
      );
    }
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
      expect(problems(source)).toEqual([]);
      expect(proxiedLocations(parse(source), new Map(), 'server').length).toBeGreaterThan(3);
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

  it('names a location that asks a kept connection to close', () => {
    const headers = `proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;`;
    const source = `upstream api { server 127.0.0.1:1; keepalive 32; }
    server {
      location /api/ { proxy_pass http://api; ${headers} }
      location /docs { proxy_pass http://api; ${headers} proxy_set_header Connection ""; }
      location /realtime { proxy_pass http://api; ${headers}
        proxy_set_header Connection $connection_upgrade; }
      location /other { proxy_pass http://127.0.0.1:2; ${headers} }
    }`;
    expect(problems(source)).toEqual([
      'server location /api/ (line 3): keeps connections to http://api but sends Connection: close',
    ]);
  });

  it('reads a # inside a word as part of the word, not as a comment', () => {
    const source = `server {
      location /api/ { proxy_pass http://api; proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr#x; }
    }`;
    expect(problems(source)).toEqual([
      'server location /api/ (line 2): sets x-forwarded-for to $remote_addr#x, not $remote_addr',
    ]);
  });

  it('refuses a variable in braces rather than misread it', () => {
    const source = `server {
      location /api/ { proxy_pass http://api; proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For \${remote_addr}; }
    }`;
    expect(problems(source)).toEqual([
      'line 4: a variable in braces, which this check does not read',
    ]);
  });

  it('refuses an include it cannot follow, and accepts the Certbot options', () => {
    const headers = `proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;`;
    expect(
      problems(`server {
      include /etc/letsencrypt/options-ssl-nginx.conf;
      location /api/ { proxy_pass http://api; ${headers} }
    }`),
    ).toEqual([]);
    expect(
      problems(`server {
      location /api/ { proxy_pass http://api; include snippets/proxy.conf; ${headers} }
    }`),
    ).toEqual(['line 2: includes snippets/proxy.conf, which this check does not read']);
  });

  it('refuses a proxy_pass that is not directly in a location', () => {
    const headers = `proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;`;
    expect(
      problems(`server {
      location /api/ { ${headers} if ($request_method = POST) { proxy_pass http://api; } }
    }`),
    ).toEqual(['line 4: proxy_pass outside a location of its own (in if)']);
    expect(
      problems(`server {
      location /api/ { ${headers} limit_except GET { proxy_pass http://api; } }
    }`),
    ).toEqual(['line 4: proxy_pass outside a location of its own (in limit_except)']);
  });
});
