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

function renderInline(text: string, options: InlineOptions): string {
  let out = '';
  let index = 0;
  while (index < text.length) {
    const character = text[index]!;

    if (character === '\\' && ASCII_PUNCTUATION.test(text[index + 1] ?? '')) {
      out += escapeTelegramHtml(text[index + 1]!);
      index += 2;
      continue;
    }

    if (character === '`') {
      let run = index;
      while (text[run] === '`') run += 1;
      const length = run - index;
      const close = closingBackticks(text, run, length);
      if (close !== -1) {
        let code = text.slice(run, close);
        if (code.startsWith(' ') && code.endsWith(' ') && code.trim().length > 0) {
          code = code.slice(1, -1);
        }
        out += `<code>${escapeTelegramHtml(code)}</code>`;
        index = close + length;
        continue;
      }
      out += escapeTelegramHtml(text.slice(index, run));
      index = run;
      continue;
    }

    const image = character === '!' && text[index + 1] === '[';
    if (character === '[' || image) {
      const link = readLink(text, image ? index + 1 : index);
      if (link !== null) {
        const label = renderInline(link.label, { insideLink: true });
        const shown = label.length > 0 ? label : escapeTelegramHtml(link.target);
        if (!options.insideLink && SAFE_LINK.test(link.target)) {
          out += `<a href="${escapeAttribute(link.target)}">${shown}</a>`;
        } else if (options.insideLink || link.target.length === 0) {
          out += shown;
        } else {
          // An address Telegram would not open, or one that could pretend to
          // be another: shown, never linked.
          out += `${shown} (${escapeTelegramHtml(link.target)})`;
        }
        index = link.end;
        continue;
      }
    }

    let matched = false;
    for (const { marker, tag } of EMPHASIS) {
      if (!text.startsWith(marker, index)) continue;
      if (isWhitespace(text[index + marker.length])) continue;
      if (marker.length === 1 && text[index + 1] === marker) continue;
      if (marker.startsWith('_') && isWordCharacter(text[index - 1])) continue;
      const close = closingMarker(text, index, marker);
      if (close === -1) continue;
      const inner = renderInline(text.slice(index + marker.length, close), options);
      out += `<${tag}>${inner}</${tag}>`;
      index = close + marker.length;
      matched = true;
      break;
    }
    if (matched) continue;

    if (character === '*' || character === '_' || character === '~') {
      // A run without a partner stays what it is, all of it at once, so a
      // later single marker does not pair with half of it.
      let run = index;
      while (text[run] === character) run += 1;
      out += escapeTelegramHtml(text.slice(index, run));
      index = run;
      continue;
    }

    out += escapeTelegramHtml(character);
    index += 1;
  }
  return out;
}

