import { type Transaction } from '@tiptap/pm/state';

/**
 * "Code aufräumen" (issue #324): the whitespace a code block carries without
 * meaning anything, removed in one step.
 *
 * Only steps that cannot change what the code means in any language:
 *
 * - Windows line ends (`\r\n`) become `\n`.
 * - Spaces and tabs at the end of a line go.
 * - Empty lines (or lines of only spaces and tabs) at the start and the end
 *   of the block go.
 *
 * Indentation is never touched. Converting tabs to spaces or the other way
 * round needs a tab width nothing in the block states, a Makefile needs its
 * tabs, and Python and YAML read the indentation as structure; removing the
 * indentation all lines share changes a here-document or a multi-line string.
 * Empty lines between lines of code stay too, because they are layout the
 * writer chose.
 *
 * Two languages keep some of their whitespace, because there it is syntax:
 *
 * - Markdown: two or more spaces at the end of a line with text are a hard
 *   line break and stay; anything else at a line's end goes.
 * - Diff: a context line that was empty in the file is a single space, and a
 *   line's `\r` is part of what the patch changes. Nothing at a line's end is
 *   touched, and only lines that are truly empty count as empty at the edges.
 */

/** How a language's whitespace is treated. */
type TidyRule = 'plain' | 'markdown' | 'diff';

function ruleFor(language: string): TidyRule {
  const name = language.trim().toLowerCase();
  if (name === 'markdown' || name === 'md' || name === 'mkd' || name === 'mkdown') {
    return 'markdown';
  }
  if (name === 'diff' || name === 'patch') return 'diff';
  return 'plain';
}

/** Matches a Markdown hard break: text, then two or more spaces, then the end. */
const MARKDOWN_HARD_BREAK = /\S {2,}$/u;

function trimLineEnd(line: string, rule: TidyRule): string {
  if (rule === 'diff') return line;
  if (rule === 'markdown' && MARKDOWN_HARD_BREAK.test(line)) return line;
  return line.replace(/[ \t]+$/u, '');
}

/** The code of a block after "Code aufräumen", for a block in `language`. */
export function tidyCode(code: string, language: string): string {
  const rule = ruleFor(language);
  const normalized = rule === 'diff' ? code : code.replace(/\r\n/gu, '\n');
  const lines = normalized.split('\n').map((line) => trimLineEnd(line, rule));
  const blank = (line: string): boolean =>
    rule === 'diff' ? line.length === 0 : /^[ \t]*$/u.test(line);
  let start = 0;
  while (start < lines.length && blank(lines[start] ?? '')) start += 1;
  let end = lines.length;
  while (end > start && blank(lines[end - 1] ?? '')) end -= 1;
  return lines.slice(start, end).join('\n');
}

/**
 * Tidies the code block at `pos` in `tr`. Returns `false`, and changes
 * nothing, when no code block stands there or its code is tidy already.
 *
 * Only the stretch that differs is replaced (the longest common start and
 * end are kept), so a caret in an untouched line stays where it was and the
 * collaborative history holds the change, not the whole block again.
 */
export function tidyCodeBlockAt(tr: Transaction, pos: number): boolean {
  const node = tr.doc.nodeAt(pos);
  if (node?.type.name !== 'codeBlock') return false;
  const before = node.textContent;
  const language: unknown = node.attrs.language;
  const after = tidyCode(before, typeof language === 'string' ? language : '');
  if (after === before) return false;

  let head = 0;
  const shorter = Math.min(before.length, after.length);
  while (head < shorter && before[head] === after[head]) head += 1;
  let tail = 0;
  while (
    tail < shorter - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) {
    tail += 1;
  }
  const from = pos + 1 + head;
  const to = pos + 1 + before.length - tail;
  const inserted = after.slice(head, after.length - tail);
  if (inserted.length === 0) tr.delete(from, to);
  else tr.replaceWith(from, to, tr.doc.type.schema.text(inserted));
  return true;
}
