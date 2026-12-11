import { splitNotionName } from './notion-export';

/**
 * Links, pictures and files of a Notion page, pointed at what they became
 * (issue #390, stage 3).
 *
 * Notion writes a link to another page of the export as a relative path to
 * its file (`[Alpha](Projekte%20abc/Alpha%20def.md)`), sometimes as an
 * address on notion.so carrying the page's 32-digit id, and a picture or a
 * file as a relative path beside the page. Once every page and file of an
 * import exists, this module rewrites one page's Markdown:
 *
 * - a link to an imported page becomes a reference `[[Title|label]]`, and
 *   the caller hands the API the page it means (`pageLinkTargets`), because
 *   a title alone may name several pages (ADR-007 keeps identities out of
 *   Markdown);
 * - a picture becomes a picture of its attachment, a file on a line of its
 *   own a file block (a PDF, video or audio the block of its kind), a file
 *   inside a sentence a link to the download;
 * - a link or picture whose target was not imported keeps its words and says
 *   so, in the importer's language.
 *
 * Code blocks and code spans are left exactly as they are. Pure: the caller
 * supplies the lookups.
 */

export type ImportedFileKind = 'image' | 'pdf' | 'video' | 'audio' | 'file';

export interface LinkedPage {
  documentId: string;
  title: string;
}

export interface LinkedFile {
  embedUrl: string;
  kind: ImportedFileKind;
  name: string;
}

export interface LinkTargets {
  /** A page, database or folder of the export by its path in the archive. */
  pageAt: (path: string) => LinkedPage | null;
  /** The same by the 32 hexadecimal digits Notion gives it. */
  pageByNotionId: (notionId: string) => LinkedPage | null;
  /** A file of the export by its path in the archive. */
  fileAt: (path: string) => LinkedFile | null;
}

export interface ResolvedNotionPage {
  markdown: string;
  /** Which page each `[[Title]]` written here means. */
  pageLinkTargets: { title: string; documentId: string }[];
  /** The archive paths of the files the page shows. */
  shownFiles: Set<string>;
}

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const NOTION_HOST = /^https?:\/\/(?:www\.)?notion\.so\//i;
const NOTION_ID = /([0-9a-f]{32})(?![0-9a-f])/gi;
const CONTAINER: Record<Exclude<ImportedFileKind, 'image'>, string> = {
  pdf: 'pdf',
  video: 'video',
  audio: 'audio',
  file: 'file',
};

