import { type PDFDocumentProxy } from 'pdfjs-dist';

import { type ProjectSourceArea } from '@exocortex/contracts';

/**
 * Where some words stand on a page of a PDF, for lighting them up (issue #389).
 *
 * The viewer draws pages as pictures and has no text layer, so the words are
 * found in the page's text content instead: each run of text pdf.js reports
 * carries its position and width, and a match inside a run is placed by its
 * share of the run's characters. That is exact for a monospaced run and close
 * enough for any other; the mark is a highlight to look at, not a selection.
 *
 * A phrase is looked for whole first, then by its first word, because a line
 * break splits a phrase across two runs. Nothing found is an empty list: the
 * viewer then shows the page without a mark, which is the hit's page all the
 * same.
 */

/** Enough to light up a page; a word on every line is not a place any more. */
const MAX_AREAS = 40;

interface TextRun {
  str: string;
  transform: readonly unknown[];
  width: number;
  height: number;
}

function isTextRun(item: unknown): item is TextRun {
  return (
    typeof item === 'object' &&
    item !== null &&
    'str' in item &&
    typeof item.str === 'string' &&
    'transform' in item &&
    Array.isArray(item.transform)
  );
}

function fold(text: string): string {
  return text.toLocaleLowerCase();
}

/** Every start of `needle` in `haystack`, both already folded. */
function startsOf(haystack: string, needle: string): number[] {
  const starts: number[] = [];
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) return starts;
    starts.push(at);
    from = at + needle.length;
  }
}

type Viewport = ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['getViewport']>;

/** The box of `length` characters from `start` in `run`, in points from the page's top left. */
function areaOf(
  run: TextRun,
  start: number,
  length: number,
  viewport: Viewport,
  pageNumber: number,
): ProjectSourceArea | null {
  const [, , c = 0, d = 0, e, f] = run.transform.map(Number);
  if (e === undefined || f === undefined || Number.isNaN(e) || Number.isNaN(f)) return null;
  const height = run.height > 0 ? run.height : Math.hypot(c, d);
  const characters = run.str.length;
  const x1 = e + (run.width * start) / characters;
  const x2 = e + (run.width * (start + length)) / characters;
  // The run's origin is its baseline; descenders hang a little below it.
  const [left1 = 0, top1 = 0] = viewport.convertToViewportPoint(x1, f + height).map(Number);
  const [left2 = 0, top2 = 0] = viewport.convertToViewportPoint(x2, f - height * 0.2).map(Number);
  return {
    page: pageNumber,
    left: Math.min(left1, left2),
    top: Math.min(top1, top2),
    width: Math.abs(left2 - left1),
    height: Math.abs(top2 - top1),
  };
}

/** Every place `needle` (folded) stands in `runs`, up to `MAX_AREAS`. */
function areasOf(
  runs: readonly TextRun[],
  needle: string,
  viewport: Viewport,
  pageNumber: number,
): ProjectSourceArea[] {
  const areas: ProjectSourceArea[] = [];
  for (const run of runs) {
    // Folding can change a string's length (rarely); such a run is skipped
    // rather than marked in the wrong place.
    const text = fold(run.str);
    if (text.length !== run.str.length) continue;
    for (const start of startsOf(text, needle)) {
      const area = areaOf(run, start, needle.length, viewport, pageNumber);
      if (area !== null) areas.push(area);
      if (areas.length >= MAX_AREAS) return areas;
    }
  }
  return areas;
}

export async function findWordAreas(
  document: PDFDocumentProxy,
  pageNumber: number,
  words: string,
): Promise<ProjectSourceArea[]> {
  try {
    const page = await document.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const runs: TextRun[] = [];
    for (const item of content.items as readonly unknown[]) {
      if (isTextRun(item)) runs.push(item);
    }
    const phrase = fold(words.trim());
    const first = phrase.split(' ')[0] ?? '';
    for (const needle of phrase === first ? [phrase] : [phrase, first]) {
      if (needle.length === 0) continue;
      const areas = areasOf(runs, needle, viewport, pageNumber);
      if (areas.length > 0) return areas;
    }
    return [];
  } catch {
    // A page whose text cannot be read is still the right page to show.
    return [];
  }
}
