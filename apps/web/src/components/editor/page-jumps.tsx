'use client';

import { type Editor } from '@tiptap/react';
import { ArrowDownIcon, ArrowDownToLineIcon, ArrowUpIcon, ArrowUpToLineIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { prefersReducedMotion } from '@exocortex/ui';

import { useEditorFocused } from '@/components/editor/use-editor-focused';
import { FloatingJumpButton } from '@/components/floating-jump-button';
import { useLatest, usePaletteContribution } from '@/components/palette/contributions';
import { keywordsOf, type PaletteCommand } from '@/components/palette/palette-command';

import {
  isLongPage,
  jumpsFitBeside,
  type PageJumpOffer,
  pageJumpOffer,
} from './page-jumps-geometry';
import { PINNED_LANE } from './page-outline/outline-geometry';

interface JumpLayout extends PageJumpOffer {
  /** Whether the page is long enough to be jumped through at all. */
  long: boolean;
  /** Whether the buttons stand beside the text rather than on it. */
  fits: boolean;
  /** The scrollbar's width: the buttons stand left of it. */
  scrollbarWidth: number;
}

const NO_LAYOUT: JumpLayout = {
  long: false,
  start: false,
  end: false,
  fits: false,
  scrollbarWidth: 0,
};

function sameLayout(a: JumpLayout, b: JumpLayout): boolean {
  return (
    a.long === b.long &&
    a.start === b.start &&
    a.end === b.end &&
    a.fits === b.fits &&
    a.scrollbarWidth === b.scrollbarWidth
  );
}

/**
 * "Zum Seitenende" and "Zum Seitenanfang" on a long page (issue #292).
 *
 * Two round buttons at the bottom right of the document area, drawn like the
 * chat's (issue #242), and only once the page is clearly longer than the
 * screen and only towards an end more than a screen away
 * (`page-jumps-geometry.ts`). They stand clear of the outline (globals.css):
 * above the phone's outline button, left of a pinned list. Where they would
 * stand on the text, they step aside while somebody writes.
 *
 * The jump to the end puts the caret behind the last character and writes
 * nothing: no paragraph is added, the line after the last block (#257) stays
 * drawn only. On a touch screen it only scrolls, because a caret there would
 * open the keyboard over the end the reader wanted to see; a tap below the
 * last block (#281) writes on from there.
 *
 * Pure navigation in the browser: it moves the scroll position and the
 * caret, changes nothing on the page and has no server state, so there is no
 * REST route and no MCP tool behind it. An agent reaches a page's end through
 * the page map of `exo_page_read` (ADR-056), which is the agent's way of
 * getting there.
 */
export const PageJumps = React.memo(function PageJumps({ editor }: { editor: Editor }) {
  const t = useTranslations('editor.pageJumps');
  const elements = usePageElements(editor);
  const layout = useJumpLayout(editor, elements);
  const editing = useEditorFocused(editor) && editor.isEditable;

  const jump = React.useCallback(
    (to: 'start' | 'end') => {
      if (elements === null || editor.isDestroyed) return;
      const { scroller } = elements;
      // A caret only where there is a keyboard to type with and the page can
      // be written; otherwise the scroll container takes the focus, so the
      // keyboard's next Page Down scrolls on from where the jump landed.
      if (editor.isEditable && !coarsePointer()) {
        editor.commands.focus(to, { scrollIntoView: false });
      } else {
        scroller.focus({ preventScroll: true });
      }
      const reduced = prefersReducedMotion();
      scroller.scrollTo({
        top: to === 'start' ? 0 : scroller.scrollHeight,
        behavior: reduced ? 'auto' : 'smooth',
      });
    },
    [editor, elements],
  );

  usePageJumpCommands(layout.long, jump);

  if (elements === null) return null;
  if (!layout.start && !layout.end) return null;
  if (editing && !layout.fits) return null;

  return createPortal(
    <div
      role="group"
      aria-label={t('label')}
      data-testid="page-jumps"
      style={
        { '--page-jumps-edge': `${String(layout.scrollbarWidth + 8)}px` } as React.CSSProperties
      }
      className="exocortex-page-jumps pointer-events-none absolute flex flex-col gap-1.5"
    >
      {layout.start ? (
        <FloatingJumpButton
          label={t('toStart')}
          testId="page-jump-start"
          onClick={() => jump('start')}
          // A finger needs the 44 pixels the phone's outline button has.
          className="pointer-coarse:size-11"
        >
          <ArrowUpIcon />
        </FloatingJumpButton>
      ) : null}
      {layout.end ? (
        <FloatingJumpButton
          label={t('toEnd')}
          testId="page-jump-end"
          onClick={() => jump('end')}
          className="pointer-coarse:size-11"
        >
          <ArrowDownIcon />
        </FloatingJumpButton>
      ) : null}
    </div>,
    elements.host,
  );
});

function coarsePointer(): boolean {
  return window.matchMedia('(pointer: coarse)').matches;
}

interface PageElements {
  scroller: HTMLElement;
  host: HTMLElement;
  page: HTMLElement;
}

/** The page's scroll container, the document area around it and the page box. */
function usePageElements(editor: Editor): PageElements | null {
  const [elements, setElements] = React.useState<PageElements | null>(null);
  React.useEffect(() => {
    const resolve = (): boolean => {
      const dom = editor.isDestroyed ? null : editor.view.dom;
      const scroller = dom?.closest<HTMLElement>('.exocortex-page-scroll') ?? null;
      const host = dom?.closest<HTMLElement>('[data-outline-host]') ?? null;
      const page = dom?.closest<HTMLElement>('.exocortex-page') ?? null;
      if (scroller === null || host === null || page === null) return false;
      setElements({ scroller, host, page });
      return true;
    };
    if (resolve()) return;
    const frame = window.requestAnimationFrame(() => void resolve());
    return () => window.cancelAnimationFrame(frame);
  }, [editor]);
  return elements;
}

/**
 * Measured on every scroll frame and whenever the page or the area changes
 * size; kept in state only when an answer changes, so scrolling re-renders
 * nothing between the moments a button comes or goes.
 */
function useJumpLayout(editor: Editor, elements: PageElements | null): JumpLayout {
  const [layout, setLayout] = React.useState(NO_LAYOUT);

  React.useEffect(() => {
    if (elements === null) return;
    const { scroller, host, page } = elements;
    const measure = (): void => {
      if (editor.isDestroyed) return;
      const scroll = {
        scrollTop: scroller.scrollTop,
        clientHeight: scroller.clientHeight,
        scrollHeight: scroller.scrollHeight,
      };
      const scrollerRect = scroller.getBoundingClientRect();
      const pageRect = page.getBoundingClientRect();
      const paddingRight = Number.parseFloat(getComputedStyle(page).paddingRight) || 0;
      // A pinned outline takes its column from the right edge, as padding of
      // the scroll container or lying over the text; the buttons stand left
      // of it, so that column is not room for them.
      const lane = host.dataset.outlinePlacement === 'pinned' ? PINNED_LANE : 0;
      const free =
        scrollerRect.left + scroller.clientWidth - lane - (pageRect.right - paddingRight);
      const next: JumpLayout = {
        long: isLongPage(scroll),
        ...pageJumpOffer(scroll),
        fits: jumpsFitBeside(free),
        scrollbarWidth: scroller.offsetWidth - scroller.clientWidth,
      };
      setLayout((previous) => (sameLayout(previous, next) ? previous : next));
    };

    let frame: number | null = null;
    const schedule = (): void => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        measure();
      });
    };
    scroller.addEventListener('scroll', schedule, { passive: true });
    const resize = new ResizeObserver(schedule);
    resize.observe(scroller);
    resize.observe(editor.view.dom);
    resize.observe(page);
    // The outline changing its shape moves the buttons' place, not the page.
    const placement = new MutationObserver(schedule);
    placement.observe(host, { attributes: true, attributeFilter: ['data-outline-placement'] });
    measure();
    return () => {
      scroller.removeEventListener('scroll', schedule);
      resize.disconnect();
      placement.disconnect();
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [editor, elements]);

  return layout;
}