function unwrap(target: string): string {
  return target.trim().replace(/^<|>$/g, '');
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Whether a link target points into the export rather than somewhere on the web. */
export function isExportTarget(target: string): boolean {
  const trimmed = unwrap(target);
  if (trimmed === '' || trimmed.startsWith('#')) return false;
  if (NOTION_HOST.test(trimmed)) return true;
  return !SCHEME.test(trimmed) && !trimmed.startsWith('//');
}

/** `dir/sub` + `../x/y.md` → `dir/x/y.md`, inside the archive. */
export function resolveArchivePath(pagePath: string, target: string): string {
  const withoutQuery = unwrap(target).replace(/[?#].*$/, '');
  const parts = pagePath.split('/').slice(0, -1);
  for (const part of decode(withoutQuery).split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

function lastNotionId(target: string): string | null {
  const ids = [...unwrap(target).matchAll(NOTION_ID)].map((match) => match[1] ?? '');
  const last = ids.at(-1);
  return last === undefined || last === '' ? null : last.toLowerCase();
}

function readableName(target: string): string {
  const decoded = decode(unwrap(target).replace(/[?#].*$/, ''));
  const last = decoded.split('/').pop() ?? decoded;
  const dot = last.lastIndexOf('.');
  const base = dot > 0 ? last.slice(0, dot) : last;
  return splitNotionName(base).title || last;
}

/** A wiki title or label must not close the reference early. */
function fitsWikiLink(value: string): boolean {
  return value !== '' && !/[|\n]|\]\]|\[\[/.test(value);
}

/** Whether a page's Markdown has anything a second step would rewrite. */
export function hasExportReferences(markdown: string): boolean {
  let found = false;
  rewriteOutsideCode(markdown, (line) =>
    line.replace(/!?\[([^\]]*)\]\(([^)]*)\)/g, (whole, _label: string, target: string) => {
      if (isExportTarget(target)) found = true;
      return whole;
    }),
  );
  return found;
}

/** Applies `rewrite` to every line outside fenced code, and in a line outside code spans. */
function rewriteOutsideCode(markdown: string, rewrite: (text: string) => string): string {
  const text = markdown.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  let fence: string | null = null;
  return text
    .split('\n')
    .map((line) => {
      const opener = /^\s*(`{3,}|~{3,})/.exec(line);
      if (opener !== null) {
        const mark = opener[1] ?? '';
        if (fence === null) fence = mark;
        else if (mark.startsWith(fence)) fence = null;
        return line;
      }
      if (fence !== null) return line;
      return line
        .split(/(`[^`]*`)/)
        .map((part) => (part.startsWith('`') ? part : rewrite(part)))
        .join('');
    })
    .join('\n');
}

export function resolveNotionMarkdown(
  markdown: string,
  pagePath: string,
  targets: LinkTargets,
  words: { notImported: string },
): ResolvedNotionPage {
  const pageLinkTargets = new Map<string, string>();
  const shownFiles = new Set<string>();

  const pageFor = (target: string): LinkedPage | null => {
    const trimmed = unwrap(target);
    if (!NOTION_HOST.test(trimmed)) {
      const byPath = targets.pageAt(resolveArchivePath(pagePath, trimmed));
      if (byPath !== null) return byPath;
    }
    const id = lastNotionId(trimmed);
    return id === null ? null : targets.pageByNotionId(id);
  };
  const fileFor = (target: string): { path: string; file: LinkedFile } | null => {
    const trimmed = unwrap(target);
    if (NOTION_HOST.test(trimmed)) return null;
    const path = resolveArchivePath(pagePath, trimmed);
    const file = targets.fileAt(path);
    return file === null ? null : { path, file };
  };
  const missing = (label: string): string => `${label} (${words.notImported})`;
  const pageReference = (label: string, page: LinkedPage): string => {
    if (!fitsWikiLink(page.title)) return label;
    pageLinkTargets.set(page.title, page.documentId);
    return label === page.title || !fitsWikiLink(label)
      ? `[[${page.title}]]`
      : `[[${page.title}|${label}]]`;
  };

  const image = (alt: string, target: string): string => {
    const found = fileFor(target);
    const label = alt.trim() === '' ? readableName(target) : alt.trim();
    if (found === null) return `*${missing(label)}*`;
    shownFiles.add(found.path);
    if (found.file.kind === 'image') return `![${alt.trim()}](${found.file.embedUrl})`;
    return `[${label}](${found.file.embedUrl})`;
  };
  const link = (label: string, target: string): string => {
    const found = fileFor(target);
    if (found !== null) {
      shownFiles.add(found.path);
      return `[${label}](${found.file.embedUrl})`;
    }
    const page = pageFor(target);
    return page === null ? missing(label) : pageReference(label, page);
  };

  const rewritten = rewriteOutsideCode(markdown, (part) => {
    // A file alone on its line is a block of its kind, where Notion showed it.
    const alone = /^(\s*)!?\[([^\]]*)\]\(([^)]*)\)\s*$/.exec(part);
    if (alone !== null && (alone[1] ?? '') === '' && isExportTarget(alone[3] ?? '')) {
      const target = alone[3] ?? '';
      const found = fileFor(target);
      if (found !== null && found.file.kind !== 'image') {
        shownFiles.add(found.path);
        const name = (alone[2] ?? '').trim() || found.file.name;
        return `\n:::${CONTAINER[found.file.kind]} ${found.file.embedUrl} ${name}\n:::\n`;
      }
    }
    return part
      .replace(/!\[([^\]]*)\]\(([^)]*)\)/g, (whole, alt: string, target: string) =>
        isExportTarget(target) ? image(alt, target) : whole,
      )
      .replace(/(?<!!)\[([^\]]+)\]\(([^)]*)\)/g, (whole, label: string, target: string) =>
        isExportTarget(target) ? link(label, target) : whole,
      );
  });

  return {
    markdown: rewritten,
    pageLinkTargets: [...pageLinkTargets].map(([title, documentId]) => ({ title, documentId })),
    shownFiles,
  };
}

/** The block a file the page never mentions is shown as, at the page's end. */
export function fileBlock(file: LinkedFile): string {
  if (file.kind === 'image') return `![${file.name}](${file.embedUrl})`;
  return `:::${CONTAINER[file.kind]} ${file.embedUrl} ${file.name}\n:::`;
}

/** The kind of block a file is shown in, from the type the API read from its bytes. */
export function fileKindOf(mimeType: string): ImportedFileKind {
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType === 'application/pdf') return 'pdf';
  if (mimeType.startsWith('video/')) return 'video';
  if (mimeType.startsWith('audio/')) return 'audio';
  return 'file';
}
