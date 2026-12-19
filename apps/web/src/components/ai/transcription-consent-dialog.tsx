'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type TranscriptionTerms } from '@exocortex/contracts';
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@exocortex/ui';

import { ApiError } from '@/lib/api/client';
import { useGrantTranscriptionConsent } from '@/lib/api/transcription-queries';

/** The name a person knows a connection provider by. */
export function providerName(provider: string): string {
  return provider === 'openrouter' ? 'OpenRouter' : provider;
}

/**
 * Where the audio goes, in one sentence each: the provider and the model,
 * whether the provider may keep it, that eXocortex deletes it, and where the
 * text appears. Shared by the dialog and the settings, so both say the same.
 */
export function TranscriptionTermsText({ terms }: { terms: TranscriptionTerms }) {
  const t = useTranslations('ai.voiceConsent');
  return (
    <ul className="flex list-disc flex-col gap-1.5 pl-5 text-sm">
      <li>
        {t('where', { provider: providerName(terms.provider), model: terms.model })}{' '}
        {terms.noRetention ? t('noRetention') : t('retentionNotPromised')}
      </li>
      <li>{t('deleted')}</li>
      <li>{t('text')}</li>
      <li>{t('renew')}</li>
    </ul>
  );
}

/**
 * Asks once before the first voice message (ADR-136). The consent names the
 * terms shown here; when they changed in between, the API refuses it and the
 * dialog says so, rather than covering terms nobody read.
 */
export function TranscriptionConsentDialog({
  open,
  terms,
  onOpenChange,
  onGranted,
}: {
  open: boolean;
  terms: TranscriptionTerms | null;
  onOpenChange: (open: boolean) => void;
  onGranted?: () => void;
}) {
  const t = useTranslations('ai.voiceConsent');
  const grant = useGrantTranscriptionConsent();
  const changed =
    grant.error instanceof ApiError && grant.error.code === 'transcription_terms_changed';
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) grant.reset();
        onOpenChange(next);
      }}
    >
      <DialogContent data-testid="voice-consent-dialog">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('intro')}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          {terms === null ? null : <TranscriptionTermsText terms={terms} />}
          {grant.isError ? (
            <Alert variant="destructive">
              <AlertDescription>{changed ? t('changed') : grant.error.message}</AlertDescription>
            </Alert>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('cancel')}
          </Button>
          <Button
            data-testid="voice-consent-grant"
            disabled={terms === null || grant.isPending}
            onClick={() => {
              if (terms === null) return;
              grant.mutate(terms, {
                onSuccess: () => {
                  onOpenChange(false);
                  onGranted?.();
                },
              });
            }}
          >
            {t('grant')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
