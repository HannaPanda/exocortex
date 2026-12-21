/**
 * Markdown as Telegram reads it (issue #211, ADR-135).
 *
 * The model answers in Markdown, and Telegram shows Markdown's characters as
 * they are. Telegram's own Markdown modes are stricter than what a model
 * writes and refuse a whole message for one stray underscore, so the answer
 * is turned into the small HTML subset Telegram accepts (`parse_mode: HTML`):
 * bold, italic, strikethrough, inline code, code blocks, links and block
 * quotes. Headings become bold lines, list markers become characters, and
 * everything else is text, escaped.
 *
 * The output is well nested by construction: a tag is only ever written
 * together with its closing tag around a part that was rendered on its own.
 * A delimiter without a partner stays the character it is. `splitTelegramHtml`
 * cuts a long message into parts that each close what they opened and open it
 * again in the next part, so no part is refused for a cut tag.
 */

/** Escapes text for Telegram's HTML: `&`, `<` and `>`, and `"` for attributes. */
export function escapeTelegramHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** The bot's own sentence as one italic line, escaped: a remark beside an answer, not part of it. */
export function italicTelegramHtml(text: string): string {
  return `<i>${escapeTelegramHtml(text)}</i>`;
}

function escapeAttribute(text: string): string {
  return escapeTelegramHtml(text).replace(/"/g, '&quot;');
}

/** Link targets Telegram opens and a reader can trust to be what they say. */
const SAFE_LINK = /^(https?:\/\/|mailto:|tg:\/\/)[^\s<>"]+$/i;
const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/;
const WORD_CHARACTER = /[\p{L}\p{N}]/u;

function isWhitespace(character: string | undefined): boolean {
  return character === undefined || /\s/.test(character);
}

function isWordCharacter(character: string | undefined): boolean {
  return character !== undefined && WORD_CHARACTER.test(character);
}

interface InlineOptions {
  /** Inside a link's label: Telegram allows no link in a link. */
  insideLink: boolean;
  /** This deployment's address, which a path of the application is resolved against. */
  appUrl: string;
}

/**
 * A page link in an answer is a path without an origin, because the browser
 * opens it inside the application (issue #310); a messenger needs the whole
 * address (issue #443). `//host` and `/\host` name another host and stay as
 * they are, which is not a safe link and therefore text.
 */
function resolveTarget(target: string, appUrl: string): string {
  if (!/^\/(?![/\\])/.test(target) || !URL.canParse(target, appUrl)) return target;
  const resolved = new URL(target, appUrl);
  return resolved.origin === new URL(appUrl).origin ? resolved.href : target;
}

/** The index of the backtick run of exactly `length` that closes a code span, or -1. */
function closingBackticks(text: string, from: number, length: number): number {
  let index = from;
  while (index < text.length) {
    const at = text.indexOf('`', index);
    if (at === -1) return -1;
    let end = at;
    while (text[end] === '`') end += 1;
    if (end - at === length) return at;
    index = end;
  }
  return -1;
}

/** `[label](target)` starting at `start`, or null when the brackets do not make a link. */
function readLink(
  text: string,
  start: number,
): { label: string; target: string; end: number } | null {
  let depth = 0;
  let close = -1;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (character === '\\') {
      index += 1;
      continue;
    }
    if (character === '[') depth += 1;
    if (character === ']') {
      depth -= 1;
      if (depth === 0) {
        close = index;
        break;
      }
    }
  }
  if (close === -1 || text[close + 1] !== '(') return null;
  let parentheses = 0;
  for (let index = close + 1; index < text.length; index += 1) {
    const character = text[index];
    if (character === '(') parentheses += 1;
    if (character === ')') {
      parentheses -= 1;
      if (parentheses === 0) {
        const inside = text.slice(close + 2, index).trim();
        // A title after the address (`(url "title")`) is dropped.
        const target = inside.replace(/\s+["'(].*$/s, '').replace(/^<(.*)>$/s, '$1');
        return { label: text.slice(start + 1, close), target, end: index + 1 };
      }
    }
    if (character === '\n') return null;
  }
  return null;
}

/**
 * Where the emphasis opened at `start` with `marker` closes, or -1. A closing
 * marker follows no space; `_` neither opens nor closes inside a word, so a
 * `snake_case` name stays one word; a single `*` or `_` is never half of a
 * double one.
 */
function closingMarker(text: string, start: number, marker: string): number {
  const single = marker.length === 1;
  let index = start + marker.length;
  while (index < text.length) {
    const at = text.indexOf(marker, index);
    if (at === -1) return -1;
    index = at + 1;
    if (at === start + marker.length) continue;
    if (isWhitespace(text[at - 1])) continue;
    if (text[at - 1] === '\\') continue;
    if (single && (text[at + 1] === marker || text[at - 1] === marker)) {
      // Skip the whole run, so `*a **b** c*` finds the last star.
      while (text[index] === marker) index += 1;
      continue;
    }
    if (marker.startsWith('_') && isWordCharacter(text[at + marker.length])) continue;
    return at;
  }
  return -1;
}

const EMPHASIS: readonly { marker: string; tag: string }[] = [
  { marker: '**', tag: 'b' },
  { marker: '__', tag: 'b' },
  { marker: '~~', tag: 's' },
  { marker: '*', tag: 'i' },
  { marker: '_', tag: 'i' },
];

/** What one step of the inline reader wrote, and where the next one starts. */
interface Step {
  html: string;
  next: number;
}

/** `\*` and the like: the character itself, never markup. */
function readEscape(text: string, index: number): Step | null {
  if (text[index] !== '\\' || !ASCII_PUNCTUATION.test(text[index + 1] ?? '')) return null;
  return { html: escapeTelegramHtml(text[index + 1]!), next: index + 2 };
}

/** A code span, or the backtick run that did not open one, as text. */
function readCode(text: string, index: number): Step | null {
  if (text[index] !== '`') return null;
  let run = index;
  while (text[run] === '`') run += 1;
  const length = run - index;
  const close = closingBackticks(text, run, length);
  if (close === -1) return { html: escapeTelegramHtml(text.slice(index, run)), next: run };
  let code = text.slice(run, close);
  if (code.startsWith(' ') && code.endsWith(' ') && code.trim().length > 0) {
    code = code.slice(1, -1);
  }
  return { html: `<code>${escapeTelegramHtml(code)}</code>`, next: close + length };
}

/** A link or a picture's link; only a safe target outside another link is linked. */
function readLinkStep(text: string, index: number, options: InlineOptions): Step | null {
  const image = text[index] === '!' && text[index + 1] === '[';
  if (text[index] !== '[' && !image) return null;
  const link = readLink(text, image ? index + 1 : index);
  if (link === null) return null;
  const label = renderInline(link.label, { ...options, insideLink: true });
  const target = resolveTarget(link.target, options.appUrl);
  const shown = label.length > 0 ? label : escapeTelegramHtml(link.target);
  if (!options.insideLink && SAFE_LINK.test(target)) {
    return { html: `<a href="${escapeAttribute(target)}">${shown}</a>`, next: link.end };
  }
  if (options.insideLink || link.target.length === 0) return { html: shown, next: link.end };
  // An address Telegram would not open, or one that could pretend to be
  // another: shown, never linked.
  return { html: `${shown} (${escapeTelegramHtml(link.target)})`, next: link.end };
}

/** Whether `marker` at `index` may open an emphasis at all. */
function mayOpen(text: string, index: number, marker: string): boolean {
  if (!text.startsWith(marker, index)) return false;
  if (isWhitespace(text[index + marker.length])) return false;
  if (marker.length === 1 && text[index + 1] === marker) return false;
  return !(marker.startsWith('_') && isWordCharacter(text[index - 1]));
}

/** An emphasis with its partner, rendered around its own inside. */
function readEmphasis(text: string, index: number, options: InlineOptions): Step | null {
  for (const { marker, tag } of EMPHASIS) {
    if (!mayOpen(text, index, marker)) continue;
    const close = closingMarker(text, index, marker);
    if (close === -1) continue;
    const inner = renderInline(text.slice(index + marker.length, close), options);
    return { html: `<${tag}>${inner}</${tag}>`, next: close + marker.length };
  }
  return null;
}

/**
 * A run of emphasis characters without a partner stays what it is, all of it
 * at once, so a later single marker does not pair with half of it.
 */
function readMarkerRun(text: string, index: number): Step | null {
  const character = text[index];
  if (character !== '*' && character !== '_' && character !== '~') return null;
  let run = index;
  while (text[run] === character) run += 1;
  return { html: escapeTelegramHtml(text.slice(index, run)), next: run };
}

function renderInline(text: string, options: InlineOptions): string {
  let out = '';
  let index = 0;
  while (index < text.length) {
    const step = readEscape(text, index) ??
      readCode(text, index) ??
      readLinkStep(text, index, options) ??
      readEmphasis(text, index, options) ??
      readMarkerRun(text, index) ?? { html: escapeTelegramHtml(text[index]!), next: index + 1 };
    out += step.html;
    index = step.next;
  }
  return out;
}

/** One line of Markdown text, without its block marker, as Telegram HTML. */
export function inlineMarkdownToTelegramHtml(text: string, appUrl: string): string {
  return renderInline(text, { insideLink: false, appUrl });
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const BULLET = /^(\s*)[-*+]\s+(.*)$/;
const NUMBERED = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const QUOTE = /^ {0,3}>\s?(.*)$/;
const LANGUAGE = /^[A-Za-z0-9_+#.-]{1,32}$/;

/** `---`, `***`, `_ _ _`: three or more of one marker and nothing else. */
function isRule(line: string): boolean {
  if (!/^ {0,3}[-*_]/.test(line)) return false;
  const compact = line.replace(/\s/g, '');
  return compact.length >= 3 && compact.split('').every((character) => character === compact[0]);
}

/** The line under a table's header: cells of at least three dashes, optionally aligned. */
function isTableRule(line: string): boolean {
  const compact = line.replace(/\s/g, '');
  if (!compact.includes('|') || !compact.includes('-')) return false;
  const cells = compact.replace(/^\|/, '').replace(/\|$/, '').split('|');
  return cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function indentOf(spaces: string): string {
  const level = Math.min(4, Math.floor(spaces.replace(/\t/g, '  ').length / 2));
  return '  '.repeat(level);
}

function listItem(content: string, appUrl: string): string {
  const task = /^\[([ xX])\]\s+(.*)$/.exec(content);
  if (task !== null) {
    return `${task[1] === ' ' ? '☐' : '☑'} ${inlineMarkdownToTelegramHtml(task[2] ?? '', appUrl)}`;
  }
  return inlineMarkdownToTelegramHtml(content, appUrl);
}

/** A fenced code block from `index`, unclosed ones to the end. */
function readFence(lines: readonly string[], index: number): { html: string; next: number } | null {
  const fence = FENCE.exec(lines[index]!);
  if (fence === null) return null;
  const marker = fence[1]!;
  const language = fence[2] ?? '';
  const body: string[] = [];
  let next = index + 1;
  while (next < lines.length) {
    const candidate = lines[next]!.trim();
    next += 1;
    if (candidate.startsWith(marker[0]!.repeat(marker.length)) && /^(`+|~+)$/.test(candidate)) {
      break;
    }
    body.push(lines[next - 1]!);
  }
  const code = escapeTelegramHtml(body.join('\n'));
  return {
    html: LANGUAGE.test(language)
      ? `<pre><code class="language-${language}">${code}</code></pre>`
      : `<pre>${code}</pre>`,
    next,
  };
}

/** Consecutive quoted lines from `index`, as one block quote. */
function readQuote(
  lines: readonly string[],
  index: number,
  appUrl: string,
): { html: string; next: number } | null {
  if (!QUOTE.test(lines[index]!)) return null;
  const quoted: string[] = [];
  let next = index;
  while (next < lines.length) {
    const line = QUOTE.exec(lines[next]!);
    if (line === null) break;
    quoted.push(inlineMarkdownToTelegramHtml(line[1] ?? '', appUrl));
    next += 1;
  }
  return { html: `<blockquote>${quoted.join('\n')}</blockquote>`, next };
}

/** One line that is not part of a block: a heading, a rule, a list item or text. Null drops it. */
function renderLine(line: string, appUrl: string): string | null {
  const heading = HEADING.exec(line);
  if (heading !== null) return `<b>${inlineMarkdownToTelegramHtml(heading[2] ?? '', appUrl)}</b>`;
  if (isRule(line)) return '———';
  const bullet = BULLET.exec(line);
  if (bullet !== null) return `${indentOf(bullet[1] ?? '')}• ${listItem(bullet[2] ?? '', appUrl)}`;
  const numbered = NUMBERED.exec(line);
  if (numbered !== null) {
    return `${indentOf(numbered[1] ?? '')}${numbered[2]}. ${listItem(numbered[3] ?? '', appUrl)}`;
  }
  if (isTableRule(line)) return null;
  return inlineMarkdownToTelegramHtml(line.trimEnd(), appUrl);
}

/**
 * A whole answer as Telegram HTML. Never throws, and never returns markup
 * Telegram's parser would refuse: unclosed code fences run to the end, an
 * emphasis without its partner stays a character, unsafe link targets are
 * text. A path of the application is linked at `appUrl`.
 */
export function markdownToTelegramHtml(markdown: string, appUrl: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const block = readFence(lines, index) ?? readQuote(lines, index, appUrl);
    if (block !== null) {
      out.push(block.html);
      index = block.next;
      continue;
    }
    const rendered = renderLine(lines[index]!, appUrl);
    if (rendered !== null) out.push(rendered);
    index += 1;
  }
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------------------------------------------------------------------------
// Cutting a long message
// ---------------------------------------------------------------------------

interface Token {
  /** The token as it is written. */
  raw: string;
  /** `open`, `close` or `text`. */
  type: 'open' | 'close' | 'text';
  /** The tag's name, for `open` and `close`. */
  name: string;
  /** How many characters Telegram counts for it: 0 for a tag, 1 for an entity. */
  size: number;
}

const TOKEN =
  /<(\/?)([a-z]+)(?:\s[^>]*)?>|&(?:amp|lt|gt|quot);|[\uD800-\uDBFF][\uDC00-\uDFFF]|[\s\S]/g;

function tokenize(html: string): Token[] {
  const tokens: Token[] = [];
  for (const match of html.matchAll(TOKEN)) {
    const raw = match[0];
    if (match[2] !== undefined) {
      tokens.push({ raw, type: match[1] === '/' ? 'close' : 'open', name: match[2], size: 0 });
    } else {
      tokens.push({ raw, type: 'text', name: '', size: raw.startsWith('&') ? 1 : raw.length });
    }
  }
  return tokens;
}

function closing(stack: readonly Token[]): string {
  return [...stack]
    .reverse()
    .map((token) => `</${token.name}>`)
    .join('');
}

function opening(stack: readonly Token[]): string {
  return stack.map((token) => token.raw).join('');
}

/** Drops tags that enclose nothing, which Telegram would refuse as an empty entity. */
function withoutEmptyTags(html: string): string {
  let previous = '';
  let current = html;
  while (previous !== current) {
    previous = current;
    current = current.replace(/<([a-z]+)(?:\s[^>]*)?>(\s*)<\/\1>/g, '$2');
  }
  return current;
}

interface Cut {
  /** Where in the tokens the next part starts. */
  next: number;
  /** The part's text up to the cut. */
  text: string;
  /** What is open at the cut. */
  stack: Token[];
  size: number;
}

/**
 * Splits Telegram HTML into parts of at most `max` characters as Telegram
 * counts them (text after entities are read), preferring a blank line, then a
 * line break, then a space as the place to cut, never inside a tag, an entity
 * or a surrogate pair. A part closes every tag still open at its end, and the
 * next part opens them again in the same order, with the same attributes.
 */
export function splitTelegramHtml(html: string, max: number): string[] {
  const tokens = tokenize(html);
  const parts: string[] = [];
  let start = 0;
  let carried: Token[] = [];

  while (start < tokens.length) {
    start = skipSpace(tokens, start);
    if (start >= tokens.length) break;
    const window = fill(tokens, start, carried, max);
    if (window.cut === null) {
      // Everything fitted, or no place to cut in the window: a hard cut
      // here, between two tokens.
      parts.push(withoutEmptyTags(window.text + closing(window.stack)).trim());
      carried = [...window.stack];
      start = window.end;
      continue;
    }
    parts.push(withoutEmptyTags(window.cut.text + closing(window.cut.stack)).trim());
    carried = window.cut.stack;
    start = window.cut.next;
  }
  return parts.filter((part) => part.length > 0);
}

/** Leading white space of a part is not worth a character. */
function skipSpace(tokens: readonly Token[], start: number): number {
  let index = start;
  while (
    index < tokens.length &&
    tokens[index]!.type === 'text' &&
    /^\s$/.test(tokens[index]!.raw)
  ) {
    index += 1;
  }
  return index;
}

/**
 * Takes tokens from `start` until `max` characters are reached. Answers the
 * text and what is open at its end, where it ended, and the best place to cut
 * (null when everything fitted or no place was found).
 */
function fill(
  tokens: readonly Token[],
  start: number,
  carried: readonly Token[],
  max: number,
): { text: string; stack: Token[]; end: number; cut: Cut | null } {
  const stack: Token[] = [...carried];
  let text = opening(carried);
  let size = 0;
  const cuts: Record<'blank' | 'line' | 'space', Cut | null> = {
    blank: null,
    line: null,
    space: null,
  };
  for (let index = start; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    // At least one character per part, whatever `max` says, so this ends.
    if (token.type === 'text' && size + token.size > max && size > 0) {
      return { text, stack, end: index, cut: cuts.blank ?? cuts.line ?? cuts.space };
    }
    if (token.type === 'text' && /^\s$/.test(token.raw) && size > max / 5) {
      const cut: Cut = { next: index + 1, text, stack: [...stack], size };
      if (token.raw === '\n' && text.endsWith('\n')) cuts.blank = cut;
      else if (token.raw === '\n') cuts.line = cut;
      else cuts.space = cut;
    }
    text += token.raw;
    size += token.size;
    track(stack, token);
  }
  return { text, stack, end: tokens.length, cut: null };
}

/** Keeps `stack` the list of tags open after `token`. */
function track(stack: Token[], token: Token): void {
  if (token.type === 'open') stack.push(token);
  if (token.type === 'close') {
    const at = stack.map((open) => open.name).lastIndexOf(token.name);
    if (at !== -1) stack.splice(at, 1);
  }
}

/** What a part says without its markup, for a resend after Telegram refused to read it. */
export function telegramHtmlToPlainText(html: string): string {
  return html
    .replace(/<a\s+href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g, (_match, href: string, label: string) =>
      label === href ? label : `${label} (${href})`,
    )
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}
