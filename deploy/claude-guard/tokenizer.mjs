/**
 * Splits a shell command line into words, operators and redirections, far
 * enough for the guard: quoting, escapes, `$'…'`, here-documents, and command
 * substitutions (`$( )`, backticks, `<( )`), which are tokenized recursively
 * and hang on the word that contains them. It runs nothing and expands no
 * variable; a word keeps `$NAME` in its text and says it is dynamic.
 */

export const MAX_DEPTH = 24;

export function newWord() {
  return {
    type: 'word',
    text: '',
    raw: '',
    quoted: false,
    dynamic: false,
    subs: [],
    glob: false,
    brace: false,
    tilde: false,
  };
}

const SIMPLE_ESCAPES = {
  n: '\n',
  t: '\t',
  r: '\r',
  a: '\x07',
  b: '\b',
  e: '\x1b',
  E: '\x1b',
  f: '\f',
  v: '\v',
  '\\': '\\',
  "'": "'",
  '"': '"',
  '?': '?',
};
const HEX_DIGITS = { x: 2, u: 4, U: 8 };

function hexEscape(body, from, letter) {
  const m = new RegExp(`^[0-9a-fA-F]{1,${HEX_DIGITS[letter]}}`).exec(body.slice(from));
  if (!m) return { text: `\\${letter}`, next: from };
  return { text: String.fromCodePoint(Number.parseInt(m[0], 16)), next: from + m[0].length };
}

function decodeEscape(body, at) {
  const c = body[at];
  if (Object.hasOwn(SIMPLE_ESCAPES, c)) return { text: SIMPLE_ESCAPES[c], next: at + 1 };
  if (Object.hasOwn(HEX_DIGITS, c)) return hexEscape(body, at + 1, c);
  if (/[0-7]/.test(c)) {
    const m = /^[0-7]{1,3}/.exec(body.slice(at));
    return { text: String.fromCharCode(Number.parseInt(m[0], 8)), next: at + m[0].length };
  }
  if (c === 'c' && at + 1 < body.length)
    return { text: String.fromCharCode(body.charCodeAt(at + 1) & 0x1f), next: at + 2 };
  return { text: `\\${c}`, next: at + 1 };
}

/** The text of an ANSI-C quoted string, `$'…'`. */
export function decodeAnsiC(body) {
  let out = '';
  let i = 0;
  while (i < body.length) {
    if (body[i] !== '\\' || i + 1 >= body.length) {
      out += body[i++];
      continue;
    }
    const decoded = decodeEscape(body, i + 1);
    out += decoded.text;
    i = decoded.next;
  }
  return out;
}

function findAnsiEnd(src, from) {
  for (let i = from; i < src.length; i++) {
    if (src[i] === '\\') i++;
    else if (src[i] === "'") return i;
  }
  return src.length;
}

/** Index just past the `}` closing a `${` whose `{` is at `open`. */
function skipBraced(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\\') i++;
    else if (ch === "'") {
      const close = src.indexOf("'", i + 1);
      i = close < 0 ? src.length : close;
    } else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return i + 1;
  }
  return src.length;
}

/** Index just past the `))` closing a `$((` whose first `(` is at `open`. */
function skipArithmetic(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')' && --depth === 0) return i + 1;
  }
  return src.length;
}

/** The body of a backtick substitution whose opening backtick is just before `start`. */
function readBackticks(src, start) {
  let body = '';
  let i = start;
  while (i < src.length && src[i] !== '`') {
    if (src[i] === '\\' && ['`', '$', '\\'].includes(src[i + 1])) {
      body += src[i + 1];
      i += 2;
    } else body += src[i++];
  }
  return { body, end: Math.min(i + 1, src.length) };
}

function collectSubs(token, into) {
  if (token.type === 'word') into.push(...token.subs);
  else if (token.type === 'redir' && token.target) into.push(...token.target.subs);
}

/** The command substitutions inside text that expands like a here-document body. */
export function substitutionsIn(text, depth) {
  if (!text.includes('$(') && !text.includes('`')) return [];
  const subs = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === '\\') i += 2;
    else if (text.startsWith('$((', i)) i = skipArithmetic(text, i + 1);
    else if (text.startsWith('$(', i)) {
      const inner = tokenize(text, i + 2, ')', depth + 1);
      subs.push(inner.tokens);
      i = inner.end;
    } else if (text[i] === '`') {
      const { body, end } = readBackticks(text, i + 1);
      subs.push(tokenize(body, 0, null, depth + 1).tokens);
      i = end;
    } else i++;
  }
  return subs;
}

const HANDLERS = new Map([
  [' ', 'blank'],
  ['\t', 'blank'],
  ['\r', 'blank'],
  ['\n', 'newline'],
  ['#', 'hash'],
  ['\\', 'backslash'],
  ["'", 'single'],
  ['"', 'double'],
  ['`', 'backtick'],
  ['$', 'dollarTop'],
  ['<', 'angle'],
  ['>', 'angle'],
  ['&', 'amp'],
  ['|', 'pipe'],
  [';', 'semi'],
  ['(', 'open'],
  [')', 'close'],
]);

