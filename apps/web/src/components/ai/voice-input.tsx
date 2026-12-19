'use client';

import { CheckIcon, Loader2Icon, MicIcon, XIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { TRANSCRIPTION_MAX_SECONDS } from '@exocortex/contracts';
import { Button, Tooltip, TooltipContent, TooltipTrigger } from '@exocortex/ui';

import { useTranscriptionStatus } from '@/lib/api/transcription-queries';

import { TranscriptionConsentDialog } from './transcription-consent-dialog';
import { useVoiceInput, type VoiceInput } from './use-voice-input';
import { formatElapsed } from './voice-recorder';

/**
 * Voice messages in the composer (issue #211, ADR-136).
 *
 * `useComposerVoice` decides whether the microphone is offered at all: only
 * where a voice message would be transcribed now, or would be once the
 * person consents. The first click without a current consent opens the
 * consent dialog, and the recording starts once it is given. While a
 * recording runs the button becomes its controls: the running time, "done"
 * and "cancel", all buttons in the tab order, Escape cancelling. The text
 * that comes back lands in the field, to be read and corrected.
 */

export interface ComposerVoice {
  /** The microphone is offered: voice messages work here, or will after consenting. */
  offered: boolean;
  /** An audio file may be transcribed now (consent given, everything holds). */
  ready: boolean;
  input: VoiceInput;
  /** Starts a recording, asking for consent first when there is none. */
  begin: () => void;
  /** Transcribes a file, asking for consent first when there is none. */
  takeFile: (file: File) => void;
  dialog: React.ReactNode;
}

export function useComposerVoice(input: {
  /** Null where the composer has no voice input: nothing is asked then. */
  workspaceId: string | null;
  onText: (text: string) => void;
}): ComposerVoice {
  const status = useTranscriptionStatus(input.workspaceId, {
    enabled: input.workspaceId !== null,
  });
  const voice = useVoiceInput({ workspaceId: input.workspaceId ?? '', onText: input.onText });
  const [asking, setAsking] = React.useState(false);
  const [then, setThen] = React.useState<(() => void) | null>(null);
  const data = input.workspaceId === null ? undefined : status.data;
  const blockedBy = data?.workspace?.blockedBy ?? null;
  const offered =
    data !== undefined &&
    data.allowed &&
    data.workspace !== null &&
    (blockedBy === null || blockedBy === 'consent_required');
  const ready = offered && blockedBy === null;

  const ask = (next: () => void) => {
    setThen(() => next);
    setAsking(true);
  };

  return {
    offered,
    ready,
    input: voice,
    begin: () => (ready ? voice.start() : ask(voice.start)),
    takeFile: (file) =>
      ready ? voice.transcribeFile(file) : ask(() => voice.transcribeFile(file)),
    dialog: (
      <TranscriptionConsentDialog
        open={asking}
        terms={data?.terms ?? null}
        onOpenChange={setAsking}
        onGranted={() => {
          void status.refetch();
          then?.();
          setThen(null);
        }}
      />
    ),
  };
}

/** The microphone button, or the controls of the running recording. */
export function VoiceControl({ voice, disabled }: { voice: ComposerVoice; disabled: boolean }) {
  const t = useTranslations('ai.composer.voice');
  const { state, elapsed } = voice.input;
  const doneRef = React.useRef<HTMLButtonElement | null>(null);
  // The recording's natural end is the control the keyboard lands on.
  React.useEffect(() => {
    if (state.phase === 'recording') doneRef.current?.focus();
  }, [state.phase]);

  if (state.phase === 'recording' || state.phase === 'starting') {
    return (
      <div
        role="group"
        aria-label={t('recordingGroup')}
        className="flex items-center gap-1 rounded-md border border-destructive/40 px-1"
        data-testid="voice-recording"
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          voice.input.cancel();
        }}
      >
        <span aria-hidden className="size-2 rounded-full bg-destructive" />
        <span className="min-w-10 text-xs tabular-nums text-muted-foreground" aria-hidden>
          {formatElapsed(elapsed)}
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('cancel')}
          data-testid="voice-cancel"
          onClick={() => voice.input.cancel()}
        >
          <XIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('done')}
          data-testid="voice-done"
          disabled={state.phase === 'starting'}
          ref={doneRef}
          onClick={() => voice.input.stop()}
        >
          <CheckIcon />
        </Button>
      </div>
    );
  }

  if (state.phase === 'transcribing') {
    return (
      <Button variant="ghost" size="icon" disabled aria-label={t('transcribing')}>
        <Loader2Icon className="animate-spin" aria-hidden />
      </Button>
    );
  }

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('record')}
            data-testid="voice-record"
            disabled={disabled}
            onClick={() => voice.begin()}
          >
            <MicIcon />
          </Button>
        }
      />
      <TooltipContent>
        {t('recordHint', { minutes: Math.floor(TRANSCRIPTION_MAX_SECONDS / 60) })}
      </TooltipContent>
    </Tooltip>
  );
}

/** What a screen reader hears, and what everybody reads when it went wrong. */
export function VoiceStatusLine({ voice }: { voice: ComposerVoice }) {
  const t = useTranslations('ai.composer.voice');
  const { state } = voice.input;
  if (!voice.offered) return null;
  const announce =
    state.phase === 'recording'
      ? t('recordingAnnounce')
      : state.phase === 'transcribing'
        ? t('transcribing')
        : '';
  return (
    <>
      <span className="sr-only" aria-live="polite">
        {announce}
      </span>
      {state.error === null ? null : (
        <p
          role="status"
          className="mt-1 flex items-start gap-2 text-xs text-destructive"
          data-testid="voice-error"
        >
          <span>{t(`errors.${state.error}`)}</span>
          <button
            type="button"
            className="underline underline-offset-2"
            onClick={() => voice.input.dismiss()}
          >
            {t('dismiss')}
          </button>
        </p>
      )}
    </>
  );
}