/**
 * "Zum Seitenende springen" and "Zum Seitenanfang springen" in the palette
 * (CLAUDE.md rule 16), on a page long enough to need them, whichever way the
 * buttons point at the moment: a reader typing the command already knows
 * where they want to be. Inside the text, Strg + Ende and Strg + Pos1 do the
 * same, and the hint says so.
 */
function usePageJumpCommands(long: boolean, jump: (to: 'start' | 'end') => void): void {
  const t = useTranslations('shell.paletteCommands.page');
  const jumpRef = useLatest(jump);
  const commands = React.useMemo<readonly PaletteCommand[]>(() => {
    if (!long) return [];
    return [
      {
        id: 'page-jump-end',
        group: 'page',
        label: t('jumpToEnd'),
        hint: t('jumpToEndHint'),
        icon: <ArrowDownToLineIcon className="size-4 text-muted-foreground" />,
        keywords: keywordsOf(t('jumpToEndKeywords')),
        run: () => jumpRef.current('end'),
      },
      {
        id: 'page-jump-start',
        group: 'page',
        label: t('jumpToStart'),
        hint: t('jumpToStartHint'),
        icon: <ArrowUpToLineIcon className="size-4 text-muted-foreground" />,
        keywords: keywordsOf(t('jumpToStartKeywords')),
        run: () => jumpRef.current('start'),
      },
    ];
  }, [long, t, jumpRef]);
  usePaletteContribution('page-jumps', commands);
}
