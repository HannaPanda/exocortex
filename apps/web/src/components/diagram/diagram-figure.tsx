'use client';

import { CodeIcon, TriangleAlertIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { Button, ImageLightbox } from '@exocortex/ui';

import { InteractiveFigure } from './interactive-figure';
import { type DiagramImage, type DiagramState, type Drawing } from './use-diagram';

/**
 * A diagram as it is shown on a page, in a chat and behind a share link
 * (issue #424): the picture or the interactive figure, and under it the way to
 * its source. Without either only the reason is said; the source is then shown
 * by whoever draws the code block.
 */
export function DiagramFigure({
  state,
  sourceShown,
  onToggleSource,
}: {
  state: DiagramState;
  sourceShown: boolean;
  onToggleSource: () => void;
}) {
  const t = useTranslations('editor.diagram');
  const { drawing, error } = state;
  if (drawing === null && error === null) return null;
  return (
    <figure className="m-0 flex flex-col gap-1 font-sans" data-testid="diagram">
      {drawing === null ? null : <DrawingView drawing={drawing} />}
      {error === null ? null : (
        <p
          role="status"
          className="flex items-start gap-1.5 text-xs text-muted-foreground"
          data-testid="diagram-error"
        >
          <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {error.reason === 'too_long'
              ? t('tooLong')
              : error.path !== null
                ? t('figureFailed', { path: error.path === '' ? '{ }' : error.path })
                : error.line === null
                  ? t('failed')
                  : t('failedAtLine', { line: error.line })}{' '}
            {error.reason === 'invalid' && error.message !== '' ? (
              <span lang="en">{error.message}</span>
            ) : null}
          </span>
        </p>
      )}
      {/* A text that is no diagram stays in sight, so there is nothing to put away. */}
      {drawing === null || error !== null ? null : (
        <Button
          variant="ghost"
          size="sm"
          className="self-start text-muted-foreground print:hidden"
          aria-expanded={sourceShown}
          data-testid="diagram-source-toggle"
          onClick={onToggleSource}
        >
          <CodeIcon /> {t(sourceShown ? 'hideSource' : 'showSource')}
        </Button>
      )}
    </figure>
  );
}

function DrawingView({ drawing }: { drawing: Drawing }) {
  return drawing.kind === 'image' ? (
    <DiagramPicture image={drawing} />
  ) : (
    <InteractiveFigure drawn={drawing} />
  );
}

/** A diagram's picture, which opens larger. */
function DiagramPicture({ image }: { image: DiagramImage }) {
  const t = useTranslations('editor.diagram');
  const [enlarged, setEnlarged] = React.useState(false);
  const name = image.title ?? t('untitled');
  return (
    <>
      <button
        type="button"
        aria-label={t('enlarge', { title: name })}
        className="mx-auto block max-w-full cursor-zoom-in rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        onClick={() => setEnlarged(true)}
      >
        {/* oxlint-disable-next-line nextjs/no-img-element -- a data URL drawn in this browser. */}
        <img
          src={image.src}
          width={image.width}
          height={image.height}
          alt={name}
          className="h-auto max-w-full"
        />
      </button>
      <ImageLightbox
        image={enlarged ? { src: image.src, alt: name } : null}
        onClose={() => setEnlarged(false)}
      />
    </>
  );
}
