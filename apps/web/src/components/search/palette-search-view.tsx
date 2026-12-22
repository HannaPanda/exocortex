'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type CommandItem, Label, Switch } from '@exocortex/ui';

import { SearchAnswer } from './search-answer';
import {
  useRoomForPreview,
  useSearchAnswerSwitch,
  useSearchPreviewSwitch,
} from './search-preferences';
import { SearchPreview, type SearchPreviewHit } from './search-preview';

/** Long enough that running down the list with an arrow loads only where it stops. */
const PREVIEW_SETTLE_MS = 150;

/** The value once it has stood still, the one before it until then. */
function useSettled<TValue>(value: TValue): TValue {
  const [settled, setSettled] = React.useState(value);
  React.useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), PREVIEW_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [value]);
  return settled;
}

function PalettePreview({ hit }: { hit: SearchPreviewHit | null }) {
  const t = useTranslations('search.preview');
  const shown = useSettled(hit);
  if (shown === null) {
    return <p className="p-4 text-sm text-muted-foreground">{t('paletteIdle')}</p>;
  }
  return <SearchPreview hit={shown} />;
}

export interface PaletteSearchView {
  /** Above the rows: the short AI answer, when switched on and words are typed. */
  banner: React.ReactNode;
  /** Beside the rows: the page the active one stands for; undefined where there is no room. */
  aside: ((active: CommandItem | undefined) => React.ReactNode) | undefined;
  /** The two switches, for the end of the footer. */
  switches: React.ReactNode;
}

/**
 * What the search area has and `Strg + K` lacked (issue #460): the page
 * behind the marked row and the short AI answer. The same parts and the same
 * two switches, so what is switched on in one place is on in the other.
 */
export function usePaletteSearchView({
  workspaceId,
  query,
  inMenu,
  previews,
  close,
  closeThen,
}: {
  workspaceId: string | null;
  query: string;
  /** Inside a menu the rows are choices, not pages. */
  inMenu: boolean;
  /** The page behind a row, by the row's id. */
  previews: ReadonlyMap<string, SearchPreviewHit>;
  close: () => void;
  /** Closes the palette and runs this once it has handed the focus back. */
  closeThen: (run: () => void) => void;
}): PaletteSearchView {
  const t = useTranslations('search.page');
  const [previewOn, setPreviewOn] = useSearchPreviewSwitch();
  const [answerOn, setAnswerOn] = useSearchAnswerSwitch();
  const room = useRoomForPreview();
  const previewSwitch = React.useId();
  const answerSwitch = React.useId();

  if (inMenu || workspaceId === null) {
    return { banner: undefined, aside: undefined, switches: null };
  }

  // A link inside a preview or under an answer leaves the palette, as a row
  // does; a modified click opens a background tab and leaves it open.
  const closeOnLink = (event: React.MouseEvent): void => {
    if (event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.target instanceof Element && event.target.closest('a[href]') !== null) close();
  };

  return {
    banner:
      answerOn && query.trim().length > 0 ? (
        <div onClick={closeOnLink}>
          <SearchAnswer workspaceId={workspaceId} text={query} leave={closeThen} />
        </div>
      ) : undefined,
    aside:
      previewOn && room
        ? (active) => (
            <div className="flex min-h-0 flex-1 flex-col" onClick={closeOnLink}>
              <PalettePreview hit={previews.get(active?.id ?? '') ?? null} />
            </div>
          )
        : undefined,
    switches: (
      <span className="flex shrink-0 items-center gap-4">
        <Label htmlFor={answerSwitch} className="gap-2 text-xs font-normal">
          <Switch
            id={answerSwitch}
            data-testid="palette-answer-switch"
            checked={answerOn}
            onCheckedChange={setAnswerOn}
          />
          {t('answerSwitch')}
        </Label>
        {room ? (
          <Label htmlFor={previewSwitch} className="gap-2 text-xs font-normal">
            <Switch
              id={previewSwitch}
              data-testid="palette-preview-switch"
              checked={previewOn}
              onCheckedChange={setPreviewOn}
            />
            {t('previewSwitch')}
          </Label>
        ) : null}
      </span>
    ),
  };
}
