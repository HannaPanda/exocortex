/**
 * An answer as it is read out (issue #436, ADR-143): Markdown turned into
 * sentences. Code is left out, a link keeps its words and loses its address,
 * a table row is its cells, and a heading or a list item ends in a full stop,
 * because that is the pause the layout gave it on screen.
 */

const QUOTE_MARKS = /^(?:\s{0,3}>\s?)+/u;
const FENCE = /^(?:`{3,}|~{3,})/u;

/**
 * The marker a code block opens with, wherever the block stands: in a quote,
 * indented under a list item, or as the item itself. A line of backticks with
 * more of them later on is inline code.
 */
function fenceOf(line: string): string | null {
  const text = line.trimStart().replace(/^(?:[-*+]|\d{1,9}[.)])\s+/u, '');
  const marker = FENCE.exec(text)?.[0];
  if (marker === undefined) return null;
  return marker.startsWith('`') && text.slice(marker.length).includes('`') ? null : marker;
}
const TABLE_RULE = /^[\s:|-]+$/u;
const ENDS_A_SENTENCE = /[.!?:;…]["'“”»)]*$/u;

/** Every quantifier that can fail late is bounded: a model's answer may be any text. */
function inline(text: string): string {
  return text
    .replace(/!\[([^\]\n]{0,500})\]\([^)\n]{0,2000}\)/gu, '$1')
    .replace(/\[([^\]\n]{0,500})\]\([^)\n]{0,2000}\)/gu, '$1')
    .replace(/\[\[([^\]|\n]{1,300})\|([^\]\n]{1,300})\]\]/gu, '$2')
    .replace(/\[\[([^\]\n]{1,300})\]\]/gu, '$1')
    .replace(/\[\^[^\]\n]{0,100}\]/gu, '')
    .replace(/<?https?:\/\/(?:www\.)?([^\s/<>)]+)[^\s<>)]*>?/gu, '$1')
    .replace(/<\/?[a-z][^<>\n]{0,500}>/giu, ' ')
    .replace(/`+/gu, '')
    .replace(/\*\*|__|~~/gu, '')
    .replace(/(^|[\s(„“"'])[*_](?=\S)/gu, '$1')
    .replace(/(\S)[*_](?=$|[\s).,;:!?“”"'])/gu, '$1')
    .replace(/\\([\\*_`[\]()#+\-.!|>])/gu, '$1')
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

function sentence(text: string): string {
  return text.length === 0 || ENDS_A_SENTENCE.test(text) ? text : `${text}.`;
}

export function speakableText(markdown: string): string {
  const out: string[] = [];
  let paragraph: string[] = [];
  /** The marker that opened the code block being skipped; its like closes it. */
  let code: string | null = null;
  const flush = (): void => {
    const text = inline(paragraph.join(' '));
    if (text.length > 0) out.push(text);
    paragraph = [];
  };
  for (const raw of markdown.split(/\r?\n/u)) {
    const unquoted = raw.replace(QUOTE_MARKS, '');
    if (code !== null) {
      const closing = unquoted.trim();
      if (closing.startsWith(code) && closing.replaceAll(code.charAt(0), '') === '') code = null;
      continue;
    }
    const fence = fenceOf(unquoted);
    if (fence !== null) {
      flush();
      code = fence;
      continue;
    }
    const line = unquoted.replace(/^\s*\[![A-Za-z]+\]\s*/u, '');
    if (line.trim().length === 0 || /^[-*_]{3,}$/u.test(line.replace(/\s/gu, ''))) {
      flush();
      continue;
    }
    const heading = /^\s{0,3}#{1,6}\s+(.*)$/u.exec(line);
    const item = /^\s*(?:[-*+]|(\d{1,9})[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/u.exec(line);
    if (heading !== null) {
      flush();
      out.push(sentence(inline(heading[1] ?? '')));
    } else if (item !== null) {
      flush();
      const number = item[1] === undefined ? '' : `${item[1]}. `;
      const text = inline(item[2] ?? '');
      if (text.length > 0) out.push(sentence(`${number}${text}`));
    } else if (/^\s*\|.*\|\s*$/u.test(line)) {
      flush();
      if (TABLE_RULE.test(line)) continue;
      const cells = line
        .trim()
        .slice(1, -1)
        .split('|')
        .map(inline)
        .filter((cell) => cell.length > 0);
      if (cells.length > 0) out.push(sentence(cells.join(', ')));
    } else {
      paragraph.push(line);
    }
  }
  flush();
  return out.filter((part) => /[\p{L}\p{N}]/u.test(part)).join('\n');
}

/** The end of the longest piece of `text` that fits `max` and stops where a reader would. */
function breakAt(text: string, max: number): number {
  const window = text.slice(0, max);
  let best = -1;
  for (const match of window.matchAll(/[.!?…]["'“”»)]*(?=\s)|\n/gu)) {
    best = match.index + match[0].length;
  }
  if (best > 0) return best;
  const space = window.lastIndexOf(' ');
  if (space > 0) return space;
  // Never between the halves of a surrogate pair.
  const last = window.charCodeAt(max - 1);
  return last >= 0xd800 && last <= 0xdbff ? max - 1 : max;
}

/**
 * Cuts a text into the pieces one call each reads out, at the ends of
 * sentences. The first is shorter, so listening starts soon.
 */
export function splitSpeech(text: string, first: number, rest: number): string[] {
  const parts: string[] = [];
  let left = text.trim();
  while (left.length > 0) {
    const max = parts.length === 0 ? first : rest;
    const end = left.length <= max ? left.length : breakAt(left, max);
    const part = left.slice(0, end).trim();
    if (part.length > 0) parts.push(part);
    left = left.slice(end).trim();
  }
  return parts;
}
