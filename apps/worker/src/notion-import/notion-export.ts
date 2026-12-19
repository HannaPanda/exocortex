import { type NotionImportEntryKind, type NotionImportErrorCode } from '@exocortex/contracts';

/**
 * How a Notion "Markdown & CSV" export is laid out, and what each file is
 * (issue #390, ADR-115).
 *
 * Notion writes every page as `Title <32 hex>.md`; a page with sub-pages,
 * files or databases gets a directory beside it. A database is
 * `Title <32 hex>.csv` (the current view), often with `Title <32 hex>_all.csv`
 * (every row), and its rows are pages in a directory beside it. That
 * directory is named `Title <32 hex>` in older exports and only `Title` in
 * newer ones (issue #423); `childDirectories` says which belongs to whom. A
 * large export is a ZIP of ZIPs. Some exports wrap everything in one
 * `Export-<uuid>` directory, which is unwrapped. The parts of a split export
 * and the archives inside it are merged into one file list before this
 * module sees it (`export-parts.ts`).
 *
 * This module only reads names and sizes: it decides the tree the preview
 * shows and the import follows, without opening a file.
 */

export interface ExportFile {
  /** `/`-separated path inside the archive. */
  name: string;
  /** Uncompressed bytes. */
  size: number;
  /**
   * An inner archive that could not be opened, and why. Only such a file
   * becomes an `ARCHIVE` entry; any other `.zip` is a file like the rest.
   */
  archive?: NotionImportErrorCode;
}

export interface ExportNode {
  kind: NotionImportEntryKind;
  /** The file for a page, database, file or archive; the directory for a folder. */
  path: string;
  title: string;
  notionId: string | null;
  /** Uncompressed bytes of this node's own file(s). */
  byteSize: number;
  children: ExportNode[];
  /** An unopened archive: why it stayed closed. */
  note?: NotionImportErrorCode;
}

const NOTION_ID = /^(.*?)\s*([0-9a-f]{32})$/i;
const IGNORED = /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$)/;

/** `"Projekt Alpha 0123…ef"` becomes `{ title: "Projekt Alpha", notionId: "0123…ef" }`. */
export function splitNotionName(base: string): { title: string; notionId: string | null } {
  const match = NOTION_ID.exec(base);
  if (match === null) return { title: base.trim(), notionId: null };
  const title = (match[1] ?? '').trim();
  return { title: title === '' ? base.trim() : title, notionId: (match[2] ?? '').toLowerCase() };
}

interface Directory {
  files: Map<string, number>;
  /** The unopened archives among `files`, with the reason. */
  archives: Map<string, NotionImportErrorCode>;
  directories: Map<string, Directory>;
}

function emptyDirectory(): Directory {
  return { files: new Map(), archives: new Map(), directories: new Map() };
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}

function stripExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? name : name.slice(0, dot);
}

function join(prefix: string, name: string): string {
  return prefix === '' ? name : `${prefix}/${name}`;
}

const KIND_ORDER: Record<NotionImportEntryKind, number> = {
  PAGE: 0,
  FOLDER: 0,
  DATABASE: 0,
  ARCHIVE: 1,
  FILE: 2,
};

const collator = new Intl.Collator('de', { numeric: true, sensitivity: 'base' });

function compareNodes(left: ExportNode, right: ExportNode): number {
  return (
    KIND_ORDER[left.kind] - KIND_ORDER[right.kind] ||
    collator.compare(left.title, right.title) ||
    collator.compare(left.path, right.path)
  );
}

/** Builds the tree of an export from its file list. Directories need no entries of their own. */
export function buildExportTree(files: readonly ExportFile[]): ExportNode[] {
  const root = emptyDirectory();
  for (const file of files) {
    if (file.name.endsWith('/') || IGNORED.test(file.name)) continue;
    const parts = file.name.split('/').filter((part) => part !== '');
    const filename = parts.pop();
    if (filename === undefined) continue;
    let directory = root;
    for (const part of parts) {
      let next = directory.directories.get(part);
      if (next === undefined) {
        next = emptyDirectory();
        directory.directories.set(part, next);
      }
      directory = next;
    }
    directory.files.set(filename, file.size);
    if (file.archive !== undefined) directory.archives.set(filename, file.archive);
  }

  // Unwrap the `Export-<uuid>` directory (or any lone wrapper around everything).
  let prefix = '';
  let top = root;
  while (top.files.size === 0 && top.directories.size === 1) {
    const [name, only] = [...top.directories.entries()][0] ?? [];
    if (name === undefined || only === undefined) break;
    prefix = join(prefix, name);
    top = only;
  }
  return nodesOf(top, prefix);
}