/** One line of Markdown text, without its block marker, as Telegram HTML. */
export function inlineMarkdownToTelegramHtml(text: string): string {
  return renderInline(text, { insideLink: false });
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const BULLET = /^(\s*)[-*+]\s+(.*)$/;
const NUMBERED = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const QUOTE = /^ {0,3}>\s?(.*)$/;
const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const LANGUAGE = /^[A-Za-z0-9_+#.-]{1,32}$/;

function indentOf(spaces: string): string {
  const level = Math.min(4, Math.floor(spaces.replace(/\t/g, '  ').length / 2));
  return '  '.repeat(level);
}

function listItem(content: string): string {
  const task = /^\[([ xX])\]\s+(.*)$/.exec(content);
  if (task !== null) {
    return `${task[1] === ' ' ? '☐' : '☑'} ${inlineMarkdownToTelegramHtml(task[2] ?? '')}`;
  }
  return inlineMarkdownToTelegramHtml(content);
}

/**
 * A whole answer as Telegram HTML. Never throws, and never returns markup
 * Telegram's parser would refuse: unclosed code fences run to the end, an
 * emphasis without its partner stays a character, unsafe link targets are
 * text.
 */
export function markdownToTelegramHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;

    const fence = FENCE.exec(line);
    if (fence !== null) {
      const marker = fence[1]!;
      const language = fence[2] ?? '';
      const body: string[] = [];
      index += 1;
      while (index < lines.length) {
        const candidate = lines[index]!.trim();
        if (candidate.startsWith(marker[0]!.repeat(marker.length)) && /^(`+|~+)$/.test(candidate)) {
          index += 1;
          break;
        }
        body.push(lines[index]!);
        index += 1;
      }
      const code = escapeTelegramHtml(body.join('\n'));
      out.push(
        LANGUAGE.test(language)
          ? `<pre><code class="language-${language}">${code}</code></pre>`
          : `<pre>${code}</pre>`,
      );
      continue;
    }

    const quote = QUOTE.exec(line);
    if (quote !== null) {
      const quoted: string[] = [];
      while (index < lines.length) {
        const next = QUOTE.exec(lines[index]!);
        if (next === null) break;
        quoted.push(inlineMarkdownToTelegramHtml(next[1] ?? ''));
        index += 1;
      }
      out.push(`<blockquote>${quoted.join('\n')}</blockquote>`);
      continue;
    }

    index += 1;
    const heading = HEADING.exec(line);
    if (heading !== null) {
      out.push(`<b>${inlineMarkdownToTelegramHtml(heading[2] ?? '')}</b>`);
      continue;
    }
    if (RULE.test(line)) {
      out.push('———');
      continue;
    }
    const bullet = BULLET.exec(line);
    if (bullet !== null) {
      out.push(`${indentOf(bullet[1] ?? '')}• ${listItem(bullet[2] ?? '')}`);
      continue;
    }
    const numbered = NUMBERED.exec(line);
    if (numbered !== null) {
      out.push(`${indentOf(numbered[1] ?? '')}${numbered[2]}. ${listItem(numbered[3] ?? '')}`);
      continue;
    }
    if (TABLE_RULE.test(line) && line.includes('-') && line.includes('|')) continue;
    out.push(inlineMarkdownToTelegramHtml(line.trimEnd()));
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
    // Leading white space of a part is not worth a character.
    while (
      start < tokens.length &&
      tokens[start]!.type === 'text' &&
      /^\s$/.test(tokens[start]!.raw)
    ) {
      start += 1;
    }
    if (start >= tokens.length) break;

    const stack: Token[] = [...carried];
    let text = opening(carried);
    let size = 0;
    const cuts: Record<'blank' | 'line' | 'space', Cut | null> = {
      blank: null,
      line: null,
      space: null,
    };
    let index = start;
    let overflow = false;
    for (; index < tokens.length; index += 1) {
      const token = tokens[index]!;
      // At least one character per part, whatever `max` says, so this ends.
      if (token.type === 'text' && size + token.size > max && size > 0) {
        overflow = true;
        break;
      }
      if (token.type === 'text' && /^\s$/.test(token.raw) && size > max / 5) {
        const cut: Cut = { next: index + 1, text, stack: [...stack], size };
        if (token.raw === '\n' && text.endsWith('\n')) cuts.blank = cut;
        else if (token.raw === '\n') cuts.line = cut;
        else cuts.space = cut;
      }
      text += token.raw;
      size += token.size;
      if (token.type === 'open') stack.push(token);
      if (token.type === 'close') {
        const at = stack.map((open) => open.name).lastIndexOf(token.name);
        if (at !== -1) stack.splice(at, 1);
      }
    }

    if (!overflow) {
      parts.push(withoutEmptyTags(text + closing(stack)).trim());
      break;
    }
    const cut = cuts.blank ?? cuts.line ?? cuts.space;
    if (cut === null) {
      // No place to cut in the window: a hard cut here, between two tokens.
      parts.push(withoutEmptyTags(text + closing(stack)).trim());
      carried = [...stack];
      start = index;
      continue;
    }
    parts.push(withoutEmptyTags(cut.text + closing(cut.stack)).trim());
    carried = cut.stack;
    start = cut.next;
  }
  return parts.filter((part) => part.length > 0);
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
