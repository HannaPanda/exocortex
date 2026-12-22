/**
 * The blocks Markdown has no notation for, turned into something a PDF can
 * show (issue #416).
 *
 * The serializer writes them as containers (`:::toggle Titel` … `:::`), which
 * Pandoc's GFM reader prints as lines of colons. Here each becomes ordinary
 * Markdown: a block with content of its own keeps it, a block that only points
 * somewhere becomes one line naming what it points at, and a block a printed
 * page has no use for is left out. Text from the page stays text; nothing here
 * writes LaTeX (ADR-026).
 */

/** Characters Pandoc's Markdown would read as syntax. */
const MARKDOWN_SYNTAX = /[\\`*_{}[\]<>#|~^$!]/g;

export function escapeMarkdown(text: string): string {
  return text.replace(MARKDOWN_SYNTAX, '\\$&');
}

/** What stands where a container opened; `null` for nothing. */
type OpenContainer = (params: string) => string | null;

/** One line naming what the block shows, for a reader who cannot click it. */
function reference(label: string, name: string): string {
  return name.length === 0 ? `*${label}*` : `*${label}:* ${name}`;
}

/** The first word of the parameters, and the rest. */
function addressAndName(params: string): { address: string; name: string } {
  const [, address = '', name = ''] = /^(\S*)\s*(.*)$/.exec(params) ?? [];
  return { address, name };
}

/** A file is named; its address means nothing outside this deployment. */
function file(label: string): OpenContainer {
  return (params) => reference(label, escapeMarkdown(addressAndName(params).name));
}

/** A web address a PDF can carry as a link, or its text. */
function webAddress(address: string): string {
  return /^https?:\/\/[^\s<>\\]+$/i.test(address) ? `<${address}>` : escapeMarkdown(address);
}

/**
 * Every container the editor's serializer writes, by name. A test compares this
 * list with the editor's own, so a new block needs a decision here before it
 * can ship (`docs/render.md` says what was decided).
 */
export const PDF_CONTAINERS: Readonly<Record<string, OpenContainer>> = {
  // Opened, with its title in bold. Bold inside the title would end the bold.
  toggle: (params) => (params.length === 0 ? null : `**${params.replaceAll('**', '')}**`),
  // One column after the other.
  columns: () => null,
  column: () => null,
  // `takeTableOfContents` has turned the block into Pandoc's own by now.
  toc: () => null,
  // The way to the page is navigation, and the block holds no text of its own.
  breadcrumb: () => null,
  page: (params) => reference('Seite', escapeMarkdown(params)),
  transclusion: (params) =>
    reference('Eingebunden aus', escapeMarkdown(params.replace(/\^[a-z0-9]{8,32}$/, '').trim())),
  'database-embed': (params) => reference('Datenbank', escapeMarkdown(params)),
  'saved-query': (params) => reference('Gespeicherte Suche', escapeMarkdown(params)),
  file: file('Datei'),
  pdf: file('PDF'),
  video: file('Video'),
  audio: file('Audio'),
  embed: (params) => reference('Eingebettet', webAddress(params)),
  bookmark: (params) => {
    const { address, name } = addressAndName(params);
    const link = webAddress(address);
    return reference('Lesezeichen', name.length === 0 ? link : `${escapeMarkdown(name)}, ${link}`);
  },
};

/** By name, without what every object inherits: `:::constructor` is an unknown block. */
const CONTAINERS = new Map(Object.entries(PDF_CONTAINERS));

/** Indentation and quote marks, so a block in a list or a quote stays in it. */
const CONTAINER_OPEN = /^([\s>]*):{3,}([a-z][a-z0-9-]*)(?:[ \t]+(.*))?$/;
const CONTAINER_CLOSE = /^([\s>]*):{3,}\s*$/;
const FENCE = /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)*(`{3,}|~{3,})(.*)$/;
/** The `^id` the serializer may put behind a block. */
const BLOCK_ID = /(?:^|(?<!\s)\s+)\^[A-Za-z0-9_-]+$/;
/**
 * In a table cell the whole block stands on the row's one line. Only for a row
 * whose runs of blanks are one blank each: on longer runs it takes cubic time.
 */
const CONTAINER_IN_ROW =
  /(?<!:):{3,}([a-z][a-z0-9-]*)(?:[ \t]+((?:(?!:::).)*?))?[ \t]+:{3,}(?=\s)/g;

function open(name: string, params: string): string | null {
  const text = params.trim().replace(BLOCK_ID, '').trim();
  const container = CONTAINERS.get(name);
  // Written by hand, or by a later version: its words are kept, the colons not.
  if (container === undefined) return text.length === 0 ? null : escapeMarkdown(text);
  return container(text);
}

function flattenRow(row: string): string {
  if (!row.includes(':::')) return row;
  return row
    .replace(/[ \t]{2,}/g, ' ')
    .replace(CONTAINER_IN_ROW, (_match, name: string, params: string | undefined) =>
      (open(name, params ?? '') ?? '').replaceAll('\\\\|', '\\|'),
    );
}

/** Replaces every container in the text. Fenced code is left as it is. */
export function flattenContainers(markdown: string): string {
  const lines: string[] = [];
  let fence: string | null = null;
  let depth = 0;
  for (const line of markdown.split('\n')) {
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch !== null) {
      const [, marker = '', rest = ''] = fenceMatch;
      if (fence === null) fence = marker;
      else if (marker.startsWith(fence) && rest.trim().length === 0) fence = null;
    }
    if (fence !== null || fenceMatch !== null) {
      lines.push(line);
      continue;
    }
    const opened = CONTAINER_OPEN.exec(line);
    if (opened !== null) {
      const [, prefix = '', name = '', params = ''] = opened;
      depth += 1;
      const text = open(name, params);
      // Blank lines around it: a paragraph above must not swallow the line.
      lines.push(prefix.trimEnd());
      if (text !== null) lines.push(`${prefix}${text}`, prefix.trimEnd());
      continue;
    }
    const closed = depth > 0 ? CONTAINER_CLOSE.exec(line) : null;
    if (closed !== null) {
      depth -= 1;
      lines.push((closed[1] ?? '').trimEnd());
      continue;
    }
    lines.push(/^[\s>]*\|/.test(line) ? flattenRow(line) : line);
  }
  return lines.join('\n');
}