/**
 * Which directory holds the sub-pages or rows of each page and database in
 * `directory`, keyed by the base name of its file (`Title <id>` for both
 * `Title <id>.md` and `Title <id>.csv`).
 *
 * A directory of exactly that name is its own. Newer exports name the
 * directory by the title alone (issue #423): such a directory belongs to the
 * one page or database of that title, and only while it is the only one. Two
 * claimants (two pages, or a page and a database, of the same title) leave
 * it a folder of its own: which one Notion meant is not guessed. It is
 * decided before any node is built, so the order of the files cannot change
 * the answer.
 */
function childDirectories(directory: Directory): Map<string, string> {
  const claimants = new Map<string, Set<string>>();
  const byTitle = new Map<string, string[]>();
  for (const filename of directory.files.keys()) {
    const extension = extensionOf(filename);
    if (extension !== 'md' && extension !== 'csv') continue;
    let base = stripExtension(filename);
    // `X_all.csv` is the same database as `X.csv`: one claimant, not two.
    if (extension === 'csv' && base.endsWith('_all')) base = base.slice(0, -4);
    const kinds = claimants.get(base) ?? new Set<string>();
    if (kinds.has(extension)) continue;
    kinds.add(extension);
    claimants.set(base, kinds);
    const { title } = splitNotionName(base);
    byTitle.set(title, [...(byTitle.get(title) ?? []), base]);
  }

  const owned = new Map<string, string>();
  for (const [base, kinds] of claimants) {
    // A page and a database of one base name would both take it: neither does.
    if (kinds.size === 1 && directory.directories.has(base)) owned.set(base, base);
  }
  for (const [title, bases] of byTitle) {
    const [base] = bases;
    if (bases.length !== 1 || base === undefined || owned.has(base)) continue;
    if (directory.directories.has(title)) owned.set(base, title);
  }
  return owned;
}

function nodesOf(directory: Directory, prefix: string): ExportNode[] {
  const nodes: ExportNode[] = [];
  const claimed = new Set<string>();
  const owned = childDirectories(directory);

  for (const [filename, size] of directory.files) {
    const extension = extensionOf(filename);
    const base = stripExtension(filename);
    const path = join(prefix, filename);

    if (extension === 'md') {
      const { title, notionId } = splitNotionName(base);
      const children = childrenOf(directory, prefix, owned.get(base), claimed);
      nodes.push({ kind: 'PAGE', path, title, notionId, byteSize: size, children });
      continue;
    }
    if (extension === 'csv') {
      // `X_all.csv` is the same database as `X.csv`, with every row; it is
      // counted with it and not listed twice. Alone, it is the database.
      if (base.endsWith('_all') && directory.files.has(`${base.slice(0, -4)}.csv`)) continue;
      const databaseBase = base.endsWith('_all') ? base.slice(0, -4) : base;
      const allSize = directory.files.get(`${databaseBase}_all.csv`) ?? 0;
      const { title, notionId } = splitNotionName(databaseBase);
      const children = childrenOf(directory, prefix, owned.get(databaseBase), claimed);
      nodes.push({
        kind: 'DATABASE',
        path,
        title,
        notionId,
        byteSize: size + (base.endsWith('_all') ? 0 : allSize),
        children,
      });
      continue;
    }
    const note = directory.archives.get(filename);
    nodes.push({
      kind: note === undefined ? 'FILE' : 'ARCHIVE',
      path,
      title: filename,
      notionId: null,
      byteSize: size,
      children: [],
      ...(note === undefined ? {} : { note }),
    });
  }

  for (const [name, child] of directory.directories) {
    if (claimed.has(name)) continue;
    const { title, notionId } = splitNotionName(name);
    nodes.push({
      kind: 'FOLDER',
      path: join(prefix, name),
      title,
      notionId,
      byteSize: 0,
      children: nodesOf(child, join(prefix, name)),
    });
  }

  return nodes.sort(compareNodes);
}

