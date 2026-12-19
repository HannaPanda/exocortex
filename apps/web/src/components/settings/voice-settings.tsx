'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  ErrorState,
  LoadingState,
  SectionRule,
} from '@exocortex/ui';

import {
  providerName,
  TranscriptionConsentDialog,
  TranscriptionTermsText,
} from '@/components/ai/transcription-consent-dialog';
import {
  useRevokeTranscriptionConsent,
  useTranscriptionStatus,
} from '@/lib/api/transcription-queries';
import { useFormatter } from '@/lib/formatter';

/** The anchor the palette and Telegram's consent link land on. */
export const VOICE_SETTINGS_ANCHOR = 'sprachnachrichten';

/**
 * Voice messages for this account (issue #211, ADR-136): whether the
 * deployment takes them, where the audio goes, and the person's consent,
 * given and withdrawn here. The consent is the person's alone: no token and
 * no agent can give it, which is why this is the place for it.
 */
export function VoiceSettingsSection() {
  const t = useTranslations('settings.chat.voice');
  const format = useFormatter();
  const status = useTranscriptionStatus(null);
  const revoke = useRevokeTranscriptionConsent();
  const [asking, setAsking] = React.useState(false);

  return (
    <section
      id={VOICE_SETTINGS_ANCHOR}
      className="flex flex-col gap-4"
      aria-labelledby="chat-voice-heading"
      data-testid="voice-settings"
    >
      <SectionRule as="h2" id="chat-voice-heading">
        {t('heading')}
      </SectionRule>
      {status.isPending ? (
        <LoadingState label={t('loading')} variant="skeleton" rows={1} />
      ) : status.isError ? (
        <ErrorState title={t('loadError')} onRetry={() => void status.refetch()} />
      ) : !status.data.allowed ? (
        <p className="max-w-measure text-sm text-muted-foreground">{t('offHere')}</p>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="max-w-measure text-sm text-muted-foreground">{t('intro')}</p>
          <TranscriptionTermsText terms={status.data.terms} />
          <div className="flex flex-wrap items-center gap-3" data-testid="voice-consent-state">
            {status.data.consent === null ? (
              <Badge variant="outline">{t('noConsent')}</Badge>
            ) : status.data.consentCurrent ? (
              <Badge variant="secondary">
                {t('consentSince', {
                  date: format.dateTime(new Date(status.data.consent.grantedAt), {
                    dateStyle: 'medium',
                  }),
                })}
              </Badge>
            ) : (
              <Badge variant="outline">
                {t('consentOutdated', {
                  provider: providerName(status.data.consent.provider),
                  model: status.data.consent.model,
                })}
              </Badge>
            )}
            {status.data.consentCurrent ? (
              <Button
                variant="outline"
                size="sm"
                data-testid="voice-consent-revoke"
                disabled={revoke.isPending}
                onClick={() => revoke.mutate()}
              >
                {t('revoke')}
              </Button>
            ) : (
              <Button size="sm" data-testid="voice-consent-open" onClick={() => setAsking(true)}>
                {t('grant')}
              </Button>
            )}
          </div>
          {revoke.isError ? (
            <Alert variant="destructive">
              <AlertDescription>{revoke.error.message}</AlertDescription>
            </Alert>
          ) : null}
          <p className="max-w-measure text-xs text-muted-foreground">{t('workspaceHint')}</p>
        </div>
      )}
      <TranscriptionConsentDialog
        open={asking}
        terms={status.data?.terms ?? null}
        onOpenChange={setAsking}
      />
    </section>
  );
}