const REDIRECTS = ['<<<', '<<-', '<<', '<>', '<&', '>>', '>|', '>&'];
const DQ_ESCAPABLE = new Set(['$', '`', '"', '\\', '\n']);

class Tokenizer {
  constructor(src, pos, closer, depth) {
    if (depth > MAX_DEPTH) throw new Error('zu tief verschachtelt');
    this.src = src;
    this.i = pos;
    this.closer = closer;
    this.depth = depth;
    this.tokens = [];
    this.heredocs = [];
    this.word = null;
    this.pendingRedir = null;
    this.parens = 0;
    this.finished = false;
  }

  run() {
    while (this.i < this.src.length && !this.finished)
      this[HANDLERS.get(this.src[this.i]) ?? 'plain'](this.src[this.i]);
    if (!this.finished) {
      this.end();
      if (this.pendingRedir)
        this.tokens.push({
          type: 'redir',
          op: this.pendingRedir.op,
          fd: this.pendingRedir.fd,
          target: null,
          body: null,
        });
    }
    return { tokens: this.tokens, end: this.i };
  }

  start() {
    if (!this.word) this.word = newWord();
    return this.word;
  }

  end() {
    if (!this.word) return;
    const finished = this.word;
    this.word = null;
    if (!this.pendingRedir) {
      this.tokens.push(finished);
      return;
    }
    const redir = {
      type: 'redir',
      op: this.pendingRedir.op,
      fd: this.pendingRedir.fd,
      target: finished,
      body: null,
    };
    this.pendingRedir = null;
    this.tokens.push(redir);
    if (redir.op === '<<' || redir.op === '<<-')
      this.heredocs.push({
        redir,
        delimiter: finished.text,
        strip: redir.op === '<<-',
        quoted: finished.quoted,
      });
  }

  nested(from, closer) {
    return tokenize(this.src, from, closer, this.depth + 1);
  }

  addSub(tokens, rawFrom, rawTo) {
    const w = this.start();
    w.subs.push(tokens);
    w.text += '$(…)';
    w.raw += this.src.slice(rawFrom, rawTo);
    w.dynamic = true;
  }

  blank() {
    this.end();
    this.i++;
  }

  newline() {
    this.end();
    this.tokens.push({ type: 'op', op: ';', newline: true });
    this.i++;
    this.readHeredocBodies();
  }

  readHeredocBody(h) {
    let body = '';
    while (this.i < this.src.length) {
      let lineEnd = this.src.indexOf('\n', this.i);
      if (lineEnd < 0) lineEnd = this.src.length;
      let line = this.src.slice(this.i, lineEnd);
      this.i = Math.min(lineEnd + 1, this.src.length);
      if (h.strip) line = line.replace(/^\t+/, '');
      if (line === h.delimiter) break;
      body += `${line}\n`;
    }
    return body;
  }

  readHeredocBodies() {
    for (const h of this.heredocs.splice(0)) {
      h.redir.body = this.readHeredocBody(h);
      h.redir.bodyQuoted = h.quoted;
      if (!h.quoted) h.redir.bodySubs = substitutionsIn(h.redir.body, this.depth + 1);
    }
  }

  hash(ch) {
    if (this.word) return this.plain(ch);
    while (this.i < this.src.length && this.src[this.i] !== '\n') this.i++;
  }

  backslash() {
    if (this.src[this.i + 1] === '\n') {
      this.i += 2;
      return;
    }
    const w = this.start();
    if (this.i + 1 < this.src.length) {
      w.text += this.src[this.i + 1];
      w.raw += this.src.slice(this.i, this.i + 2);
      w.quoted = true;
    }
    this.i += 2;
  }

  single() {
    const w = this.start();
    const close = this.src.indexOf("'", this.i + 1);
    const stop = close < 0 ? this.src.length : close;
    w.text += this.src.slice(this.i + 1, stop);
    w.raw += this.src.slice(this.i, stop + 1);
    w.quoted = true;
    this.i = stop + 1;
  }

  double() {
    const w = this.start();
    w.quoted = true;
    w.raw += '"';
    this.i++;
    while (this.i < this.src.length && this.src[this.i] !== '"') this.doubleChar(w);
    w.raw += '"';
    this.i++;
  }

  doubleChar(w) {
    const ch = this.src[this.i];
    if (ch === '\\' && DQ_ESCAPABLE.has(this.src[this.i + 1])) {
      if (this.src[this.i + 1] !== '\n') w.text += this.src[this.i + 1];
      w.raw += this.src.slice(this.i, this.i + 2);
      this.i += 2;
    } else if (ch === '$') this.i = this.dollar(true);
    else if (ch === '`') this.backtick();
    else {
      w.text += ch;
      w.raw += ch;
      this.i++;
    }
  }

  backtick() {
    const from = this.i;
    const { body, end } = readBackticks(this.src, this.i + 1);
    this.addSub(tokenize(body, 0, null, this.depth + 1).tokens, from, end);
    this.i = end;
  }

