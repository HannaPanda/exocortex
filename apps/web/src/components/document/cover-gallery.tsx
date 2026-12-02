'use client';

import { useTranslations } from 'next-intl';

import { DOCUMENT_COVER_PRESETS, type DocumentCoverPreset } from '@exocortex/contracts';
import { cn, DropdownMenuItem } from '@exocortex/ui';

/**
 * The cover gallery (issue #335): quiet colours and gradients a page can wear
 * instead of a picture.
 *
 * Every value is a design token: the five plain covers fade from an option
 * colour into the matching content background, so they sit a little below the
 * page the way a marked text run does, and the three gradients cross two
 * option colours at reduced strength. A stored page names only the preset, so
 * a change to the tokens changes every cover that uses one, and nothing here
 * is a colour of its own.
 */
export const COVER_PRESET_CLASS: Record<DocumentCoverPreset, string> = {
  gray: 'bg-linear-to-b from-option-gray/55 to-content-bg-gray',
  brown: 'bg-linear-to-b from-option-brown/55 to-content-bg-brown',
  green: 'bg-linear-to-b from-option-green/50 to-content-bg-green',
  blue: 'bg-linear-to-b from-option-blue/50 to-content-bg-blue',
  purple: 'bg-linear-to-b from-option-purple/50 to-content-bg-purple',
  sunrise: 'bg-linear-to-r from-option-orange/55 via-option-pink/40 to-option-purple/45',
  lagoon: 'bg-linear-to-r from-option-blue/50 via-option-green/35 to-content-bg-green',
  dusk: 'bg-linear-to-br from-option-purple/50 via-option-blue/40 to-content-bg-blue',
};

/** Whether a page wears a cover at all: a picture or one from the gallery. */
export function hasPageCover(page: {
  coverAttachmentId: string | null;
  coverPreset: DocumentCoverPreset | null;
}): boolean {
  return page.coverAttachmentId !== null || page.coverPreset !== null;
}

/** A gallery cover drawn into whatever box it is given. */
export function CoverPresetSurface({
  preset,
  className,
}: {
  preset: DocumentCoverPreset;
  className?: string;
}) {
  return (
    <div
      aria-hidden
      data-testid="page-cover-preset"
      data-preset={preset}
      className={cn('bg-surface', className)}
    >
      <div className={cn('size-full', COVER_PRESET_CLASS[preset])} />
    </div>
  );
}

/**
 * The gallery as menu items, one per preset with a swatch and its name, for
 * the submenu of the cover menu. A menu rather than a grid of tiles, because
 * the menu already brings the arrow keys, typeahead and the focus return.
 */
export function CoverGalleryItems({
  current,
  onChoose,
}: {
  current: DocumentCoverPreset | null;
  onChoose: (preset: DocumentCoverPreset) => void;
}) {
  const t = useTranslations('document.cover');
  return (
    <>
      {DOCUMENT_COVER_PRESETS.map((preset) => (
        <DropdownMenuItem
          key={preset}
          data-testid={`cover-preset-${preset}`}
          onClick={() => onChoose(preset)}
        >
          <CoverPresetSurface
            preset={preset}
            className="h-4 w-8 shrink-0 overflow-hidden rounded-sm border border-border"
          />
          <span className="flex-1">{t(`presets.${preset}`)}</span>
          {preset === current ? (
            <span className="text-xs text-muted-foreground">{t('presetCurrent')}</span>
          ) : null}
        </DropdownMenuItem>
      ))}
    </>
  );
}
