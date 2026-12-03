'use client';

import { CheckIcon, DownloadIcon, ImagePlusIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  type AiChatAttachment,
  type AiRunPictures,
  type UploadAttachmentResponse,
} from '@exocortex/contracts';
import {
  Button,
  buttonVariants,
  ImageLightbox,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@exocortex/ui';

import { apiRequest } from '@/lib/api/client';

import {
  type AnswerInsertMode,
  answerInsertMode,
  useAnswerInsertContext,
  usePageInsertTargets,
} from './page-insert';

const INSERTED_FEEDBACK_MS = 2000;

/**
 * The pictures a run drew (issue #350, ADR-106), under its checklist and
 * above its answer, never folded: they are what the run was asked for.
 *
 * Each one opens large, downloads, and goes into the page beside the chat.
 * A chat picture belongs to its conversation (ADR-095), so going into the
 * page is a copy onto that page first (`POST /api/attachments/:id/copy`, the
 * route behind `exo_attachment_copy`), then one edit in the open editor, so
 * Strg+Z takes it back like the answer's own insert (issue #308).
 */
export function RunPictures({ run }: { run: AiRunPictures }) {
  const t = useTranslations('ai.pictures');
  const [open, setOpen] = React.useState<{ src: string; alt: string } | null>(null);
  const titleId = `run-pictures-${run.runId}`;

  return (
    <section
      aria-labelledby={titleId}
      className="rounded-lg border border-border bg-card p-2"
      data-testid="ai-run-pictures"
    >
      <h3 id={titleId} className="px-1 text-xs text-muted-foreground">
        {t('title', { count: run.pictures.length })}
      </h3>
      <ul className="mt-1.5 flex flex-col gap-2">
        {run.pictures.map((picture) => (
          <li key={picture.id} className="flex flex-col gap-1" data-testid="ai-run-picture">
            <button
              type="button"
              className="overflow-hidden rounded-md border border-border focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              aria-label={t('open', { name: picture.filename })}
              onClick={() =>
                setOpen({
                  src: `/api/attachments/${picture.id}/download`,
                  alt: picture.filename,
                })
              }
            >
              {/* oxlint-disable-next-line nextjs/no-img-element -- a drawn picture is an arbitrary attachment, not a build-time asset next/image could optimize. */}
              <img
                src={`/api/attachments/${picture.id}/download?variant=preview`}
                alt=""
                className="max-h-72 w-full object-contain"
                draggable={false}
              />
            </button>
            <PictureActions picture={picture} />
          </li>
        ))}
      </ul>
      <ImageLightbox image={open} onClose={() => setOpen(null)} />
    </section>
  );
}

function PictureActions({ picture }: { picture: AiChatAttachment }) {
  const t = useTranslations('ai.pictures');
  const context = useAnswerInsertContext();
  const targets = usePageInsertTargets()?.targets;
  const mode =
    context === null || targets === undefined ? null : answerInsertMode(context, targets);
  const [state, setState] = React.useState<'idle' | 'busy' | 'inserted' | 'failed'>('idle');

  // Only an open page takes a picture: without one there is no place to put
  // it, and the download is the way out of the chat.
  const offered = mode !== null && mode.kind !== 'newPage';
  const blocked = mode?.kind === 'readOnly' || mode?.kind === 'noText';
  const tooltip = mode === null ? '' : insertTooltip(mode, state === 'inserted', t);

  const insert = async (): Promise<void> => {
    if (mode?.kind !== 'page' || state === 'busy') return;
    setState('busy');
    try {
      const copy = await apiRequest<UploadAttachmentResponse>(
        `/api/attachments/${picture.id}/copy`,
        { method: 'POST', body: { documentId: mode.target.documentId } },
      );
      const inserted = mode.target.insert(`![${t('alt')}](${copy.embedUrl})`);
      setState(inserted ? 'inserted' : 'failed');
      if (inserted) {
        window.setTimeout(
          () => setState((now) => (now === 'inserted' ? 'idle' : now)),
          INSERTED_FEEDBACK_MS,
        );
      }
    } catch {
      setState('failed');
    }
  };

  return (
    <>
      <div className="flex items-center gap-1">
        <a
          href={`/api/attachments/${picture.id}/download`}
          download={picture.filename}
          className={buttonVariants({ variant: 'ghost', size: 'sm' })}
          data-testid="ai-run-picture-download"
        >
          <DownloadIcon /> {t('download')}
        </a>
        {offered ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="sm"
                  // Not `disabled`, so the reason in the tooltip stays readable.
                  aria-disabled={blocked || state === 'busy' ? true : undefined}
                  className={blocked ? 'opacity-50' : undefined}
                  data-testid="ai-run-picture-insert"
                  data-insert-mode={mode.kind}
                  onClick={() => void insert()}
                >
                  {state === 'inserted' ? <CheckIcon /> : <ImagePlusIcon />} {t('insert')}
                </Button>
              }
            />
            <TooltipContent>{tooltip}</TooltipContent>
          </Tooltip>
        ) : null}
      </div>
      {state === 'failed' ? (
        <p role="alert" className="px-1 text-xs text-destructive-text">
          {t('insertFailed')}
        </p>
      ) : null}
    </>
  );
}

function insertTooltip(
  mode: AnswerInsertMode,
  inserted: boolean,
  t: ReturnType<typeof useTranslations<'ai.pictures'>>,
): string {
  if (inserted) return t('inserted');
  switch (mode.kind) {
    case 'page':
      return t('insertIntoPage');
    case 'readOnly':
      return t('insertReadOnly');
    case 'noText':
    case 'newPage':
      return t('insertNoText');
  }
}