function childrenOf(
  directory: Directory,
  prefix: string,
  name: string | undefined,
  claimed: Set<string>,
): ExportNode[] {
  const own = name === undefined ? undefined : directory.directories.get(name);
  if (name === undefined || own === undefined) return [];
  claimed.add(name);
  return nodesOf(own, join(prefix, name));
}

export interface SubtreeTotals {
  bytes: number;
  pages: number;
  databases: number;
  files: number;
}

/** Sizes and counts of a node and everything under it. */
export function subtreeTotals(node: ExportNode): SubtreeTotals {
  const totals: SubtreeTotals = {
    bytes: node.byteSize,
    pages: node.kind === 'PAGE' ? 1 : 0,
    databases: node.kind === 'DATABASE' ? 1 : 0,
    files: node.kind === 'FILE' || node.kind === 'ARCHIVE' ? 1 : 0,
  };
  for (const child of node.children) {
    const below = subtreeTotals(child);
    totals.bytes += below.bytes;
    totals.pages += below.pages;
    totals.databases += below.databases;
    totals.files += below.files;
  }
  return totals;
}

/**
 * The title a page's Markdown gives itself: Notion opens every page with
 * `# Title`, which is fuller than the file name (Notion shortens long names).
 */
export function leadingHeading(markdown: string): string | null {
  for (const line of markdown.split('\n', 20)) {
    if (line.trim() === '') continue;
    const match = /^#\s+(.+?)\s*#*\s*$/.exec(line);
    return match?.[1]?.trim() ?? null;
  }
  return null;
}

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/**
 * Notion's Markdown, made fit for the Markdown import.
 *
 * What changes is only what would arrive broken: a link to another file of
 * the export is relative to the archive and would point nowhere here, so it
 * keeps its words and loses its target; an embedded picture of the export
 * becomes its name in italics. Pointing both at what they became is stage 3
 * of issue #390. Code blocks are left exactly as they are.
 */
export function normalizeNotionMarkdown(markdown: string): string {
  const text = markdown.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  let fence: string | null = null;
  return lines
    .map((line) => {
      const opener = /^\s*(`{3,}|~{3,})/.exec(line);
      if (opener !== null) {
        const mark = opener[1] ?? '';
        if (fence === null) fence = mark;
        else if (mark.startsWith(fence)) fence = null;
        return line;
      }
      if (fence !== null) return line;
      return rewriteLocalLinks(line);
    })
    .join('\n');
}

function isLocalTarget(target: string): boolean {
  const trimmed = target.trim().replace(/^<|>$/g, '');
  if (trimmed === '' || trimmed.startsWith('#')) return false;
  return !SCHEME.test(trimmed) && !trimmed.startsWith('//');
}

function readableName(target: string): string {
  const trimmed = target.trim().replace(/^<|>$/g, '');
  let decoded = trimmed;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    // A stray `%` is left as it is.
  }
  const last = decoded.split('/').pop() ?? decoded;
  return splitNotionName(stripExtension(last)).title || last;
}

function rewriteLocalLinks(line: string): string {
  // Inline code spans are left alone: split them out first.
  return line
    .split(/(`[^`]*`)/)
    .map((part) =>
      part.startsWith('`')
        ? part
        : part
            .replace(/!\[([^\]]*)\]\(([^)]*)\)/g, (whole, alt: string, target: string) =>
              isLocalTarget(target)
                ? `*${alt.trim() === '' ? readableName(target) : alt.trim()}*`
                : whole,
            )
            .replace(/(?<!!)\[([^\]]+)\]\(([^)]*)\)/g, (whole, label: string, target: string) =>
              isLocalTarget(target) ? label : whole,
            ),
    )
    .join('');
}
