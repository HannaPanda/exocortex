'use client';

import { LoaderCircleIcon, SquareIcon, Volume2Icon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type SpeechStatus } from '@exocortex/contracts';
import { Button, Tooltip, TooltipContent, TooltipTrigger } from '@exocortex/ui';

import { usePaletteContribution } from '@/components/palette/contributions';
import { keywordsOf, type PaletteCommand } from '@/components/palette/palette-command';
import { ApiError } from '@/lib/api/client';
import { useSpeechStatus } from '@/lib/api/speech-queries';

import { startReading, stopReading, useReaderState } from './answer-reader';
import { SpeechConsentDialog } from './speech-consent-dialog';

/** Offered where it works, and where only the person's own consent is missing. */
function offered(status: SpeechStatus | undefined): boolean {
  return status?.blockedBy === null || status?.blockedBy === 'consent_required';
}

/** "Vorlesen" under a finished answer (issue #436, ADR-143). */
export function ReadAloudButton({ runId }: { runId: string }) {
  const t = useTranslations('ai.speech');
  const status = useSpeechStatus().data;
  const reader = useReaderState();
  const [asking, setAsking] = React.useState(false);
  if (!offered(status)) return null;

  const mine = reader.kind !== 'idle' && reader.runId === runId ? reader.kind : 'idle';
  const active = mine === 'loading' || mine === 'playing';
  const label = active ? t('stop') : t('read');
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={label}
              data-testid="chat-read-aloud"
              data-state={mine}
              onClick={() => {
                if (active) stopReading();
                else if (status?.blockedBy === null) void startReading(runId);
                else setAsking(true);
              }}
            >
              {mine === 'loading' ? (
                <LoaderCircleIcon className="animate-spin" />
              ) : active ? (
                <SquareIcon />
              ) : (
                <Volume2Icon />
              )}
            </Button>
          }
        />
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <SpeechConsentDialog
        open={asking}
        terms={status?.terms ?? null}
        onOpenChange={setAsking}
        onGranted={() => void startReading(runId)}
      />
    </>
  );
}

/** Why reading this answer out ended early, below its actions, where it stays visible. */
export function ReadAloudFailure({ runId }: { runId: string }) {
  const t = useTranslations('ai.speech');
  const reader = useReaderState();
  if (reader.kind !== 'failed' || reader.runId !== runId) return null;
  return (
    <p role="alert" className="text-xs text-destructive-text">
      {reader.error instanceof ApiError ? reader.error.message : t('failed')}
    </p>
  );
}

/** "Letzte KI-Antwort vorlesen" in `Strg + K` (rule 16), and stopping it again. */
export function ReadLatestAnswerCommand({ runId }: { runId: string | null }) {
  const t = useTranslations('shell.paletteCommands.voice');
  const status = useSpeechStatus().data;
  const reader = useReaderState();
  const active = reader.kind === 'loading' || reader.kind === 'playing';
  // Without a consent the button under the answer asks for it.
  const ready = status?.blockedBy === null && runId !== null;
  const commands = React.useMemo<readonly PaletteCommand[]>(
    () =>
      active || ready
        ? [
            {
              id: 'chat-read-latest-answer',
              group: 'page',
              label: active ? t('stopReading') : t('readLatest'),
              icon: <Volume2Icon className="size-4 text-muted-foreground" />,
              keywords: keywordsOf(t('readKeywords')),
              run: () => {
                if (active) stopReading();
                else if (runId !== null) void startReading(runId);
              },
            },
          ]
        : [],
    [active, ready, runId, t],
  );
  usePaletteContribution('ai-read-aloud', commands);
  return null;
}
