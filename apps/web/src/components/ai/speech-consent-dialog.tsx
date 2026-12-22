'use client';

import { useTranslations } from 'next-intl';

import { type SpeechTerms } from '@exocortex/contracts';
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
import { useGrantSpeechConsent } from '@/lib/api/speech-queries';

/** Where the text goes and who can read it there. Shared by the dialog and the settings. */
export function SpeechTermsText({ terms }: { terms: SpeechTerms }) {
  const t = useTranslations('ai.speechConsent');
  return (
    <ul className="flex list-disc flex-col gap-1.5 pl-5 text-sm">
      <li>{t('where', { model: terms.model })}</li>
      <li>{terms.account === 'SYSTEM' ? t('accountServer') : t('accountOwn')}</li>
      <li>{t('notStored')}</li>
      <li>{t('renew')}</li>
    </ul>
  );
}

/** Asks once before the first answer is read out (ADR-143), like the one for voice messages. */
export function SpeechConsentDialog({
  open,
  terms,
  onOpenChange,
  onGranted,
}: {
  open: boolean;
  terms: SpeechTerms | null;
  onOpenChange: (open: boolean) => void;
  onGranted?: () => void;
}) {
  const t = useTranslations('ai.speechConsent');
  const grant = useGrantSpeechConsent();
  const changed = grant.error instanceof ApiError && grant.error.code === 'speech_terms_changed';
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) grant.reset();
        onOpenChange(next);
      }}
    >
      <DialogContent data-testid="speech-consent-dialog">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('intro')}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          {terms === null ? null : <SpeechTermsText terms={terms} />}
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
            data-testid="speech-consent-grant"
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