  dollarTop() {
    if (this.src[this.i + 1] === '"') {
      this.i++;
      return;
    }
    this.i = this.dollar(false);
  }

  /** Reads a `$` expansion at the current index; returns the index after it. */
  dollar(inDouble) {
    const next = this.src[this.i + 1];
    if (next === "'" && !inDouble) return this.ansi();
    if (next === '(' && this.src[this.i + 2] === '(')
      return this.literal(skipArithmetic(this.src, this.i + 1), true);
    if (next === '(') {
      const inner = this.nested(this.i + 2, ')');
      this.addSub(inner.tokens, this.i, inner.end);
      return inner.end;
    }
    if (next === '{') return this.braced();
    const m = /^([A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])/.exec(this.src.slice(this.i + 1));
    if (m) return this.literal(this.i + 1 + m[1].length, true);
    return this.literal(this.i + 1, false);
  }

  literal(after, dynamic) {
    const w = this.start();
    w.text += this.src.slice(this.i, after);
    w.raw += this.src.slice(this.i, after);
    if (dynamic) w.dynamic = true;
    return after;
  }

  ansi() {
    const w = this.start();
    const endQuote = findAnsiEnd(this.src, this.i + 2);
    w.text += decodeAnsiC(this.src.slice(this.i + 2, endQuote));
    w.raw += this.src.slice(this.i, endQuote + 1);
    w.quoted = true;
    return endQuote + 1;
  }

  braced() {
    const after = skipBraced(this.src, this.i + 1);
    const inside = this.src.slice(this.i + 2, after - 1);
    const w = this.start();
    if (inside.includes('$(') || inside.includes('`')) {
      for (const t of tokenize(inside, 0, null, this.depth + 1).tokens) collectSubs(t, w.subs);
    }
    return this.literal(after, true);
  }

  angle(ch) {
    if (this.src[this.i + 1] === '(' && !this.word) return this.processSubstitution();
    return this.redirect(ch);
  }

  processSubstitution() {
    const from = this.i;
    const inner = this.nested(this.i + 2, ')');
    const w = this.start();
    w.subs.push(inner.tokens);
    w.text += '/dev/fd/63';
    w.raw += this.src.slice(from, inner.end);
    w.dynamic = true;
    this.i = inner.end;
  }

  takeFd() {
    const w = this.word;
    if (w && !w.quoted && /^[0-9]+$/.test(w.raw)) {
      this.word = null;
      return w.text;
    }
    if (w && /^\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(w.raw)) {
      this.word = null;
      return w.raw;
    }
    this.end();
    return null;
  }

  redirect(ch) {
    const fd = this.takeFd();
    const op = REDIRECTS.find((r) => this.src.startsWith(r, this.i)) ?? ch;
    this.i += op.length;
    this.pendingRedir = { op, fd };
  }

  operator(op) {
    this.end();
    this.tokens.push({ type: 'op', op });
    this.i += op.length;
  }

  amp() {
    if (this.src[this.i + 1] !== '>')
      return this.operator(this.src[this.i + 1] === '&' ? '&&' : '&');
    this.end();
    const op = this.src[this.i + 2] === '>' ? '&>>' : '&>';
    this.i += op.length;
    this.pendingRedir = { op, fd: null };
  }

  pipe() {
    const next = this.src[this.i + 1];
    this.operator(next === '|' ? '||' : next === '&' ? '|&' : '|');
  }

  semi() {
    this.operator([';;&', ';;', ';&'].find((op) => this.src.startsWith(op, this.i)) ?? ';');
  }

  open() {
    const w = this.word;
    if (w && w.text.endsWith('=')) return this.arrayAssignment(w);
    this.operator('(');
    this.parens++;
  }

  /** `a=(x y)`: kept as one literal word. */
  arrayAssignment(w) {
    let depth = 0;
    let j = this.i;
    for (; j < this.src.length; j++) {
      if (this.src[j] === '(') depth++;
      else if (this.src[j] === ')' && --depth === 0) break;
    }
    w.text += this.src.slice(this.i, j + 1);
    w.raw += this.src.slice(this.i, j + 1);
    this.i = j + 1;
  }

  close() {
    if (this.closer === ')' && this.parens === 0) {
      this.end();
      this.i++;
      this.finished = true;
      return;
    }
    this.operator(')');
    this.parens = Math.max(0, this.parens - 1);
  }

  plain(ch) {
    const w = this.start();
    if (ch === '*' || ch === '?' || ch === '[') w.glob = true;
    if (ch === '{') w.brace = true;
    if (ch === '~' && w.raw === '') w.tilde = true;
    w.text += ch;
    w.raw += ch;
    this.i++;
  }
}

/** Tokens of `src` from `pos`; with `closer` = `)`, up to the unmatched `)` of a `$(`. */
export function tokenize(src, pos = 0, closer = null, depth = 0) {
  return new Tokenizer(src, pos, closer, depth).run();
}
